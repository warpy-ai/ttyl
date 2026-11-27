//! Desktop notifications, filtered by the owner's settings and the noise
//! rules in ttyl_desk::alerts (docs/DESIGN.md, "Notifications").
//!
//! Whether macOS lets ttyl notify at all is the onboarding's business
//! (setup.rs); this module only decides what's worth a tap on the shoulder.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use ttyl_desk::alerts::{AlertKind, AlertPrefs, Gate};

use crate::windows;

#[derive(Default)]
pub struct Alerts {
    prefs: Mutex<AlertPrefs>,
    gate: Mutex<Gate>,
}

fn prefs_path() -> PathBuf {
    crate::daemon::data_dir().join("alerts.json")
}

impl Alerts {
    pub fn load() -> Self {
        let prefs = std::fs::read(prefs_path())
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            prefs: Mutex::new(prefs),
            gate: Mutex::default(),
        }
    }

    pub fn prefs(&self) -> AlertPrefs {
        *self.prefs.lock().unwrap()
    }
}

/// Shows a notification unless the settings, the mate's visible box or
/// the noise rules say not to. Returns whether it was shown.
pub fn show(
    app: &AppHandle,
    mate_id: Option<&str>,
    kind: AlertKind,
    title: &str,
    body: &str,
) -> bool {
    let alerts = app.state::<Alerts>();
    let prefs = alerts.prefs();
    let visible = mate_id.is_some_and(|id| windows::box_visible(app, id));
    if !alerts
        .gate
        .lock()
        .unwrap()
        .allow(&prefs, mate_id, kind, visible, now_ms())
    {
        return false;
    }
    let mut n = app.notification().builder().title(title).body(body);
    if let Some(id) = mate_id {
        n = n.extra("mate_id", id);
    }
    if prefs.sound {
        n = n.sound(match kind {
            AlertKind::Error => "Basso",
            AlertKind::Question | AlertKind::Approval | AlertKind::Reminder => "Glass",
            _ => "Pop",
        });
    }
    n.show().is_ok()
}

/// Clicking a mate's notification opens its box.
pub fn handle_clicks(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |a| {
        if a.action_id() != "tap" {
            return;
        }
        let id = a
            .notification()
            .and_then(|n| n.extra().get("mate_id"))
            .and_then(|v| v.as_str())
            .map(str::to_owned);
        let app = handle.clone();
        tauri::async_runtime::spawn(async move {
            match id {
                Some(id) => {
                    let _ = windows::open_box(app, id, true, false).await;
                }
                None => windows::show_bar_now(&app),
            }
        });
    });
}

#[derive(Clone, Serialize)]
struct PrefsChanged {
    prefs: AlertPrefs,
}

#[tauri::command]
pub fn alert_prefs(alerts: tauri::State<'_, Alerts>) -> AlertPrefs {
    alerts.prefs()
}

#[tauri::command]
pub fn alert_set_prefs(app: AppHandle, prefs: AlertPrefs) -> Result<(), String> {
    let _ = std::fs::create_dir_all(crate::daemon::data_dir());
    std::fs::write(
        prefs_path(),
        serde_json::to_vec_pretty(&prefs).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    *app.state::<Alerts>().prefs.lock().unwrap() = prefs;
    let _ = app.emit("ttyl://alerts", PrefsChanged { prefs });
    Ok(())
}

/// A sample notification, for the settings panel. Ignores the noise rules
/// but not the master switch.
#[tauri::command]
pub fn alert_test(app: AppHandle) -> Result<(), String> {
    if !app.state::<Alerts>().prefs().enabled {
        return Err(ttyl_api::i18n::tr("notifications are off in ttyl").into());
    }
    app.notification()
        .builder()
        .title("ttyl")
        .body(ttyl_api::i18n::tr(
            "This is how a mate taps you on the shoulder.",
        ))
        .show()
        .map_err(|e| e.to_string())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
