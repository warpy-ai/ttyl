//! What a merge card says of its pull request beyond the mate's summary
//! (#733): GitHub's title, the size of the diff, the reviews' verdict, the
//! checks, and the evals grade of the work.
//!
//! The card shows the moment a mate files it. ttyld asks GitHub off the
//! caller's thread and fills the rest in when it answers, then again on
//! each watch of the pull request (core/prs.rs), so checks that were
//! running turn green or red on the card. A read that fails leaves them
//! unknown; it never holds the card up. The grade is read from
//! `crew_scores` each time the card is, so one given later shows too.

use std::collections::HashMap;

use super::prs::check_failed;
use super::*;
use crate::github::PullCheck;
use ttyl_api::api::{MergeState, MergeView, PrState, PullDetail, SetPr};

/// How long a card may sit in `merging` before GitHub's word decides it.
const MERGING_STALE_MS: i64 = 5 * 60_000;
/// How often the cards waiting on GitHub's word are looked at.
const RECONCILE_EVERY_MS: i64 = 2 * 60_000;
/// How long to leave them alone after GitHub couldn't be asked.
const RECONCILE_BACKOFF_MS: i64 = 10 * 60_000;
const RECONCILE_KEY: &str = "merge_reconcile_next";

/// What GitHub says of a merge card's pull request.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PrFacts {
    pub title: Option<String>,
    pub additions: u64,
    pub deletions: u64,
    pub files: u64,
    pub review: Option<&'static str>,
    pub ci: Option<&'static str>,
}

pub(crate) fn pr_facts(pr: &PullDetail) -> PrFacts {
    let title = pr.title.trim();
    PrFacts {
        title: (!title.is_empty()).then(|| title.to_owned()),
        additions: pr.additions,
        deletions: pr.deletions,
        files: pr.changed_files,
        review: review_state(pr),
        ci: ci_state(pr),
    }
}

/// The reviews' verdict as GitHub counts it: each reviewer's latest
/// approval or request for changes stands (a comment doesn't change it, a
/// dismissal drops it), and one request for changes outweighs approvals.
pub(crate) fn review_state(pr: &PullDetail) -> Option<&'static str> {
    let mut verdicts: HashMap<&str, &'static str> = HashMap::new();
    // The timeline is oldest first.
    for e in pr.timeline.iter().filter(|e| e.kind == "review") {
        let who = e.author.as_deref().unwrap_or_default();
        match e.state.as_deref() {
            Some("approved") => {
                verdicts.insert(who, "approved");
            }
            Some("changes_requested") => {
                verdicts.insert(who, "changes_requested");
            }
            Some("dismissed") => {
                verdicts.remove(who);
            }
            _ => {}
        }
    }
    if verdicts.values().any(|v| *v == "changes_requested") {
        Some("changes_requested")
    } else if verdicts.is_empty() {
        None
    } else {
        Some("approved")
    }
}

/// `red` when a check failed (as the watch counts one), else `pending`
/// while one runs, else `green`. `None` without checks.
pub(crate) fn ci_state(pr: &PullDetail) -> Option<&'static str> {
    if pr.checks.is_empty() {
        None
    } else if pr.checks.iter().any(check_failed) {
        Some("red")
    } else if pr.checks.iter().any(|c| c.status != "completed") {
        Some("pending")
    } else {
        Some("green")
    }
}

fn set_has_merged(set: &[SetPr]) -> bool {
    !set.is_empty() && set.iter().all(|member| member.state == PrState::Merged)
}

impl Core {
    /// Asks GitHub about `repo#number` off the caller's thread, and fills
    /// in its open merge cards when it answers. Without GitHub (sign-in
    /// off, most tests) or a runtime to run on, the cards keep what they
    /// have.
    pub(super) fn fetch_merge_facts(self: &Arc<Self>, repo: String, number: u64) {
        let Ok(github) = self.github().cloned() else {
            return;
        };
        let Ok(rt) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let core = Arc::clone(self);
        rt.spawn(async move {
            match github.pull(&repo, number).await {
                Ok(pr) => core.record_merge_facts(&pr),
                Err(e) => tracing::debug!("couldn't read {repo}#{number} for its merge card: {e}"),
            }
        });
    }

    /// Interrupted merges, open lone cards the watch no longer follows,
    /// and open groups whose last PR the watch saw merge.
    pub(super) fn unsettled_cards(&self) -> Vec<MergeView> {
        let inner = self.lock();
        let ids: Vec<String> = inner
            .db
            .prepare(
                "SELECT id FROM merges m
                 WHERE state = 'merging'
                    OR (state = 'open' AND NOT EXISTS (
                          SELECT 1 FROM mate_prs p
                          WHERE p.mate_id = m.mate_id AND p.repo = m.repo AND p.number = m.number
                            AND p.state IN ('open', 'draft')))",
            )
            .and_then(|mut stmt| {
                stmt.query_map([], |r| r.get::<_, String>(0))
                    .map(|rows| rows.filter_map(|r| r.ok()).collect())
            })
            .unwrap_or_default();
        ids.iter()
            .filter(|id| !inner.active_set_merges.contains(*id))
            .filter_map(|id| Self::merge_row(&inner, id))
            .filter(|m| {
                m.set.is_empty() || m.state == MergeState::Merging || set_has_merged(&m.set)
            })
            .collect()
    }

    /// Closes the cards GitHub already merged, and gives a `merging` card
    /// back to its owner when the merge never finished (#795). A merge the
    /// owner approved can end with nobody to record it: the request was
    /// dropped or ttyld went down between GitHub's answer and the write.
    /// Runs from the poller, so a restart settles them too.
    pub(super) async fn reconcile_merges(self: &Arc<Self>) {
        let Ok(github) = self.github().cloned() else {
            return;
        };
        // The merge ran with the owner's sign-in; without it there is
        // nothing to settle, and the anonymous quota is too small to spend.
        if !github.view().signed_in {
            return;
        }
        let now = now_ms();
        if !self.reconcile_due(now) {
            return;
        }
        'cards: for card in self.unsettled_cards() {
            let MergeView {
                id,
                repo,
                number,
                state,
                mut set,
                ..
            } = card;
            if !set.is_empty() {
                if state == MergeState::Merging {
                    for member in &mut set {
                        match github.pull_state(&member.repo, member.number, None).await {
                            PullCheck::Now { state, .. } => member.state = state,
                            PullCheck::Unknown => {
                                self.reconcile_next(now_ms() + RECONCILE_BACKOFF_MS);
                                return;
                            }
                            PullCheck::Unchanged | PullCheck::Missing => {
                                // There is no reliable group result with one member unknown.
                                continue 'cards;
                            }
                        }
                    }
                }
                if let Err(e) = self.reconcile_set_card(&id, &set) {
                    tracing::warn!("couldn't settle the set card {id}: {e}");
                }
                continue;
            }
            // Only the pull request itself: its state and merge commit.
            match github.pull_state(&repo, number, None).await {
                PullCheck::Now {
                    state, merge_sha, ..
                } => self.reconcile_state(&id, state, merge_sha, now_ms()),
                PullCheck::Unknown => {
                    // Offline or rate limited: leave the rest for later.
                    self.reconcile_next(now_ms() + RECONCILE_BACKOFF_MS);
                    return;
                }
                PullCheck::Unchanged | PullCheck::Missing => {
                    tracing::debug!("couldn't reconcile {repo}#{number}: no answer");
                }
            }
        }
    }

    /// Settles an interrupted merge or closes an open group that has merged.
    pub(super) fn reconcile_set_card(&self, id: &str, members: &[SetPr]) -> Result<()> {
        let mut inner = self.lock();
        let Some(card) = Self::merge_row(&inner, id) else {
            return Ok(());
        };
        let can_settle = match card.state {
            MergeState::Merging => true,
            MergeState::Open => set_has_merged(&card.set) && set_has_merged(members),
            _ => false,
        };
        if !can_settle
            || card.set.is_empty()
            || inner.active_set_merges.contains(id)
            || !card
                .set
                .iter()
                .map(|p| (&p.repo, p.number))
                .eq(members.iter().map(|p| (&p.repo, p.number)))
        {
            return Ok(());
        }

        let left: Vec<_> = members
            .iter()
            .filter(|p| p.state.is_live())
            .map(|p| format!("{}#{}", p.repo, p.number))
            .collect();
        let merged = members.iter().any(|p| p.state == PrState::Merged);
        let remaining_in_set = members
            .iter()
            .filter(|p| p.state != PrState::Closed)
            .count();
        let anchor_closed = members
            .iter()
            .any(|p| p.repo == card.repo && p.number == card.number && p.state == PrState::Closed);
        let (state, note) = if left.is_empty() && merged {
            ("merged", None)
        } else if left.is_empty() {
            (
                "declined",
                Some("The pull requests were closed on GitHub without merging.".into()),
            )
        } else if anchor_closed && remaining_in_set < 2 {
            (
                "declined",
                Some(format!(
                    "The card's pull request was closed. Still open: {}.",
                    left.join(", ")
                )),
            )
        } else {
            ("open", Some(format!("Still open: {}.", left.join(", "))))
        };
        let now = now_ms();
        let mut siblings = Vec::new();
        let inner = &mut *inner;
        let tx = inner.db.transaction()?;
        for p in members {
            tx.execute(
                "UPDATE mate_prs SET state = ?4 WHERE mate_id = ?1 AND repo = ?2 AND number = ?3",
                params![card.mate_id, p.repo, p.number as i64, p.state.as_str()],
            )?;
            if p.state == PrState::Merged {
                let sibling: Option<String> = tx
                    .query_row(
                        "SELECT id FROM merges WHERE repo = ?1 AND number = ?2 AND id != ?3
                       AND state IN ('open', 'merging')",
                        params![p.repo, p.number as i64, id],
                        |row| row.get(0),
                    )
                    .optional()?;
                if let Some(sibling) = sibling.filter(|id| !inner.active_set_merges.contains(id)) {
                    tx.execute(
                        "UPDATE merges SET state = 'merged', note = NULL, resolved_at = ?2, wait_green = 0
                         WHERE id = ?1",
                        params![sibling, now],
                    )?;
                    siblings.push(sibling);
                }
            }
        }
        tx.execute(
            "UPDATE merges SET state = ?2, note = ?3, resolved_at = ?4, wait_green = 0 WHERE id = ?1",
            params![id, state, note, (state != "open").then_some(now)],
        )?;
        tx.commit()?;
        for p in members.iter().filter(|p| !p.state.is_live()) {
            Self::drop_settled_tasks(
                inner,
                &card.mate_id,
                &p.repo,
                p.number,
                p.state == PrState::Merged,
            );
        }
        for id in std::iter::once(id).chain(siblings.iter().map(String::as_str)) {
            if let Some(merge) = Self::merge_row(inner, id) {
                self.emit(StreamEvent::Merge { merge });
            }
        }
        self.refresh(inner, &card.mate_id, false);
        Ok(())
    }

    /// Whether the cards are due another look at GitHub, and the next one
    /// is booked: the poller runs every few seconds, a card's pull request
    /// doesn't need that.
    fn reconcile_due(&self, now: i64) -> bool {
        let inner = self.lock();
        let next: i64 = inner
            .db
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                [RECONCILE_KEY],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        if now < next {
            return false;
        }
        drop(inner);
        self.reconcile_next(now + RECONCILE_EVERY_MS);
        true
    }

    fn reconcile_next(&self, at: i64) {
        let _ = self.lock().db.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![RECONCILE_KEY, at.to_string()],
        );
    }

    /// One card against what GitHub says of its pull request.
    #[cfg(test)]
    pub(crate) fn reconcile_card(&self, id: &str, pr: &PullDetail, now: i64) {
        self.reconcile_state(id, pr.state, pr.merge_sha.clone(), now);
    }

    pub(crate) fn reconcile_state(
        &self,
        id: &str,
        state: PrState,
        merge_sha: Option<String>,
        now: i64,
    ) {
        if state == PrState::Merged {
            // The same line the owner's merge writes, with the mate told.
            let sha = merge_sha.unwrap_or_else(|| "merged on GitHub".into());
            if let Err(e) = self.finish_merge(id, Ok(sha)) {
                tracing::warn!("couldn't close the merge card {id}: {e}");
            }
            return;
        }
        if state == PrState::Closed {
            // Closed without merging: nothing is left to merge, and the
            // card would otherwise be asked about for ever.
            let open = Self::merge_row(&self.lock(), id)
                .is_some_and(|m| matches!(m.state, MergeState::Open | MergeState::Merging));
            if open {
                if let Err(e) = self.decline_merge_closed(id) {
                    tracing::warn!("couldn't settle the closed merge card {id}: {e}");
                }
            }
            return;
        }
        let mut inner = self.lock();
        let Some(m) = Self::merge_row(&inner, id) else {
            return;
        };
        if m.state != MergeState::Merging {
            return;
        }
        let pr_name = format!("{}#{}", m.repo, m.number);
        let started: Option<i64> = inner
            .db
            .query_row(
                "SELECT MAX(at) FROM audit_log WHERE kind = 'merge_approved' AND detail = ?1",
                [&pr_name],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        if started.is_some_and(|at| now - at < MERGING_STALE_MS) {
            return;
        }
        let _ = inner.db.execute(
            "UPDATE merges SET state = 'open', note = ?2 WHERE id = ?1 AND state = 'merging'",
            params![
                id,
                "The merge didn't finish and GitHub hasn't merged it. Try again."
            ],
        );
        Self::audit(
            &inner,
            "merge_failed",
            Some(&m.mate_id),
            &format!("{pr_name}: the merge never finished"),
        );
        if let Some(out) = Self::merge_row(&inner, id) {
            self.emit(StreamEvent::Merge { merge: out });
        }
        self.refresh(&mut inner, &m.mate_id.clone(), false);
    }

    /// Keeps what GitHub said of a pull request on its open merge cards,
    /// and shows the owner each card that changed.
    pub(crate) fn record_merge_facts(&self, pr: &PullDetail) {
        let f = pr_facts(pr);
        let inner = self.lock();
        let ids: Vec<String> = inner
            .db
            .prepare(
                "SELECT id FROM merges
                 WHERE repo = ?1 AND number = ?2 AND state IN ('open', 'merging')",
            )
            .and_then(|mut stmt| {
                stmt.query_map(params![pr.repo, pr.number as i64], |r| {
                    r.get::<_, String>(0)
                })
                .map(|rows| rows.filter_map(|r| r.ok()).collect())
            })
            .unwrap_or_default();
        let closes = super::crew_tasks::closing_issues(&pr.body)
            .iter()
            .map(u64::to_string)
            .collect::<Vec<_>>()
            .join(",");
        for id in ids {
            let _ = inner.db.execute(
                "UPDATE merges SET closes = ?2 WHERE id = ?1 AND closes IS NOT ?2",
                params![id, closes],
            );
            let changed = inner
                .db
                .execute(
                    "UPDATE merges SET title = ?2, additions = ?3, deletions = ?4, files = ?5,
                       review_state = ?6, ci_state = ?7
                     WHERE id = ?1
                       AND (title IS NOT ?2 OR additions IS NOT ?3 OR deletions IS NOT ?4
                            OR files IS NOT ?5 OR review_state IS NOT ?6 OR ci_state IS NOT ?7)",
                    params![
                        id,
                        f.title,
                        f.additions as i64,
                        f.deletions as i64,
                        f.files as i64,
                        f.review,
                        f.ci
                    ],
                )
                .unwrap_or(0);
            if changed > 0 {
                if let Some(m) = Self::merge_row(&inner, &id) {
                    self.emit(StreamEvent::Merge { merge: m });
                }
            }
        }
    }

    /// The newest evals grade of the card's work in its mate's workspace,
    /// over 5. The evals mate names what it grades; a card's work goes by
    /// its run, `pr:{number}` (the store's own example) or
    /// `{owner/name}#{number}`.
    pub(super) fn fill_score(inner: &Inner, m: &mut MergeView) {
        let found: Option<(i64, String)> = inner
            .db
            .query_row(
                "SELECT score, scorer FROM crew_scores
                 WHERE workspace = (SELECT workspace FROM mates WHERE id = ?1)
                   AND subject IN (?2, ?3, ?4)
                 ORDER BY at DESC LIMIT 1",
                params![
                    m.mate_id,
                    m.run,
                    format!("pr:{}", m.number),
                    format!("{}#{}", m.repo, m.number)
                ],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .ok()
            .flatten();
        if let Some((score, scorer)) = found {
            m.score = Some(score as f64 / 5.0);
            m.scorer = Some(scorer);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ttyl_api::api::{PrState, PullCheckRun, PullEvent};

    fn pr(checks: Vec<PullCheckRun>, timeline: Vec<PullEvent>) -> PullDetail {
        PullDetail {
            repo: "o/r".into(),
            number: 7,
            url: "https://github.com/o/r/pull/7".into(),
            title: "  Faster cold start  ".into(),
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
            additions: 212,
            deletions: 40,
            changed_files: 6,
            commits: 1,
            mergeable: Some(true),
            mergeable_state: Some("clean".into()),
            checks,
            files: vec![],
            timeline,
            can_act: true,
        }
    }

    fn check(status: &str, conclusion: Option<&str>) -> PullCheckRun {
        PullCheckRun {
            name: "ci".into(),
            status: status.into(),
            conclusion: conclusion.map(Into::into),
            url: None,
        }
    }

    fn review(who: &str, state: &str) -> PullEvent {
        PullEvent {
            kind: "review".into(),
            author: Some(who.into()),
            state: Some(state.into()),
            ..Default::default()
        }
    }

    #[test]
    fn facts_carry_the_title_and_the_size_of_the_diff() {
        let f = pr_facts(&pr(vec![], vec![]));
        assert_eq!(f.title.as_deref(), Some("Faster cold start"));
        assert_eq!((f.additions, f.deletions, f.files), (212, 40, 6));
        assert_eq!((f.review, f.ci), (None, None));
        let mut blank = pr(vec![], vec![]);
        blank.title = " ".into();
        assert_eq!(pr_facts(&blank).title, None);
    }

    #[test]
    fn ci_is_red_on_any_failure_then_pending_while_one_runs() {
        let ci = |checks| ci_state(&pr(checks, vec![]));
        assert_eq!(ci(vec![]), None);
        assert_eq!(ci(vec![check("completed", Some("success"))]), Some("green"));
        assert_eq!(
            ci(vec![
                check("completed", Some("success")),
                check("completed", Some("skipped")),
                check("completed", Some("neutral")),
            ]),
            Some("green")
        );
        assert_eq!(
            ci(vec![
                check("completed", Some("success")),
                check("in_progress", None)
            ]),
            Some("pending")
        );
        assert_eq!(ci(vec![check("queued", None)]), Some("pending"));
        for bad in ["failure", "timed_out", "action_required", "cancelled"] {
            assert_eq!(
                ci(vec![
                    check("in_progress", None),
                    check("completed", Some(bad))
                ]),
                Some("red"),
                "{bad}"
            );
        }
    }

    #[test]
    fn each_reviewers_latest_verdict_counts_and_changes_outweigh_approvals() {
        let verdict = |timeline| review_state(&pr(vec![], timeline));
        assert_eq!(verdict(vec![]), None);
        assert_eq!(verdict(vec![review("a", "commented")]), None);
        assert_eq!(verdict(vec![review("a", "approved")]), Some("approved"));
        // A comment after an approval keeps it.
        assert_eq!(
            verdict(vec![review("a", "approved"), review("a", "commented")]),
            Some("approved")
        );
        // A newer approval from the same reviewer replaces their request.
        assert_eq!(
            verdict(vec![
                review("a", "changes_requested"),
                review("a", "approved")
            ]),
            Some("approved")
        );
        // One reviewer still asking for changes outweighs another's approval.
        assert_eq!(
            verdict(vec![
                review("a", "changes_requested"),
                review("b", "approved")
            ]),
            Some("changes_requested")
        );
        // A dismissed review drops that reviewer's verdict.
        assert_eq!(
            verdict(vec![review("a", "approved"), review("a", "dismissed")]),
            None
        );
        // Comments and line comments aren't reviews.
        let mut line = review("a", "changes_requested");
        line.kind = "line".into();
        assert_eq!(verdict(vec![line]), None);
    }
}
