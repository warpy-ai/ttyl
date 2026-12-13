//! The app's menu bar: ttyl, File, Edit, View, Mates, Window and Help.
//!
//! A menu item whose shortcut the window already handles (⌘W, ⌘K, ⌘⇧E…)
//! has the id `key:<accelerator>`. Picking it sends that key back to the
//! web view (`ttyl://menu-key`), so the window's own handlers decide what
//! it means there, exactly as when it is typed (lib/menuKey.ts).

use std::sync::Arc;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Wry};
use ttyl_api::api::ArchivedMate;
use ttyl_api::i18n::tr;
use ttyl_desk::speech::SpeakMode;

use crate::windows::{self, Show};
use crate::{snapshot, speech, voice, Daemon};

type R = tauri::Result<()>;

fn item(
    app: &AppHandle,
    id: &str,
    text: &str,
    accel: Option<&str>,
) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, id, text, true, accel)
}

/// An item that replays its shortcut in the window.
fn key(app: &AppHandle, text: &str, accel: &str) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, format!("key:{accel}"), text, true, Some(accel))
}

fn sep(app: &AppHandle) -> tauri::Result<PredefinedMenuItem<Wry>> {
    PredefinedMenuItem::separator(app)
}

/// The whole menu bar. `archived` fills File › Reopen, so it is rebuilt
/// when that list changes (daemon::refresh_menu).
pub fn app_menu(app: &AppHandle, archived: &[ArchivedMate]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;

    let ttyl = Submenu::new(app, "ttyl", true)?;
    ttyl.append(&item(app, "about", tr("About ttyl"), None)?)?;
    ttyl.append(&sep(app)?)?;
    ttyl.append(&item(
        app,
        "settings",
        tr("Settings…"),
        Some("CmdOrCtrl+,"),
    )?)?;
    ttyl.append(&item(app, "setup", tr("Setup…"), None)?)?;
    ttyl.append(&item(app, "profiles", tr("Profiles…"), None)?)?;
    ttyl.append(&item(app, "phone", tr("Phone…"), None)?)?;
    ttyl.append(&sep(app)?)?;
    ttyl.append(&PredefinedMenuItem::services(app, None)?)?;
    ttyl.append(&sep(app)?)?;
    ttyl.append(&PredefinedMenuItem::hide(app, None)?)?;
    ttyl.append(&PredefinedMenuItem::hide_others(app, None)?)?;
    ttyl.append(&PredefinedMenuItem::show_all(app, None)?)?;
    ttyl.append(&sep(app)?)?;
    // ⌘Q quits through ttyl's own item: AppKit's `terminate:` would first
    // ask the window to close, and the window answers a close by hiding.
    ttyl.append(&item(app, "quit", tr("Quit ttyl"), Some("CmdOrCtrl+Q"))?)?;
    menu.append(&ttyl)?;

    let file = Submenu::new(app, tr("File"), true)?;
    file.append(&item(app, "new", tr("New Mate"), Some("CmdOrCtrl+N"))?)?;
    file.append(&key(app, tr("New Terminal Tab"), "CmdOrCtrl+T")?)?;
    file.append(&sep(app)?)?;
    file.append(&item(app, "workspaces", tr("Workspaces…"), None)?)?;
    file.append(&reopen(app, archived)?)?;
    file.append(&sep(app)?)?;
    file.append(&key(app, tr("Hide Box"), "CmdOrCtrl+W")?)?;
    file.append(&key(app, tr("Archive Mate…"), "CmdOrCtrl+Shift+W")?)?;
    menu.append(&file)?;

    let edit = Submenu::new(app, tr("Edit"), true)?;
    edit.append(&PredefinedMenuItem::undo(app, None)?)?;
    edit.append(&PredefinedMenuItem::redo(app, None)?)?;
    edit.append(&sep(app)?)?;
    edit.append(&PredefinedMenuItem::cut(app, None)?)?;
    edit.append(&PredefinedMenuItem::copy(app, None)?)?;
    edit.append(&PredefinedMenuItem::paste(app, None)?)?;
    edit.append(&PredefinedMenuItem::select_all(app, None)?)?;
    edit.append(&sep(app)?)?;
    edit.append(&PredefinedMenuItem::emoji_and_symbols(app, None)?)?;
    menu.append(&edit)?;

    let view = Submenu::new(app, tr("View"), true)?;
    view.append(&key(app, tr("Command Palette…"), "CmdOrCtrl+K")?)?;
    view.append(&key(app, tr("Router"), "CmdOrCtrl+0")?)?;
    view.append(&key(app, tr("Inbox Column"), "CmdOrCtrl+B")?)?;
    view.append(&key(app, tr("Sessions…"), "CmdOrCtrl+Shift+S")?)?;
    view.append(&sep(app)?)?;
    view.append(&item(
        app,
        "arrange",
        tr("Arrange Boxes"),
        Some("Alt+CmdOrCtrl+A"),
    )?)?;
    view.append(&key(app, tr("Expand Box"), "CmdOrCtrl+Shift+E")?)?;
    view.append(&key(app, tr("Focus Mode"), "CmdOrCtrl+Shift+F")?)?;
    view.append(&key(app, tr("Minimize All Boxes"), "Alt+CmdOrCtrl+M")?)?;
    view.append(&sep(app)?)?;
    view.append(&item(app, "huddle", tr("Team Stand-up"), None)?)?;
    view.append(&item(
        app,
        "snapshot",
        tr("Take a Snapshot (both ⇧)"),
        None,
    )?)?;
    view.append(&sep(app)?)?;
    view.append(&item(
        app,
        "look",
        &tr("Look & Feel…").replace('&', "&&"),
        None,
    )?)?;
    view.append(&PredefinedMenuItem::fullscreen(app, None)?)?;
    menu.append(&view)?;

    let mates = Submenu::new(app, tr("Mates"), true)?;
    mates.append(&item(app, "skills", tr("Skills…"), None)?)?;
    mates.append(&item(app, "routines", tr("Routines…"), None)?)?;
    mates.append(&item(app, "apps", tr("Apps…"), None)?)?;
    mates.append(&item(app, "artifacts", tr("Artifacts…"), None)?)?;
    mates.append(&sep(app)?)?;
    mates.append(&voice_menu(app)?)?;
    mates.append(&speak_menu(app)?)?;
    menu.append(&mates)?;

    let window = Submenu::new(app, tr("Window"), true)?;
    window.append(&PredefinedMenuItem::minimize(app, None)?)?;
    window.append(&PredefinedMenuItem::maximize(app, None)?)?;
    window.append(&sep(app)?)?;
    window.append(&key(app, tr("Next Box"), "CmdOrCtrl+`")?)?;
    window.append(&item(app, "window", tr("Open ttyl Window"), None)?)?;
    window.append(&sep(app)?)?;
    window.append(&PredefinedMenuItem::bring_all_to_front(app, None)?)?;
    menu.append(&window)?;

    let help = Submenu::new(app, tr("Help"), true)?;
    help.append(&item(app, "shortcuts", tr("Keyboard Shortcuts"), None)?)?;
    menu.append(&help)?;

    Ok(menu)
}

/// File › Reopen: the ten most recently archived mates.
pub fn reopen(app: &AppHandle, archived: &[ArchivedMate]) -> tauri::Result<Submenu<Wry>> {
    let recent = Submenu::with_id(app, "recent", tr("Reopen"), !archived.is_empty())?;
    for c in archived.iter().take(10) {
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
    Ok(recent)
}

pub fn voice_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let mode = app
        .try_state::<voice::Voice>()
        .map(|v| v.mode())
        .unwrap_or(voice::Mode::Off);
    let label = match mode {
        voice::Mode::Off => tr("Voice: Off"),
        voice::Mode::PushToTalk => tr("Voice: Push to talk"),
        voice::Mode::OpenMic => tr("Voice: Open mic"),
    };
    let menu = Submenu::with_id(app, "voice", label, true)?;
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
        menu.append(&CheckMenuItem::with_id(
            app,
            id,
            text,
            true,
            mode == m,
            accel,
        )?)?;
    }
    Ok(menu)
}

pub fn speak_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let speak = app
        .try_state::<speech::Speech>()
        .map(|s| s.prefs().mode)
        .unwrap_or_default();
    let menu = Submenu::with_id(app, "speak", tr("Speak replies"), true)?;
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
        menu.append(&CheckMenuItem::with_id(
            app,
            id,
            text,
            true,
            speak == m,
            None::<&str>,
        )?)?;
    }
    menu.append(&sep(app)?)?;
    menu.append(&item(app, "speak:stop", tr("Stop speaking"), None)?)?;
    menu.append(&item(
        app,
        "speak:settings",
        tr("Voices and notifications…"),
        None,
    )?)?;
    Ok(menu)
}

/// What a menu item does, for the menu bar and the moon menu alike.
pub fn handle(app: &AppHandle, id: &str) {
    match id {
        "new" => {
            // A new mate: no sticky target, and the bar ready.
            let _ = app.emit("ttyl://target", Vec::<serde_json::Value>::new());
            windows::show(app, Show::Bar);
        }
        "window" => windows::show(app, Show::Bar),
        "arrange" => windows::show(app, Show::Arrange),
        "quit" | "app-quit" => app.exit(0),
        "setup" => windows::show(app, Show::Setup),
        "huddle" => windows::show(app, Show::Huddle),
        "settings" => settings(app, "general"),
        "workspaces" | "skills" | "routines" | "profiles" | "apps" | "phone" | "about"
        | "artifacts" | "look" => settings(app, id),
        "shortcuts" => {
            // ⌘K lists every command with its key.
            windows::show(app, Show::Bar);
            menu_key(app, "CmdOrCtrl+K");
        }
        "snapshot" => snapshot::take(app),
        "voice:off" => crate::set_voice(app, voice::Mode::Off),
        "voice:ptt" => crate::set_voice(app, voice::Mode::PushToTalk),
        "voice:open" => crate::set_voice(app, voice::Mode::OpenMic),
        "speak:off" => speech::set_mode(app, SpeakMode::Off),
        "speak:conversation" => speech::set_mode(app, SpeakMode::Conversation),
        "speak:short" => speech::set_mode(app, SpeakMode::Short),
        "speak:always" => speech::set_mode(app, SpeakMode::Always),
        "speak:stop" => speech::stop(app),
        "speak:settings" => settings(app, "voice"),
        other => {
            if let Some(accel) = other.strip_prefix("key:") {
                menu_key(app, accel);
            } else if let Some(cid) = other.strip_prefix("open:") {
                windows::show(
                    app,
                    Show::Mate {
                        id: cid.to_owned(),
                        focus: true,
                    },
                );
            } else if let Some(cid) = other.strip_prefix("reopen:") {
                let (app, cid) = (app.clone(), cid.to_owned());
                tauri::async_runtime::spawn(async move {
                    let daemon = app.state::<Arc<Daemon>>();
                    let ok = daemon
                        .client
                        .post::<serde_json::Value>(&format!("/v1/mates/{cid}/reopen"), &())
                        .await;
                    if ok.is_ok() {
                        windows::show(
                            &app,
                            Show::Mate {
                                id: cid,
                                focus: true,
                            },
                        );
                    }
                });
            }
        }
    }
}

fn settings(app: &AppHandle, tab: &str) {
    windows::settings(app, windows::SettingsAsk::page(tab));
}

/// Replays a shortcut in the window (lib/menuKey.ts turns it into a key press).
fn menu_key(app: &AppHandle, accel: &str) {
    let _: R = app.emit_to(windows::focused_label(app), "ttyl://menu-key", accel);
}
