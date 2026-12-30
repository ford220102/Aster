//! Uses the installed virtual gamepad drivers to expose independently routed Xbox controllers.
//! The driver owns the child device for the lifetime of the client handle.

use crate::audio_devices::GameProcess;
use std::collections::HashMap;
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use windows_sys::core::GUID;
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_Device_Interface_List_SizeW, CM_Get_Device_Interface_ListW,
};
use windows_sys::Win32::Foundation::{ERROR_BUSY, GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
use windows_sys::Win32::System::IO::DeviceIoControl;

// Version 2 of the public interface in libvirtualgamepad/protocol.h.
const INTERFACE: GUID = GUID {
    data1: 0x27debbf5,
    data2: 0x1d1e,
    data3: 0x4e9c,
    data4: [0x90, 0x6d, 0xd1, 0x04, 0xb1, 0x41, 0x8b, 0x2b],
};
const PROTOCOL: u16 = 2;
const XBOX_ONE: u16 = 3;
const QUERY_DRIVER: u32 = 0x800;
const CREATE_CONTROLLER: u32 = 0x801;
const DESTROY_CONTROLLER: u32 = 0x802;
const SUBMIT_INPUT: u32 = 0x803;
const POLL_FEEDBACK: u32 = 0x804;
const XBOX_RUMBLE: u16 = 4;

/// What the game asked the Xbox pad to do: low and high motor, left and right trigger, each 0..=65535.
pub(crate) type Rumble = [u16; 4];

static REQUESTED: AtomicBool = AtomicBool::new(false);
static BRIDGE: LazyLock<Mutex<Bridge>> = LazyLock::new(Default::default);

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub(crate) struct XboxInput {
    buttons: u32,
    sticks: [i16; 4],
    triggers: [u8; 2],
}

#[derive(Clone, Copy, Default)]
struct DeadZones { left: u8, right: u8 }

fn dead_zone_percent(value: Option<u64>) -> u8 {
    value.filter(|value| *value <= 50).unwrap_or(0) as u8
}

impl DeadZones {
    fn from_preferences(app: &tauri::AppHandle) -> Self {
        use tauri::Manager;
        let state = app.state::<crate::store::AppState>();
        let user = state.user.lock().unwrap_or_else(|error| error.into_inner());
        let prefs = user.settings.aster.as_ref();
        let percent = |key| dead_zone_percent(prefs.and_then(|prefs| prefs.get(key)).and_then(serde_json::Value::as_u64));
        Self { left: percent("virtualLeftDeadZone"), right: percent("virtualRightDeadZone") }
    }

    fn filter(self, mut input: XboxInput) -> XboxInput {
        let [lx, ly, rx, ry] = input.sticks;
        let [lx, ly] = radial_dead_zone([lx, ly], self.left);
        let [rx, ry] = radial_dead_zone([rx, ry], self.right);
        input.sticks = [lx, ly, rx, ry];
        input
    }
}

// Use the full signed SDL/XInput range. The zero preference is an exact
// passthrough (including diagonal endpoints). Enabled zones map a circle
// continuously to the unit circle, preserving direction and full axial throw.
fn radial_dead_zone(stick: [i16; 2], percent: u8) -> [i16; 2] {
    if percent == 0 || percent > 50 { return stick; }
    let normalize = |value: i16| f64::from(value) / if value < 0 { 32768.0 } else { 32767.0 };
    let [x, y] = stick.map(normalize);
    let radius = x.hypot(y);
    let dead = f64::from(percent) / 100.0;
    if radius <= dead { return [0; 2]; }
    let scale = ((radius - dead) / (1.0 - dead)).min(1.0) / radius;
    let denormalize = |value: f64| (value * if value < 0.0 { 32768.0 } else { 32767.0 }).round() as i16;
    [denormalize(x * scale), denormalize(y * scale)]
}

impl XboxInput {
    pub(crate) fn from_sdl(button: impl Fn(i32) -> bool, axis: impl Fn(i32) -> i16) -> Self {
        // SDL button order through D-pad Right. Home belongs to Aster.
        let bits = [12, 13, 14, 15, 5, 0, 4, 6, 7, 8, 9, 0, 1, 2, 3];
        let mut buttons = 0;
        for (index, bit) in bits.into_iter().enumerate() {
            if index != 5 && button(index as i32) { buttons |= 1 << bit; }
        }
        let trigger = |index| ((u32::from(axis(index).max(0) as u16) * 255 + 16383) / 32767) as u8;
        Self {
            buttons,
            sticks: [axis(0), axis(1).saturating_neg(), axis(2), axis(3).saturating_neg()],
            triggers: [trigger(4), trigger(5)],
        }
    }

    fn request(self, id: u32) -> [u8; 28] {
        let mut bytes = header(Some(id));
        bytes[12..16].copy_from_slice(&self.buttons.to_le_bytes());
        for (bytes, axis) in bytes[16..24].chunks_exact_mut(2).zip(self.sticks) {
            bytes.copy_from_slice(&axis.to_le_bytes());
        }
        bytes[24..26].copy_from_slice(&self.triggers);
        bytes
    }

    fn at_rest(self) -> bool {
        self.buttons == 0 && self.triggers.iter().all(|trigger| *trigger <= 6)
            && self.sticks.iter().all(|axis| axis.unsigned_abs() <= 4096)
    }
}

fn header<const N: usize>(id: Option<u32>) -> [u8; N] {
    let mut bytes = [0; N];
    bytes[..4].copy_from_slice(&(N as u32).to_le_bytes());
    bytes[4..6].copy_from_slice(&PROTOCOL.to_le_bytes());
    if let Some(id) = id { bytes[8..12].copy_from_slice(&id.to_le_bytes()); }
    bytes
}

fn unavailable(detail: &'static str) -> io::Error { io::Error::new(io::ErrorKind::Unsupported, detail) }

fn send(handle: &OwnedHandle, function: u32, input: &[u8], output: &mut [u8]) -> io::Result<usize> {
    let code = (0x22u32 << 16) | (3 << 14) | (function << 2);
    let mut written = 0;
    let ok = unsafe { DeviceIoControl(handle.as_raw_handle(), code, input.as_ptr().cast(), input.len() as u32,
        if output.is_empty() { null_mut() } else { output.as_mut_ptr().cast() }, output.len() as u32, &mut written, null_mut()) };
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(written as usize) }
}

struct XboxDevice {
    handle: OwnedHandle,
    id: u32,
    last: XboxInput,
}

trait Controller: Sized {
    fn open(slot: usize) -> io::Result<Self>;
    fn feedback(&self) -> Option<Rumble>;
    /// True only when a new, non-neutral report was sent.
    fn update(&mut self, input: XboxInput) -> io::Result<bool>;
}

impl Controller for XboxDevice {
    fn open(_slot: usize) -> io::Result<Self> {
        let mut size = 0;
        let status = unsafe { CM_Get_Device_Interface_List_SizeW(&mut size, &INTERFACE, null(), 0) };
        if status != 0 || !(2..=32768).contains(&size) { return Err(unavailable("virtual gamepad driver not found")); }
        let mut paths = vec![0u16; size as usize];
        if unsafe { CM_Get_Device_Interface_ListW(&INTERFACE, null(), paths.as_mut_ptr(), size, 0) } != 0 || paths[0] == 0 {
            return Err(unavailable("virtual gamepad device interface unavailable"));
        }
        let handle = unsafe { CreateFileW(paths.as_ptr(), GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE, null(), OPEN_EXISTING, 0, null_mut()) };
        if handle == INVALID_HANDLE_VALUE { return Err(io::Error::last_os_error()); }
        let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
        let mut capability = [0u8; 28];
        let size = send(&handle, QUERY_DRIVER, &header::<8>(None), &mut capability)?;
        if size != capability.len() || u32::from_le_bytes(capability[..4].try_into().unwrap()) != size as u32
            || u16::from_le_bytes([capability[4], capability[5]]) != PROTOCOL
            || u16::from_le_bytes([capability[8], capability[9]]) > PROTOCOL
            || u16::from_le_bytes([capability[10], capability[11]]) < PROTOCOL
            || u32::from_le_bytes(capability[12..16].try_into().unwrap()) & (1 << (XBOX_ONE - 1)) == 0
            || u32::from_le_bytes(capability[16..20].try_into().unwrap()) & 1 == 0 {
            return Err(unavailable("virtual gamepad driver does not support Xbox One"));
        }
        let slots = u32::from_le_bytes(capability[20..24].try_into().unwrap());
        if !(1..=64).contains(&slots) { return Err(unavailable("invalid virtual gamepad slot count")); }
        let mut seed = [0u8; 4];
        getrandom::getrandom(&mut seed).map_err(|error| io::Error::other(error.to_string()))?;
        let start = u32::from_le_bytes(seed) % slots;
        for offset in 0..slots {
            let id = (start + offset) % slots;
            let mut create = header::<16>(Some(id));
            create[12..14].copy_from_slice(&XBOX_ONE.to_le_bytes());
            match send(&handle, CREATE_CONTROLLER, &create, &mut []) {
                Ok(_) => return Ok(Self { handle, id, last: XboxInput::default() }),
                Err(error) if error.raw_os_error() == Some(ERROR_BUSY as i32) => continue,
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::from_raw_os_error(ERROR_BUSY as i32))
    }

    /// The game's newest vibration request, if one arrived since the last call. The driver answers at once:
    /// «no more items» when nothing is new.
    fn feedback(&self) -> Option<Rumble> {
        let mut event = [0u8; 48];
        let size = send(&self.handle, POLL_FEEDBACK, &header::<12>(Some(self.id)), &mut event).ok()?;
        (size == event.len() && u16::from_le_bytes([event[12], event[13]]) == XBOX_RUMBLE
            && u16::from_le_bytes([event[14], event[15]]) == 8)
            .then(|| std::array::from_fn(|index| u16::from_le_bytes([event[16 + index * 2], event[17 + index * 2]])))
    }

    fn update(&mut self, input: XboxInput) -> io::Result<bool> {
        if input == self.last { return Ok(false); }
        // Before the report: Windows stamps its own last-input time when the driver delivers it.
        crate::guide::note_virtual_pad_report();
        send(&self.handle, SUBMIT_INPUT, &input.request(self.id), &mut [])?;
        crate::guide::note_virtual_pad_report();
        self.last = input;
        Ok(!input.at_rest())
    }
}

impl Drop for XboxDevice {
    fn drop(&mut self) {
        let _ = self.update(XboxInput::default());
        let _ = send(&self.handle, DESTROY_CONTROLLER, &header::<12>(Some(self.id)), &mut []);
    }
}

struct Session {
    dead_zones: DeadZones,
    // A setup may outlast the abandoned-launch timeout. Only its own watcher
    // can keep the idle slot alive until the game confirms its renderer.
    launch: std::sync::Weak<()>,
    requested_at: Instant,
    renderer: Option<GameProcess>,
    /// The game runs although its window was never confirmed: the session lasts as long as the game.
    kept: bool,
    /// Turned on by the player over a game in progress: it ends with that game, whenever the game was launched.
    live: bool,
    submitted: bool,
}

/// The pad the game sees: the Xbox One one, or the Xbox 360 one the player chose for this game.
enum Pad {
    One(XboxDevice),
    Classic(crate::xbox360_pad::Pad),
}

impl Controller for Pad {
    fn open(slot: usize) -> io::Result<Self> {
        if crate::xbox360_pad::wanted() { crate::xbox360_pad::Pad::open(slot).map(Self::Classic) } else { XboxDevice::open(slot).map(Self::One) }
    }

    fn feedback(&self) -> Option<Rumble> {
        match self {
            Self::One(pad) => pad.feedback(),
            // The 360 pad has two motors of eight bits and none in the triggers.
            Self::Classic(pad) => pad.rumble().map(|[large, small]| [u16::from(large) * 257, u16::from(small) * 257, 0, 0]),
        }
    }

    fn update(&mut self, input: XboxInput) -> io::Result<bool> {
        match self {
            Self::One(pad) => pad.update(input),
            Self::Classic(pad) => {
                crate::guide::note_virtual_pad_report();
                // The low sixteen bits are XInput's own, the same on both pads.
                let changed = pad.submit(input.buttons as u16, input.sticks, input.triggers)?;
                crate::guide::note_virtual_pad_report();
                Ok(changed && !input.at_rest())
            }
        }
    }
}

const MAX_PADS: usize = 4;
struct Bridge<D = Pad> {
    sessions: HashMap<String, Session>,
    slots: [Slot<D>; MAX_PADS],
    assignments: [Option<u32>; MAX_PADS],
}

impl<D> Default for Bridge<D> {
    fn default() -> Self {
        Self { sessions: HashMap::new(), slots: std::array::from_fn(Slot::new), assignments: [None; MAX_PADS] }
    }
}

struct Slot<D> {
    index: usize,
    device: Option<D>,
    retry_after: Option<Instant>,
    control: InputGate,
    told: Option<&'static str>,
    rumble: Rumble,
}

impl<D> Slot<D> {
    fn new(index: usize) -> Self {
        Self { index, device: None, retry_after: None, control: InputGate::default(), told: None, rumble: [0; 4] }
    }
    fn can_open(&self, now: Instant) -> bool {
        self.device.is_none() && self.retry_after.is_none_or(|retry| retry <= now)
    }
}

// Existing connected players always retain their own slot. New SDL instance IDs
// fill vacant assignments in source order; a disconnected player's virtual device stays parked.
fn assign_sources(assignments: &mut [Option<u32>; MAX_PADS], connected: &[u32]) {
    for assignment in assignments.iter_mut() {
        if assignment.is_some_and(|id| !connected.contains(&id)) { *assignment = None; }
    }
    for &id in connected {
        if assignments.contains(&Some(id)) { continue; }
        if let Some(empty) = assignments.iter_mut().find(|slot| slot.is_none()) { *empty = Some(id); }
    }
}

#[cfg(test)]
impl<D> std::ops::Deref for Bridge<D> {
    type Target = Slot<D>;
    fn deref(&self) -> &Self::Target { &self.slots[0] }
}
#[cfg(test)]
impl<D> std::ops::DerefMut for Bridge<D> {
    fn deref_mut(&mut self) -> &mut Self::Target { &mut self.slots[0] }
}

#[derive(Default)]
struct InputGate {
    owner: Option<(GameProcess, u32)>,
    held_buttons: u32,
    held_triggers: [bool; 2],
    held_sticks: [bool; 2],
}

impl InputGate {
    fn released(&self) -> bool {
        self.held_buttons == 0 && !self.held_sticks.contains(&true) && !self.held_triggers.contains(&true)
    }

    // Keep only controls that were held across the handoff muted until they return to rest.
    // A held accelerator must not also block steering or a fresh press of another button.
    fn input(&mut self, owner: (GameProcess, u32), mut input: XboxInput) -> XboxInput {
        let entering = self.owner != Some(owner);
        if entering {
            self.owner = Some(owner);
            self.held_buttons = input.buttons;
            self.held_sticks = [true; 2];
            self.held_triggers = [true; 2];
        }
        self.held_buttons &= input.buttons;
        input.buttons &= !self.held_buttons;
        for index in 0..2 {
            if self.held_triggers[index] {
                self.held_triggers[index] = input.triggers[index] > 6;
                input.triggers[index] = 0;
            }
            if self.held_sticks[index] {
                let pair = &mut input.sticks[index * 2..index * 2 + 2];
                self.held_sticks[index] = pair.iter().any(|axis| axis.unsigned_abs() > 4096);
                pair.fill(0);
            }
        }
        input
    }
}

impl<D: Controller> Slot<D> {
    fn ensure_device(&mut self, now: Instant) {
        if self.device.is_some() || self.retry_after.is_some_and(|retry| retry > now) { return; }
        match D::open(self.index) {
            Ok(device) => {
                crate::log::info(&format!("virtual Xbox pad: created slot={}", self.index + 1));
                self.device = Some(device);
                self.retry_after = None;
                self.told = None;
            }
            Err(error) => {
                if self.retry_after.is_none() { crate::log::warn(&format!("DualSense Xbox One compatibility unavailable: {error}")); }
                self.retry_after = Some(now + Duration::from_secs(10));
            }
        }
    }

}

impl<D: Controller> Bridge<D> {
    fn settle(&mut self) {
        if self.sessions.is_empty() {
            self.slots = std::array::from_fn(Slot::new);
            self.assignments = [None; MAX_PADS];
        }
    }

    fn expire(&mut self, now: Instant) {
        self.sessions.retain(|_, session| session.renderer.is_some() || session.kept
            || now.saturating_duration_since(session.requested_at) < Duration::from_secs(180) || session.launch.strong_count() != 0);
        self.settle();
    }

    // Reserve only proven vacant XInput capacity, before launch when possible.
    // The local budget is consumed immediately, even before Windows enumerates a just-created device.
    fn reserve(&mut self, now: Instant, count: usize, mut vacant: impl FnMut() -> usize) {
        let count = count.min(MAX_PADS);
        if !self.slots[..count].iter().any(|slot| slot.can_open(now)) { return; }
        let mut free = vacant();
        for slot in &mut self.slots[..count] {
            if !slot.can_open(now) { continue; }
            if free == 0 {
                slot.retry_after = Some(now + Duration::from_secs(1));
                continue;
            }
            slot.ensure_device(now);
            if slot.device.is_some() { free -= 1; }
        }
    }

    fn finish(&mut self, id: &str, requested_at: Instant, waiting_only: bool) {
        let Some(session) = self.sessions.get(id) else { return; };
        let other_launch = session.requested_at != requested_at && !(session.live && !waiting_only);
        if other_launch || waiting_only && (session.renderer.is_some() || session.kept) { return; }
        self.sessions.remove(id);
        self.settle();
    }
}

pub(crate) fn requested() -> bool { REQUESTED.load(Ordering::Acquire) }

// A game may enumerate XInput only at startup. Never claim an idle slot ahead
// of an existing controller. Unknown driver errors are not evidence of absence.
fn reserve_before_launch(connected: bool, other_pad: bool, mut vacant: impl FnMut(u32) -> bool) -> bool {
    connected || (!other_pad && (0..4).all(&mut vacant))
}

fn vacant_xinput_slots() -> usize {
    use windows::Win32::UI::Input::XboxController::{XInputGetCapabilities, XINPUT_CAPABILITIES, XINPUT_FLAG};
    // An earlier crash may have left Aster's own USB/IP devices behind.
    if crate::xbox360_pad::wanted() && crate::xbox360_pad::cleanup_once().is_err() { return 0; }
    (0..4).filter(|&slot| {
        let status = unsafe { XInputGetCapabilities(slot, XINPUT_FLAG(0), &mut XINPUT_CAPABILITIES::default()) };
        status == windows_sys::Win32::Foundation::ERROR_DEVICE_NOT_CONNECTED
    }).count()
}

pub(crate) fn prepare(app: &tauri::AppHandle, id: &str, requested_at: Instant, connected: bool, launch: std::sync::Weak<()>) {
    let dead_zones = DeadZones::from_preferences(app);
    use windows::Win32::UI::Input::XboxController::{XInputGetCapabilities, XINPUT_CAPABILITIES, XINPUT_FLAG};
    // Raw Input can see a DualSense before SDL can open it. Only discount that
    // specific fallback. Another SDL pad or an uncertain XInput slot still wins.
    let other_pad = crate::guide::sdl_pad_connected()
        || (crate::guide::gamepad_connected() && !crate::guide::xbox_bridge_pad_connected());
    let reserve = reserve_before_launch(connected, other_pad, |slot| {
        let status = unsafe { XInputGetCapabilities(slot, XINPUT_FLAG(0), &mut XINPUT_CAPABILITIES::default()) };
        status == windows_sys::Win32::Foundation::ERROR_DEVICE_NOT_CONNECTED
    });
    let mut bridge = BRIDGE.lock().unwrap_or_else(|error| error.into_inner());
    if bridge.sessions.get(id).is_some_and(|old| old.requested_at >= requested_at) { return; }
    bridge.sessions.insert(id.to_owned(), Session { dead_zones, launch, requested_at, renderer: None, kept: false, live: false, submitted: false });
    REQUESTED.store(true, Ordering::Release);
    // Older games enumerate XInput when they start; create the idle pad before spawning them.
    if reserve {
        let count = usize::from(crate::guide::xbox_bridge_pad_count()).max(1);
        bridge.reserve(Instant::now(), count, vacant_xinput_slots);
    }
    else if bridge.slots.iter().all(|slot| slot.device.is_none()) {
        crate::log::info(if other_pad { "virtual Xbox pad: reservation skipped, another controller present" }
            else { "virtual Xbox pad: reservation skipped, XInput bus not confirmed vacant" });
    }
}

pub(crate) fn confirm(id: &str, requested_at: Instant, renderer: GameProcess) {
    if !requested() { return; }
    let mut bridge = BRIDGE.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(session) = bridge.sessions.get_mut(id).filter(|session| session.requested_at == requested_at) {
        session.renderer = Some(renderer);
    }
}

/// The launch window gave up on a game that is running: the pad stays until the game's session ends.
pub(crate) fn keep(id: &str, requested_at: Instant) {
    if !requested() { return; }
    let mut bridge = BRIDGE.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(session) = bridge.sessions.get_mut(id).filter(|session| session.requested_at == requested_at) {
        session.kept = true;
    }
}

/// The player turned the Xbox pad on over the game in progress. It lasts as long as the game, or until turned off.
pub(crate) fn start_live(app: &tauri::AppHandle, id: &str, launched_at: Instant, renderer: Option<GameProcess>) {
    let dead_zones = DeadZones::from_preferences(app);
    let mut bridge = BRIDGE.lock().unwrap_or_else(|error| error.into_inner());
    if bridge.sessions.contains_key(id) { return; }
    bridge.sessions.insert(id.to_owned(), Session {
        dead_zones,
        launch: std::sync::Weak::new(), requested_at: launched_at, renderer, kept: true, live: true, submitted: false,
    });
    REQUESTED.store(true, Ordering::Release);
    for slot in &mut bridge.slots { slot.retry_after = None; }
    bridge.reserve(Instant::now(), usize::from(crate::guide::xbox_bridge_pad_count()).max(1), vacant_xinput_slots);
    crate::log::info(&format!("virtual Xbox pad: turned on during {id}"));
}

pub(crate) fn stop_live(id: &str) {
    if !requested() { return; }
    let mut bridge = BRIDGE.lock().unwrap_or_else(|error| error.into_inner());
    if bridge.sessions.remove(id).is_none() { return; }
    bridge.settle();
    if bridge.sessions.is_empty() { REQUESTED.store(false, Ordering::Release); }
    crate::log::info(&format!("virtual Xbox pad: turned off during {id}"));
}

pub(crate) fn end(id: &str, requested_at: Instant) {
    finish(id, requested_at, false);
}

pub(crate) fn cancel_waiting(id: &str, requested_at: Instant) {
    finish(id, requested_at, true);
}

fn finish(id: &str, requested_at: Instant, waiting_only: bool) {
    if !requested() { return; }
    let mut bridge = BRIDGE.lock().unwrap_or_else(|error| error.into_inner());
    bridge.finish(id, requested_at, waiting_only);
    if bridge.sessions.is_empty() { REQUESTED.store(false, Ordering::Release); }
}

// Diagnostic states never include buttons, axis positions or device identifiers.
fn pad_state(confirmed: bool, foreground: bool, active: bool, released: bool) -> &'static str {
    if !confirmed { "waiting for a confirmed renderer" }
    else if !foreground { "no eligible game in front" }
    else if !active { "another renderer is in front" }
    else if !released { "input active except controls held on return" }
    else { "input gate open" }
}

/// Andrea, 14 Dec: «vibrazioni perse» with the DualSense shown as an Xbox pad. Returns what the game wants the
/// pad to do now, for the caller to play on its own physical controller.
pub(crate) fn update(now: Instant, foreground: Option<GameProcess>, sources: Vec<(u32, impl FnOnce() -> XboxInput)>) -> Vec<(u32, Rumble)> {
    if !requested() { return Vec::new(); }
    let mut bridge = BRIDGE.lock().unwrap_or_else(|error| error.into_inner());
    // A game whose window was never confirmed: it is the one in front that belongs to it.
    if let Some(front) = foreground {
        for (id, session) in bridge.sessions.iter_mut().filter(|(_, session)| session.kept && session.renderer.is_none()) {
            if crate::launcher::current_game_audio_process(id, front) { session.renderer = Some(front); }
        }
    }
    let rumble = bridge.tick_many(now, foreground, sources, vacant_xinput_slots);
    if bridge.sessions.is_empty() { REQUESTED.store(false, Ordering::Release); }
    rumble
}

impl<D: Controller> Bridge<D> {
    #[cfg(test)]
    fn tick(&mut self, now: Instant, foreground: Option<GameProcess>, source: Option<(u32, impl FnOnce() -> XboxInput)>) -> Rumble {
        self.expire(now);
        if self.sessions.is_empty() { return [0; 4]; }
        self.slots[0].tick(now, foreground, source, &mut self.sessions, true)
    }

    fn tick_many<F: FnOnce() -> XboxInput>(&mut self, now: Instant, foreground: Option<GameProcess>,
        mut sources: Vec<(u32, F)>, vacant: impl FnMut() -> usize) -> Vec<(u32, Rumble)> {
        self.expire(now);
        if self.sessions.is_empty() { return Vec::new(); }
        let ids: Vec<_> = sources.iter().map(|(id, _)| *id).collect();
        assign_sources(&mut self.assignments, &ids);
        // Only reserve through the highest assigned slot; a disconnected slot is kept alive.
        let needed = self.assignments.iter().rposition(Option::is_some).map_or(0, |index| index + 1);
        self.reserve(now, needed, vacant);
        let mut feedback = Vec::with_capacity(MAX_PADS);
        for (slot, &assignment) in self.slots.iter_mut().zip(&self.assignments) {
            let source = assignment.and_then(|id| sources.iter().position(|(source, _)| *source == id))
                .map(|index| sources.swap_remove(index));
            let rumble = slot.tick(now, foreground, source, &mut self.sessions, false);
            if let Some(id) = assignment { feedback.push((id, rumble)); }
        }
        feedback
    }
}

impl<D: Controller> Slot<D> {
    fn tick(&mut self, now: Instant, foreground: Option<GameProcess>, source: Option<(u32, impl FnOnce() -> XboxInput)>,
        sessions: &mut HashMap<String, Session>, may_open: bool) -> Rumble {
        // The game owns each virtual slot. An SDL rescan, temporary disconnect or Alt+Tab
        // only parks that slot at neutral, without moving the other players.
        let connected = source.is_some();
        if connected && may_open { self.ensure_device(now); }
        let Some(device) = self.device.as_mut() else { return Rumble::default(); };
        let active = foreground.filter(|front| sessions.values().any(|session| session.renderer == Some(*front)));
        let previous = self.control.owner;
        let input = if let (Some(renderer), Some((id, read))) = (active, source) {
            let zones = sessions.values().find(|session| session.renderer == Some(renderer))
                .map_or_else(DeadZones::default, |session| session.dead_zones);
            self.control.input((renderer, id), zones.filter(read()))
        } else {
            self.control = InputGate::default();
            XboxInput::default()
        };
        let state = if !connected { "physical pad unavailable, virtual slot idle" } else {
            pad_state(active.is_some() || sessions.values().any(|session| session.renderer.is_some()),
                foreground.is_some(), active.is_some(), self.control.released())
        };
        if self.told != Some(state) {
            self.told = Some(state);
            crate::log::info(&format!("virtual Xbox pad: slot={} {state}", self.index + 1));
        }
        match device.update(input) {
            Err(error) => {
                crate::log::warn(&format!("DualSense Xbox One input interrupted: {error}"));
                self.device = None;
                self.control = InputGate::default();
                self.retry_after = Some(now + Duration::from_secs(1));
                self.rumble = Rumble::default();
                return self.rumble;
            }
            Ok(true) if active.is_some() => {
                if let Some(session) = sessions.values_mut().find(|session| session.renderer == active && !session.submitted) {
                    session.submitted = true;
                    crate::log::info(&format!("virtual Xbox pad: first non-neutral report accepted by driver elapsed_ms={}",
                        now.saturating_duration_since(session.requested_at).as_millis()));
                }
            }
            Ok(_) => {}
        }
        // Poll while parked, too. Never renew a previous game's vibration after the handoff.
        let feedback = device.feedback();
        if self.control.owner.is_none() || previous != self.control.owner {
            self.rumble = Rumble::default();
        } else if let Some(rumble) = feedback { self.rumble = rumble; }
        self.rumble
    }
}

/// The DualSense output that makes a trigger vibrate with this strength (0 = at rest): its «vibration» trigger
/// effect on all ten zones. `right` picks the trigger. 47 bytes, the pad's effect state as SDL takes it.
pub(crate) fn trigger_effect(left: u16, right: u16) -> [u8; 47] {
    fn effect(strength: u16) -> [u8; 11] {
        if strength == 0 { return [0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }
        let level = (u32::from(strength) * 7 / 65535).min(7);
        let force = (0..10).fold(0u32, |all, zone| all | level << (3 * zone));
        let force = force.to_le_bytes();
        [0x26, 0xff, 0x03, force[0], force[1], force[2], force[3], 0, 0, 40, 0]
    }
    let mut state = [0u8; 47];
    state[0] = 0x04 | 0x08;
    state[10..21].copy_from_slice(&effect(right));
    state[21..32].copy_from_slice(&effect(left));
    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const FIRST: GameProcess = GameProcess { pid: 1, created: 10 };
    const SECOND: GameProcess = GameProcess { pid: 2, created: 20 };
    const VIBRATION: Rumble = [400, 200, 300, 100];

    #[derive(Default)]
    struct TestPad {
        slot: u32,
        last: XboxInput,
        feedback: Cell<Option<Rumble>>,
        failed: bool,
    }

    impl Controller for TestPad {
        fn open(slot: usize) -> io::Result<Self> { Ok(Self { slot: slot as u32, ..Self::default() }) }
        fn feedback(&self) -> Option<Rumble> { self.feedback.take() }
        fn update(&mut self, input: XboxInput) -> io::Result<bool> {
            if self.failed { return Err(io::Error::other("test disconnect")); }
            let sent = self.last != input;
            self.last = input;
            Ok(sent && !input.at_rest())
        }
    }

    fn game(now: Instant, renderer: GameProcess) -> Session {
        Session { dead_zones: DeadZones::default(), launch: std::sync::Weak::new(), requested_at: now, renderer: Some(renderer), kept: false, live: false, submitted: false }
    }

    fn playing(now: Instant) -> Bridge<TestPad> {
        let mut bridge = Bridge::<TestPad>::default();
        bridge.sessions.insert("first".into(), game(now, FIRST));
        bridge.tick(now, Some(FIRST), Some((1, XboxInput::default)));
        // A reopened device would have a different slot, even if its first report is neutral.
        bridge.device.as_mut().unwrap().slot = 3;
        bridge
    }

    fn pressed() -> XboxInput { XboxInput { buttons: 1 << 12, ..Default::default() } }

    #[test]
    fn radial_dead_zones_preserve_zero_and_full_range() {
        for stick in [[i16::MIN, i16::MIN], [i16::MAX, i16::MAX], [1000, -2000], [0, 0]] {
            assert_eq!(radial_dead_zone(stick, 0), stick);
            assert_eq!(radial_dead_zone(stick, 51), stick);
        }
        for percent in [1, 25, 50] {
            for stick in [[i16::MIN, 0], [i16::MAX, 0], [0, i16::MIN], [0, i16::MAX]] {
                assert_eq!(radial_dead_zone(stick, percent), stick);
            }
            assert_eq!(radial_dead_zone([0, 0], percent), [0, 0]);
        }
        assert_eq!(radial_dead_zone([8000, 0], 25), [0, 0]);
        assert_eq!(radial_dead_zone([0, -8192], 25), [0, 0]);
        assert_eq!(radial_dead_zone([24575, 0], 50), [16383, 0]);
        let diagonal = radial_dead_zone([32767, 32767], 50);
        assert_eq!(diagonal, [23170, 23170]);
        assert_eq!(dead_zone_percent(Some(50)), 50);
        assert_eq!(dead_zone_percent(Some(51)), 0);
        assert_eq!(dead_zone_percent(None), 0);
        assert_eq!(dead_zone_percent(Some(u64::MAX)), 0);
    }

    #[test]
    fn each_stick_filters_independently_without_changing_buttons_or_triggers() {
        let raw = XboxInput { buttons: 42, sticks: [4000, -3000, 4000, -3000], triggers: [1, 255] };
        let filtered = DeadZones { left: 20, right: 0 }.filter(raw);
        assert_eq!(filtered, XboxInput { sticks: [0, 0, 4000, -3000], ..raw });
        let filtered = DeadZones { left: 0, right: 20 }.filter(raw);
        assert_eq!(filtered, XboxInput { sticks: [4000, -3000, 0, 0], ..raw });
    }

    #[test]
    fn game_profile_is_applied_after_focus_changes_and_for_both_players() {
        let now = Instant::now();
        let mut bridge = Bridge::<TestPad>::default();
        bridge.sessions.insert("first".into(), Session { dead_zones: DeadZones { left: 20, right: 0 }, ..game(now, FIRST) });
        bridge.sessions.insert("second".into(), game(now, SECOND));
        let input = || XboxInput { sticks: [4000, 0, 0, 0], ..Default::default() };
        let neutral: fn() -> XboxInput = XboxInput::default;
        bridge.tick_many(now, Some(FIRST), vec![(1, neutral), (2, neutral)], || 2);
        bridge.tick_many(now, Some(FIRST), vec![(1, input), (2, input)], || panic!("existing slots"));
        assert!(bridge.slots[..2].iter().all(|slot| slot.device.as_ref().unwrap().last == neutral()));
        bridge.tick_many(now, Some(SECOND), vec![(1, neutral), (2, neutral)], || panic!("existing slots"));
        bridge.tick_many(now, Some(SECOND), vec![(1, input), (2, input)], || panic!("existing slots"));
        assert!(bridge.slots[..2].iter().all(|slot| slot.device.as_ref().unwrap().last == input()));
    }

    #[test]
    fn stable_assignments_preserve_connected_players_and_cap_at_four() {
        let mut assigned = [None; MAX_PADS];
        assign_sources(&mut assigned, &[10, 20, 30, 40, 50, 20]);
        assert_eq!(assigned, [Some(10), Some(20), Some(30), Some(40)]);
        assign_sources(&mut assigned, &[40, 20, 10, 30]);
        assert_eq!(assigned, [Some(10), Some(20), Some(30), Some(40)]);
        assign_sources(&mut assigned, &[40, 20, 30]);
        assert_eq!(assigned, [None, Some(20), Some(30), Some(40)]);
        assign_sources(&mut assigned, &[40, 20, 30, 11]);
        assert_eq!(assigned, [Some(11), Some(20), Some(30), Some(40)]);
    }

    #[test]
    fn two_players_have_independent_input_rumble_reconnect_and_exit() {
        let now = Instant::now();
        let mut bridge = Bridge::<TestPad>::default();
        bridge.sessions.insert("game".into(), game(now, FIRST));
        let neutral: fn() -> XboxInput = XboxInput::default;
        let a: fn() -> XboxInput = pressed;
        let b: fn() -> XboxInput = || XboxInput { buttons: 1 << 13, ..Default::default() };
        bridge.tick_many(now, Some(FIRST), vec![(10, neutral), (20, neutral)], || 2);
        bridge.slots[0].device.as_ref().unwrap().feedback.set(Some(VIBRATION));
        let other = [123, 456, 0, 0];
        bridge.slots[1].device.as_ref().unwrap().feedback.set(Some(other));
        assert_eq!(bridge.tick_many(now, Some(FIRST), vec![(20, b), (10, a)], || panic!("existing slots")), vec![(10, VIBRATION), (20, other)]);
        assert_eq!(bridge.slots[0].device.as_ref().unwrap().last, a());
        assert_eq!(bridge.slots[1].device.as_ref().unwrap().last, b());
        bridge.tick_many(now, Some(FIRST), vec![(20, b)], || panic!("existing slots"));
        assert_eq!(bridge.slots[0].device.as_ref().unwrap().last, neutral());
        assert_eq!(bridge.slots[1].device.as_ref().unwrap().last, b());
        bridge.tick_many(now, Some(FIRST), vec![(20, b), (11, a)], || panic!("existing slots"));
        assert_eq!(bridge.slots[0].device.as_ref().unwrap().last, neutral());
        assert_eq!(bridge.slots[1].device.as_ref().unwrap().last, b());
        bridge.tick_many(now, Some(FIRST), vec![(11, neutral), (20, b)], || panic!("existing slots"));
        bridge.tick_many(now, Some(FIRST), vec![(11, a), (20, b)], || panic!("existing slots"));
        assert_eq!(bridge.slots[0].device.as_ref().unwrap().last, a());
        assert_eq!(bridge.slots[1].device.as_ref().unwrap().last, b());
        let parked = bridge.tick_many(now, None, vec![(11, a), (20, b)], || panic!("existing slots"));
        assert_eq!(parked, vec![(11, [0; 4]), (20, [0; 4])]);
        assert!(bridge.slots[..2].iter().all(|slot| slot.device.as_ref().unwrap().last == neutral()));
        bridge.finish("game", now, false);
        assert!(bridge.slots.iter().all(|slot| slot.device.is_none()));
        assert_eq!(bridge.assignments, [None; MAX_PADS]);
    }

    #[test]
    fn reserves_only_reported_free_capacity_and_retries_without_eviction() {
        let now = Instant::now();
        let mut bridge = Bridge::<TestPad>::default();
        bridge.sessions.insert("game".into(), game(now, FIRST));
        bridge.reserve(now, MAX_PADS, || 1);
        assert!(bridge.slots[0].device.is_some());
        assert!(bridge.slots[1..].iter().all(|slot| slot.device.is_none()));
        bridge.reserve(now + Duration::from_millis(999), MAX_PADS, || panic!("backoff"));
        bridge.reserve(now + Duration::from_secs(1), MAX_PADS, || 2);
        assert_eq!(bridge.slots.iter().filter(|slot| slot.device.is_some()).count(), 3);
        assert_eq!(bridge.slots[0].device.as_ref().unwrap().slot, 0);
        assert!(bridge.slots[3].device.is_none());
    }

    #[test]
    fn a_driver_failure_does_not_replace_the_other_players_device() {
        let now = Instant::now();
        let mut bridge = Bridge::<TestPad>::default();
        bridge.sessions.insert("game".into(), game(now, FIRST));
        let idle: fn() -> XboxInput = XboxInput::default;
        let a: fn() -> XboxInput = pressed;
        bridge.tick_many(now, Some(FIRST), vec![(1, idle), (2, idle)], || 2);
        bridge.slots[0].device.as_mut().unwrap().failed = true;
        bridge.slots[1].device.as_mut().unwrap().slot = 99;
        bridge.tick_many(now, Some(FIRST), vec![(1, a), (2, a)], || panic!("existing slots"));
        assert!(bridge.slots[0].device.is_none());
        assert_eq!(bridge.slots[1].device.as_ref().unwrap().last, a());
        bridge.tick_many(now + Duration::from_secs(1), Some(FIRST), vec![(1, a), (2, a)], || 1);
        assert_eq!(bridge.slots[0].device.as_ref().unwrap().last, idle());
        assert_eq!(bridge.slots[1].device.as_ref().unwrap().slot, 99);
    }

    #[test]
    fn late_dualsense_reserves_only_an_empty_bus_and_releases_at_exit() {
        assert!(reserve_before_launch(true, true, |_| panic!()));
        assert!(!reserve_before_launch(false, true, |_| panic!()));
        for busy in 0..4 {
            assert!(!reserve_before_launch(false, false, |slot| slot != busy));
        }
        let start = Instant::now();
        let mut bridge = Bridge::<TestPad>::default();
        bridge.sessions.insert("late".into(), game(start, FIRST));
        if reserve_before_launch(false, false, |_| true) { bridge.ensure_device(start); }
        bridge.device.as_mut().unwrap().slot = 7;
        let mut now = start;
        for id in [42, 77] {
            now += Duration::from_secs(3600);
            let off = None::<(u32, fn() -> XboxInput)>;
            assert_eq!(bridge.tick(now, Some(FIRST), off), [0; 4]);
            assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
            bridge.tick(now, Some(FIRST), Some((id, pressed)));
            assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
            bridge.tick(now, Some(FIRST), Some((id, XboxInput::default)));
            bridge.tick(now, Some(FIRST), Some((id, pressed)));
            assert_eq!(bridge.device.as_ref().unwrap().last, pressed());
            assert_eq!(bridge.device.as_ref().unwrap().slot, 7);
        }
        bridge.finish("late", start, false);
        bridge.tick(now, Some(FIRST), Some((77, pressed)));
        assert!(bridge.device.is_none() && bridge.control.owner.is_none());
    }

    #[test]
    fn long_setup_keeps_the_same_slot_until_renderer_exit() {
        let start = Instant::now();
        let lease = std::sync::Arc::new(());
        let mut bridge = playing(start);
        bridge.sessions.insert("first".into(), Session {
            launch: std::sync::Arc::downgrade(&lease), renderer: None, ..game(start, FIRST)
        });
        let now = start + Duration::from_secs(265);
        bridge.tick(now, None, Some((1, pressed)));
        assert_eq!(bridge.device.as_ref().unwrap().slot, 3);
        bridge.sessions.get_mut("first").unwrap().renderer = Some(FIRST);
        drop(lease);
        for away in [None, Some(SECOND), None].into_iter().cycle().take(12) {
            bridge.tick(now, away, Some((1, pressed)));
            assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
            bridge.tick(now, Some(FIRST), Some((1, XboxInput::default)));
            bridge.tick(now, Some(FIRST), Some((1, pressed)));
            assert_eq!(bridge.device.as_ref().unwrap().last, pressed());
            assert_eq!(bridge.device.as_ref().unwrap().slot, 3);
        }
        bridge.finish("first", start, false);
        assert!(bridge.device.is_none());
    }

    #[test]
    fn focus_returns_after_an_app_or_an_unconverted_game_without_reenumeration() {
        let now = Instant::now();
        let mut bridge = playing(now);
        for away in [None, Some(SECOND), Some(GameProcess { pid: FIRST.pid, created: 999 })] {
            bridge.device.as_ref().unwrap().feedback.set(Some(VIBRATION));
            assert_eq!(bridge.tick(now, Some(FIRST), Some((1, pressed))), VIBRATION);
            assert_eq!(bridge.device.as_ref().unwrap().last, pressed());
            assert_eq!(bridge.tick(now, away, Some((1, || -> XboxInput { panic!("read while parked") }))), [0; 4]);
            assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
            bridge.tick(now, Some(FIRST), Some((1, pressed)));
            assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
            bridge.tick(now, Some(FIRST), Some((1, XboxInput::default)));
            assert_eq!(bridge.tick(now, Some(FIRST), Some((1, pressed))), [0; 4]);
            assert_eq!(bridge.device.as_ref().unwrap().last, pressed());
            assert_eq!(bridge.device.as_ref().unwrap().slot, 3);
        }
    }

    #[test]
    fn unplug_and_reconnect_with_a_new_sdl_id_keep_the_virtual_slot() {
        let now = Instant::now();
        let mut bridge = playing(now);
        bridge.tick(now, Some(FIRST), Some((1, pressed)));
        let later = now + Duration::from_secs(3600);
        for time in [now, later] {
            bridge.device.as_ref().unwrap().feedback.set(Some(VIBRATION));
            assert_eq!(bridge.tick(time, Some(FIRST), None::<(u32, fn() -> XboxInput)>), [0; 4]);
            assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
        }
        bridge.tick(later, Some(FIRST), Some((12, pressed)));
        assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
        bridge.tick(later, Some(FIRST), Some((12, XboxInput::default)));
        bridge.tick(later, Some(FIRST), Some((12, pressed)));
        assert_eq!(bridge.device.as_ref().unwrap().slot, 3);
        assert_eq!(bridge.device.as_ref().unwrap().last, pressed());
        bridge.finish("first", now, false);
        assert!(bridge.device.is_none() && bridge.control.owner.is_none());
    }

    #[test]
    fn a_held_trigger_or_stick_does_not_lock_unrelated_controls() {
        let mut gate = InputGate::default();
        let owner = (FIRST, 1);
        let held = XboxInput { buttons: 4, sticks: [0, -18000, 0, 0], triggers: [200, 0] };
        assert_eq!(gate.input(owner, held), XboxInput::default());
        let next = XboxInput { buttons: 5, sticks: [8000, -18000, 19000, 0], triggers: [200, 130] };
        assert_eq!(gate.input(owner, next), XboxInput { buttons: 1, sticks: [0, 0, 19000, 0], triggers: [0, 130] });
        assert!(!gate.released());
        gate.input(owner, XboxInput { sticks: [4096, -4096, 0, 0], triggers: [6, 0], ..Default::default() });
        assert!(gate.released());
        assert_eq!(gate.input(owner, held), held);
        assert_eq!(gate.input((FIRST, 8), held), XboxInput::default());
    }

    #[test]
    fn switching_between_converted_games_cannot_carry_controls_or_rumble() {
        let now = Instant::now();
        let mut bridge = playing(now);
        bridge.sessions.insert("second".into(), game(now, SECOND));
        bridge.device.as_ref().unwrap().feedback.set(Some(VIBRATION));
        assert_eq!(bridge.tick(now, Some(FIRST), Some((1, pressed))), VIBRATION);
        bridge.device.as_ref().unwrap().feedback.set(Some(VIBRATION));
        assert_eq!(bridge.tick(now, Some(SECOND), Some((1, pressed))), [0; 4]);
        assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
        bridge.finish("first", now, false);
        bridge.tick(now, Some(SECOND), Some((1, XboxInput::default)));
        bridge.device.as_ref().unwrap().feedback.set(Some(VIBRATION));
        assert_eq!(bridge.tick(now, Some(SECOND), Some((1, pressed))), VIBRATION);
        assert_eq!(bridge.device.as_ref().unwrap().slot, 3);
        assert_eq!(bridge.device.as_ref().unwrap().last, pressed());
        bridge.finish("second", now, false);
        assert!(bridge.device.is_none());
        assert_eq!(bridge.rumble, [0; 4]);
    }

    #[test]
    fn a_background_session_survives_cancel_and_stale_end_but_an_abandoned_launch_expires() {
        let now = Instant::now();
        let mut bridge = Bridge::<TestPad>::default();
        bridge.sessions.insert("slow".into(), Session { renderer: None, kept: true, ..game(now, FIRST) });
        bridge.sessions.insert("pending".into(), Session { renderer: None, ..game(now, SECOND) });
        bridge.finish("slow", now, true);
        bridge.finish("slow", now - Duration::from_secs(1), false);
        bridge.tick(now + Duration::from_secs(181), None, Some((1, pressed)));
        assert!(bridge.sessions.contains_key("slow") && !bridge.sessions.contains_key("pending"));
        assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
        bridge.finish("slow", now, false);
        assert!(bridge.device.is_none());
    }

    #[test]
    fn only_a_driver_failure_reopens_the_device_and_neutralizes_held_input() {
        let now = Instant::now();
        let mut bridge = playing(now);
        bridge.device.as_mut().unwrap().failed = true;
        assert_eq!(bridge.tick(now, Some(FIRST), Some((1, pressed))), [0; 4]);
        bridge.tick(now + Duration::from_millis(999), Some(FIRST), Some((1, pressed)));
        assert!(bridge.device.is_none());
        bridge.tick(now + Duration::from_secs(1), Some(FIRST), Some((1, pressed)));
        assert_eq!(bridge.device.as_ref().unwrap().last, XboxInput::default());
    }

    #[test]
    fn distinguishes_input_ownership_from_delivery() {
        assert_eq!(pad_state(false, false, false, false), "waiting for a confirmed renderer");
        assert_eq!(pad_state(true, false, false, false), "no eligible game in front");
        assert_eq!(pad_state(true, true, false, true), "another renderer is in front");
        assert_eq!(pad_state(true, true, true, false), "input active except controls held on return");
        assert_eq!(pad_state(true, true, true, true), "input gate open");
    }

    #[test]
    fn maps_face_dpad_and_axes_and_leaves_home_with_aster() {
        let axes = [1000, i16::MIN, -600, i16::MAX, -15, 32767];
        let input = XboxInput::from_sdl(|button| matches!(button, 0 | 5 | 12 | 14), |axis| axes[axis as usize]);
        assert_eq!(input.buttons, (1 << 12) | (1 << 1) | (1 << 3));
        assert_eq!(input.sticks, [1000, i16::MAX, -600, -32767]);
        assert_eq!(input.triggers, [0, 255]);
        let request = input.request(0x1234);
        assert_eq!(&request[..12], &[28, 0, 0, 0, 2, 0, 0, 0, 0x34, 0x12, 0, 0]);
        assert_eq!(&request[24..], &[0, 255, 0, 0]);
    }
}
