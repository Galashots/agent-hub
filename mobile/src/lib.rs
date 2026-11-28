#[cfg(desktop)]
use tauri::webview::NewWindowResponse;
use tauri::{WebviewUrl, WebviewWindowBuilder};

pub fn is_welcome_url(url: &tauri::Url) -> bool {
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    )
}

pub fn is_allowed_room_url(url: &tauri::Url) -> bool {
    if is_welcome_url(url) {
        return true;
    }
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .on_navigation(is_allowed_room_url);
            #[cfg(desktop)]
            let builder = builder.on_new_window(|_, _| NewWindowResponse::Deny);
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
    fn allows_welcome_and_clean_http_rooms_only() {
        let ok_urls = [
            "tauri://localhost/index.html",
            "http://tauri.localhost/index.html",
            "https://my-pc.tailnet.ts.net/",
            "http://192.168.1.50:18790/",
            "http://127.0.0.1:18790/",
        ];
        for raw in ok_urls {
            let url = tauri::Url::parse(raw).unwrap();
            assert!(is_allowed_room_url(&url), "expected {raw} to be allowed");
        }

        let bad_urls = [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<h1>hi</h1>",
            "https://user:pass@my-pc.tailnet.ts.net/",
        ];
        for raw in bad_urls {
            let url = tauri::Url::parse(raw).unwrap();
            assert!(!is_allowed_room_url(&url), "expected {raw} to be rejected");
        }
    }
}
