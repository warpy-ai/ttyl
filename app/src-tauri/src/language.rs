//! The language the app speaks (docs/I18N.md): the owner's pick from
//! Settings → About, or macOS's languages. The pages translate themselves
//! (app/src/lib/i18n); this side translates the menu bar menu, window
//! titles and test notifications, and tells ttyld, which writes
//! notifications and hands the language to new mates.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};
use ttyl_api::api::{LocaleView, PutLocale};
use ttyl_api::i18n::{self, Locale};
use ttyl_client::Method;

use crate::daemon::Daemon;

/// `system`, or a language tag ttyl speaks.
fn path() -> PathBuf {
    crate::daemon::data_dir().join("language")
}

fn valid(choice: &str) -> bool {
    choice == "system" || i18n::LOCALES.iter().any(|l| l.tag() == choice)
}

/// The saved choice; `system` when there is none.
pub fn choice() -> String {
    std::fs::read_to_string(path())
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| valid(s))
        .unwrap_or_else(|| "system".into())
}

/// macOS's preferred languages, most preferred first.
pub fn system_languages() -> Vec<String> {
    sys_locale::get_locales().collect()
}

pub fn resolve(choice: &str) -> Locale {
    if choice == "system" {
        system_languages()
            .iter()
            .find_map(|l| Locale::parse(l))
            .unwrap_or_default()
    } else {
        Locale::parse(choice).unwrap_or_default()
    }
}

/// Sets the process-wide language from the saved choice (at startup).
pub fn load() {
    i18n::set_locale(resolve(&choice()));
}

/// Prepended to every page's boot script: the choice and macOS's
/// languages, so a page knows its language before it renders.
pub fn boot_script() -> String {
    let js = serde_json::json!({ "choice": choice(), "system": system_languages() });
    format!("window.__TTYL_LANG__ = {js};")
}

/// Tells ttyld the language, so its notifications and new mates use it.
pub async fn tell_daemon(daemon: &Daemon) {
    let body = PutLocale {
        locale: i18n::locale().tag().to_owned(),
    };
    if let Err(e) = daemon
        .client
        .request::<LocaleView>(Method::PUT, "/v1/locale", Some(&body))
        .await
    {
        eprintln!("ttyl: couldn't set ttyld's language: {e:#}");
    }
}

#[tauri::command]
pub async fn set_language(
    app: AppHandle,
    window: tauri::WebviewWindow,
    choice: String,
) -> Result<(), String> {
    if !valid(&choice) {
        return Err(format!("ttyl doesn't speak `{choice}` yet"));
    }
    let _ = std::fs::create_dir_all(crate::daemon::data_dir());
    std::fs::write(path(), &choice).map_err(|e| e.to_string())?;
    let before = i18n::locale();
    let now = resolve(&choice);
    i18n::set_locale(now);
    crate::daemon::refresh_menu(app.clone());
    let daemon = app.state::<std::sync::Arc<Daemon>>().inner().clone();
    tell_daemon(&daemon).await;
    if now != before {
        // The caller reloads itself; every other page reloads with the new
        // choice in its storage, since its boot script still has the old one.
        let set = serde_json::to_string(&choice).unwrap_or_default();
        for (label, w) in app.webview_windows() {
            if label != window.label() {
                let _ = w.eval(format!(
                    "try {{ localStorage.setItem('ttyl.language', {set}) }} catch {{}}; location.reload()"
                ));
            }
        }
        crate::windows::retitle(&app);
    }
    Ok(())
}
