//! The person's view of a workspace's browser. The app's browser panel
//! watches the shown tab as a screencast (JPEG frames over a WebSocket,
//! api.rs `/v1/workspaces/{n}/browser`) and sends its clicks, scrolls and
//! keys back, so the person and the mates see and use the same page. The
//! page never runs in the app: it stays in this headless Chromium.

use serde::Deserialize;

use super::marks::{NewMark, Who};
use super::*;

/// The page message with no browser running.
pub(super) const EMPTY: &str = r#"{"kind":"page","tab":null,"tabs":[]}"#;
/// A tab at phone width, in CSS pixels.
const PHONE: (u32, u32) = (390, 844);
/// The largest frame the screencast sends; the viewport fits in it.
const MAX_FRAME: u32 = 1600;
/// How often, at most, a repainting page's marks are measured again.
const REMEASURE_MS: i64 = 250;

#[derive(Default)]
pub(super) struct Shown {
    /// The tab on the panel: the latest one opened, or the one the person picked.
    pub tab: Option<String>,
    /// The tab session screencasting, while anyone watches.
    casting: Option<String>,
    /// The latest frame, for a viewer that joins between frames.
    frame: Option<Arc<str>>,
    /// The panel's page area, in CSS pixels: a desktop-width tab fills it.
    pub size: Option<(u32, u32)>,
    /// The session last fitted to `size`.
    fitted: Option<String>,
    /// What the person and each mate picked last, one each.
    pub picks: Vec<super::marks::Pick>,
    /// The marks message the viewers have.
    pub marks_sent: Option<String>,
    /// When marks were last measured for a frame, and whether that is under way.
    measured: i64,
    measuring: bool,
}

/// What the panel sends: page moves, and the person's input on the page,
/// in CSS pixels of the viewport.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ViewIn {
    /// Loads a URL as typed (`localhost:4321`) in the shown tab, or a new tab
    /// when none is open.
    Open {
        url: String,
    },
    Go {
        to: BrowserGo,
    },
    /// Puts another tab on the panel.
    Show {
        tab: String,
    },
    /// Phone or desktop width for the shown tab.
    Width {
        phone: bool,
    },
    /// The panel's page area changed size.
    Size {
        w: u32,
        h: u32,
    },
    Mouse {
        action: MouseAction,
        x: f64,
        y: f64,
        #[serde(default)]
        button: Button,
        #[serde(default)]
        clicks: u32,
        /// CDP's bits: Alt 1, Ctrl 2, Meta 4, Shift 8.
        #[serde(default)]
        modifiers: u32,
    },
    Wheel {
        x: f64,
        y: f64,
        dx: f64,
        dy: f64,
    },
    Key {
        down: bool,
        /// `KeyboardEvent.key`.
        key: String,
        /// `KeyboardEvent.code`.
        #[serde(default)]
        code: String,
        #[serde(default)]
        modifiers: u32,
    },
    /// Pasted text, typed where the caret is.
    Text {
        text: String,
    },
    /// Picks the element at a viewport point; `None` lets go.
    Pick {
        #[serde(default)]
        at: Option<(f64, f64)>,
    },
    /// Leaves a comment, note or drawing on the shown page.
    Mark {
        mark: NewMark,
    },
    Reply {
        id: u64,
        text: String,
    },
    Resolve {
        id: u64,
        resolved: bool,
    },
    Remove {
        id: u64,
    },
}

impl ViewIn {
    /// Whether it may wait for a page to load, so it runs beside the input
    /// that follows rather than in front of it.
    pub fn loads(&self) -> bool {
        matches!(self, ViewIn::Open { .. } | ViewIn::Go { .. })
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseAction {
    Down,
    Up,
    Move,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Button {
    #[default]
    None,
    Left,
    Middle,
    Right,
}

impl Browsers {
    /// Starts watching `ws`'s browser: what the panel shows now, then every
    /// change as it comes.
    pub async fn watch(&self, ws: u32) -> (Vec<Arc<str>>, broadcast::Receiver<Arc<str>>) {
        let rx = self.out(ws).subscribe();
        let Some(b) = self.running(ws).await else {
            return (vec![EMPTY.into()], rx);
        };
        b.recast().await;
        let mut first: Vec<Arc<str>> = vec![b.page_msg().await.into()];
        first.extend(b.marks_msg().await.map(Into::into));
        first.extend(b.view.lock().unwrap().frame.clone());
        (first, rx)
    }

    /// Just the page message (the shown tab, and every tab with its
    /// owner): for the side panel's Browser surface, which lists mates'
    /// `browser_open` tabs in its own strip without casting a screencast
    /// (`watch`'s, since any viewer keeps the shown tab casting).
    pub async fn tabs(&self, ws: u32) -> Value {
        let msg = match self.running(ws).await {
            Some(b) => b.page_msg().await,
            None => EMPTY.into(),
        };
        serde_json::from_str(&msg).unwrap_or(Value::Null)
    }

    /// A viewer left; with none left, the screencast stops.
    pub async fn unwatch(&self, ws: u32) {
        if let Some(b) = self.running(ws).await {
            b.recast().await;
        }
    }

    /// The person's move on `ws`'s browser. The panel's size is kept for a
    /// browser that starts later.
    pub async fn input(&self, ws: u32, input: ViewIn) -> Result<(), String> {
        let b = self.running(ws).await;
        if let ViewIn::Size { w, h } = input {
            let size = (w.clamp(320, MAX_FRAME), h.clamp(240, MAX_FRAME));
            self.sizes.lock().unwrap().insert(ws, size);
            if let Some(b) = b {
                b.resize(size).await;
            }
            return Ok(());
        }
        match (b.as_ref().and_then(|b| b.shown()), b, input) {
            (Some(shown), Some(b), input) => {
                b.last_used.store(now_ms() as u64, Ordering::Relaxed);
                b.input(&shown, input).await
            }
            (_, _, ViewIn::Open { url }) => {
                let person = Caller {
                    id: PERSON.into(),
                    label: "the person".into(),
                };
                let url = typed_url(&url);
                self.call(ws, &person, BrowserCall::Open { url })
                    .await
                    .map(drop)
            }
            _ => Err("no page is open".into()),
        }
    }
}

/// The shown tab: its session and whether it is at phone width.
pub(super) struct ShownTab {
    pub session: String,
    pub phone: bool,
}

impl Browser {
    pub(super) fn shown(&self) -> Option<ShownTab> {
        let id = self.view.lock().unwrap().tab.clone()?;
        let tabs = self.tabs.lock().unwrap();
        tabs.list.iter().find(|t| t.id == id).map(|t| ShownTab {
            session: t.session.clone(),
            phone: t.phone,
        })
    }

    /// After tabs or pages changed: keeps the panel on a tab that exists,
    /// casts it while anyone watches, and tells the viewers.
    pub(super) async fn changed(&self) {
        {
            let tabs = self.tabs.lock().unwrap();
            let mut v = self.view.lock().unwrap();
            if !v
                .tab
                .as_ref()
                .is_some_and(|id| tabs.list.iter().any(|t| &t.id == id))
            {
                v.tab = tabs.list.last().map(|t| t.id.clone());
            }
        }
        self.fit().await;
        self.recast().await;
        if self.out.receiver_count() > 0 {
            let msg = self.page_msg().await;
            let _ = self.out.send(msg.into());
            self.send_marks().await;
        }
    }

    pub(super) fn spawn_changed(self: &Arc<Self>) {
        let b = self.clone();
        tokio::spawn(async move { b.changed().await });
    }

    /// The panel's page area is `size` now.
    async fn resize(&self, size: (u32, u32)) {
        {
            let mut v = self.view.lock().unwrap();
            v.size = Some(size);
            v.fitted = None;
        }
        self.fit().await;
    }

    /// Sizes a desktop-width shown tab to the panel, once per tab and size.
    async fn fit(&self) {
        let Some(s) = self.shown().filter(|s| !s.phone) else {
            return;
        };
        let size = {
            let mut v = self.view.lock().unwrap();
            let Some(size) = v.size.filter(|_| v.fitted.as_ref() != Some(&s.session)) else {
                return;
            };
            v.fitted = Some(s.session.clone());
            size
        };
        let _ = self.metrics(&s.session, size, false).await;
    }

    async fn metrics(&self, session: &str, (w, h): (u32, u32), phone: bool) -> Result<(), String> {
        self.cdp
            .call(
                Some(session),
                "Emulation.setDeviceMetricsOverride",
                json!({ "width": w, "height": h, "deviceScaleFactor": 1, "mobile": phone }),
            )
            .await?;
        // A resized page that doesn't repaint sends no frame; casting anew sends one.
        self.cast(Some(session)).await;
        Ok(())
    }

    /// Screencasts the shown tab while anyone watches, and nothing otherwise.
    async fn recast(&self) {
        self.cast(None).await;
    }

    /// [`Self::recast`], first stopping `restart` if it is casting, so it
    /// starts over. One runs at a time.
    async fn cast(&self, restart: Option<&str>) {
        let _one = self.casting.lock().await;
        if let Some(session) = restart {
            let was = {
                let mut v = self.view.lock().unwrap();
                (v.casting.as_deref() == Some(session)).then(|| v.casting.take())
            };
            if was.is_some() {
                let _ = self
                    .cdp
                    .call(Some(session), "Page.stopScreencast", json!({}))
                    .await;
            }
        }
        let want = (self.out.receiver_count() > 0)
            .then(|| self.shown().map(|s| s.session))
            .flatten();
        let old = {
            let mut v = self.view.lock().unwrap();
            if v.casting == want {
                return;
            }
            v.frame = None;
            std::mem::replace(&mut v.casting, want.clone())
        };
        if let Some(old) = old {
            let _ = self
                .cdp
                .call(Some(&old), "Page.stopScreencast", json!({}))
                .await;
        }
        if let Some(new) = want {
            let r = self
                .cdp
                .call(
                    Some(&new),
                    "Page.startScreencast",
                    json!({ "format": "jpeg", "quality": 80, "maxWidth": MAX_FRAME, "maxHeight": MAX_FRAME, "everyNthFrame": 1 }),
                )
                .await;
            // A tab between pages has no page to cast; the next change tries again.
            if r.is_err_and(|e| !e.contains("already active")) {
                let mut v = self.view.lock().unwrap();
                if v.casting.as_ref() == Some(&new) {
                    v.casting = None;
                }
            }
        }
    }

    /// The panel's page message: the shown tab's page and history, and
    /// every tab with its owner's label and id (`null` for the person's own).
    pub(super) async fn page_msg(&self) -> String {
        let shown_id = self.view.lock().unwrap().tab.clone();
        type Owner = Option<(String, String)>;
        let list: Vec<(String, String, Owner, bool)> = {
            let tabs = self.tabs.lock().unwrap();
            tabs.list
                .iter()
                .map(|t| {
                    let owner =
                        (t.owner != PERSON).then(|| (t.owner.clone(), t.owner_label.clone()));
                    (t.id.clone(), t.target.clone(), owner, t.phone)
                })
                .collect()
        };
        if list.is_empty() {
            return EMPTY.into();
        }
        let mut tabs = Vec::new();
        let mut page = json!({ "kind": "page", "tab": shown_id });
        for (id, target, owner, phone) in list {
            let (title, url) = self.page(&target).await;
            if Some(&id) == shown_id.as_ref() {
                page["title"] = title.clone().into();
                page["url"] = url.clone().into();
                page["phone"] = phone.into();
            }
            let (owner_id, owner) = owner.unzip();
            tabs.push(json!({ "id": id, "title": title, "url": url, "owner": owner, "owner_id": owner_id }));
        }
        page["tabs"] = tabs.into();
        if let Some(s) = self.shown() {
            let h = self
                .cdp
                .call(Some(&s.session), "Page.getNavigationHistory", json!({}))
                .await
                .unwrap_or_default();
            let at = h.get("currentIndex").and_then(Value::as_u64).unwrap_or(0);
            let len = h
                .get("entries")
                .and_then(Value::as_array)
                .map_or(0, |e| e.len() as u64);
            page["back"] = (at > 0).into();
            page["forward"] = (at + 1 < len).into();
        }
        page.to_string()
    }

    async fn input(&self, shown: &ShownTab, input: ViewIn) -> Result<(), String> {
        let s = Some(shown.session.as_str());
        match input {
            ViewIn::Open { url } => {
                self.navigate(&shown.session, &typed_url(&url)).await?;
                self.changed().await;
            }
            ViewIn::Go { to } => {
                self.go(&shown.session, to).await?;
                self.changed().await;
            }
            ViewIn::Show { tab } => {
                if !self.tabs.lock().unwrap().list.iter().any(|t| t.id == tab) {
                    return Err(format!("there is no tab {tab}"));
                }
                self.view.lock().unwrap().tab = Some(tab);
                self.changed().await;
            }
            ViewIn::Width { phone } => {
                if phone == shown.phone {
                    return Ok(());
                }
                let size = {
                    let mut v = self.view.lock().unwrap();
                    v.fitted = (!phone).then(|| shown.session.clone());
                    if phone {
                        PHONE
                    } else {
                        v.size.unwrap_or(VIEWPORT)
                    }
                };
                self.metrics(&shown.session, size, phone).await?;
                if let Some(t) = self
                    .tabs
                    .lock()
                    .unwrap()
                    .list
                    .iter_mut()
                    .find(|t| t.session == shown.session)
                {
                    t.phone = phone;
                }
                self.changed().await;
            }
            ViewIn::Size { .. } => {}
            ViewIn::Mouse {
                action,
                x,
                y,
                button,
                clicks,
                modifiers,
            } => {
                let (kind, name) = match action {
                    MouseAction::Down => ("mousePressed", button),
                    MouseAction::Up => ("mouseReleased", button),
                    MouseAction::Move => ("mouseMoved", button),
                };
                let name = match name {
                    Button::None => "none",
                    Button::Left => "left",
                    Button::Middle => "middle",
                    Button::Right => "right",
                };
                let held = match (action, button) {
                    (MouseAction::Move, Button::Left) => 1,
                    (MouseAction::Move, Button::Right) => 2,
                    (MouseAction::Move, Button::Middle) => 4,
                    _ => 0,
                };
                self.cdp
                    .call(
                        s,
                        "Input.dispatchMouseEvent",
                        json!({ "type": kind, "x": x, "y": y, "button": name, "buttons": held, "clickCount": clicks, "modifiers": modifiers }),
                    )
                    .await?;
            }
            ViewIn::Wheel { x, y, dx, dy } => {
                self.cdp
                    .call(
                        s,
                        "Input.dispatchMouseEvent",
                        json!({ "type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy }),
                    )
                    .await?;
            }
            ViewIn::Key {
                down,
                key,
                code,
                modifiers,
            } => {
                self.cdp
                    .call(
                        s,
                        "Input.dispatchKeyEvent",
                        key_event(down, &key, &code, modifiers),
                    )
                    .await?;
            }
            ViewIn::Text { text } => {
                self.cdp
                    .call(s, "Input.insertText", json!({ "text": text }))
                    .await?;
            }
            ViewIn::Pick { at } => {
                let pick = match at {
                    Some((x, y)) => {
                        let target = self.describe_at(&shown.session, x, y).await;
                        let id = self.view.lock().unwrap().tab.clone().unwrap_or_default();
                        let url = self.url_of(&id).await;
                        target.map(|t| (url, t))
                    }
                    None => None,
                };
                self.set_pick(Who::person(), pick);
                self.send_marks().await;
            }
            ViewIn::Mark { mark } => self.person_mark(mark).await?,
            ViewIn::Reply { id, text } => {
                self.answer(Who::person(), id, &text, None).await?;
            }
            ViewIn::Resolve { id, resolved } => {
                self.answer(Who::person(), id, "", Some(resolved)).await?;
            }
            ViewIn::Remove { id } => self.person_remove(id).await?,
        }
        Ok(())
    }
}

/// One key going down or up, as the panel saw it. It carries no native key
/// code: a Mac's differs from Windows', and a wrong one stops the
/// screencast for good. A key with Ctrl or Meta
/// types nothing; Meta with A, Z, X or C runs the editing command a Mac's
/// menu would, which a headless page has no menu for.
pub(super) fn key_event(down: bool, key: &str, code: &str, modifiers: u32) -> Value {
    let command_key = modifiers & (2 | 4) != 0;
    let (k, vk, text) = match named_key(key) {
        Some((k, vk, text)) => (k.to_owned(), vk, text.to_owned()),
        None if key.chars().count() == 1 => {
            let c = key.chars().next().unwrap_or_default();
            let text = if command_key {
                String::new()
            } else {
                key.to_owned()
            };
            (key.to_owned(), c.to_ascii_uppercase() as i64, text)
        }
        None => (key.to_owned(), 0, String::new()),
    };
    let commands: &[&str] = match (down && modifiers & 4 != 0, k.to_ascii_lowercase().as_str()) {
        (true, "a") => &["selectAll"],
        (true, "z") if modifiers & 8 != 0 => &["redo"],
        (true, "z") => &["undo"],
        (true, "x") => &["cut"],
        (true, "c") => &["copy"],
        _ => &[],
    };
    let kind = match (down, text.is_empty()) {
        (false, _) => "keyUp",
        (true, true) => "rawKeyDown",
        (true, false) => "keyDown",
    };
    let mut e = json!({ "type": kind, "key": k, "code": code, "windowsVirtualKeyCode": vk, "modifiers": modifiers, "commands": commands });
    if down && !text.is_empty() {
        e["text"] = text.clone().into();
        e["unmodifiedText"] = text.into();
    }
    e
}

/// A URL as typed in the panel's address field: `localhost:4321` is
/// `http://localhost:4321`, `example.com` is `https://example.com`.
pub(super) fn typed_url(s: &str) -> String {
    let s = s.trim();
    if check_url(s).is_ok() {
        return s.to_owned();
    }
    let host = s.split(['/', '?', '#']).next().unwrap_or_default();
    let local = host == "localhost"
        || host.starts_with("localhost:")
        || ["127.", "0.0.0.0", "[::1]"]
            .iter()
            .any(|p| host.starts_with(p));
    format!("{}://{s}", if local { "http" } else { "https" })
}

/// Files the events the panel cares about; true when `e` was one of them.
pub(super) fn on_event(b: &Arc<Browser>, e: &Event) -> bool {
    match e.method.as_str() {
        "Page.screencastFrame" => {
            #[cfg(test)]
            b.frames.fetch_add(1, Ordering::Relaxed);
            let p = &e.params;
            let tab = {
                let tabs = b.tabs.lock().unwrap();
                tabs.list
                    .iter()
                    .find(|t| Some(&t.session) == e.session.as_ref())
                    .map(|t| t.id.clone())
            };
            let mut v = b.view.lock().unwrap();
            // A cast nobody wants (a stop that lost a race with a start) ends here.
            if v.casting.is_none() || v.casting != e.session {
                b.cdp
                    .notify(e.session.as_deref(), "Page.stopScreencast", json!({}));
                return true;
            }
            b.cdp.notify(
                e.session.as_deref(),
                "Page.screencastFrameAck",
                json!({ "sessionId": p.get("sessionId") }),
            );
            let m = &p["metadata"];
            let frame: Arc<str> = json!({
                "kind": "frame",
                "tab": tab,
                "data": p.get("data"),
                "w": m.get("deviceWidth"),
                "h": m.get("deviceHeight"),
                "sx": m.get("scrollOffsetX"),
                "sy": m.get("scrollOffsetY"),
            })
            .to_string()
            .into();
            v.frame = Some(frame.clone());
            let _ = b.out.send(frame);
            // A repaint may have moved the elements marks sit on.
            let now = now_ms();
            if !v.measuring && now - v.measured >= REMEASURE_MS {
                v.measuring = true;
                let b = b.clone();
                tokio::spawn(async move {
                    b.send_marks().await;
                    let mut v = b.view.lock().unwrap();
                    v.measuring = false;
                    v.measured = now_ms();
                });
            }
            true
        }
        "Target.targetInfoChanged" | "Page.loadEventFired" | "Page.navigatedWithinDocument" => {
            if b.out.receiver_count() > 0 {
                b.spawn_changed();
            }
            true
        }
        _ => false,
    }
}
