//! The side panel's Browser surface (#764, app/src/views/BrowserSurface.tsx):
//! each open page is a native child webview inside the main window, laid
//! over the spot the panel keeps for it. The panel says where that spot is
//! (`page_place`) whenever it moves, and hides the page when it goes away.
//!
//! These are real pages, not ttyld's shared headless browser (browser.rs
//! screencasts that one): they load http(s) only, and as remote origins
//! they can't reach the app's commands (Tauri's ACL refuses IPC from any
//! origin without a `remote` capability, and ttyl grants none).
//!
//! What a page does comes back as `ttyl://page` events: its address as it
//! loads, its title, and a link it wanted in a new window (the panel opens
//! it as a new tab of its own).

use serde::Serialize;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl};

use crate::windows::MAIN;

/// What a page says to the panel.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum PageEvent {
    /// It started (`loading`) or finished loading `url`.
    Load {
        id: String,
        url: String,
        loading: bool,
    },
    Title {
        id: String,
        title: String,
    },
    /// A link it wanted in a new window.
    Popup {
        id: String,
        url: String,
    },
}

const PREFIX: &str = "page-";

/// The panel's own ids: short, and safe in a webview label.
fn label(id: &str) -> Result<String, String> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("bad page id".into());
    }
    Ok(format!("{PREFIX}{id}"))
}

/// Only web pages load in the panel: no `file:`, no app scheme, no
/// `javascript:`. `about:blank` is a new tab before it has an address.
fn allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") || url.as_str() == "about:blank"
}

fn parse(url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|e| e.to_string())?;
    if allowed(&u) {
        Ok(u)
    } else {
        Err("only http and https pages open in the panel".into())
    }
}

fn page(app: &AppHandle, id: &str) -> Result<Webview, String> {
    app.get_webview(&label(id)?)
        .ok_or_else(|| "no such page".into())
}

fn emit(app: &AppHandle, ev: PageEvent) {
    let _ = app.emit_to(MAIN, "ttyl://page", ev);
}

/// The page's id from its label.
fn id_of(w: &Webview) -> String {
    w.label()
        .strip_prefix(PREFIX)
        .unwrap_or(w.label())
        .to_string()
}

/// Opens page `id` on `url` at `x`,`y` (`w`×`h` logical points from the
/// window's top left, as the panel measures its spot), or moves it there
/// and shows it if it is open already.
#[tauri::command]
pub async fn page_open(
    app: AppHandle,
    id: String,
    url: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    let name = label(&id)?;
    if let Some(p) = app.get_webview(&name) {
        place(&p, x, y, w, h)?;
        return p.show().map_err(|e| e.to_string());
    }
    let start = parse(&url)?;
    let window = app.get_window(MAIN).ok_or("no window")?;
    let (a, b, c) = (app.clone(), app.clone(), app.clone());
    let pid = id.clone();
    let builder = WebviewBuilder::new(&name, WebviewUrl::External(start))
        .on_navigation(allowed)
        .on_page_load(move |w, p| {
            let loading = matches!(p.event(), PageLoadEvent::Started);
            emit(
                &a,
                PageEvent::Load {
                    id: id_of(&w),
                    url: p.url().to_string(),
                    loading,
                },
            );
        })
        .on_document_title_changed(move |w, title| {
            emit(
                &b,
                PageEvent::Title {
                    id: id_of(&w),
                    title,
                },
            )
        })
        .on_new_window(move |url, _| {
            if allowed(&url) {
                emit(
                    &c,
                    PageEvent::Popup {
                        id: pid.clone(),
                        url: url.to_string(),
                    },
                );
            }
            NewWindowResponse::Deny
        });
    window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(w.max(1.0), h.max(1.0)),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn place(p: &Webview, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    p.set_bounds(tauri::Rect {
        position: LogicalPosition::new(x, y).into(),
        size: LogicalSize::new(w.max(1.0), h.max(1.0)).into(),
    })
    .map_err(|e| e.to_string())
}

/// The page's spot moved or changed size.
#[tauri::command]
pub fn page_place(
    app: AppHandle,
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    place(&page(&app, &id)?, x, y, w, h)
}

/// Hides the page (its tab is not in front) and keeps it loaded.
#[tauri::command]
pub fn page_hide(app: AppHandle, id: String) -> Result<(), String> {
    match app.get_webview(&label(&id)?) {
        Some(p) => p.hide().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[tauri::command]
pub fn page_navigate(app: AppHandle, id: String, url: String) -> Result<(), String> {
    page(&app, &id)?
        .navigate(parse(&url)?)
        .map_err(|e| e.to_string())
}

/// `back`, `forward` or `reload`.
#[tauri::command]
pub fn page_go(app: AppHandle, id: String, to: String) -> Result<(), String> {
    let p = page(&app, &id)?;
    match to.as_str() {
        "back" => p.eval("history.back()"),
        "forward" => p.eval("history.forward()"),
        "reload" => p.reload(),
        _ => return Err("go back, forward or reload".into()),
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn page_close(app: AppHandle, id: String) -> Result<(), String> {
    match app.get_webview(&label(&id)?) {
        Some(p) => p.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Screenshots the page as it sits on screen now, into the bar as an
/// attachment ready to send (`crate::snapshot::take_rect`).
#[tauri::command]
pub fn page_screenshot(app: AppHandle, id: String) -> Result<(), String> {
    let p = page(&app, &id)?;
    let window = app.get_window(MAIN).ok_or("no window")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let origin = window.outer_position().map_err(|e| e.to_string())?;
    let pos = p.position().map_err(|e| e.to_string())?;
    let size = p.size().map_err(|e| e.to_string())?;
    let x = (origin.x + pos.x) as f64 / scale;
    let y = (origin.y + pos.y) as f64 / scale;
    let w = size.width as f64 / scale;
    let h = size.height as f64 / scale;
    crate::snapshot::take_rect(&app, x, y, w, h);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_safe() {
        assert_eq!(label("a1_b-2").unwrap(), "page-a1_b-2");
        assert!(label("").is_err());
        assert!(label("a/b").is_err());
        assert!(label(&"x".repeat(65)).is_err());
    }

    #[test]
    fn only_web_pages_load() {
        assert!(parse("https://example.com/a?b").is_ok());
        assert!(parse("http://localhost:3000").is_ok());
        assert!(parse("about:blank").is_ok());
        for bad in [
            "file:///etc/passwd",
            "tauri://localhost/",
            "javascript:alert(1)",
            "ttyl-artifact://x",
            "not a url",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }
}
