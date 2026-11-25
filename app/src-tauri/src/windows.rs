//! Window management: the dock (top-left), the input bar (bottom centre),
//! the huddle (above the bar) and one chat box per open mate. Positions
//! and sizes follow docs/DESIGN.md.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    Window, WindowEvent,
};
use ttyl_api::api::{PatchMate, WindowState};
use ttyl_client::Method;

use crate::daemon::Daemon;
use crate::tiling::{self, Edge, Edges, Rect, Tiling};

pub const BOX_SIZE: (f64, f64) = (420.0, 520.0);
pub const BOX_EXPANDED: (f64, f64) = (720.0, 640.0);
const BAR_WINDOW: (f64, f64) = (720.0, 340.0);
/// As wide as the input bar (640 px), so the huddle lines up with it.
const HUDDLE_WINDOW: (f64, f64) = (640.0, 520.0);
const MANAGE_WINDOW: (f64, f64) = (760.0, 584.0);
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
    /// Where every open box sits.
    tiling: Mutex<Tiling>,
    /// The box covering the whole free area (⌘⇧E), if any.
    zoomed: Mutex<Option<String>>,
    /// Bumped on every layout change, so a newer slide stops an older one.
    slide_gen: AtomicU64,
    /// Bumped per drag or resize; the running one stops when it changes.
    gesture_gen: AtomicU64,
    /// Set by the page on mouse-up, for when the button state can't be read.
    released: AtomicBool,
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
    untile(app, id);
}

/// Opens or focuses a mate's box. Every open box has a place: a new one
/// takes a share of the free area and the others make room.
#[tauri::command]
pub async fn open_box(app: AppHandle, id: String, focus: bool, expand: bool) -> Result<(), String> {
    let label = box_label(&id);
    {
        let layout = app.state::<Layout>();
        layout.tiling.lock().unwrap().insert(&id, tile_area(&app));
        if expand {
            let mut zoomed = layout.zoomed.lock().unwrap();
            *zoomed = if zoomed.as_deref() == Some(id.as_str()) {
                None
            } else {
                Some(id.clone())
            };
        }
    }
    if let Some(w) = app.get_webview_window(&label) {
        w.show().map_err(|e| e.to_string())?;
        apply_tiling(&app, true);
        if focus {
            w.set_focus().map_err(|e| e.to_string())?;
        }
        save_window(&app, &id, &w);
        return Ok(());
    }

    // It pops in: built a little small in the middle of its place, then
    // grows into it while the others slide over.
    let place = place_of(&app, &id).unwrap_or(Rect {
        x: 200.0,
        y: 60.0,
        w: BOX_SIZE.0,
        h: BOX_SIZE.1,
    });
    let r = tiling::pop_in(place);
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .initialization_script(boot_script(
            "box",
            Some(&id),
            place.w >= BOX_EXPANDED.0 - 1.0,
        ))
        .title("ttyl")
        .transparent(true)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        // Tiles resize from the splits between them, not the window edges.
        .resizable(false)
        // The first click on a box that isn't focused still grabs a split
        // or a header, instead of only focusing the box.
        .accept_first_mouse(true)
        .inner_size(r.w, r.h)
        .position(r.x, r.y)
        .focused(focus);
    // No vibrancy: boxes are opaque. The window stays transparent only so
    // the box's rounded corners show.
    let win = builder.build().map_err(|e| e.to_string())?;
    apply_tiling(&app, true);
    save_window(&app, &id, &win);
    Ok(())
}

/// Takes a box out of the tiling, so its neighbours grow into the space.
fn untile(app: &AppHandle, id: &str) {
    let layout = app.state::<Layout>();
    let removed = layout.tiling.lock().unwrap().remove(id);
    let mut zoomed = layout.zoomed.lock().unwrap();
    if zoomed.as_deref() == Some(id) {
        *zoomed = None;
    }
    drop(zoomed);
    if removed {
        apply_tiling(app, true);
    }
}

/// Hides a box; the mate keeps running in the dock.
#[tauri::command]
pub fn hide_box(app: AppHandle, id: String) {
    if let Some(w) = app.get_webview_window(&box_label(&id)) {
        let _ = w.hide();
        save_window(&app, &id, &w);
    }
    untile(&app, &id);
}

/// ⌘⇧E and double-clicking the header: the box covers the whole free area
/// until it is toggled back; the others keep their places behind it.
#[tauri::command]
pub fn toggle_expand(app: AppHandle, id: String) {
    {
        let layout = app.state::<Layout>();
        if !layout.tiling.lock().unwrap().contains(&id) {
            return;
        }
        let mut zoomed = layout.zoomed.lock().unwrap();
        *zoomed = if zoomed.as_deref() == Some(id.as_str()) {
            None
        } else {
            Some(id.clone())
        };
    }
    apply_tiling(&app, true);
    if let Some(w) = app.get_webview_window(&box_label(&id)) {
        let _ = w.set_focus();
    }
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
            untile(app, id);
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
    let ids: Vec<String> = mates
        .iter()
        .filter(|c| c.window.is_some_and(|w| w.open))
        .filter(|c| app.get_webview_window(&box_label(&c.id)).is_none())
        .map(|c| c.id.clone())
        .collect();
    if ids.is_empty() {
        return;
    }
    let app = app.clone();
    // One after another, so they take their places in mate order.
    tauri::async_runtime::spawn(async move {
        for id in ids {
            let _ = open_box(app.clone(), id, false, false).await;
        }
    });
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

/// ⌥⌘A: gives every open box an even share again and lets go of an
/// expanded one.
#[tauri::command]
pub fn arrange_boxes(app: AppHandle) {
    {
        let layout = app.state::<Layout>();
        let area = tile_area(&app);
        let mut tiling = layout.tiling.lock().unwrap();
        for (label, _) in visible_boxes(&app) {
            if let Some(id) = label.strip_prefix("box-") {
                tiling.insert(id, area);
            }
        }
        tiling.balance();
        *layout.zoomed.lock().unwrap() = None;
    }
    apply_tiling(&app, true);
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
    let layout = app.state::<Layout>();
    *layout.tiling.lock().unwrap() = Tiling::default();
    *layout.zoomed.lock().unwrap() = None;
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

// ---- tiling ------------------------------------------------------------

/// The mate dock's column (three 40 px icons with 8 px gaps, 16 px in) and
/// some air: boxes never cover it.
const DOCK_CLEAR: f64 = 172.0;
/// The input bar (52 px tall, 28 px up) and some air above it.
const BAR_CLEAR: f64 = 96.0;
/// Space kept along the top and right of the screen.
const TILE_MARGIN: f64 = 12.0;

/// The part of the screen the boxes share: right of the mate dock, above
/// the input bar, on the main screen (where the dock is).
fn tile_area(app: &AppHandle) -> Rect {
    let (x, y, w, h) = work_area(app);
    Rect {
        x: x + DOCK_CLEAR,
        y: y + TILE_MARGIN,
        w: (w - DOCK_CLEAR - TILE_MARGIN).max(tiling::MIN_W),
        h: (h - TILE_MARGIN - BAR_CLEAR).max(tiling::MIN_H),
    }
}

/// What a box shows of its place: which edges can be dragged, and
/// whether it is expanded over the others.
#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct TileInfo {
    edges: Edges,
    zoomed: bool,
}

/// A box's place now, accounting for an expanded box.
fn place_of(app: &AppHandle, id: &str) -> Option<Rect> {
    let area = tile_area(app);
    let layout = app.state::<Layout>();
    if layout.zoomed.lock().unwrap().as_deref() == Some(id) {
        return Some(area);
    }
    let r = layout.tiling.lock().unwrap().rect(id, area);
    r
}

fn info_of(app: &AppHandle, id: &str) -> TileInfo {
    let layout = app.state::<Layout>();
    let zoomed = layout.zoomed.lock().unwrap().as_deref() == Some(id);
    TileInfo {
        edges: if zoomed {
            Edges::default()
        } else {
            layout.tiling.lock().unwrap().edges(id)
        },
        zoomed,
    }
}

fn rect_of(w: &WebviewWindow) -> Option<Rect> {
    let scale = w.scale_factor().ok()?;
    let pos = w.outer_position().ok()?.to_logical::<f64>(scale);
    let size = w.inner_size().ok()?.to_logical::<f64>(scale);
    Some(Rect {
        x: pos.x,
        y: pos.y,
        w: size.width,
        h: size.height,
    })
}

/// How long boxes take to reach a new place, on `tiling::ease`.
const SLIDE: Duration = Duration::from_millis(380);

/// Moves and resizes boxes, each in one step so a box never shows its new
/// size at its old position. On macOS that is one `setFrame` per window
/// on the main thread.
fn put_all(app: &AppHandle, frames: Vec<(String, Rect)>) {
    #[cfg(target_os = "macos")]
    {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            let raw: Vec<(*mut std::ffi::c_void, Rect)> = frames
                .iter()
                .filter_map(|(label, r)| {
                    let w = app2.get_webview_window(label)?;
                    w.ns_window().ok().map(|p| (p, *r))
                })
                .collect();
            // SAFETY: the windows were looked up just now, on the main
            // thread, so their NSWindows are alive for this call.
            unsafe { set_frames(&raw) };
        });
    }
    #[cfg(not(target_os = "macos"))]
    for (label, r) in frames {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_size(tauri::LogicalSize::new(r.w, r.h));
            let _ = w.set_position(LogicalPosition::new(r.x, r.y));
        }
    }
}

/// Sets each window's whole frame at once.
///
/// # Safety
/// Call on the main thread, with pointers to NSWindows that are alive.
#[cfg(target_os = "macos")]
unsafe fn set_frames(frames: &[(*mut std::ffi::c_void, Rect)]) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSWindow};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let mtm = MainThreadMarker::new_unchecked();
    // Cocoa counts y up from the bottom of the main screen.
    let Some(main) = NSScreen::screens(mtm).firstObject() else {
        return;
    };
    let top = main.frame().size.height;
    for (ptr, r) in frames {
        let win: &NSWindow = &*(*ptr as *const NSWindow);
        let frame = NSRect::new(NSPoint::new(r.x, top - r.y - r.h), NSSize::new(r.w, r.h));
        win.setFrame_display(frame, true);
    }
}

fn lerp(a: Rect, b: Rect, t: f64) -> Rect {
    let m = |p: f64, q: f64| p + (q - p) * t;
    Rect {
        x: m(a.x, b.x),
        y: m(a.y, b.y),
        w: m(a.w, b.w),
        h: m(a.h, b.h),
    }
}

/// Puts every open box in its place and tells each which edges it can
/// drag. With `slide`, the boxes glide there on `tiling::ease`; a newer
/// layout takes over mid-flight from wherever the boxes are.
fn apply_tiling(app: &AppHandle, slide: bool) {
    let ids = app.state::<Layout>().tiling.lock().unwrap().ids();
    let mut moves: Vec<(String, Rect)> = Vec::with_capacity(ids.len());
    for id in ids {
        let label = box_label(&id);
        if app.get_webview_window(&label).is_none() {
            continue;
        }
        let Some(r) = place_of(app, &id) else {
            continue;
        };
        let _ = app.emit_to(label.as_str(), "ttyl://tile", info_of(app, &id));
        moves.push((label, r));
    }
    let gen = app
        .state::<Layout>()
        .slide_gen
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    if !slide {
        put_all(app, moves);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let from: Vec<Option<Rect>> = moves
            .iter()
            .map(|(label, _)| app.get_webview_window(label).and_then(|w| rect_of(&w)))
            .collect();
        let start = Instant::now();
        loop {
            if app.state::<Layout>().slide_gen.load(Ordering::SeqCst) != gen {
                return;
            }
            let t = (start.elapsed().as_secs_f64() / SLIDE.as_secs_f64()).min(1.0);
            let e = tiling::ease(t);
            let frames = moves
                .iter()
                .zip(&from)
                .map(|((label, to), from)| {
                    let r = match from {
                        Some(a) if t < 1.0 => lerp(*a, *to, e),
                        _ => *to,
                    };
                    (label.clone(), r)
                })
                .collect();
            put_all(&app, frames);
            if t >= 1.0 {
                return;
            }
            // About 120 frames a second, for ProMotion screens.
            std::thread::sleep(Duration::from_millis(8));
        }
    });
}

/// A box asks which edges it can drag (once, when it loads).
#[tauri::command]
pub fn tile_info(window: Window) -> TileInfo {
    match window.label().strip_prefix("box-") {
        Some(id) => info_of(window.app_handle(), id),
        None => TileInfo::default(),
    }
}

#[derive(Debug, Clone, Copy)]
enum Gesture {
    /// Moving a box by its header, to drop it on another.
    Drag,
    /// Moving the split on one edge.
    Resize(Edge),
}

/// Pressing a box's header: the box follows the pointer, and letting go
/// over another box swaps the two. Anywhere else, it slides back.
#[tauri::command]
pub fn tile_drag(window: Window) {
    start_gesture(window, Gesture::Drag);
}

/// Pressing an edge between two boxes: the split follows the pointer.
#[tauri::command]
pub fn tile_resize(window: Window, edge: Edge) {
    start_gesture(window, Gesture::Resize(edge));
}

/// The page saw the mouse button go up.
#[tauri::command]
pub fn tile_release(app: AppHandle) {
    app.state::<Layout>().released.store(true, Ordering::SeqCst);
}

/// Whether the left mouse button is down, where the system says.
#[cfg(target_os = "macos")]
fn mouse_down() -> Option<bool> {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    }
    // kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft.
    // SAFETY: a pure query with plain integer arguments.
    Some(unsafe { CGEventSourceButtonState(0, 0) })
}

#[cfg(not(target_os = "macos"))]
fn mouse_down() -> Option<bool> {
    None
}

fn start_gesture(window: Window, g: Gesture) {
    let Some(id) = window.label().strip_prefix("box-").map(str::to_owned) else {
        return;
    };
    let app = window.app_handle().clone();
    let Some(w) = app.get_webview_window(window.label()) else {
        return;
    };
    let layout = app.state::<Layout>();
    if !layout.tiling.lock().unwrap().contains(&id) {
        return;
    }
    // An expanded box covers everything; there is nothing to drop it on.
    if matches!(g, Gesture::Drag) && layout.zoomed.lock().unwrap().as_deref() == Some(id.as_str()) {
        return;
    }
    layout.released.store(false, Ordering::SeqCst);
    let gen = layout.gesture_gen.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || run_gesture(app, w, id, g, gen));
}

fn run_gesture(app: AppHandle, w: WebviewWindow, id: String, g: Gesture, gen: u64) {
    let layout = app.state::<Layout>();
    let scale = w.scale_factor().unwrap_or(1.0);
    let cursor = || {
        app.cursor_position()
            .ok()
            .map(|p| (p.x / scale, p.y / scale))
    };
    let Some(start) = cursor() else {
        return;
    };
    let origin = rect_of(&w);
    let mut last = start;
    let mut target: Option<String> = None;
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        std::thread::sleep(Duration::from_millis(10));
        if layout.gesture_gen.load(Ordering::SeqCst) != gen
            || layout.released.load(Ordering::SeqCst)
            || mouse_down() == Some(false)
            || Instant::now() > deadline
        {
            break;
        }
        let Some(c) = cursor() else {
            continue;
        };
        if c == last {
            continue;
        }
        last = c;
        let area = tile_area(&app);
        match g {
            Gesture::Drag => {
                if let Some(o) = origin {
                    let _ = w.set_position(LogicalPosition::new(
                        o.x + c.0 - start.0,
                        o.y + c.1 - start.1,
                    ));
                }
                let hit = layout.tiling.lock().unwrap().hit(area, c.0, c.1, &id);
                if hit != target {
                    for (t, on) in [(&target, false), (&hit, true)] {
                        if let Some(t) = t {
                            let _ = app.emit_to(box_label(t).as_str(), "ttyl://tile-target", on);
                        }
                    }
                    target = hit;
                }
            }
            Gesture::Resize(edge) => {
                let moved = layout
                    .tiling
                    .lock()
                    .unwrap()
                    .resize(area, &id, edge, c.0, c.1);
                if moved {
                    apply_tiling(&app, false);
                }
            }
        }
    }
    if let Gesture::Drag = g {
        if let Some(t) = &target {
            layout.tiling.lock().unwrap().swap(&id, t);
            let _ = app.emit_to(box_label(t).as_str(), "ttyl://tile-target", false);
        }
        apply_tiling(&app, true);
    }
}
