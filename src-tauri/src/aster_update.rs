//! «Aster updates» in Settings: the latest GitHub release of Aster, its notes, and installing it.
//!
//! The check reads `releases/latest` of the public repository. Installing downloads the release's setup
//! (`*Setup*.exe`), checks its size and the SHA-256 GitHub publishes for it, and starts it elevated with
//! `--update`: the setup installs over the current folder without a window and writes its progress to a
//! file Aster reads, so the player sees one bar. Aster keeps running meanwhile (the setup moves aside the
//! files Aster holds open), and restarts afterwards with `restart`, in the mode it is in.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use reqwest::Url;

const MAX_SETUP_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_RELEASE_BYTES: u64 = 2 * 1024 * 1024;
static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const REPOSITORY: &str = "LoZazaMastro/Aster";
pub const RELAUNCH: &str = "--relaunch-after";
/// The exit code that asks the sign-in launcher (shell_mode.rs) to start Aster again: an unclean exit after
/// Aster has been running is restarted, not answered with the desktop.
const RESTART_EXIT: i32 = 75;

const CHECK_ERROR: &str = "Couldn't reach GitHub to check for updates";
const NO_INSTALLER: &str = "This release has no installer for Windows yet";
const DOWNLOAD_ERROR: &str = "The update couldn't be downloaded";
const DAMAGED: &str = "The downloaded update is damaged. Try again";
const DECLINED: &str = "Windows didn't get permission to install the update";
const INSTALL_ERROR: &str = "The update couldn't be installed";
#[cfg(windows)]
const BLOCKED: &str = "Windows blocked the update. Download it from Aster's page on GitHub";
const RESTART_ERROR: &str = "Aster couldn't restart. Close it and open it again";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub version: String,
    pub notes: String,
    pub published: Option<String>,
    pub url: String,
    pub size: u64,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub current: String,
    /// The latest release, when it is newer than this copy.
    pub release: Option<Release>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "phase")]
pub enum UpdateEvent {
    /// `share`: 0..=1 of the whole update (download, then installation).
    Progress { share: f64 },
    Installing,
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

/// "v1.2.3", "1.2" → [1, 2, 3] / [1, 2, 0]. Anything after a '-' or '+' (pre-release, build) is ignored.
fn version_parts(text: &str) -> Option<[u64; 3]> {
    let core = text.trim().trim_start_matches(['v', 'V']).split(['-', '+']).next()?;
    let mut parts = [0u64; 3];
    let mut count = 0;
    for (index, piece) in core.split('.').enumerate() {
        if index >= 3 { return None; }
        parts[index] = piece.parse().ok()?;
        count += 1;
    }
    (count > 0).then_some(parts)
}

pub fn newer(candidate: &str, current: &str) -> bool {
    matches!((version_parts(candidate), version_parts(current)), (Some(a), Some(b)) if a > b)
}

fn setup_asset(assets: &[GithubAsset]) -> Option<&GithubAsset> {
    let installer = |asset: &&GithubAsset| {
        let name = asset.name.to_ascii_lowercase();
        name.ends_with(".exe") && name.contains("setup")
    };
    assets.iter().find(installer)
}

fn https_origin(url: &Url, host: &str) -> bool {
    url.scheme() == "https" && url.host_str() == Some(host)
        && url.username().is_empty() && url.password().is_none()
        && url.port_or_known_default() == Some(443)
}

fn published_setup_url(url: &Url) -> bool {
    if !https_origin(url, "github.com") || url.query().is_some() || url.fragment().is_some() { return false; }
    let Some(parts) = url.path_segments().map(|parts| parts.collect::<Vec<_>>()) else { return false; };
    parts.len() == 6 && parts[0].eq_ignore_ascii_case("LoZazaMastro") && parts[1].eq_ignore_ascii_case("Aster")
        && parts[2] == "releases" && parts[3] == "download" && !parts[4].is_empty() && !parts[5].is_empty()
}

fn download_redirect(url: &Url) -> bool {
    published_setup_url(url) || ["release-assets.githubusercontent.com", "objects.githubusercontent.com",
        "github-releases.githubusercontent.com"].iter().any(|host| https_origin(url, host))
}

fn valid_release(release: &Release) -> bool {
    (1..=MAX_SETUP_BYTES).contains(&release.size)
        && release.sha256.as_deref().is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        && Url::parse(&release.url).is_ok_and(|url| published_setup_url(&url))
}

/// A UI snapshot is not the authority for an elevated installation. Install only the currently
/// published release, rechecked over HTTPS in the native process. A changed release asks for a fresh check.
fn confirmed_release(requested: &Release, latest: Option<Release>, current: &str) -> Result<Release, String> {
    let release = latest.ok_or(INSTALL_ERROR)?;
    if !newer(&release.version, current) || !valid_release(&release) || requested.version != release.version
        || requested.url != release.url || requested.size != release.size || requested.sha256 != release.sha256 {
        return Err(INSTALL_ERROR.into());
    }
    Ok(release)
}

fn bounded_total(received: u64, chunk: usize, limit: u64) -> Option<u64> {
    received.checked_add(u64::try_from(chunk).ok()?).filter(|&next| next <= limit)
}

fn release_from(github: GithubRelease) -> Result<Option<Release>, String> {
    if github.draft || github.prerelease { return Ok(None); }
    let Some(version) = version_parts(&github.tag_name) else { return Ok(None) };
    let asset = setup_asset(&github.assets).ok_or(NO_INSTALLER)?;
    let sha256 = asset.digest.as_deref().and_then(|digest| digest.strip_prefix("sha256:"))
        .filter(|hex| hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase);
    let release = Release {
        version: format!("{}.{}.{}", version[0], version[1], version[2]),
        notes: github.body.unwrap_or_default(),
        published: github.published_at,
        url: asset.browser_download_url.clone(),
        size: asset.size,
        sha256,
    };
    if !valid_release(&release) { return Err(DAMAGED.into()); }
    Ok(Some(release))
}

fn client(version: &str, download: bool) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("Aster/{version} (game launcher; +https://github.com/{REPOSITORY})"))
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            let url = attempt.url();
            let allowed = if download { download_redirect(url) } else { https_origin(url, "api.github.com") };
            if allowed && attempt.previous().len() < 5 { attempt.follow() } else { attempt.stop() }
        }))
        .build().map_err(|_| (if download { DOWNLOAD_ERROR } else { CHECK_ERROR }).to_owned())
}

pub async fn check(current: String) -> Result<UpdateCheck, String> {
    let address = format!("https://api.github.com/repos/{REPOSITORY}/releases/latest");
    let mut response = client(&current, false)?.get(address).header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(15)).send().await
        .map_err(|error| { crate::log::warn(&format!("aster update: check failed: {error}")); CHECK_ERROR.to_owned() })?;
    // No release published yet: nothing to offer.
    if response.status() == reqwest::StatusCode::NOT_FOUND { return Ok(UpdateCheck { current, release: None }); }
    if !response.status().is_success() {
        crate::log::warn(&format!("aster update: GitHub answered {}", response.status()));
        return Err(CHECK_ERROR.into());
    }
    if response.content_length().is_some_and(|size| size > MAX_RELEASE_BYTES) { return Err(CHECK_ERROR.into()); }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CHECK_ERROR.to_owned())? {
        bounded_total(body.len() as u64, chunk.len(), MAX_RELEASE_BYTES).ok_or(CHECK_ERROR)?;
        body.extend_from_slice(&chunk);
    }
    let github: GithubRelease = serde_json::from_slice(&body).map_err(|_| CHECK_ERROR.to_owned())?;
    let release = release_from(github)?.filter(|release| newer(&release.version, &current));
    Ok(UpdateCheck { current, release })
}

fn updates_folder() -> PathBuf {
    crate::paths::get().cache().join("Updates")
}

/// A fresh, uniquely named directory for one update. Never purge another attempt's files.
struct Staging(PathBuf);
impl Staging {
    fn create(root: &Path) -> Result<Self, String> {
        use crate::emulators::rom_discovery::plain_path;
        if !root.is_absolute() || root.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
            return Err(DOWNLOAD_ERROR.into());
        }
        let ancestors: Vec<_> = root.ancestors().collect();
        for path in ancestors.into_iter().rev() {
            match std::fs::symlink_metadata(path) {
                Ok(_) if plain_path(path) && path.is_dir() => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    std::fs::create_dir(path).map_err(|_| DOWNLOAD_ERROR)?;
                }
                _ => return Err(DOWNLOAD_ERROR.into()),
            }
        }
        if !root.ancestors().all(|path| plain_path(path) && path.is_dir()) {
            return Err(DOWNLOAD_ERROR.into());
        }
        let mut nonce = [0; 16];
        getrandom::getrandom(&mut nonce).map_err(|_| DOWNLOAD_ERROR)?;
        let folder = root.join(format!("update-{:032x}", u128::from_le_bytes(nonce)));
        std::fs::create_dir(&folder).map_err(|_| DOWNLOAD_ERROR)?;
        Ok(Self(folder))
    }
}
impl Drop for Staging {
    fn drop(&mut self) {
        use crate::emulators::rom_discovery::plain_path;
        if !self.0.ancestors().all(|path| plain_path(path) && path.is_dir()) { return; }
        for name in ["Aster-Setup.exe", "Aster-Setup.part", "install-progress.txt"] {
            let path = self.0.join(name);
            if plain_path(&path) && path.is_file() { let _ = std::fs::remove_file(path); }
        }
        let _ = std::fs::remove_dir(&self.0);
    }
}

/// Download only the native-verified release, refusing oversized data before writing it.
async fn download(release: &Release, current: &str, folder: &Path, progress: impl Fn(f64)) -> Result<PathBuf, String> {
    use futures::StreamExt;
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncWriteExt;
    if !valid_release(release) { return Err(DAMAGED.into()); }
    let target = folder.join("Aster-Setup.exe");
    let partial = target.with_extension("part");
    let response = client(current, true)?.get(&release.url).timeout(Duration::from_secs(60 * 60)).send().await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| { crate::log::warn(&format!("aster update: download failed: {}", error.without_url())); DOWNLOAD_ERROR.to_owned() })?;
    if !response.status().is_success() || !download_redirect(response.url())
        || response.content_length().is_some_and(|size| size != release.size) {
        return Err(DAMAGED.into());
    }
    let mut file = tokio::fs::OpenOptions::new().write(true).create_new(true).open(&partial).await.map_err(|_| DOWNLOAD_ERROR)?;
    let mut hash = Sha256::new();
    let mut received = 0u64;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| { crate::log::warn(&format!("aster update: download broke off: {}", error.without_url())); DOWNLOAD_ERROR.to_owned() })?;
        received = bounded_total(received, chunk.len(), release.size).ok_or(DAMAGED)?;
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(|_| DOWNLOAD_ERROR)?;
        progress(received as f64 / release.size as f64);
    }
    file.flush().await.map_err(|_| DOWNLOAD_ERROR)?;
    drop(file);
    let digest = format!("{:x}", hash.finalize());
    if received != release.size || release.sha256.as_deref() != Some(digest.as_str()) {
        return Err(DAMAGED.into());
    }
    tokio::fs::rename(&partial, &target).await.map_err(|_| DOWNLOAD_ERROR)?;
    Ok(target)
}

/// Reopen and verify the actual executable just before starting it. On Windows hold a read-only
/// handle that denies write/delete sharing while setup runs. This does not replace publisher signing.
fn verified_setup(setup: &Path, size: u64, expected: &str) -> Result<std::fs::File, String> {
    use crate::emulators::rom_discovery::plain_path;
    use sha2::{Digest, Sha256};
    use std::io::Read;
    if !(1..=MAX_SETUP_BYTES).contains(&size) || !setup.ancestors().skip(1).all(|p| plain_path(p) && p.is_dir())
        || !plain_path(setup) || !setup.is_file() { return Err(DAMAGED.into()); }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    }
    let mut file = options.open(setup).map_err(|_| DAMAGED)?;
    if !file.metadata().is_ok_and(|meta| meta.is_file() && meta.len() == size) { return Err(DAMAGED.into()); }
    let mut reader = (&mut file).take(size + 1);
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let read = reader.read(&mut buffer).map_err(|_| DAMAGED)?;
        if read == 0 { break; }
        hash.update(&buffer[..read]);
    }
    if reader.limit() != 1 || format!("{:x}", hash.finalize()) != expected { return Err(DAMAGED.into()); }
    drop(reader);
    Ok(file)
}

/// Share of the bar given to the download; the installation fills the rest.
const DOWNLOAD_SHARE: f64 = 0.6;

pub async fn install(release: Release, current: String, events: tauri::ipc::Channel<UpdateEvent>) -> Result<(), String> {
    let lock = INSTALLING.try_lock().map_err(|_| INSTALL_ERROR)?;
    let latest = check(current.clone()).await?.release;
    let release = confirmed_release(&release, latest, &current)?;
    let staging = Staging::create(&updates_folder())?;
    let report = |share: f64| { let _ = events.send(UpdateEvent::Progress { share }); };
    report(0.0);
    let setup = download(&release, &current, &staging.0, |share| report(share * DOWNLOAD_SHARE)).await?;
    let _ = events.send(UpdateEvent::Installing);
    crate::log::info(&format!("aster update: installing {}", release.version));
    let progress = staging.0.join("install-progress.txt");
    let (size, digest) = (release.size, release.sha256.clone().ok_or(DAMAGED)?);
    let events_for_install = events.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _lock = lock;
        let _staging = staging;
        let _verified = verified_setup(&setup, size, &digest)?;
        native::run_setup(&setup, &progress, |percent| {
            let _ = events_for_install.send(UpdateEvent::Progress { share: DOWNLOAD_SHARE + (1.0 - DOWNLOAD_SHARE) * percent });
        })
    }).await.map_err(|_| INSTALL_ERROR.to_owned())?;
    match result {
        Ok(code) => {
            crate::log::info(&format!("aster update: {} installed (setup exit {code})", release.version));
            report(1.0);
            Ok(())
        }
        Err(error) => Err(error),
    }
}

/// Starts this Aster again once the update is installed, in the mode it is in now.
pub fn restart(app: &tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        // Started by Windows as this account's shell: the launcher starts Aster again after an unclean exit.
        if crate::shell_mode::launched_as_shell() {
            crate::log::info("aster update: restarting through the sign-in launcher");
            app.exit(RESTART_EXIT);
            return Ok(());
        }
        let mode = if crate::gaming_mode::active() { "--gaming-mode" } else { "--desktop-mode" };
        let exe = std::env::current_exe().map_err(|_| RESTART_ERROR.to_owned())?;
        std::process::Command::new(&exe).args([RELAUNCH, &std::process::id().to_string(), mode]).spawn()
            .map_err(|error| { crate::log::warn(&format!("aster update: relaunch helper not started: {error}")); RESTART_ERROR.to_owned() })?;
        // Aster holds this session's desktop: the copy that follows takes it over, so Explorer must not come back
        // in between. The helper opens it if that copy doesn't start.
        if crate::shell_mode::uses_live_shell() { crate::shell_mode::hand_over_desktop(); }
        crate::log::info(&format!("aster update: restarting in {mode}"));
        app.exit(0);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        app.restart();
    }
}

/// `aster.exe --relaunch-after <pid> <mode>`: waits for that Aster to end, then starts Aster in `mode`.
pub fn relaunch_from_command_line() {
    #[cfg(windows)]
    {
        let mut args = std::env::args().skip(2);
        let Some(pid) = args.next().and_then(|pid| pid.parse::<u32>().ok()) else { return };
        let mode = match args.next().as_deref() { Some("--gaming-mode") => "--gaming-mode", _ => "--desktop-mode" };
        native::wait_for_exit(pid, std::time::Duration::from_secs(30));
        let Ok(exe) = std::env::current_exe() else { return };
        let started = std::process::Command::new(&exe).arg(mode).spawn();
        let gaming = mode == "--gaming-mode";
        let failed = match started {
            Err(_) => true,
            // A copy that ends at once never took the desktop over.
            Ok(mut child) => {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
                loop {
                    if let Ok(Some(_)) = child.try_wait() { break true; }
                    if std::time::Instant::now() >= deadline { break false; }
                    std::thread::sleep(std::time::Duration::from_millis(250));
                }
            }
        };
        if failed && gaming && !crate::shell_mode::desktop_open() {
            let _ = crate::shell_mode::open_desktop();
            // Explorer can take minutes to open: its desktop is still locked when it appears.
            let limit = std::time::Instant::now() + std::time::Duration::from_secs(180);
            while !crate::shell_mode::desktop_open() {
                if std::time::Instant::now() >= limit { return; }
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
            crate::shell_mode::lock_after_gaming_mode();
        }
    }
}

#[cfg(windows)]
mod native {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::Path;
    use std::time::Duration;

    pub fn wait_for_exit(pid: u32, limit: Duration) {
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
        let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if process.is_null() { return; }
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        unsafe { WaitForSingleObject(process.as_raw_handle(), limit.as_millis().min(u32::MAX as u128) as u32) };
    }

    /// Runs `setup --update <progress file>` elevated and waits for it, passing its percentage on as 0..=1.
    pub fn run_setup(setup: &Path, progress: &Path, report: impl Fn(f64)) -> Result<u32, String> {
        use base64::Engine;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::{
            Foundation::{GetLastError, ERROR_CANCELLED, WAIT_TIMEOUT},
            System::Threading::{GetExitCodeProcess, WaitForSingleObject},
            UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW},
        };
        let _ = std::fs::remove_file(progress);
        let wide = |text: &std::ffi::OsStr| text.encode_wide().chain([0]).collect::<Vec<u16>>();
        let place = base64::engine::general_purpose::STANDARD.encode(progress.to_string_lossy().as_bytes());
        let (file, verb, arguments) = (wide(setup.as_os_str()), wide("runas".as_ref()), wide(format!("--update {place}").as_ref()));
        let process = unsafe {
            let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
            info.lpVerb = verb.as_ptr();
            info.lpFile = file.as_ptr();
            info.lpParameters = arguments.as_ptr();
            if ShellExecuteExW(&mut info) == 0 {
                let error = GetLastError();
                crate::log::warn(&format!("aster update: setup not started, error {error}"));
                return Err(if error == ERROR_CANCELLED { super::DECLINED }
                    else if crate::launcher::blocked_by_windows(error as i32) { super::BLOCKED }
                    else { super::INSTALL_ERROR }.into());
            }
            if info.hProcess.is_null() { return Err(super::INSTALL_ERROR.into()); }
            OwnedHandle::from_raw_handle(info.hProcess)
        };
        // Permission given: the screen stops asking for it.
        report(0.0);
        let mut last = -1.0;
        while unsafe { WaitForSingleObject(process.as_raw_handle(), 250) } == WAIT_TIMEOUT {
            if let Some(percent) = std::fs::read_to_string(progress).ok().and_then(|text| text.trim().parse::<f64>().ok()) {
                let share = (percent / 100.0).clamp(0.0, 1.0);
                if share > last { last = share; report(share); }
            }
        }
        let mut code = 1u32;
        unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut code) };
        let _ = std::fs::remove_file(progress);
        match code {
            0 | 3010 => Ok(code),
            1602 | 1223 => Err(super::DECLINED.into()),
            other => {
                crate::log::warn(&format!("aster update: setup ended with {other}"));
                Err(super::INSTALL_ERROR.into())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_by_number() {
        assert!(newer("v1.0.10", "1.0.9"));
        assert!(newer("2.0", "1.9.9"));
        assert!(!newer("v1.0.0", "1.0.0"));
        assert!(!newer("1.0.0-beta", "1.0.0"));
        assert!(!newer("latest", "1.0.0"));
        assert!(!newer("1.2.3.4", "1.0.0"));
    }

    fn asset(name: &str, digest: Option<&str>) -> GithubAsset {
        GithubAsset { name: name.into(), browser_download_url: format!("https://github.com/LoZazaMastro/Aster/releases/download/v1.1.0/{}", name.replace(' ', "%20")), size: 10, digest: digest.map(Into::into) }
    }

    #[test]
    fn the_setup_is_the_release_asset() {
        let digest = format!("sha256:{}", "A".repeat(64));
        let github = GithubRelease { tag_name: "v1.1.0".into(), body: Some("## New\n- Thing".into()), published_at: None, draft: false, prerelease: false,
            assets: vec![asset("Aster-1.1.0.msi", None), asset("Aster Setup.exe", Some(&digest))] };
        let release = release_from(github).unwrap().unwrap();
        assert_eq!(release.version, "1.1.0");
        assert!(release.url.ends_with("Aster%20Setup.exe"));
        assert_eq!(release.sha256.as_deref(), Some("a".repeat(64).as_str()));
    }

    #[test]
    fn release_requires_an_authoritative_url_size_and_digest() {
        let digest = format!("sha256:{}", "a".repeat(64));
        let github = |asset| GithubRelease { tag_name: "v1.1.0".into(), body: None, published_at: None,
            draft: false, prerelease: false, assets: vec![asset] };
        let latest = release_from(github(asset("Aster-Setup.exe", Some(&digest)))).unwrap().unwrap();
        assert_eq!(confirmed_release(&latest, Some(latest.clone()), "1.0.0"), Ok(latest.clone()));
        let mut changed = latest.clone();
        changed.size += 1;
        assert!(confirmed_release(&changed, Some(latest.clone()), "1.0.0").is_err());
        assert!(confirmed_release(&latest, Some(latest.clone()), "1.1.0").is_err());
        assert!(confirmed_release(&latest, None, "1.0.0").is_err());
        assert!(release_from(github(asset("Aster-Setup.exe", None))).is_err());
        let mut oversized = asset("Aster-Setup.exe", Some(&digest));
        oversized.size = MAX_SETUP_BYTES + 1;
        assert!(release_from(github(oversized)).is_err());
    }

    #[test]
    fn download_origin_and_byte_budget_are_bounded() {
        let url = Url::parse("https://github.com/LoZazaMastro/Aster/releases/download/1.3.6/Aster-Setup.exe").unwrap();
        assert!(published_setup_url(&url));
        assert!(download_redirect(&Url::parse("https://release-assets.githubusercontent.com/file?signature=example").unwrap()));
        assert!(!download_redirect(&Url::parse("https://example.invalid/synthetic").unwrap()));
        assert_eq!(bounded_total(8, 2, 10), Some(10));
        assert_eq!(bounded_total(8, 3, 10), None);
        assert_eq!(bounded_total(u64::MAX, 1, u64::MAX), None);
    }

    #[test]
    fn file_is_checked_again_before_execution_and_staging_is_isolated() {
        use sha2::{Digest, Sha256};
        let root = std::env::temp_dir();
        let staging = Staging::create(&root).unwrap();
        let other = Staging::create(&root).unwrap();
        assert_ne!(staging.0, other.0);
        let path = staging.0.join("Aster-Setup.exe");
        let digest = format!("{:x}", Sha256::digest(b"abc"));
        std::fs::write(&path, b"abc").unwrap();
        assert!(verified_setup(&path, 3, &digest).is_ok());
        std::fs::write(&path, b"abd").unwrap();
        assert!(verified_setup(&path, 3, &digest).is_err());
        assert!(verified_setup(&path, 4, &digest).is_err());
        let dir = staging.0.clone();
        drop(staging);
        assert!(!dir.exists());
        assert!(other.0.exists());
    }

    #[test]
    fn drafts_and_prereleases_are_not_offered() {
        let github = GithubRelease { tag_name: "v9.0.0".into(), body: None, published_at: None, draft: false, prerelease: true, assets: vec![asset("Aster Setup.exe", None)] };
        assert_eq!(release_from(github), Ok(None));
    }
}
