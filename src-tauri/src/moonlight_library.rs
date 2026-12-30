//! Optional library imports from a host already paired in the official Moonlight client.
//! Contract: moonlight-qt app/cli/listapps.cpp and commandlineparser.cpp: list HOST --csv;
//! app/cli/startstream.cpp: stream HOST APP matches the application name case-insensitively.
//! No Sunshine administration API, passwords, TLS bypass, pairing, shell, download, host
//! change, background polling, or execution of a host-provided command or artwork URL.
use std::collections::HashSet;
use std::net::IpAddr;
use std::path::PathBuf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

const PREFIX: &str = "moonlight-";
const MAX_OUTPUT: usize = 512 * 1024;
const MAX_APPS: usize = 1000;
const MAX_SELECTION: usize = 80;
const HEADER: &str = "Name, ID, HDR Support, App Collection Game, Hidden, Direct Launch, Boxart URL";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StreamApp {
    id: u32,
    name: String,
}

pub(crate) fn stream_id(id: &str) -> bool { id.starts_with(PREFIX) }

fn host_address(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() || value.len() > 253 || !value.is_ascii() { return None; }
    if let Ok(ip) = value.parse::<IpAddr>() {
        return (!ip.is_unspecified() && !ip.is_multicast()
            && ip != IpAddr::V4(std::net::Ipv4Addr::BROADCAST)).then(|| ip.to_string());
    }
    if value.bytes().all(|b| b.is_ascii_digit() || b == b'.') { return None; }
    if !value.split('.').all(|label| {
        let bytes = label.as_bytes();
        !bytes.is_empty() && bytes.len() <= 63
            && bytes[0].is_ascii_alphanumeric() && bytes[bytes.len()-1].is_ascii_alphanumeric()
            && bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-')
    }) { return None; }
    Some(value.to_ascii_lowercase())
}

fn valid_app_name(name: &str) -> bool {
    !name.is_empty() && name == name.trim() && name.chars().count() <= 180
        && !name.starts_with('-') && !name.chars().any(char::is_control)
}

/// Strict single-line CSV quoting from Moonlight (double quote escapes). Newlines
/// in a program name cannot be a safe stream argument, so such data is rejected.
fn csv_row(line: &str) -> Option<Vec<String>> {
    let mut fields = Vec::new();
    let mut chars = line.chars().peekable();
    loop {
        let mut field = String::new();
        if chars.peek() == Some(&'"') {
            chars.next();
            loop {
                match chars.next()? {
                    '"' if chars.peek() == Some(&'"') => { chars.next(); field.push('"'); }
                    '"' => break,
                    c => field.push(c),
                }
            }
            if chars.peek().is_some_and(|c| *c != ',') { return None; }
        } else {
            while let Some(&c) = chars.peek() {
                if c == ',' { break; }
                if c == '"' { return None; }
                field.push(chars.next()?);
            }
        }
        fields.push(field);
        if fields.len() > 7 { return None; }
        match chars.next() {
            None => return Some(fields),
            Some(',') => {},
            _ => return None,
        }
    }
}

fn parse_apps(text: &str) -> Result<Vec<StreamApp>, String> {
    if text.len() > MAX_OUTPUT { return Err("Invalid Moonlight app list".into()); }
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next() != Some(HEADER) { return Err("Invalid Moonlight app list".into()); }
    let mut seen_ids = HashSet::new();
    let mut seen_names = HashSet::new();
    let mut apps = Vec::new();
    for line in lines {
        let fields = csv_row(line).filter(|row| row.len() == 7).ok_or("Invalid Moonlight app list")?;
        let name = fields[0].as_str();
        let id = fields[1].parse::<u32>().ok().filter(|&id| id > 0 && id <= i32::MAX as u32)
            .ok_or("Invalid Moonlight app list")?;
        if !valid_app_name(name) || !fields[2..6].iter().all(|field| matches!(field.as_str(), "true" | "false"))
            || !seen_ids.insert(id) || !seen_names.insert(name.to_lowercase()) || seen_ids.len() > MAX_APPS {
            return Err("Invalid or ambiguous Moonlight app list".into());
        }
        // Direct Launch is a client preference for one default app, not an
        // eligibility flag. Hidden rows count for ambiguity but aren't offered.
        if fields[4] == "false" {
            apps.push(StreamApp { id, name: name.to_owned() });
        }
        // Deliberately discard boxart and all other data; no URL is opened.
    }
    Ok(apps)
}

fn selected_apps(current: &[StreamApp], selected: &[StreamApp]) -> Result<Vec<StreamApp>, String> {
    if selected.is_empty() || selected.len() > MAX_SELECTION { return Err("Invalid Moonlight selection".into()); }
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for item in selected {
        if !seen.insert(item.id) { return Err("Invalid Moonlight selection".into()); }
        let current = current.iter().find(|app| *app == item).ok_or("Moonlight app list changed")?;
        result.push(current.clone());
    }
    Ok(result)
}

fn entry_id(host: &str, app: &StreamApp) -> String {
    // Include the actual launch name; if a host changes a name, do not overwrite
    // an existing entry or its metadata. Explicit refresh may add a new entry.
    let mut hash = Sha256::new();
    hash.update(host.as_bytes());
    hash.update(b"\0");
    hash.update(app.id.to_le_bytes());
    hash.update(b"\0");
    hash.update(app.name.as_bytes());
    format!("{PREFIX}{:x}", hash.finalize())
}

fn stream_args(host: &str, name: &str) -> Vec<String> {
    vec!["stream".into(), host.to_owned(), name.to_owned()]
}

#[cfg(windows)]
fn client_path() -> Option<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows_sys::Win32::{System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, KF_FLAG_DONT_VERIFY, SHGetKnownFolderPath}};
    // Use trusted Windows Known Folder locations, not PATH or a
    // WebView/host-provided path, and refuse redirected/reparse escapes.
    for id in [FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86] {
        let mut raw = std::ptr::null_mut();
        let ok = unsafe { SHGetKnownFolderPath(&id, KF_FLAG_DONT_VERIFY as u32, std::ptr::null_mut(), &mut raw) } == 0;
        let root = (ok && !raw.is_null()).then(|| {
            let len = (0..).take_while(|&i| unsafe { *raw.add(i) } != 0).count();
            PathBuf::from(OsString::from_wide(unsafe { std::slice::from_raw_parts(raw, len) }))
        });
        unsafe { CoTaskMemFree(raw as _) };
        let Some(root) = root.filter(|path| path.is_absolute() && !path.to_string_lossy().starts_with(r"\\")) else { continue; };
        let relative = r"Moonlight Game Streaming\Moonlight.exe";
        let candidate = root.join(relative);
        let Ok(meta) = std::fs::symlink_metadata(&candidate) else { continue; };
        if !meta.file_type().is_file() { continue; }
        let (Ok(real_root), Ok(actual)) = (root.canonicalize(), candidate.canonicalize()) else { continue; };
        let expected = real_root.join(relative);
        if actual.as_os_str().eq_ignore_ascii_case(expected.as_os_str()) { return Some(candidate); }
    }
    None
}

#[cfg(not(windows))]
fn client_path() -> Option<PathBuf> { None }

async fn list_host(client: &PathBuf, host: &str) -> Result<Vec<StreamApp>, String> {
    use std::{process::Stdio, sync::OnceLock, time::Duration};
    use tokio::io::AsyncReadExt;
    static ONE_LIST: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    let _admitted = ONE_LIST.get_or_init(|| tokio::sync::Semaphore::new(1)).try_acquire()
        .map_err(|_| "Moonlight is already listing games")?;
    let mut child = tokio::process::Command::new(client).args(["list", host, "--csv"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn()
        .map_err(|_| "Moonlight unavailable")?;
    let stdout = child.stdout.take().ok_or("Moonlight unavailable")?;
    let mut bytes = Vec::new();
    let result = tokio::time::timeout(Duration::from_secs(30), async {
        stdout.take(MAX_OUTPUT as u64 + 1).read_to_end(&mut bytes).await.map_err(|_| "Moonlight unavailable")?;
        if bytes.len() > MAX_OUTPUT { return Err("Invalid Moonlight app list"); }
        let status = child.wait().await.map_err(|_| "Moonlight unavailable")?;
        if !status.success() { return Err("Moonlight unavailable"); }
        Ok(())
    }).await;
    match result {
        Ok(Ok(())) => {},
        Ok(Err(message)) => { let _ = child.kill().await; return Err(message.into()); }
        Err(_) => { let _ = child.kill().await; return Err("Moonlight unavailable".into()); }
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "Invalid Moonlight app list encoding")?;
    parse_apps(text)
}

#[tauri::command]
pub(crate) async fn list_moonlight_apps(host: String) -> Result<Vec<StreamApp>, String> {
    let host = host_address(&host).ok_or("Invalid Moonlight host")?;
    let client = client_path().ok_or("Moonlight unavailable")?;
    list_host(&client, &host).await
}

#[tauri::command]
pub(crate) async fn import_moonlight_apps(app: AppHandle, host: String, selected: Vec<StreamApp>) -> Result<Vec<crate::model::Game>, String> {
    let host = host_address(&host).ok_or("Invalid Moonlight host")?;
    if selected.is_empty() || selected.len() > MAX_SELECTION { return Err("Invalid Moonlight selection".into()); }
    let client = client_path().ok_or("Moonlight unavailable")?;
    // Re-check the user's explicit preview selection against the host. A
    // changed or disappeared app must not become a different launch target.
    let current = list_host(&client, &host).await?;
    let prepared = selected_apps(&current, &selected)?;
    let path = client.to_string_lossy().to_string();
    let state = app.state::<crate::AppState>();
    {
        let mut cache = state.cache.lock().unwrap_or_else(|error| error.into_inner());
        let mut user = state.user.lock().unwrap_or_else(|error| error.into_inner());
        let old_len = user.custom.len();
        let mut added = Vec::new();
        for entry in prepared {
            let id = entry_id(&host, &entry);
            let key = format!("custom:{id}");
            if user.custom.iter().any(|game| game.id == id) || user.meta.contains_key(&key)
                || cache.library.iter().any(|game| game.id == key) { continue; }
            let custom = crate::store::CustomGame { id, name: entry.name.clone(), path: path.clone(),
                args: stream_args(&host, &entry.name), rom_path: None, emulator_profile: None, target: None };
            let game = crate::library::custom_game(&custom);
            let meta = user.meta.entry(game.id.clone()).or_default();
            meta.added_at = Some(crate::model::now());
            meta.user_tag = Some("Moonlight".into());
            user.custom.push(custom);
            added.push(game);
        }
        if !added.is_empty() {
            if let Err(error) = state.save_user_checked(&user) {
                user.custom.truncate(old_len);
                for game in &added { user.meta.remove(&game.id); }
                return Err(error);
            }
            cache.library.extend(added);
            cache.library.sort_by_cached_key(|game| crate::library::sort_key(&game.name));
            state.save_cache(&cache);
        }
    }
    Ok(crate::snapshot(&state))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(name: &str, id: u32, hidden: bool) -> String {
        format!("\"{}\",{id},false,false,{hidden},false,\"https://example.invalid/ignore\"\n", name.replace('"', "\"\""))
    }
    #[test]
    fn host_is_an_address_not_url_or_option() {
        for good in ["gaming-pc", "192.168.1.8", "2001:db8::1", "lan.example.test", "abc-def"] {
            assert!(host_address(good).is_some(), "{good}");
        }
        for bad in ["--help", "https://host", "host:47990", "user@host", "host/other", "host name",
            "host\nname", "a..b", "999.1.1.1", "0.0.0.0", "224.1.2.3", "255.255.255.255"] {
            assert!(host_address(bad).is_none(), "{bad}");
        }
    }
    #[test]
    fn csv_preserves_quoted_names_ignores_url_and_hidden_rows() {
        let text = format!("{HEADER}\r\n{}{}", row("Game, \"Edition\"", 1, false), row("Hidden", 2, true));
        assert_eq!(parse_apps(&text).unwrap(), vec![StreamApp { id: 1, name: "Game, \"Edition\"".into() }]);
        assert_eq!(stream_args("host", "Game, \"Edition\""), ["stream", "host", "Game, \"Edition\""]);
    }
    #[test]
    fn bad_or_ambiguous_lists_do_not_supply_launch_targets() {
        for text in [
            format!("{HEADER}\n{}{}", row("Game", 1, false), row("game", 2, true)),
            format!("{HEADER}\n{}{}", row("Game", 1, false), row("Other", 1, false)),
            format!("{HEADER}\n{}", row("--quit", 1, false)),
            format!("{HEADER}\n{}", row("Game\nInjected", 1, false)),
            format!("{HEADER}\n\"Unterminated,1,false,false,false,false,"),
            format!("{HEADER}\nGame,0,false,false,false,false,"),
            "Establishing connection...".into(),
        ] { assert!(parse_apps(&text).is_err(), "{text}"); }
    }
    #[test]
    fn selection_is_rechecked_against_fresh_catalog() {
        let old = StreamApp { id: 1, name: "Game".into() };
        let changed = StreamApp { id: 1, name: "Another game".into() };
        assert_eq!(selected_apps(&[old.clone()], &[old.clone()]).unwrap(), vec![old.clone()]);
        assert!(selected_apps(&[changed], &[old.clone()]).is_err());
        assert!(selected_apps(&[old.clone()], &[old.clone(), old.clone()]).is_err());
        assert!(selected_apps(&[], &[old]).is_err());
    }
    #[test]
    fn stable_ids_bind_host_app_id_and_exact_launch_name() {
        let app = StreamApp { id: 1, name: "Game".into() };
        let id = entry_id("host", &app);
        assert!(stream_id(&id));
        assert_eq!(id, entry_id("host", &app));
        assert_ne!(id, entry_id("other", &app));
        assert_ne!(id, entry_id("host", &StreamApp { id: 2, ..app.clone() }));
        assert_ne!(id, entry_id("host", &StreamApp { name: "Renamed".into(), ..app }));
    }
}
