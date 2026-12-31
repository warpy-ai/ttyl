//! The ttyl desktop shell. It owns the one window, the menu bar icon and
//! the global hotkeys, and relays everything else to ttyld over its Unix
//! socket. It never talks to Anthropic and holds no Claude credentials
//! (docs/SPEC.md).

mod alerts;
mod artifact_scheme;
mod browser;
mod daemon;
mod folders;
mod hotkeys;
mod language;
mod launch;
#[cfg(target_os = "macos")]
mod mac_alerts;
mod menus;
#[cfg(target_os = "macos")]
mod native_settings;
mod pages;
mod platform;
mod reset;
mod setup;
mod simulator;
mod snapshot;
mod speech;
mod terms;
mod updates;
mod voice;
mod windows;

use std::sync::Arc;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt;
use ttyl_api::i18n::tr;

pub use daemon::Daemon;

pub const TRAY_ID: &str = "ttyl";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    launch::begin();
    let builder = tauri::Builder::default();
    // Opening ttyl again brings this copy forward instead of starting a
    // second one. A debug build or a copy on its own ttyld runs beside the
    // installed app, so it stays out of this.
    let builder = if cfg!(debug_assertions) || daemon::own_socket() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            windows::open(app)
        }))
    };
    // Wayland has no global keys for the plugin to grab, so it stays out
    // and the desktop binds `ttyl app …` instead (hotkeys::register).
    let builder = if hotkeys::wayland() {
        builder
    } else {
        builder.plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if let Some(action) = hotkeys::action(shortcut, event.state()) {
                        hotkeys::dispatch(app, action);
                    }
                })
                .build(),
        )
    };
    builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("ai.warpy.ttyl")
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol(artifact_scheme::SCHEME, artifact_scheme::handle)
        .manage(Arc::new(artifact_scheme::Nonces::default()))
        .menu(|app| menus::app_menu(app, &[]))
        .on_menu_event(|app, event| menus::handle(app, event.id().as_ref()))
        .invoke_handler(tauri::generate_handler![
            launch::launch_mark,
            daemon::api,
            daemon::open_file,
            daemon::reveal_tree_file,
            daemon::file_diagram,
            daemon::upload_path,
            daemon::artifact_bytes,
            daemon::artifact_file,
            artifact_scheme::artifact_frame_url,
            daemon::open_terminal,
            daemon::open_mate_folder,
            daemon::open_memory,
            daemon::open_url,
            terms::term_attach,
            terms::term_write,
            terms::term_detach,
            browser::browser_attach,
            browser::browser_send,
            browser::browser_detach,
            pages::page_open,
            pages::page_place,
            pages::page_hide,
            pages::page_navigate,
            pages::page_go,
            pages::page_close,
            pages::page_screenshot,
            folders::pick_folder,
            folders::pick_files,
            folders::pick_file,
            folders::copy_text,
            folders::paste_text,
            folders::inspect_folder,
            folders::read_env_file,
            windows::window_shows,
            windows::open_settings,
            windows::settings_asked,
            #[cfg(target_os = "macos")]
            native_settings::settings_show,
            menu_bar,
            set_menu_bar,
            windows::to_main,
            voice::voice_set_mode,
            voice::voice_ptt,
            voice::voice_state,
            voice::voice_set_mates,
            voice::voice_words,
            voice::voice_set_words,
            speech::speech_prefs,
            speech::speech_set_prefs,
            speech::speech_voices,
            speech::speech_assigned,
            speech::speech_read,
            speech::speech_preview,
            speech::speech_stop,
            speech::speech_set_call,
            speech::speech_keys,
            speech::speech_set_key,
            alerts::alert_prefs,
            alerts::alert_set_prefs,
            alerts::alert_test,
            language::set_language,
            simulator::simulator_state,
            simulator::simulator_frame,
            simulator::simulator_act,
            open_at_login,
            set_open_at_login,
            updates::update_check,
            updates::update_install,
            updates::update_banner,
            updates::update_restart,
            updates::update_auto,
            updates::update_set_auto,
            reset::reset_ready,
            reset::reset_mac,
            setup::setup_status,
            setup::setup_tailscale,
            setup::setup_run,
            setup::setup_finish,
            setup::setup_needed,
            setup::permission_status,
            setup::request_permission,
            setup::open_permission_settings,
        ])
        .setup(move |app| {
            // A regular app, so ⌘Tab and the Dock reach it; coming to the
            // front brings the window back (windows::watch_activation).
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);

            launch::mark("setup");
            language::load();
            let daemon = Arc::new(Daemon::new(daemon::socket_path()));
            app.manage(terms::Attached::default());
            app.manage(browser::Attached::default());
            app.manage(Arc::clone(&daemon));
            app.manage(windows::Shown::default());
            app.manage(windows::Asked::default());
            app.manage(voice::Voice::default());
            app.manage(speech::Speech::load());
            app.manage(alerts::Alerts::load());
            app.manage(updates::BannerState::default());
            alerts::handle_clicks(app.handle());

            build_tray(app.handle())?;

            // A dev copy on its own ttyld leaves the hotkeys and the
            // snapshot keys to the installed app.
            let installed = !daemon::own_socket();
            if installed {
                hotkeys::register(app.handle());
            }

            daemon::spawn_stream(app.handle().clone(), daemon);
            // The window opens at launch (on Setup the first time).
            windows::open(app.handle());
            launch::mark("window opened");
            windows::watch_activation(app.handle());
            if installed {
                snapshot::spawn_watch(app.handle().clone());
                updates::spawn_auto(app.handle().clone());
            }
            Ok(())
        })
        .on_window_event(windows::on_window_event)
        .run(tauri::generate_context!())
        .expect("error while running ttyl");
}

/// Whether the OS opens the app at login (Settings → General). ttyld has
/// its own launch agent and starts at login either way.
#[tauri::command]
fn open_at_login(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_open_at_login(app: AppHandle, on: bool) -> Result<(), String> {
    let login = app.autolaunch();
    if on { login.enable() } else { login.disable() }.map_err(|e| e.to_string())
}

/// Present while General's "Show ttyl in the menu bar" is off.
fn menu_bar_hidden() -> std::path::PathBuf {
    daemon::data_dir().join("menu-bar-hidden")
}

#[tauri::command]
fn menu_bar() -> bool {
    !menu_bar_hidden().exists()
}

#[tauri::command]
fn set_menu_bar(app: AppHandle, on: bool) -> Result<(), String> {
    if on {
        std::fs::remove_file(menu_bar_hidden())
            .or_else(|e| match e.kind() {
                std::io::ErrorKind::NotFound => Ok(()),
                _ => Err(e),
            })
            .map_err(|e| e.to_string())?;
    } else {
        let _ = std::fs::create_dir_all(daemon::data_dir());
        std::fs::write(menu_bar_hidden(), b"").map_err(|e| e.to_string())?;
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_visible(on).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The menu bar menu. Lists approvals waiting on you and recently archived
/// mates, so it is rebuilt when those change.
pub fn tray_menu(
    app: &AppHandle,
    waiting: &[(String, String)],
    archived: &[ttyl_api::api::ArchivedMate],
) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    if !waiting.is_empty() {
        for (mate_id, text) in waiting {
            menu.append(&MenuItem::with_id(
                app,
                format!("open:{mate_id}"),
                text,
                true,
                None::<&str>,
            )?)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        "new",
        tr("New mate"),
        true,
        Some("CmdOrCtrl+N"),
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "window",
        tr("Open ttyl window"),
        true,
        Some("Alt+Space"),
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "snapshot",
        tr("Take a snapshot (both ⇧)"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "arrange",
        tr("Arrange boxes"),
        true,
        Some("Alt+CmdOrCtrl+A"),
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "workspaces",
        tr("Workspaces…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "huddle",
        tr("Team stand-up"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "skills",
        tr("Skills…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "routines",
        tr("Routines…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "profiles",
        tr("Profiles…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "apps",
        tr("Apps…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "phone",
        tr("Phone…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&menus::reopen(app, archived)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&menus::voice_menu(app)?)?;
    menu.append(&menus::speak_menu(app)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "setup",
        tr("Setup…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "about",
        tr("About ttyl"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        tr("Quit ttyl"),
        true,
        Some("CmdOrCtrl+Q"),
    )?)?;
    Ok(menu)
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = tray_menu(app, &[], &[])?;
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon_templated(icon)
        .tooltip("ttyl")
        .menu(&menu)
        .show_menu_on_left_click(false)
        // Builder::on_menu_event is process-wide and already handles tray menu clicks;
        // registering a second listener here would fire menus::handle twice per click/shortcut.
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                windows::toggle(tray.app_handle());
            }
        })
        .build(app)?
        .set_visible(menu_bar())?;
    Ok(())
}

/// Rebuilds the menu bar menu so the voice submenu shows the current mode.
pub fn refresh_voice_menu(app: &AppHandle) {
    daemon::refresh_menu(app.clone());
}

pub(crate) fn set_voice(app: &AppHandle, mode: voice::Mode) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(message) = voice::set_mode(app.clone(), mode).await {
            voice::report(&app, message);
        }
        refresh_voice_menu(&app);
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn on_menu_event_is_registered_once() {
        // Tauri's Builder::on_menu_event and TrayIconBuilder::on_menu_event both push onto
        // the same process-wide global_event_listeners list. Registering more than once
        // fires menus::handle twice per menu click or macOS NSMenuItem shortcut.
        let src = include_str!("lib.rs");
        let prod = src.split("#[cfg(test)]").next().unwrap_or(src);
        let calls = prod
            .lines()
            .filter(|line| {
                let trimmed = line.trim();
                !trimmed.starts_with("//") && trimmed.contains(".on_menu_event(")
            })
            .count();
        assert_eq!(
            calls, 1,
            "expected exactly one .on_menu_event( registration in lib.rs"
        );
    }
}
