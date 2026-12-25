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

use super::{crew_events, crew_waits, factory, now_ms, truncate, Core};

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
    /// Checks that finished in this frame, and how each ended.
    pub checks: Vec<(String, Verdict)>,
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
/// Flags that mean the runner never got as far as checking: it compiled
/// without running (`--no-run`), printed help, or sat watching.
const NOT_REALLY: [&str; 6] = ["--no-run", "--help", "-h", "--list", "--watch", "--dry-run"];

/// How a check ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Verdict {
    Passed,
    Failed,
    /// It ran and ttyld cannot say how it ended: the exit code belongs to
    /// something else on the line (a pipeline, a `|| true`, a `; echo`), it
    /// went to the background, or the agent reports no exit code at all. A
    /// check with no verdict is reported as having run, never as passed:
    /// claiming a green test run that was red is the one failure this is
    /// most likely to be trusted on.
    Ran,
}

/// A check found in a command line: what ran, and whether the step's own
/// exit code is that command's to claim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Check {
    pub line: String,
    /// The check is the last thing the line runs, so the step's result is
    /// its result. False for a pipeline, a chain that goes on after it, a
    /// background run, or anything after a heredoc this stopped reading at.
    pub owns_result: bool,
    /// It is the only check on the line. The step's output is the whole
    /// line's, so with two checks on one line there is no telling whose
    /// words are whose: `cargo test …; bun run lint …` prints cargo's
    /// `test result: ok.` and eslint's unmarked `✖ 3 problems`, and reading
    /// that output would call the lint passed.
    pub only_check: bool,
    /// Every filter after it leaves its output whole. `| head -60` drops
    /// the end, where a runner puts its summary, and every `grep` drops
    /// whatever did not match the pattern — which is where the failure
    /// usually is. What is left cannot vouch for a pass, though a failure
    /// it does show is real.
    pub keeps_end: bool,
}

/// One runnable piece of a command line, and whether anything runs after it.
struct Seg {
    words: Vec<String>,
    /// Nothing else on the line runs once this does.
    last: bool,
}

/// A command line's runnable segments, split on `;`, `|`, `&`, `&&`, `||`
/// and newlines **outside quotes**.
///
/// Quoting is why this is not a `split`: `git commit -m "… cargo test …"`,
/// `grep -rn "cargo test|bun test" docs` and a `gh pr create --body` whose
/// heredoc lists this repo's check commands all carry the words of a check
/// that nothing ran, on the exit code of git, grep or gh. Reading those as
/// checks would mark a run verified by a commit message.
///
/// A heredoc body is not parsed at all: at an unquoted `<<` this stops, and
/// what it has is marked as not owning the line's result.
fn segments(cmd: &str) -> Vec<Seg> {
    // Each segment's words and the separator that ended it, if any.
    let mut out: Vec<(Vec<String>, Option<char>)> = Vec::new();
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut quote: Option<char> = None;
    let mut stopped = false;
    let mut chars = cmd.chars().peekable();
    let push_word = |word: &mut String, words: &mut Vec<String>| {
        if !word.is_empty() {
            words.push(std::mem::take(word));
        }
    };
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else if c == '\\' && q == '"' {
                chars.next();
            } else {
                word.push(c);
            }
            continue;
        }
        match c {
            '\'' | '"' => {
                quote = Some(c);
                // A quoted run is still part of this word, but its contents
                // are text: `-m"…"` keeps the flag, drops the message.
                push_word(&mut word, &mut words);
                words.push(String::new());
            }
            '\\' => {
                chars.next();
            }
            '<' if chars.peek() == Some(&'<') => {
                stopped = true;
                break;
            }
            // `2>&1` and `&>log`: an `&` that belongs to a redirection is
            // not a separator, and splitting there would leave `1` standing
            // as the next command in the pipeline.
            '&' if word.ends_with('>') || chars.peek() == Some(&'>') => word.push(c),
            ';' | '\n' | '|' | '&' => {
                while chars.peek() == Some(&c) {
                    chars.next();
                }
                push_word(&mut word, &mut words);
                if !words.is_empty() {
                    out.push((std::mem::take(&mut words), Some(c)));
                }
            }
            c if c.is_whitespace() => push_word(&mut word, &mut words),
            c => word.push(c),
        }
    }
    push_word(&mut word, &mut words);
    if !words.is_empty() {
        out.push((words, None));
    }
    let n = out.len();
    out.into_iter()
        .enumerate()
        .map(|(i, (words, sep))| Seg {
            words,
            // `&` after it sent it to the background, so the line answered
            // before the command did and its status is not the command's.
            last: i + 1 == n && !stopped && sep != Some('&'),
        })
        .collect()
}

/// What the shell does before a command runs, dropped: `FOO=bar cargo test`,
/// `env -u FOO -i cargo test`, and where it sent its output.
fn program_and_args(mut words: Vec<String>) -> Vec<String> {
    loop {
        match words.first().map(String::as_str) {
            Some(w) if w.contains('=') && !w.starts_with('-') => {
                words.remove(0);
            }
            Some("env") => {
                words.remove(0);
                while let Some(w) = words.first().map(String::as_str) {
                    if w == "-u" {
                        words.drain(..2.min(words.len()));
                    } else if w.starts_with('-') || w.contains('=') {
                        words.remove(0);
                    } else {
                        break;
                    }
                }
            }
            _ => break,
        }
    }
    if let Some(i) = words.iter().position(|w| w.contains('>')) {
        words.truncate(i);
    }
    words.retain(|w| !w.is_empty());
    words
}

/// The check a command line runs, if any, and whether the line's own result
/// belongs to it.
///
/// The **last** check on the line is the one reported, because the line's
/// exit code is the last thing it ran. This reads the command as written, so
/// it is a good guess at intent, not proof that anything was verified: what
/// it ran and how that ended is the fact, and the caller should say no more.
pub(super) fn check_of(cmd: &str) -> Option<Check> {
    let segs = segments(cmd);
    let mut found: Option<(usize, Check)> = None;
    let mut checks = 0usize;
    for (i, seg) in segs.iter().enumerate() {
        let words = program_and_args(seg.words.clone());
        let Some(head) = words.first() else { continue };
        let program = head.rsplit('/').next().unwrap_or(head);
        let line = || Check {
            line: truncate(&words.join(" "), MAX_LINE),
            owns_result: seg.last,
            // Filled in once the whole line has been read.
            only_check: true,
            keeps_end: true,
        };
        // `gh pr checks` asks GitHub how the change fared, which is a check
        // whoever reads the run cares about just as much. No other `gh`
        // counts: a PR body or comment may quote any command there is.
        if program == "gh" {
            if words.get(1).map(String::as_str) == Some("pr")
                && words.get(2).map(String::as_str) == Some("checks")
            {
                checks += 1;
                found = Some((i, line()));
            }
            continue;
        }
        if !RUNNERS.contains(&program) {
            continue;
        }
        if words.iter().any(|w| NOT_REALLY.contains(&w.as_str())) {
            continue;
        }
        // A `--check`-style flag and `run check:i18n` both name their check
        // inside a longer word.
        let names_check = |w: &String| {
            w.trim_start_matches('-')
                .split([':', '='])
                .any(|part| CHECK_WORDS.contains(&part))
        };
        let second = words.get(1).map(String::as_str);
        let is_check = CHECKERS.contains(&program)
            || words.iter().skip(1).any(names_check)
            // `cargo fmt` rewrites; only `cargo fmt --check` checks.
            || (second == Some("fmt") && words.iter().any(|w| w == "--check"));
        if is_check {
            checks += 1;
            found = Some((i, line()));
        }
    }
    let (at, mut check) = found?;
    check.only_check = checks == 1;
    check.keeps_end = segs[at + 1..]
        .iter()
        .all(|s| keeps_end(&program_and_args(s.words.clone())));
    Some(check)
}

/// Whether a filter in the pipeline after a check leaves the whole of its
/// output in place. `tail` keeps the end by definition, where a summary is.
///
/// `grep` does not, however it is spelled: it keeps the lines that match a
/// pattern and drops every other, so the line that would have shown the
/// failure is gone unless the pattern happened to catch it. A test binary
/// that aborts prints no `test result:` line at all, so
/// `cargo test 2>&1 | grep "test result"` leaves only the earlier green
/// summaries; `bun test 2>&1 | grep -E "pass|fail"` drops the ` 1 error`
/// line bun exits 1 on. Both read as passed while the run was red.
fn keeps_end(words: &[String]) -> bool {
    let Some(head) = words.first() else {
        return true;
    };
    matches!(
        head.rsplit('/').next().unwrap_or(head),
        "tail" | "cat" | "tee" | "sort" | "uniq" | "wc"
    )
}

/// What a command step's output says about whether it has even finished.
/// A backgrounded Claude Code `Bash` call comes back at once, not as an
/// error, so its step ends `done` while the command is still running: a
/// `cargo test` read as passed there would be read as passed before it ran.
fn backgrounded(output: &str) -> bool {
    let head = output.trim_start();
    head.starts_with("Command running in background")
        || head.starts_with("Command was moved to the background")
}

/// What a check said about itself as it finished. Read when the line's
/// exit code is not the check's to claim — which is almost every real
/// line, since `cargo test … 2>&1 | tail -40` and `bun test src | grep` are
/// how these runs are actually written, and a pipeline's status is its last
/// stage's — or when the agent reports no result at all.
///
/// This is the command's own words, so it is observed in the same way an
/// exit code is. Four things keep it from calling a red run green, each one
/// a shape that reproduced before it was there:
///
/// - **Failures win.** A run that printed both (one test binary green,
///   another red) reads as failed, and so does one whose own runner says
///   `error: 1 target failed:` after several green summaries — which is what
///   `cargo test --no-fail-fast` leaves in the 4000 characters ttyld keeps
///   (`activity::printed`) once the failing target has scrolled out.
/// - **Every count, not the first.** bun prints a summary per suite, so one
///   line can carry `0 fail` and `3 fail`; any non-zero count fails. Its
///   `N error` line counts too: bun exits 1 on an unhandled error with
///   `0 fail`.
/// - **One check per line.** The output is the whole line's, so with two
///   checks on it there is no telling whose words are whose
///   ([`Check::only_check`]).
/// - **A pass needs the whole output** ([`Check::keeps_end`]), because the
///   line that would have shown the failure need not be the one a filter
///   kept. A failure that got printed is real whatever the pipeline did to
///   the rest.
/// - **A failing line never prints a pass.** When the agent says the line
///   itself came back non-zero, something on it went wrong, and output
///   that reads green is not enough to say it was not the check.
///
/// A marker this doesn't know leaves the check with no verdict rather than
/// a guess.
const FAIL_MARKS: [&str; 4] = [
    "test result: FAILED",
    // A `src/x.ts(3,1): error TS2322` line, which does not start with `error:`.
    "error TS",
    // `cargo fmt --check` names each file it would rewrite.
    "Diff in ",
    // `gh pr checks`.
    "Some checks were not successful",
];
const PASS_MARKS: [&str; 2] = ["test result: ok.", "All checks were successful"];

fn printed_verdict(out: &str) -> Option<bool> {
    if FAIL_MARKS.iter().any(|m| out.contains(m)) {
        return Some(false);
    }
    let mut counted = None;
    for line in out.lines() {
        let line = line.trim();
        // Cargo's own summary of a run that went on past a failure:
        // `error: 1 target failed:` after several green `test result: ok.`
        // lines, with the failing target's own line already scrolled out of
        // the 4000 characters ttyld keeps. `error: could not compile` and
        // `error: test failed` are the same rule.
        if line.starts_with("error:") {
            return Some(false);
        }
        // Bun counts its own, and a suite can print several summaries on one
        // line (`bun test src …; bun test …`): any non-zero count fails, and
        // only all-zero counts pass.
        for suffix in [" fail", " error"] {
            if let Some(n) = line.strip_suffix(suffix) {
                if let Ok(n) = n.trim().parse::<u32>() {
                    if n > 0 {
                        return Some(false);
                    }
                    counted = Some(true);
                }
            }
        }
    }
    if counted == Some(true) {
        return Some(true);
    }
    if PASS_MARKS.iter().any(|m| out.contains(m)) {
        return Some(true);
    }
    None
}

/// How a finished command step's check ended. `done_means_zero` says the
/// agent sends an exit code only when a command fails, so a step it calls
/// done exited 0 — true of Claude Code (`claudeEnd`,
/// channel/src/activity.ts), not of agents that report a tool call complete
/// whatever the command did.
fn verdict(
    status: Option<StepStatus>,
    exit: Option<i32>,
    output: Option<&str>,
    check: &Check,
    done_means_zero: bool,
) -> Option<Verdict> {
    let &Check {
        owns_result,
        only_check,
        keeps_end,
        ..
    } = check;
    if output.is_some_and(backgrounded) {
        return Some(Verdict::Ran);
    }
    // What the whole line came back as, where the agent says.
    let line = match (exit, status) {
        (Some(code), _) => Some(code == 0),
        (None, Some(StepStatus::Failed)) => Some(false),
        (None, Some(StepStatus::Done)) if done_means_zero => Some(true),
        // An agent that reports a tool call complete whatever the command
        // did has told us nothing; the step still ended.
        (None, Some(StepStatus::Done)) => None,
        // Still running, or a status this build doesn't know: no check yet.
        _ => return None,
    };
    if let (true, Some(ok)) = (owns_result, line) {
        return Some(if ok { Verdict::Passed } else { Verdict::Failed });
    }
    // Either the line's result is not the check's, or the agent gave none:
    // ask the check what it printed. Only when it is the one check on the
    // line, since the output is the whole line's.
    if !only_check {
        return Some(Verdict::Ran);
    }
    match output.and_then(printed_verdict) {
        Some(false) => Some(Verdict::Failed),
        // A failure that got printed is real whatever the pipeline did to
        // the rest; a pass is only as good as what is left of the output,
        // and is never read off a line the agent says came back non-zero.
        Some(true) if keeps_end && line != Some(false) => Some(Verdict::Passed),
        _ => Some(Verdict::Ran),
    }
}

/// What one activity frame's steps observed. `entries` are the steps it
/// added; `ended` are the command steps it closed, which is where a check's
/// verdict comes from. `done_means_zero` is the agent's reporting (see
/// [`verdict`]).
pub(super) fn observe(
    entries: &[SubagentEntry],
    ended: &[Ended],
    done_means_zero: bool,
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
    for (input, status, exit, output) in ended {
        let Some(check) = input.as_deref().and_then(check_of) else {
            continue;
        };
        if let Some(v) = verdict(*status, *exit, output.as_deref(), &check, done_means_zero) {
            o.checks.push((check.line, v));
        }
    }
    o
}

/// A command step an activity frame closed: its command line, the status
/// and exit code its agent gave it, and what it printed.
pub(super) type Ended = (
    Option<String>,
    Option<StepStatus>,
    Option<i32>,
    Option<String>,
);

/// How often a claim's rollup is written while a turn streams. A frame
/// arrives every 120 ms (channel/src/activity.ts); a reader comes along
/// minutes later, so the steps between writes are added up in memory and go
/// down together. A finished check never waits, nor does the end of a turn
/// or a change of claim.
pub(super) const FLUSH_MS: i64 = 5_000;

/// What a mate's steps have added up to since the last write, and the claim
/// they belong to.
///
/// The claim is remembered rather than looked up at the write, because a
/// mate hands off and takes new work between frames: the tail of a turn is
/// the old claim's work, and must not land on the new claim's row under the
/// wrong `first_at`.
#[derive(Debug, Clone, Default)]
pub(super) struct Pending {
    /// `(claim id, workspace, run)` the buffered steps belong to.
    on: Option<(String, u32, String)>,
    seen: Observed,
    written_at: i64,
}

impl Pending {
    /// Adds `o` and says what should go down now: `now` past [`FLUSH_MS`]
    /// since the last write, a finished check, or `force` (the turn ended,
    /// or the claim changed) sends it.
    fn take(&mut self, o: &Observed, now: i64, force: bool) -> Option<Observed> {
        self.seen.steps += o.steps;
        self.seen.commands += o.commands;
        self.seen.edits += o.edits;
        self.seen.subagents += o.subagents;
        self.seen.checks.extend(o.checks.iter().cloned());
        if o.last_line.is_some() {
            self.seen.last_line.clone_from(&o.last_line);
        }
        if self.seen.is_empty() {
            return None;
        }
        if !force && self.seen.checks.is_empty() && now - self.written_at < FLUSH_MS {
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
    let holds = claim_of(db, mate_id);
    let same = pending.on.as_ref().map(|(c, ..)| c) == holds.as_ref().map(|(c, ..)| c);
    // The claim changed under the buffer: what is in it is the old claim's.
    if !same && pending.on.is_some() {
        flush(db, pending);
        // The new claim's first step goes down at once, so `first_at` is
        // when it started rather than up to FLUSH_MS later.
        pending.written_at = 0;
    }
    let Some(holds) = holds else { return };
    pending.on = Some(holds);
    let now = now_ms();
    if let Some(due) = pending.take(o, now, false) {
        write(db, pending.on.as_ref(), &due, now);
    }
}

/// Writes whatever is buffered, whatever the clock says: the turn ended, or
/// the claim changed. Without this the last up-to-[`FLUSH_MS`] of a turn —
/// where the handoff and the checks before it are — would wait in memory
/// for a frame that may never come, and go with a restart.
pub(super) fn flush(db: &Connection, pending: &mut Pending) {
    let now = now_ms();
    if let Some(due) = pending.take(&Observed::default(), now, true) {
        write(db, pending.on.as_ref(), &due, now);
    }
    pending.on = None;
}

fn write(db: &Connection, on: Option<&(String, u32, String)>, o: &Observed, now: i64) {
    let Some((claim, n, run)) = on else { return };
    let (n, run) = (*n, run.as_str());
    if !factory::crew_on(db, n) {
        return;
    }
    let mate_id: Option<String> = db
        .query_row(
            "SELECT mate_id FROM crew_claims WHERE id = ?1",
            [claim],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let Some(mate_id) = mate_id else { return };
    let count = |want: Verdict| o.checks.iter().filter(|(_, v)| *v == want).count() as i64;
    let last_check = o.checks.last().map(|(c, v)| check_line(c, *v));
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
               checks_ran = checks_ran + ?9,
               last_line = COALESCE(?10, last_line),
               last_check = COALESCE(?11, last_check),
               last_check_at = CASE WHEN ?11 IS NULL THEN last_check_at ELSE ?2 END
             WHERE claim = ?1",
            params![
                claim,
                now,
                o.steps,
                o.commands,
                o.edits,
                o.subagents,
                count(Verdict::Passed),
                count(Verdict::Failed),
                count(Verdict::Ran),
                o.last_line,
                last_check,
            ],
        )
        .unwrap_or(0);
    if changed == 0 {
        let _ = db.execute(
            "INSERT OR IGNORE INTO crew_progress
               (claim, workspace, run, mate_id, first_at, last_at, steps, commands, edits,
                subagents, checks_passed, checks_failed, checks_ran, last_line, last_check,
                last_check_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                     CASE WHEN ?14 IS NULL THEN NULL ELSE ?5 END)",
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
                count(Verdict::Passed),
                count(Verdict::Failed),
                count(Verdict::Ran),
                o.last_line,
                last_check,
            ],
        );
    }
    // A check that finished is worth a line of its own in the log and the
    // mates' feeds: it is the one step of a run whose outcome another stage
    // acts on.
    for (check, v) in &o.checks {
        crew_events::record(
            db,
            n,
            "checked",
            Some(&mate_id),
            Some(run),
            &check_line(check, *v),
        );
    }
}

fn check_line(check: &str, v: Verdict) -> String {
    let how = match v {
        Verdict::Passed => "passed",
        Verdict::Failed => "failed",
        // Never "passed": see [`Verdict::Ran`].
        Verdict::Ran => "ran, with no result ttyld can read",
    };
    format!("`{check}` {how}")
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

/// What the holder of claim `claim` waits on: the kind of wait, and the
/// note that came with it, kept apart.
///
/// The kind is observed — ttyld parked the claim on it (core/crew_waits.rs)
/// — but the note usually is not: for an `owner` wait it is the mate's own
/// `set_status blocked` question, and for `tasks` and `time` the note its
/// `wait` call gave. So the two are returned separately, and a reader that
/// promises "nothing the mate said about itself" can show the kind and
/// attribute the note.
pub(super) fn waiting_line(db: &Connection, claim: &str) -> (Option<String>, Option<String>) {
    let Some((kind, note)): Option<(Option<String>, String)> = db
        .query_row(
            "SELECT wait_kind, COALESCE(wait_note, '') FROM crew_claims WHERE id = ?1",
            [claim],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten()
    else {
        return (None, None);
    };
    let Some(kind) = kind else {
        return (None, None);
    };
    let what = match kind.as_str() {
        crew_waits::OWNER => "the owner",
        crew_waits::MERGE => "a merge",
        crew_waits::CI => "required CI",
        crew_waits::TASKS => "other tasks of this run",
        crew_waits::TIME => "a set time",
        other => other,
    };
    let note = match note.trim() {
        "" => None,
        n => Some(truncate(&factory::first_line(n), 100)),
    };
    (Some(what.to_owned()), note)
}

/// How a run's live claims are going, newest claim first. Empty when the
/// run has no claim anyone has worked under yet.
pub(super) fn of_run(db: &Connection, run: &str) -> Vec<CrewRunProgress> {
    let Ok(mut stmt) = db.prepare(
        "SELECT c.id, c.stage, c.mate_id, p.first_at, p.last_at, p.steps, p.commands, p.edits,
                p.subagents, p.checks_passed, p.checks_failed, p.checks_ran, p.last_check,
                p.last_check_at, p.last_line
         FROM crew_claims c JOIN crew_progress p ON p.claim = c.id
         WHERE c.run = ?1 AND c.state = 'claimed'
         ORDER BY c.claimed_at DESC, c.rowid DESC",
    ) else {
        return Vec::new();
    };
    let rows: Vec<CrewRunProgress> = stmt
        .query_map([run], |r| {
            let claim: String = r.get(0)?;
            let (waiting_on, waiting_note) = waiting_line(db, &claim);
            Ok(CrewRunProgress {
                run: run.to_owned(),
                stage: r.get(1)?,
                mate_id: r.get(2)?,
                started_at: r.get(3)?,
                last_at: r.get(4)?,
                steps: r.get(5)?,
                commands: r.get(6)?,
                edits: r.get(7)?,
                subagents: r.get(8)?,
                checks_passed: r.get(9)?,
                checks_failed: r.get(10)?,
                checks_ran: r.get(11)?,
                last_check: r.get(12)?,
                last_check_at: r.get(13)?,
                last_line: r.get(14)?,
                waiting_on,
                waiting_note,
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
/// from the mate's own steps; the one thing the mate wrote is attributed.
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
            if p.checks_passed + p.checks_failed + p.checks_ran > 0 {
                s.push_str(&format!(
                    "; checks {} passed, {} failed",
                    p.checks_passed, p.checks_failed
                ));
                if p.checks_ran > 0 {
                    s.push_str(&format!(
                        ", {} ran with no result ttyld can read",
                        p.checks_ran
                    ));
                }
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
                if let Some(n) = &p.waiting_note {
                    s.push_str(&format!(" (the mate's own note: {n})"));
                }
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
