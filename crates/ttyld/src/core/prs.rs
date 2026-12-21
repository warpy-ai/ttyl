//! Pull requests a mate links (docs/SPEC.md, "Pull requests"). When a
//! mate's reply or `request_merge` names a GitHub pull request, ttyld
//! remembers it and asks GitHub about it every couple of minutes. Once the
//! last one it is waiting on merges and the mate is idle, the mate settles
//! on its own: its replies are marked read, it leaves Later, and a line in
//! its box says why.
//!
//! While the owner is signed in to GitHub, ttyld also watches each open one
//! and wakes its mate when checks fail, it conflicts with its base, or a
//! review or comment arrives. Comments alone wake it at most three times in
//! a row, so a mate commenting on its own PR can't loop.

use super::*;
use crate::github::PullCheck;
use serde::{Deserialize, Serialize};
use ttyl_api::api::{PrLink, PrState, PullCheckRun, PullDetail};

/// The most pull requests remembered per mate; the oldest go first.
const MAX_PRS_PER_MATE: usize = 10;
/// How often a pull request is asked about, signed in to GitHub or not
/// (unauthenticated asks share 60 an hour).
const CHECK_SIGNED_IN_MS: i64 = 2 * 60_000;
const CHECK_ANONYMOUS_MS: i64 = 5 * 60_000;
/// How often an open pull request is watched for checks and reviews
/// (signed in only: a watch is several GitHub requests).
const WATCH_MS: i64 = 2 * 60_000;
/// Comment-only wakes in a row before comments stop waking the mate.
const MAX_QUIET_WAKES: u32 = 3;
/// The most of a review or comment quoted in a wake.
const MAX_QUOTE: usize = 400;

/// What a watch saw last of a pull request.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Watch {
    sha: String,
    /// Failing check names on `sha`, sorted.
    failing: Vec<String>,
    dirty: bool,
    /// How many reviews and comments (including line comments) it had.
    reviews: usize,
    comments: usize,
    /// Comment-only wakes in a row.
    #[serde(default)]
    quiet: u32,
    /// The branch it merges from, which ties a set of pull requests
    /// across repositories together (core/pr_sets.rs).
    #[serde(default)]
    head: String,
    /// Some check on `sha` hasn't finished.
    #[serde(default)]
    pending: bool,
}

impl Watch {
    pub(super) fn head(&self) -> &str {
        &self.head
    }

    /// No failing or running checks and no conflicts.
    pub(super) fn green(&self) -> bool {
        self.failing.is_empty() && !self.pending && !self.dirty
    }
}

fn quote(text: &str) -> String {
    let t = text.trim().replace('\n', " ");
    if t.chars().count() <= MAX_QUOTE {
        return t;
    }
    let cut: String = t.chars().take(MAX_QUOTE).collect();
    format!("{cut}…")
}

/// A check that failed, for the watch and the merge card's CI state.
pub(super) fn check_failed(c: &PullCheckRun) -> bool {
    matches!(
        c.conclusion.as_deref(),
        Some("failure" | "timed_out" | "action_required" | "cancelled")
    )
}

/// What changed since the last watch, as lines for the mate, and the new
/// watch to keep. The first look only records: a mate is woken by news.
pub(crate) fn watch_news(prev: Option<&Watch>, pr: &PullDetail) -> (Watch, Vec<String>) {
    let failing = {
        let mut f: Vec<String> = pr
            .checks
            .iter()
            .filter(|c| check_failed(c))
            .map(|c| c.name.clone())
            .collect();
        f.sort();
        f.dedup();
        f
    };
    let reviews: Vec<_> = pr.timeline.iter().filter(|e| e.kind == "review").collect();
    let comments: Vec<_> = pr.timeline.iter().filter(|e| e.kind != "review").collect();
    let mut next = Watch {
        sha: pr.head_sha.clone(),
        failing: failing.clone(),
        dirty: pr.mergeable_state.as_deref() == Some("dirty"),
        reviews: reviews.len(),
        comments: comments.len(),
        quiet: prev.map_or(0, |p| p.quiet),
        head: pr.head.clone(),
        pending: pr.checks.iter().any(|c| c.status != "completed"),
    };
    let Some(prev) = prev else {
        return (next, Vec::new());
    };
    let mut news = Vec::new();
    if !failing.is_empty() && (failing != prev.failing || next.sha != prev.sha) {
        let names: Vec<String> = failing.iter().map(|n| format!("`{n}`")).collect();
        news.push(format!(
            "Checks failing on `{}`: {}.",
            pr.head,
            names.join(", ")
        ));
    }
    if next.dirty && !prev.dirty {
        news.push(format!("It now conflicts with `{}`.", pr.base));
    }
    for r in reviews.iter().skip(prev.reviews) {
        let who = r.author.as_deref().unwrap_or("someone");
        let verdict = match r.state.as_deref() {
            Some("approved") => "approved it",
            Some("changes_requested") => "asked for changes",
            _ => "reviewed it",
        };
        let body = if r.body.trim().is_empty() {
            String::new()
        } else {
            format!(": \"{}\"", quote(&r.body))
        };
        news.push(format!("{who} {verdict}{body}"));
    }
    let loud = !news.is_empty();
    let new_comments: Vec<_> = comments.iter().skip(prev.comments).collect();
    if !new_comments.is_empty() && (loud || prev.quiet < MAX_QUIET_WAKES) {
        for c in new_comments {
            let who = c.author.as_deref().unwrap_or("someone");
            let at = match (&c.path, c.line) {
                (Some(p), Some(l)) => format!(" on `{p}:{l}`"),
                (Some(p), None) => format!(" on `{p}`"),
                _ => String::new(),
            };
            news.push(format!("{who} commented{at}: \"{}\"", quote(&c.body)));
        }
        next.quiet = if loud { 0 } else { prev.quiet + 1 };
    } else if loud {
        next.quiet = 0;
    }
    (next, news)
}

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
        self.reconcile_merges().await;
        if github.view().signed_in {
            for (mate_id, repo, number, prev) in self.prs_to_watch(now_ms()) {
                if let Ok(pr) = github.pull(&repo, number).await {
                    self.record_watch(&mate_id, &pr, prev.as_ref());
                    // Its merge card's checks and reviews stay current.
                    self.record_merge_facts(&pr);
                }
            }
            self.merge_waiting().await;
        }
    }

    /// Open pull requests of open mates that are due a watch, with what
    /// the last one saw.
    fn prs_to_watch(&self, now: i64) -> Vec<(String, String, u64, Option<Watch>)> {
        let inner = self.lock();
        let Ok(mut stmt) = inner.db.prepare(
            "SELECT p.mate_id, p.repo, p.number, p.watch
             FROM mate_prs p JOIN mates m ON m.id = p.mate_id
             WHERE m.closed_at IS NULL AND p.state IN ('open', 'draft')
               AND (p.watched_at IS NULL OR p.watched_at <= ?1)",
        ) else {
            return Vec::new();
        };
        stmt.query_map([now - WATCH_MS], |r| {
            let watch: Option<String> = r.get(3)?;
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)? as u64,
                watch.and_then(|w| serde_json::from_str(&w).ok()),
            ))
        })
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
    }

    /// Keeps what the watch saw, and wakes the mate with any news.
    pub(super) fn record_watch(&self, mate_id: &str, pr: &PullDetail, prev: Option<&Watch>) {
        let (next, news) = watch_news(prev, pr);
        let mut inner = self.lock();
        if prev.is_some_and(|p| p.failing != next.failing || p.pending != next.pending) {
            let state = if !next.failing.is_empty() {
                format!("failing: {}", next.failing.join(", "))
            } else if next.pending {
                "running".to_string()
            } else {
                "passing".to_string()
            };
            crew_events::record_for(
                &inner.db,
                mate_id,
                "ci",
                None,
                &format!("{}#{} {state}", pr.repo, pr.number),
            );
        }
        let _ = inner.db.execute(
            "UPDATE mate_prs SET watch = ?4, watched_at = ?5
             WHERE mate_id = ?1 AND repo = ?2 AND number = ?3",
            params![
                mate_id,
                pr.repo,
                pr.number as i64,
                serde_json::to_string(&next).unwrap_or_default(),
                now_ms()
            ],
        );
        if news.is_empty() || inner.live.get(mate_id).is_none_or(|l| l.closing) {
            return;
        }
        let mut text = format!("News on {}#{} ({}):", pr.repo, pr.number, pr.title);
        for line in &news {
            text.push_str("\n- ");
            text.push_str(line);
        }
        text.push_str("\n\nLook into it. Fix what needs fixing on the branch, or say why not.");
        Self::audit(
            &inner,
            "pr_watch_wake",
            Some(mate_id),
            &format!("{}#{}", pr.repo, pr.number),
        );
        if let Err(e) = self.deliver_from(&mut inner, mate_id, "GitHub", &text) {
            tracing::warn!(
                "couldn't wake {mate_id} about {}#{}: {e}",
                pr.repo,
                pr.number
            );
        }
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
            PullCheck::Now {
                state, title, etag, ..
            } => {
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
                if state == PrState::Merged {
                    Self::drop_settled_tasks(&inner, mate_id, repo, number, true);
                }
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
    use super::{pr_urls, watch_news, MAX_QUIET_WAKES};
    use ttyl_api::api::{PrState, PullCheckRun, PullDetail, PullEvent};

    fn pr() -> PullDetail {
        PullDetail {
            repo: "o/r".into(),
            number: 7,
            url: String::new(),
            title: "t".into(),
            body: String::new(),
            body_html: None,
            state: PrState::Open,
            author: None,
            head: "feat".into(),
            base: "main".into(),
            head_sha: "a".into(),
            merge_sha: None,
            created_at: None,
            updated_at: None,
            additions: 0,
            deletions: 0,
            changed_files: 0,
            commits: 1,
            mergeable: Some(true),
            mergeable_state: Some("clean".into()),
            checks: vec![PullCheckRun {
                name: "test".into(),
                status: "in_progress".into(),
                conclusion: None,
                url: None,
            }],
            files: vec![],
            timeline: vec![],
            can_act: true,
        }
    }

    fn event(kind: &str, who: &str, body: &str, state: Option<&str>) -> PullEvent {
        PullEvent {
            kind: kind.into(),
            author: Some(who.into()),
            body: body.into(),
            state: state.map(str::to_owned),
            ..Default::default()
        }
    }

    #[test]
    fn a_watch_wakes_on_failures_conflicts_and_reviews() {
        let mut p = pr();
        let (w0, news) = watch_news(None, &p);
        assert!(news.is_empty(), "the first look only records");

        p.checks[0].status = "completed".into();
        p.checks[0].conclusion = Some("failure".into());
        p.mergeable_state = Some("dirty".into());
        p.timeline.push(event(
            "review",
            "rev",
            "Fix the test",
            Some("changes_requested"),
        ));
        let (w1, news) = watch_news(Some(&w0), &p);
        assert_eq!(
            news,
            [
                "Checks failing on `feat`: `test`.",
                "It now conflicts with `main`.",
                "rev asked for changes: \"Fix the test\""
            ]
        );
        // Nothing new: no wake, even though checks still fail.
        let (w2, news) = watch_news(Some(&w1), &p);
        assert!(news.is_empty());
        // A new push that fails again wakes again.
        p.head_sha = "b".into();
        let (_, news) = watch_news(Some(&w2), &p);
        assert_eq!(news, ["Checks failing on `feat`: `test`."]);
    }

    #[test]
    fn comments_alone_wake_a_few_times_in_a_row() {
        let mut p = pr();
        let (mut w, _) = watch_news(None, &p);
        for i in 0..MAX_QUIET_WAKES {
            p.timeline
                .push(event("comment", "me", &format!("note {i}"), None));
            let (next, news) = watch_news(Some(&w), &p);
            assert_eq!(news.len(), 1);
            w = next;
        }
        p.timeline.push(event("line", "me", "again", None));
        let (next, news) = watch_news(Some(&w), &p);
        assert!(
            news.is_empty(),
            "comments stop waking after {MAX_QUIET_WAKES}"
        );
        // A review wakes it, with the comments that came with it, and
        // resets the count.
        p.timeline
            .push(event("review", "rev", "", Some("approved")));
        p.timeline.push(PullEvent {
            path: Some("a.rs".into()),
            line: Some(3),
            ..event("line", "rev", "nit", None)
        });
        let (next, news) = watch_news(Some(&next), &p);
        assert_eq!(
            news,
            ["rev approved it", "rev commented on `a.rs:3`: \"nit\""]
        );
        assert_eq!(next.quiet, 0);
    }

    #[test]
    fn finds_pull_request_links_in_a_reply() {
        let text = "Opened https://github.com/warpy-ai/ttyl/pull/76. Also see \
                    (https://github.com/warpy-ai/ttyl/pull/12/files) and again \
                    https://github.com/warpy-ai/ttyl/pull/76, not \
                    https://github.com/warpy-ai/ttyl/issues/3 or gitlab.com/a/b/pull/1.";
        assert_eq!(
            pr_urls(text),
            vec![
                ("warpy-ai/ttyl".to_owned(), 76),
                ("warpy-ai/ttyl".to_owned(), 12)
            ]
        );
        assert!(pr_urls("no links here").is_empty());
    }
}
