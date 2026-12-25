//! What a claim's holder has done, read off its own tool steps
//! (core/crew_progress.rs).

use super::crew_queue::{free, review_profile, taken_by, team_on};
use super::*;
use crate::core::crew_progress::{self, check_of};
use ttyl_api::api::{StepStatus, StepUpdate, SubagentEntry, SubagentEntryKind, ToolKind};

/// `check_of`'s line, for the cases that only care what was recognised.
fn found(cmd: &str) -> Option<String> {
    check_of(cmd).map(|c| c.line)
}

/// Whether the line's own exit code is the check's to claim.
fn owns(cmd: &str) -> Option<bool> {
    check_of(cmd).map(|c| c.owns_result)
}

#[test]
fn checks_are_told_from_ordinary_commands() {
    assert_eq!(
        found("cargo test --workspace").as_deref(),
        Some("cargo test --workspace")
    );
    assert_eq!(
        found("cargo fmt --all --check").as_deref(),
        Some("cargo fmt --all --check")
    );
    assert_eq!(
        found("cargo clippy -- -D warnings").as_deref(),
        Some("cargo clippy -- -D warnings")
    );
    assert_eq!(
        found("bun run typecheck").as_deref(),
        Some("bun run typecheck")
    );
    assert_eq!(found("swift test").as_deref(), Some("swift test"));
    assert_eq!(found("pytest -q").as_deref(), Some("pytest -q"));
    assert_eq!(
        found("gh pr checks 1055").as_deref(),
        Some("gh pr checks 1055")
    );
    // The checking segment is what gets reported, not the whole line.
    assert_eq!(
        found("cd app && bun test src").as_deref(),
        Some("bun test src")
    );
    // A runner doing something else, and commands no runner leads.
    assert_eq!(found("cargo add serde"), None);
    assert_eq!(found("git status"), None);
    assert_eq!(found("gh pr view 1055"), None);
    assert_eq!(found("ls && cat README.md"), None);
    // A path to the runner still counts, and is reported as it was run.
    assert_eq!(
        found("/opt/homebrew/bin/bun test").as_deref(),
        Some("/opt/homebrew/bin/bun test")
    );
    // A runner that never gets as far as checking.
    assert_eq!(found("cargo test --workspace --no-run"), None);
    assert_eq!(found("cargo test --help"), None);
    assert_eq!(found("bun test --watch src"), None);
}

/// The shell plumbing these runs are written with in practice — checked
/// against 6,701 real `Bash` commands from this workspace's own mate
/// sessions, where every one of these shapes turns up.
#[test]
fn the_shell_s_own_plumbing_is_stripped_from_a_check() {
    assert_eq!(
        found("bun run typecheck > /tmp/t.log 2>&1").as_deref(),
        Some("bun run typecheck")
    );
    // The environment it was given is not part of what ran.
    assert_eq!(
        found("CARGO_INCREMENTAL=0 cargo test -p ttyld").as_deref(),
        Some("cargo test -p ttyld")
    );
    assert_eq!(
        found("env -u TTYL_ARTIFACTS -u TTYL_HUB cargo test --workspace").as_deref(),
        Some("cargo test --workspace")
    );
    assert_eq!(
        found("export PATH=\"$HOME/.cargo/bin:$PATH\"; cd /r && cargo clippy -p ttyld --tests")
            .as_deref(),
        Some("cargo clippy -p ttyld --tests")
    );
    // A check named inside a longer word.
    assert_eq!(
        found("bun run check:i18n").as_deref(),
        Some("bun run check:i18n")
    );
    // `cargo fmt` rewrites files; only `--check` checks anything. Both are
    // common in these runs, and reporting the first as a check that passed
    // would credit the mate with a verification it never ran.
    assert_eq!(found("cargo fmt --all"), None);
    assert_eq!(found("cargo fmt"), None);
    assert_eq!(
        found("cargo fmt --all --check").as_deref(),
        Some("cargo fmt --all --check")
    );
    // `gh`, only for the subcommand that asks about checks.
    assert_eq!(
        found("gh pr checks 1053 2>&1").as_deref(),
        Some("gh pr checks 1053")
    );
    assert_eq!(
        found("gh pr checks 1046 --repo warpy-ai/ttyl 2>/dev/null").as_deref(),
        Some("gh pr checks 1046 --repo warpy-ai/ttyl")
    );
    assert_eq!(found("gh pr comment 943 --body 'Test evidence'"), None);
    assert_eq!(found("gh pr create --title \"Build the thing\""), None);
}

/// A command quoted inside another command is text, not a check. Reading it
/// as one would record a run as verified by its own commit message, on
/// git's exit code.
#[test]
fn a_check_quoted_inside_another_command_is_not_a_check() {
    assert_eq!(
        found("git commit -m \"Fix it: cargo test --workspace passes\""),
        None
    );
    assert_eq!(found("grep -rn \"cargo test|bun test\" docs"), None);
    assert_eq!(found("rg 'bun test|cargo build' ."), None);
    assert_eq!(found("echo 'run cargo test --workspace first'"), None);
    // A heredoc body: this stops reading at `<<` rather than parsing it.
    let body = "gh pr create --base main --body \"$(cat <<'EOF'\n## Verification\ncargo test --workspace && cargo fmt --all --check\nEOF\n)\"";
    assert_eq!(found(body), None);
    assert_eq!(
        found("cat > notes.md <<'EOF'\ncargo test --workspace\nEOF"),
        None
    );
    // The real command still reads, with its own quoted argument intact.
    assert_eq!(
        found("cargo test -p ttyld --lib -- --nocapture").as_deref(),
        Some("cargo test -p ttyld --lib -- --nocapture")
    );
}

/// Whether the line's exit code is the check's. A pipeline's status is its
/// last stage's, and `|| true` and `; echo` swallow a failure outright, so
/// a red `cargo test … | tail` comes back exit 0 and must never read as
/// passed.
#[test]
fn a_line_s_exit_code_is_only_the_check_s_when_nothing_follows_it() {
    assert_eq!(owns("cargo test --workspace"), Some(true));
    assert_eq!(owns("cd app && bun test src"), Some(true));
    assert_eq!(owns("cargo test --workspace 2>&1 | tail -20"), Some(false));
    assert_eq!(owns("cargo test || true"), Some(false));
    assert_eq!(owns("cargo test; echo done"), Some(false));
    assert_eq!(owns("cargo test --workspace &"), Some(false));
    assert_eq!(owns("cargo test | grep -E '^test result'"), Some(false));
    // The last check on the line is the one reported, since the line's exit
    // code is the last thing it ran.
    let c = check_of("bun run typecheck && bun test src").unwrap();
    assert_eq!((c.line.as_str(), c.owns_result), ("bun test src", true));
}

/// A check with no verdict is reported as having run, never as passed.
#[test]
fn a_check_ttyld_cannot_read_is_never_passed() {
    use crate::core::crew_progress::{observe, Verdict};
    let ended = |cmd: &str, status, exit, output: Option<&str>| {
        observe(
            &[],
            &[(
                Some(cmd.to_owned()),
                Some(status),
                exit,
                output.map(str::to_owned),
            )],
            true,
        )
        .checks
    };
    // Claude Code sends an exit code only on failure, so a done command
    // exited 0 — but only when the line's result is the check's.
    assert_eq!(
        ended("cargo test --workspace", StepStatus::Done, None, None),
        [("cargo test --workspace".to_owned(), Verdict::Passed)]
    );
    assert_eq!(
        ended(
            "cargo test --workspace 2>&1 | tail -40",
            StepStatus::Done,
            None,
            None
        ),
        [("cargo test --workspace".to_owned(), Verdict::Ran)]
    );
    assert_eq!(
        ended(
            "cargo test --workspace",
            StepStatus::Failed,
            Some(101),
            None
        ),
        [("cargo test --workspace".to_owned(), Verdict::Failed)]
    );
    // A backgrounded command answers at once and is still running.
    assert_eq!(
        ended(
            "cargo test --workspace",
            StepStatus::Done,
            None,
            Some("Command running in background with ID: bv8n0yu0w"),
        ),
        [("cargo test --workspace".to_owned(), Verdict::Ran)]
    );
    // Almost every real check is piped, so the exit code is `tail`'s. What
    // the check itself printed is read instead — the command's own words,
    // observed the same way an exit code is.
    let piped = |out: &str| {
        ended(
            "cargo test --workspace 2>&1 | tail -40",
            StepStatus::Done,
            None,
            Some(out),
        )
    };
    assert_eq!(
        piped("test result: ok. 1221 passed; 0 failed; 6 ignored"),
        [("cargo test --workspace".to_owned(), Verdict::Passed)]
    );
    assert_eq!(
        piped("test result: FAILED. 1220 passed; 1 failed"),
        [("cargo test --workspace".to_owned(), Verdict::Failed)]
    );
    // One binary green and another red is a failure, whichever order they
    // printed in.
    assert_eq!(
        piped("test result: ok. 49 passed\ntest result: FAILED. 1 failed"),
        [("cargo test --workspace".to_owned(), Verdict::Failed)]
    );
    // Output this doesn't recognise leaves it with no verdict rather than a
    // guess either way.
    assert_eq!(
        piped("ran some things"),
        [("cargo test --workspace".to_owned(), Verdict::Ran)]
    );
    // Bun counts its own.
    let bun = |out: &str| {
        ended(
            "bun test src 2>&1 | tail -5",
            StepStatus::Done,
            None,
            Some(out),
        )
    };
    assert_eq!(
        bun(" 1789 pass\n 0 fail\n"),
        [("bun test src".to_owned(), Verdict::Passed)]
    );
    assert_eq!(
        bun(" 1787 pass\n 2 fail\n"),
        [("bun test src".to_owned(), Verdict::Failed)]
    );
    // An agent that reports a tool call complete whatever the command did
    // says nothing about how it exited, so its output is read too.
    let acp = observe(
        &[],
        &[(
            Some("cargo test --workspace".to_owned()),
            Some(StepStatus::Done),
            None,
            None,
        )],
        false,
    );
    assert_eq!(
        acp.checks,
        [("cargo test --workspace".to_owned(), Verdict::Ran)]
    );
    let acp_printed = observe(
        &[],
        &[(
            Some("cargo test --workspace".to_owned()),
            Some(StepStatus::Done),
            None,
            Some("test result: FAILED. 1 failed".to_owned()),
        )],
        false,
    );
    assert_eq!(
        acp_printed.checks,
        [("cargo test --workspace".to_owned(), Verdict::Failed)]
    );
}

/// A mate holding a review claim, and its channel connection.
fn holding() -> (Fixture, MateView, u64) {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, erx) = connect(&f.core, &eng.id);
    let (rc, rrx) = connect(&f.core, &rev.id);
    std::mem::forget(erx);
    std::mem::forget(rrx);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(rev.id.clone()));
    free(&f, &rev.id, rc);
    (f, rev, rc)
}

fn command_step(id: &str) -> SubagentEntry {
    SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: "Bash cargo test --workspace".into(),
        at: 1,
        id: Some(id.into()),
        status: None,
        exit_code: None,
        ended_at: None,
        tool_kind: Some(ToolKind::Run),
        input: Some("cargo test --workspace".into()),
        output: None,
        edit: None,
    }
}

fn frame(req: u64, entries: Vec<SubagentEntry>, updates: Vec<StepUpdate>) -> ChannelFrame {
    ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries,
        updates,
        draft: None,
        plan: None,
        done: false,
    }
}

#[tokio::test]
async fn a_claim_s_steps_and_checks_are_rolled_up_for_the_captain() {
    let (f, rev, rc) = holding();
    let run: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT run FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed'",
            [&rev.id],
            |r| r.get(0),
        )
        .unwrap();
    let edit = SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: "Edit /r/src/a.rs".into(),
        at: 1,
        id: Some("toolu_e".into()),
        tool_kind: Some(ToolKind::Edit),
        input: Some("/r/src/a.rs".into()),
        ..command_step("toolu_e")
    };
    f.core.channel_frame(
        &rev.id,
        rc,
        frame(1, vec![edit, command_step("toolu_1")], vec![]),
    );
    // Nothing has ended yet: the work shows, the check does not.
    let p = f.core.crew_run_progress(&run);
    assert_eq!(p.len(), 1);
    assert_eq!((p[0].steps, p[0].commands, p[0].edits), (2, 1, 1));
    assert_eq!(p[0].checks_passed + p[0].checks_failed, 0);
    assert_eq!(
        p[0].last_line.as_deref(),
        Some("Bash cargo test --workspace")
    );
    assert_eq!(p[0].stage, "review");

    // The command comes back green.
    f.core.channel_frame(
        &rev.id,
        rc,
        frame(
            2,
            vec![],
            vec![StepUpdate {
                id: "toolu_1".into(),
                status: Some(StepStatus::Done),
                exit_code: Some(0),
                ended_at: Some(2),
                output: Some("test result: ok".into()),
                text: None,
                input: None,
                edit: None,
            }],
        ),
    );
    let p = f.core.crew_run_progress(&run);
    assert_eq!((p[0].checks_passed, p[0].checks_failed), (1, 0));
    assert_eq!(
        p[0].last_check.as_deref(),
        Some("`cargo test --workspace` passed")
    );
    assert!(p[0].last_check_at.is_some());
    // The check is in the event log too, so it reaches the mates' feeds.
    let checked: Vec<String> = f
        .core
        .crew_events(1, None, None, 200)
        .unwrap()
        .events
        .into_iter()
        .filter(|e| e.kind == "checked")
        .map(|e| e.detail)
        .collect();
    assert_eq!(checked, ["`cargo test --workspace` passed"]);

    // A red one is counted as red.
    f.core
        .channel_frame(&rev.id, rc, frame(3, vec![command_step("toolu_2")], vec![]));
    f.core.channel_frame(
        &rev.id,
        rc,
        frame(
            4,
            vec![],
            vec![StepUpdate {
                id: "toolu_2".into(),
                status: Some(StepStatus::Failed),
                exit_code: Some(101),
                ended_at: Some(4),
                output: Some("1 failed".into()),
                text: None,
                input: None,
                edit: None,
            }],
        ),
    );
    let p = f.core.crew_run_progress(&run);
    assert_eq!((p[0].checks_passed, p[0].checks_failed), (1, 1));
    assert_eq!(
        p[0].last_check.as_deref(),
        Some("`cargo test --workspace` failed")
    );

    // And the Captain's line says what was observed.
    let line = {
        let inner = f.core.lock();
        crew_progress::lines(&inner.db, &run, now_ms(), |id| id.to_owned())
            .pop()
            .unwrap()
    };
    assert!(line.contains("in review"), "{line}");
    assert!(line.contains("3 steps"), "{line}");
    assert!(line.contains("checks 1 passed, 1 failed"), "{line}");
    assert!(line.contains("`cargo test --workspace` failed"), "{line}");
    assert!(!line.contains("waiting on"), "{line}");
}

#[tokio::test]
async fn the_captain_s_prompt_separates_what_was_observed_from_what_was_inferred() {
    let (f, rev, rc) = holding();
    f.core
        .channel_frame(&rev.id, rc, frame(1, vec![command_step("toolu_1")], vec![]));
    let block = crate::core::router_chat::live_progress(&f.core.lock().db, 1, now_ms());
    // The numbers, and who they are about.
    assert!(block.contains("in review"), "{block}");
    assert!(
        block.contains("1 steps") || block.contains("1 commands"),
        "{block}"
    );
    // And the warning the Captain needs beside them, since its chat also
    // carries `stuck` lines that are nothing but a clock.
    assert!(block.contains("observed"), "{block}");
    assert!(block.contains("`stuck`"), "{block}");
    // A workspace with nothing live adds nothing to the prompt.
    assert!(crate::core::router_chat::live_progress(&f.core.lock().db, 9, now_ms()).is_empty());
}

#[tokio::test]
async fn a_parked_claim_reports_what_it_waits_on() {
    let (f, rev, rc) = holding();
    let run: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT run FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed'",
            [&rev.id],
            |r| r.get(0),
        )
        .unwrap();
    f.core
        .channel_frame(&rev.id, rc, frame(1, vec![command_step("toolu_1")], vec![]));
    assert_eq!(f.core.crew_run_progress(&run)[0].waiting_on, None);
    // The wait is the claim's own, parked by core/crew_waits.rs; this only
    // reads it, so there is one account of what a run is held up by.
    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_claims SET wait_kind = 'owner', wait_note = 'which repo?',
                                    wait_since = 1 WHERE run = ?1 AND state = 'claimed'",
            [&run],
        )
        .unwrap();
    // The kind is ttyld's own (it parked the claim); the note is the mate's
    // own question, so the two never come back as one string.
    let p = f.core.crew_run_progress(&run);
    assert_eq!(p[0].waiting_on.as_deref(), Some("the owner"));
    assert_eq!(p[0].waiting_note.as_deref(), Some("which repo?"));
    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_claims SET wait_kind = 'ci', wait_note = '' WHERE run = ?1
               AND state = 'claimed'",
            [&run],
        )
        .unwrap();
    let p = f.core.crew_run_progress(&run);
    assert_eq!(p[0].waiting_on.as_deref(), Some("required CI"));
    assert_eq!(p[0].waiting_note, None);
}

/// The ways a check's own output could still have called a red run green,
/// each reproduced on a real runner before it was fixed (review round two).
#[test]
fn printed_output_never_calls_a_red_run_green() {
    use crate::core::crew_progress::{observe, Verdict};
    let read = |cmd: &str, out: &str| {
        observe(
            &[],
            &[(
                Some(cmd.to_owned()),
                Some(StepStatus::Done),
                None,
                Some(out.to_owned()),
            )],
            true,
        )
        .checks
        .pop()
        .map(|(_, v)| v)
    };

    // 1. `cargo test --no-fail-fast`, as the reviewer reproduced it: the
    // failing target's own `test result: FAILED` has scrolled out of the
    // tail, and cargo's summary is an `error:` line.
    let no_fail_fast = "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n         \n   Doc-tests nff\n\nrunning 0 tests\n\n         test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n\n         error: 1 target failed:\n    `--test a`\n";
    assert_eq!(
        read("cargo test --no-fail-fast 2>&1 | tail -12", no_fail_fast),
        Some(Verdict::Failed)
    );

    // 2. bun exits 1 on an unhandled error while its fail count is 0.
    let bun_error = " 1 pass\n 0 fail\n 1 error\nRan 1 tests across 1 files.\n";
    assert_eq!(
        read("bun test src 2>&1 | tail -5", bun_error),
        Some(Verdict::Failed)
    );

    // 3. Several summaries on one line: the first one does not decide. (Two
    // checks, so this is `Ran` for finding 4's reason as well — the counts
    // are what finding 3 is about, so check them through one check too.)
    let two_suites = " 120 pass\n 0 fail\n 40 pass\n 3 fail\n";
    assert_eq!(
        read("bun test src 2>&1 | tail -5", two_suites),
        Some(Verdict::Failed)
    );
    assert_eq!(
        read("bun test src 2>&1 | tail -5", " 120 pass\n 0 fail\n"),
        Some(Verdict::Passed)
    );

    // 4. The output belongs to the whole line, so two checks on one line
    // get no verdict from it: a failing eslint prints no marker this knows,
    // and cargo's green summary must not speak for it.
    let mixed = "test result: ok. 49 passed; 0 failed\n✖ 3 problems (3 errors, 0 warnings)\n";
    assert_eq!(
        read(
            "cargo test 2>&1 | tail -5; bun run lint 2>&1 | tail -5",
            mixed
        ),
        Some(Verdict::Ran)
    );
    let c = check_of("cargo test 2>&1 | tail -5; bun run lint 2>&1 | tail -5").unwrap();
    assert_eq!((c.line.as_str(), c.only_check), ("bun run lint", false));

    // 5. A filter that drops the end of the output drops the summary, so a
    // pass cannot be read from what is left — but a printed failure is real.
    assert_eq!(
        read(
            "cargo test --workspace 2>&1 | head -60",
            "test result: ok. 49 passed; 0 failed"
        ),
        Some(Verdict::Ran)
    );
    assert_eq!(
        read(
            "cargo test --workspace 2>&1 | head -60",
            "test result: FAILED. 1 failed"
        ),
        Some(Verdict::Failed)
    );
    assert_eq!(
        read(
            "cargo test --workspace 2>&1 | grep -m1 result",
            "test result: ok. 49 passed"
        ),
        Some(Verdict::Ran)
    );
    assert_eq!(
        read(
            "cargo test --workspace 2>&1 | grep -v warning",
            "test result: ok. 49 passed"
        ),
        Some(Verdict::Ran)
    );
    // `tail` leaves the summary in place, so a green one speaks for itself.
    assert_eq!(
        read(
            "cargo test --workspace 2>&1 | tail -40",
            "test result: ok. 49 passed"
        ),
        Some(Verdict::Passed)
    );

    // 6. `grep` keeps the lines that match and drops the rest, so the line
    // that would have shown the failure need not be among them. Both of
    // these are real output the reviewer reproduced.
    //
    // (a) A test binary that aborts prints no `test result:` line at all,
    // so grepping for one leaves only the earlier green summaries.
    let aborted = "test result: ok. 12 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\ntest result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n";
    assert_eq!(
        read(
            "cargo test --workspace 2>&1 | grep \"test result\"",
            aborted
        ),
        Some(Verdict::Ran)
    );
    // (b) bun exits 1 on an unhandled error, and `pass|fail` does not match
    // the ` 1 error` line that says so.
    let bun_grepped = " 1789 pass\n 0 fail\n";
    assert_eq!(
        read("bun test 2>&1 | grep -E \"pass|fail\"", bun_grepped),
        Some(Verdict::Ran)
    );
    // A failure grep did keep is still real.
    assert_eq!(
        read(
            "cargo test --workspace 2>&1 | grep -E '^test result'",
            "test result: FAILED. 1 failed"
        ),
        Some(Verdict::Failed)
    );

    // 7. The agent saying the line came back non-zero outranks green
    // output: something on that line went wrong, and this cannot say it
    // was not the check.
    assert_eq!(
        observe(
            &[],
            &[(
                Some("cargo test --workspace 2>&1 | tail -40".to_owned()),
                Some(StepStatus::Failed),
                None,
                Some("test result: ok. 49 passed; 0 failed".to_owned()),
            )],
            true,
        )
        .checks
        .pop()
        .map(|(_, v)| v),
        Some(Verdict::Ran)
    );
}

/// The throttle holds the last few seconds of a turn in memory. Those
/// steps are the claim they were taken under, and a mate hands off and
/// takes new work between frames, so they must not land on the next
/// claim's row — nor wait there for a frame that may never come.
#[tokio::test]
async fn buffered_steps_land_on_the_claim_that_took_them() {
    use crate::core::crew_progress::{record, Pending};
    let (f, rev, _rc) = holding();
    let (first, run): (String, String) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT id, run FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed'",
            [&rev.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let mut pending = Pending::default();
    let one = crate::core::crew_progress::observe(&[command_step("toolu_1")], &[], true);
    // The first write goes down at once; the second is inside the throttle
    // and waits in memory.
    record(&f.core.lock().db, &rev.id, &mut pending, &one);
    record(&f.core.lock().db, &rev.id, &mut pending, &one);
    let steps = |claim: &str| -> i64 {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT steps FROM crew_progress WHERE claim = ?1",
                [claim],
                |r| r.get(0),
            )
            .optional()
            .unwrap()
            .unwrap_or(0)
    };
    assert_eq!(steps(&first), 1, "the throttled step is still in memory");

    // The mate hands that claim on and takes another in the same run.
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "UPDATE crew_claims SET state = 'completed', ended_at = 1 WHERE id = ?1",
                [&first],
            )
            .unwrap();
        inner
            .db
            .execute(
                "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                     lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
                 VALUES ('cl_next', 1, ?1, 'triage', 'lead', ?2, 'claimed', 9,
                     9999999999999, 9999999999999, 9999999999999, 'x', 'x', 'next task', 1)",
                params![&run, &rev.id],
            )
            .unwrap();
    }
    // The next frame finds a different claim and settles the old one first.
    record(&f.core.lock().db, &rev.id, &mut pending, &one);
    assert_eq!(
        steps(&first),
        2,
        "the buffered step went to the claim that took it"
    );
    assert_eq!(
        steps("cl_next"),
        1,
        "and the new claim starts from its own work"
    );
}

/// The tail of a turn goes down when the turn ends, not when the next frame
/// happens to arrive.
#[tokio::test]
async fn the_end_of_a_turn_writes_what_the_throttle_still_holds() {
    let (f, rev, rc) = holding();
    let claim: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT id FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed'",
            [&rev.id],
            |r| r.get(0),
        )
        .unwrap();
    let steps = || -> i64 {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT steps FROM crew_progress WHERE claim = ?1",
                [&claim],
                |r| r.get(0),
            )
            .optional()
            .unwrap()
            .unwrap_or(0)
    };
    f.core
        .channel_frame(&rev.id, rc, frame(1, vec![command_step("toolu_1")], vec![]));
    f.core
        .channel_frame(&rev.id, rc, frame(2, vec![command_step("toolu_2")], vec![]));
    assert_eq!(steps(), 1, "the second step is inside the throttle");
    f.core.channel_frame(
        &rev.id,
        rc,
        ChannelFrame::Activity {
            queued_at: None,
            req: 3,
            turn: "m_1".into(),
            entries: vec![],
            updates: vec![],
            draft: None,
            plan: None,
            done: true,
        },
    );
    assert_eq!(steps(), 2, "the turn ending flushed it");
}

#[tokio::test]
async fn a_mate_holding_no_claim_records_no_progress() {
    let f = fixture();
    team_on(&f);
    let a = named(&f.core, "eng", None);
    let (c, rx) = connect(&f.core, &a.id);
    std::mem::forget(rx);
    f.core
        .channel_frame(&a.id, c, frame(1, vec![command_step("toolu_1")], vec![]));
    let rows: i64 = f
        .core
        .lock()
        .db
        .query_row("SELECT COUNT(*) FROM crew_progress", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}
