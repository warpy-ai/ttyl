//! The global keys and what they do. The shell registers the keys where it
//! can (macOS, Linux on X11). Wayland gives no app the keys of other apps,
//! so there the desktop binds `ttyl app …`, which ttyld relays on the
//! stream. A key and its command both end in `dispatch`.

use std::ffi::OsString;

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};
use ttyl_api::api::AppAction;

use crate::windows::{self, Show};
use crate::{snapshot, voice};

struct Hotkey {
    shortcut: Shortcut,
    label: &'static str,
    pressed: AppAction,
    released: Option<AppAction>,
}

fn hotkeys() -> [Hotkey; 3] {
    [
        Hotkey {
            shortcut: Shortcut::new(Some(Modifiers::ALT), Code::Space),
            label: "⌥Space",
            pressed: AppAction::Toggle,
            released: None,
        },
        // Held for push-to-talk. Fn cannot be registered as a global
        // shortcut, so the default is ⌃⌥Space plus holding the bar's mic
        // button.
        Hotkey {
            shortcut: Shortcut::new(Some(Modifiers::ALT | Modifiers::CONTROL), Code::Space),
            label: "⌃⌥Space",
            pressed: AppAction::TalkStart,
            released: Some(AppAction::TalkStop),
        },
        Hotkey {
            shortcut: Shortcut::new(Some(Modifiers::ALT | Modifiers::SUPER), Code::KeyV),
            label: "⌥⌘V",
            pressed: AppAction::OpenMic,
            released: None,
        },
    ]
}

/// What pressing or letting go of a registered key does.
pub fn action(shortcut: &Shortcut, state: ShortcutState) -> Option<AppAction> {
    let key = hotkeys().into_iter().find(|k| k.shortcut == *shortcut)?;
    match state {
        ShortcutState::Pressed => Some(key.pressed),
        ShortcutState::Released => key.released,
    }
}

pub fn register(app: &AppHandle) {
    // On Wayland the plugin is not attached, and `global_shortcut()` would
    // panic.
    if wayland() {
        eprintln!(
            "ttyl: Wayland has no global keys for apps; bind `ttyl app toggle` and \
             `ttyl app talk start|stop` to keys in your desktop"
        );
        return;
    }
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    for key in hotkeys() {
        if let Err(e) = app.global_shortcut().register(key.shortcut) {
            eprintln!("ttyl: could not register {}: {e}", key.label);
        }
    }
}

/// Does what a global key does, from the key or from `ttyl app …`.
pub fn dispatch(app: &AppHandle, action: AppAction) {
    match action {
        AppAction::Toggle => windows::toggle(app),
        AppAction::TalkStart => talk(app, Some(true)),
        AppAction::TalkStop => talk(app, Some(false)),
        AppAction::TalkToggle => talk(app, None),
        AppAction::OpenMic => toggle_open_mic(app),
        AppAction::Snapshot => snapshot::take(app),
    }
}

/// Starts (`true`) or ends a push-to-talk hold; `None` does whichever
/// isn't happening.
fn talk(app: &AppHandle, down: Option<bool>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let down = down.unwrap_or_else(|| !app.state::<voice::Voice>().holding());
        if down {
            windows::show(&app, Show::Bar);
        }
        if let Err(message) = voice::push_to_talk(app.clone(), down).await {
            voice::report(&app, message);
        }
    });
}

/// Open mic on, or back to push-to-talk.
fn toggle_open_mic(app: &AppHandle) {
    let mode = match app.state::<voice::Voice>().mode() {
        voice::Mode::OpenMic => voice::Mode::PushToTalk,
        _ => voice::Mode::OpenMic,
    };
    crate::set_voice(app, mode);
}

/// Set for the page on Wayland, so it names the command to bind instead
/// of ⌥Space.
pub fn boot_script() -> &'static str {
    if wayland() {
        "window.__TTYL_BIND__ = true;"
    } else {
        ""
    }
}

/// A Wayland session, where the X11 key grabs behind the global shortcut
/// plugin never fire. The shell leaves the plugin out there.
pub(crate) fn wayland() -> bool {
    cfg!(target_os = "linux") && wayland_session(|k| std::env::var_os(k))
}

fn wayland_session(var: impl Fn(&str) -> Option<OsString>) -> bool {
    var("XDG_SESSION_TYPE").is_some_and(|t| t == "wayland")
        || var("WAYLAND_DISPLAY").is_some_and(|d| !d.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_key_does_its_action_on_press_and_release() {
        let at = |mods, code, state| action(&Shortcut::new(Some(mods), code), state);
        let (down, up) = (ShortcutState::Pressed, ShortcutState::Released);
        let talk = Modifiers::ALT | Modifiers::CONTROL;
        let mic = Modifiers::ALT | Modifiers::SUPER;
        assert_eq!(
            at(Modifiers::ALT, Code::Space, down),
            Some(AppAction::Toggle)
        );
        assert_eq!(at(Modifiers::ALT, Code::Space, up), None);
        assert_eq!(at(talk, Code::Space, down), Some(AppAction::TalkStart));
        assert_eq!(at(talk, Code::Space, up), Some(AppAction::TalkStop));
        assert_eq!(at(mic, Code::KeyV, down), Some(AppAction::OpenMic));
        assert_eq!(at(mic, Code::KeyV, up), None);
        assert_eq!(at(Modifiers::SUPER, Code::Space, down), None);
    }

    #[test]
    fn wayland_is_told_by_the_session() {
        let session = |vars: &[(&str, &str)]| {
            wayland_session(|k| {
                vars.iter()
                    .find(|(name, _)| *name == k)
                    .map(|(_, v)| OsString::from(v))
            })
        };
        assert!(session(&[("XDG_SESSION_TYPE", "wayland")]));
        assert!(session(&[("WAYLAND_DISPLAY", "wayland-1")]));
        assert!(!session(&[("XDG_SESSION_TYPE", "x11"), ("DISPLAY", ":0")]));
        assert!(!session(&[("WAYLAND_DISPLAY", "")]));
        assert!(!session(&[]));
    }
}
