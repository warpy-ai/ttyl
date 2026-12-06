//! A workspace's call (`@call`): the whiteboard the owner and the mates
//! draw on, where mates point, the frames the owner shares with them, and
//! the transcript, saved in the project's folder as `calls/<start>.md` with
//! the board's marks. Rooms live in memory; the board outlives a call until
//! ttyld restarts.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use base64::Engine as _;
use ttyl_api::api::{
    CallFeed, CallFrameIn, CallFrames, CallLineIn, CallMark, CallPointer, CallPt, CallShape,
    CallSurface, CallView, StreamEvent, Tone,
};
use ttyl_api::channel::{CallAction, DaemonFrame};

use super::{memory, now_ms, workspaces::check_n, Core, CoreError, Result};

/// A frame bigger than this is refused: the app sends them sized down.
const MAX_FRAME_BYTES: usize = 1024 * 1024;
const MAX_MARKS: usize = 500;
const MAX_POINTS: usize = 4000;
const MAX_TEXT_CHARS: usize = 2000;
const MAX_LINES: usize = 5000;
/// How long a frame written for a message stays on disk: long enough for a
/// mate to read it after a long turn or a rate-limit hold, then it goes.
pub(crate) const FRAME_KEEP_MS: i64 = 24 * 3_600_000;

#[derive(Default)]
pub(super) struct Calls(Mutex<HashMap<u32, Room>>);

/// What a mate's agent reads ahead of a message sent in an `@unhinged`
/// call. It rides on that message only, so the roast ends with the call,
/// and the owner's message keeps only what they wrote.
const UNHINGED_NOTE: &str = "(Call tone: @unhinged. The owner switched this call to roast mode. \
Answer what they asked and do the work as well as ever, but roast them while you do it: playful, \
dry and short, about how they run this project (vague asks, scope creep, PRs left open). Never \
cruel, nothing outside the work. This holds only for messages that carry this note.)";

/// How a message's tone is stored (`messages.tone`).
pub(super) fn tone_word(tone: Tone) -> &'static str {
    match tone {
        Tone::Unhinged => "unhinged",
    }
}

/// The note a mate's agent reads ahead of a message stored with tone `word`.
pub(super) fn tone_note(word: &str) -> Option<&'static str> {
    (word == tone_word(Tone::Unhinged)).then_some(UNHINGED_NOTE)
}

/// Numbers mates' marks, so two drawn in the same millisecond keep apart.
static MARK_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
struct Room {
    on: bool,
    started_at: i64,
    marks: Vec<CallMark>,
    pointers: Vec<CallPointer>,
    feeds: BTreeMap<CallFeed, Frame>,
    lines: Vec<Line>,
    saved: Option<PathBuf>,
}

struct Frame {
    jpeg: Vec<u8>,
    width: u32,
    height: u32,
    label: Option<String>,
}

struct Line {
    id: String,
    mate_id: Option<String>,
    text: String,
}

impl Room {
    fn view(&self, n: u32) -> CallView {
        CallView {
            workspace: n,
            started_at: self.started_at,
            marks: self.marks.clone(),
            pointers: self.pointers.clone(),
            feeds: self.feeds.keys().copied().collect(),
            saved: self.saved.as_ref().map(|p| p.display().to_string()),
        }
    }
}

/// Mate ids to the names the transcript and the board use (`#2 eng`).
type Names = HashMap<String, String>;

impl Core {
    fn call_names(&self) -> Names {
        let inner = self.lock();
        inner
            .live
            .iter()
            .map(|(id, l)| (id.clone(), l.label()))
            .collect()
    }

    /// Runs `f` on workspace `n`'s room while its call is on, saves the
    /// transcript when `save`, and tells the app what changed when `emit`.
    fn in_call<T>(
        &self,
        n: u32,
        save: bool,
        emit: bool,
        f: impl FnOnce(&mut Room) -> Result<T>,
    ) -> Result<(T, CallView)> {
        check_n(n)?;
        let names = save.then(|| self.call_names());
        let mut calls = self.calls.0.lock().unwrap_or_else(|e| e.into_inner());
        let room = calls
            .get_mut(&n)
            .filter(|r| r.on)
            .ok_or_else(|| CoreError::NotFound(format!("no call is on in workspace {n}")))?;
        let out = f(room)?;
        if let Some(names) = names {
            self.save_call(n, room, &names)?;
        }
        let view = room.view(n);
        if emit {
            self.emit(StreamEvent::Call { call: view.clone() });
        }
        Ok((out, view))
    }

    /// Starts workspace `n`'s call, or joins the one that is on.
    pub fn start_call(&self, n: u32) -> Result<CallView> {
        check_n(n)?;
        let view = {
            let mut calls = self.calls.0.lock().unwrap_or_else(|e| e.into_inner());
            let room = calls.entry(n).or_default();
            if !room.on {
                *room = Room {
                    on: true,
                    started_at: now_ms(),
                    marks: std::mem::take(&mut room.marks),
                    ..Room::default()
                };
            }
            room.view(n)
        };
        self.emit(StreamEvent::Call { call: view.clone() });
        Ok(view)
    }

    /// Workspace `n`'s call while it is on.
    pub fn get_call(&self, n: u32) -> Result<CallView> {
        Ok(self.in_call(n, false, false, |_| Ok(()))?.1)
    }

    /// Ends workspace `n`'s call: the feeds and pointers go, the transcript
    /// is saved a last time, and the board stays for the next call.
    pub fn end_call(&self, n: u32) -> Result<CallView> {
        let names = self.call_names();
        let ((), view) = self.in_call(n, false, true, |room| {
            room.feeds.clear();
            room.pointers.clear();
            if room.saved.is_some() || !room.lines.is_empty() {
                self.save_call(n, room, &names)?;
            }
            room.on = false;
            Ok(())
        })?;
        Ok(view)
    }

    /// The owner adds a mark or changes one (a note's text, where it sits).
    pub fn put_call_mark(&self, n: u32, id: &str, shape: CallShape) -> Result<CallView> {
        let shape = check_shape(shape)?;
        Ok(self
            .in_call(n, true, true, |room| {
                match room.marks.iter().position(|m| m.id == id) {
                    Some(i) => room.marks[i].shape = shape,
                    None if room.marks.len() >= MAX_MARKS => {
                        return Err(CoreError::BadRequest("the whiteboard is full".into()))
                    }
                    None => room.marks.push(CallMark {
                        id: id.to_owned(),
                        by: None,
                        shape,
                    }),
                }
                Ok(())
            })?
            .1)
    }

    pub fn delete_call_mark(&self, n: u32, id: &str) -> Result<CallView> {
        Ok(self
            .in_call(n, true, true, |room| {
                room.marks.retain(|m| m.id != id);
                Ok(())
            })?
            .1)
    }

    /// A transcript line, new or grown (a reply that streams in).
    pub fn put_call_line(&self, n: u32, id: &str, line: CallLineIn) -> Result<CallView> {
        let text = line.text.trim().to_owned();
        if text.is_empty() {
            return Err(CoreError::BadRequest("the line is empty".into()));
        }
        let first = self.get_call(n)?.saved.is_none();
        Ok(self
            .in_call(n, true, first, |room| {
                match room.lines.iter().position(|l| l.id == id) {
                    Some(i) => room.lines[i].text = text,
                    None if room.lines.len() >= MAX_LINES => {
                        return Err(CoreError::BadRequest("the transcript is full".into()))
                    }
                    None => room.lines.push(Line {
                        id: id.to_owned(),
                        mate_id: line.mate_id,
                        text,
                    }),
                }
                Ok(())
            })?
            .1)
    }

    /// The latest frame of what the owner shares; the first one tells the app.
    pub fn put_call_feed(&self, n: u32, feed: CallFeed, frame: CallFrameIn) -> Result<CallView> {
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(frame.jpeg_b64.as_bytes())
            .map_err(|_| CoreError::BadRequest("the frame isn't base64".into()))?;
        if jpeg.len() > MAX_FRAME_BYTES || !jpeg.starts_with(&[0xFF, 0xD8]) {
            return Err(CoreError::BadRequest(
                "a frame is one JPEG of at most 1 MB".into(),
            ));
        }
        let fresh = !self.get_call(n)?.feeds.contains(&feed);
        Ok(self
            .in_call(n, false, fresh, |room| {
                room.feeds.insert(
                    feed,
                    Frame {
                        jpeg,
                        width: frame.width,
                        height: frame.height,
                        label: frame.label.filter(|l| !l.trim().is_empty()),
                    },
                );
                Ok(())
            })?
            .1)
    }

    /// The owner stopped sharing; mates pointing at the screen stop too.
    pub fn delete_call_feed(&self, n: u32, feed: CallFeed) -> Result<CallView> {
        Ok(self
            .in_call(n, false, true, |room| {
                room.feeds.remove(&feed);
                if feed == CallFeed::Screen {
                    room.pointers.retain(|p| p.on != CallSurface::Screen);
                }
                Ok(())
            })?
            .1)
    }

    /// Drops every workspace's frames older than [`FRAME_KEEP_MS`]; ttyld
    /// runs it every hour, so frames go after a call that wrote its last.
    pub fn prune_call_frames(&self) {
        prune_frames(&self.cfg.data_dir.join("calls"), now_ms());
    }

    /// Each feed's latest frame as a file, only the owner can read, for the
    /// app to attach to what the owner sends in the call, so every mate it
    /// reaches sees it. Writing one drops every workspace's frames older
    /// than [`FRAME_KEEP_MS`].
    pub fn call_frames(&self, n: u32) -> Result<CallFrames> {
        let root = self.cfg.data_dir.join("calls");
        let dir = root.join(n.to_string());
        let (paths, _) = self.in_call(n, false, false, |room| {
            if room.feeds.is_empty() {
                return Ok(Vec::new());
            }
            let now = now_ms();
            prune_frames(&root, now);
            std::fs::create_dir_all(&dir)?;
            let mut paths = Vec::new();
            for (feed, frame) in &room.feeds {
                let path = dir.join(format!("{now}-{}.jpg", feed_word(*feed)));
                write_frame(&path, &frame.jpeg)?;
                paths.push(path.display().to_string());
            }
            Ok(paths)
        })?;
        Ok(CallFrames { paths })
    }

    /// A mate's `call_*` tool; `None` when `conn` is no longer its channel.
    pub fn on_call(
        &self,
        mate_id: &str,
        conn: u64,
        req: u64,
        action: CallAction,
    ) -> Option<DaemonFrame> {
        self.touch_channel(mate_id, conn)?;
        let rosters: Vec<u32> = {
            let inner = self.lock();
            inner.live.get(mate_id)?.rec.rosters().collect()
        };
        Some(match self.mate_call(mate_id, &rosters, action) {
            Ok((text, jpegs)) => DaemonFrame::Call { req, text, jpegs },
            Err(e) => DaemonFrame::Ack {
                req,
                ok: false,
                error: Some(e.to_string()),
                artifact: None,
            },
        })
    }

    fn mate_call(
        &self,
        mate_id: &str,
        rosters: &[u32],
        action: CallAction,
    ) -> Result<(String, Vec<String>)> {
        let n = {
            let calls = self.calls.0.lock().unwrap_or_else(|e| e.into_inner());
            rosters
                .iter()
                .copied()
                .find(|n| calls.get(n).is_some_and(|r| r.on))
        }
        .ok_or_else(|| {
            CoreError::NotFound(
                "no call is on in your workspace; the call tools work only while the owner is in one"
                    .into(),
            )
        })?;
        let names = self.call_names();
        let mark = |shape: CallShape| CallMark {
            id: format!(
                "{mate_id}-{}-{}",
                now_ms(),
                MARK_SEQ.fetch_add(1, Ordering::Relaxed)
            ),
            by: Some(mate_id.to_owned()),
            shape,
        };
        match action {
            CallAction::Look => {
                let (out, _) = self.in_call(n, false, false, |room| {
                    let b64 = base64::engine::general_purpose::STANDARD;
                    Ok((
                        look_text(n, room, &names),
                        room.feeds.values().map(|f| b64.encode(&f.jpeg)).collect(),
                    ))
                })?;
                Ok(out)
            }
            CallAction::Note { at, text, title } => {
                let shape = check_shape(CallShape::Note { at, text, title })?;
                self.add_mate_mark(n, mark(shape))?;
                Ok(("Your note is on the whiteboard.".into(), Vec::new()))
            }
            CallAction::Arrow { from, to } => {
                let shape = check_shape(CallShape::Arrow { from, to })?;
                self.add_mate_mark(n, mark(shape))?;
                Ok(("Your arrow is on the whiteboard.".into(), Vec::new()))
            }
            CallAction::Point { on, at, label } => {
                let at = check_pt(at)?;
                let label = label
                    .map(|l| l.trim().chars().take(80).collect::<String>())
                    .filter(|l| !l.is_empty());
                self.in_call(n, false, true, |room| {
                    if on == CallSurface::Screen && !room.feeds.contains_key(&CallFeed::Screen) {
                        return Err(CoreError::BadRequest(
                            "the owner isn't sharing their screen".into(),
                        ));
                    }
                    room.pointers.retain(|p| p.mate_id != mate_id);
                    room.pointers.push(CallPointer {
                        mate_id: mate_id.to_owned(),
                        on,
                        at,
                        label,
                        since: now_ms(),
                    });
                    Ok(())
                })?;
                let place = match on {
                    CallSurface::Board => "the whiteboard",
                    CallSurface::Screen => "the shared screen",
                };
                Ok((
                    format!("Your pointer is on {place}, in your colour."),
                    Vec::new(),
                ))
            }
        }
    }

    fn add_mate_mark(&self, n: u32, mark: CallMark) -> Result<()> {
        self.in_call(n, true, true, |room| {
            if room.marks.len() >= MAX_MARKS {
                return Err(CoreError::BadRequest("the whiteboard is full".into()));
            }
            room.marks.push(mark);
            Ok(())
        })?;
        Ok(())
    }

    fn save_call(&self, n: u32, room: &mut Room, names: &Names) -> Result<()> {
        let path = match &room.saved {
            Some(p) => p.clone(),
            None => {
                let dir = memory::project(&self.cfg.memory_dir, n, &mut Vec::new())?.join("calls");
                std::fs::create_dir_all(&dir)?;
                dir.join(format!("{}.md", stamp(room.started_at, "%Y-%m-%d-%H%M%S")))
            }
        };
        std::fs::write(&path, transcript(n, room, names))?;
        room.saved = Some(path);
        Ok(())
    }
}

/// Removes the frames under `root` (`<n>/<ms>-<feed>.jpg`) written more
/// than [`FRAME_KEEP_MS`] before `now`. A file it can't read or remove stays.
fn prune_frames(root: &Path, now: i64) {
    let files = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .flat_map(|d| std::fs::read_dir(d.path()).into_iter().flatten().flatten());
    for f in files {
        let name = f.file_name();
        let written = name
            .to_str()
            .and_then(|s| s.split_once('-'))
            .and_then(|(ms, _)| ms.parse::<i64>().ok());
        if written.is_some_and(|ms| now - ms > FRAME_KEEP_MS) {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

/// A frame's JPEG, in a file only the owner can read.
fn write_frame(path: &Path, jpeg: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    crate::util::private_file()
        .write(true)
        .create(true)
        .truncate(true)
        .open(path)?
        .write_all(jpeg)
}

fn feed_word(feed: CallFeed) -> &'static str {
    match feed {
        CallFeed::Screen => "screen",
        CallFeed::Camera => "camera",
    }
}

fn stamp(ms: i64, fmt: &str) -> String {
    use chrono::TimeZone as _;
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|t| t.format(fmt).to_string())
        .unwrap_or_else(|| ms.to_string())
}

fn check_pt(p: CallPt) -> Result<CallPt> {
    if !p.x.is_finite() || !p.y.is_finite() {
        return Err(CoreError::BadRequest("a place needs numbers".into()));
    }
    Ok(CallPt {
        x: p.x.clamp(0.0, 1.0),
        y: p.y.clamp(0.0, 1.0),
    })
}

fn check_text(s: String) -> Result<String> {
    if s.chars().count() > MAX_TEXT_CHARS {
        return Err(CoreError::BadRequest(format!(
            "a note is at most {MAX_TEXT_CHARS} characters"
        )));
    }
    Ok(s)
}

fn check_shape(shape: CallShape) -> Result<CallShape> {
    Ok(match shape {
        CallShape::Stroke { points } => {
            if points.is_empty() || points.len() > MAX_POINTS {
                return Err(CoreError::BadRequest(format!(
                    "a drawing has 1 to {MAX_POINTS} points"
                )));
            }
            CallShape::Stroke {
                points: points.into_iter().map(check_pt).collect::<Result<_>>()?,
            }
        }
        CallShape::Arrow { from, to } => CallShape::Arrow {
            from: check_pt(from)?,
            to: check_pt(to)?,
        },
        CallShape::Note { at, text, title } => CallShape::Note {
            at: check_pt(at)?,
            text: check_text(text)?,
            title: title
                .map(|t| t.trim().chars().take(120).collect::<String>())
                .filter(|t| !t.is_empty()),
        },
    })
}

fn who(id: Option<&str>, names: &Names) -> String {
    match id {
        None => "you".into(),
        Some(id) => names.get(id).cloned().unwrap_or_else(|| id.to_owned()),
    }
}

fn pct(p: CallPt) -> String {
    format!("({:.0}%, {:.0}%)", p.x * 100.0, p.y * 100.0)
}

/// The whiteboard in words, one line per mark.
fn board_lines(marks: &[CallMark], names: &Names) -> String {
    let mut out = String::new();
    for m in marks {
        let by = match m.by.as_deref() {
            None => "your".to_owned(),
            Some(id) => format!("{}'s", who(Some(id), names)),
        };
        let _ = match &m.shape {
            CallShape::Note { at, text, title } => {
                let title = title
                    .as_deref()
                    .map(|t| format!("**{t}** "))
                    .unwrap_or_default();
                writeln!(
                    out,
                    "- {by} note at {}: {title}{}",
                    pct(*at),
                    text.replace('\n', " ")
                )
            }
            CallShape::Arrow { from, to } => {
                writeln!(out, "- {by} arrow from {} to {}", pct(*from), pct(*to))
            }
            CallShape::Stroke { points } => {
                let (mut lo, mut hi) = (points[0], points[0]);
                for p in points {
                    lo = CallPt {
                        x: lo.x.min(p.x),
                        y: lo.y.min(p.y),
                    };
                    hi = CallPt {
                        x: hi.x.max(p.x),
                        y: hi.y.max(p.y),
                    };
                }
                writeln!(out, "- {by} drawing from {} to {}", pct(lo), pct(hi))
            }
        };
    }
    out
}

/// What `call_look` answers beside the frames.
fn look_text(n: u32, room: &Room, names: &Names) -> String {
    let mut out = format!(
        "The call in workspace {n}, on since {}. Places are percent of the width and height, from the top left.\n\n",
        stamp(room.started_at, "%H:%M")
    );
    if room.marks.is_empty() {
        out.push_str("The whiteboard is empty.\n");
    } else {
        out.push_str("Whiteboard:\n");
        out.push_str(&board_lines(&room.marks, names));
    }
    for p in &room.pointers {
        let on = match p.on {
            CallSurface::Board => "the whiteboard",
            CallSurface::Screen => "the shared screen",
        };
        let label = p
            .label
            .as_deref()
            .map(|l| format!(", at {l}"))
            .unwrap_or_default();
        let _ = writeln!(
            out,
            "{} points at {} on {on}{label}.",
            who(Some(&p.mate_id), names),
            pct(p.at)
        );
    }
    if room.feeds.is_empty() {
        out.push_str("\nThe owner isn't sharing their screen or camera.");
    }
    for (i, (feed, f)) in room.feeds.iter().enumerate() {
        let what = f
            .label
            .as_deref()
            .map(|l| format!(" ({l})"))
            .unwrap_or_default();
        let _ = write!(
            out,
            "\nPicture {}: the owner's {}{what}, {}x{}, as it was a few seconds ago.",
            i + 1,
            feed_word(*feed),
            f.width,
            f.height
        );
    }
    out
}

/// The saved transcript: who said what, then the whiteboard in words and
/// as data.
fn transcript(n: u32, room: &Room, names: &Names) -> String {
    let mut out = format!(
        "# Call in workspace {n}, {}\n\n",
        stamp(room.started_at, "%Y-%m-%d %H:%M")
    );
    for l in &room.lines {
        let by = match &l.mate_id {
            None => "You".to_owned(),
            Some(id) => who(Some(id), names),
        };
        let _ = writeln!(out, "**{by}:** {}\n", l.text);
    }
    if !room.marks.is_empty() {
        out.push_str("## Whiteboard\n\n");
        out.push_str(&board_lines(&room.marks, names));
        let json = serde_json::to_string_pretty(&room.marks).unwrap_or_default();
        let _ = write!(out, "\n```json\n{json}\n```\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(by: Option<&str>, text: &str) -> CallMark {
        CallMark {
            id: "m1".into(),
            by: by.map(Into::into),
            shape: CallShape::Note {
                at: CallPt { x: 0.4, y: 0.22 },
                text: text.into(),
                title: Some("Bar.tsx".into()),
            },
        }
    }

    #[test]
    fn transcript_has_lines_and_marks() {
        let names: Names = [("m2".to_owned(), "#2 eng".to_owned())].into();
        let room = Room {
            on: true,
            lines: vec![
                Line {
                    id: "a".into(),
                    mate_id: None,
                    text: "look at the bar".into(),
                },
                Line {
                    id: "b".into(),
                    mate_id: Some("m2".into()),
                    text: "on it".into(),
                },
            ],
            marks: vec![note(Some("m2"), "opens the menu")],
            ..Room::default()
        };
        let md = transcript(1, &room, &names);
        assert!(md.contains("**You:** look at the bar"));
        assert!(md.contains("**#2 eng:** on it"));
        assert!(md.contains("- #2 eng's note at (40%, 22%): **Bar.tsx** opens the menu"));
        assert!(md.contains("\"kind\": \"note\""));
    }

    #[test]
    fn places_are_checked() {
        assert!(check_pt(CallPt {
            x: f32::NAN,
            y: 0.0
        })
        .is_err());
        assert_eq!(
            check_pt(CallPt { x: 1.5, y: -1.0 }).unwrap(),
            CallPt { x: 1.0, y: 0.0 }
        );
        assert!(check_shape(CallShape::Stroke { points: vec![] }).is_err());
    }
}
