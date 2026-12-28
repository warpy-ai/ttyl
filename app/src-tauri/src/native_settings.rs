//! The Mac's settings window: swift/Settings.swift draws the sidebar and the
//! form pages with system controls around the settings page's web view. The
//! page says what it holds (`settings_show`), and what the owner does in the
//! window goes back to it (`ttyl://settings-act`,
//! app/src/lib/nativeSettings.ts).

use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::OnceLock;

use tauri::{AppHandle, Emitter, WebviewWindow};

use crate::windows::SETTINGS;

/// Tells the page to draw no sidebar or title of its own.
pub const BOOT: &str = "window.__TTYL_NATIVE_SETTINGS__ = true;";

extern "C" {
    fn ttyl_settings_attach(window: *mut c_void, act: extern "C" fn(*const c_char));
    fn ttyl_settings_show(json: *const c_char) -> bool;
}

static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C" fn act(json: *const c_char) {
    // SAFETY: Swift passes a C string that lives for the length of the call.
    let said = unsafe { CStr::from_ptr(json) }.to_string_lossy();
    if let (Some(app), Ok(said)) = (APP.get(), serde_json::from_str::<serde_json::Value>(&said)) {
        let _ = app.emit_to(SETTINGS, "ttyl://settings-act", said);
    }
}

/// Puts the system's sidebar and controls in the settings window.
pub fn attach(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    let _ = APP.set(app.clone());
    let w = window.clone();
    window.run_on_main_thread(move || match w.ns_window() {
        // SAFETY: a live NSWindow, on the main thread.
        Ok(ns) => unsafe { ttyl_settings_attach(ns, act) },
        Err(e) => eprintln!("ttyl: settings has no window: {e}"),
    })
}

/// What the settings page holds now, as JSON (`NativeView`).
#[tauri::command]
pub fn settings_show(window: WebviewWindow, view: String) {
    if window.label() != SETTINGS {
        return;
    }
    let Ok(view) = CString::new(view) else { return };
    let _ = window.run_on_main_thread(move || {
        // SAFETY: a C string that outlives the call, on the main thread.
        if !unsafe { ttyl_settings_show(view.as_ptr()) } {
            eprintln!("ttyl: the settings page said something its window doesn't know");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A page as app/src/lib/nativeSettings.ts sends it; its own test writes
    /// this file, so the two sides can't drift apart.
    #[test]
    fn the_window_reads_what_the_page_sends() {
        let page = CString::new(include_str!("../swift/page.json")).unwrap();
        assert!(unsafe { ttyl_settings_show(page.as_ptr()) });
        let other = CString::new(r#"{"tab":"general"}"#).unwrap();
        assert!(!unsafe { ttyl_settings_show(other.as_ptr()) });
    }
}
