//! Updates from the GitHub releases feed (Settings → General "Install
//! updates automatically", About's Updates row). A release carries
//! `latest.json` and signed bundles (docs/RELEASING.md); until the owner
//! puts the updater's public key in tauri.conf.json there is nothing to
//! check against, and the app says so instead of pretending.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Updater, UpdaterExt};

const RECHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

/// The app's full version, prerelease included, stamped by
/// `scripts/release-build.sh`. The bundle itself carries only `major.minor.patch`
/// (macOS bundle versions are numbers only), so `0.1.2-beta.3` would otherwise
/// call itself `0.1.2`, which semver ranks above `0.1.2-beta.4`: a beta never
/// saw the next beta.
const FULL_VERSION: Option<&str> = option_env!("TTYL_APP_VERSION");

/// The version this app is running: the stamped full one, else the bundle's.
fn current_version(bundle: &semver::Version) -> semver::Version {
    FULL_VERSION
        .and_then(|v| semver::Version::parse(v).ok())
        .unwrap_or_else(|| bundle.clone())
}

/// A release is an update when it is newer than the version really running.
fn is_newer(current: &semver::Version, remote: &semver::Version) -> bool {
    remote > current
}

/// The updater, comparing against the full version instead of the bundle's.
fn updater(app: &AppHandle) -> Result<Updater, String> {
    app.updater_builder()
        .version_comparator(|bundle, remote| is_newer(&current_version(&bundle), &remote.version))
        .build()
        .map_err(|e| e.to_string())
}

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

/// What the main window's title-bar update pill shows.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum UpdateBanner {
    /// A newer version is available to download and install.
    Available { version: String },
    /// Downloaded and installed in the background; a restart switches to it.
    Ready { version: String },
}

#[derive(Default)]
pub struct BannerState(Mutex<Option<UpdateBanner>>);

impl BannerState {
    fn get(&self) -> Option<UpdateBanner> {
        self.0.lock().ok().and_then(|g| g.clone())
    }

    fn set(&self, app: &AppHandle, next: Option<UpdateBanner>) {
        if let Ok(mut g) = self.0.lock() {
            if *g == next {
                return;
            }
            *g = next.clone();
        }
        let _ = app.emit("ttyl://update-banner", &next);
    }
}

/// Set while a download-and-install runs, so the background loop and a click
/// on the pill or About's row never install at the same time.
static INSTALLING: AtomicBool = AtomicBool::new(false);

struct InstallGuard;

impl InstallGuard {
    fn take() -> Option<Self> {
        INSTALLING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::Release);
    }
}

/// The feed has nothing newer: drop an `Available` pill, keep a `Ready` one
/// (that update is already installed and only needs a restart).
fn clear_stale(app: &AppHandle) {
    if let Some(state) = app.try_state::<BannerState>() {
        if !matches!(state.get(), Some(UpdateBanner::Ready { .. })) {
            state.set(app, None);
        }
    }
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
    let found = updater(&app)?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    Ok(match found {
        Some(u) => {
            if let Some(state) = app.try_state::<BannerState>() {
                if !matches!(state.get(), Some(UpdateBanner::Ready { .. })) {
                    state.set(
                        &app,
                        Some(UpdateBanner::Available {
                            version: u.version.clone(),
                        }),
                    );
                }
            }
            UpdateCheck::Available {
                version: u.version,
                notes: u.body,
            }
        }
        None => {
            clear_stale(&app);
            UpdateCheck::Current {
                version: current_version(&app.package_info().version).to_string(),
            }
        }
    })
}

/// Downloads and installs the newer version, then restarts into it.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    if install(&app).await?.is_some() {
        app.restart()
    }
    // Nothing newer after all: keep running.
    Ok(())
}

/// Current title-bar update pill state (if an update is available or ready).
#[tauri::command]
pub fn update_banner(state: State<'_, BannerState>) -> Option<UpdateBanner> {
    state.get()
}

/// Restarts into an update already installed in the background.
#[tauri::command]
pub fn update_restart(app: AppHandle) {
    app.restart()
}

/// Installs a newer version if there is one; returns its version when installed.
async fn install(app: &AppHandle) -> Result<Option<String>, String> {
    if !signed(app) {
        return Err("this build has no updater key".into());
    }
    let Some(_guard) = InstallGuard::take() else {
        return Err("an update is already installing".into());
    };
    let Some(update) = updater(app)?
        .check()
        .await
        .map_err(|e| e.to_string())?
    else {
        clear_stale(app);
        return Ok(None);
    };
    let version = update.version.clone();
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    Ok(Some(version))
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

/// At launch and periodically: with automatic updates on, install a newer
/// version quietly and show a restart button; with automatic updates off,
/// check the feed and show an update button when a newer version is out.
pub fn spawn_auto(app: AppHandle) {
    if !signed(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            if auto_on() {
                match install(&app).await {
                    Ok(Some(version)) => {
                        if let Some(state) = app.try_state::<BannerState>() {
                            state.set(&app, Some(UpdateBanner::Ready { version }));
                        }
                        break;
                    }
                    Ok(None) => {}
                    Err(e) => eprintln!("ttyl: automatic update failed: {e}"),
                }
            } else if let Ok(updater) = updater(&app) {
                match updater.check().await {
                    Ok(Some(update)) => {
                        if let Some(state) = app.try_state::<BannerState>() {
                            state.set(
                                &app,
                                Some(UpdateBanner::Available {
                                    version: update.version,
                                }),
                            );
                        }
                    }
                    Ok(None) => clear_stale(&app),
                    Err(_) => {}
                }
            }
            tokio::time::sleep(RECHECK_INTERVAL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    #[test]
    fn a_beta_sees_the_next_beta() {
        // The bundle says 0.1.2 for every 0.1.2-beta.N; the stamped version is the truth.
        assert!(is_newer(&v("0.1.2-beta.3"), &v("0.1.2-beta.4")));
        assert!(is_newer(&v("0.1.2-beta.4"), &v("0.1.2")));
        assert!(!is_newer(&v("0.1.2-beta.4"), &v("0.1.2-beta.4")));
        assert!(!is_newer(&v("0.1.2-beta.4"), &v("0.1.2-beta.3")));
        // What the bug did: the bare bundle version outranks the beta it came from.
        assert!(!is_newer(&v("0.1.2"), &v("0.1.2-beta.4")));
    }

    #[test]
    fn without_a_stamp_the_bundle_version_stands() {
        if FULL_VERSION.is_none() {
            assert_eq!(current_version(&v("0.1.0")), v("0.1.0"));
        }
    }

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
        assert_eq!(
            serde_json::to_value(UpdateBanner::Ready {
                version: "0.2.0".into(),
            })
            .unwrap(),
            serde_json::json!({ "state": "ready", "version": "0.2.0" })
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
