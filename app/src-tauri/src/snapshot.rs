//! Snapshot from any app: press both ⇧ keys together and drag over what
//! you want a mate to see (or press Space and click a window). The picture
//! lands in the input bar as an attachment, ready to send.
//!
//! Both shifts can't be a global shortcut, so a thread reads the modifier
//! state every 40 ms (`CGEventSourceFlagsState`, which carries left and
//! right shift as separate bits). The capture is the system's own
//! `screencapture -i`, so the crosshair, Space for a window and Esc to
//! cancel all work as they do for ⌘⇧4. macOS asks for Screen Recording the
//! first time; onboarding offers it ahead of that.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter};

use crate::windows;

static TAKING: AtomicBool = AtomicBool::new(false);

/// Where snapshots are saved before they are sent.
fn folder() -> PathBuf {
    if std::env::var_os("TTYL_APP_DATA_DIR").is_some() {
        return crate::daemon::data_dir().join("snapshots");
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join("Library/Caches/ttyl/snapshots")
}

/// Takes a snapshot now, from the hotkey or the menu bar menu. Returns at
/// once; the bar gets `ttyl://snapshot` with the file's path when there is
/// one (nothing when the owner pressed Esc).
pub fn take(app: &AppHandle) {
    if TAKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(path) = capture(&["-i"]) {
            let a = app.clone();
            let _ = app.run_on_main_thread(move || windows::show(&a, windows::Show::Bar));
            let _ = app.emit("ttyl://snapshot", path.to_string_lossy().to_string());
        }
        TAKING.store(false, Ordering::SeqCst);
    });
}

/// Captures `x`,`y`,`w`,`h` (points, top left origin) with no picking: the
/// Browser surface's screenshot button, for the spot its page sits in. The
/// bar gets `ttyl://snapshot` as [`take`] does.
pub fn take_rect(app: &AppHandle, x: f64, y: f64, w: f64, h: f64) {
    let app = app.clone();
    std::thread::spawn(move || {
        let rect = format!("-R{x},{y},{w},{h}");
        if let Some(path) = capture(&[&rect]) {
            let a = app.clone();
            let _ = app.run_on_main_thread(move || windows::show(&a, windows::Show::Bar));
            let _ = app.emit("ttyl://snapshot", path.to_string_lossy().to_string());
        }
    });
}

/// `args` picks the area: `-i` for interactive, `-R<x,y,w,h>` for a rect.
fn capture(args: &[&str]) -> Option<PathBuf> {
    let dir = folder();
    std::fs::create_dir_all(&dir).ok()?;
    prune(&dir);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let path = dir.join(format!("snapshot-{stamp}.png"));
    // -x: no shutter sound, -o: no window shadow.
    let ok = std::process::Command::new("/usr/sbin/screencapture")
        .args(["-x", "-o"])
        .args(args)
        .arg(&path)
        .status()
        .is_ok_and(|s| s.success());
    (ok && path.is_file()).then_some(path)
}

/// Keeps the folder from growing: snapshots older than 30 days go (a
/// message that sent one shows it until then).
fn prune(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let month = std::time::Duration::from_secs(30 * 24 * 3600);
    for e in entries.flatten() {
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > month);
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Device-dependent bits of `CGEventFlags` (IOLLEvent.h).
#[cfg(any(target_os = "macos", test))]
const LEFT_SHIFT: u64 = 0x02;
#[cfg(any(target_os = "macos", test))]
const RIGHT_SHIFT: u64 = 0x04;
/// ⌃, ⌥ and ⌘: with any of these held it is some other shortcut.
#[cfg(any(target_os = "macos", test))]
const OTHERS: u64 = 0x0004_0000 | 0x0008_0000 | 0x0010_0000;

/// True on the moment both shifts are down with nothing else; holding them
/// fires once, and both must be let go before the next.
#[cfg(any(target_os = "macos", test))]
pub fn edge(flags: u64, armed: &mut bool) -> bool {
    let both = flags & LEFT_SHIFT != 0 && flags & RIGHT_SHIFT != 0 && flags & OTHERS == 0;
    let none = flags & (LEFT_SHIFT | RIGHT_SHIFT) == 0;
    if both && *armed {
        *armed = false;
        return true;
    }
    if none {
        *armed = true;
    }
    false
}

#[cfg(target_os = "macos")]
pub fn spawn_watch(app: AppHandle) {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceFlagsState(state: i32) -> u64;
    }
    /// kCGEventSourceStateCombinedSessionState
    const COMBINED: i32 = 0;
    std::thread::spawn(move || {
        let mut armed = true;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(40));
            // SAFETY: a plain C call taking an enum and returning flags.
            let flags = unsafe { CGEventSourceFlagsState(COMBINED) };
            if edge(flags, &mut armed) {
                take(&app);
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn spawn_watch(_app: AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_shifts_fire_once_until_released() {
        let mut armed = true;
        assert!(!edge(LEFT_SHIFT, &mut armed));
        assert!(edge(LEFT_SHIFT | RIGHT_SHIFT, &mut armed));
        assert!(
            !edge(LEFT_SHIFT | RIGHT_SHIFT, &mut armed),
            "held, not again"
        );
        assert!(!edge(RIGHT_SHIFT, &mut armed), "one still down");
        assert!(!edge(LEFT_SHIFT | RIGHT_SHIFT, &mut armed));
        assert!(!edge(0, &mut armed));
        assert!(edge(RIGHT_SHIFT | LEFT_SHIFT, &mut armed));
    }

    #[test]
    fn not_with_command_or_other_modifiers() {
        let mut armed = true;
        assert!(!edge(LEFT_SHIFT | RIGHT_SHIFT | 0x0010_0000, &mut armed));
        assert!(!edge(0, &mut armed));
        assert!(edge(LEFT_SHIFT | RIGHT_SHIFT, &mut armed));
    }
}
