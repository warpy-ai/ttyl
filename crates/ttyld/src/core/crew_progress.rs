//! What a claim's holder has actually done, read off its own tool steps.
//!
//! The crew event log (core/crew_events.rs) records a run's lifecycle: it
//! was handed off, claimed, handed on. Between the claim and the handoff —
//! an hour or more of real work — it says nothing, so the Captain's only
//! account of a live run is whatever the mate chose to type into
//! `set_status`, plus a "stuck" note the tick infers from the clock. The
//! steps that would answer "what has it done" stream through ttyld every
//! second (core/activity.rs) and are kept only in memory, for the mate's own
//! box.
//!
//! This module rolls those steps up per claim and writes them down, so the
//! Captain can read a run's progress from facts rather than from prose:
//!
//! - **started**: when the first step of the claim landed, which is later
//!   than `claimed_at` (a session has to spin up first).
//! - **done**: how many steps, commands, file edits and subagents.
//! - **checks**: the test, lint and build commands it ran, and the exit
//!   code each one came back with ([`check_of`]).
//! - **waiting on**: an open approval, ask, merge card or required CI
//!   ([`waiting_line`]) — each one a row ttyld already holds.
//!
//! Everything here is observed: a row exists because a step or a wait did.
//! Nothing in it is the mate's own account of its work, and nothing is
//! inferred from elapsed time. Callers that mix the two must say which is
//! which (see `router_chat::prompt`).
//!
//! Written only while `factory::crew_on`, like the event log and the
//! touches, and pruned with the claim it belongs to.

use rusqlite::{params, Connection, OptionalExtension};
use ttyl_api::api::{CrewRunProgress, StepStatus, SubagentEntry, SubagentEntryKind, ToolKind};

use super::{crew_events, factory, now_ms, truncate, Core};

/// Longest tool line or check command kept.
const MAX_LINE: usize = 200;

/// What one activity frame observed under a claim. Counts, not steps: the
/// steps themselves stay in memory.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Observed {
    pub steps: i64,
    pub commands: i64,
    pub edits: i64,
    pub subagents: i64,
    /// The last tool line of the frame: what the mate is doing now.
    pub last_line: Option<String>,
    /// Checks that finished in this frame: the command and whether it passed.
    pub checks: Vec<(String, bool)>,
}

impl Observed {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// Runners whose commands are worth reporting as checks. A segment counts
/// when it starts with one of these *and* names something that checks
/// ([`CHECK_WORDS`]), so `cargo test` counts and `cargo add serde` does not.
const RUNNERS: [&str; 17] = [
    "cargo", "bun", "bunx", "npm", "pnpm", "yarn", "swift", "go", "make", "just", "pytest",
    "vitest", "jest", "tsc", "eslint", "ruff", "mypy",
];
/// Runners that only ever check, so any invocation counts.
const CHECKERS: [&str; 6] = ["pytest", "vitest", "jest", "tsc", "eslint", "mypy"];
/// What makes a segment a check rather than ordinary work. `fmt` is not
/// here: `cargo fmt` rewrites files and only `cargo fmt --check` checks
/// anything, which [`check_of`] handles on its own.
const CHECK_WORDS: [&str; 9] = [
    "test",
    "tests",
    "typecheck",
    "check",
    "checks",
    "lint",
    "clippy",
    "build",
    "verify",
];

/// The check a command line runs, if any: the segment of it that does the
/// checking, with the shell's own plumbing stripped — a `cd` or `export`
/// before it, environment it sets, and where it sent its output.
///
/// This reads the command as written, so it is a good guess at intent, not
/// proof that anything was verified: what it ran and how that ended is the
/// fact, and the caller should say no more than that.
///
/// A line that runs several checks (`bun run typecheck && bun test`)
/// reports the first.
pub(super) fn check_of(cmd: &str) -> Option<String> {
    for part in cmd.split(['\n', ';', '|']).flat_map(|p| p.split("&&")) {
        let mut words: Vec<&str> = part
            .split_whitespace()
            .map(|w| w.trim_matches(['\'', '"']))
            .filter(|w| !w.is_empty())
            .collect();
        // What the shell does before the command runs: `FOO=bar cargo test`,
        // and `env -u FOO -i cargo test`, both common in this repo's own runs.
        loop {
            match words.first() {
                Some(w) if w.contains('=') && !w.starts_with('-') => {
                    words.remove(0);
                }
                Some(&"env") => {
                    words.remove(0);
                    while let Some(w) = words.first() {
                        if *w == "-u" {
                            words.drain(..2.min(words.len()));
                        } else if w.starts_with('-') || (w.contains('=') && !w.starts_with('-')) {
                            words.remove(0);
                        } else {
                            break;
                        }
                    }
                }
                _ => break,
            }
        }
        // Where it sent its output says nothing about what it checked.
        if let Some(i) = words.iter().position(|w| w.contains('>')) {
            words.truncate(i);
        }
        let Some(&head) = words.first() else { continue };
        let program = head.rsplit('/').next().unwrap_or(head);
        // `gh pr checks` asks GitHub how the change fared, which is a check
        // whoever reads the run cares about just as much.
        if program == "gh" && words.get(1) == Some(&"pr") && words.get(2) == Some(&"checks") {
            return Some(truncate(&words.join(" "), MAX_LINE));
        }
        if !RUNNERS.contains(&program) {
            continue;
        }
        // `--check`-style flags and `run check:i18n` both name their check
        // inside a longer word.
        let names_check = |w: &str| {
            let w = w.trim_start_matches('-');
            w.split([':', '=']).any(|part| CHECK_WORDS.contains(&part))
        };
        let checks = CHECKERS.contains(&program)
            || words.iter().skip(1).any(|w| names_check(w))
            // `cargo fmt` rewrites; only `cargo fmt --check` checks.
            || (words.get(1) == Some(&"fmt") && words.iter().any(|w| *w == "--check"));
        if checks {
            return Some(truncate(&words.join(" "), MAX_LINE));
        }
    }
    None
}

/// What the steps of one activity frame observed. `entries` are the steps it
/// added; `ended` are the (command line, status, exit code) of the steps it
/// closed, which is where a check's result comes from.
pub(super) fn observe(
    entries: &[SubagentEntry],
    ended: &[(Option<String>, Option<StepStatus>, Option<i32>)],
) -> Observed {
    let mut o = Observed {
        steps: entries.len() as i64,
        ..Observed::default()
    };
    for e in entries.iter().filter(|e| e.kind == SubagentEntryKind::Tool) {
        match e.tool_kind {
            Some(ToolKind::Run) => o.commands += 1,
            Some(ToolKind::Edit) => o.edits += 1,
            _ => {}
        }
        if e.text.starts_with("Subagent") {
            o.subagents += 1;
        }
        o.last_line = Some(truncate(e.text.trim(), MAX_LINE));
    }
    for (input, status, exit) in ended {
        // A check's result is its exit code where its agent sent one, and
        // otherwise the status the agent gave the step.
        let passed = match (exit, status) {
            (Some(code), _) => *code == 0,
            (None, Some(StepStatus::Done)) => true,
            (None, Some(StepStatus::Failed)) => false,
            _ => continue,
        };
        if let Some(check) = input.as_deref().and_then(check_of) {
            o.checks.push((check, passed));
        }
    }
    o
}

/// How often a claim's rollup is written while a turn streams. A frame
/// arrives every 120 ms (channel/src/activity.ts); a reader comes along
/// minutes later, so the steps between writes are added up in memory and
/// go down together. A frame that carries a finished check never waits.
pub(super) const FLUSH_MS: i64 = 5_000;

/// What a mate's steps have added up to since the last write.
#[derive(Debug, Clone, Default)]
pub(super) struct Pending {
    seen: Observed,
    written_at: i64,
}

impl Pending {
    /// Takes what should go down now, or None while it can still wait.
    /// `now` past [`FLUSH_MS`] since the last write, or a finished check,
    /// sends it.
    fn due(&mut self, o: &Observed, now: i64) -> Option<Observed> {
        self.seen.steps += o.steps;
        self.seen.commands += o.commands;
        self.seen.edits += o.edits;
        self.seen.subagents += o.subagents;
        self.seen.checks.extend(o.checks.iter().cloned());
        if o.last_line.is_some() {
            self.seen.last_line = o.last_line.clone();
        }
        if self.seen.checks.is_empty() && now - self.written_at < FLUSH_MS {
            return None;
        }
        self.written_at = now;
        Some(std::mem::take(&mut self.seen))
    }
}

/// Rolls `o` into the progress of the claim `mate_id` holds, at most every
/// [`FLUSH_MS`]. A mate holding nothing, or a workspace with the Crew off,
/// records nothing.
pub(super) fn record(db: &Connection, mate_id: &str, pending: &mut Pending, o: &Observed) {
    if o.is_empty() {
        return;
    }
    let Some(o) = pending.due(o, now_ms()) else {
        return;
    };
    let o = &o;
    let Some((claim, n, run)) = claim_of(db, mate_id) else {
        return;
    };
    if !factory::crew_on(db, n) {
        return;
    }
    let now = now_ms();
    let last_check = o.checks.last().map(|(c, ok)| check_line(c, *ok));
    let changed = db
        .execute(
            "UPDATE crew_progress SET
               last_at = ?2,
               steps = steps + ?3,
               commands = commands + ?4,
               edits = edits + ?5,
               subagents = subagents + ?6,
               checks_passed = checks_passed + ?7,
               checks_failed = checks_failed + ?8,
               last_line = COALESCE(?9, last_line),
               last_check = COALESCE(?10, last_check),
               last_check_at = CASE WHEN ?10 IS NULL THEN last_check_at ELSE ?2 END
             WHERE claim = ?1",
            params![
                claim,
                now,
                o.steps,
                o.commands,
                o.edits,
                o.subagents,
                o.checks.iter().filter(|(_, ok)| *ok).count() as i64,
                o.checks.iter().filter(|(_, ok)| !*ok).count() as i64,
                o.last_line,
                last_check,
            ],
        )
        .unwrap_or(0);
    if changed == 0 {
        let _ = db.execute(
            "INSERT OR IGNORE INTO crew_progress
               (claim, workspace, run, mate_id, first_at, last_at, steps, commands, edits,
                subagents, checks_passed, checks_failed, last_line, last_check, last_check_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                     CASE WHEN ?13 IS NULL THEN NULL ELSE ?5 END)",
            params![
                claim,
                n,
                run,
                mate_id,
                now,
                o.steps,
                o.commands,
                o.edits,
                o.subagents,
                o.checks.iter().filter(|(_, ok)| *ok).count() as i64,
                o.checks.iter().filter(|(_, ok)| !*ok).count() as i64,
                o.last_line,
                last_check,
            ],
        );
    }
    // A check that finished is worth a line of its own in the log and the
    // mates' feeds: it is the one step of a run whose outcome another stage
    // acts on.
    for (check, ok) in &o.checks {
        crew_events::record(
            db,
            n,
            "checked",
            Some(mate_id),
            Some(&run),
            &check_line(check, *ok),
        );
    }
}

fn check_line(check: &str, ok: bool) -> String {
    format!("`{check}` {}", if ok { "passed" } else { "failed" })
}

/// The claim `mate_id` holds now, as `(claim id, workspace, run)`.
fn claim_of(db: &Connection, mate_id: &str) -> Option<(String, u32, String)> {
    db.query_row(
        "SELECT id, workspace, run FROM crew_claims
         WHERE mate_id = ?1 AND state = 'claimed'
         ORDER BY (stage = 'direct'), claimed_at DESC, rowid DESC LIMIT 1",
        [mate_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()
    .ok()
    .flatten()
}

/// What the holder of claim `claim` is waiting on, in the words a reader
/// needs, or None when nothing holds it. Every arm is a row ttyld keeps,
/// so this is observed: none of it is guessed from how long the claim has
/// been quiet.
pub(super) fn waiting_line(
    db: &Connection,
    claim: &str,
    run: &str,
    mate_id: &str,
) -> Option<String> {
    if super::crew_review_ci::waiting(db, claim) {
        return Some("required CI".into());
    }
    let merge: Option<(String, i64)> = db
        .query_row(
            "SELECT repo, number FROM merges WHERE run = ?1 AND resolved_at IS NULL
             ORDER BY created_at DESC LIMIT 1",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten();
    if let Some((repo, number)) = merge {
        return Some(format!("the owner to merge {repo}#{number}"));
    }
    let tool: Option<String> = db
        .query_row(
            "SELECT tool_name FROM approvals WHERE mate_id = ?1 AND resolved_at IS NULL
             ORDER BY created_at DESC LIMIT 1",
            [mate_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(tool) = tool {
        return Some(format!("the owner to allow {tool}"));
    }
    let asked: Option<String> = db
        .query_row(
            "SELECT text FROM router_chat WHERE run = ?1 AND kind = 'ask' AND state = 'open'
               AND ask_mate = ?2 ORDER BY created_at DESC LIMIT 1",
            params![run, mate_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(text) = asked {
        return Some(format!(
            "an answer from the owner: {}",
            truncate(&factory::first_line(&text), 80)
        ));
    }
    let needs: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM crew_tasks WHERE run = ?1 AND state = 'waiting'",
            [run],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if needs > 0 {
        return Some(format!(
            "{needs} other task{} of this run",
            if needs == 1 { "" } else { "s" }
        ));
    }
    None
}

/// How a run's live claims are going, newest claim first. Empty when the
/// run has no claim anyone has worked under yet.
pub(super) fn of_run(db: &Connection, run: &str) -> Vec<CrewRunProgress> {
    let Ok(mut stmt) = db.prepare(
        "SELECT c.id, c.stage, c.mate_id, p.first_at, p.last_at, p.steps, p.commands, p.edits,
                p.subagents, p.checks_passed, p.checks_failed, p.last_check, p.last_check_at,
                p.last_line
         FROM crew_claims c JOIN crew_progress p ON p.claim = c.id
         WHERE c.run = ?1 AND c.state = 'claimed'
         ORDER BY c.claimed_at DESC, c.rowid DESC",
    ) else {
        return Vec::new();
    };
    let rows: Vec<CrewRunProgress> = stmt
        .query_map([run], |r| {
            let claim: String = r.get(0)?;
            let mate_id: String = r.get(2)?;
            Ok(CrewRunProgress {
                run: run.to_owned(),
                stage: r.get(1)?,
                mate_id: mate_id.clone(),
                started_at: r.get(3)?,
                last_at: r.get(4)?,
                steps: r.get(5)?,
                commands: r.get(6)?,
                edits: r.get(7)?,
                subagents: r.get(8)?,
                checks_passed: r.get(9)?,
                checks_failed: r.get(10)?,
                last_check: r.get(11)?,
                last_check_at: r.get(12)?,
                last_line: r.get(13)?,
                waiting_on: waiting_line(db, &claim, run, &mate_id),
            })
        })
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    rows
}

/// One line per live claim of `run`, for a reader that wants prose: what
/// its holder started, has done, last ran and waits on. Every number comes
/// from the mate's own steps.
pub(super) fn lines(
    db: &Connection,
    run: &str,
    now: i64,
    label: impl Fn(&str) -> String,
) -> Vec<String> {
    of_run(db, run)
        .into_iter()
        .map(|p| {
            let mut s = format!(
                "{} in {}: working {}, {} steps",
                label(&p.mate_id),
                p.stage,
                span(now - p.started_at),
                p.steps
            );
            if p.commands > 0 {
                s.push_str(&format!(", {} commands", p.commands));
            }
            if p.edits > 0 {
                s.push_str(&format!(", {} file edits", p.edits));
            }
            if p.subagents > 0 {
                s.push_str(&format!(", {} subagents", p.subagents));
            }
            if p.checks_passed + p.checks_failed > 0 {
                s.push_str(&format!(
                    "; checks {} passed, {} failed",
                    p.checks_passed, p.checks_failed
                ));
            }
            if let (Some(check), Some(at)) = (&p.last_check, p.last_check_at) {
                s.push_str(&format!("; last {check} {} ago", span(now - at)));
            }
            if let Some(line) = &p.last_line {
                s.push_str(&format!(
                    "; last step `{line}` {} ago",
                    span(now - p.last_at)
                ));
            }
            if let Some(w) = &p.waiting_on {
                s.push_str(&format!("; waiting on {w}"));
            }
            s
        })
        .collect()
}

/// `2h 05m`, `35m`, `4m`, `just now`.
fn span(ms: i64) -> String {
    let m = (ms / 60_000).max(0);
    if m >= 60 {
        format!("{}h {:02}m", m / 60, m % 60)
    } else if m == 0 {
        "under a minute".to_owned()
    } else {
        format!("{m}m")
    }
}

/// Drops the progress of claims that are gone, and of workspaces past
/// retention.
pub(super) fn prune(db: &Connection, n: u32, now: i64) {
    let _ = db.execute(
        "DELETE FROM crew_progress WHERE workspace = ?1 AND last_at < ?2",
        params![n, now - crew_events::KEEP_MS],
    );
    let _ = db.execute(
        "DELETE FROM crew_progress WHERE claim NOT IN (SELECT id FROM crew_claims)",
        [],
    );
}

impl Core {
    /// A run's progress for `GET /v1/crew/runs/{run}/progress`.
    pub fn crew_run_progress(&self, run: &str) -> Vec<CrewRunProgress> {
        of_run(&self.lock().db, run)
    }
}
