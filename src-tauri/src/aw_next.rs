//! Explicit, read-only view of Achievement Watcher Next's documented bridge v1.
//! Contract: https://shirowwww.github.io/Achievement-Watcher-Next/notifications.html (bridge-game v1).
//! Never launch or install AW Next, read its account files, change games or
//! subscribe to notifications. The user's one action is the only caller.
use futures::{SinkExt, StreamExt};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::time::Duration;
use tauri::State;
use tokio_tungstenite::tungstenite::{protocol::WebSocketConfig, Message};

const LIMIT: usize = 512 * 1024;
const REQUEST_ID: &str = "aster-local-game";

fn eligible_exe(path: &str) -> bool {
    let bytes = path.as_bytes();
    // Only an absolute drive-letter Windows executable. No URI, UNC, device
    // path, environment expansion, ROM or user-supplied launch arguments.
    bytes.len() > 7 && bytes.len() <= 32768
        && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'/' | b'\\')
        && !path.chars().any(|c| c.is_control())
        && path[3..].split(['\\', '/']).all(|part| !part.is_empty() && part != "." && part != ".." && !part.contains(':'))
        && path.to_ascii_lowercase().ends_with(".exe")
}

async fn read_bridge(exe: &str) -> Result<String, String> {
    let address = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 8082));
    // Direct numeric TCP address, without a proxy, redirects, DNS, authentication,
    // a remote host supplied by data, or a request to AW Next's repair endpoints.
    let stream = tokio::net::TcpStream::connect(address).await.map_err(|_| "AW Next unavailable")?;
    let config = WebSocketConfig::default().max_message_size(Some(LIMIT)).max_frame_size(Some(LIMIT))
        .max_write_buffer_size(LIMIT);
    let (mut socket, _) = tokio_tungstenite::client_async_with_config(
        "ws://127.0.0.1:8082", stream, Some(config)).await.map_err(|_| "AW Next unavailable")?;
    let request = serde_json::json!({"cmd":"bridge-game", "id":REQUEST_ID, "exe":exe});
    socket.send(Message::text(request.to_string())).await.map_err(|_| "AW Next unavailable")?;
    for _ in 0..32 {
        match socket.next().await {
            Some(Ok(Message::Text(text))) => {
                let frame: serde_json::Value = match serde_json::from_str(text.as_str()) {
                    Ok(value) => value, Err(_) => continue,
                };
                if frame.get("cmd").and_then(serde_json::Value::as_str) == Some("bridge-game")
                    && frame.get("id").and_then(serde_json::Value::as_str) == Some(REQUEST_ID) {
                    // The WebView validates version, game identity, fields and count
                    // before showing the isolated read-only snapshot.
                    return Ok(text.to_string());
                }
            }
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
            _ => {}
        }
    }
    Err("AW Next unavailable".into())
}

#[tauri::command]
pub(crate) async fn read_aw_next_local_game(state: State<'_, crate::AppState>, id: String) -> Result<String, String> {
    // Look only at the existing, cached local game. No snapshot/network refresh,
    // no account/credential read and no arbitrary executable from the WebView.
    let exe = {
        let cache = state.cache.lock().unwrap_or_else(|error| error.into_inner());
        let game = cache.library.iter().find(|game| game.id == id && game.source == "custom" && !crate::moonlight_library::stream_id(&game.source_id)
            && game.installed && !game.is_app() && game.site.is_none()
            && game.emulation_platform.is_none() && game.emulated_title_path.is_none())
            .ok_or("AW Next unavailable")?;
        match &game.launch {
            crate::model::Launch::Exe { path, .. } if eligible_exe(path) => path.clone(),
            _ => return Err("AW Next unavailable".into()),
        }
    };
    tokio::time::timeout(Duration::from_secs(3), read_bridge(&exe))
        .await.map_err(|_| "AW Next unavailable".to_string())?
}

#[cfg(test)]
mod tests {
    use super::eligible_exe;

    #[test]
    fn only_absolute_drive_letter_executables_match() {
        for good in [r"C:\Games\Example\game.exe", "D:/Games/Example/GAME.EXE", "C:/game.exe", r"Z:\A B\เกม.exe"] {
            assert!(eligible_exe(good), "{good}");
        }
        for bad in ["game.exe", "C:game.exe", r"\\server\share\game.exe",
            r"\\?\C:\game.exe", "steam://run/1", "C:/Games/../game.exe", "C:/Games//game.exe",
            "C:/Games/game.bat", "C:/Games/game.exe:ads", "C:/Games/game.exe\n", "C:/Games/game.exe --flag"] {
            assert!(!eligible_exe(bad), "{bad}");
        }
    }
}
