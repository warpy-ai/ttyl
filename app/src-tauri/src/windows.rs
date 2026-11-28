//! Window management: the input bar with the workspaces beside it (bottom
//! centre, above the macOS Dock), the pill that stands in for the bar while
//! it is closed, the panel above the bar (settings, setup, a focused mate),
//! the huddle and one chat box per open mate. Positions and sizes follow
//! docs/DESIGN.md.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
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
use crate::tiling::{self, Edge, Edges, Rect, Tilings};

pub const BOX_SIZE: (f64, f64) = (420.0, 520.0);
pub const BOX_EXPANDED: (f64, f64) = (720.0, 640.0);
/// The input bar's width (`--bar-w` in styles.css). The panel above it and
/// the huddle are as wide, so they line up.
pub const BAR_W: f64 = 720.0;
/// The bar's window spans the whole screen width, so the workspaces fit
/// beside the bar; it is click-through outside what the UI draws.
/// Tall enough for the New workspace form above the bar (it scrolls past
/// this); capped by the screen in `bar_frame`.
const BAR_WINDOW_H: f64 = 640.0;
const HUDDLE_WINDOW: (f64, f64) = (BAR_W, 520.0);
/// The closed bar's pill (⌥Space), just above the macOS Dock.
/// Tall enough for the island that grows over the pill on hover; the rest
/// is click-through.
const PILL_WINDOW: (f64, f64) = (420.0, 300.0);
/// The input bar sits 12 px above the bottom of the work area, close to
/// the Dock.
const BAR_BOTTOM: f64 = 12.0;
/// The bar's resting height, and the gap between it and the panel above.
const BAR_H: f64 = 52.0;
const PANEL_GAP: f64 = 10.0;
/// Air kept above the panel, under the menu bar.
const PANEL_TOP: f64 = 12.0;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct HitRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Default)]
pub struct Layout {
    /// Where every open box sits, one tiling per screen.
    tiling: Mutex<Tilings>,
    /// Open boxes on another macOS Space (desktop) than the one showing on
    /// their screen, and the screen each was on. They are out of the tiling
    /// until their Space shows again.
    parked: Mutex<HashMap<String, String>>,
    /// The screen a box was last tiled on, so it reopens there.
    last_screen: Mutex<HashMap<String, String>>,
    /// "Keep mates on top" in the menu bar menu: boxes float over other
    /// apps' windows. Off, they are ordinary windows.
    on_top: AtomicBool,
    /// How far each screen's tiling is pulled in from its usual area, by
    /// dragging the boxes' outer edges: left, top, right, bottom.
    insets: Mutex<HashMap<String, Insets>>,
    /// The box covering the whole free area (⌘⇧E), if any.
    zoomed: Mutex<Option<String>>,
    /// Focus mode (⌘⇧F): one mate attached above the input bar, the
    /// others hidden until it ends.
    focus: Mutex<Option<String>>,
    /// The boxes focus mode hid, to show again when it ends.
    focus_hidden: Mutex<Vec<String>>,
    /// The boxes hidden with the input bar, to show again when it opens.
    with_bar: Mutex<Vec<String>>,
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
    /// Boxes with their side panel open: their column is that much wider.
    panels: Mutex<std::collections::HashSet<String>>,
    /// The screen you dragged the input bar to. Unset (or unplugged), the
    /// bar follows the macOS Dock.
    bar_screen: Mutex<Option<String>>,
    /// The bar is being dragged: nothing else moves it meanwhile.
    bar_dragging: AtomicBool,
    /// The workspace the input bar shows (the bar tells the shell).
    workspace: AtomicU32,
    /// ⌥⌘G pulled these boxes to the bar's screen from these screens;
    /// pressed again, they go back.
    gathered: Mutex<Vec<(String, String)>>,
    /// ⌥⌘M hid these boxes; pressed again with none showing, they open
    /// again.
    minimized: Mutex<Vec<String>>,
}

/// Window settings kept between runs.
#[derive(Debug, Default, Serialize, Deserialize)]
struct WindowPrefs {
    #[serde(default)]
    mates_on_top: bool,
    #[serde(default)]
    insets: HashMap<String, Insets>,
    #[serde(default)]
    bar_screen: Option<String>,
}

/// Points taken off a screen's tiling area: left, top, right, bottom.
type Insets = [f64; 4];

/// Writes the window settings.
fn save_prefs(app: &AppHandle) {
    let layout = app.state::<Layout>();
    let prefs = WindowPrefs {
        mates_on_top: layout.mates_on_top(),
        insets: layout.insets.lock().unwrap().clone(),
        bar_screen: layout.bar_screen.lock().unwrap().clone(),
    };
    if let Ok(json) = serde_json::to_vec_pretty(&prefs) {
        let _ = std::fs::create_dir_all(crate::daemon::data_dir());
        let _ = std::fs::write(prefs_path(), json);
    }
}

fn prefs_path() -> std::path::PathBuf {
    crate::daemon::data_dir().join("windows.json")
}

impl Layout {
    pub fn load() -> Self {
        let prefs: WindowPrefs = std::fs::read(prefs_path())
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let layout = Self::default();
        layout.on_top.store(prefs.mates_on_top, Ordering::SeqCst);
        *layout.insets.lock().unwrap() = prefs.insets;
        *layout.bar_screen.lock().unwrap() = prefs.bar_screen;
        layout.workspace.store(1, Ordering::SeqCst);
        layout
    }

    pub fn mates_on_top(&self) -> bool {
        self.on_top.load(Ordering::SeqCst)
    }
}

/// "Keep mates on top": the boxes, the input bar and its pill float over
/// every app, or (the default) are ordinary windows that go behind
/// whatever app you bring forward until ⌥Space brings them back.
pub fn set_mates_on_top(app: &AppHandle, on: bool) {
    app.state::<Layout>().on_top.store(on, Ordering::SeqCst);
    save_prefs(app);
    for (label, w) in app.webview_windows() {
        if label.starts_with("box-") || label == "bar" || label == "pill" {
            let _ = w.set_always_on_top(on);
        }
    }
}

fn boot_script(view: &str, id: Option<&str>, expanded: bool) -> String {
    let id = id
        .map(|i| format!("'{}'", i.replace(['\'', '\\'], "")))
        .unwrap_or("undefined".into());
    format!(
        "{} window.__TTYL__ = {{ view: '{view}', id: {id}, expanded: {expanded} }};",
        crate::language::boot_script()
    )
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

/// Where the input bar lives: the screen you dragged it to, while that
/// screen is plugged in. Otherwise the screen showing the macOS Dock, so
/// the bar follows the Dock from screen to screen and sits above it. With
/// the Dock hidden, the screen under the pointer; otherwise the primary
/// screen.
fn bar_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    let all = app.available_monitors().unwrap_or_default();
    let chosen = app.state::<Layout>().bar_screen.lock().unwrap().clone();
    if let Some(key) = chosen {
        if let Some(m) = all.iter().find(|m| display_of(m).key == key) {
            return Some(m.clone());
        }
    }
    if let Some(m) = all.iter().find(|m| screen_of(m).has_dock) {
        return Some(m.clone());
    }
    if let Some((x, y)) = cursor_logical(app) {
        if let Some(m) = all.iter().find(|m| logical_frame(m).contains(x, y)) {
            return Some(m.clone());
        }
    }
    app.primary_monitor().ok().flatten()
}

fn bar_screen(app: &AppHandle) -> Option<Screen> {
    bar_monitor(app).map(|m| screen_of(&m))
}

/// The pointer in logical points, measured like window positions (from the
/// top-left of the main screen). The shell reports it in pixels at the
/// main screen's scale whichever screen it is on, so it is divided by that
/// scale, not by a window's.
fn cursor_logical(app: &AppHandle) -> Option<(f64, f64)> {
    let c = app.cursor_position().ok()?;
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    Some((c.x / scale, c.y / scale))
}

/// A screen's whole frame in logical points.
fn logical_frame(m: &tauri::Monitor) -> Rect {
    let s = m.scale_factor();
    let (p, z) = (m.position(), m.size());
    Rect {
        x: p.x as f64 / s,
        y: p.y as f64 / s,
        w: z.width as f64 / s,
        h: z.height as f64 / s,
    }
}

/// A screen as the boxes see it: a name that stays put while it is
/// plugged in, and its work area in logical points.
#[derive(Debug, Clone)]
struct Display {
    key: String,
    frame: Rect,
    area: Rect,
}

fn display_of(m: &tauri::Monitor) -> Display {
    let s = m.scale_factor();
    let frame = logical_frame(m);
    let a = m.work_area();
    // Two screens of the same model share a name; where they sit tells
    // them apart.
    let name = m.name().cloned().unwrap_or_default();
    Display {
        key: format!("{name}@{},{}", frame.x.round(), frame.y.round()),
        frame,
        area: Rect {
            x: a.position.x as f64 / s,
            y: a.position.y as f64 / s,
            w: a.size.width as f64 / s,
            h: a.size.height as f64 / s,
        },
    }
}

fn displays(app: &AppHandle) -> Vec<Display> {
    app.available_monitors()
        .map(|ms| ms.iter().map(display_of).collect())
        .unwrap_or_default()
}

/// The screen holding a point, or the nearest one.
fn display_at(all: &[Display], x: f64, y: f64) -> Option<&Display> {
    all.iter().find(|d| d.frame.contains(x, y)).or_else(|| {
        all.iter().min_by(|a, b| {
            let dist = |d: &Display| {
                let cx = x.clamp(d.frame.x, d.frame.x + d.frame.w);
                let cy = y.clamp(d.frame.y, d.frame.y + d.frame.h);
                (cx - x).powi(2) + (cy - y).powi(2)
            };
            dist(a).total_cmp(&dist(b))
        })
    })
}

/// The screen with the input bar: where new boxes open.
fn bar_display(app: &AppHandle) -> Option<Display> {
    bar_monitor(app).map(|m| display_of(&m))
}

/// The screen a box is on now, by its middle.
fn display_of_window(app: &AppHandle, w: &WebviewWindow) -> Option<Display> {
    let r = rect_of(w)?;
    display_at(&displays(app), r.x + r.w / 2.0, r.y + r.h / 2.0).cloned()
}

/// The input bar's screen's work area in logical points.
fn bar_area(app: &AppHandle) -> (f64, f64, f64, f64) {
    match bar_display(app) {
        Some(d) => (d.area.x, d.area.y, d.area.w, d.area.h),
        None => work_area(app),
    }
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

/// A frame in physical pixels: x, y, width, height.
type Frame = (i32, i32, u32, u32);

/// The bar's window: the full width of the screen, along its bottom.
fn bar_frame(s: &Screen) -> Frame {
    let (x, y, w, h) = s.area;
    let height = (BAR_WINDOW_H * s.scale).min(h - (BAR_BOTTOM + 24.0) * s.scale);
    (
        x.round() as i32,
        (y + h - height - (BAR_BOTTOM - 8.0) * s.scale).round() as i32,
        w.round() as u32,
        height.round() as u32,
    )
}

fn sized(s: &Screen, size: (f64, f64), lift: f64) -> Frame {
    let (x, y) = bottom_centre(s, size, lift);
    (
        x,
        y,
        (size.0 * s.scale).round() as u32,
        (size.1 * s.scale).round() as u32,
    )
}

fn huddle_frame(s: &Screen) -> Frame {
    sized(s, HUDDLE_WINDOW, BAR_BOTTOM + 72.0)
}

/// The pill sits where the bar's bottom edge would be, so the bar opens
/// out of it.
fn pill_frame(s: &Screen) -> Frame {
    sized(s, PILL_WINDOW, BAR_BOTTOM - 14.0)
}

/// The panel above the input bar, as wide as the bar, up to just under the
/// menu bar: settings, setup and focus mode (docs/DESIGN.md, "Panel").
fn panel_logical(area: (f64, f64, f64, f64)) -> Rect {
    let (x, y, w, h) = area;
    let top = y + PANEL_TOP;
    let bottom = y + h - BAR_BOTTOM - BAR_H - PANEL_GAP;
    let width = BAR_W.min(w - 2.0 * TILE_MARGIN);
    Rect {
        x: x + (w - width) / 2.0,
        y: top,
        w: width,
        h: (bottom - top).max(tiling::MIN_H),
    }
}

/// The settings and setup windows draw their glass 12 px in from the
/// window edge, so its shadow shows; the window is that much bigger.
const PANEL_PAD: f64 = 12.0;

fn padded(r: Rect) -> Rect {
    Rect {
        x: r.x - PANEL_PAD,
        y: r.y - PANEL_PAD,
        w: r.w + 2.0 * PANEL_PAD,
        h: r.h + 2.0 * PANEL_PAD,
    }
}

fn panel_frame(s: &Screen) -> Frame {
    let (x, y, w, h) = s.area;
    let r = padded(panel_logical((0.0, 0.0, w / s.scale, h / s.scale)));
    (
        (x + r.x * s.scale).round() as i32,
        (y + r.y * s.scale).round() as i32,
        (r.w * s.scale).round() as u32,
        (r.h * s.scale).round() as u32,
    )
}

fn put_frame(w: &WebviewWindow, (x, y, width, height): Frame) {
    let pos = w.outer_position().ok();
    let size = w.inner_size().ok();
    let same = pos.is_some_and(|p| (p.x - x).abs() <= 2 && (p.y - y).abs() <= 2)
        && size.is_some_and(|z| z.width.abs_diff(width) <= 2 && z.height.abs_diff(height) <= 2);
    if !same {
        let _ = w.set_size(tauri::PhysicalSize::new(width, height));
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// Moves the bar, the pill, the huddle and the panels to the bottom of the
/// bar's screen if they are not there.
fn place_bar(app: &AppHandle) {
    if app.state::<Layout>().bar_dragging.load(Ordering::SeqCst) {
        return;
    }
    let Some(screen) = bar_screen(app) else {
        return;
    };
    for (label, frame) in [
        ("bar", bar_frame(&screen)),
        ("pill", pill_frame(&screen)),
        ("huddle", huddle_frame(&screen)),
        ("manage", panel_frame(&screen)),
        ("onboarding", panel_frame(&screen)),
    ] {
        if let Some(w) = app.get_webview_window(label) {
            put_frame(&w, frame);
        }
    }
}

/// The one window is showing: it has its own input bar, so the floating
/// bar and its pill stay away.
pub fn window_open(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
}

/// Puts the floating bar, huddle and pill away while the one window shows.
/// Torn-off boxes stay where they are.
fn hide_floating_bar(app: &AppHandle) {
    for label in ["huddle", "bar", "pill"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.hide();
        }
    }
}

/// The pill shows exactly while the bar is hidden (and the one window too).
fn sync_pill(app: &AppHandle) {
    if window_open(app) {
        if let Some(p) = app.get_webview_window("pill") {
            let _ = p.hide();
        }
        return;
    }
    let bar_open = app
        .get_webview_window("bar")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if let Some(p) = app.get_webview_window("pill") {
        let _ = if bar_open { p.hide() } else { p.show() };
    }
}

/// The Dock can move to another screen (or edge) at any time and macOS
/// sends no event the shell sees, so check once a second.
pub fn spawn_bar_follow(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(1000));
        let visible = ["bar", "pill", "huddle", "manage", "onboarding"]
            .iter()
            .any(|l| {
                app.get_webview_window(l)
                    .is_some_and(|w| w.is_visible().unwrap_or(false))
            });
        if visible {
            place_bar(&app);
        }
    });
}

/// Which open boxes are on the Space showing on their screen.
#[cfg(target_os = "macos")]
fn on_active_space(app: &AppHandle, labels: Vec<String>) -> HashMap<String, bool> {
    let (tx, rx) = std::sync::mpsc::channel();
    let app2 = app.clone();
    let sent = app.run_on_main_thread(move || {
        let mut out = HashMap::new();
        for label in labels {
            let Some(w) = app2.get_webview_window(&label) else {
                continue;
            };
            let Ok(ptr) = w.ns_window() else {
                continue;
            };
            // SAFETY: looked up just now, on the main thread, so it is alive.
            let win: &objc2_app_kit::NSWindow =
                unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
            out.insert(label, win.isOnActiveSpace());
        }
        let _ = tx.send(out);
    });
    if sent.is_err() {
        return HashMap::new();
    }
    // Not known in time: leave everything where it is.
    rx.recv_timeout(Duration::from_secs(2)).unwrap_or_default()
}

/// Without Spaces, every box is on the one showing.
#[cfg(not(target_os = "macos"))]
fn on_active_space(_app: &AppHandle, labels: Vec<String>) -> HashMap<String, bool> {
    labels.into_iter().map(|l| (l, true)).collect()
}

/// Keeps each screen's tiling true to what is on it:
///
/// - A box moved to another Space (desktop), with Mission Control, leaves
///   the tiling, and its neighbours grow into the space. When its Space
///   shows again it takes a share there, on whichever screen it is on.
/// - A screen that is unplugged hands its boxes to the screen they ended
///   up on (or the input bar's).
///
/// macOS sends nothing the shell sees for either, so check twice a second.
pub fn spawn_screen_watch(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let boxes = visible_boxes(&app);
        if boxes.is_empty()
            && app
                .state::<Layout>()
                .tiling
                .lock()
                .unwrap()
                .ids()
                .is_empty()
        {
            continue;
        }
        if reconcile_screens(&app, boxes) {
            apply_tiling(&app, true);
        }
    });
}

fn reconcile_screens(app: &AppHandle, boxes: Vec<(String, WebviewWindow)>) -> bool {
    let all = displays(app);
    let home = bar_display(app).map(|d| d.key).unwrap_or_default();
    let spaces = on_active_space(app, boxes.iter().map(|(l, _)| l.clone()).collect());
    let layout = app.state::<Layout>();
    let mut changed = false;
    // Screens that went away.
    {
        let mut tiling = layout.tiling.lock().unwrap();
        for screen in tiling.screens() {
            if all.iter().any(|d| d.key == screen) {
                continue;
            }
            for id in tiling.get(&screen).map(|t| t.ids()).unwrap_or_default() {
                let to = app
                    .get_webview_window(&box_label(&id))
                    .and_then(|w| display_of_window(app, &w))
                    .map(|d| d.key)
                    .filter(|k| *k != screen)
                    .unwrap_or_else(|| home.clone());
                tiling.move_to(&id, &to, tile_area(app, &to));
                changed = true;
            }
        }
    }
    // Boxes leaving or coming back to the Space on show.
    let focus = layout.focus.lock().unwrap().clone();
    for (label, w) in boxes {
        let Some(id) = label.strip_prefix("box-") else {
            continue;
        };
        let Some(&here) = spaces.get(&label) else {
            continue;
        };
        // Focus mode holds its one box above the bar; leave it be.
        if focus.as_deref() == Some(id) {
            continue;
        }
        let parked = layout.parked.lock().unwrap().contains_key(id);
        let mut tiling = layout.tiling.lock().unwrap();
        if !here && tiling.contains(id) {
            let screen = tiling.screen_of(id).unwrap_or_default().to_owned();
            tiling.remove(id);
            layout.parked.lock().unwrap().insert(id.to_owned(), screen);
            let mut zoomed = layout.zoomed.lock().unwrap();
            if zoomed.as_deref() == Some(id) {
                *zoomed = None;
            }
            changed = true;
        } else if here && parked {
            layout.parked.lock().unwrap().remove(id);
            let screen = display_of_window(app, &w)
                .map(|d| d.key)
                .unwrap_or_else(|| home.clone());
            tiling.insert(&screen, id, tile_area(app, &screen));
            changed = true;
        }
    }
    changed
}

/// A click-through window for the bar, its pill or the huddle. The bar and
/// the pill are ordinary windows (other apps go in front of them, ⌥Space
/// brings them back) unless "Keep mates on top" is on; the huddle floats,
/// and closes as soon as you click away.
fn overlay<'a>(
    app: &'a AppHandle,
    label: &str,
    view: &str,
    on_top: bool,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .initialization_script(boot_script(view, None, false))
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(on_top)
        // The first click on the bar while another app is in front reaches
        // what it lands on, instead of only bringing ttyl forward.
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible_on_all_workspaces(true)
}

/// The closed bar: a small ⌥Space pill where the bar was. It never takes
/// focus; clicking it opens the bar.
pub fn create_pill(app: &AppHandle) -> tauri::Result<()> {
    let (x, y, w, h) = work_area(app);
    let on_top = app.state::<Layout>().mates_on_top();
    let win = overlay(app, "pill", "pill", on_top)
        .inner_size(PILL_WINDOW.0, PILL_WINDOW.1)
        .position(
            x + (w - PILL_WINDOW.0) / 2.0,
            y + h - PILL_WINDOW.1 - BAR_BOTTOM + 14.0,
        )
        .focused(false)
        .visible(false)
        .build()?;
    win.set_ignore_cursor_events(true)?;
    Ok(())
}

pub fn create_bar(app: &AppHandle) -> tauri::Result<()> {
    let (x, y, w, h) = work_area(app);
    let on_top = app.state::<Layout>().mates_on_top();
    let win = overlay(app, "bar", "bar", on_top)
        .inner_size(w, BAR_WINDOW_H)
        .position(x, y + h - BAR_WINDOW_H - BAR_BOTTOM + 8.0)
        .build()?;
    // Then over to whichever screen shows the Dock.
    place_bar(app);
    win.set_focus()?;
    sync_pill(app);
    Ok(())
}

pub fn create_huddle(app: &AppHandle) -> tauri::Result<()> {
    let (x, y, w, h) = work_area(app);
    overlay(app, "huddle", "huddle", true)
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
    // ⌥Space with the one window open: bring it forward, or put it away.
    if let Some(main) = app.get_webview_window("main").filter(|_| window_open(app)) {
        if main.is_focused().unwrap_or(false) {
            let _ = main.minimize();
            show_bar_now(app);
        } else {
            let _ = main.set_focus();
        }
        return;
    }
    if let Some(w) = app.get_webview_window("bar") {
        if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
            hide_bar_now(app);
        } else {
            show_bar_now(app);
        }
    }
}

/// Hides the bar and every mate box with it (and the huddle); the pill
/// takes the bar's place. The boxes keep their places and come back when
/// the bar opens. Their saved state stays "open", so a restart restores
/// them too.
fn hide_bar_now(app: &AppHandle) {
    let boxes = visible_boxes(app);
    {
        let layout = app.state::<Layout>();
        // Boxes on another Space stay there: hidden and shown again, a
        // window comes back on the Space you are looking at.
        let parked = layout.parked.lock().unwrap().clone();
        let mut stash = layout.with_bar.lock().unwrap();
        for (label, w) in boxes {
            let Some(id) = label.strip_prefix("box-") else {
                continue;
            };
            if parked.contains_key(id) {
                continue;
            }
            let _ = w.hide();
            {
                if !stash.iter().any(|s| s == id) {
                    stash.push(id.to_owned());
                }
            }
        }
    }
    for label in ["huddle", "bar"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.hide();
        }
    }
    sync_pill(app);
}

/// Shows the boxes that hid with the bar, unless they were hidden or
/// closed since (or focus mode keeps them away).
fn restore_with_bar(app: &AppHandle) {
    let layout = app.state::<Layout>();
    let ids = std::mem::take(&mut *layout.with_bar.lock().unwrap());
    if ids.is_empty() {
        return;
    }
    let focus = layout.focus.lock().unwrap().clone();
    let away = layout.focus_hidden.lock().unwrap().clone();
    let tiling = layout.tiling.lock().unwrap();
    for id in ids {
        if !tiling.contains(&id) || away.contains(&id) {
            continue;
        }
        if focus.as_deref().is_some_and(|f| f != id) {
            continue;
        }
        if let Some(w) = app.get_webview_window(&box_label(&id)) {
            let _ = w.show();
        }
    }
}

pub fn show_bar_now(app: &AppHandle) {
    // The one window's own bar takes the keyboard instead.
    if let Some(main) = app.get_webview_window("main").filter(|_| window_open(app)) {
        let _ = main.set_focus();
        let _ = app.emit_to("main", "ttyl://focus-bar", ());
        return;
    }
    place_bar(app);
    restore_with_bar(app);
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.show();
        let _ = w.set_focus();
    }
    sync_pill(app);
    // ⌥Space brings the mates forward with the bar, over whatever app was
    // in front.
    raise_boxes(app);
}

/// Brings every box on this Space in front of other apps' windows, without
/// taking the keyboard from whichever window has it. An expanded box goes
/// last, so it stays over the others, and the input bar (or its pill) after
/// that, so its menus are never under a box.
pub fn raise_boxes(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let layout = app.state::<Layout>();
        let parked = layout.parked.lock().unwrap().clone();
        let zoomed = layout.zoomed.lock().unwrap().clone();
        let mut labels: Vec<String> = visible_boxes(app)
            .into_iter()
            .map(|(l, _)| l)
            .filter(|l| {
                l.strip_prefix("box-")
                    .is_some_and(|id| !parked.contains_key(id))
            })
            .collect();
        if let Some(z) = zoomed {
            let z = box_label(&z);
            if let Some(i) = labels.iter().position(|l| *l == z) {
                let z = labels.remove(i);
                labels.push(z);
            }
        }
        for l in ["bar", "pill"] {
            if app
                .get_webview_window(l)
                .is_some_and(|w| w.is_visible().unwrap_or(false))
            {
                labels.push(l.to_owned());
            }
        }
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            for label in labels {
                let Some(w) = app2.get_webview_window(&label) else {
                    continue;
                };
                let Ok(ptr) = w.ns_window() else {
                    continue;
                };
                // SAFETY: looked up just now, on the main thread, so it is alive.
                let win: &objc2_app_kit::NSWindow =
                    unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                win.orderFrontRegardless();
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[tauri::command]
pub fn show_bar(app: AppHandle) {
    show_bar_now(&app);
}

#[tauri::command]
pub fn hide_bar(app: AppHandle) {
    hide_bar_now(&app);
}

#[tauri::command]
pub fn show_huddle(app: AppHandle) {
    place_bar(&app);
    if let Some(w) = app.get_webview_window("huddle") {
        let _ = w.show();
    }
}

/// The settings panel (apps, routines, profiles, voice): a glass
/// window attached above the input bar, as wide as the bar, created on
/// first use.
/// Mate boxes are ordinary windows unless "Keep mates on top" makes them
/// float. The settings and setup windows go one level above floating, so
/// an open box never covers them.
fn above_boxes(app: &AppHandle, label: &'static str) {
    #[cfg(target_os = "macos")]
    {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(w) = app2.get_webview_window(label) else {
                return;
            };
            let Ok(ptr) = w.ns_window() else {
                return;
            };
            // SAFETY: looked up just now, on the main thread, so it is alive.
            let win: &objc2_app_kit::NSWindow =
                unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
            // NSFloatingWindowLevel (3), where the boxes are, plus one.
            win.setLevel(4);
            // Still never over another app: while ttyl is in the background
            // both sink to ordinary windows (`sink_panels`) and stay on
            // screen. Hiding them instead made settings flicker and vanish
            // whenever an app on another screen took focus.
            win.setHidesOnDeactivate(false);
        });
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.set_always_on_top(true);
    }
}

#[tauri::command]
pub fn show_manage(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    // `workspace:N` opens one workspace's settings.
    let tab: String = match tab.as_deref() {
        // The Integrations tab is now Apps.
        Some("integrations") => "apps".to_owned(),
        // The Plugins tab is now part of Skills.
        Some("plugins") => "skills".to_owned(),
        // The coding team lives in each workspace's settings now.
        Some("team") => "workspaces".to_owned(),
        Some(t @ ("profiles" | "voice" | "apps" | "about" | "workspaces" | "skills" | "phone")) => {
            t.to_owned()
        }
        Some(t)
            if t.strip_prefix("workspace:")
                .is_some_and(|n| n.len() == 1 && n.chars().all(|c| ('1'..='9').contains(&c))) =>
        {
            t.to_owned()
        }
        _ => "routines".to_owned(),
    };
    if let Some(w) = app.get_webview_window("manage") {
        let _ = app.emit_to("manage", "ttyl://manage", &tab);
        let _ = w.show();
        let _ = w.set_focus();
        show_bar_now(&app);
        let _ = w.set_focus();
        return Ok(());
    }
    let r = padded(panel_logical(work_area(&app)));
    let win = WebviewWindowBuilder::new(&app, "manage", WebviewUrl::App("index.html".into()))
        .initialization_script(format!(
            "{} window.__TTYL__ = {{ view: 'manage', tab: '{tab}' }};",
            crate::language::boot_script()
        ))
        .title(ttyl_api::i18n::tr("ttyl settings"))
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        // The first click after another app was in front reaches the button
        // it lands on, instead of only bringing ttyl forward.
        .accept_first_mouse(true)
        .inner_size(r.w, r.h)
        .position(r.x, r.y)
        .build()
        .map_err(|e| e.to_string())?;
    above_boxes(&app, "manage");
    // Then over to the Dock's screen, with the bar under it.
    show_bar_now(&app);
    let _ = win.set_focus();
    Ok(())
}

/// Window titles in the current language, after it changes.
pub fn retitle(app: &AppHandle) {
    use ttyl_api::i18n::tr;
    for (label, title) in [("manage", "ttyl settings"), ("onboarding", "Set up ttyl")] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.set_title(tr(title));
        }
    }
}

#[tauri::command]
pub fn hide_manage(app: AppHandle) {
    if let Some(w) = app.get_webview_window("manage") {
        let _ = w.hide();
    }
}

/// The setup window: shown on first run and from "Setup…" in the menu bar
/// menu. An ordinary focused window in the panel's place, above the bar.
#[tauri::command]
pub fn show_onboarding(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("onboarding") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let r = padded(panel_logical(work_area(&app)));
    let win = WebviewWindowBuilder::new(&app, "onboarding", WebviewUrl::App("index.html".into()))
        .initialization_script(format!(
            "{} window.__TTYL__ = {{ view: 'onboarding' }};",
            crate::language::boot_script()
        ))
        .title(ttyl_api::i18n::tr("Set up ttyl"))
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        // The first click after another app was in front reaches the button
        // it lands on, instead of only bringing ttyl forward.
        .accept_first_mouse(true)
        .inner_size(r.w, r.h)
        .position(r.x, r.y)
        .build()
        .map_err(|e| e.to_string())?;
    above_boxes(&app, "onboarding");
    show_bar_now(&app);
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
    // A helper lives in its parent's box, in the side panel.
    let id = app.state::<Arc<crate::Daemon>>().box_of(&id);
    let label = box_label(&id);
    // In focus mode, opening another mate moves the focus to it.
    switch_focus(&app, &id);
    // Mate boxes only show with the bar: opening one brings both back.
    let bar_hidden = app
        .get_webview_window("bar")
        .is_some_and(|w| !w.is_visible().unwrap_or(true));
    if bar_hidden {
        show_bar_now(&app);
    }
    // A box on another Space keeps its place there; focusing it takes you
    // to that Space.
    let parked = app
        .state::<Layout>()
        .parked
        .lock()
        .unwrap()
        .contains_key(&id);
    if parked {
        if let Some(w) = app.get_webview_window(&label) {
            w.set_focus().map_err(|e| e.to_string())?;
            return Ok(());
        }
        app.state::<Layout>().parked.lock().unwrap().remove(&id);
    }
    {
        let screen = home_screen(&app, &id);
        let layout = app.state::<Layout>();
        layout
            .tiling
            .lock()
            .unwrap()
            .insert(&screen, &id, tile_area(&app, &screen));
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
        } else {
            keep_bar_focus(&app);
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
        // An ordinary window: it goes behind an app you bring forward, and
        // lives on one Space, so Mission Control can move it to another.
        // "Keep mates on top" in the menu bar menu makes boxes float.
        .always_on_top(app.state::<Layout>().mates_on_top())
        .skip_taskbar(true)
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
    if !focus {
        keep_bar_focus(&app);
    }
    save_window(&app, &id, &win);
    Ok(())
}

/// Showing a box can make it the key window; when it wasn't meant to take
/// focus (⌘1–9 from the bar), the input bar keeps the keyboard.
fn keep_bar_focus(app: &AppHandle) {
    if let Some(bar) = app.get_webview_window("bar") {
        if bar.is_visible().unwrap_or(false) {
            let _ = bar.set_focus();
        }
    }
}

/// Focus mode is on another mate: hide that one and attach this one.
fn switch_focus(app: &AppHandle, id: &str) {
    let layout = app.state::<Layout>();
    let mut focus = layout.focus.lock().unwrap();
    let Some(current) = focus.clone() else {
        return;
    };
    if current == id {
        return;
    }
    if let Some(w) = app.get_webview_window(&box_label(&current)) {
        let _ = w.hide();
    }
    let mut hidden = layout.focus_hidden.lock().unwrap();
    hidden.retain(|h| h != id);
    if !hidden.contains(&current) {
        hidden.push(current);
    }
    *focus = Some(id.to_owned());
}

/// Ends focus mode: the hidden boxes come back to their places.
fn end_focus(app: &AppHandle) {
    let layout = app.state::<Layout>();
    if layout.focus.lock().unwrap().take().is_none() {
        return;
    }
    let hidden = std::mem::take(&mut *layout.focus_hidden.lock().unwrap());
    let tiling = layout.tiling.lock().unwrap();
    for id in hidden {
        if !tiling.contains(&id) {
            continue;
        }
        if let Some(w) = app.get_webview_window(&box_label(&id)) {
            let _ = w.show();
        }
    }
}

/// ⌘⇧F and the box's focus button: attaches the mate above the input bar,
/// as wide as the bar, and hides every other box until it is toggled off.
#[tauri::command]
pub fn toggle_focus(app: AppHandle, id: String) {
    let on = {
        let layout = app.state::<Layout>();
        if !layout.tiling.lock().unwrap().contains(&id) {
            return;
        }
        let on = layout.focus.lock().unwrap().as_deref() == Some(id.as_str());
        on
    };
    if on {
        end_focus(&app);
    } else {
        end_focus(&app);
        let layout = app.state::<Layout>();
        *layout.zoomed.lock().unwrap() = None;
        let mut hidden = Vec::new();
        let parked = layout.parked.lock().unwrap().clone();
        for (label, w) in visible_boxes(&app) {
            if let Some(other) = label.strip_prefix("box-") {
                if other != id && !parked.contains_key(other) {
                    let _ = w.hide();
                    hidden.push(other.to_owned());
                }
            }
        }
        *layout.focus_hidden.lock().unwrap() = hidden;
        *layout.focus.lock().unwrap() = Some(id.clone());
        show_bar_now(&app);
    }
    apply_tiling(&app, true);
    if let Some(w) = app.get_webview_window(&box_label(&id)) {
        let _ = w.set_focus();
    }
}

/// Takes a box out of the tiling, so its neighbours grow into the space.
fn untile(app: &AppHandle, id: &str) {
    {
        let layout = app.state::<Layout>();
        layout.focus_hidden.lock().unwrap().retain(|h| h != id);
        layout.with_bar.lock().unwrap().retain(|h| h != id);
        let focused = layout.focus.lock().unwrap().as_deref() == Some(id);
        if focused {
            end_focus(app);
        }
    }
    let layout = app.state::<Layout>();
    layout.parked.lock().unwrap().remove(id);
    layout.panels.lock().unwrap().remove(id);
    let removed = {
        let mut tiling = layout.tiling.lock().unwrap();
        if let Some(screen) = tiling.screen_of(id) {
            layout
                .last_screen
                .lock()
                .unwrap()
                .insert(id.to_owned(), screen.to_owned());
        }
        tiling.remove(id)
    };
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
    end_focus(&app);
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

/// How much wider a box gets with its side panel open (a subagent's
/// panel, docs/DESIGN.md "Helpers and side panels").
pub const PANEL_W: f64 = 360.0;

/// A box opened or closed its side panel: its column grows or gives the
/// room back. The panel is part of the box's own window, so there is never
/// a gap between them.
#[tauri::command]
pub fn box_panel(app: AppHandle, id: String, open: bool) {
    let layout = app.state::<Layout>();
    if layout.panels.lock().unwrap().contains(&id) == open {
        return;
    }
    let Some(screen) = layout
        .tiling
        .lock()
        .unwrap()
        .screen_of(&id)
        .map(str::to_owned)
    else {
        return;
    };
    // Read before taking the tiling again: it locks the insets.
    let area = tile_area(&app, &screen);
    if let Some(t) = layout.tiling.lock().unwrap().of_mut(&id) {
        t.widen(&id, area, if open { PANEL_W } else { -PANEL_W });
    }
    if open {
        layout.panels.lock().unwrap().insert(id.clone());
    } else {
        layout.panels.lock().unwrap().remove(&id);
    }
    apply_tiling(&app, true);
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
        if label == "manage" || label == "main" {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                // Closing the one window brings the floating bar back.
                if label == "main" {
                    show_bar_now(window.app_handle());
                }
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
        WindowEvent::Focused(true) => {
            // Clicking one box brings its neighbours forward too, so the
            // tiling comes back whole from behind another app.
            raise_boxes(app);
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
            // In logical points, measured the same way for the pointer and
            // the window: on a second screen with another scale than the
            // main one, mixing pixels put every click in the wrong place.
            let Some(cursor) = cursor_logical(&app) else {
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
                let pos = pos.to_logical::<f64>(scale);
                let lx = cursor.0 - pos.x;
                let ly = cursor.1 - pos.y;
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
/// Each comes back on the screen it was on (if that screen is still
/// there), left to right in the order they sat.
pub fn restore_boxes(app: &AppHandle, mates: &[ttyl_api::api::MateView]) {
    let all = displays(app);
    let mut open: Vec<(String, String, f64, f64)> = Vec::new();
    for c in mates {
        let Some(w) = c.window.filter(|w| w.open) else {
            continue;
        };
        if app.get_webview_window(&box_label(&c.id)).is_some() {
            continue;
        }
        let (cx, cy) = (w.x + w.width / 2.0, w.y + w.height / 2.0);
        let screen = all
            .iter()
            .find(|d| d.frame.contains(cx, cy))
            .map(|d| d.key.clone())
            .unwrap_or_default();
        open.push((c.id.clone(), screen, w.x, w.y));
    }
    if open.is_empty() {
        return;
    }
    open.sort_by(|a, b| {
        (&a.1, a.2.round() as i64, a.3.round() as i64).cmp(&(
            &b.1,
            b.2.round() as i64,
            b.3.round() as i64,
        ))
    });
    {
        let layout = app.state::<Layout>();
        let mut last = layout.last_screen.lock().unwrap();
        for (id, screen, _, _) in &open {
            if !screen.is_empty() {
                last.insert(id.clone(), screen.clone());
            }
        }
    }
    let ids: Vec<String> = open.into_iter().map(|o| o.0).collect();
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

/// ⌥⌘A: gives every open box an even share again, lets go of an
/// expanded one and gives each screen's tiling its full area back.
#[tauri::command]
pub fn arrange_boxes(app: AppHandle) {
    end_focus(&app);
    {
        let layout = app.state::<Layout>();
        let parked = layout.parked.lock().unwrap().clone();
        let home = bar_display(&app).map(|d| d.key).unwrap_or_default();
        let mut tiling = layout.tiling.lock().unwrap();
        for (label, w) in visible_boxes(&app) {
            if let Some(id) = label.strip_prefix("box-") {
                if parked.contains_key(id) || tiling.contains(id) {
                    continue;
                }
                let screen = display_of_window(&app, &w)
                    .map(|d| d.key)
                    .unwrap_or_else(|| home.clone());
                tiling.insert(&screen, id, tile_area(&app, &screen));
            }
        }
        tiling.balance();
        *layout.zoomed.lock().unwrap() = None;
    }
    // And every screen's tiling goes back to its full area.
    app.state::<Layout>().insets.lock().unwrap().clear();
    save_prefs(&app);
    apply_tiling(&app, true);
}

/// ⌥⌘M: hides every box, and remembers which. Pressed again while no box
/// shows, those boxes open again, each on the screen it was on.
#[tauri::command]
pub fn minimize_boxes(app: AppHandle) {
    let shown = visible_boxes(&app);
    if shown.is_empty() {
        restore_minimized(&app);
        return;
    }
    let layout = app.state::<Layout>();
    let mut hid: Vec<String> = Vec::new();
    for (label, win) in shown {
        let _ = win.hide();
        if let Some(id) = label.strip_prefix("box-") {
            save_window(&app, id, &win);
            hid.push(id.to_owned());
        }
    }
    for id in std::mem::take(&mut *layout.focus_hidden.lock().unwrap()) {
        if let Some(w) = app.get_webview_window(&box_label(&id)) {
            save_window(&app, &id, &w);
        }
        hid.push(id);
    }
    for id in std::mem::take(&mut *layout.with_bar.lock().unwrap()) {
        if let Some(w) = app.get_webview_window(&box_label(&id)) {
            save_window(&app, &id, &w);
        }
        hid.push(id);
    }
    {
        // Added to what an earlier ⌥⌘M hid, so opening one box in between
        // and pressing ⌥⌘M again still brings them all back.
        let mut remembered = layout.minimized.lock().unwrap();
        for id in hid {
            if !remembered.contains(&id) {
                remembered.push(id);
            }
        }
    }
    layout.gathered.lock().unwrap().clear();
    *layout.focus.lock().unwrap() = None;
    {
        let mut tiling = layout.tiling.lock().unwrap();
        let mut last = layout.last_screen.lock().unwrap();
        for screen in tiling.screens() {
            if let Some(t) = tiling.get(&screen) {
                for id in t.ids() {
                    last.insert(id, screen.clone());
                }
            }
        }
        tiling.clear();
    }
    layout.parked.lock().unwrap().clear();
    *layout.zoomed.lock().unwrap() = None;
}

/// The second ⌥⌘M: the boxes it hid open again, in the order they sat,
/// unless their mate has closed since.
fn restore_minimized(app: &AppHandle) {
    let ids = std::mem::take(&mut *app.state::<Layout>().minimized.lock().unwrap());
    let ids: Vec<String> = ids
        .into_iter()
        .filter(|id| app.get_webview_window(&box_label(id)).is_some())
        .collect();
    if ids.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for id in ids {
            let _ = open_box(app.clone(), id, false, false).await;
        }
    });
}

/// The bar says which workspace it shows, for ⌥⌘G.
#[tauri::command]
pub fn set_workspace(app: AppHandle, workspace: u32) {
    app.state::<Layout>()
        .workspace
        .store(workspace.clamp(1, 9), Ordering::SeqCst);
}

/// ⌥⌘G: the open boxes of the bar's workspace move to the bar's screen and
/// tile there with the boxes already on it. Pressed again, each goes back
/// to the screen it came from.
#[tauri::command]
pub fn gather_boxes(app: AppHandle) {
    let layout = app.state::<Layout>();
    let back = std::mem::take(&mut *layout.gathered.lock().unwrap());
    let all = displays(&app);
    if !back.is_empty() {
        {
            let mut tiling = layout.tiling.lock().unwrap();
            for (id, screen) in back {
                if !all.iter().any(|d| d.key == screen) || !tiling.contains(&id) {
                    continue;
                }
                tiling.move_to(&id, &screen, tile_area(&app, &screen));
            }
        }
        apply_tiling(&app, true);
        raise_boxes(&app);
        return;
    }
    let Some(home) = bar_display(&app).map(|d| d.key) else {
        return;
    };
    let ws = layout.workspace.load(Ordering::SeqCst);
    let views = app.state::<Arc<Daemon>>().views();
    let in_ws = |id: &str| views.iter().any(|v| v.id == id && v.workspace == ws);
    end_focus(&app);
    let mut moved: Vec<(String, String)> = Vec::new();
    {
        let parked = layout.parked.lock().unwrap().clone();
        let mut tiling = layout.tiling.lock().unwrap();
        let area = tile_area(&app, &home);
        for (label, _) in visible_boxes(&app) {
            let Some(id) = label.strip_prefix("box-") else {
                continue;
            };
            if parked.contains_key(id) || !in_ws(id) {
                continue;
            }
            let Some(from) = tiling.screen_of(id).map(str::to_owned) else {
                continue;
            };
            if from == home {
                continue;
            }
            if tiling.move_to(id, &home, area) {
                moved.push((id.to_owned(), from));
            }
        }
        *layout.zoomed.lock().unwrap() = None;
    }
    *layout.gathered.lock().unwrap() = moved;
    apply_tiling(&app, true);
    raise_boxes(&app);
}

/// The bar's grip was pressed: the bar follows the pointer, and where you
/// let go, that screen becomes its home (docs/DESIGN.md, "Input bar").
#[tauri::command]
pub fn bar_drag(app: AppHandle) {
    let layout = app.state::<Layout>();
    if layout.bar_dragging.swap(true, Ordering::SeqCst) {
        return;
    }
    layout.released.store(false, Ordering::SeqCst);
    std::thread::spawn(move || run_bar_drag(app));
}

fn run_bar_drag(app: AppHandle) {
    let layout = app.state::<Layout>();
    let done = || layout.bar_dragging.store(false, Ordering::SeqCst);
    let (Some(w), Some(start)) = (app.get_webview_window("bar"), cursor_logical(&app)) else {
        return done();
    };
    let Some(origin) = rect_of(&w) else {
        return done();
    };
    let began = Instant::now();
    let mut last = start;
    loop {
        std::thread::sleep(Duration::from_millis(12));
        let held = mouse_down().unwrap_or(!layout.released.load(Ordering::SeqCst));
        // A lost mouse-up never leaves the bar stuck to the pointer.
        if !held || began.elapsed() > Duration::from_secs(60) {
            break;
        }
        let Some(c) = cursor_logical(&app) else {
            continue;
        };
        if c == last {
            continue;
        }
        last = c;
        let _ = w.set_position(LogicalPosition::new(
            origin.x + c.0 - start.0,
            origin.y + c.1 - start.1,
        ));
    }
    let moved = (last.0 - start.0).abs() + (last.1 - start.1).abs() > 4.0;
    if moved {
        if let Some(d) = display_at(&displays(&app), last.0, last.1) {
            *layout.bar_screen.lock().unwrap() = Some(d.key.clone());
            save_prefs(&app);
        }
    }
    done();
    place_bar(&app);
    // The bar's screen keeps its band clear of boxes; the others no longer
    // need to.
    apply_tiling(&app, true);
}

/// Double-clicking the grip: the bar follows the macOS Dock again.
#[tauri::command]
pub fn bar_home(app: AppHandle) {
    *app.state::<Layout>().bar_screen.lock().unwrap() = None;
    save_prefs(&app);
    place_bar(&app);
    apply_tiling(&app, true);
}

/// While ttyl is the active app, the bar and its pill float, so a box or
/// anything else of ttyl's never covers the bar, its menus or the New
/// workspace form. While another app is active they are ordinary windows
/// that app can cover ("Keep mates on top" floats them always).
fn float_bar(app: &AppHandle, active: bool) {
    let on = active || app.state::<Layout>().mates_on_top();
    for label in ["bar", "pill"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.set_always_on_top(on);
        }
    }
}

/// The settings and setup windows float above the boxes while ttyl is in
/// front and are ordinary windows while another app is, so they stay
/// visible (behind that app's windows, never over them) instead of
/// vanishing.
#[cfg(target_os = "macos")]
pub(crate) fn sink_panels(app: &AppHandle, sink: bool) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        for label in ["manage", "onboarding"] {
            let Some(w) = app2.get_webview_window(label) else {
                continue;
            };
            let Ok(ptr) = w.ns_window() else {
                continue;
            };
            // SAFETY: looked up just now, on the main thread, so it is alive.
            let win: &objc2_app_kit::NSWindow =
                unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
            // NSNormalWindowLevel (0) in the background, above the boxes in
            // front.
            win.setLevel(if sink { 0 } else { 4 });
        }
    });
}

/// ttyl came to the front (⌘Tab, its Dock icon, a click on one of its
/// windows): the closed bar opens, or the open one comes forward with
/// every box.
pub fn on_activated(app: &AppHandle) {
    // The one window has its own input bar: no floating one over it, and
    // a minimized one comes back instead.
    if window_open(app) {
        return;
    }
    if let Some(main) = app
        .get_webview_window("main")
        .filter(|w| w.is_minimized().unwrap_or(false))
    {
        let _ = main.unminimize();
        let _ = main.set_focus();
        hide_floating_bar(app);
        return;
    }
    float_bar(app, true);
    let open = app
        .get_webview_window("bar")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if open {
        raise_boxes(app);
    } else {
        show_bar_now(app);
    }
}

/// Calls `on_activated` whenever macOS makes ttyl the active app, and lets
/// the bar sink back to an ordinary window when another app takes over.
#[cfg(target_os = "macos")]
pub fn watch_activation(app: &AppHandle) {
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSNotificationName};
    fn observe(name: &NSNotificationName, app: &AppHandle, run: fn(&AppHandle)) {
        let app = app.clone();
        let block = block2::RcBlock::new(move |_: std::ptr::NonNull<NSNotification>| {
            // Off the main thread, like the other window work here.
            let app = app.clone();
            std::thread::spawn(move || run(&app));
        });
        // SAFETY: the name is AppKit's own constant, there is no object
        // filter, and with no queue the block runs on the posting (main)
        // thread.
        let token = unsafe {
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(name),
                None,
                None,
                &block,
            )
        };
        // Observes for as long as the app runs.
        std::mem::forget(token);
    }
    // SAFETY: AppKit's notification names, valid for the life of the app.
    let (active, resign) = unsafe {
        (
            objc2_app_kit::NSApplicationDidBecomeActiveNotification,
            objc2_app_kit::NSApplicationDidResignActiveNotification,
        )
    };
    observe(active, app, |app| {
        sink_panels(app, false);
        on_activated(app);
    });
    observe(resign, app, |app| {
        float_bar(app, false);
        sink_panels(app, true);
    });
}

#[cfg(not(target_os = "macos"))]
pub fn watch_activation(_app: &AppHandle) {}

#[cfg(not(target_os = "macos"))]
pub(crate) fn sink_panels(_app: &AppHandle, _sink: bool) {}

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

/// The input bar (52 px tall, 12 px up) and some air above it.
const BAR_CLEAR: f64 = 80.0;
/// Space kept along the top and right of the screen.
const TILE_MARGIN: f64 = 12.0;

/// The part of a screen the boxes share: its work area less a margin,
/// and on the input bar's screen, above the bar. Nothing sits along the
/// left any more: the mate icons live beside the input bar.
fn tile_area(app: &AppHandle, screen: &str) -> Rect {
    let (key, base) = base_area(app, screen);
    let inset = app
        .state::<Layout>()
        .insets
        .lock()
        .unwrap()
        .get(&key)
        .copied()
        .unwrap_or_default();
    pulled_in(base, inset)
}

/// `a` with `inset` taken off, never smaller than one box.
fn pulled_in(a: Rect, [l, t, r, b]: Insets) -> Rect {
    let w = (a.w - l - r).max(tiling::MIN_W);
    let h = (a.h - t - b).max(tiling::MIN_H);
    Rect {
        x: (a.x + l).min(a.x + a.w - w),
        y: (a.y + t).min(a.y + a.h - h),
        w,
        h,
    }
}

/// The screen's key and its whole tiling area, before outer edges were
/// dragged in.
fn base_area(app: &AppHandle, screen: &str) -> (String, Rect) {
    let bar = bar_display(app);
    let d = displays(app)
        .into_iter()
        .find(|d| d.key == screen)
        .or_else(|| bar.clone());
    let Some(d) = d else {
        let (x, y, w, h) = work_area(app);
        return (screen.to_owned(), area_inside(Rect { x, y, w, h }, true));
    };
    let has_bar = bar.is_some_and(|b| b.key == d.key);
    (d.key, area_inside(d.area, has_bar))
}

/// Dragging an outer edge of the tiling: that side of the screen's area
/// follows the pointer, as far as the screen's edge and no smaller than
/// its boxes need.
fn drag_outer_edge(app: &AppHandle, screen: &str, edge: Edge, x: f64, y: f64) -> bool {
    let (key, a) = base_area(app, screen);
    let layout = app.state::<Layout>();
    let (min_w, min_h) = layout
        .tiling
        .lock()
        .unwrap()
        .get(screen)
        .map(|t| t.min_size())
        .unwrap_or((tiling::MIN_W, tiling::MIN_H));
    let mut insets = layout.insets.lock().unwrap();
    let i = insets.entry(key).or_default();
    let before = *i;
    let [l, t, r, b] = i;
    match edge {
        Edge::Left => *l = (x - a.x).clamp(0.0, (a.w - *r - min_w).max(0.0)),
        Edge::Right => *r = (a.x + a.w - x).clamp(0.0, (a.w - *l - min_w).max(0.0)),
        Edge::Top => *t = (y - a.y).clamp(0.0, (a.h - *b - min_h).max(0.0)),
        Edge::Bottom => *b = (a.y + a.h - y).clamp(0.0, (a.h - *t - min_h).max(0.0)),
    }
    *i != before
}

fn area_inside(a: Rect, has_bar: bool) -> Rect {
    let bottom = if has_bar { BAR_CLEAR } else { TILE_MARGIN };
    Rect {
        x: a.x + TILE_MARGIN,
        y: a.y + TILE_MARGIN,
        w: (a.w - 2.0 * TILE_MARGIN).max(tiling::MIN_W),
        h: (a.h - TILE_MARGIN - bottom).max(tiling::MIN_H),
    }
}

/// The screen a box opens on: where it was last, if that screen is still
/// plugged in, otherwise the input bar's.
fn home_screen(app: &AppHandle, id: &str) -> String {
    let all = displays(app);
    let last = app
        .state::<Layout>()
        .last_screen
        .lock()
        .unwrap()
        .get(id)
        .cloned();
    if let Some(k) = last.filter(|k| all.iter().any(|d| &d.key == k)) {
        return k;
    }
    bar_display(app)
        .or_else(|| all.first().cloned())
        .map(|d| d.key)
        .unwrap_or_default()
}

/// What a box shows of its place: which edges can be dragged, and
/// whether it is expanded over the others.
#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct TileInfo {
    edges: Edges,
    zoomed: bool,
    /// Attached above the input bar in focus mode.
    focus: bool,
}

/// A box's place now, accounting for an expanded box.
fn place_of(app: &AppHandle, id: &str) -> Option<Rect> {
    let layout = app.state::<Layout>();
    if layout.focus.lock().unwrap().as_deref() == Some(id) {
        return Some(panel_logical(bar_area(app)));
    }
    let screen = layout.tiling.lock().unwrap().screen_of(id)?.to_owned();
    let area = tile_area(app, &screen);
    if layout.zoomed.lock().unwrap().as_deref() == Some(id) {
        return Some(area);
    }
    let r = layout
        .tiling
        .lock()
        .unwrap()
        .of(id)
        .and_then(|t| t.rect(id, area));
    r
}

fn info_of(app: &AppHandle, id: &str) -> TileInfo {
    let layout = app.state::<Layout>();
    let zoomed = layout.zoomed.lock().unwrap().as_deref() == Some(id);
    let focus = layout.focus.lock().unwrap().as_deref() == Some(id);
    TileInfo {
        // Every edge drags: one between boxes moves the split, an outer
        // one moves that side of the screen's tiling.
        edges: if zoomed || focus {
            Edges::default()
        } else {
            Edges {
                left: true,
                right: true,
                top: true,
                bottom: true,
            }
        },
        zoomed,
        focus,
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
    // A focused box is attached to the bar; it doesn't move.
    if layout.focus.lock().unwrap().is_some() {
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
    let cursor = || cursor_logical(&app);
    let Some(start) = cursor() else {
        return;
    };
    let Some(home) = layout
        .tiling
        .lock()
        .unwrap()
        .screen_of(&id)
        .map(str::to_owned)
    else {
        return;
    };
    let all = displays(&app);
    let origin = rect_of(&w);
    let mut last = start;
    let mut target: Option<String> = None;
    // The screen under the pointer, while it is not the box's own.
    let mut elsewhere: Option<String> = None;
    // An outer edge moved, so the screen's insets need saving.
    let mut outer = false;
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
        match g {
            Gesture::Drag => {
                // The box follows the pointer, onto another screen too.
                if let Some(o) = origin {
                    let _ = w.set_position(LogicalPosition::new(
                        o.x + c.0 - start.0,
                        o.y + c.1 - start.1,
                    ));
                }
                let over = display_at(&all, c.0, c.1).map(|d| d.key.clone());
                elsewhere = over.filter(|k| *k != home);
                // On its own screen, the box under the pointer swaps with
                // it. On another screen it joins that screen's tiling.
                let hit = if elsewhere.is_some() {
                    None
                } else {
                    let area = tile_area(&app, &home);
                    layout
                        .tiling
                        .lock()
                        .unwrap()
                        .get(&home)
                        .and_then(|t| t.hit(area, c.0, c.1, &id))
                };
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
                let area = tile_area(&app, &home);
                let inner = {
                    let tiling = layout.tiling.lock().unwrap();
                    let e = tiling.of(&id).map(|t| t.edges(&id)).unwrap_or_default();
                    match edge {
                        Edge::Left => e.left,
                        Edge::Right => e.right,
                        Edge::Top => e.top,
                        Edge::Bottom => e.bottom,
                    }
                };
                let moved = if inner {
                    layout
                        .tiling
                        .lock()
                        .unwrap()
                        .of_mut(&id)
                        .is_some_and(|t| t.resize(area, &id, edge, c.0, c.1))
                } else {
                    outer = true;
                    drag_outer_edge(&app, &home, edge, c.0, c.1)
                };
                if moved {
                    apply_tiling(&app, false);
                }
            }
        }
    }
    if outer {
        save_prefs(&app);
    }
    if let Gesture::Drag = g {
        if let Some(t) = &target {
            layout.tiling.lock().unwrap().swap(&id, t);
            let _ = app.emit_to(box_label(t).as_str(), "ttyl://tile-target", false);
        } else if let Some(screen) = &elsewhere {
            let area = tile_area(&app, screen);
            if layout.tiling.lock().unwrap().move_to(&id, screen, area) {
                // An expanded box stays expanded on its new screen.
                layout
                    .last_screen
                    .lock()
                    .unwrap()
                    .insert(id.clone(), screen.clone());
            }
        }
        apply_tiling(&app, true);
    }
}

/// The one ttyl window: workspaces as tabs, every mate a session with its
/// own terminals. `mate` focuses that mate's session when given.
#[tauri::command]
pub fn show_window(app: AppHandle, mate: Option<String>) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        if let Some(id) = mate {
            let _ = app.emit_to("main", "ttyl://focus-session", id);
        }
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        hide_floating_bar(&app);
        return Ok(());
    }
    let (x, y, w, h) = work_area(&app);
    let (ww, wh) = ((w - 80.0).min(1440.0), (h - 60.0).min(900.0));
    let builder = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
        .initialization_script(boot_script("window", mate.as_deref(), false))
        .title("ttyl")
        .resizable(true)
        .min_inner_size(760.0, 480.0)
        .inner_size(ww, wh)
        .position(x + (w - ww) / 2.0, y + (h - wh) / 2.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // Inset and centred in the 52 pt title bar, like Rex.
        .traffic_light_position(tauri::LogicalPosition::new(20.0, 20.0));
    builder.build().map_err(|e| e.to_string())?;
    hide_floating_bar(&app);
    Ok(())
}
