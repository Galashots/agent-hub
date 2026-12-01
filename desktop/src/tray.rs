use std::{
    env,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

pub const TRAY_ID: &str = "agent-hub";

pub fn local_room_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/")
}

pub fn update_tooltip(app: &AppHandle, tooltip: &str) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

fn open_in_browser(port: u16) -> std::io::Result<()> {
    let url = local_room_url(port);
    let mut command = {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let shell = env::var_os("SystemRoot")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
                .join("System32/cmd.exe");
            let mut cmd = Command::new(shell);
            cmd.args(["/C", "start", "", &url])
                .creation_flags(0x08000000);
            cmd
        }
        #[cfg(target_os = "macos")]
        {
            let mut cmd = Command::new("open");
            cmd.arg(&url);
            cmd
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let mut cmd = Command::new("xdg-open");
            cmd.arg(&url);
            cmd
        }
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    Ok(())
}

fn show_room(app: &AppHandle, offscreen: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        if !offscreen {
            let _ = window.set_focus();
        }
    }
}

pub fn install(
    app: &AppHandle,
    title: &str,
    room_port: Option<u16>,
    offscreen: bool,
) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show_room", "Show Agent Hub", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "hide_room", "Hide Window", true, None::<&str>)?;
    let browser = MenuItem::with_id(
        app,
        "open_browser",
        "Open in Browser",
        room_port.is_some(),
        None::<&str>,
    )?;
    let clients = Submenu::new(app, "Detected clients", true)?;
    let checking = MenuItem::new(app, "Checking this computer…", false, None::<&str>)?;
    clients.append(&checking)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit_app", "Quit Agent Hub", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &hide, &browser, &clients, &separator, &quit])?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(title)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show_room" => show_room(app, offscreen),
            "hide_room" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            "open_browser" => {
                if let Some(port) = room_port {
                    std::thread::spawn(move || {
                        if let Err(err) = open_in_browser(port) {
                            eprintln!("Agent Hub could not open the room in your browser: {err}");
                        }
                    });
                }
            }
            "quit_app" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_room(tray.app_handle(), offscreen);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    let app = app.clone();
    std::thread::spawn(move || {
        let detected = detected_clients();
        if let Ok(dir) = app.path().app_local_data_dir() {
            if let Err(err) = save_inventory(&dir, &detected) {
                eprintln!("Agent Hub could not save the detected client list: {err}");
            }
        }
        if detected.is_empty() {
            let _ = checking.set_text("No supported clients found");
            return;
        }
        for name in detected {
            if let Ok(item) = MenuItem::new(&app, name, false, None::<&str>) {
                let _ = clients.append(&item);
            }
        }
        let _ = clients.remove(&checking);
    });
    Ok(())
}

fn save_inventory(dir: &Path, names: &[&str]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let checked_at_ms = SystemTime::now().duration_since(UNIX_EPOCH)
        .map_err(std::io::Error::other)?.as_millis() as u64;
    let snapshot = serde_json::json!({ "checked_at_ms": checked_at_ms, "clients": names });
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(file.as_file_mut(), &snapshot)?;
    file.persist(dir.join("detected-clients.json"))?;
    Ok(())
}

// Installation hints only. Do not execute candidate programs or inspect account files.
fn on_path(dirs: &[PathBuf], command: &str) -> bool {
    #[cfg(windows)]
    let suffixes = [".exe", ".cmd", ".bat"];
    #[cfg(not(windows))]
    let suffixes = [""];
    dirs.iter().any(|dir| {
        suffixes.iter().any(|ext| {
            let p = dir.join(format!("{command}{ext}"));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                p.metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            {
                p.is_file()
            }
        })
    })
}

fn desktop_client(relative: &str, mac_bundle: &str) -> bool {
    if cfg!(windows) {
        ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"]
            .iter()
            .filter_map(env::var_os)
            .any(|base| Path::new(&base).join(relative).is_file())
    } else if cfg!(target_os = "macos") {
        let app = Path::new("Applications").join(mac_bundle);
        Path::new("/").join(&app).is_dir()
            || env::var_os("HOME").is_some_and(|home| Path::new(&home).join(app).is_dir())
    } else {
        false
    }
}

#[cfg(windows)]
fn registered_package(family: &str) -> bool {
    use windows_sys::Win32::{
        Foundation::ERROR_INSUFFICIENT_BUFFER, Storage::Packaging::Appx::GetPackagesByPackageFamily,
    };
    let name: Vec<u16> = family.encode_utf16().chain(Some(0)).collect();
    let (mut count, mut length) = (0, 0);
    // The documented size query returns the number of packages registered for this user.
    let result = unsafe {
        GetPackagesByPackageFamily(
            name.as_ptr(),
            &mut count,
            std::ptr::null_mut(),
            &mut length,
            std::ptr::null_mut(),
        )
    };
    result == ERROR_INSUFFICIENT_BUFFER && count > 0
}

#[cfg(not(windows))]
fn registered_package(_: &str) -> bool {
    false
}

fn detected_clients() -> Vec<&'static str> {
    let path = env::var_os("PATH").unwrap_or_default();
    let dirs: Vec<_> = env::split_paths(&path)
        .filter(|p| p.is_absolute() && !p.to_string_lossy().starts_with(r"\\"))
        .collect();
    let mut names = Vec::new();
    for (name, command) in [
        ("Claude Code CLI", "claude"),
        ("Codex CLI", "codex"),
        ("Gemini CLI", "gemini"),
        ("Oh My Pi CLI", "omp"),
    ] {
        if on_path(&dirs, command) {
            names.push(name);
        }
    }
    if on_path(&dirs, "cursor") || desktop_client("Programs/cursor/Cursor.exe", "Cursor.app") {
        names.push("Cursor");
    }
    if registered_package("OpenAI.Codex_2p2nqsd0c76g0")
        || desktop_client("Microsoft/WindowsApps/Codex.exe", "Codex.app")
    {
        names.push("Codex desktop");
    }
    if registered_package("Claude_pzs8sxrjxfjjc")
        || desktop_client("AnthropicClaude/Claude.exe", "Claude.app")
    {
        names.push("Claude desktop");
    }
    for (name, executable, bundle) in [
        (
            "Antigravity",
            "Programs/Antigravity/Antigravity.exe",
            "Antigravity.app",
        ),
        ("T3 Code", "Programs/T3 Code/T3 Code.exe", "T3 Code.app"),
        (
            "BridgeMind One",
            "Programs/BridgeMind One/BridgeMind One.exe",
            "BridgeMind One.app",
        ),
    ] {
        if desktop_client(executable, bundle) {
            names.push(name);
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inventory_replaces_previous_results_even_when_no_clients_remain() {
        let dir = tempfile::tempdir().unwrap();
        for names in [vec!["Codex desktop", "Oh My Pi CLI"], vec![]] {
            save_inventory(dir.path(), &names).unwrap();
            let bytes = std::fs::read(dir.path().join("detected-clients.json")).unwrap();
            let snapshot: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(snapshot["clients"], serde_json::json!(names));
            assert!(snapshot["checked_at_ms"].as_u64().unwrap() > 0);
        }
    }

    #[test]
    fn launcher_detection_checks_files_without_executing_them() {
        let folder = env::temp_dir().join(format!("hub-detect-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let launcher = folder.join(if cfg!(windows) { "fixture.exe" } else { "fixture" });
        std::fs::write(&launcher, b"dummy launcher").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let dirs = std::slice::from_ref(&folder);
        assert!(on_path(dirs, "fixture"));
        assert!(!on_path(dirs, "absent"));
        std::fs::remove_file(launcher).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }

    #[test]
    fn local_room_url_uses_loopback_http_without_credentials() {
        assert_eq!(local_room_url(18790), "http://127.0.0.1:18790/");
        assert_eq!(local_room_url(18791), "http://127.0.0.1:18791/");
    }
}
