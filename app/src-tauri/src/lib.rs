//! The Clippy desktop shell. It owns the windows (dock, input bar, huddle,
//! one chat box per clippy), the menu bar icon and the global hotkey, and
//! relays everything else to clippyd over its Unix socket. It never talks to
//! Anthropic and holds no Claude credentials (docs/SPEC.md).

mod daemon;
mod windows;

use std::sync::Arc;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};

pub use daemon::Daemon;

pub const TRAY_ID: &str = "clippy";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let toggle = Shortcut::new(Some(Modifiers::ALT), Code::Space);

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if shortcut == &toggle && event.state() == ShortcutState::Pressed {
                        windows::toggle_bar(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            daemon::api,
            daemon::open_file,
            daemon::open_terminal,
            windows::open_box,
            windows::hide_box,
            windows::toggle_expand,
            windows::show_bar,
            windows::hide_bar,
            windows::show_huddle,
            windows::hide_huddle,
            windows::set_hit_regions,
        ])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let daemon = Arc::new(Daemon::new(daemon::socket_path()));
            app.manage(Arc::clone(&daemon));
            app.manage(windows::Layout::default());

            windows::create_dock(app.handle())?;
            windows::create_bar(app.handle())?;
            windows::create_huddle(app.handle())?;
            build_tray(app.handle())?;

            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            if let Err(e) = app.global_shortcut().register(toggle) {
                eprintln!("clippy: could not register ⌥Space: {e}");
            }

            daemon::spawn_stream(app.handle().clone(), daemon);
            windows::spawn_hit_test(app.handle().clone());
            Ok(())
        })
        .on_window_event(windows::on_window_event)
        .run(tauri::generate_context!())
        .expect("error while running Clippy");
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let new = MenuItem::with_id(app, "new", "New clippy", true, Some("CmdOrCtrl+N"))?;
    let bar = MenuItem::with_id(app, "bar", "Show input bar", true, Some("Alt+Space"))?;
    let voice = MenuItem::with_id(app, "voice", "Voice: Off", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Clippy", true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(
        app,
        &[
            &new,
            &bar,
            &PredefinedMenuItem::separator(app)?,
            &voice,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(true)
        .tooltip("Clippy")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "new" => {
                app.emit_to_bar_new();
            }
            "bar" => windows::toggle_bar(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                windows::toggle_bar(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

trait NewClippy {
    fn emit_to_bar_new(&self);
}

impl NewClippy for AppHandle {
    /// "New clippy": clear the sticky target and show the bar.
    fn emit_to_bar_new(&self) {
        use tauri::Emitter;
        let _ = self.emit("clippy://target", Vec::<serde_json::Value>::new());
        windows::show_bar_now(self);
    }
}
