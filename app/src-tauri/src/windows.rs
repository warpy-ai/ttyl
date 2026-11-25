//! Window management: the dock (top-left), the input bar (bottom centre),
//! the huddle (above the bar) and one chat box per open mate. Positions
//! and sizes follow docs/DESIGN.md.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};
use ttyl_api::api::{PatchMate, WindowState};
use ttyl_client::Method;

use crate::daemon::Daemon;

pub const BOX_SIZE: (f64, f64) = (420.0, 520.0);
pub const BOX_EXPANDED: (f64, f64) = (720.0, 640.0);
pub const BOX_MIN: (f64, f64) = (320.0, 240.0);
const BAR_WINDOW: (f64, f64) = (720.0, 340.0);
/// As wide as the input bar (640 px), so the huddle lines up with it.
const HUDDLE_WINDOW: (f64, f64) = (640.0, 520.0);
const MANAGE_WINDOW: (f64, f64) = (624.0, 584.0);
const ONBOARDING_WINDOW: (f64, f64) = (680.0, 600.0);
/// The input bar sits 28 px above the bottom of the work area.
const BAR_BOTTOM: f64 = 28.0;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct HitRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Default)]
pub struct Layout {
    /// Clickable areas per click-through window, in logical coordinates.
    hit: Mutex<HashMap<String, Vec<HitRect>>>,
    /// Bumped on every move or resize, so only the last one is saved.
    save_gen: Mutex<HashMap<String, u64>>,
}

fn boot_script(view: &str, id: Option<&str>, expanded: bool) -> String {
    let id = id
        .map(|i| format!("'{}'", i.replace(['\'', '\\'], "")))
        .unwrap_or("undefined".into());
    format!("window.__TTYL__ = {{ view: '{view}', id: {id}, expanded: {expanded} }};")
}

/// The primary screen's work area (excluding the menu bar and Dock), in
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

/// One screen: its work area in physical pixels, its scale, and whether the
/// macOS Dock is showing on it (the Dock is on one screen at a time; hidden
/// or auto-hidden it takes no room anywhere).
#[derive(Clone, Copy)]
struct Screen {
    area: (f64, f64, f64, f64),
    scale: f64,
    has_dock: bool,
}

fn screen_of(m: &tauri::Monitor) -> Screen {
    let (pos, size, area) = (m.position(), m.size(), m.work_area());
    let full = (
        pos.x as f64,
        pos.y as f64,
        size.width as f64,
        size.height as f64,
    );
    let work = (
        area.position.x as f64,
        area.position.y as f64,
        area.size.width as f64,
        area.size.height as f64,
    );
    // The menu bar only takes the top; any other inset is the Dock.
    let left = work.0 - full.0;
    let right = (full.0 + full.2) - (work.0 + work.2);
    let bottom = (full.1 + full.3) - (work.1 + work.3);
    Screen {
        area: work,
        scale: m.scale_factor(),
        has_dock: left > 1.0 || right > 1.0 || bottom > 1.0,
    }
}

/// Where the input bar lives: the screen showing the macOS Dock, so the bar
/// follows the Dock from screen to screen and sits above it. With the Dock
/// hidden, the screen under the pointer; otherwise the primary screen.
fn bar_screen(app: &AppHandle) -> Option<Screen> {
    let all: Vec<Screen> = app
        .available_monitors()
        .map(|ms| ms.iter().map(screen_of).collect())
        .unwrap_or_default();
    if let Some(s) = all.iter().find(|s| s.has_dock) {
        return Some(*s);
    }
    if let Ok(c) = app.cursor_position() {
        if let Ok(Some(m)) = app.monitor_from_point(c.x, c.y) {
            return Some(screen_of(&m));
        }
    }
    app.primary_monitor().ok().flatten().map(|m| screen_of(&m))
}

/// Top-left corner, in physical pixels, of a window of `size` (logical
/// points) centred along the bottom of the screen, `lift` points up.
fn bottom_centre(s: &Screen, size: (f64, f64), lift: f64) -> (i32, i32) {
    let (x, y, w, h) = s.area;
    (
        (x + (w - size.0 * s.scale) / 2.0).round() as i32,
        (y + h - (size.1 + lift) * s.scale).round() as i32,
    )
}

fn bar_spot(s: &Screen) -> (i32, i32) {
    bottom_centre(s, BAR_WINDOW, BAR_BOTTOM - 8.0)
}

fn huddle_spot(s: &Screen) -> (i32, i32) {
    bottom_centre(s, HUDDLE_WINDOW, BAR_BOTTOM + 72.0)
}

/// Moves the bar and the huddle next to the Dock if they are not there.
fn place_bar(app: &AppHandle) {
    let Some(screen) = bar_screen(app) else {
        return;
    };
    for (label, (x, y)) in [("bar", bar_spot(&screen)), ("huddle", huddle_spot(&screen))] {
        let Some(w) = app.get_webview_window(label) else {
            continue;
        };
        let Ok(pos) = w.outer_position() else {
            continue;
        };
        if (pos.x - x).abs() > 2 || (pos.y - y).abs() > 2 {
            let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
}

/// The Dock can move to another screen (or edge) at any time and macOS
/// sends no event the shell sees, so check once a second.
pub fn spawn_bar_follow(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(1000));
        let visible = ["bar", "huddle"].iter().any(|l| {
            app.get_webview_window(l)
                .is_some_and(|w| w.is_visible().unwrap_or(false))
        });
        if visible {
            place_bar(&app);
        }
    });
}

fn overlay<'a>(
    app: &'a AppHandle,
    label: &str,
    view: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .initialization_script(boot_script(view, None, false))
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible_on_all_workspaces(true)
}

pub fn create_dock(app: &AppHandle) -> tauri::Result<()> {
    let (x, y, _, _) = work_area(app);
    let w = overlay(app, "dock", "dock")
        .inner_size(460.0, 220.0)
        .position(x, y)
        .focused(false)
        .build()?;
    w.set_ignore_cursor_events(true)?;
    Ok(())
}

pub fn create_bar(app: &AppHandle) -> tauri::Result<()> {
    let (x, y, w, h) = work_area(app);
    let win = overlay(app, "bar", "bar")
        .inner_size(BAR_WINDOW.0, BAR_WINDOW.1)
        .position(
            x + (w - BAR_WINDOW.0) / 2.0,
            y + h - BAR_WINDOW.1 - BAR_BOTTOM + 8.0,
        )
        .build()?;
    // Then over to whichever screen shows the Dock.
    place_bar(app);
    win.set_focus()?;
    Ok(())
}

pub fn create_huddle(app: &AppHandle) -> tauri::Result<()> {
    let (x, y, w, h) = work_area(app);
    overlay(app, "huddle", "huddle")
        .inner_size(HUDDLE_WINDOW.0, HUDDLE_WINDOW.1)
        .position(
            x + (w - HUDDLE_WINDOW.0) / 2.0,
            y + h - BAR_BOTTOM - 72.0 - HUDDLE_WINDOW.1,
        )
        .visible(false)
        .build()?;
    Ok(())
}

pub fn toggle_bar(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("bar") {
        if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
            let _ = w.hide();
        } else {
            show_bar_now(app);
        }
    }
}

pub fn show_bar_now(app: &AppHandle) {
    place_bar(app);
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
pub fn show_bar(app: AppHandle) {
    show_bar_now(&app);
}

#[tauri::command]
pub fn hide_bar(app: AppHandle) {
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.hide();
    }
}

#[tauri::command]
pub fn show_huddle(app: AppHandle) {
    place_bar(&app);
    if let Some(w) = app.get_webview_window("huddle") {
        let _ = w.show();
    }
}

/// The routines, profiles and integrations panel: an ordinary (not always-on-top) glass
/// window in the middle of the screen, created on first use.
#[tauri::command]
pub fn show_manage(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    let tab = match tab.as_deref() {
        Some("profiles") => "profiles",
        Some("voice") => "voice",
        Some("integrations") => "integrations",
        Some("team") => "team",
        Some("about") => "about",
        _ => "routines",
    };
    if let Some(w) = app.get_webview_window("manage") {
        let _ = app.emit_to("manage", "ttyl://manage", tab);
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let (x, y, w, h) = work_area(&app);
    let (width, height) = MANAGE_WINDOW;
    let win = WebviewWindowBuilder::new(&app, "manage", WebviewUrl::App("index.html".into()))
        .initialization_script(format!(
            "window.__TTYL__ = {{ view: 'manage', tab: '{tab}' }};"
        ))
        .title("ttyl routines, profiles and integrations")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .inner_size(width, height)
        .position(x + (w - width) / 2.0, y + (h - height) / 3.0)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub fn hide_manage(app: AppHandle) {
    if let Some(w) = app.get_webview_window("manage") {
        let _ = w.hide();
    }
}

/// The setup window: shown on first run and from "Setup…" in the menu bar
/// menu. An ordinary focused window in the middle of the screen.
#[tauri::command]
pub fn show_onboarding(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("onboarding") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let (x, y, w, h) = work_area(&app);
    let (width, height) = ONBOARDING_WINDOW;
    let win = WebviewWindowBuilder::new(&app, "onboarding", WebviewUrl::App("index.html".into()))
        .initialization_script("window.__TTYL__ = { view: 'onboarding' };")
        .title("Set up ttyl")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .inner_size(width, height)
        .position(x + (w - width) / 2.0, y + (h - height) / 3.0)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub fn hide_onboarding(app: AppHandle) {
    if let Some(w) = app.get_webview_window("onboarding") {
        let _ = w.close();
    }
}

#[tauri::command]
pub fn hide_huddle(app: AppHandle) {
    if let Some(w) = app.get_webview_window("huddle") {
        let _ = w.hide();
    }
}

pub fn huddle_visible(app: &AppHandle) -> bool {
    app.get_webview_window("huddle")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

fn box_label(id: &str) -> String {
    format!("box-{id}")
}

pub fn box_visible(app: &AppHandle, id: &str) -> bool {
    app.get_webview_window(&box_label(id))
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

pub fn close_box_window(app: &AppHandle, id: &str) {
    if let Some(w) = app.get_webview_window(&box_label(id)) {
        let _ = w.destroy();
    }
}

/// Opens or focuses a mate's box, at its saved place if it has one.
#[tauri::command]
pub async fn open_box(app: AppHandle, id: String, focus: bool, expand: bool) -> Result<(), String> {
    let label = box_label(&id);
    if let Some(w) = app.get_webview_window(&label) {
        w.show().map_err(|e| e.to_string())?;
        if expand {
            toggle_expand_window(&w);
        }
        if focus {
            w.set_focus().map_err(|e| e.to_string())?;
        }
        save_window(&app, &id, &w);
        return Ok(());
    }

    let daemon = app.state::<Arc<Daemon>>();
    let saved: Option<WindowState> = daemon
        .client
        .get::<ttyl_api::api::MateView>(&format!("/v1/mates/{id}"))
        .await
        .ok()
        .and_then(|c| c.window);
    let expanded = expand || saved.is_some_and(|s| s.expanded);
    let (w, h) = match saved {
        Some(s) if !expand => (s.width, s.height),
        _ if expanded => BOX_EXPANDED,
        _ => BOX_SIZE,
    };
    let (x, y) = match saved {
        Some(s) => (s.x, s.y),
        None => {
            // Cascade new boxes from just right of the dock.
            let open = app
                .webview_windows()
                .keys()
                .filter(|l| l.starts_with("box-"))
                .count() as f64;
            let (ax, ay, _, _) = work_area(&app);
            (ax + 200.0 + open * 36.0, ay + 60.0 + open * 30.0)
        }
    };
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .initialization_script(boot_script("box", Some(&id), expanded))
        .title("ttyl")
        .transparent(true)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .min_inner_size(BOX_MIN.0, BOX_MIN.1)
        .inner_size(w, h)
        .position(x, y)
        .focused(focus);
    let win = builder.build().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
        let _ = apply_vibrancy(
            &win,
            NSVisualEffectMaterial::HudWindow,
            Some(NSVisualEffectState::Active),
            Some(16.0),
        );
    }
    save_window(&app, &id, &win);
    Ok(())
}

/// Hides a box; the mate keeps running in the dock.
#[tauri::command]
pub fn hide_box(app: AppHandle, id: String) {
    if let Some(w) = app.get_webview_window(&box_label(&id)) {
        let _ = w.hide();
        save_window(&app, &id, &w);
    }
}

#[tauri::command]
pub fn toggle_expand(app: AppHandle, id: String) {
    if let Some(w) = app.get_webview_window(&box_label(&id)) {
        toggle_expand_window(&w);
    }
}

fn toggle_expand_window(w: &WebviewWindow) {
    let scale = w.scale_factor().unwrap_or(1.0);
    let (Ok(size), Ok(pos)) = (w.inner_size(), w.outer_position()) else {
        return;
    };
    let size = size.to_logical::<f64>(scale);
    let pos = pos.to_logical::<f64>(scale);
    let target = if size.width >= BOX_EXPANDED.0 - 1.0 {
        BOX_SIZE
    } else {
        BOX_EXPANDED
    };
    // Stay centred where it was.
    let cx = pos.x + size.width / 2.0;
    let cy = pos.y + size.height / 2.0;
    let _ = w.set_size(LogicalSize::new(target.0, target.1));
    let _ = w.set_position(LogicalPosition::new(
        cx - target.0 / 2.0,
        cy - target.1 / 2.0,
    ));
}

fn window_state(w: &WebviewWindow) -> Option<WindowState> {
    let scale = w.scale_factor().ok()?;
    let size = w.inner_size().ok()?.to_logical::<f64>(scale);
    let pos = w.outer_position().ok()?.to_logical::<f64>(scale);
    Some(WindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        open: w.is_visible().unwrap_or(false),
        expanded: size.width >= BOX_EXPANDED.0 - 1.0,
    })
}

/// Saves a box's place half a second after it stops moving.
fn save_window(app: &AppHandle, id: &str, w: &WebviewWindow) {
    let gen = {
        let layout = app.state::<Layout>();
        let mut gens = layout.save_gen.lock().unwrap();
        let g = gens.entry(id.to_owned()).or_insert(0);
        *g += 1;
        *g
    };
    let app = app.clone();
    let id = id.to_owned();
    let w = w.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let current = app
            .state::<Layout>()
            .save_gen
            .lock()
            .unwrap()
            .get(&id)
            .copied();
        if current != Some(gen) {
            return;
        }
        let Some(state) = window_state(&w) else {
            return;
        };
        let daemon = app.state::<Arc<Daemon>>();
        let _ = daemon
            .client
            .request::<serde_json::Value>(
                Method::PATCH,
                &format!("/v1/mates/{id}"),
                Some(&PatchMate {
                    window: Some(state),
                    ..Default::default()
                }),
            )
            .await;
    });
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let label = window.label().to_owned();
    let Some(id) = label.strip_prefix("box-") else {
        if label == "manage" {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        }
        if label == "huddle" {
            if let WindowEvent::Focused(false) = event {
                // The huddle closes when you click away.
                let _ = window.hide();
            }
        }
        return;
    };
    let app = window.app_handle();
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if let Some(w) = app.get_webview_window(&label) {
                save_window(app, id, &w);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            // ⌘W hides the box; the mate keeps running.
            api.prevent_close();
            let _ = window.hide();
            if let Some(w) = app.get_webview_window(&label) {
                save_window(app, id, &w);
            }
        }
        _ => {}
    }
}

/// The UI reports which parts of a click-through window take clicks.
#[tauri::command]
pub fn set_hit_regions(window: Window, layout: tauri::State<'_, Layout>, rects: Vec<HitRect>) {
    layout
        .hit
        .lock()
        .unwrap()
        .insert(window.label().to_owned(), rects);
}

/// Makes the dock, bar and huddle windows click-through except where the UI
/// says there is something to click.
pub fn spawn_hit_test(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last: HashMap<String, bool> = HashMap::new();
        loop {
            std::thread::sleep(Duration::from_millis(30));
            let Ok(cursor) = app.cursor_position() else {
                continue;
            };
            let regions = app.state::<Layout>().hit.lock().unwrap().clone();
            for (label, rects) in regions {
                let Some(w) = app.get_webview_window(&label) else {
                    continue;
                };
                if !w.is_visible().unwrap_or(false) {
                    continue;
                }
                let (Ok(pos), Ok(scale)) = (w.inner_position(), w.scale_factor()) else {
                    continue;
                };
                let lx = (cursor.x - pos.x as f64) / scale;
                let ly = (cursor.y - pos.y as f64) / scale;
                let inside = rects
                    .iter()
                    .any(|r| lx >= r.x && lx <= r.x + r.width && ly >= r.y && ly <= r.y + r.height);
                if last.get(&label) != Some(&inside) {
                    let _ = w.set_ignore_cursor_events(!inside);
                    last.insert(label, inside);
                }
            }
        }
    });
}

/// Reopens the boxes that were open when the app last quit.
pub fn restore_boxes(app: &AppHandle, mates: &[ttyl_api::api::MateView]) {
    for c in mates {
        if c.window.is_some_and(|w| w.open) && app.get_webview_window(&box_label(&c.id)).is_none() {
            let app = app.clone();
            let id = c.id.clone();
            tauri::async_runtime::spawn(async move {
                let _ = open_box(app, id, false, false).await;
            });
        }
    }
}

fn visible_boxes(app: &AppHandle) -> Vec<(String, WebviewWindow)> {
    let mut boxes: Vec<(String, WebviewWindow)> = app
        .webview_windows()
        .into_iter()
        .filter(|(l, w)| l.starts_with("box-") && w.is_visible().unwrap_or(false))
        .collect();
    boxes.sort_by(|a, b| a.0.cmp(&b.0));
    boxes
}

/// ⌥⌘A: tiles every open box over the free part of the screen, right of
/// the dock and above the input bar.
#[tauri::command]
pub fn arrange_boxes(app: AppHandle) {
    let boxes = visible_boxes(&app);
    if boxes.is_empty() {
        return;
    }
    let (ax, ay, aw, ah) = work_area(&app);
    let gap = 12.0;
    let left = ax + 180.0;
    let top = ay + 12.0;
    let width = (ax + aw - 12.0) - left;
    let height = (ay + ah - BAR_BOTTOM - 72.0) - top;
    let n = boxes.len();
    let cols = (n as f64).sqrt().ceil() as usize;
    let rows = n.div_ceil(cols);
    let cell_w = (width - gap * (cols as f64 - 1.0)) / cols as f64;
    let cell_h = (height - gap * (rows as f64 - 1.0)) / rows as f64;
    let w = cell_w.clamp(BOX_MIN.0, BOX_EXPANDED.0);
    let h = cell_h.clamp(BOX_MIN.1, BOX_EXPANDED.1);
    for (i, (label, win)) in boxes.iter().enumerate() {
        let (c, r) = (i % cols, i / cols);
        let x = left + c as f64 * (cell_w + gap) + (cell_w - w).max(0.0) / 2.0;
        let y = top + r as f64 * (cell_h + gap);
        let _ = win.set_size(LogicalSize::new(w, h));
        let _ = win.set_position(LogicalPosition::new(x, y));
        if let Some(id) = label.strip_prefix("box-") {
            save_window(&app, id, win);
        }
    }
}

/// ⌥⌘M: minimizes every box to the dock.
#[tauri::command]
pub fn minimize_boxes(app: AppHandle) {
    for (label, win) in visible_boxes(&app) {
        let _ = win.hide();
        if let Some(id) = label.strip_prefix("box-") {
            save_window(&app, id, &win);
        }
    }
}

/// ⌘`: focuses the next open box.
#[tauri::command]
pub fn cycle_boxes(app: AppHandle) {
    let boxes = visible_boxes(&app);
    if boxes.is_empty() {
        return;
    }
    let current = boxes
        .iter()
        .position(|(_, w)| w.is_focused().unwrap_or(false));
    let next = current.map(|i| (i + 1) % boxes.len()).unwrap_or(0);
    let _ = boxes[next].1.set_focus();
}
