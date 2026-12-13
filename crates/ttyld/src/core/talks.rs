//! Talk events (R4): each use of `consult`, `read_box` and `recall` is
//! stored and sent as a typed [`TalkView`] on `/v1/stream`, so panels can
//! show who asked whom what. Consult also keeps its two system lines in the
//! boxes; the others left no trace before.

use rusqlite::{params, OptionalExtension};
use ttyl_api::api::{StreamEvent, TalkKind, TalkState, TalkView, Talks};

use super::*;

/// Longest summary, in characters.
const SUMMARY_CHARS: usize = 120;
/// Talks kept per workspace.
const KEEP: i64 = 300;
const MAX_PAGE: u32 = 500;

fn kind_str(k: TalkKind) -> &'static str {
    match k {
        TalkKind::Consult => "consult",
        TalkKind::ReadBox => "read_box",
        TalkKind::Recall => "recall",
    }
}

fn kind_of(s: &str) -> TalkKind {
    match s {
        "consult" => TalkKind::Consult,
        "read_box" => TalkKind::ReadBox,
        _ => TalkKind::Recall,
    }
}

fn state_str(s: TalkState) -> &'static str {
    match s {
        TalkState::Waiting => "waiting",
        TalkState::Live => "live",
        TalkState::Done => "done",
        TalkState::Failed => "failed",
    }
}

fn state_of(s: &str) -> TalkState {
    match s {
        "waiting" => TalkState::Waiting,
        "live" => TalkState::Live,
        "failed" => TalkState::Failed,
        _ => TalkState::Done,
    }
}

/// The asker the router is, in a talk: not a mate, so it has no box.
pub(super) const ROUTER: &str = "router";

const COLUMNS: &str = "id, workspace, kind, from_id, from_label, to_id, to_label, summary, run,
                       state, at, ended_at, hits, sources";

fn view(r: &rusqlite::Row) -> rusqlite::Result<TalkView> {
    let sources: String = r.get(13)?;
    Ok(TalkView {
        id: r.get(0)?,
        workspace: r.get(1)?,
        kind: kind_of(&r.get::<_, String>(2)?),
        from_id: r.get(3)?,
        from_label: r.get(4)?,
        to_id: r.get(5)?,
        to_label: r.get(6)?,
        summary: r.get(7)?,
        run: r.get(8)?,
        state: state_of(&r.get::<_, String>(9)?),
        at: r.get(10)?,
        ended_at: r.get(11)?,
        hits: r.get(12)?,
        sources: serde_json::from_str(&sources).unwrap_or_default(),
    })
}

impl Core {
    /// Starts a talk of `from` (a live mate, or the router in workspace
    /// `router_ws`) with `to`: stores it as `live`, sends it and returns its
    /// id for [`Core::end_talk`].
    pub(super) fn start_talk(
        &self,
        inner: &Inner,
        kind: TalkKind,
        from: &str,
        to: Option<&str>,
        summary: &str,
        router_ws: Option<u32>,
    ) -> Option<String> {
        let (workspace, from_label, run) = match inner.live.get(from) {
            Some(asker) => (
                sessions::runs_in(&inner.db, &asker.rec),
                asker.label(),
                factory::current_run(inner, from),
            ),
            None if from == ROUTER => (router_ws?, "Router".to_owned(), None),
            None => return None,
        };
        let talk = TalkView {
            id: new_id("tk"),
            kind,
            workspace: Some(workspace),
            from_id: from.to_owned(),
            from_label,
            to_id: to.map(str::to_owned),
            to_label: to.and_then(|t| inner.live.get(t)).map(Live::label),
            summary: truncate(&factory::first_line(summary), SUMMARY_CHARS),
            run,
            state: TalkState::Live,
            at: now_ms(),
            ended_at: None,
            hits: None,
            sources: Vec::new(),
        };
        let stored = inner
            .db
            .execute(
                "INSERT INTO talks (id, workspace, kind, from_id, from_label, to_id, to_label,
                                    summary, run, state, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'live', ?10)",
                params![
                    talk.id,
                    workspace,
                    kind_str(kind),
                    talk.from_id,
                    talk.from_label,
                    talk.to_id,
                    talk.to_label,
                    talk.summary,
                    talk.run,
                    talk.at
                ],
            )
            .and_then(|_| {
                inner.db.execute(
                    "DELETE FROM talks WHERE workspace = ?1 AND id NOT IN
                       (SELECT id FROM talks WHERE workspace = ?1
                        ORDER BY at DESC, rowid DESC LIMIT ?2)",
                    params![workspace, KEEP],
                )
            });
        if let Err(e) = stored {
            tracing::warn!("couldn't store a talk of {from}: {e}");
        }
        let id = talk.id.clone();
        self.emit(StreamEvent::Talk { talk });
        Some(id)
    }

    /// Ends talk `id`: `done` or `failed`, with a recall's hits and the
    /// mates they came from. Sent again with the same id.
    pub(super) fn end_talk(
        &self,
        inner: &Inner,
        id: &str,
        ok: bool,
        hits: Option<u32>,
        sources: Vec<String>,
    ) {
        let state = if ok {
            TalkState::Done
        } else {
            TalkState::Failed
        };
        let done = inner.db.execute(
            "UPDATE talks SET state = ?2, ended_at = ?3, hits = ?4, sources = ?5 WHERE id = ?1",
            params![
                id,
                state_str(state),
                now_ms(),
                hits,
                serde_json::to_string(&sources).unwrap_or_else(|_| "[]".into())
            ],
        );
        if let Err(e) = done {
            tracing::warn!("couldn't end talk {id}: {e}");
            return;
        }
        let sent = inner
            .db
            .query_row(
                &format!("SELECT {COLUMNS} FROM talks WHERE id = ?1"),
                [id],
                view,
            )
            .optional();
        if let Ok(Some(talk)) = sent {
            self.emit(StreamEvent::Talk { talk });
        }
    }

    /// A talk that starts and ends at once (`read_box`, `recall`): one
    /// event, already `done` or `failed`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn note_talk(
        &self,
        inner: &Inner,
        kind: TalkKind,
        from: &str,
        to: Option<&str>,
        summary: &str,
        ok: bool,
        hits: Option<u32>,
        sources: Vec<String>,
    ) {
        let Some(id) = self.start_talk(inner, kind, from, to, summary, None) else {
            return;
        };
        self.end_talk(inner, &id, ok, hits, sources);
    }

    /// Workspace `n`'s talks, newest first, at most `limit`; `mate` keeps
    /// those it asked or was asked.
    pub fn talks(&self, n: u32, mate: Option<&str>, limit: u32) -> Result<Talks> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let talks = inner
            .db
            .prepare(&format!(
                "SELECT {COLUMNS} FROM talks
                 WHERE workspace = ?1 AND (?2 IS NULL OR from_id = ?2 OR to_id = ?2)
                 ORDER BY at DESC, rowid DESC LIMIT ?3"
            ))?
            .query_map(params![n, mate, limit.clamp(1, MAX_PAGE)], view)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Talks { talks })
    }
}
