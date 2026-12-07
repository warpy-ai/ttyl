//! Updates from the GitHub releases feed (Settings → General "Install
//! updates automatically", About's Updates row). A release carries
//! `latest.json` and signed bundles (docs/RELEASING.md); until the owner
//! puts the updater's public key in tauri.conf.json there is nothing to
//! check against, and the app says so instead of pretending.

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

/// tauri.conf.json's `plugins.updater.pubkey` until the owner sets it.
const UNSET: &str = "TTYL_UPDATER_PUBLIC_KEY_UNSET";

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum UpdateCheck {
    /// No public key in this build, so no update can be trusted.
    Unsigned,
    Current {
        version: String,
    },
    Available {
        version: String,
        notes: Option<String>,
    },
}

fn signed(app: &AppHandle) -> bool {
    let key = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str());
    key_is_set(key)
}

fn key_is_set(key: Option<&str>) -> bool {
    key.is_some_and(|k| !k.trim().is_empty() && k != UNSET)
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateCheck, String> {
    if !signed(&app) {
        return Ok(UpdateCheck::Unsigned);
    }
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    Ok(match found {
        Some(u) => UpdateCheck::Available {
            version: u.version,
            notes: u.body,
        },
        None => UpdateCheck::Current {
            version: app.package_info().version.to_string(),
        },
    })
}

/// Downloads and installs the newer version, then restarts into it.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    if install(&app).await? {
        app.restart()
    }
    // Nothing newer after all: keep running.
    Ok(())
}

/// Installs a newer version if there is one; it runs from the next launch.
async fn install(app: &AppHandle) -> Result<bool, String> {
    if !signed(app) {
        return Err("this build has no updater key".into());
    }
    let Some(update) = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(false);
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    Ok(true)
}

/// Present while "Install updates automatically" is off.
fn manual() -> std::path::PathBuf {
    crate::daemon::data_dir().join("updates-manual")
}

fn auto_on() -> bool {
    !manual().exists()
}

/// General's switch: whether it is on, and whether this build can update at all.
#[derive(Serialize)]
pub struct AutoUpdate {
    on: bool,
    signed: bool,
}

#[tauri::command]
pub fn update_auto(app: AppHandle) -> AutoUpdate {
    AutoUpdate {
        on: auto_on(),
        signed: signed(&app),
    }
}

#[tauri::command]
pub fn update_set_auto(on: bool) -> Result<(), String> {
    let path = manual();
    let done = if on {
        std::fs::remove_file(&path).or_else(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                Ok(())
            } else {
                Err(e)
            }
        })
    } else {
        let _ = std::fs::create_dir_all(crate::daemon::data_dir());
        std::fs::write(&path, b"")
    };
    done.map_err(|e| e.to_string())
}

/// At launch, with automatic updates on: install a newer version quietly.
pub fn spawn_auto(app: AppHandle) {
    if !auto_on() || !signed(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = install(&app).await {
            eprintln!("ttyl: automatic update failed: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_placeholder_key_is_not_a_key() {
        assert!(!key_is_set(None));
        assert!(!key_is_set(Some("")));
        assert!(!key_is_set(Some(UNSET)));
        assert!(key_is_set(Some(
            "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk="
        )));
    }

    #[test]
    fn a_check_reads_as_the_app_expects() {
        let json = |c: UpdateCheck| serde_json::to_value(c).unwrap();
        assert_eq!(
            json(UpdateCheck::Unsigned),
            serde_json::json!({ "state": "unsigned" })
        );
        assert_eq!(
            json(UpdateCheck::Available {
                version: "0.2.0".into(),
                notes: None
            }),
            serde_json::json!({ "state": "available", "version": "0.2.0", "notes": null })
        );
    }

    #[test]
    fn tauri_conf_ships_the_placeholder_and_the_github_feed() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &conf["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"][0],
            "https://github.com/warpy-ai/ttyl/releases/latest/download/latest.json"
        );
        assert!(updater["pubkey"].is_string());
    }
}
