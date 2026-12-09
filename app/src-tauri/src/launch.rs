//! A timeline of the app's launch (#476): when the shell started, when the
//! window opened, when ttyld answered, when the stream connected and when
//! the roster first painted. Each mark is one line, `launch +<ms> <label>`,
//! on stderr and in `launch.log` in the data folder (rewritten each launch),
//! so a slow start shows which step took the time.

use std::io::Write;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

static START: OnceLock<Instant> = OnceLock::new();
static SEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Starts the clock; call first thing in `run`.
pub fn begin() {
    START.get_or_init(Instant::now);
}

/// Records `label`, the first time only (a reconnect isn't a launch step).
pub fn mark(label: &str) {
    let Some(start) = START.get() else { return };
    {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        if seen.iter().any(|s| s == label) {
            return;
        }
        seen.push(label.to_string());
    }
    if label == "setup" {
        // Only the copy that stays open (not one the single-instance guard
        // turns away) starts a fresh log.
        let _ = std::fs::create_dir_all(crate::daemon::data_dir());
        let _ = std::fs::write(crate::daemon::data_dir().join("launch.log"), "");
    }
    let line = format!("launch +{} ms {label}", start.elapsed().as_millis());
    eprintln!("ttyl: {line}");
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(crate::daemon::data_dir().join("launch.log"))
    {
        let _ = writeln!(f, "{line}");
    }
}

/// A mark from the page (the roster's first paint).
#[tauri::command]
pub fn launch_mark(label: String) {
    mark(&label);
}
