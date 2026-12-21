//! Who is talking to whom right now (#874, R2/R4), and runs by a name a
//! person can read.
//!
//! A consult is in flight from the question to the answer; a box read is
//! instant; a handoff is in flight from when the sender sent it until it
//! reached the receiver's box (a queued one waits in the stage's queue
//! until then). Each is a [`LiveTalk`]: sent on `/v1/stream` as
//! `StreamEvent::Talking` when it starts and again, same `id`, when it
//! ends, and listed on `GET /v1/crew/debug` while it is open and for
//! [`ENDED_KEEP_MS`] after. Nothing is stored: after a restart nothing is
//! in flight.

use rusqlite::{params, Connection, OptionalExtension};
use ttyl_api::api::{HandoffView, LiveTalk, LiveTalkKind, StreamEvent};

use super::*;

/// How long an ended talk stays on the snapshot.
pub(super) const ENDED_KEEP_MS: i64 = 10_000;
/// A talk still open after this is a lost one, not a conversation.
const OPEN_MAX_MS: i64 = 15 * 60_000;
/// Longest summary, in characters.
const SUMMARY_CHARS: usize = 120;

/// What starts a talk.
pub(super) struct NewTalk {
    pub kind: LiveTalkKind,
    pub workspace: u32,
    pub from_id: String,
    pub from_label: String,
    pub to_id: String,
    pub to_label: String,
    pub summary: String,
    pub run: Option<String>,
    pub started_at: i64,
    pub client_turn: Option<String>,
}

impl Core {
    /// Starts a talk and sends it; returns its id.
    pub(super) fn talk_open(&self, inner: &mut Inner, t: NewTalk) -> String {
        let id = new_id("lt");
        let talk = LiveTalk {
            id: id.clone(),
            kind: t.kind,
            workspace: t.workspace,
            from_id: t.from_id,
            from_label: t.from_label,
            to_id: t.to_id,
            to_label: t.to_label,
            summary: truncate(&factory::first_line(&t.summary), SUMMARY_CHARS),
            run_tag: t.run.as_deref().map(|r| run_tag(&inner.db, r)),
            run: t.run,
            client_turn: t.client_turn,
            started_at: t.started_at,
            ended_at: None,
            ok: None,
            talk_id: None,
        };
        prune(inner, now_ms());
        inner.talking.push(talk.clone());
        self.emit(StreamEvent::Talking { talk });
        id
    }

    /// Ends talk `id` and sends it again; `talk_id` is the stored talk.
    pub(super) fn talk_close(
        &self,
        inner: &mut Inner,
        id: &str,
        ok: bool,
        talk_id: Option<String>,
    ) {
        let now = now_ms();
        let Some(talk) = inner.talking.iter_mut().find(|t| t.id == id) else {
            return;
        };
        talk.ended_at = Some(now);
        talk.ok = Some(ok);
        talk.talk_id = talk_id;
        let talk = talk.clone();
        prune(inner, now);
        self.emit(StreamEvent::Talking { talk });
    }

    /// A talk that starts and ends at once (a box read, a delivered handoff).
    pub(super) fn talk_instant(
        &self,
        inner: &mut Inner,
        t: NewTalk,
        ok: bool,
        talk_id: Option<String>,
    ) {
        let id = self.talk_open(inner, t);
        self.talk_close(inner, &id, ok, talk_id);
    }

    /// A consult of `question` by mate `from` starts.
    pub(super) fn open_consult(
        &self,
        inner: &mut Inner,
        from: &str,
        call: &consult::Call,
        question: &str,
    ) -> Option<String> {
        let asker = inner.live.get(from)?;
        let t = NewTalk {
            kind: LiveTalkKind::Consult,
            workspace: sessions::runs_in(&inner.db, &asker.rec),
            from_id: from.to_owned(),
            from_label: asker.label(),
            to_id: call.to.clone(),
            to_label: call.to_label.clone(),
            summary: question.to_owned(),
            run: factory::current_run(inner, from),
            started_at: now_ms(),
            client_turn: None,
        };
        Some(self.talk_open(inner, t))
    }

    /// A consult of `question` by the router, for workspace `n`, starts: the
    /// chat shows it as "Asking …" until it ends.
    pub(super) fn open_router_consult(
        &self,
        inner: &mut Inner,
        n: u32,
        to: &str,
        to_label: &str,
        question: &str,
        client_turn: Option<&str>,
    ) -> String {
        let t = NewTalk {
            kind: LiveTalkKind::Consult,
            workspace: n,
            from_id: router_chat::SENDER.to_owned(),
            from_label: "Router".to_owned(),
            to_id: to.to_owned(),
            to_label: to_label.to_owned(),
            summary: question.to_owned(),
            run: None,
            started_at: now_ms(),
            client_turn: client_turn.map(str::to_owned),
        };
        self.talk_open(inner, t)
    }

    /// A box read by mate `from` of mate `to`.
    pub(super) fn instant_read_box(
        &self,
        inner: &mut Inner,
        from: &str,
        to: &str,
        summary: &str,
        ok: bool,
        talk_id: Option<String>,
    ) {
        let (Some(asker), Some(target)) = (inner.live.get(from), inner.live.get(to)) else {
            return;
        };
        let t = NewTalk {
            kind: LiveTalkKind::ReadBox,
            workspace: sessions::runs_in(&inner.db, &asker.rec),
            from_id: from.to_owned(),
            from_label: asker.label(),
            to_id: to.to_owned(),
            to_label: target.label(),
            summary: summary.to_owned(),
            run: factory::current_run(inner, from),
            started_at: now_ms(),
            client_turn: None,
        };
        self.talk_instant(inner, t, ok, talk_id);
    }

    /// A handoff reached the receiver's box: it was in flight from when the
    /// sender sent it (`h.at`). The router's own handoffs count: they are
    /// the router talking to a mate.
    pub(super) fn handoff_talk(&self, inner: &mut Inner, h: &factory::Handing, hv: &HandoffView) {
        let t = NewTalk {
            kind: LiveTalkKind::Handoff,
            workspace: h.workspace,
            from_id: hv.from_id.clone(),
            from_label: hv.from_label.clone(),
            to_id: hv.to_id.clone(),
            to_label: hv.to_label.clone(),
            summary: hv.task.clone(),
            run: Some(hv.run.clone()),
            started_at: h.at,
            client_turn: None,
        };
        self.talk_instant(inner, t, true, None);
    }

    /// Workspace `n`'s talks: open ones and those that ended lately, oldest first.
    pub(super) fn talking(inner: &Inner, n: u32) -> Vec<LiveTalk> {
        let now = now_ms();
        inner
            .talking
            .iter()
            .filter(|t| t.workspace == n && live(t, now))
            .cloned()
            .collect()
    }
}

fn live(t: &LiveTalk, now: i64) -> bool {
    match t.ended_at {
        Some(end) => now - end <= ENDED_KEEP_MS,
        None => now - t.started_at <= OPEN_MAX_MS,
    }
}

fn prune(inner: &mut Inner, now: i64) {
    inner.talking.retain(|t| live(t, now));
}

/// The issue or pull request number a text names: `#874`, or the number
/// after `/issues/` or `/pull/` in a link.
fn number_in(text: &str) -> Option<u64> {
    let digits = |s: &str| -> Option<u64> {
        let d: String = s.chars().take_while(char::is_ascii_digit).collect();
        (!d.is_empty() && d.len() <= 7)
            .then(|| d.parse().ok())
            .flatten()
    };
    for (at, _) in text.match_indices('#') {
        if let Some(n) = digits(&text[at + 1..]).filter(|n| *n > 0) {
            return Some(n);
        }
    }
    for key in ["/issues/", "/pull/"] {
        if let Some(at) = text.find(key) {
            if let Some(n) = digits(&text[at + key.len()..]).filter(|n| *n > 0) {
                return Some(n);
            }
        }
    }
    None
}

/// Up to four words of `text`, lowercase and joined by `-`, at most 24 characters.
fn slug(text: &str) -> String {
    let mut out = String::new();
    for w in text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() > 2)
        .take(4)
    {
        let w = w.to_lowercase();
        if out.chars().count() + w.chars().count() + 1 > 24 {
            break;
        }
        if !out.is_empty() {
            out.push('-');
        }
        out.push_str(&w);
    }
    out
}

/// A run's short readable tag (#874): the issue or pull request number its
/// task names (`#874`), else a slug of the task's first words, else the
/// run id without its prefix, shortened. Read from the run's first task, so it
/// never changes while the run goes on.
pub(super) fn run_tag(db: &Connection, run: &str) -> String {
    let task: Option<String> = [
        "SELECT task FROM crew_tasks WHERE run = ?1 ORDER BY created_at, rowid LIMIT 1",
        "SELECT task FROM handoffs WHERE run = ?1 ORDER BY created_at, rowid LIMIT 1",
        "SELECT task FROM crew_claims WHERE run = ?1 ORDER BY claimed_at, rowid LIMIT 1",
    ]
    .iter()
    .find_map(|q| {
        db.query_row(q, params![run], |r| r.get(0))
            .optional()
            .ok()
            .flatten()
    });
    if let Some(task) = task {
        // The first line is the ask; the rest is context that mentions other numbers.
        let head = factory::first_line(&task);
        if let Some(n) = number_in(&head).or_else(|| number_in(&task)) {
            return format!("#{n}");
        }
        let s = slug(&head);
        if !s.is_empty() {
            return s;
        }
    }
    let id = run.strip_prefix("r_").unwrap_or(run);
    id.chars().take(6).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_comes_from_the_hash_or_a_link() {
        assert_eq!(number_in("Take #874, the router panel"), Some(874));
        assert_eq!(
            number_in("see https://github.com/o/r/pull/12 now"),
            Some(12)
        );
        assert_eq!(number_in("fix the # sign"), None);
        assert_eq!(number_in("no number"), None);
    }

    #[test]
    fn a_slug_is_short_lowercase_words() {
        assert_eq!(
            slug("Fix the Router panel, please!"),
            "fix-the-router-panel"
        );
        assert!(
            slug("Implementation of a very long description of work")
                .chars()
                .count()
                <= 24
        );
        assert_eq!(slug("!! ??"), "");
    }

    #[test]
    fn a_run_is_named_by_its_issue_else_a_slug_else_its_id() {
        let db = crate::db::open_memory().unwrap();
        let task = |run: &str, text: &str| {
            db.execute(
                "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id,
                                         from_label, task, handed_at, created_at)
                 VALUES (?1, 1, ?2, 'build', 'eng', 'ready', 'router', 'Router', ?3, 1, 1)",
                params![new_id("t"), run, text],
            )
            .unwrap();
        };
        task("r_aaaa1111", "Take #874, the router panel\nsee also #12");
        task("r_bbbb2222", "Tidy the settings page");
        assert_eq!(run_tag(&db, "r_aaaa1111"), "#874");
        assert_eq!(run_tag(&db, "r_bbbb2222"), "tidy-the-settings-page");
        assert_eq!(run_tag(&db, "r_cccc3333"), "cccc33");
    }

    #[test]
    fn a_talk_is_open_then_ended_then_gone() {
        let mk = |ended: Option<i64>| LiveTalk {
            id: "lt".into(),
            kind: LiveTalkKind::Consult,
            workspace: 1,
            from_id: "a".into(),
            from_label: "#1 a".into(),
            to_id: "b".into(),
            to_label: "#2 b".into(),
            summary: "why?".into(),
            run: None,
            run_tag: None,
            client_turn: None,
            started_at: now_ms() - 20_000,
            ended_at: ended,
            ok: ended.map(|_| true),
            talk_id: None,
        };
        assert!(live(&mk(None), now_ms()));
        assert!(live(&mk(Some(now_ms() - 1_000)), now_ms()));
        assert!(!live(&mk(Some(now_ms() - ENDED_KEEP_MS - 1_000)), now_ms()));
        let mut stale = mk(None);
        stale.started_at = now_ms() - OPEN_MAX_MS - 1;
        assert!(!live(&stale, now_ms()));
    }
}
