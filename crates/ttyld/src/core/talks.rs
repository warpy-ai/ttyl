//! Talk events (R4): each use of `consult`, `read_box` and `recall` is
//! stored and sent as a typed [`TalkView`] on `/v1/stream`, so panels can
//! show who asked whom what. Consult also keeps its two system lines in the
//! boxes; the others left no trace before.

use rusqlite::params;
use ttyl_api::api::{StreamEvent, TalkKind, TalkView, Talks};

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

impl Core {
    /// Records that mate `from` used `kind` on `to` (none for a recall):
    /// stores it and sends it. `summary`'s first line is kept, shortened.
    pub(super) fn note_talk(
        &self,
        inner: &Inner,
        kind: TalkKind,
        from: &str,
        to: Option<&str>,
        summary: &str,
        ok: bool,
    ) -> Option<String> {
        let asker = inner.live.get(from)?;
        let workspace = sessions::runs_in(&inner.db, &asker.rec);
        let id = new_id("tk");
        let talk = TalkView {
            id: id.clone(),
            kind,
            workspace: Some(workspace),
            from_id: from.to_owned(),
            from_label: asker.label(),
            to_id: to.map(str::to_owned),
            to_label: to.and_then(|t| inner.live.get(t)).map(Live::label),
            summary: truncate(&factory::first_line(summary), SUMMARY_CHARS),
            run: factory::current_run(inner, from),
            ok,
            at: now_ms(),
        };
        let stored = inner
            .db
            .execute(
                "INSERT INTO talks (id, workspace, kind, from_id, from_label, to_id, to_label,
                                    summary, run, ok, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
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
                    ok,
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
        self.emit(StreamEvent::Talk { talk });
        Some(id)
    }

    /// Workspace `n`'s talks, newest first, at most `limit`; `mate` keeps
    /// those it asked or was asked.
    pub fn talks(&self, n: u32, mate: Option<&str>, limit: u32) -> Result<Talks> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let talks = inner
            .db
            .prepare(
                "SELECT id, workspace, kind, from_id, from_label, to_id, to_label, summary, run,
                        ok, at
                 FROM talks
                 WHERE workspace = ?1 AND (?2 IS NULL OR from_id = ?2 OR to_id = ?2)
                 ORDER BY at DESC, rowid DESC LIMIT ?3",
            )?
            .query_map(params![n, mate, limit.clamp(1, MAX_PAGE)], |r| {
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
                    ok: r.get(9)?,
                    at: r.get(10)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Talks { talks })
    }
}
