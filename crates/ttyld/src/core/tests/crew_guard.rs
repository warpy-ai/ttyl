//! `next` and the deterministic edge guards (#563).

use super::crew_queue::{busy, free, queued, review_profile, taken_by, team_on};
use super::*;
use crate::core::crew_guard;
#[cfg(unix)]
use crate::core::crew_guard::Guard;

fn next(f: &Fixture, id: &str, conn: u64, epoch: Option<i64>) -> Result<String, String> {
    match f
        .core
        .channel_frame(id, conn, ChannelFrame::Next { req: 11, epoch })
    {
        Some(DaemonFrame::Answer { text, .. }) => Ok(text),
        Some(DaemonFrame::Ack { error, .. }) => Err(error.unwrap_or_default()),
        other => panic!("unexpected {other:?}"),
    }
}

fn complete(f: &Fixture, id: &str, conn: u64) {
    f.core.channel_frame(
        id,
        conn,
        ChannelFrame::Complete {
            req: 7,
            epoch: None,
            note: None,
            outcome: None,
        },
    );
}

/// The task `next` claimed reaches the mate once its turn ends; the mate
/// then works in that run.
fn arrive(f: &Fixture, id: &str) {
    f.core
        .lock()
        .db
        .execute(
            "UPDATE messages SET delivered_at = ?2 WHERE mate_id = ?1 AND delivered_at IS NULL",
            params![id, now_ms()],
        )
        .unwrap();
}

fn hand(
    f: &Fixture,
    id: &str,
    conn: u64,
    to: &str,
    task: &str,
    cwd: Option<&str>,
) -> Result<(), String> {
    match f.core.channel_frame(
        id,
        conn,
        ChannelFrame::Handoff {
            req: 9,
            to: to.into(),
            task: task.into(),
            context: None,
            needs: vec![],
            epoch: None,
            cwd: cwd.map(Into::into),
            keep: false,
        },
    ) {
        Some(DaemonFrame::Ack { ok: true, .. } | DaemonFrame::Answer { .. }) => Ok(()),
        Some(DaemonFrame::Ack { error, .. }) => Err(error.unwrap_or_default()),
        other => panic!("unexpected {other:?}"),
    }
}

fn set_map(f: &Fixture, guard: &str) {
    let dir = f.core.lock().data_dir.clone();
    let path = crate::core::crew::map_path(&dir, 1);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let text = crate::core::crew::DEFAULT_MAP.replace(
        "        when: PR open and tests pass\n",
        &format!("        when: PR open and tests pass\n        guard: {guard}\n"),
    );
    assert!(text.contains(guard));
    std::fs::write(path, text).unwrap();
}

fn events(f: &Fixture, kind: &str) -> Vec<String> {
    f.core
        .crew_events(1, None, None, 100)
        .unwrap()
        .events
        .into_iter()
        .filter(|e| e.kind == kind)
        .map(|e| e.detail)
        .collect()
}

#[tokio::test]
async fn next_claims_the_oldest_task_of_a_stage_the_role_serves() {
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (rc, _rrx) = connect(&f.core, &rev.id);

    hand(&f, &eng.id, ec, "review", "PR 1", None).unwrap();
    hand(&f, &eng.id, ec, "review", "PR 2", None).unwrap();
    hand(&f, &eng.id, ec, "review", "PR 3", None).unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(rev.id.clone()));
    assert_eq!(queued(&f), ["PR 2", "PR 3"]);

    // Holding a stage: settle it first, nothing is taken.
    let e = next(&f, &rev.id, rc, None).unwrap_err();
    assert!(e.contains("still hold stage `review`"), "{e}");
    assert_eq!(queued(&f), ["PR 2", "PR 3"]);

    // A stale epoch is fenced like a handoff's.
    let e = next(&f, &rev.id, rc, Some(99)).unwrap_err();
    assert!(e.contains("claim is lost"), "{e}");

    // Another role has nothing to pull from the review queue.
    let said = next(&f, &eng.id, ec, None).unwrap();
    assert!(said.contains("Nothing is waiting in `implement`"), "{said}");

    complete(&f, &rev.id, rc);
    let said = next(&f, &rev.id, rc, None).unwrap();
    assert!(
        said.contains("Claimed task") && said.contains("PR 2") && said.contains("`review`"),
        "{said}"
    );
    assert_eq!(queued(&f), ["PR 3"]);
    assert_eq!(taken_by(&f, "PR 2"), Some(rev.id.clone()));
    assert!(events(&f, "claim").iter().any(|d| d.contains("review")));

    // The next one waits until the claim is settled again.
    assert!(next(&f, &rev.id, rc, None).is_err());
    arrive(&f, &rev.id);
    complete(&f, &rev.id, rc);
    assert!(next(&f, &rev.id, rc, None).unwrap().contains("PR 3"));
    arrive(&f, &rev.id);
    complete(&f, &rev.id, rc);
    let said = next(&f, &rev.id, rc, None).unwrap();
    assert!(said.contains("Nothing is waiting"), "{said}");
}

#[tokio::test]
async fn next_orders_by_priority_and_skips_a_run_bounced_to_another_mate() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let r1 = named(&f.core, "review", None);
    let r2 = named(&f.core, "rev2", Some("review"));
    let (ec, _a) = connect(&f.core, &eng.id);
    let (c1, _b) = connect(&f.core, &r1.id);
    let (c2, _c) = connect(&f.core, &r2.id);
    for id in [&r1.id, &r2.id] {
        busy(&f, id);
    }
    hand(&f, &eng.id, ec, "review", "new", None).unwrap();
    hand(&f, &eng.id, ec, "review", "newer", None).unwrap();
    // The second is rework that r1 handled before: only r1 is offered it.
    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_queue SET priority = 2, prefer_id = ?1, prefer_until = ?2
             WHERE task = 'newer'",
            params![r1.id, now_ms() + 60_000],
        )
        .unwrap();
    // r1 is free (#656): r2 may take what is open to it; the rework waits for r1.
    free(&f, &r1.id, c1);
    assert!(next(&f, &r2.id, c2, None).unwrap().contains("new"));
    assert_eq!(queued(&f), ["newer"]);
    arrive(&f, &r2.id);
    complete(&f, &r2.id, c2);
    let said = next(&f, &r2.id, c2, None).unwrap();
    assert!(said.contains("Nothing is waiting"), "{said}");
    assert!(next(&f, &r1.id, c1, None).unwrap().contains("newer"));
    assert!(queued(&f).is_empty());
}

#[tokio::test]
async fn a_command_guard_refuses_the_handoff_until_it_passes() {
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _a) = connect(&f.core, &eng.id);
    let (_rc, _b) = connect(&f.core, &rev.id);
    set_map(&f, "cmd: test -f ready.flag");
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();

    let e = hand(&f, &eng.id, ec, "review", "PR 1", Some(cwd)).unwrap_err();
    assert!(
        e.contains("refused")
            && e.contains("`cmd: test -f ready.flag` failed")
            && e.contains("exited 1"),
        "{e}"
    );
    assert_eq!(taken_by(&f, "PR 1"), None);
    assert!(queued(&f).is_empty());
    assert_eq!(events(&f, "guard_failed").len(), 1);

    // Without a folder a command can't be checked: refused, not skipped.
    let e = hand(&f, &eng.id, ec, "review", "PR 1", None).unwrap_err();
    assert!(e.contains("working folder"), "{e}");

    std::fs::write(dir.path().join("ready.flag"), "").unwrap();
    hand(&f, &eng.id, ec, "review", "PR 1", Some(cwd)).unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(rev.id.clone()));
}

#[tokio::test]
async fn a_guard_holds_for_a_handoff_by_mate_name_or_number() {
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _a) = connect(&f.core, &eng.id);
    let (_rc, _b) = connect(&f.core, &rev.id);
    set_map(&f, "cmd: test -f ready.flag");
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();
    let number = rev.number.to_string();

    for to in ["review", number.as_str()] {
        let e = hand(&f, &eng.id, ec, to, "PR 1", Some(cwd)).unwrap_err();
        assert!(e.contains("refused") && e.contains("exited 1"), "{to}: {e}");
    }
    // Refused every time: nothing reached the mate.
    assert_eq!(events(&f, "guard_failed").len(), 2);

    std::fs::write(dir.path().join("ready.flag"), "").unwrap();
    hand(&f, &eng.id, ec, &number, "PR 1", Some(cwd)).unwrap();
}

#[tokio::test]
async fn a_guard_holds_when_the_role_has_no_mate_yet() {
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let (ec, _a) = connect(&f.core, &eng.id);
    set_map(&f, "cmd: test -f ready.flag");
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();
    let count = |sql: &str| -> i64 { f.core.lock().db.query_row(sql, [], |r| r.get(0)).unwrap() };
    let routes = || count("SELECT COUNT(*) FROM routes");
    let mates = || f.core.lock().live.len();

    // No review mate and no profile: refused, not turned into a proposal.
    let (r0, m0) = (routes(), mates());
    let e = hand(&f, &eng.id, ec, "review", "PR 1", Some(cwd)).unwrap_err();
    assert!(e.contains("refused") && e.contains("exited 1"), "{e}");
    assert_eq!((routes(), mates()), (r0, m0));

    // A profile exists: refused before the mate is started.
    review_profile(&f);
    let e = hand(&f, &eng.id, ec, "review", "PR 1", Some(cwd)).unwrap_err();
    assert!(e.contains("refused") && e.contains("exited 1"), "{e}");
    assert_eq!((routes(), mates()), (r0, m0));
    assert!(queued(&f).is_empty());
    assert_eq!(events(&f, "guard_failed").len(), 2);
}

#[tokio::test]
async fn a_prose_guard_is_left_to_the_reader() {
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _a) = connect(&f.core, &eng.id);
    let (_rc, _b) = connect(&f.core, &rev.id);
    set_map(&f, "the spec names the files");
    hand(&f, &eng.id, ec, "review", "PR 1", None).unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(rev.id.clone()));
}

#[test]
fn needs_done_names_the_tasks_of_the_run_still_open() {
    let f = fixture();
    let inner = f.core.lock();
    for (id, state) in [("t1", "completed"), ("t2", "waiting"), ("t3", "claimed")] {
        inner
            .db
            .execute(
                "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id,
                                         from_label, task, handed_at, created_at)
                 VALUES (?1, 1, 'r1', 'review', 'review', ?2, 'x', 'x', 't', 0, 0)",
                params![id, state],
            )
            .unwrap();
    }
    // Its own task doesn't count against it.
    let e = crew_guard::needs_done(&inner.db, "r1", Some("t3")).unwrap_err();
    assert!(
        e.contains("t2 (review) is waiting") && !e.contains("t3"),
        "{e}"
    );
    inner
        .db
        .execute(
            "UPDATE crew_tasks SET state = 'completed' WHERE id = 't2'",
            [],
        )
        .unwrap();
    assert!(crew_guard::needs_done(&inner.db, "r1", Some("t3")).is_ok());
    assert!(crew_guard::needs_done(&inner.db, "r1", None).is_err());
    assert!(crew_guard::needs_done(&inner.db, "other", None).is_ok());
}

/// A `gh` that answers from `.ghmode` in the folder it runs in: its first
/// line is what `pr view` prints (or `none`), the second is the exit code of
/// `pr checks`.
#[cfg(unix)]
fn fake_gh(dir: &std::path::Path) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.join("gh");
    std::fs::write(
        &bin,
        "#!/bin/sh\n\
         view=$(sed -n 1p .ghmode); checks=$(sed -n 2p .ghmode)\n\
         if [ \"$1 $2\" = \"pr view\" ]; then\n\
           if [ \"$view\" = none ]; then echo 'no pull requests found for branch \"x\"' >&2; exit 1; fi\n\
           if [ \"$view\" = fail ]; then echo 'could not determine current branch' >&2; exit 1; fi\n\
           echo \"$view\"; exit 0\n\
         fi\n\
         if [ \"$1 $2\" = \"pr checks\" ]; then echo 'build fail 1m'; exit \"$checks\"; fi\n\
         exit 2\n",
    )
    .unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

#[cfg(unix)]
#[test]
fn pr_open_and_ci_green_read_the_pull_request_of_each_repo_below_the_folder() {
    let tools = tempfile::tempdir().unwrap();
    let gh = fake_gh(tools.path());
    let ws = tempfile::tempdir().unwrap();
    let repo = ws.path().join("repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    let mode = |view: &str, checks: i32| {
        std::fs::write(repo.join(".ghmode"), format!("{view}\n{checks}\n")).unwrap()
    };
    let check = |g: &[Guard]| crew_guard::run_external(g, Some(ws.path()), Some(&gh));

    mode("none", 0);
    let (_, why) = check(&[Guard::PrOpen]).unwrap_err();
    assert!(why.contains("no pull request"), "{why}");

    mode("OPEN true https://x/pull/1", 0);
    let (_, why) = check(&[Guard::PrOpen]).unwrap_err();
    assert!(why.contains("draft"), "{why}");

    mode("MERGED false https://x/pull/1", 0);
    assert!(check(&[Guard::PrOpen]).unwrap_err().1.contains("merged"));

    mode("OPEN false https://x/pull/1", 0);
    check(&[Guard::PrOpen, Guard::CiGreen]).unwrap();
    mode("OPEN false https://x/pull/1", 8);
    let (g, why) = check(&[Guard::PrOpen, Guard::CiGreen]).unwrap_err();
    assert_eq!(g, Guard::CiGreen);
    assert!(why.contains("still running"), "{why}");
    mode("OPEN false https://x/pull/1", 1);
    assert!(check(&[Guard::CiGreen])
        .unwrap_err()
        .1
        .contains("build fail"));

    // No `gh` at all: refused with the reason, not passed.
    let (_, why) = crew_guard::run_external(&[Guard::PrOpen], Some(ws.path()), None).unwrap_err();
    assert!(why.contains("gh"), "{why}");
}

#[cfg(unix)]
#[test]
fn a_sibling_gh_cannot_read_does_not_fail_the_one_with_a_pull_request() {
    let tools = tempfile::tempdir().unwrap();
    let gh = fake_gh(tools.path());
    let ws = tempfile::tempdir().unwrap();
    for (name, view) in [
        ("a-detached", "fail"),
        ("b-repo", "OPEN false https://x/pull/1"),
    ] {
        let d = ws.path().join(name);
        std::fs::create_dir_all(d.join(".git")).unwrap();
        std::fs::write(d.join(".ghmode"), format!("{view}\n0\n")).unwrap();
    }
    crew_guard::run_external(&[Guard::PrOpen, Guard::CiGreen], Some(ws.path()), Some(&gh)).unwrap();
    // With only the broken one, the reason says gh could not read it.
    std::fs::remove_dir_all(ws.path().join("b-repo")).unwrap();
    let (_, why) =
        crew_guard::run_external(&[Guard::PrOpen], Some(ws.path()), Some(&gh)).unwrap_err();
    assert!(why.contains("couldn't be read"), "{why}");
}

#[cfg(unix)]
#[test]
fn a_command_printing_more_than_a_pipe_holds_still_finishes() {
    let ws = tempfile::tempdir().unwrap();
    let t = std::time::Instant::now();
    crew_guard::run_external(
        &[Guard::Cmd(
            "head -c 300000 /dev/zero | tr '\\0' x; exit 0".into(),
        )],
        Some(ws.path()),
        None,
    )
    .unwrap();
    assert!(t.elapsed().as_secs() < 10);
}

#[cfg(unix)]
#[tokio::test]
async fn required_ci_keeps_the_source_claim_and_creates_one_review_task() {
    use std::os::unix::fs::PermissionsExt;

    let f = fixture();
    team_on(&f);
    set_map(&f, "ci_green");
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_rc, _rrx) = connect(&f.core, &rev.id);
    hand(&f, &pm.id, pc, "implement", "Implement the change", None).unwrap();
    arrive(&f, &eng.id);

    let test_dir = tempfile::tempdir().unwrap();
    let gh = test_dir.path().join("gh");
    let state = |pr| test_dir.path().join(format!("checks-{pr}"));
    let block = test_dir.path().join("block");
    let polling = test_dir.path().join("polling");
    let head = "0000000000000000000000000000000000000042";
    std::fs::write(
        &gh,
        format!(
            r#"#!/bin/sh
case "$1/$2" in
  api/graphql) echo '{{"data":{{"repository":{{"pullRequest":{{"headRefOid":"{head}","baseRefName":"main","state":"OPEN","isDraft":false,"baseRef":{{"branchProtectionRule":null}}}}}}}}}}' ;;
  api/*) echo '[{{"type":"required_status_checks","parameters":{{"required_status_checks":[{{"context":"Linux"}},{{"context":"Windows"}}]}}}}]' ;;
  pr/checks)
    test "$5" = example/app && test "$6" = --required || exit 99
    if test -f '{dir}/block'; then
      touch '{dir}/polling'
      while test -f '{dir}/block'; do sleep 0.01; done
    fi
    checks=$(cat "{dir}/checks-$3") || exit 99
    printf '%s\n' "$checks"
    case "$checks" in
      *'"cancel"'*|*'"fail"'*) exit 1 ;;
      *'"pending"'*) exit 8 ;;
    esac
    ;;
  *) exit 99 ;;
esac
"#,
            dir = test_dir.path().display(),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();

    let target = format!("#{}", rev.number);
    hand(&f, &eng.id, ec, &target, "Review example/app#42", None).unwrap();
    hand(&f, &eng.id, ec, "review", "Review example/app#42", None).unwrap();
    let (claim, intent, at, source): (String, String, i64, String) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT gate.claim_id, gate.intent, gate.next_check, src.task_id
             FROM crew_review_ci gate JOIN crew_claims src ON src.id = gate.claim_id",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    let review_count = || -> i64 {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_tasks WHERE stage = 'review'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    };
    let source_state = || -> (String, String, String) {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT src.stage, src.state, task.state FROM crew_claims src
                 JOIN crew_tasks task ON task.id = src.task_id WHERE src.id = ?1 AND task.id = ?2",
                params![claim, source],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap()
    };
    let stored_report = || {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT report FROM crew_review_ci WHERE claim_id = ?1",
                [&claim],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
    };
    let poll = |offset, checks: &str| {
        std::fs::write(state(42), checks).unwrap();
        f.core
            .poll_review_ci(&claim, &intent, Some(&gh), at + offset)
            .unwrap();
        stored_report()
    };
    let pending = r#"[{"name":"Linux","state":"IN_PROGRESS","bucket":"pending"}]"#;
    let partial = r#"[{"name":"Linux","state":"SUCCESS","bucket":"pass"}]"#;
    let green = r#"[{"name":"Linux","state":"SUCCESS","bucket":"pass"},{"name":"Windows","state":"SUCCESS","bucket":"pass"}]"#;
    for (offset, checks, expected) in [
        (0, pending, "IN_PROGRESS"),
        (30_000, partial, "EXPECTED"),
        (60_000, "rate limited", "unreadable"),
    ] {
        let report = poll(offset, checks);
        assert!(
            report.contains(expected) && report.contains(head),
            "{report}"
        );
        assert_eq!(review_count(), 0);
        assert_eq!(
            source_state(),
            ("implement".into(), "claimed".into(), "claimed".into())
        );
        println!("source={source} lane=implement state=claimed review_tasks=0 {report}");
    }
    assert!(events(&f, "guard_failed").is_empty());
    assert!(events(&f, "required_ci_failed").is_empty());
    // The held handoff waits: it neither lapses nor holds its mate.
    let waits_on = || -> Option<String> {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT wait_kind FROM crew_claims WHERE id = ?1",
                [&claim],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(waits_on().as_deref(), Some("ci"));

    for (offset, bucket, check_state) in [
        (90_000, "cancel", "CANCELLED"),
        (120_000, "fail", "ACTION_REQUIRED"),
    ] {
        let checks = serde_json::json!([{"name":"Linux","state":check_state,"bucket":bucket}]);
        let report = poll(offset, &checks.to_string());
        assert!(report.contains(r#""status":"failed""#), "{report}");
        assert_eq!(review_count(), 0);
        assert!(events(&f, "required_ci_failed")
            .iter()
            .any(|event| event.contains(check_state)));
    }
    // A red check is its mate's to fix, so the wait is over.
    assert_eq!(waits_on(), None);

    assert!(f.core.crew_stage_hold(1, "review", true).unwrap());
    std::fs::write(state(42), green).unwrap();
    std::fs::write(state(43), pending).unwrap();
    std::fs::write(&block, "").unwrap();
    let corrected = "Review example/app#42 and example/app#43";
    std::thread::scope(|scope| {
        scope.spawn(|| {
            f.core
                .poll_review_ci(&claim, &intent, Some(&gh), at + 150_000)
                .unwrap()
        });
        let deadline = Instant::now() + std::time::Duration::from_secs(2);
        while !polling.exists() && Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let started = polling.exists();
        let reply = hand(&f, &eng.id, ec, &target, corrected, None);
        std::fs::remove_file(&block).unwrap();
        assert!(started, "the old poll did not reach GitHub");
        reply.unwrap();
    });
    assert_eq!(review_count(), 0);
    assert!(stored_report().is_empty());

    let corrected_intent: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT intent FROM crew_review_ci WHERE claim_id = ?1",
            [&claim],
            |row| row.get(0),
        )
        .unwrap();
    assert_ne!(intent, corrected_intent);
    f.core
        .poll_review_ci(&claim, &intent, Some(&gh), at + 180_000)
        .unwrap();
    assert_eq!(review_count(), 0);
    f.core
        .poll_review_ci(&claim, &corrected_intent, Some(&gh), at + 180_000)
        .unwrap();
    let report: serde_json::Value = serde_json::from_str(&stored_report()).unwrap();
    assert_eq!(report[0]["number"], 42);
    assert_eq!(report[0]["status"], "green");
    assert_eq!(report[1]["number"], 43);
    assert_eq!(report[1]["status"], "waiting for required CI");
    assert_eq!(review_count(), 0);
    assert_eq!(
        source_state(),
        ("implement".into(), "claimed".into(), "claimed".into())
    );

    std::fs::write(state(43), green).unwrap();
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(|| {
                f.core
                    .poll_review_ci(&claim, &corrected_intent, Some(&gh), at + 210_000)
                    .unwrap()
            });
        }
    });
    assert_eq!(review_count(), 1);
    assert_eq!(
        source_state(),
        ("implement".into(), "completed".into(), "completed".into())
    );
    assert_eq!(queued(&f), [corrected]);
    f.core
        .poll_review_ci(&claim, &corrected_intent, Some(&gh), at + 240_000)
        .unwrap();
    hand(&f, &eng.id, ec, "review", corrected, None).unwrap();
    assert!(
        hand(&f, &eng.id, ec, "review", "Review example/app#42", None)
            .unwrap_err()
            .contains("different review handoff")
    );
    assert_eq!(review_count(), 1);
    let proof: (String, String) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT c.report, t.context FROM crew_review_ci c JOIN crew_tasks t ON t.id = c.review_task",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert!(
        proof.0.contains(head) && proof.0.contains("green"),
        "{proof:?}"
    );
    assert!(proof.1.contains(head), "{proof:?}");
    println!(
        "source={source} lane=implement state=completed review_tasks=1 after replay {}",
        proof.0
    );
}

/// `complete` as the mate calls it: the text it gets, or the refusal.
#[cfg(unix)]
fn close(f: &Fixture, id: &str, conn: u64, outcome: Option<&str>) -> Result<String, String> {
    match f.core.channel_frame(
        id,
        conn,
        ChannelFrame::Complete {
            req: 8,
            epoch: None,
            note: None,
            outcome: outcome.map(Into::into),
        },
    ) {
        Some(DaemonFrame::Answer { text, .. }) => Ok(text),
        Some(DaemonFrame::Ack { ok: true, .. }) => Ok(String::new()),
        Some(DaemonFrame::Ack { error, .. }) => Err(error.unwrap_or_default()),
        other => panic!("unexpected {other:?}"),
    }
}

/// #1075's run: the mate handed its fix back to review, then closed its task
/// while CI ran, and the review never came.
#[cfg(unix)]
#[tokio::test]
async fn closing_a_task_keeps_the_review_it_handed_on_while_ci_runs() {
    let f = fixture();
    team_on(&f);
    set_map(&f, "ci_green");
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_rc, _rrx) = connect(&f.core, &rev.id);
    hand(&f, &pm.id, pc, "implement", "Implement the change", None).unwrap();
    arrive(&f, &eng.id);
    hand(&f, &eng.id, ec, "review", "Review example/app#42", None).unwrap();
    let state = || -> String {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT src.state FROM crew_review_ci gate
                 JOIN crew_claims src ON src.id = gate.claim_id",
                [],
                |row| row.get(0),
            )
            .unwrap()
    };
    let report = |status: &str| {
        let report = serde_json::json!([{"repo": "example/app", "number": 42, "head": null,
                                         "status": status, "checks": []}]);
        f.core
            .lock()
            .db
            .execute(
                "UPDATE crew_review_ci SET report = ?1",
                [report.to_string()],
            )
            .unwrap();
    };

    // Before the first look at GitHub, and while CI runs or can't be read.
    let said = close(&f, &eng.id, ec, None).unwrap();
    assert!(said.contains("waits for required CI"), "{said}");
    for status in ["waiting for required CI", "unreadable"] {
        report(status);
        assert!(!close(&f, &eng.id, ec, Some("done")).unwrap().is_empty());
        assert_eq!(state(), "claimed", "{status}");
    }
    // Another handoff in the run doesn't end it either.
    hand(&f, &eng.id, ec, &format!("#{}", pm.number), "FYI", None).unwrap();
    assert_eq!(state(), "claimed");

    // What can't pass by itself is the mate's to fix, or to call off.
    for status in [
        "failed",
        "not ready for review",
        "no required checks configured",
    ] {
        report(status);
        let why = close(&f, &eng.id, ec, None).unwrap_err();
        assert!(why.contains(status) && why.contains("`blocked`"), "{why}");
        assert_eq!(state(), "claimed", "{status}");
    }

    // With the pull request merged there is nothing left to review.
    report("not open");
    assert_eq!(close(&f, &eng.id, ec, None).unwrap(), "");
    assert_eq!(state(), "completed");
}

#[cfg(unix)]
#[tokio::test]
async fn a_mate_can_call_off_a_review_handoff_that_waits_for_ci() {
    let f = fixture();
    team_on(&f);
    set_map(&f, "ci_green");
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let _rev = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, _erx) = connect(&f.core, &eng.id);
    hand(&f, &pm.id, pc, "implement", "Implement the change", None).unwrap();
    arrive(&f, &eng.id);
    hand(&f, &eng.id, ec, "review", "Review example/app#42", None).unwrap();
    close(&f, &eng.id, ec, Some("blocked")).unwrap();
    let open: i64 = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT COUNT(*) FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed'",
            [&eng.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(open, 0);
}

/// Run against the implementation PR while its required jobs are pending.
/// The fixture uses the real tick and GitHub CLI with an isolated crew database.
#[tokio::test]
#[ignore = "requires an open implementation PR and GitHub CLI authentication"]
async fn live_required_ci_handoff() {
    let pr = std::env::var("TTYL_REVIEW_CI_LIVE_PR").unwrap();
    let f = fixture();
    team_on(&f);
    set_map(&f, "the ttyld lane checks pass");
    let path = crate::core::crew::map_path(&f.core.lock().data_dir, 1);
    let map = std::fs::read_to_string(&path)
        .unwrap()
        .replace("implement", "ttyld");
    std::fs::write(path, map).unwrap();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_rc, _rrx) = connect(&f.core, &rev.id);
    hand(&f, &pm.id, pc, "ttyld", "Implement the change", None).unwrap();
    arrive(&f, &eng.id);
    hand(&f, &eng.id, ec, "review", &format!("Review {pr}"), None).unwrap();

    let mut previous = String::new();
    let mut passed = false;
    let mut pending = false;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(900);
    loop {
        let now = now_ms();
        f.core.tick_claims(now);
        f.core.tick_review_ci(now);
        let (source, run, lane, state, report, count): (
            String,
            String,
            String,
            String,
            String,
            i64,
        ) = {
            let inner = f.core.lock();
            inner
                .db
                .query_row(
                    "SELECT src.task_id, src.run, src.stage, src.state, gate.report,
                      (SELECT COUNT(*) FROM crew_tasks WHERE stage = 'review')
                 FROM crew_review_ci gate JOIN crew_claims src ON src.id = gate.claim_id",
                    [],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            row.get(5)?,
                        ))
                    },
                )
                .unwrap()
        };
        assert_eq!(lane, "ttyld");
        if report != previous {
            println!("{now} source={source} run={run} lane={lane} claim={state} review_tasks={count} {report}");
            previous = report.clone();
        }
        if report.contains("no required checks configured") {
            assert_eq!(state, "claimed");
            assert_eq!(count, 0);
            eprintln!(
                "Live transition blocked: GitHub has no required status checks on the base branch."
            );
            return;
        }
        if count == 0 {
            assert_eq!(state, "claimed");
            pending |= report.contains("waiting for required CI");
        } else {
            assert_eq!(count, 1);
            assert_eq!(state, "completed");
            assert!(pending, "start this probe while required CI is pending");
            if passed {
                println!("{now} replay confirmed review_tasks={count} for {source}");
                return;
            }
            passed = true;
            hand(&f, &eng.id, ec, "review", &format!("Review {pr}"), None).unwrap();
            f.core.tick_review_ci(now + 31_000);
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "required CI did not pass"
        );
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
}
