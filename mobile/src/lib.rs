use std::sync::{Arc, RwLock};
#[cfg(desktop)]
use tauri::webview::NewWindowResponse;
use tauri::{window::Color, Manager, State, WebviewUrl, WebviewWindowBuilder};

const OBSIDIAN_BG: Color = Color(13, 14, 17, 255);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoomOrigin {
    pub scheme: String,
    pub host: String,
    pub port: Option<u16>,
}

impl RoomOrigin {
    pub fn from_url(url: &tauri::Url) -> Result<Self, &'static str> {
        if !matches!(url.scheme(), "http" | "https") {
            return Err("Only http:// and https:// Agent Hub rooms are supported.");
        }
        let Some(host) = url.host_str() else {
            return Err("Room URL is missing a host.");
        };
        if !url.username().is_empty() || url.password().is_some() {
            return Err("Remove embedded credentials from the room URL.");
        }
        Ok(Self {
            scheme: url.scheme().to_ascii_lowercase(),
            host: host.to_ascii_lowercase(),
            port: url.port_or_known_default(),
        })
    }

    pub fn parse(raw: &str) -> Result<Self, &'static str> {
        let parsed = tauri::Url::parse(raw.trim()).map_err(|_| "Invalid room URL.")?;
        Self::from_url(&parsed)
    }

    pub fn matches(&self, url: &tauri::Url) -> bool {
        url.username().is_empty()
            && url.password().is_none()
            && url.scheme().eq_ignore_ascii_case(&self.scheme)
            && url
                .host_str()
                .is_some_and(|h| h.eq_ignore_ascii_case(&self.host))
            && url.port_or_known_default() == self.port
    }

    pub fn display_origin(&self) -> String {
        let default_port = match self.scheme.as_str() {
            "http" => Some(80),
            "https" => Some(443),
            _ => None,
        };
        match self.port {
            Some(p) if Some(p) != default_port => format!("{}://{}:{p}", self.scheme, self.host),
            _ => format!("{}://{}", self.scheme, self.host),
        }
    }
}

struct PairedRoomState {
    origin: Arc<RwLock<Option<RoomOrigin>>>,
}

pub fn is_welcome_url(url: &tauri::Url) -> bool {
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    )
}

/// Pins navigation strictly to the bundled welcome shell or the currently paired room origin.
pub fn is_allowed_room_url(url: &tauri::Url, paired_origin: Option<&RoomOrigin>) -> bool {
    if is_welcome_url(url) {
        return true;
    }
    paired_origin.is_some_and(|origin| origin.matches(url))
}

pub fn is_external_http_url(url: &tauri::Url, paired_origin: Option<&RoomOrigin>) -> bool {
    !is_welcome_url(url)
        && !is_allowed_room_url(url, paired_origin)
        && matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

pub fn is_safe_external_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return false;
    }
    let Ok(parsed) = tauri::Url::parse(trimmed) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
}

pub fn open_external_url(url: &str) -> std::io::Result<()> {
    if !is_safe_external_url(url) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refused to open non-HTTP or malformed URL",
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut core::ffi::c_void,
                operation: *const u16,
                file: *const u16,
                parameters: *const u16,
                directory: *const u16,
                show_cmd: i32,
            ) -> isize;
        }

        const SW_SHOWNORMAL: i32 = 1;
        let verb: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(url).encode_wide().chain(Some(0)).collect();
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if rc <= 32 {
            return Err(std::io::Error::other(format!(
                "ShellExecuteW failed with code {rc}"
            )));
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};
        let status = Command::new("open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other("open exited with non-zero status"))
        }
    }

    #[cfg(all(
        unix,
        not(target_os = "macos"),
        not(target_os = "android"),
        not(target_os = "ios")
    ))]
    {
        use std::process::{Command, Stdio};
        let status = Command::new("xdg-open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other(
                "xdg-open exited with non-zero status",
            ))
        }
    }

    #[cfg(target_os = "android")]
    {
        use std::process::{Command, Stdio};
        let status = Command::new("am")
            .args(["start", "-a", "android.intent.action.VIEW", "-d", url])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other("am start exited with non-zero status"))
        }
    }

    #[cfg(target_os = "ios")]
    {
        let _ = url;
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "External browser launch requires platform delegate on iOS",
        ))
    }
}

#[tauri::command]
fn set_paired_room(
    state: State<'_, PairedRoomState>,
    url: Option<String>,
) -> Result<Option<String>, String> {
    let next = match url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(RoomOrigin::parse(raw).map_err(str::to_owned)?),
        None => None,
    };
    let display = next.as_ref().map(RoomOrigin::display_origin);
    let mut guard = state
        .origin
        .write()
        .map_err(|_| "Could not update paired room state.".to_owned())?;
    *guard = next;
    Ok(display)
}

#[tauri::command]
fn get_paired_room(state: State<'_, PairedRoomState>) -> Option<String> {
    state
        .origin
        .read()
        .ok()
        .and_then(|g| g.as_ref().map(RoomOrigin::display_origin))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![set_paired_room, get_paired_room])
        .setup(|app| {
            let origin = Arc::new(RwLock::new(None));
            app.manage(PairedRoomState {
                origin: origin.clone(),
            });

            let nav_origin = origin.clone();
            let builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .background_color(OBSIDIAN_BG)
                    .on_navigation(move |url| {
                        let pinned = nav_origin.read().ok().and_then(|g| g.clone());
                        if is_allowed_room_url(url, pinned.as_ref()) {
                            return true;
                        }
                        if is_external_http_url(url, pinned.as_ref()) {
                            let target = url.as_str().to_owned();
                            std::thread::spawn(move || {
                                if let Err(err) = open_external_url(&target) {
                                    eprintln!("Agent Hub Mobile could not open external link: {err}");
                                }
                            });
                        }
                        false
                    });

            #[cfg(desktop)]
            let builder = builder.on_new_window(|url, _| {
                if is_safe_external_url(url.as_str()) {
                    let target = url.as_str().to_owned();
                    std::thread::spawn(move || {
                        if let Err(err) = open_external_url(&target) {
                            eprintln!("Agent Hub Mobile could not open external link: {err}");
                        }
                    });
                }
                NewWindowResponse::Deny
            });

            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Agent Hub Mobile could not open its window");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_navigation_strictly_to_welcome_and_paired_origin() {
        let welcome_tauri = tauri::Url::parse("tauri://localhost/index.html").unwrap();
        let welcome_http = tauri::Url::parse("http://tauri.localhost/index.html").unwrap();
        let paired_home = tauri::Url::parse("https://my-pc.tailnet.ts.net/").unwrap();
        let paired_subpath =
            tauri::Url::parse("https://my-pc.tailnet.ts.net:443/channels/general?tab=diff")
                .unwrap();
        let other_host = tauri::Url::parse("https://evil.example.com/").unwrap();
        let other_port = tauri::Url::parse("https://my-pc.tailnet.ts.net:8443/").unwrap();
        let other_scheme = tauri::Url::parse("http://my-pc.tailnet.ts.net/").unwrap();
        let cred_url = tauri::Url::parse("https://user:pass@my-pc.tailnet.ts.net/").unwrap();
        let js_url = tauri::Url::parse("javascript:alert(1)").unwrap();
        let file_url = tauri::Url::parse("file:///etc/passwd").unwrap();

        // Before pairing, only the welcome shell is allowed.
        assert!(is_allowed_room_url(&welcome_tauri, None));
        assert!(is_allowed_room_url(&welcome_http, None));
        assert!(!is_allowed_room_url(&paired_home, None));
        assert!(!is_allowed_room_url(&other_host, None));

        // After pairing, only welcome + exact paired origin are allowed.
        let origin = RoomOrigin::parse("https://my-pc.tailnet.ts.net/room/").unwrap();
        assert_eq!(origin.display_origin(), "https://my-pc.tailnet.ts.net");
        assert!(is_allowed_room_url(&welcome_tauri, Some(&origin)));
        assert!(is_allowed_room_url(&paired_home, Some(&origin)));
        assert!(is_allowed_room_url(&paired_subpath, Some(&origin)));

        // Non-paired origins and unsafe schemes are blocked from in-webview navigation.
        assert!(!is_allowed_room_url(&other_host, Some(&origin)));
        assert!(!is_allowed_room_url(&other_port, Some(&origin)));
        assert!(!is_allowed_room_url(&other_scheme, Some(&origin)));
        assert!(!is_allowed_room_url(&cred_url, Some(&origin)));
        assert!(!is_allowed_room_url(&js_url, Some(&origin)));
        assert!(!is_allowed_room_url(&file_url, Some(&origin)));

        // Clean external HTTP(S) URLs route to OS browser; unsafe schemes never do.
        assert!(is_external_http_url(&other_host, Some(&origin)));
        assert!(is_external_http_url(&other_port, Some(&origin)));
        assert!(!is_external_http_url(&paired_home, Some(&origin)));
        assert!(!is_external_http_url(&welcome_tauri, Some(&origin)));
        assert!(!is_external_http_url(&cred_url, Some(&origin)));
        assert!(!is_external_http_url(&js_url, Some(&origin)));
        assert!(!is_external_http_url(&file_url, Some(&origin)));
    }

    #[test]
    fn preserves_explicit_lan_ports_when_parsing_origin() {
        let lan = RoomOrigin::parse("http://192.168.1.50:18790/").unwrap();
        assert_eq!(lan.display_origin(), "http://192.168.1.50:18790");
        assert!(is_allowed_room_url(
            &tauri::Url::parse("http://192.168.1.50:18790/api/events").unwrap(),
            Some(&lan)
        ));
        assert!(!is_allowed_room_url(
            &tauri::Url::parse("http://192.168.1.50:18791/").unwrap(),
            Some(&lan)
        ));
        assert!(RoomOrigin::parse("javascript:alert(1)").is_err());
        assert!(RoomOrigin::parse("https://user:pass@192.168.1.50:18790/").is_err());
    }
}
