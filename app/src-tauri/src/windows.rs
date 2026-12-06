//! The one ttyl window (label `main`, docs/DESIGN.md "The one window"):
//! workspaces as tabs, every mate a session, the input bar along the
//! bottom, Settings and Setup as sheets inside it. The menu bar menu,
//! ⌥Space, notifications and ttyld ask it to show things with a `Show`;
//! closing it only hides it, and ttyl stays in the menu bar.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window,
    WindowEvent,
};

use crate::artifact_scheme;

pub(crate) const MAIN: &str = "main";

/// What the window is asked to show (`Show` in app/src/lib/bridge.ts).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Show {
    /// A mate's session; `focus` gives it the keyboard.
    Mate { id: String, focus: bool },
    /// The input bar takes the keyboard.
    Bar,
    /// Settings on a tab (`workspace:N` for one workspace).
    Settings { tab: String },
    /// Setup, as on the first run.
    Setup,
    /// The team stand-up.
    Huddle,
    /// A mate's fresh merge card: the window shows the stand-up when that
    /// mate is in the workspace on screen.
    Merge { mate_id: String },
    /// Tile every open session again.
    Arrange,
}

/// What the window shows right now, as it last said (`window_shows`).
#[derive(Default)]
pub struct Shown {
    mates: Mutex<HashSet<String>>,
    huddle: Mutex<bool>,
}

/// The window on screen, creating it (hidden) the first time.
fn main_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(w) = app.get_webview_window(MAIN) {
        return Ok(w);
    }
    let (x, y, w, h) = work_area(app);
    let (ww, wh) = ((w - 80.0).min(1440.0), (h - 60.0).min(900.0));
    let nonces = Arc::clone(&app.state::<Arc<artifact_scheme::Nonces>>());
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .initialization_script(crate::language::boot_script())
        .initialization_script(crate::hotkeys::boot_script())
        // It sees the artifact frames' navigations too.
        .on_navigation(move |url| artifact_scheme::may_navigate(&nonces, url))
        .title("ttyl")
        .resizable(true)
        .min_inner_size(760.0, 480.0)
        .inner_size(ww, wh)
        .position(x + (w - ww) / 2.0, y + (h - wh) / 2.0)
        .visible(false);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // Inset like Rex, and centred on the tabs in the 48 pt title bar
        // (styles.css, .window-title). tao grows the buttons' container to
        // `y` plus a button's height and keeps them at its bottom, so a
        // button's centre lands at about `y` from the top.
        .traffic_light_position(tauri::LogicalPosition::new(24.0, 24.0))
        // The page's ground is 98 % opaque while Look & feel's Translucent
        // window is on (styles.css, `:root.translucent body`), so the
        // desktop shows through it faintly, blurred.
        .transparent(true)
        .effects(
            tauri::window::EffectsBuilder::new()
                .effect(tauri::window::Effect::UnderWindowBackground)
                .build(),
        );
    // Elsewhere the window draws its own title bar, with minimize, maximize
    // and close (app/src/views/Window.tsx), and has no menu bar: its keys
    // are the window's own.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    let window = builder.build()?;
    #[cfg(not(target_os = "macos"))]
    let _ = window.remove_menu();
    Ok(window)
}

/// The primary screen's work area (without the menu bar and Dock), in
/// logical points: (x, y, width, height).
fn work_area(app: &AppHandle) -> (f64, f64, f64, f64) {
    let Some(m) = app.primary_monitor().ok().flatten() else {
        return (0.0, 25.0, 1440.0, 875.0);
    };
    let scale = m.scale_factor();
    let area = m.work_area();
    (
        area.position.x as f64 / scale,
        area.position.y as f64 / scale,
        area.size.width as f64 / scale,
        area.size.height as f64 / scale,
    )
}

/// Brings the window forward with the keyboard.
pub fn open(app: &AppHandle) {
    match main_window(app) {
        Ok(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        Err(e) => eprintln!("ttyl: could not open the window: {e}"),
    }
}

/// Brings the window forward and shows `what` in it.
pub fn show(app: &AppHandle, what: Show) {
    open(app);
    tell(app, what);
}

/// Shows `what` in the window without bringing it forward (a mate's
/// `show_box`, a fresh merge): it is there when you look.
pub fn tell(app: &AppHandle, what: Show) {
    let _ = app.emit_to(MAIN, "ttyl://show", what);
}

/// The window is on screen (not hidden, not minimized).
fn visible(app: &AppHandle) -> bool {
    app.get_webview_window(MAIN)
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
}

/// ⌥Space and a click on the menu bar icon: the window with the input bar
/// ready, or, when it already has the keyboard, away.
pub fn toggle(app: &AppHandle) {
    let focused = app
        .get_webview_window(MAIN)
        .is_some_and(|w| w.is_focused().unwrap_or(false));
    if visible(app) && focused {
        // Hiding the app, not just the window, hands the keyboard back to
        // the app you were in; coming back shows the window again
        // (watch_activation).
        #[cfg(target_os = "macos")]
        let _ = app.hide();
        #[cfg(not(target_os = "macos"))]
        if let Some(w) = app.get_webview_window(MAIN) {
            let _ = w.hide();
        }
    } else {
        show(app, Show::Bar);
    }
}

/// Whether a mate's session is on screen, so its notification can stay quiet.
pub fn shows_mate(app: &AppHandle, id: &str) -> bool {
    visible(app) && app.state::<Shown>().mates.lock().unwrap().contains(id)
}

/// Whether the stand-up is on screen (it shows group replies itself).
pub fn shows_huddle(app: &AppHandle) -> bool {
    visible(app) && *app.state::<Shown>().huddle.lock().unwrap()
}

/// The window says which sessions and whether the huddle show.
#[tauri::command]
pub fn window_shows(shown: tauri::State<'_, Shown>, mates: Vec<String>, huddle: bool) {
    *shown.mates.lock().unwrap() = mates.into_iter().collect();
    *shown.huddle.lock().unwrap() = huddle;
}

/// Closing the window hides it; ttyl keeps running in the menu bar.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != MAIN {
        return;
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let _ = window.hide();
    }
}

/// ttyl came to the front (⌘Tab, its Dock icon): the window comes back.
#[cfg(target_os = "macos")]
pub fn watch_activation(app: &AppHandle) {
    use objc2_foundation::NSNotification;
    let app = app.clone();
    let block = block2::RcBlock::new(move |_: std::ptr::NonNull<NSNotification>| {
        // Off the main thread, like the other window work here.
        let app = app.clone();
        std::thread::spawn(move || {
            if !visible(&app) {
                open(&app);
            }
        });
    });
    // SAFETY: AppKit's own notification name, valid for the life of the
    // app; no object filter, and with no queue the block runs on the
    // posting (main) thread.
    let token = unsafe {
        objc2_foundation::NSNotificationCenter::defaultCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(objc2_app_kit::NSApplicationDidBecomeActiveNotification),
                None,
                None,
                &block,
            )
    };
    // Observes for as long as the app runs.
    std::mem::forget(token);
}

#[cfg(not(target_os = "macos"))]
pub fn watch_activation(_app: &AppHandle) {}
