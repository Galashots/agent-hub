#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod room;
mod tray;

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn welcome(url: &tauri::Url) -> bool {
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    )
}

fn format_window_title(document_title: &str, sandbox: bool) -> String {
    let fallback = if sandbox {
        "Agent Hub — Sandbox"
    } else {
        "Agent Hub"
    };
    let cleaned: String = document_title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.is_empty() {
        return fallback.to_owned();
    }
    let capped: String = cleaned.chars().take(120).collect();
    let capped = capped.trim_end();
    if sandbox && !capped.ends_with("Sandbox") {
        format!("{capped} — Sandbox")
    } else {
        capped.to_owned()
    }
}

fn main() {
    let sandbox = std::env::args().any(|arg| arg == "--sandbox");
    let offscreen = std::env::var("AGENT_HUB_QA_OFFSCREEN").as_deref() == Ok("1");
    let mut context = tauri::generate_context!();
    if sandbox {
        context.config_mut().identifier.push_str(".sandbox");
    }
    if offscreen {
        context.config_mut().identifier.push_str(".qa");
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(move |app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                if !offscreen { let _ = window.set_focus(); }
            }
        }))
        .setup(move |app| {
            let config = app.path().app_config_dir()?;
            let config = if sandbox || offscreen { config.with_file_name("dev.agenthub.desktop") } else { config };
            let config = if sandbox && offscreen {
                std::env::var_os("AGENT_HUB_QA_CONFIG_DIR").map(std::path::PathBuf::from).unwrap_or(config)
            } else { config };
            let settings = room::Settings::load(&config, sandbox);
            let port = settings.as_ref().ok().map(|s| s.port);
            let starting = Arc::new(AtomicBool::new(false));
            let label = if sandbox { "Agent Hub — Sandbox" } else { "Agent Hub" };
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(label).inner_size(1180., 790.).min_inner_size(420., 360.)
                .on_document_title_changed(move |window, title| {
                    let resolved = format_window_title(&title, sandbox);
                    let _ = window.set_title(&resolved);
                    tray::update_tooltip(window.app_handle(), &resolved);
                })
                .on_navigation(move |url| {
                    welcome(url) || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")
                        && url.port_or_known_default() == port && url.username().is_empty()
                        && url.password().is_none())
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_page_load(move |window, page| {
                    if page.event() != PageLoadEvent::Finished || !welcome(page.url()) || starting.swap(true, Ordering::AcqRel) {
                        return;
                    }
                    let settings = settings.clone();
                    let starting = starting.clone();
                    std::thread::spawn(move || {
                        let result = settings.and_then(|s| {
                            if let Some(cookie) = s.connect()? {
                                window.set_cookie(cookie).map_err(|_| "The room accepted sign-in, but the window could not open the session.")?;
                            }
                            let url = format!("http://127.0.0.1:{}/", s.port).parse().expect("loopback URL");
                            window.navigate(url).map_err(|_| "The window could not open the room.")
                        });
                        if let Err(message) = result {
                            let value = serde_json::to_string(message).expect("static error message");
                            let _ = window.eval(format!("document.getElementById('status').textContent={value};document.getElementById('retry').hidden=false"));
                        }
                        starting.store(false, Ordering::Release);
                    });
                });
            if sandbox {
                builder = builder.data_directory(app.path().app_local_data_dir()?.join("sandbox-webview")).incognito(true);
            }
            // UI automation exercises the real window without interrupting the user's desktop.
            if offscreen {
                builder = builder.visible(false).focused(false).skip_taskbar(true);
            }
            let window = builder.build()?;
            if offscreen {
                window.set_position(tauri::PhysicalPosition::new(-30000, -30000))?;
                if window.outer_position()?.x >= -10000 {
                    return Err("Could not position the QA window off-screen".into());
                }
                window.show()?;
            }
            if let Err(error) = tray::install(app.handle(), label, port, offscreen) {
                eprintln!("Agent Hub notification area unavailable: {error}");
            }
            Ok(())
        })
        .run(context)
        .expect("Agent Hub could not open its window");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_unread_document_titles_for_window_and_sandbox() {
        assert_eq!(format_window_title("(3) Agent Hub", false), "(3) Agent Hub");
        assert_eq!(format_window_title("Agent Hub", false), "Agent Hub");
        assert_eq!(
            format_window_title("(3) Agent Hub", true),
            "(3) Agent Hub — Sandbox"
        );
        assert_eq!(
            format_window_title("Agent Hub — Sandbox", true),
            "Agent Hub — Sandbox"
        );
        assert_eq!(format_window_title("  \n\t ", false), "Agent Hub");
        assert_eq!(format_window_title("", true), "Agent Hub — Sandbox");
        assert_eq!(
            format_window_title("(2)\nAgent\tHub", false),
            "(2) Agent Hub"
        );
        let long = format!("(9) {}", "a".repeat(200));
        assert_eq!(format_window_title(&long, false).chars().count(), 120);
    }

    #[test]
    fn detects_welcome_shell_urls_only() {
        let ok = tauri::Url::parse("tauri://localhost/index.html").unwrap();
        let ok_http = tauri::Url::parse("http://tauri.localhost/index.html").unwrap();
        let room = tauri::Url::parse("http://127.0.0.1:18790/").unwrap();
        assert!(welcome(&ok));
        assert!(welcome(&ok_http));
        assert!(!welcome(&room));
    }
}
