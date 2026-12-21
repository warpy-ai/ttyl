//! Crew tasks and `needs` (#562). Every handoff to a stage is a task with an
//! id the sender gets back. A handoff can `need` other tasks: it waits, out
//! of the queue, until every one of them completed, and only then is queued
//! (after rework, before new work). A task a needed one failed or was
//! blocked on is blocked itself with kind `needs_failed`, which spreads to
//! its own dependents, and waits for the owner to decide: `retry` the failed
//! slice, `continue` without it, or `cancel` the run.
//!
//! A worker settles its task with `complete` (`done`, `failed` or
//! `blocked`); a handoff or a take of new work means done. Only a workspace
//! with Crew on has tasks, so this ships dark.

use rusqlite::{params, Connection, OptionalExtension};

use ttyl_api::api::{Attachment, CrewDecision, CrewTask};

use super::crew_queue::{NEEDS, NEW, REWORK};
use super::factory::Handing;
use super::{crew_events, new_id, now_ms, truncate, Core, CoreError, Result};

pub(super) const PR_SETTLED: &str = "its pull request is settled";

/// How a worker settled its task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Outcome {
    Done,
    Failed,
    Blocked,
}

impl Outcome {
    pub(super) fn parse(s: Option<&str>) -> Result<Self, String> {
        match s.map(str::trim).filter(|s| !s.is_empty()) {
            None | Some("done") => Ok(Self::Done),
            Some("failed") => Ok(Self::Failed),
            Some("blocked") => Ok(Self::Blocked),
            Some(o) => Err(format!("outcome `{o}` is not one of done, failed, blocked")),
        }
    }

    /// The state of the task, and of the claim that held it.
    pub(super) fn states(self) -> (&'static str, &'static str) {
        match self {
            Self::Done => ("completed", "completed"),
            Self::Failed => ("failed", "failed"),
            Self::Blocked => ("blocked", "failed"),
        }
    }
}

/// Where a task's needs stand.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Deps {
    Ready,
    Waiting,
    /// A need ended badly: why.
    Failed(String),
}

pub(super) fn needs_of(json: &str) -> Vec<String> {
    serde_json::from_str(json).unwrap_or_default()
}

/// A task the sender may name in `needs`: in `workspace`, and not the sender's
/// own new task. The error is the sender's to read.
pub(super) fn check_needs(db: &Connection, workspace: u32, needs: &[String]) -> Result<(), String> {
    for id in needs {
        let found: Option<u32> = db
            .query_row(
                "SELECT workspace FROM crew_tasks WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if found != Some(workspace) {
            return Err(format!(
                "`needs` names `{id}`, which is no task of this workspace; use the task id a \
                 stage handoff answered with"
            ));
        }
    }
    Ok(())
}

/// Where the tasks in `needs` stand. A task that failed, is blocked or was
/// canceled counts against the one that needs it.
pub(super) fn deps(db: &Connection, needs: &[String]) -> Deps {
    let mut pending = false;
    for id in needs {
        let row: Option<(String, String)> = db
            .query_row(
                "SELECT state, stage FROM crew_tasks WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .ok()
            .flatten();
        match row {
            Some((s, _)) if s == "completed" => {}
            Some((s, stage)) if matches!(s.as_str(), "failed" | "blocked" | "canceled") => {
                return Deps::Failed(format!("`{id}` ({stage}) is {s}"));
            }
            Some(_) => pending = true,
            None => return Deps::Failed(format!("`{id}` is gone")),
        }
    }
    if pending {
        Deps::Waiting
    } else {
        Deps::Ready
    }
}

#[allow(clippy::too_many_arguments)]
/// The new task for a handoff `h` to `stage`, in `state` (`ready` when it
/// may be queued or taken now, `waiting` on its needs, `blocked`).
pub(super) fn create(
    db: &Connection,
    id: &str,
    h: &Handing,
    stage: &str,
    role: &str,
    needs: &[String],
    state: &str,
    block: Option<(&str, &str)>,
) {
    let _ = db.execute(
        "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, needs, block_kind,
                                 block_reason, from_id, from_label, task, context, handed_at,
                                 created_at, source_claim_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            id,
            h.workspace,
            h.run,
            stage,
            role,
            state,
            serde_json::to_string(needs).unwrap_or_else(|_| "[]".into()),
            block.map(|b| b.0),
            block.map(|b| b.1),
            h.from,
            h.from_label,
            h.task,
            h.context,
            h.at,
            now_ms(),
            h.source_claim_id
        ],
    );
}

/// Sets a task's state; a final one stamps when it ended.
pub(super) fn set_state(db: &Connection, id: &str, state: &str) {
    let ended = matches!(state, "completed" | "failed" | "blocked" | "canceled");
    let _ = db.execute(
        "UPDATE crew_tasks SET state = ?2, block_kind = NULL, block_reason = NULL,
                               ended_at = CASE WHEN ?3 THEN ?4 ELSE NULL END
         WHERE id = ?1",
        params![id, state, ended, now_ms()],
    );
}

/// Whether another open task (not yet ended) lists `id` in its `needs`.
pub(super) fn needed_by_open(db: &Connection, id: &str) -> bool {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM crew_tasks
                       WHERE state IN ('waiting', 'ready', 'claimed')
                         AND instr(needs, ?1) > 0)",
        [format!("\"{id}\"")],
        |r| r.get(0),
    )
    .unwrap_or(false)
}

/// A task now waits on `needs` (#654): the ones still queued rise to NEEDS,
/// since another task is held up by them. Rework stays above.
pub(super) fn raise_needed(db: &Connection, needs: &[String]) {
    for id in needs {
        let _ = db.execute(
            "UPDATE crew_queue SET priority = ?2 WHERE task_id = ?1 AND priority < ?2",
            params![id, NEEDS],
        );
    }
}

/// The files the router attached to the task of `h`'s run waiting in `stage`
/// (#914): the oldest such task of the run, if it has any.
pub(super) fn attachments_of(db: &Connection, h: &Handing, stage: &str) -> Vec<Attachment> {
    db.query_row(
        "SELECT attachments FROM crew_tasks
         WHERE workspace = ?1 AND run = ?2 AND stage = ?3 AND attachments IS NOT NULL
         ORDER BY created_at, rowid LIMIT 1",
        params![h.workspace, h.run, stage],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|a| serde_json::from_str(&a).ok())
    .unwrap_or_default()
}

/// Puts the task back in its stage's queue: as `priority` (at least NEEDS
/// when another open task needs it), with the payload the handoff carried.
pub(super) fn enqueue(db: &Connection, id: &str, priority: i64, avoid: Option<&str>) -> bool {
    let priority = if needed_by_open(db, id) {
        priority.max(NEEDS)
    } else {
        priority
    };
    let at = now_ms();
    db.execute(
        "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label, task,
                                 context, priority, prefer_id, prefer_until, enqueued_at,
                                 handed_at, avoid_id, task_id)
         SELECT ?2, workspace, stage, role, run, from_id, from_label, task, context, ?3, NULL, 0,
                ?4, handed_at, ?5, id FROM crew_tasks WHERE id = ?1",
        params![id, new_id("q"), priority, at, avoid],
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

/// Moves the waiting tasks of `workspace` forward until nothing changes: one
/// whose needs are all done is queued, one with a need that ended badly is
/// blocked (and so are its dependents, in the next round).
pub(super) fn settle(db: &Connection, workspace: u32) {
    loop {
        let waiting: Vec<(String, String, String, String)> = db
            .prepare(
                "SELECT id, needs, run, stage FROM crew_tasks
                 WHERE workspace = ?1 AND state = 'waiting' ORDER BY created_at, rowid",
            )
            .and_then(|mut s| {
                s.query_map([workspace], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .map(|rows| rows.flatten().collect())
            })
            .unwrap_or_default();
        let mut changed = false;
        for (id, needs, run, stage) in waiting {
            match deps(db, &needs_of(&needs)) {
                Deps::Waiting => {}
                Deps::Ready => {
                    set_state(db, &id, "ready");
                    if enqueue(db, &id, NEW, None) {
                        crew_events::record(
                            db,
                            workspace,
                            "needs_ready",
                            None,
                            Some(&run),
                            &format!("task {id} ({stage}): every task it needs is done, queued"),
                        );
                    }
                    changed = true;
                }
                Deps::Failed(why) => {
                    block(db, workspace, &id, &run, &stage, &why);
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
}

/// `id` is blocked by a need that ended badly, for the owner to decide.
fn block(db: &Connection, workspace: u32, id: &str, run: &str, stage: &str, why: &str) {
    let _ = db.execute(
        "UPDATE crew_tasks SET state = 'blocked', block_kind = 'needs_failed', block_reason = ?2
         WHERE id = ?1",
        params![id, why],
    );
    crew_events::record(
        db,
        workspace,
        "needs_failed",
        None,
        Some(run),
        &format!(
            "task {id} ({stage}) is blocked: {why}. Decide: `ttyl crew decide {id} \
             retry|continue|cancel`"
        ),
    );
    super::router_chat::post_fanout(db, workspace, id, run, stage, why);
}

/// A task ended: its dependents move on.
pub(super) fn ended(db: &Connection, workspace: u32, id: &str, state: &str, why: &str) {
    set_state(db, id, state);
    if state != "completed" {
        if let Some((run, stage)) = db
            .query_row(
                "SELECT run, stage FROM crew_tasks WHERE id = ?1",
                [id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .ok()
            .flatten()
        {
            let _ = db.execute(
                "UPDATE crew_tasks SET block_kind = ?2, block_reason = ?3 WHERE id = ?1 AND state = 'blocked'",
                params![id, "blocked", truncate(why, 200)],
            );
            crew_events::record(
                db,
                workspace,
                "task_ended",
                None,
                Some(&run),
                &format!("task {id} ({stage}) {state}: {}", truncate(why, 200)),
            );
        }
    }
    settle(db, workspace);
}

/// The pull requests a task's text names, as `(repo, number)`: `#12`,
/// `owner/name#12`, `.../owner/name/pull/12` and `PR 12`.
fn pr_refs(text: &str, bare_mate_mention: impl Fn(&str) -> bool) -> Vec<(Option<String>, u64)> {
    let b = text.as_bytes();
    let is_name = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.');
    let digits = |from: usize| -> Option<(u64, usize)> {
        let n = b[from..].iter().take_while(|c| c.is_ascii_digit()).count();
        (n > 0)
            .then(|| text[from..from + n].parse().ok().map(|v| (v, from + n)))
            .flatten()
    };
    // `owner/name` ending right before `end`.
    let repo_before = |end: usize| -> Option<String> {
        let mut start = end;
        while start > 0 && (is_name(b[start - 1]) || b[start - 1] == b'/') {
            start -= 1;
        }
        let parts: Vec<&str> = text[start..end].split('/').collect();
        match parts.as_slice() {
            [.., o, n] if !o.is_empty() && !n.is_empty() => Some(format!("{o}/{n}")),
            _ => None,
        }
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'#' {
            if let Some((n, _)) = digits(i + 1) {
                let repo = repo_before(i).filter(|r| !r.contains("//"));
                if repo.is_some() || !bare_mate_mention(&text[..i]) {
                    out.push((repo, n));
                }
            }
        } else if b[i..].starts_with(b"/pull/") {
            if let Some((n, _)) = digits(i + 6) {
                out.push((repo_before(i), n));
            }
        } else if b[i..].starts_with(b"PR ")
            && (i == 0 || !b[i - 1].is_ascii_alphanumeric())
            && b.get(i + 3).is_some_and(|c| c.is_ascii_digit())
        {
            if let Some((n, _)) = digits(i + 3) {
                out.push((None, n));
            }
        }
        i += 1;
    }
    out
}

/// Whether `text` names `repo#number` and nothing else. Refs to the issues
/// the pull request closes (`closes`) count as the pull request itself, so a
/// task that names only its issue ("Fix #910" for #911) matches too.
#[cfg(test)]
pub(super) fn names_only(text: &str, repo: &str, number: u64, closes: &[u64]) -> bool {
    names_only_in(text, None, true, repo, number, closes)
}

/// `names_only` for a task with its handoff `context`. A bare `#42` takes the
/// repository the context qualifies it with (`https://github.com/b/two/pull/42`);
/// one the context leaves open matches any repository only when `bare_ok`,
/// which callers clear when the workspace has that number in two repositories.
pub(super) fn names_only_in(
    text: &str,
    context: Option<&str>,
    bare_ok: bool,
    repo: &str,
    number: u64,
    closes: &[u64],
) -> bool {
    refs_name_only(
        &pr_refs(text, |_| false),
        context,
        bare_ok,
        repo,
        number,
        closes,
    )
}

fn refs_name_only(
    refs: &[(Option<String>, u64)],
    context: Option<&str>,
    bare_ok: bool,
    repo: &str,
    number: u64,
    closes: &[u64],
) -> bool {
    let from_context = context
        .map(|text| pr_refs(text, |_| false))
        .unwrap_or_default();
    !refs.is_empty()
        && refs.iter().all(|(r, n)| {
            if !(*n == number || closes.contains(n)) {
                return false;
            }
            let mut named: Vec<&str> = match r {
                Some(r) => vec![r.as_str()],
                None => from_context
                    .iter()
                    .filter(|(_, cn)| cn == n)
                    .filter_map(|(cr, _)| cr.as_deref())
                    .collect(),
            };
            named.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
            match named.as_slice() {
                [] => bare_ok,
                [one] => one.eq_ignore_ascii_case(repo),
                _ => false,
            }
        })
}

/// A bare number immediately after a coordination phrase addresses a mate.
/// A repository qualifier or a PR marker still identifies work.
fn review_mate_mention(before: &str) -> bool {
    let mut words = before
        .trim_end_matches([' ', '\t', '`'])
        .split_whitespace()
        .rev();
    let (Some(last), Some(verb)) = (words.next(), words.next()) else {
        return false;
    };
    last.eq_ignore_ascii_case("with")
        && ["coordinate", "check", "sync"]
            .iter()
            .any(|word| verb.eq_ignore_ascii_case(word))
}

/// Whether the workspace's merge cards hold `number` in a repository other
/// than `repo`: a bare `#number` could then be either pull request.
pub(super) fn number_collides(db: &Connection, workspace: u32, repo: &str, number: u64) -> bool {
    let rows: Vec<(String, String)> = db
        .prepare("SELECT DISTINCT repo, mate_id FROM merges WHERE number = ?1")
        .and_then(|mut s| {
            s.query_map([number as i64], |r| Ok((r.get(0)?, r.get(1)?)))
                .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    rows.into_iter().any(|(r, mate)| {
        !r.eq_ignore_ascii_case(repo)
            && matches!(super::sessions::workspace_of(db, &mate), Ok(Some(w)) if w == workspace)
    })
}

/// The issues a pull request body closes: `closes #1`, `Fixes #2`,
/// `resolved #3` and the rest of GitHub's keywords.
pub(super) fn closing_issues(body: &str) -> Vec<u64> {
    let lower = body.to_ascii_lowercase();
    let b = lower.as_bytes();
    let mut out = Vec::new();
    for kw in [
        "close", "closes", "closed", "fix", "fixes", "fixed", "resolve", "resolves", "resolved",
    ] {
        let mut from = 0;
        while let Some(at) = lower[from..].find(kw) {
            let start = from + at;
            let mut i = start + kw.len();
            from = i;
            if start > 0 && b[start - 1].is_ascii_alphanumeric() {
                continue;
            }
            if b.get(i) == Some(&b':') {
                i += 1;
            }
            while b.get(i) == Some(&b' ') {
                i += 1;
            }
            if b.get(i) != Some(&b'#') {
                continue;
            }
            let n = b[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
            if let Ok(v) = lower[i + 1..i + 1 + n].parse::<u64>() {
                if !out.contains(&v) {
                    out.push(v);
                }
            }
        }
    }
    out
}

/// Replay persisted merge evidence before an idle sweep can requeue a review.
pub(super) fn reconcile_merged(db: &Connection) {
    let merged: Vec<(u32, String, u64)> = db
        .prepare(
            "WITH active(workspace) AS (
                 SELECT workspace FROM crew_queue
                 UNION SELECT workspace FROM crew_claims WHERE state = 'claimed'
             ), facts(mate_id, repo, number) AS (
                 SELECT mate_id, repo, number FROM mate_prs WHERE state = 'merged'
                 UNION
                 SELECT m.mate_id, m.repo, m.number FROM merges m WHERE m.state = 'merged'
                   AND NOT EXISTS (
                     SELECT 1 FROM mate_prs p WHERE p.mate_id = m.mate_id
                       AND p.repo = m.repo AND p.number = m.number AND p.state = 'closed'
                   )
             )
             SELECT DISTINCT a.workspace, f.repo, f.number FROM facts f
             JOIN mates m ON m.id = f.mate_id
             LEFT JOIN sessions s ON s.id = m.session_id
             JOIN active a ON a.workspace = COALESCE(s.workspace, m.workspace)",
        )
        .and_then(|mut s| {
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    for (workspace, repo, number) in merged {
        if super::factory::crew_on(db, workspace) {
            drop_for_pr(
                db,
                workspace,
                &repo,
                number,
                &closes_of(db, &repo, number),
                true,
            );
        }
    }
}

/// Correlate a merge request, PR reply or outgoing review to its source slice.
fn tasks_for_merge(
    db: &Connection,
    workspace: u32,
    repo: &str,
    number: u64,
    closes: &[u64],
    bare_ok: bool,
) -> Vec<String> {
    type Correlation = (String, Option<String>, Option<String>, Option<String>);
    let rows: Vec<Correlation> = db
        .prepare(
            "WITH outgoing(run, sender, task, at, stage, context, source_claim_id) AS (
                 SELECT run, from_id, task, handed_at, stage, context, source_claim_id FROM crew_tasks
                 WHERE workspace = ?1 AND stage = 'review' AND instr(task, ?3) > 0
                 UNION
                 SELECT h.run, h.from_id, h.task, h.created_at, 'direct', m.text, h.source_claim_id
                 FROM handoffs h LEFT JOIN messages m ON m.id = h.msg_id
                 WHERE instr(h.task, ?3) > 0
             )
             SELECT c.task_id, NULL, NULL, NULL FROM merges m JOIN crew_claims c
               ON c.run = m.run AND c.mate_id = m.mate_id
              AND m.created_at >= c.claimed_at AND (c.ended_at IS NULL OR m.created_at < c.ended_at)
             WHERE m.repo = ?2 AND m.number = ?3 AND m.state = 'merged'
               AND c.workspace = ?1 AND c.task_id IS NOT NULL
             UNION
             SELECT c.task_id, r.text, NULL, NULL FROM mate_prs p
             JOIN messages r ON r.mate_id = p.mate_id AND r.role = 'mate'
               AND r.created_at <= p.created_at
             JOIN handoffs h ON h.msg_id = r.reply_to AND h.to_id = r.mate_id
             JOIN crew_claims c ON c.run = h.run AND c.mate_id = h.to_id
               AND c.task = h.task AND c.handed_at = h.created_at
             WHERE p.repo = ?2 AND p.number = ?3 AND p.state = 'merged'
               AND c.workspace = ?1 AND c.task_id IS NOT NULL
               AND instr(r.text, '/pull/' || ?3) > 0
             UNION
             SELECT c.task_id, h.task, h.stage, h.context FROM outgoing h JOIN crew_claims c ON c.id = COALESCE(h.source_claim_id, (
                 SELECT src.id FROM crew_claims src
                 WHERE src.workspace = ?1 AND src.run = h.run AND src.mate_id = h.sender
                   AND src.claimed_at <= h.at
                   AND (src.ended_at IS NULL OR h.at < src.ended_at)
                   AND NOT EXISTS (
                     SELECT 1 FROM crew_claims boundary
                     WHERE boundary.workspace = ?1 AND boundary.run = h.run
                       AND boundary.mate_id = h.sender AND boundary.ended_at = h.at
                   )
                 ORDER BY src.claimed_at DESC, src.rowid DESC LIMIT 1
             ))
             WHERE c.workspace = ?1 AND c.run = h.run AND c.mate_id = h.sender
               AND c.task_id IS NOT NULL AND c.stage <> 'review'",
        )
        .and_then(|mut s| {
            s.query_map(params![workspace, repo, number], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    rows.into_iter()
        .filter_map(|(id, text, stage, context)| {
            let matched = match (text, stage) {
                (Some(task), Some(stage)) => settled_task_in(&stage, &task, context.as_deref(), bare_ok, repo, number, closes),
                (Some(reply), None) => {
                    let links = super::prs::pr_urls(&reply);
                    matches!(links.as_slice(), [(r, n)] if r.eq_ignore_ascii_case(repo) && *n == number)
                }
                (None, _) => true,
            };
            matched.then_some(id)
        })
        .collect()
}

pub(super) fn is_review_task(stage: &str, task: &str) -> bool {
    stage == "review"
        || (stage == super::crew_claims::DIRECT && {
            let title = task.trim_start().to_ascii_lowercase();
            title.starts_with("review ") || title.starts_with("re-review ")
        })
}

#[cfg(test)]
pub(super) fn settled_task(
    stage: &str,
    task: &str,
    repo: &str,
    number: u64,
    closes: &[u64],
) -> bool {
    settled_task_in(stage, task, None, true, repo, number, closes)
}

pub(super) fn settled_task_in(
    stage: &str,
    task: &str,
    context: Option<&str>,
    bare_ok: bool,
    repo: &str,
    number: u64,
    closes: &[u64],
) -> bool {
    if !is_review_task(stage, task) {
        return false;
    }
    let title = task.lines().next().unwrap_or_default().trim();

    // A review can carry its closing issue in the title even if no card
    // recorded the PR body. Require the title to identify the PR itself
    // before using those annotations.
    let mut issues = closes.to_vec();
    let annotated: Vec<_> = title
        .split('(')
        .skip(1)
        .filter_map(|part| part.split_once(')'))
        .flat_map(|(annotation, _)| closing_issues(annotation))
        .collect();
    if pr_refs(title, review_mate_mention).iter().any(|(r, n)| {
        *n == number
            && !annotated.contains(n)
            && r.as_deref().is_none_or(|r| r.eq_ignore_ascii_case(repo))
    }) {
        issues.extend(annotated);
    }
    // A continuation can assign another PR, even when the title names one.
    refs_name_only(
        &pr_refs(task, review_mate_mention),
        context,
        bare_ok,
        repo,
        number,
        &issues,
    )
}

/// The pull request `repo#number` merged or closed: queued tasks in
/// `workspace` whose text names only it (or only the issues it closes) are
/// dropped from the queue and marked done (their dependents go on), and live
/// claims on such tasks end as completed, so a reviewer who never calls
/// `complete` doesn't hold the stage. Returns the mates whose claims ended.
pub(super) fn drop_for_pr(
    db: &Connection,
    workspace: u32,
    repo: &str,
    number: u64,
    closes: &[u64],
    merged: bool,
) -> Vec<String> {
    // A pull request closed without merging only takes the queued tasks that
    // name it: its issues stay open, and a mate's claim is its own to end.
    let closes: &[u64] = if merged { closes } else { &[] };
    let bare_ok = !number_collides(db, workspace, repo, number);
    let correlated = if merged {
        tasks_for_merge(db, workspace, repo, number, closes, bare_ok)
    } else {
        Vec::new()
    };
    let matches = |id: Option<&String>, stage: &str, task: &str, context: Option<&str>| {
        if !merged {
            return names_only_in(task, context, bare_ok, repo, number, closes);
        }
        if is_review_task(stage, task) {
            settled_task_in(stage, task, context, bare_ok, repo, number, closes)
        } else {
            id.is_some_and(|id| correlated.contains(id))
        }
    };
    let queued: Vec<QueueRow> = db
        .prepare(
            "SELECT id, task_id, task, run, stage, context FROM crew_queue WHERE workspace = ?1",
        )
        .and_then(|mut s| {
            s.query_map([workspace], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    let mut ended_mates = Vec::new();
    for (qid, task_id, task, run, stage, context) in queued {
        if !matches(task_id.as_ref(), &stage, &task, context.as_deref()) {
            continue;
        }
        if db
            .execute("DELETE FROM crew_queue WHERE id = ?1", [&qid])
            .unwrap_or(0)
            == 0
        {
            continue;
        }
        if let Some(t) = &task_id {
            ended(db, workspace, t, "completed", PR_SETTLED);
        }
        crew_events::record(
            db,
            workspace,
            "task_dropped",
            None,
            Some(&run),
            &format!(
                "dropped queued task ({stage}): {repo}#{number} is settled: {}",
                truncate(&task, 120)
            ),
        );
    }
    if !merged {
        return ended_mates;
    }
    let claimed: Vec<ClaimRow> = db
        .prepare(
            "SELECT id, task_id, task, run, stage, mate_id, context FROM crew_claims
             WHERE workspace = ?1 AND state = 'claimed'",
        )
        .and_then(|mut s| {
            s.query_map([workspace], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    for (cid, task_id, task, run, stage, mate, context) in claimed {
        if !matches(task_id.as_ref(), &stage, &task, context.as_deref()) {
            continue;
        }
        let why = PR_SETTLED;
        let ended_now = db
            .execute(
                "UPDATE crew_claims SET state = 'completed', ended_at = ?2, reason = ?3
                 WHERE id = ?1 AND state = 'claimed'",
                params![cid, now_ms(), why],
            )
            .unwrap_or(0);
        if ended_now == 0 {
            continue;
        }
        ended_mates.push(mate.clone());
        crew_events::record(db, workspace, "claim_done", Some(&mate), Some(&run), why);
        if let Some(t) = &task_id {
            ended(db, workspace, t, "completed", why);
        }
        crew_events::record(
            db,
            workspace,
            "task_dropped",
            None,
            Some(&run),
            &format!(
                "ended claim ({stage}): {repo}#{number} is settled: {}",
                truncate(&task, 120)
            ),
        );
    }
    ended_mates
}

/// The merged pull request `task` is only about, as `(repo, number)`: its
/// refs (and the issues the pull request closes) all name one merged PR.
/// Work like that is settled whatever claim or queue row still carries it.
///
/// Only merges made from `workspace` count: a bare `#42` is that workspace's
/// pull request, and a same-numbered merge in another workspace's repository
/// settles nothing here.
pub(super) fn settled_pr(
    db: &Connection,
    workspace: u32,
    task: &str,
    context: Option<&str>,
) -> Option<(String, u64)> {
    for (repo, number) in pr_refs(task, review_mate_mention) {
        let rows: Vec<(String, String)> = db
            .prepare(
                "SELECT DISTINCT repo, mate_id FROM merges
                 WHERE number = ?1 AND state = 'merged'",
            )
            .and_then(|mut s| {
                s.query_map([number as i64], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map(|rows| rows.flatten().collect())
            })
            .unwrap_or_default();
        let mut repos: Vec<String> = Vec::new();
        for (r, mate) in rows {
            if matches!(super::sessions::workspace_of(db, &mate), Ok(Some(w)) if w == workspace)
                && !repos.contains(&r)
            {
                repos.push(r);
            }
        }
        for r in &repos {
            if repo.as_deref().is_some_and(|x| !x.eq_ignore_ascii_case(r)) {
                continue;
            }
            let r = r.clone();
            let closes = closes_of(db, &r, number);
            let bare_ok = !number_collides(db, workspace, &r, number);
            if settled_task_in("review", task, context, bare_ok, &r, number, &closes) {
                return Some((r, number));
            }
        }
    }
    None
}

/// The issues a pull request's body closes, as recorded with its merge card.
pub(super) fn closes_of(db: &Connection, repo: &str, number: u64) -> Vec<u64> {
    db.query_row(
        "SELECT closes FROM merges WHERE repo = ?1 AND number = ?2 AND closes IS NOT NULL
         ORDER BY created_at DESC LIMIT 1",
        params![repo, number as i64],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .map(|c| c.split(',').filter_map(|n| n.parse().ok()).collect())
    .unwrap_or_default()
}

type QueueRow = (
    String,
    Option<String>,
    String,
    String,
    String,
    Option<String>,
);
type ClaimRow = (
    String,
    Option<String>,
    String,
    String,
    String,
    String,
    Option<String>,
);

/// A new task for a pull request replaces the review tasks queued for the
/// same one in its stage (older heads): they are canceled as `superseded`.
/// Only tasks about a review that name a single reference are compared.
pub(super) fn supersede_queued(
    db: &Connection,
    workspace: u32,
    stage: &str,
    task: &str,
    keep: Option<&str>,
) -> usize {
    // Only review work is a re-review of the same thing; other stages keep
    // every task ("fix finding A/B/C" are three tasks).
    if stage != "review" {
        return 0;
    }
    let key = |text: &str| -> Option<u64> {
        if !text.to_ascii_lowercase().contains("review") {
            return None;
        }
        // `Review PR #942 (closes #920)` is about #942 alone.
        let closing = closing_issues(text);
        let mut nums: Vec<u64> = pr_refs(text, review_mate_mention)
            .into_iter()
            .map(|(_, n)| n)
            .filter(|n| !closing.contains(n))
            .collect();
        nums.sort_unstable();
        nums.dedup();
        (nums.len() == 1).then(|| nums[0])
    };
    let Some(want) = key(task) else {
        return 0;
    };
    let queued: Vec<(String, Option<String>, String, String)> = db
        .prepare(
            "SELECT id, task_id, task, run FROM crew_queue WHERE workspace = ?1 AND stage = ?2",
        )
        .and_then(|mut s| {
            s.query_map(params![workspace, stage], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    let mut n = 0;
    for (qid, task_id, text, run) in queued {
        if task_id.as_deref() == keep && keep.is_some() || key(&text) != Some(want) {
            continue;
        }
        if db
            .execute("DELETE FROM crew_queue WHERE id = ?1", [&qid])
            .unwrap_or(0)
            == 0
        {
            continue;
        }
        n += 1;
        if let Some(t) = &task_id {
            ended(db, workspace, t, "canceled", "superseded");
        }
        crew_events::record(
            db,
            workspace,
            "task_dropped",
            None,
            Some(&run),
            &format!(
                "dropped queued task ({stage}): superseded: {}",
                truncate(&text, 120)
            ),
        );
    }
    n
}

/// Counts for the limits: tasks that wait or are blocked are not in the
/// queue, but they are work handed off all the same.
pub(super) fn parked_count(
    db: &Connection,
    from: &str,
    run: Option<&str>,
    since: i64,
) -> (u32, u32) {
    let one = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> u32 {
        db.query_row(sql, p, |r| r.get(0)).unwrap_or(0)
    };
    let sent = one(
        "SELECT COUNT(*) FROM crew_tasks WHERE from_id = ?1 AND handed_at > ?2
           AND state IN ('waiting', 'blocked')",
        &[&from, &since],
    );
    let hops = run.map_or(0, |run| {
        one(
            "SELECT COUNT(*) FROM crew_tasks WHERE run = ?1 AND state IN ('waiting', 'blocked')",
            &[&run],
        )
    });
    (sent, hops)
}

/// Tasks of workspace `n` worth showing: those waiting on others, blocked,
/// and the ones they depend on that are not done.
pub(super) fn listing(db: &Connection, n: u32) -> Vec<CrewTask> {
    let Ok(mut stmt) = db.prepare(
        "SELECT id, run, stage, state, needs, block_kind, block_reason, task FROM crew_tasks
         WHERE workspace = ?1 AND (state IN ('waiting', 'blocked', 'failed') OR needs != '[]')
         ORDER BY created_at DESC, rowid DESC LIMIT 100",
    ) else {
        return Vec::new();
    };
    let mut v: Vec<CrewTask> = stmt
        .query_map([n], |r| {
            Ok(CrewTask {
                id: r.get(0)?,
                run: r.get(1)?,
                run_tag: String::new(),
                stage: r.get(2)?,
                state: r.get(3)?,
                needs: needs_of(&r.get::<_, String>(4)?),
                block_kind: r.get(5)?,
                block_reason: r.get(6)?,
                task: r.get(7)?,
            })
        })
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    v.reverse();
    for x in &mut v {
        x.run_tag = super::live_talks::run_tag(db, &x.run);
    }
    v
}

/// The tasks `id` needs that ended badly, and, through a blocked one, the
/// ones that blocked it.
fn failed_roots(db: &Connection, id: &str, out: &mut Vec<String>) {
    let needs: String = db
        .query_row("SELECT needs FROM crew_tasks WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .unwrap_or_default();
    for dep in needs_of(&needs) {
        let row: Option<(String, Option<String>)> = db
            .query_row(
                "SELECT state, block_kind FROM crew_tasks WHERE id = ?1",
                [&dep],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .ok()
            .flatten();
        match row {
            Some((s, k)) if s == "blocked" && k.as_deref() == Some("needs_failed") => {
                failed_roots(db, &dep, out);
            }
            Some((s, _))
                if matches!(s.as_str(), "failed" | "blocked" | "canceled")
                    && !out.contains(&dep) =>
            {
                out.push(dep);
            }
            _ => {}
        }
    }
}

impl Core {
    /// The owner's decision on a task blocked by a need that ended badly.
    /// Returns a line saying what happened.
    pub fn crew_decide(&self, task_id: &str, decision: CrewDecision) -> Result<String> {
        let mut inner = self.lock();
        let (ws, run, stage, state, kind): (u32, String, String, String, Option<String>) = inner
            .db
            .query_row(
                "SELECT workspace, run, stage, state, block_kind FROM crew_tasks WHERE id = ?1",
                [task_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("no task `{task_id}`")))?;
        // A task blocked by a failed need, or a leaf that itself ended
        // failed or blocked (retry or cancel only: nothing to drop).
        let blocked_by_need = state == "blocked" && kind.as_deref() == Some("needs_failed");
        let leaf = matches!(state.as_str(), "failed" | "blocked") && !blocked_by_need;
        if !blocked_by_need && !leaf {
            return Err(CoreError::Conflict(format!(
                "task `{task_id}` is {state}, not failed or blocked"
            )));
        }
        if leaf && matches!(decision, CrewDecision::Continue) {
            return Err(CoreError::Conflict(format!(
                "task `{task_id}` is {state}: retry or cancel it"
            )));
        }
        let db = &inner.db;
        let line = match decision {
            CrewDecision::Retry => {
                let mut roots = Vec::new();
                if leaf {
                    roots.push(task_id.to_string());
                } else {
                    failed_roots(db, task_id, &mut roots);
                }
                // Everything blocked on those waits again (found before the
                // roots move, or they'd no longer look failed).
                let blocked: Vec<String> = db
                    .prepare(
                        "SELECT id FROM crew_tasks WHERE workspace = ?1 AND state = 'blocked'
                           AND block_kind = 'needs_failed'",
                    )?
                    .query_map([ws], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                let mut again = Vec::new();
                for b in blocked {
                    let mut its = Vec::new();
                    failed_roots(db, &b, &mut its);
                    if its.iter().any(|r| roots.contains(r)) {
                        again.push(b);
                    }
                }
                for root in &roots {
                    set_state(db, root, "ready");
                    enqueue(db, root, REWORK, None);
                }
                for b in &again {
                    set_state(db, b, "waiting");
                }
                settle(db, ws);
                format!("retrying {} task(s) ahead of `{task_id}`", roots.len())
            }
            CrewDecision::Continue => {
                let mut roots = Vec::new();
                failed_roots(db, task_id, &mut roots);
                let needs: String = db.query_row(
                    "SELECT needs FROM crew_tasks WHERE id = ?1",
                    [task_id],
                    |r| r.get(0),
                )?;
                // Drop what failed, and what it blocked, from what it waits on.
                let keep: Vec<String> = needs_of(&needs)
                    .into_iter()
                    .filter(|n| {
                        let bad = roots.contains(n)
                            || db
                                .query_row(
                                    "SELECT state = 'blocked' AND block_kind = 'needs_failed'
                                     FROM crew_tasks WHERE id = ?1",
                                    [n],
                                    |r| r.get::<_, bool>(0),
                                )
                                .unwrap_or(false);
                        !bad
                    })
                    .collect();
                db.execute(
                    "UPDATE crew_tasks SET needs = ?2, state = 'waiting', block_kind = NULL,
                                           block_reason = NULL WHERE id = ?1",
                    params![task_id, serde_json::to_string(&keep).unwrap_or_default()],
                )?;
                settle(db, ws);
                format!(
                    "continuing `{task_id}` without {} task(s)",
                    roots.len().max(1)
                )
            }
            CrewDecision::Cancel => {
                let live: Vec<String> = db
                    .prepare(
                        "SELECT DISTINCT mate_id FROM crew_claims
                         WHERE workspace = ?1 AND run = ?2 AND state = 'claimed'",
                    )?
                    .query_map(params![ws, run], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                let now = now_ms();
                db.execute(
                    "UPDATE crew_claims SET state = 'canceled', ended_at = ?3,
                                            reason = 'the owner canceled the run'
                     WHERE workspace = ?1 AND run = ?2 AND state = 'claimed'",
                    params![ws, run, now],
                )?;
                db.execute(
                    "UPDATE crew_tasks SET state = 'canceled', block_kind = NULL,
                                           block_reason = NULL, ended_at = ?3
                     WHERE workspace = ?1 AND run = ?2
                       AND state IN ('waiting', 'ready', 'claimed', 'blocked')",
                    params![ws, run, now],
                )?;
                db.execute(
                    "DELETE FROM crew_queue WHERE workspace = ?1 AND run = ?2",
                    params![ws, run],
                )?;
                // Dependents in other runs no longer wait on these.
                settle(db, ws);
                for mate in live {
                    if let Some(l) = inner.live.get(&mate) {
                        l.claim_lost(None);
                    }
                    let _ = self.stop_turn(&mut inner, &mate, "the owner canceled the run", false);
                }
                format!("run {run} canceled")
            }
        };
        crew_events::record(
            &inner.db,
            ws,
            "decision",
            None,
            Some(&run),
            &format!("{decision:?} on task {task_id} ({stage}): {line}").to_lowercase(),
        );
        Ok(line)
    }
}
