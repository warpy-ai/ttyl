//! Pull requests a mate links (docs/SPEC.md, "Pull requests"). When a
//! mate's reply or `request_merge` names a GitHub pull request, ttyld
//! remembers it and asks GitHub about it every couple of minutes. Once the
//! last one it is waiting on merges and the mate is idle, the mate settles
//! on its own: its replies are marked read, it leaves Later, and a line in
//! its box says why.

use super::*;
use crate::github::PullCheck;
use ttyl_api::api::{PrLink, PrState};

/// The most pull requests remembered per mate; the oldest go first.
const MAX_PRS_PER_MATE: usize = 10;
/// How often a pull request is asked about, signed in to GitHub or not
/// (unauthenticated asks share 60 an hour).
const CHECK_SIGNED_IN_MS: i64 = 2 * 60_000;
const CHECK_ANONYMOUS_MS: i64 = 5 * 60_000;

/// GitHub pull request links in a mate's text, in order, without repeats.
pub(super) fn pr_urls(text: &str) -> Vec<(String, u64)> {
    let mut out: Vec<(String, u64)> = Vec::new();
    for (i, _) in text.match_indices("github.com/") {
        let start = text[..i]
            .rfind(|c: char| c.is_whitespace() || "(<[\"'`".contains(c))
            .map_or(0, |p| p + 1);
        let end = text[i..]
            .find(|c: char| c.is_whitespace() || ")>]\"'`,;".contains(c))
            .map_or(text.len(), |p| i + p);
        let raw = text[start..end].trim_end_matches(['.', ':', '!', '?']);
        if let Some(pr) = super::factory::parse_pr(raw) {
            if !out.contains(&pr) {
                out.push(pr);
            }
        }
    }
    out
}

impl Core {
    /// Remembers pull requests a mate named. A known one keeps its state.
    pub(super) fn link_prs(inner: &mut Inner, mate_id: &str, prs: &[(String, u64)]) {
        if prs.is_empty() {
            return;
        }
        let now = now_ms();
        for (repo, number) in prs {
            let _ = inner.db.execute(
                "INSERT OR IGNORE INTO mate_prs (mate_id, repo, number, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![mate_id, repo, *number as i64, now],
            );
        }
        let _ = inner.db.execute(
            "DELETE FROM mate_prs WHERE mate_id = ?1 AND rowid NOT IN
               (SELECT rowid FROM mate_prs WHERE mate_id = ?1
                ORDER BY created_at DESC, rowid DESC LIMIT ?2)",
            params![mate_id, MAX_PRS_PER_MATE as i64],
        );
    }

    /// A mate's pull requests, oldest first, for its view.
    pub(super) fn prs_of(inner: &Inner, mate_id: &str) -> Vec<PrLink> {
        let Ok(mut stmt) = inner.db.prepare_cached(
            "SELECT repo, number, state, title FROM mate_prs WHERE mate_id = ?1
             ORDER BY created_at, rowid",
        ) else {
            return Vec::new();
        };
        stmt.query_map([mate_id], |r| {
            let repo: String = r.get(0)?;
            let number: i64 = r.get(1)?;
            let state: String = r.get(2)?;
            Ok(PrLink {
                url: format!("https://github.com/{repo}/pull/{number}"),
                repo,
                number: number as u64,
                state: PrState::parse(&state),
                title: r.get(3)?,
            })
        })
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
    }

    /// Open pull requests of open mates that are due a check.
    fn prs_due(&self, now: i64, every: i64) -> Vec<(String, String, u64, Option<String>, bool)> {
        let inner = self.lock();
        let Ok(mut stmt) = inner.db.prepare(
            "SELECT p.mate_id, p.repo, p.number, p.etag, p.checked_at IS NULL
             FROM mate_prs p JOIN mates m ON m.id = p.mate_id
             WHERE m.closed_at IS NULL AND p.state IN ('open', 'draft')
               AND (p.checked_at IS NULL OR p.checked_at <= ?1)",
        ) else {
            return Vec::new();
        };
        stmt.query_map([now - every], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)? as u64,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, bool>(4)?,
            ))
        })
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
    }

    /// One round: ask GitHub about every pull request that is due, then
    /// settle the mates whose work merged. Runs from the poller in lib.rs.
    pub async fn check_prs(self: &Arc<Self>) {
        let Ok(github) = self.github().cloned() else {
            return;
        };
        let now = now_ms();
        let every = if github.view().signed_in {
            CHECK_SIGNED_IN_MS
        } else {
            CHECK_ANONYMOUS_MS
        };
        for (mate_id, repo, number, etag, first) in self.prs_due(now, every) {
            let check = github.pull_state(&repo, number, etag.as_deref()).await;
            self.record_pr(&mate_id, &repo, number, check, first);
        }
        self.settle_merged();
    }

    /// Stores what GitHub said. A pull request that had already merged
    /// when the mate first named it doesn't settle anything: the mate was
    /// pointing at old work, not finishing its own.
    pub(super) fn record_pr(
        &self,
        mate_id: &str,
        repo: &str,
        number: u64,
        check: PullCheck,
        first: bool,
    ) {
        let mut inner = self.lock();
        let now = now_ms();
        let n = number as i64;
        let changed = match check {
            PullCheck::Now { state, title, etag } => {
                let before: Option<(String, Option<String>)> = inner
                    .db
                    .query_row(
                        "SELECT state, title FROM mate_prs
                         WHERE mate_id = ?1 AND repo = ?2 AND number = ?3",
                        params![mate_id, repo, n],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .ok()
                    .flatten();
                let already_done = first && !state.is_live();
                let _ = inner.db.execute(
                    "UPDATE mate_prs SET state = ?4, title = ?5, etag = ?6, checked_at = ?7,
                       settled = MAX(settled, ?8)
                     WHERE mate_id = ?1 AND repo = ?2 AND number = ?3",
                    params![
                        mate_id,
                        repo,
                        n,
                        state.as_str(),
                        title,
                        etag,
                        now,
                        already_done as i64
                    ],
                );
                before != Some((state.as_str().to_owned(), title))
            }
            PullCheck::Unchanged | PullCheck::Missing | PullCheck::Unknown => {
                let _ = inner.db.execute(
                    "UPDATE mate_prs SET checked_at = ?4
                     WHERE mate_id = ?1 AND repo = ?2 AND number = ?3",
                    params![mate_id, repo, n, now],
                );
                false
            }
        };
        if changed {
            self.refresh(&mut inner, mate_id, true);
        }
    }

    /// Settles every idle mate with a newly merged pull request and none
    /// still open.
    pub(super) fn settle_merged(&self) {
        let mut inner = self.lock();
        let ids: Vec<String> = {
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT DISTINCT mate_id FROM mate_prs p
                 WHERE state = 'merged' AND settled = 0
                   AND NOT EXISTS (SELECT 1 FROM mate_prs q WHERE q.mate_id = p.mate_id
                                   AND q.state IN ('open', 'draft'))",
            ) else {
                return;
            };
            stmt.query_map([], |r| r.get(0))
                .map(|rows| rows.filter_map(|r| r.ok()).collect())
                .unwrap_or_default()
        };
        for id in ids {
            let idle = inner
                .live
                .get(&id)
                .is_some_and(|l| !l.closing && l.derived.status == Status::Waiting);
            if idle {
                self.settle_for_merge(&mut inner, &id);
            }
        }
    }

    fn settle_for_merge(&self, inner: &mut Inner, id: &str) {
        let merged: Vec<String> = {
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT repo, number FROM mate_prs
                 WHERE mate_id = ?1 AND state = 'merged' AND settled = 0
                 ORDER BY created_at, rowid",
            ) else {
                return;
            };
            stmt.query_map([id], |r| {
                Ok(format!(
                    "{}#{}",
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?
                ))
            })
            .map(|rows| rows.filter_map(|r| r.ok()).collect())
            .unwrap_or_default()
        };
        if merged.is_empty() {
            return;
        }
        let _ = inner.db.execute(
            "UPDATE mate_prs SET settled = 1 WHERE mate_id = ?1 AND state = 'merged'",
            [id],
        );
        let _ = inner.db.execute(
            "UPDATE messages SET read = 1 WHERE mate_id = ?1 AND read = 0",
            [id],
        );
        if inner
            .live
            .get(id)
            .is_some_and(|l| l.inbox.later_until.is_some())
        {
            let _ = self.set_later(inner, id, ttyl_api::api::Later::Off);
        }
        if let Some(l) = inner.live.get_mut(id) {
            l.inbox.back = false;
        }
        let what = match merged.as_slice() {
            [one] => format!("{one} merged"),
            many => format!("{} merged", many.join(", ")),
        };
        let note = format!("{what}, so this mate is settled.");
        Self::audit(inner, "mate_settled_by_merge", Some(id), &merged.join(","));
        if let Ok(msg) = insert_message(
            inner,
            id,
            Role::System,
            EventKind::Chat,
            &note,
            None,
            None,
            None,
        ) {
            self.emit(StreamEvent::Message { message: msg });
        }
        self.refresh(inner, id, true);
    }
}

#[cfg(test)]
mod tests {
    use super::pr_urls;

    #[test]
    fn finds_pull_request_links_in_a_reply() {
        let text = "Opened https://github.com/warpy-ai/clippy/pull/76. Also see \
                    (https://github.com/warpy-ai/clippy/pull/12/files) and again \
                    https://github.com/warpy-ai/clippy/pull/76, not \
                    https://github.com/warpy-ai/clippy/issues/3 or gitlab.com/a/b/pull/1.";
        assert_eq!(
            pr_urls(text),
            vec![
                ("warpy-ai/clippy".to_owned(), 76),
                ("warpy-ai/clippy".to_owned(), 12)
            ]
        );
        assert!(pr_urls("no links here").is_empty());
    }
}
