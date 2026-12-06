//! What the person and the mates leave on the shared browser's pages:
//! comment threads pinned to an element, sticky notes, and drawings
//! (pencil strokes, boxes, circles, arrows, text labels and artboards).
//! Each workspace keeps its marks in one JSON file, so they outlive the
//! browser and ttyld. Every mark belongs to a page (its URL without the
//! fragment) and sits in that page's document coordinates, CSS pixels. A
//! mark on an element moves with it: a comment's element is its target,
//! a drawing's the element under it (its anchor).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub use ttyl_api::channel::BrowserMark as MarkKind;

use super::{Browser, Browsers, Caller, PERSON};
use crate::util::now_ms;

/// Who left a mark: the person, or a mate by id and label (`#2 eng`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Who {
    pub id: String,
    pub label: String,
}

impl Who {
    pub fn person() -> Self {
        Who {
            id: PERSON.into(),
            label: "you".into(),
        }
    }

    pub fn is_person(&self) -> bool {
        self.id == PERSON
    }
}

/// An element on the page: a CSS selector that finds it, and its box.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Target {
    pub selector: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The element under a drawing, note or label, and where its box began
/// when the mark was left: the mark moves as the element does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Anchor {
    pub selector: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reply {
    pub by: Who,
    pub text: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Mark {
    pub id: u64,
    pub kind: MarkKind,
    /// The pin number of a comment or note on its page, from 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n: Option<u32>,
    /// The page, without its fragment.
    pub page: String,
    pub by: Who,
    pub at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<Target>,
    /// With no target: the element under the mark, when there was one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
    /// A stroke's points; a box, circle, arrow or artboard's two corners
    /// (an arrow from the first to the second); a text or note's spot.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<[f64; 2]>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub replies: Vec<Reply>,
    #[serde(default)]
    pub resolved: bool,
}

/// A mark as its author sends it; the store gives it an id, a number,
/// its author and time, and the browser its anchor.
#[derive(Debug, Clone, Deserialize)]
pub struct NewMark {
    pub kind: MarkKind,
    #[serde(default)]
    pub target: Option<Target>,
    #[serde(skip)]
    pub anchor: Option<Anchor>,
    #[serde(default)]
    pub points: Vec<[f64; 2]>,
    #[serde(default)]
    pub text: String,
}

/// The page a URL is: the URL without its fragment.
pub fn page_of(url: &str) -> String {
    url.split('#').next().unwrap_or(url).to_owned()
}

/// One workspace's marks, kept in a file.
pub struct Marks {
    path: PathBuf,
    list: Vec<Mark>,
}

/// The longest text a mark or reply keeps.
const MAX_TEXT: usize = 4000;
/// The most points a stroke keeps.
const MAX_POINTS: usize = 2000;

impl Marks {
    pub fn load(path: &Path) -> Self {
        let list = std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Marks {
            path: path.to_owned(),
            list,
        }
    }

    fn save(&self) {
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = self.path.with_extension("tmp");
        if let Ok(bytes) = serde_json::to_vec(&self.list) {
            if std::fs::write(&tmp, bytes).is_ok() {
                let _ = std::fs::rename(&tmp, &self.path);
            }
        }
    }

    /// Every mark on `page`, oldest first.
    pub fn on(&self, page: &str) -> Vec<&Mark> {
        self.list.iter().filter(|m| m.page == page).collect()
    }

    pub fn get(&self, id: u64) -> Option<&Mark> {
        self.list.iter().find(|m| m.id == id)
    }

    pub fn add(&mut self, new: NewMark, page: &str, by: Who, at: i64) -> Result<Mark, String> {
        let text = clip(new.text.trim());
        if new.kind.threaded() && text.is_empty() {
            return Err("a comment or note needs text".into());
        }
        if new.kind == MarkKind::Text && text.is_empty() {
            return Err("a text label needs text".into());
        }
        let points_needed = match new.kind {
            MarkKind::Comment => 0,
            MarkKind::Note | MarkKind::Text => 1,
            MarkKind::Stroke
            | MarkKind::Box
            | MarkKind::Circle
            | MarkKind::Arrow
            | MarkKind::Artboard => 2,
        };
        if new.points.len() < points_needed && new.target.is_none() {
            return Err(format!(
                "{:?} needs an element or {points_needed} point(s)",
                new.kind
            )
            .to_lowercase());
        }
        let page = page_of(page);
        let n = new.kind.threaded().then(|| {
            self.list
                .iter()
                .filter(|m| m.page == page)
                .filter_map(|m| m.n)
                .max()
                .unwrap_or(0)
                + 1
        });
        let id = self.list.iter().map(|m| m.id).max().unwrap_or(0) + 1;
        let mut points = new.points;
        points.truncate(MAX_POINTS);
        let mark = Mark {
            id,
            kind: new.kind,
            n,
            page,
            by,
            at,
            target: new.target,
            anchor: new.anchor,
            points,
            text,
            replies: Vec::new(),
            resolved: false,
        };
        self.list.push(mark.clone());
        self.save();
        Ok(mark)
    }

    pub fn reply(&mut self, id: u64, by: Who, text: &str, at: i64) -> Result<Mark, String> {
        let text = clip(text.trim());
        if text.is_empty() {
            return Err("a reply needs text".into());
        }
        let m = self
            .list
            .iter_mut()
            .find(|m| m.id == id && m.kind.threaded())
            .ok_or_else(|| format!("there is no comment or note {id}"))?;
        m.replies.push(Reply { by, text, at });
        m.resolved = false;
        let m = m.clone();
        self.save();
        Ok(m)
    }

    pub fn resolve(&mut self, id: u64, resolved: bool) -> Result<Mark, String> {
        let m = self
            .list
            .iter_mut()
            .find(|m| m.id == id)
            .ok_or_else(|| format!("there is no mark {id}"))?;
        m.resolved = resolved;
        let m = m.clone();
        self.save();
        Ok(m)
    }

    /// Removes a mark; a mate may remove only its own.
    pub fn remove(&mut self, id: u64, by: &Who) -> Result<Mark, String> {
        let i = self
            .list
            .iter()
            .position(|m| m.id == id)
            .ok_or_else(|| format!("there is no mark {id}"))?;
        if !by.is_person() && self.list[i].by.id != by.id {
            return Err(format!(
                "mark {id} is {}'s; leave it",
                self.list[i].by.label
            ));
        }
        let m = self.list.remove(i);
        self.save();
        Ok(m)
    }

    /// The mates who take part in a thread: its author and repliers.
    pub fn mates_in(&self, id: u64) -> Vec<String> {
        let Some(m) = self.get(id) else { return vec![] };
        let mut out: Vec<String> = Vec::new();
        for w in std::iter::once(&m.by).chain(m.replies.iter().map(|r| &r.by)) {
            if !w.is_person() && !out.contains(&w.id) {
                out.push(w.id.clone());
            }
        }
        out
    }

    /// The marks on `page` as a mate reads them.
    pub fn describe(&self, page: &str) -> String {
        let marks = self.on(&page_of(page));
        if marks.is_empty() {
            return format!("No comments, notes or drawings on {page}.");
        }
        let open = marks
            .iter()
            .filter(|m| m.kind.threaded() && !m.resolved)
            .count();
        let mut lines = vec![format!(
            "{} mark(s) on {page}, {open} open thread(s):",
            marks.len()
        )];
        for m in marks {
            lines.push(line(m));
            for r in &m.replies {
                lines.push(format!("    {}: {}", r.by.label, r.text));
            }
        }
        lines.join("\n")
    }
}

/// One mark as a line for a mate: `- id 7, comment 2 by you on a.cta (open): text`.
pub fn line(m: &Mark) -> String {
    let kind = format!("{:?}", m.kind).to_lowercase();
    let what = match m.n {
        Some(n) => format!("{kind} {n}"),
        None => kind,
    };
    let on = match (&m.target, m.points.first()) {
        (Some(t), _) => format!(" on {}", t.selector),
        (None, Some(p)) => format!(" at {:.0},{:.0}", p[0], p[1]),
        _ => String::new(),
    };
    let state = if !m.kind.threaded() {
        ""
    } else if m.resolved {
        " (resolved)"
    } else {
        " (open)"
    };
    let text = if m.text.is_empty() {
        String::new()
    } else {
        format!(": {}", m.text)
    };
    format!("- id {}, {what} by {}{on}{state}{text}", m.id, m.by.label)
}

/// Tells mates something: their ids, and the text they read from "browser".
pub type Tell = Arc<dyn Fn(&[String], &str) + Send + Sync>;

/// What a browser keeps beside its tabs: the workspace's marks, shared with
/// the next browser, and how to tell mates about the person's comments.
pub(super) struct Store {
    pub marks: Arc<Mutex<Marks>>,
    pub tell: Option<Tell>,
}

/// Someone's picked element, on a page.
#[derive(Clone)]
pub(super) struct Pick {
    pub by: Who,
    pub page: String,
    pub target: Target,
}

/// The spot whose element anchors a mark with no target: a shape's middle,
/// an arrow's tip, a stroke's start, a label or note's spot.
fn anchor_spot(m: &NewMark) -> Option<[f64; 2]> {
    if m.target.is_some() {
        return None;
    }
    match (m.kind, m.points.as_slice()) {
        (MarkKind::Comment, _) => None,
        (MarkKind::Box | MarkKind::Circle | MarkKind::Artboard, [a, b, ..]) => {
            Some([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0])
        }
        (MarkKind::Arrow, [_, b, ..]) => Some(*b),
        (_, [a, ..]) => Some(*a),
        _ => None,
    }
}

/// A function on an element: a selector that finds it again and its box
/// in document pixels.
const DESCRIBE: &str = r#"function () {
  const one = (s) => { try { return document.querySelectorAll(s).length === 1 } catch { return false } };
  const step = (n) => {
    let p = n.tagName.toLowerCase();
    if (n.id) return p + '#' + CSS.escape(n.id);
    const cls = [...n.classList].filter((c) => /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 2);
    if (cls.length) p += '.' + cls.join('.');
    const par = n.parentElement;
    if (par && [...par.children].filter((c) => c !== n && c.matches(p)).length) p += ':nth-child(' + ([...par.children].indexOf(n) + 1) + ')';
    return p;
  };
  const parts = [];
  for (let n = this; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
    parts.unshift(step(n));
    if (n.id || one(parts.join(' > '))) break;
  }
  const r = this.getBoundingClientRect();
  return { selector: parts.join(' > ') || 'body', x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
}"#;

impl Browser {
    fn store(&self) -> Result<&Store, String> {
        self.store
            .get()
            .ok_or_else(|| "comments aren't kept for this browser".into())
    }

    /// The element at a viewport point of the shown tab.
    pub(super) async fn describe_at(&self, session: &str, x: f64, y: f64) -> Option<Target> {
        let js = format!("(() => {{ const e = document.elementFromPoint({x}, {y}); return e ? ({DESCRIBE}).call(e) : null }})()");
        let v = self.eval(session, &js).await.ok()?;
        serde_json::from_value(v.get("value")?.clone()).ok()
    }

    /// The element under `new`'s spot on the page in `session`, as its anchor.
    async fn anchor(&self, session: &str, new: &mut NewMark) {
        let Some([x, y]) = anchor_spot(new) else {
            return;
        };
        let js = format!("(() => {{ const e = document.elementFromPoint({x} - scrollX, {y} - scrollY); return e && e !== document.body && e !== document.documentElement ? ({DESCRIBE}).call(e) : null }})()");
        let Ok(v) = self.eval(session, &js).await else {
            return;
        };
        new.anchor = serde_json::from_value::<Target>(v.get("value").cloned().unwrap_or_default())
            .ok()
            .map(|t| Anchor {
                selector: t.selector,
                x: t.x,
                y: t.y,
            });
    }

    /// The element a snapshot ref names.
    async fn describe_node(&self, session: &str, node: i64) -> Result<Target, String> {
        let obj = self.object(session, node).await?;
        let v = self.call_on(session, &obj, DESCRIBE, json!([])).await?;
        serde_json::from_value(v.get("value").cloned().unwrap_or_default())
            .map_err(|e| e.to_string())
    }

    /// `ref` in tab `id`, as a backend node.
    fn node_of(&self, id: &str, r: &str) -> Result<i64, String> {
        let tabs = self.tabs.lock().unwrap();
        let t = tabs
            .list
            .iter()
            .find(|t| t.id == id)
            .ok_or("that tab closed")?;
        t.refs.get(r).copied().ok_or_else(|| {
            format!("{id} has no ref {r}, or the page changed since the snapshot; take a new snapshot and use a ref from it")
        })
    }

    pub(super) async fn url_of(&self, id: &str) -> String {
        let target = {
            let tabs = self.tabs.lock().unwrap();
            tabs.list
                .iter()
                .find(|t| t.id == id)
                .map(|t| t.target.clone())
        };
        match target {
            Some(t) => self.page(&t).await.1,
            None => String::new(),
        }
    }

    /// `who` picked `target` on `page`, or let go of what it picked.
    pub(super) fn set_pick(&self, who: Who, pick: Option<(String, Target)>) {
        let mut v = self.view.lock().unwrap();
        v.picks.retain(|p| p.by.id != who.id);
        if let Some((page, target)) = pick {
            v.picks.push(Pick {
                by: who,
                page: page_of(&page),
                target,
            });
        }
    }

    /// A mate used an element: it shows as the mate's pick on any tab the
    /// panel shows with that element on its page.
    pub(super) async fn picked_by(&self, caller: &Caller, session: &str, node: i64) {
        let Ok(target) = self.describe_node(session, node).await else {
            return;
        };
        let id = {
            let tabs = self.tabs.lock().unwrap();
            let tab = tabs.list.iter().find(|t| t.session == session);
            tab.map(|t| t.id.clone()).unwrap_or_default()
        };
        let page = self.url_of(&id).await;
        self.set_pick(who(caller), Some((page, target)));
        self.send_marks().await;
    }

    /// The panel's marks message: the shown page's marks and picks, their
    /// elements' boxes as the page lays them out now.
    pub(super) async fn marks_msg(&self) -> Option<String> {
        let store = self.store().ok()?;
        let id = self.view.lock().unwrap().tab.clone()?;
        let session = self.shown()?.session;
        let page = page_of(&self.url_of(&id).await);
        let mut marks: Vec<Mark> = store
            .marks
            .lock()
            .unwrap()
            .on(&page)
            .into_iter()
            .cloned()
            .collect();
        let mut picks: Vec<Pick> = self
            .view
            .lock()
            .unwrap()
            .picks
            .iter()
            .filter(|p| p.page == page)
            .cloned()
            .collect();
        let sels: Vec<&str> = marks
            .iter()
            .filter_map(|m| m.target.as_ref())
            .chain(picks.iter().map(|p| &p.target))
            .map(|t| t.selector.as_str())
            .chain(
                marks
                    .iter()
                    .filter_map(|m| m.anchor.as_ref())
                    .map(|a| a.selector.as_str()),
            )
            .collect();
        if !sels.is_empty() {
            let js = format!(
                "{}.map((s) => {{ try {{ const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left + scrollX, r.top + scrollY, r.width, r.height] }} catch {{ return null }} }})",
                serde_json::to_string(&sels).unwrap_or_default()
            );
            let boxes: Vec<Option<[f64; 4]>> = match self.eval(&session, &js).await {
                Ok(v) => serde_json::from_value(v.get("value").cloned().unwrap_or_default())
                    .unwrap_or_default(),
                Err(_) => vec![],
            };
            let mut boxes = boxes.into_iter();
            for (t, b) in marks
                .iter_mut()
                .filter_map(|m| m.target.as_mut())
                .zip(&mut boxes)
            {
                if let Some([x, y, w, h]) = b {
                    (t.x, t.y, t.w, t.h) = (x, y, w, h);
                }
            }
            // A pick shows only while its element is on the shown page.
            let found: Vec<Option<[f64; 4]>> = (&mut boxes).take(picks.len()).collect();
            picks = picks
                .into_iter()
                .zip(found)
                .filter_map(|(mut p, b)| {
                    let [x, y, w, h] = b?;
                    (p.target.x, p.target.y, p.target.w, p.target.h) = (x, y, w, h);
                    Some(p)
                })
                .collect();
            let anchored = marks
                .iter_mut()
                .filter(|m| m.anchor.is_some())
                .map(|m| (m.anchor.as_mut().unwrap(), &mut m.points));
            for ((a, points), b) in anchored.zip(&mut boxes) {
                if let Some([x, y, _, _]) = b {
                    let (dx, dy) = (x - a.x, y - a.y);
                    for p in points.iter_mut() {
                        (p[0], p[1]) = (p[0] + dx, p[1] + dy);
                    }
                    (a.x, a.y) = (x, y);
                }
            }
        }
        let picks: Vec<Value> = picks
            .iter()
            .map(|p| json!({ "by": p.by, "target": p.target }))
            .collect();
        Some(json!({ "kind": "marks", "page": page, "marks": marks, "picks": picks }).to_string())
    }

    pub(super) async fn send_marks(&self) {
        if self.out.receiver_count() == 0 {
            return;
        }
        let Some(m) = self.marks_msg().await else {
            return;
        };
        let mut v = self.view.lock().unwrap();
        if v.marks_sent.as_ref() != Some(&m) {
            v.marks_sent = Some(m.clone());
            let _ = self.out.send(m.into());
        }
    }

    /// A mate's `marks`: what is left on its tab's page.
    pub(super) async fn read_marks(
        &self,
        caller: &Caller,
        tab: Option<&str>,
    ) -> Result<String, String> {
        let (id, _) = self.mine(caller, tab)?;
        let url = self.url_of(&id).await;
        let text = self.store()?.marks.lock().unwrap().describe(&url);
        Ok(format!("{id}: {text}"))
    }

    /// A mate's `mark`: a comment, note or drawing on its tab's page.
    pub(super) async fn leave_mark(
        &self,
        caller: &Caller,
        tab: Option<&str>,
        kind: MarkKind,
        r: Option<&str>,
        points: Vec<[f64; 2]>,
        text: String,
    ) -> Result<String, String> {
        let (id, session) = self.mine(caller, tab)?;
        let target = match r {
            Some(r) => {
                let node = self.node_of(&id, r)?;
                Some(self.describe_node(&session, node).await.map_err(|e| {
                    format!("{r} is no longer on the page ({e}); take a new snapshot")
                })?)
            }
            None => None,
        };
        let url = self.url_of(&id).await;
        let mut new = NewMark {
            kind,
            target,
            anchor: None,
            points,
            text,
        };
        self.anchor(&session, &mut new).await;
        let mark = self
            .store()?
            .marks
            .lock()
            .unwrap()
            .add(new, &url, who(caller), now_ms())?;
        self.send_marks().await;
        Ok(format!("left {}", line(&mark)))
    }

    /// A reply on a thread, or resolving it, by a mate or the person. The
    /// thread's other mates hear a reply.
    pub(super) async fn answer(
        &self,
        by: Who,
        id: u64,
        text: &str,
        resolve: Option<bool>,
    ) -> Result<String, String> {
        let store = self.store()?;
        if text.trim().is_empty() && resolve.is_none() {
            return Err("give text to reply, resolve: true, or both".into());
        }
        let (mark, to) = {
            let mut marks = store.marks.lock().unwrap();
            let mut mark = None;
            if !text.trim().is_empty() {
                mark = Some(marks.reply(id, by.clone(), text, now_ms())?);
            }
            if let Some(r) = resolve {
                mark = Some(marks.resolve(id, r)?);
            }
            let to: Vec<String> = marks
                .mates_in(id)
                .into_iter()
                .filter(|m| *m != by.id)
                .collect();
            (mark.ok_or("nothing changed")?, to)
        };
        if !text.trim().is_empty() {
            let to = if to.is_empty() && by.is_person() {
                self.page_mates(&mark.page).await
            } else {
                to
            };
            self.tell(
                &to,
                &format!(
                    "From the browser, {} replied on {}: {text:?}\nAnswer with browser_reply id {}.",
                    if by.is_person() { "the person" } else { &by.label },
                    what(&mark),
                    mark.id
                ),
            );
        }
        self.send_marks().await;
        Ok(format!("now {}", line(&mark)))
    }

    /// The person left a mark from the panel: a comment or note goes to the
    /// mates on that page.
    pub(super) async fn person_mark(&self, mut new: NewMark) -> Result<(), String> {
        let id = self
            .view
            .lock()
            .unwrap()
            .tab
            .clone()
            .ok_or("no page is open")?;
        if let Some(s) = self.shown() {
            self.anchor(&s.session, &mut new).await;
        }
        let url = self.url_of(&id).await;
        let mark = self
            .store()?
            .marks
            .lock()
            .unwrap()
            .add(new, &url, Who::person(), now_ms())?;
        if mark.kind == MarkKind::Artboard {
            let to = self.page_mates(&mark.page).await;
            self.tell(
                &to,
                &format!(
                    "From the browser, the person framed an artboard ({}) on {}: work on just that part of the page. browser_comments lists it.",
                    line(&mark).trim_start_matches("- "),
                    mark.page
                ),
            );
        }
        if mark.kind.threaded() {
            let to = self.page_mates(&mark.page).await;
            self.tell(&to, &format!(
                "From the browser, the person left {}: {:?}\nbrowser_comments reads the page's threads; answer with browser_reply id {}.",
                what(&mark),
                mark.text,
                mark.id
            ));
        }
        self.set_pick(Who::person(), None);
        self.send_marks().await;
        Ok(())
    }

    pub(super) async fn person_remove(&self, id: u64) -> Result<(), String> {
        self.store()?
            .marks
            .lock()
            .unwrap()
            .remove(id, &Who::person())?;
        self.send_marks().await;
        Ok(())
    }

    /// The mates with a tab on `page`, or with any tab when none is on it.
    async fn page_mates(&self, page: &str) -> Vec<String> {
        let tabs: Vec<(String, String)> = {
            let tabs = self.tabs.lock().unwrap();
            tabs.list
                .iter()
                .filter(|t| t.owner != PERSON)
                .map(|t| (t.owner.clone(), t.target.clone()))
                .collect()
        };
        let mut on = Vec::new();
        let mut any = Vec::new();
        for (owner, target) in tabs {
            if page_of(&self.page(&target).await.1) == page && !on.contains(&owner) {
                on.push(owner.clone());
            }
            if !any.contains(&owner) {
                any.push(owner);
            }
        }
        if on.is_empty() {
            any
        } else {
            on
        }
    }

    fn tell(&self, to: &[String], text: &str) {
        if let (
            false,
            Ok(Store {
                tell: Some(tell), ..
            }),
        ) = (to.is_empty(), self.store())
        {
            tell(to, text);
        }
    }
}

impl Browsers {
    /// How mates hear the person's comments; set once, by the core.
    pub fn on_tell(&self, tell: Tell) {
        let _ = self.tell.set(tell);
    }

    /// Workspace `ws`'s marks, loaded on first use.
    pub(super) fn marks_of(&self, ws: u32) -> Arc<Mutex<Marks>> {
        self.marks
            .lock()
            .unwrap()
            .entry(ws)
            .or_insert_with(|| {
                let path = self
                    .data_dir
                    .join("browser")
                    .join("marks")
                    .join(format!("ws-{ws}.json"));
                Arc::new(Mutex::new(Marks::load(&path)))
            })
            .clone()
    }
}

fn who(caller: &Caller) -> Who {
    Who {
        id: caller.id.clone(),
        label: caller.label.clone(),
    }
}

/// `comment 2 on a.cta`, `note 1`, `box 7`.
fn what(m: &Mark) -> String {
    let kind = format!("{:?}", m.kind).to_lowercase();
    let what = match m.n {
        Some(n) => format!("{kind} {n}"),
        None => format!("{kind} {}", m.id),
    };
    match &m.target {
        Some(t) => format!("{what} on {}", t.selector),
        None => what,
    }
}

fn clip(s: &str) -> String {
    s.chars().take(MAX_TEXT).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mate() -> Who {
        Who {
            id: "m2".into(),
            label: "#2 eng".into(),
        }
    }

    fn comment(text: &str) -> NewMark {
        NewMark {
            kind: MarkKind::Comment,
            anchor: None,
            target: Some(Target {
                selector: "a.cta".into(),
                x: 1.0,
                y: 2.0,
                w: 3.0,
                h: 4.0,
            }),
            points: vec![],
            text: text.into(),
        }
    }

    #[test]
    fn threads_are_numbered_per_page_kept_on_disk_and_answered() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("marks/ws-1.json");
        let mut marks = Marks::load(&path);
        let a = marks
            .add(comment("Shorten it"), "http://l/#top", Who::person(), 1)
            .unwrap();
        assert_eq!((a.id, a.n, a.page.as_str()), (1, Some(1), "http://l/"));
        let b = marks
            .add(comment("Padding"), "http://l/", mate(), 2)
            .unwrap();
        assert_eq!(b.n, Some(2));
        let other = marks
            .add(comment("Elsewhere"), "http://l/b", mate(), 3)
            .unwrap();
        assert_eq!(other.n, Some(1));
        let drawn = NewMark {
            kind: MarkKind::Box,
            anchor: None,
            target: None,
            points: vec![[0.0, 0.0], [10.0, 10.0]],
            text: String::new(),
        };
        assert_eq!(marks.add(drawn, "http://l/", mate(), 4).unwrap().n, None);

        marks.resolve(1, true).unwrap();
        let answered = marks.reply(1, mate(), "Done", 5).unwrap();
        assert!(!answered.resolved, "a reply opens the thread again");
        assert_eq!(marks.mates_in(1), vec!["m2".to_string()]);

        let again = Marks::load(&path);
        assert_eq!(again.on("http://l/").len(), 3);
        let read = again.describe("http://l/");
        assert!(
            read.contains("- id 1, comment 1 by you on a.cta (open): Shorten it"),
            "{read}"
        );
        assert!(read.contains("    #2 eng: Done"), "{read}");
    }

    #[test]
    fn empty_threads_and_others_marks_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut marks = Marks::load(&dir.path().join("m.json"));
        assert!(marks.add(comment("  "), "p", mate(), 1).is_err());
        let stroke = NewMark {
            kind: MarkKind::Stroke,
            anchor: None,
            target: None,
            points: vec![[1.0, 1.0]],
            text: String::new(),
        };
        assert!(marks.add(stroke, "p", mate(), 1).is_err());
        let mine = marks.add(comment("x"), "p", Who::person(), 1).unwrap();
        assert!(marks.remove(mine.id, &mate()).is_err());
        assert!(marks.remove(mine.id, &Who::person()).is_ok());
    }
}
