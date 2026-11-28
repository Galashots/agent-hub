use serde::Deserialize;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::webview::Cookie;

type Result<T> = std::result::Result<T, &'static str>;
const OFFLINE: &str = "Your room is offline. Start its Agent Hub server, then try again.";
const UNEXPECTED: &str = "The service on this port could not be verified as your Agent Hub room.";

#[derive(Clone, Deserialize)]
pub struct Settings {
    pub port: u16,
    #[cfg_attr(not(windows), allow(dead_code))]
    directory: Option<PathBuf>,
}

impl Settings {
    pub fn load(dir: &Path, sandbox: bool) -> Result<Self> {
        let name = if sandbox {
            "sandbox.json"
        } else {
            "connection.json"
        };
        let settings: Self = match fs::read(dir.join(name)) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "The room connection file is invalid.")?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self {
                port: if sandbox { 18791 } else { 18790 },
                directory: None,
            },
            Err(_) => return Err("The room connection file could not be read."),
        };
        if settings.port == 0
            || (sandbox && settings.port == 18790)
            || settings
                .directory
                .as_ref()
                .is_some_and(|p| !p.is_absolute())
        {
            return Err("Check the port and absolute room directory in the connection file.");
        }
        Ok(settings)
    }

    pub fn connect(&self) -> Result<Option<Cookie<'static>>> {
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, self.port);
        let dial = || TcpStream::connect_timeout(&address.into(), Duration::from_secs(3));
        let mut socket = match dial() {
            Ok(socket) => socket,
            #[cfg(windows)]
            Err(error) if error.kind() == std::io::ErrorKind::ConnectionRefused => {
                let root = self.directory.as_deref().ok_or(OFFLINE)?;
                match room_script(include_str!("start-room.ps1"), root, self.port, 0) {
                    Some(0) => dial().map_err(|_| OFFLINE)?,
                    Some(2) => return Err("The configured directory is missing its existing room or sign-in file. Check the room directory and try again."),
                    Some(4) => return Err("Node.js is required to start this room. Install Node.js or start the room on this PC, then try again."),
                    Some(5) => return Err("This room already has a server process. Check its port in connection.json and try again."),
                    _ => return Err("Your room could not start. Check the room settings and try again."),
                }
            }
            Err(_) => return Err(OFFLINE),
        };
        socket
            .set_read_timeout(Some(Duration::from_secs(4)))
            .map_err(|_| OFFLINE)?;
        socket
            .set_write_timeout(Some(Duration::from_secs(4)))
            .map_err(|_| OFFLINE)?;
        #[cfg(windows)]
        if let Some(root) = &self.directory {
            verify_windows_owner(
                root,
                self.port,
                socket.local_addr().map_err(|_| UNEXPECTED)?.port(),
            )?;
            let token = fs::read_to_string(root.join("data/secret.token"))
                .map_err(|_| "Could not read the room's local sign-in file.")?;
            let body = serde_json::json!({"token": token.trim()}).to_string();
            write!(socket, "POST /api/auth/login HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", self.port, body.len(), body).map_err(|_| OFFLINE)?;
            let response = response(socket)?;
            return session_cookie(&response).map(Some);
        }
        write!(
            socket,
            "GET /health HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            self.port
        )
        .map_err(|_| OFFLINE)?;
        let response = response(socket)?;
        let (_, body) = response.split_once("\r\n\r\n").ok_or(UNEXPECTED)?;
        let health: serde_json::Value = serde_json::from_str(body).map_err(|_| UNEXPECTED)?;
        if health["service"] != "agent-hub" || health["ok"] != true {
            return Err(UNEXPECTED);
        }
        Ok(None)
    }
}

fn response(socket: TcpStream) -> Result<String> {
    let mut reader = BufReader::new(socket).take(32 * 1024);
    let mut status = String::new();
    reader.read_line(&mut status).map_err(|_| OFFLINE)?;
    if status.split_ascii_whitespace().nth(1) != Some("200") {
        return Err(
            "The Hub did not accept the connection. Check your room settings and try again.",
        );
    }
    let mut text = String::new();
    reader.read_to_string(&mut text).map_err(|_| OFFLINE)?;
    Ok(text)
}

#[cfg(any(windows, test))]
fn session_cookie(response: &str) -> Result<Cookie<'static>> {
    let (headers, _) = response.split_once("\r\n\r\n").ok_or(UNEXPECTED)?;
    let (name, value) = headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.eq_ignore_ascii_case("set-cookie"))
        .and_then(|(_, v)| v.trim().split(';').next()?.split_once('='))
        .ok_or(UNEXPECTED)?;
    let hex = |s: &str| s.bytes().all(|c| c.is_ascii_hexdigit());
    if !(name == "ahub_session"
        || name
            .strip_prefix("ahub_session_")
            .is_some_and(|s| s.len() == 20 && hex(s)))
        || value.len() != 64
        || !hex(value)
    {
        return Err(UNEXPECTED);
    }
    Ok(Cookie::build((name.to_owned(), value.to_owned()))
        .domain("127.0.0.1")
        .path("/")
        .http_only(true)
        .same_site(tauri::webview::cookie::SameSite::Strict)
        .build())
}

#[cfg(windows)]
fn verify_windows_owner(root: &Path, port: u16, client_port: u16) -> Result<()> {
    if room_script(include_str!("verify-owner.ps1"), root, port, client_port) == Some(0) {
        Ok(())
    } else {
        Err(UNEXPECTED)
    }
}

#[cfg(windows)]
fn room_script(script: &str, root: &Path, port: u16, client_port: u16) -> Option<i32> {
    use std::{
        os::windows::process::CommandExt,
        process::{Command, Stdio},
    };
    let shell = PathBuf::from(std::env::var_os("SystemRoot")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    Command::new(shell)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .env("AH_DESKTOP_ROOM", root)
        .env("AH_DESKTOP_PORT", port.to_string())
        .env("AH_DESKTOP_CLIENT", client_port.to_string())
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .ok()?
        .code()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_both_room_cookie_formats_but_rejects_unrelated_credentials() {
        let value = "a".repeat(64);
        for name in ["ahub_session", "ahub_session_0123456789abcdef0123"] {
            let response = format!("Set-Cookie: {name}={value}; HttpOnly; Path=/\r\n\r\n");
            let cookie = session_cookie(&response).unwrap();
            assert_eq!(cookie.name(), name);
            assert_eq!(cookie.http_only(), Some(true));
            assert_eq!(cookie.domain(), Some("127.0.0.1"));
        }
        assert!(session_cookie(&format!("Set-Cookie: other={value}\r\n\r\n")).is_err());
        assert!(session_cookie("Set-Cookie: ahub_session=invalid\r\n\r\n").is_err());
        assert!(session_cookie(&format!(
            "Header: value\r\n\r\nSet-Cookie: ahub_session={value}"
        ))
        .is_err());
    }
}
