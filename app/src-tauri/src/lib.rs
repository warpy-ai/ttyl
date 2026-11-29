//! The ttyl desktop shell. It owns the windows (input bar and workspaces, pill, huddle,
//! one chat box per mate), the menu bar icon and the global hotkey, and
//! relays everything else to ttyld over its Unix socket. It never talks to
//! Anthropic and holds no Claude credentials (docs/SPEC.md).

mod alerts;
mod daemon;
mod folders;
mod language;
mod setup;
mod snapshot;
mod speech;
mod terms;
mod tiling;
mod voice;
mod windows;

use std::sync::Arc;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};
use ttyl_api::i18n::tr;
use ttyl_desk::speech::SpeakMode;

pub use daemon::Daemon;

pub const TRAY_ID: &str = "ttyl";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let toggle = Shortcut::new(Some(Modifiers::ALT), Code::Space);
    // Held for push-to-talk. Fn cannot be registered as a global shortcut,
    // so the default is ⌃⌥Space plus holding the bar's mic button.
    let ptt = Shortcut::new(Some(Modifiers::ALT | Modifiers::CONTROL), Code::Space);
    let open_mic = Shortcut::new(Some(Modifiers::ALT | Modifiers::SUPER), Code::KeyV);

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    let pressed = event.state() == ShortcutState::Pressed;
                    if shortcut == &toggle && pressed {
                        windows::toggle_bar(app);
                    } else if shortcut == &ptt {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if pressed {
                                windows::show_bar_now(&app);
                            }
                            if let Err(message) = voice::push_to_talk(app.clone(), pressed).await {
                                voice::report(&app, message);
                            }
                        });
                    } else if shortcut == &open_mic && pressed {
                        toggle_open_mic(app);
                    }
                })
                .build(),
        )
        // ⌘Q quits through ttyl's own menu item: AppKit's `terminate:` would
        // first ask each window to close, and the one window answers a close
        // by hiding and bringing the floating bar back, so ttyl never quit.
        .menu(app_menu)
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "app-quit" {
                app.exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            daemon::api,
            daemon::open_file,
            daemon::open_terminal,
            daemon::open_mate_folder,
            daemon::open_url,
            terms::term_attach,
            terms::term_write,
            terms::term_detach,
            windows::show_window,
            folders::pick_folder,
            folders::pick_file,
            folders::copy_text,
            folders::paste_text,
            folders::inspect_folder,
            folders::read_env_file,
            windows::open_box,
            windows::hide_box,
            windows::toggle_expand,
            windows::box_panel,
            windows::toggle_focus,
            windows::show_bar,
            windows::hide_bar,
            windows::show_huddle,
            windows::hide_huddle,
            windows::set_hit_regions,
            windows::arrange_boxes,
            windows::minimize_boxes,
            windows::gather_boxes,
            windows::set_workspace,
            windows::bar_drag,
            windows::bar_home,
            windows::cycle_boxes,
            windows::tile_info,
            windows::tile_drag,
            windows::tile_resize,
            windows::tile_release,
            windows::show_manage,
            windows::hide_manage,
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
            speech::speech_expect,
            speech::speech_keys,
            speech::speech_set_key,
            alerts::alert_prefs,
            alerts::alert_set_prefs,
            alerts::alert_test,
            language::set_language,
            setup::setup_status,
            setup::setup_tailscale,
            setup::setup_run,
            setup::setup_finish,
            setup::permission_status,
            setup::request_permission,
            setup::open_permission_settings,
            windows::show_onboarding,
            windows::hide_onboarding,
        ])
        .setup(move |app| {
            // A regular app, so ⌘Tab and the Dock reach it; coming to the
            // front opens the bar (windows::on_activated).
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);

            language::load();
            let daemon = Arc::new(Daemon::new(daemon::socket_path()));
            app.manage(terms::Attached::default());
            app.manage(Arc::clone(&daemon));
            app.manage(windows::Layout::load());
            app.manage(voice::Voice::default());
            app.manage(speech::Speech::load());
            app.manage(alerts::Alerts::load());
            alerts::handle_clicks(app.handle());

            windows::create_pill(app.handle())?;
            windows::create_bar(app.handle())?;
            windows::create_huddle(app.handle())?;
            build_tray(app.handle())?;

            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            for (shortcut, label) in [(toggle, "⌥Space"), (ptt, "⌃⌥Space"), (open_mic, "⌥⌘V")]
            {
                if let Err(e) = app.global_shortcut().register(shortcut) {
                    eprintln!("ttyl: could not register {label}: {e}");
                }
            }

            daemon::spawn_stream(app.handle().clone(), daemon);
            if setup::needs_onboarding() {
                if let Err(e) = windows::show_onboarding(app.handle().clone()) {
                    eprintln!("ttyl: could not open setup: {e}");
                }
            } else if let Err(e) = windows::show_window(app.handle().clone(), None) {
                // The one window opens at launch; the bar and boxes still
                // work beside it (⌥Space).
                eprintln!("ttyl: could not open the window: {e}");
            }
            windows::spawn_hit_test(app.handle().clone());
            windows::spawn_bar_follow(app.handle().clone());
            windows::watch_activation(app.handle());
            windows::spawn_screen_watch(app.handle().clone());
            snapshot::spawn_watch(app.handle().clone());
            Ok(())
        })
        .on_window_event(windows::on_window_event)
        .run(tauri::generate_context!())
        .expect("error while running ttyl");
}

/// Tauri's default app menu, with its Quit (`terminate:`) swapped for one
/// that exits directly, like the menu bar menu's Quit.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    #[cfg(target_os = "macos")]
    if let Some(tauri::menu::MenuItemKind::Submenu(first)) = menu.items()?.into_iter().next() {
        for item in first.items()? {
            if let tauri::menu::MenuItemKind::Predefined(p) = &item {
                if p.text()?.starts_with("Quit") {
                    first.remove(p)?;
                }
            }
        }
        first.append(&MenuItem::with_id(
            app,
            "app-quit",
            tr("Quit ttyl"),
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    Ok(menu)
}

/// The menu bar menu. Lists approvals waiting on you and recently closed
/// mates, so it is rebuilt when those change.
pub fn tray_menu(
    app: &AppHandle,
    waiting: &[(String, String)],
    closed: &[ttyl_api::api::ClosedMate],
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
        Some("CmdOrCtrl+0"),
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "bar",
        tr("Show input bar"),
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
    let on_top = app
        .try_state::<windows::Layout>()
        .is_some_and(|l| l.mates_on_top());
    menu.append(&CheckMenuItem::with_id(
        app,
        "ontop",
        tr("Keep mates on top"),
        true,
        on_top,
        None::<&str>,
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
    let recent = Submenu::with_id(app, "recent", tr("Reopen"), !closed.is_empty())?;
    for c in closed.iter().take(10) {
        let name = c.name.clone().unwrap_or_else(|| tr("unnamed").into());
        let snippet: String = c
            .last_message
            .as_deref()
            .unwrap_or("")
            .chars()
            .take(40)
            .collect();
        let label = if snippet.is_empty() {
            name
        } else {
            format!("{name} · {snippet}")
        };
        recent.append(&MenuItem::with_id(
            app,
            format!("reopen:{}", c.id),
            label,
            true,
            None::<&str>,
        )?)?;
    }
    menu.append(&recent)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    let mode = app
        .try_state::<voice::Voice>()
        .map(|v| v.mode())
        .unwrap_or(voice::Mode::Off);
    let label = match mode {
        voice::Mode::Off => tr("Voice: Off"),
        voice::Mode::PushToTalk => tr("Voice: Push to talk"),
        voice::Mode::OpenMic => tr("Voice: Open mic"),
    };
    let voice_menu = Submenu::with_id(app, "voice", label, true)?;
    for (id, text, m, accel) in [
        ("voice:off", tr("Off"), voice::Mode::Off, None),
        (
            "voice:ptt",
            tr("Push to talk (hold ⌃⌥Space)"),
            voice::Mode::PushToTalk,
            None,
        ),
        (
            "voice:open",
            tr("Open mic"),
            voice::Mode::OpenMic,
            Some("Alt+CmdOrCtrl+V"),
        ),
    ] {
        voice_menu.append(&CheckMenuItem::with_id(
            app,
            id,
            text,
            true,
            mode == m,
            accel,
        )?)?;
    }
    menu.append(&voice_menu)?;
    let speak = app
        .try_state::<speech::Speech>()
        .map(|s| s.prefs().mode)
        .unwrap_or_default();
    let speak_menu = Submenu::with_id(app, "speak", tr("Speak replies"), true)?;
    for (id, text, m) in [
        ("speak:off", tr("Off"), SpeakMode::Off),
        (
            "speak:conversation",
            tr("When I talk"),
            SpeakMode::Conversation,
        ),
        (
            "speak:short",
            tr("Short version of every reply"),
            SpeakMode::Short,
        ),
        ("speak:always", tr("Every reply in full"), SpeakMode::Always),
    ] {
        speak_menu.append(&CheckMenuItem::with_id(
            app,
            id,
            text,
            true,
            speak == m,
            None::<&str>,
        )?)?;
    }
    speak_menu.append(&PredefinedMenuItem::separator(app)?)?;
    speak_menu.append(&MenuItem::with_id(
        app,
        "speak:stop",
        tr("Stop speaking"),
        true,
        None::<&str>,
    )?)?;
    speak_menu.append(&MenuItem::with_id(
        app,
        "speak:settings",
        tr("Voices and notifications…"),
        true,
        None::<&str>,
    )?)?;
    menu.append(&speak_menu)?;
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
        .icon(icon)
        .icon_as_template(true)
        .tooltip("ttyl")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref().to_owned();
            match id.as_str() {
                "new" => app.emit_to_bar_new(),
                "bar" => windows::toggle_bar(app),
                "window" => {
                    let _ = windows::show_window(app.clone(), None);
                }
                "arrange" => windows::arrange_boxes(app.clone()),
                "ontop" => {
                    let on = app.state::<windows::Layout>().mates_on_top();
                    windows::set_mates_on_top(app, !on);
                    daemon::refresh_menu(app.clone());
                }
                "quit" => app.exit(0),
                "setup" => {
                    let _ = windows::show_onboarding(app.clone());
                }
                "huddle" => windows::show_huddle(app.clone()),
                "workspaces" | "skills" | "routines" | "profiles" | "apps" | "phone" | "about" => {
                    let _ = windows::show_manage(app.clone(), Some(id.clone()));
                }
                "snapshot" => snapshot::take(app),
                "voice:off" => set_voice(app, voice::Mode::Off),
                "voice:ptt" => set_voice(app, voice::Mode::PushToTalk),
                "voice:open" => set_voice(app, voice::Mode::OpenMic),
                "speak:off" => speech::set_mode(app, SpeakMode::Off),
                "speak:conversation" => speech::set_mode(app, SpeakMode::Conversation),
                "speak:short" => speech::set_mode(app, SpeakMode::Short),
                "speak:always" => speech::set_mode(app, SpeakMode::Always),
                "speak:stop" => speech::stop(app),
                "speak:settings" => {
                    let _ = windows::show_manage(app.clone(), Some("voice".into()));
                }
                other => {
                    let app = app.clone();
                    if let Some(cid) = other.strip_prefix("open:") {
                        let cid = cid.to_owned();
                        tauri::async_runtime::spawn(async move {
                            let _ = windows::open_box(app, cid, true, false).await;
                        });
                    } else if let Some(cid) = other.strip_prefix("reopen:") {
                        let cid = cid.to_owned();
                        tauri::async_runtime::spawn(async move {
                            let daemon = app.state::<Arc<Daemon>>();
                            let ok = daemon
                                .client
                                .post::<serde_json::Value>(&format!("/v1/mates/{cid}/reopen"), &())
                                .await;
                            if ok.is_ok() {
                                let _ = windows::open_box(app, cid, true, false).await;
                            }
                        });
                    }
                }
            }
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

trait NewMate {
    fn emit_to_bar_new(&self);
}

impl NewMate for AppHandle {
    /// "New mate": clear the sticky target and show the bar.
    fn emit_to_bar_new(&self) {
        use tauri::Emitter;
        let _ = self.emit("ttyl://target", Vec::<serde_json::Value>::new());
        windows::show_bar_now(self);
    }
}

/// Rebuilds the menu bar menu so the voice submenu shows the current mode.
pub fn refresh_voice_menu(app: &AppHandle) {
    daemon::refresh_menu(app.clone());
}

fn set_voice(app: &AppHandle, mode: voice::Mode) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(message) = voice::set_mode(app.clone(), mode).await {
            voice::report(&app, message);
        }
        refresh_voice_menu(&app);
    });
}

/// ⌥⌘V: open mic on, or back to push-to-talk.
fn toggle_open_mic(app: &AppHandle) {
    let mode = match app.state::<voice::Voice>().mode() {
        voice::Mode::OpenMic => voice::Mode::PushToTalk,
        _ => voice::Mode::OpenMic,
    };
    set_voice(app, mode);
}
