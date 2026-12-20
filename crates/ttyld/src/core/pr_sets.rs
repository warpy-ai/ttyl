//! Sets of pull requests (docs/SPEC.md, "Sets"). A mate working across
//! several repositories cuts one branch in all of them (core/set.rs) and
//! opens a pull request in each repository it changed. Those pull requests
//! share a head branch, so a merge card for any one of them shows all of
//! them and merges them together, in the order the mate opened them.
//!
//! When only some are green the owner decides: merge the green ones now,
//! wait until every one is green (ttyld merges them then, from the poller),
//! or merge them all anyway. Merging stops at the first one GitHub refuses.

use super::factory::{current_run, merge_state_str};
use super::prs::Watch;
use super::*;
use ttyl_api::api::{MergeMethod, MergeScope, MergeState, MergeView, PrState, SetPr};

/// What `begin_set_merge` decided.
enum Plan {
    /// The card now waits for every pull request to go green.
    Waiting(Box<MergeView>),
    /// Merge these, in order, with this profile's GitHub sign-in.
    Merge {
        profile: String,
        targets: Vec<(String, u64)>,
    },
}

struct ActiveMerge<'a> {
    core: &'a Core,
    id: &'a str,
}

impl Drop for ActiveMerge<'_> {
    fn drop(&mut self) {
        self.core.lock().active_set_merges.remove(self.id);
    }
}

/// A linked pull request as `members` reads it: repo, number, state,
/// title and the last watch.
pub(super) type Linked = (String, u64, PrState, Option<String>, Option<Watch>);

fn pr_name(repo: &str, number: u64) -> String {
    format!("{repo}#{number}")
}

fn live(p: &SetPr) -> bool {
    p.state.is_live()
}

fn green(p: &SetPr) -> bool {
    p.green == Some(true)
}

/// The set a mate's pull request belongs to: its other linked pull
/// requests from the same head branch, oldest first. Closed ones are left
/// out. Empty when there is no other.
pub(super) fn members(rows: &[Linked], repo: &str, number: u64) -> Vec<SetPr> {
    let Some(head) = rows
        .iter()
        .find(|r| r.0 == repo && r.1 == number)
        .and_then(|r| r.4.as_ref())
        .map(|w| w.head())
        .filter(|h| !h.is_empty())
    else {
        return Vec::new();
    };
    let set: Vec<SetPr> = rows
        .iter()
        .filter(|r| r.2 != PrState::Closed && r.4.as_ref().is_some_and(|w| w.head() == head))
        .map(|(repo, number, state, title, watch)| SetPr {
            url: format!("https://github.com/{repo}/pull/{number}"),
            repo: repo.clone(),
            number: *number,
            title: title.clone(),
            state: *state,
            green: match state {
                PrState::Draft => Some(false),
                PrState::Open => watch.as_ref().map(Watch::green),
                _ => None,
            },
        })
        .collect();
    if set.len() < 2 {
        return Vec::new();
    }
    set
}

impl Core {
    /// Fills in a merge card's set and whether it is waiting for green.
    pub(super) fn fill_set(inner: &Inner, m: &mut MergeView) {
        m.waiting = inner
            .db
            .query_row(
                "SELECT wait_green FROM merges WHERE id = ?1",
                [&m.id],
                |r| r.get::<_, i64>(0),
            )
            .is_ok_and(|w| w != 0);
        let rows: Vec<Linked> = inner
            .db
            .prepare_cached(
                "SELECT repo, number, state, title, watch FROM mate_prs
                 WHERE mate_id = ?1 ORDER BY created_at, rowid",
            )
            .and_then(|mut stmt| {
                stmt.query_map([&m.mate_id], |r| {
                    let state: String = r.get(2)?;
                    let watch: Option<String> = r.get(4)?;
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)? as u64,
                        PrState::parse(&state),
                        r.get::<_, Option<String>>(3)?,
                        watch.and_then(|w| serde_json::from_str(&w).ok()),
                    ))
                })
                .map(|rows| rows.filter_map(|r| r.ok()).collect())
            })
            .unwrap_or_default();
        m.set = members(&rows, &m.repo, m.number);
    }

    /// The owner said merge, with `method`. A lone pull request merges as
    /// before; a set merges by `scope` (see the module comment).
    pub async fn merge_card(
        self: &Arc<Self>,
        id: &str,
        scope: Option<MergeScope>,
        method: MergeMethod,
    ) -> Result<MergeView> {
        let lone = {
            let inner = self.lock();
            Self::merge_row(&inner, id)
                .ok_or_else(|| CoreError::NotFound(format!("no merge request `{id}`")))?
                .set
                .is_empty()
        };
        if lone {
            let (profile, repo, number) = self.begin_merge(id)?;
            let result = self.github_merge(&profile, &repo, number, method).await;
            return self.finish_merge(id, result);
        }
        if !self.lock().active_set_merges.insert(id.to_owned()) {
            return Err(CoreError::Conflict("this set is already merging".into()));
        }
        let _active = ActiveMerge { core: self, id };
        let (profile, targets) = match self.begin_set_merge(id, scope, method)? {
            Plan::Waiting(view) => return Ok(*view),
            Plan::Merge { profile, targets } => (profile, targets),
        };
        let mut merged = Vec::new();
        let mut failed = None;
        for (i, (repo, number)) in targets.iter().enumerate() {
            match self.github_merge(&profile, repo, *number, method).await {
                Ok(sha) => {
                    self.member_merged(id, repo, *number, &sha);
                    merged.push(pr_name(repo, *number));
                }
                Err(why) => {
                    let untried = targets[i + 1..]
                        .iter()
                        .map(|(r, n)| pr_name(r, *n))
                        .collect();
                    failed = Some((pr_name(repo, *number), why, untried));
                    break;
                }
            }
        }
        self.finish_set_merge(id, &merged, failed)
    }

    async fn github_merge(
        &self,
        profile: &str,
        repo: &str,
        number: u64,
        method: MergeMethod,
    ) -> std::result::Result<String, String> {
        match self.integrations() {
            Ok(i) => i
                .github_merge(profile, repo, number, method)
                .await
                .map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn begin_set_merge(
        &self,
        id: &str,
        scope: Option<MergeScope>,
        method: MergeMethod,
    ) -> Result<Plan> {
        let mut inner = self.lock();
        let m = Self::merge_row(&inner, id)
            .ok_or_else(|| CoreError::NotFound(format!("no merge request `{id}`")))?;
        if m.state != MergeState::Open {
            return Err(CoreError::Conflict(format!(
                "{}#{} is already {}",
                m.repo,
                m.number,
                merge_state_str(m.state)
            )));
        }
        let open: Vec<&SetPr> = m.set.iter().filter(|p| live(p)).collect();
        if open.is_empty() {
            return Err(CoreError::Conflict(
                "every pull request in this set is already merged".into(),
            ));
        }
        let all_green = open.iter().all(|p| green(p));
        let targets: Vec<&SetPr> = match scope {
            None | Some(MergeScope::Wait) if all_green => open,
            None => {
                return Err(CoreError::Conflict(
                    "only some pull requests in this set are green: merge the green ones, \
                     wait until all are green, or merge them all anyway"
                        .into(),
                ))
            }
            Some(MergeScope::Wait) => {
                inner.db.execute(
                    "UPDATE merges SET wait_green = 1, merge_method = ?2, note = NULL WHERE id = ?1",
                    rusqlite::params![id, method.as_str()],
                )?;
                Self::audit(
                    &inner,
                    "merge_wait_green",
                    Some(&m.mate_id),
                    &pr_name(&m.repo, m.number),
                );
                let view = Self::merge_row(&inner, id).expect("merge row");
                self.emit(StreamEvent::Merge {
                    merge: view.clone(),
                });
                return Ok(Plan::Waiting(Box::new(view)));
            }
            Some(MergeScope::Green) => {
                let g: Vec<&SetPr> = open.into_iter().filter(|p| green(p)).collect();
                if g.is_empty() {
                    return Err(CoreError::Conflict(
                        "none of the pull requests in this set is green yet".into(),
                    ));
                }
                g
            }
            Some(MergeScope::All) => open,
        };
        let profile: String = inner.db.query_row(
            "SELECT profile FROM mates WHERE id = ?1",
            [&m.mate_id],
            |r| r.get(0),
        )?;
        inner.db.execute(
            "UPDATE merges SET state = 'merging', note = NULL, wait_green = 0 WHERE id = ?1",
            [id],
        )?;
        let targets: Vec<(String, u64)> = targets
            .into_iter()
            .map(|p| (p.repo.clone(), p.number))
            .collect();
        let names: Vec<String> = targets.iter().map(|(r, n)| pr_name(r, *n)).collect();
        Self::audit(&inner, "merge_approved", Some(&m.mate_id), &names.join(","));
        if let Some(v) = Self::merge_row(&inner, id) {
            self.emit(StreamEvent::Merge { merge: v });
        }
        self.refresh(&mut inner, &m.mate_id, false);
        Ok(Plan::Merge { profile, targets })
    }

    /// One pull request of a set merged: remember it at once, so the card
    /// and the settle check see it, and close any card of its own.
    pub(super) fn member_merged(&self, card: &str, repo: &str, number: u64, sha: &str) {
        let inner = self.lock();
        let Some(m) = Self::merge_row(&inner, card) else {
            return;
        };
        let now = now_ms();
        let n = number as i64;
        let _ = inner.db.execute(
            "UPDATE mate_prs SET state = 'merged' WHERE mate_id = ?1 AND repo = ?2 AND number = ?3",
            params![m.mate_id, repo, n],
        );
        Self::audit(&inner, "merged", Some(&m.mate_id), &pr_name(repo, number));
        Self::drop_settled_tasks(&inner, &m.mate_id, repo, number, true);
        if m.repo == repo && m.number == number {
            return;
        }
        let own: Option<String> = inner
            .db
            .query_row(
                "SELECT id FROM merges WHERE repo = ?1 AND number = ?2
                   AND state IN ('open', 'merging') AND id != ?3",
                params![repo, n, card],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        let sibling = match own {
            Some(own) => {
                let _ = inner.db.execute(
                    "UPDATE merges SET state = 'merged', note = ?2, resolved_at = ?3, wait_green = 0
                     WHERE id = ?1",
                    params![own, sha, now],
                );
                own
            }
            None => {
                let own = new_id("pr");
                let summary = format!("Merged with {} as one set.", pr_name(&m.repo, m.number));
                let _ = inner.db.execute(
                    "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, note,
                       created_at, resolved_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'merged', ?7, ?8, ?8)",
                    params![
                        own,
                        m.mate_id,
                        m.run.clone().or_else(|| current_run(&inner, &m.mate_id)),
                        repo,
                        n,
                        summary,
                        sha,
                        now
                    ],
                );
                own
            }
        };
        if let Some(v) = Self::merge_row(&inner, &sibling) {
            self.emit(StreamEvent::Merge { merge: v });
        }
    }

    /// How a set merge went. The card closes once every pull request in
    /// the set has merged; otherwise it goes back to open, saying what
    /// merged, what GitHub refused and what is left.
    pub(super) fn finish_set_merge(
        &self,
        id: &str,
        merged: &[String],
        failed: Option<(String, String, Vec<String>)>,
    ) -> Result<MergeView> {
        let mut inner = self.lock();
        let m = Self::merge_row(&inner, id)
            .ok_or_else(|| CoreError::NotFound(format!("no merge request `{id}`")))?;
        let now = now_ms();
        let left: Vec<String> = m
            .set
            .iter()
            .filter(|p| live(p))
            .map(|p| pr_name(&p.repo, p.number))
            .collect();
        let done = failed.is_none() && left.is_empty();
        if done {
            inner.db.execute(
                "UPDATE merges SET state = 'merged', note = NULL, resolved_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
        } else {
            let mut note = Vec::new();
            if !merged.is_empty() {
                note.push(format!("Merged {}.", merged.join(", ")));
            }
            match &failed {
                Some((pr, why, untried)) => {
                    note.push(format!("GitHub refused {pr}: {}", truncate(why, 200)));
                    if !untried.is_empty() {
                        note.push(format!("Not tried: {}.", untried.join(", ")));
                    }
                    Self::audit(
                        &inner,
                        "merge_failed",
                        Some(&m.mate_id),
                        &format!("{pr}: {why}"),
                    );
                }
                None => note.push(format!("Still open: {}.", left.join(", "))),
            }
            inner.db.execute(
                "UPDATE merges SET state = 'open', note = ?2 WHERE id = ?1",
                params![id, truncate(&note.join(" "), 300)],
            )?;
        }
        if !merged.is_empty() {
            let mut tell = format!(
                "The owner approved and ttyl merged {}. Don't merge {} again.",
                merged.join(", "),
                if merged.len() == 1 { "it" } else { "them" }
            );
            if done {
                tell.push_str(" Reply with one line for the team stand-up.");
            } else if !left.is_empty() {
                tell.push_str(&format!(
                    " Still open: {}. The merge card stays open for those.",
                    left.join(", ")
                ));
            }
            self.tell(&mut inner, &m.mate_id, &tell, m.run.as_deref());
            if done {
                if let Some(origin) = m.run.as_deref().and_then(|r| Self::run_origin(&inner, r)) {
                    if origin != m.mate_id {
                        let tell = format!(
                            "{} from your run merged. Close out the issue it came from (mark \
                             it done and link the pull requests), then reply with a one-line \
                             stand-up: what shipped and anything left over.",
                            merged.join(", ")
                        );
                        self.tell(&mut inner, &origin, &tell, m.run.as_deref());
                    }
                }
            }
        }
        let out = Self::merge_row(&inner, id).expect("merge row");
        self.emit(StreamEvent::Merge { merge: out.clone() });
        self.refresh(&mut inner, &m.mate_id, false);
        Ok(out)
    }

    /// Merges the sets the owner said to wait on once every pull request
    /// in them is green. A card whose set fell apart (one closed, say)
    /// stops waiting and is left for the owner. Runs after each watch
    /// round in `check_prs`.
    pub(super) async fn merge_waiting(self: &Arc<Self>) {
        let ready: Vec<(String, MergeMethod)> = {
            let inner = self.lock();
            let ids: Vec<(String, MergeMethod)> = inner
                .db
                .prepare(
                    "SELECT id, merge_method FROM merges WHERE wait_green = 1 AND state = 'open'",
                )
                .and_then(|mut stmt| {
                    stmt.query_map([], |r| {
                        let method: Option<String> = r.get(1)?;
                        Ok((
                            r.get::<_, String>(0)?,
                            method
                                .as_deref()
                                .and_then(MergeMethod::parse)
                                .unwrap_or_default(),
                        ))
                    })
                    .map(|rows| rows.filter_map(|r| r.ok()).collect())
                })
                .unwrap_or_default();
            let mut ready = Vec::new();
            for (id, method) in ids {
                let Some(m) = Self::merge_row(&inner, &id) else {
                    continue;
                };
                if m.set.is_empty() {
                    let _ = inner
                        .db
                        .execute("UPDATE merges SET wait_green = 0 WHERE id = ?1", [&id]);
                    if let Some(v) = Self::merge_row(&inner, &id) {
                        self.emit(StreamEvent::Merge { merge: v });
                    }
                } else if m.set.iter().filter(|p| live(p)).all(green) {
                    ready.push((id, method));
                }
            }
            ready
        };
        for (id, method) in ready {
            if let Err(e) = self.merge_card(&id, Some(MergeScope::All), method).await {
                tracing::warn!("couldn't merge the set on {id}: {e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn watch(head: &str, green: bool) -> Option<Watch> {
        serde_json::from_value(serde_json::json!({
            "sha": "abc", "failing": if green { vec![] } else { vec!["ci"] },
            "dirty": false, "reviews": 0, "comments": 0, "head": head,
        }))
        .ok()
    }

    #[test]
    fn a_set_is_the_pull_requests_from_the_same_branch() {
        let rows = vec![
            ("o/api".into(), 1, PrState::Open, None, watch("feat", true)),
            ("o/web".into(), 2, PrState::Open, None, watch("feat", false)),
            ("o/web".into(), 3, PrState::Open, None, watch("other", true)),
            (
                "o/docs".into(),
                4,
                PrState::Closed,
                None,
                watch("feat", true),
            ),
            (
                "o/lib".into(),
                5,
                PrState::Merged,
                None,
                watch("feat", true),
            ),
        ];
        let set = members(&rows, "o/web", 2);
        let names: Vec<(&str, u64)> = set.iter().map(|p| (p.repo.as_str(), p.number)).collect();
        assert_eq!(names, vec![("o/api", 1), ("o/web", 2), ("o/lib", 5)]);
        assert_eq!(set[0].green, Some(true));
        assert_eq!(set[1].green, Some(false));
        assert_eq!(set[2].green, None);
        assert!(members(&rows, "o/web", 3).is_empty(), "alone on its branch");
        assert!(members(&rows, "o/x", 9).is_empty(), "not linked");
    }
}
