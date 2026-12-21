//! Crew `needs`, failure semantics and run-scoped claims (#562).

use super::crew_queue::{free, review_profile, team_on};
use super::*;
use crate::core::crew_claims::{self};
use crate::core::crew_tasks::Outcome;
use ttyl_api::api::CrewDecision;

struct Team {
    f: Fixture,
    pm: MateView,
    pc: u64,
    eng: MateView,
    rev1: MateView,
    c1: u64,
    rev2: MateView,
    c2: u64,
}

/// A crew with a pm, an eng and two review mates, each in the middle of
/// nothing: the pm hands slices to `review` and a merge step to `implement`.
fn team() -> Team {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let rev1 = named(&f.core, "review", None);
    let rev2 = named(&f.core, "rev2", Some("review"));
    let (pc, _a) = connect(&f.core, &pm.id);
    let (_ec, _b) = connect(&f.core, &eng.id);
    let (c1, _c) = connect(&f.core, &rev1.id);
    let (c2, _d) = connect(&f.core, &rev2.id);
    for rx in [_a, _b, _c, _d] {
        std::mem::forget(rx);
    }
    Team {
        f,
        pm,
        pc,
        eng,
        rev1,
        c1,
        rev2,
        c2,
    }
}

fn handoff_needs(t: &Team, to: &str, task: &str, needs: &[&str]) -> Result<String, String> {
    match t.f.core.channel_frame(
        &t.pm.id,
        t.pc,
        ChannelFrame::Handoff {
            req: 9,
            to: to.into(),
            task: task.into(),
            context: None,
            needs: needs.iter().map(|n| n.to_string()).collect(),
            epoch: None,
            cwd: None,
        },
    ) {
        Some(DaemonFrame::Answer { text, .. }) => Ok(text),
        Some(DaemonFrame::Ack { ok: true, .. }) => Ok(String::new()),
        Some(DaemonFrame::Ack { error, .. }) => Err(error.unwrap_or_default()),
        other => panic!("unexpected {other:?}"),
    }
}

fn task_id(t: &Team, task: &str) -> String {
    t.f.core
        .lock()
        .db
        .query_row("SELECT id FROM crew_tasks WHERE task = ?1", [task], |r| {
            r.get(0)
        })
        .unwrap()
}

fn state(t: &Team, task: &str) -> (String, Option<String>) {
    t.f.core
        .lock()
        .db
        .query_row(
            "SELECT state, block_kind FROM crew_tasks WHERE task = ?1",
            [task],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
}

fn settle_as(t: &Team, id: &str, conn: u64, outcome: Option<&str>) {
    match t.f.core.channel_frame(
        id,
        conn,
        ChannelFrame::Complete {
            req: 5,
            epoch: None,
            note: None,
            outcome: outcome.map(Into::into),
        },
    ) {
        Some(DaemonFrame::Ack { ok: true, .. }) => {}
        other => panic!("complete refused: {other:?}"),
    }
}

fn queue_tasks(t: &Team) -> Vec<(String, i64)> {
    let inner = t.f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT task, priority FROM crew_queue ORDER BY priority DESC, enqueued_at, rowid")
        .unwrap();
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn kinds(t: &Team) -> Vec<String> {
    t.f.core
        .crew_events(1, None, None, 300)
        .unwrap()
        .events
        .into_iter()
        .map(|e| e.kind)
        .collect()
}

/// Two slices taken by the two review mates, and a merge step that needs both.
fn fanout(t: &Team) -> (String, String) {
    handoff_needs(t, "review", "slice A", &[]).unwrap();
    handoff_needs(t, "review", "slice B", &[]).unwrap();
    let (a, b) = (task_id(t, "slice A"), task_id(t, "slice B"));
    let said = handoff_needs(t, "implement", "merge", &[&a, &b]).unwrap();
    assert!(said.contains("waits on the tasks it needs"), "{said}");
    (a, b)
}

#[tokio::test]
async fn a_task_is_ready_once_every_task_it_needs_completes() {
    let t = team();
    let (a, _b) = fanout(&t);
    assert!(a.starts_with('t'));
    // Waiting is out of the queue, and says so for the `crew` tool.
    assert_eq!(state(&t, "merge").0, "waiting");
    assert!(queue_tasks(&t).is_empty());
    assert!(t
        .f
        .core
        .crew_debug(1, 20)
        .unwrap()
        .tasks
        .iter()
        .any(|x| { x.task == "merge" && x.state == "waiting" && x.needs.len() == 2 }));

    // One slice done: still waiting.
    settle_as(&t, &t.rev1.id, t.c1, None);
    assert_eq!(state(&t, "slice A").0, "completed");
    assert_eq!(state(&t, "merge").0, "waiting");
    t.f.core.drain_queues();
    assert_eq!(super::crew_queue::taken_by(&t.f, "merge"), None);

    // The second one: ready, queued as new work (nothing needs it), and the eng takes it.
    settle_as(&t, &t.rev2.id, t.c2, Some("done"));
    assert_eq!(state(&t, "merge").0, "ready");
    assert_eq!(queue_tasks(&t), [("merge".to_string(), 0)]);
    assert!(kinds(&t).contains(&"needs_ready".to_string()));
    t.f.core.drain_queues();
    assert_eq!(
        super::crew_queue::taken_by(&t.f, "merge"),
        Some(t.eng.id.clone())
    );
    assert_eq!(state(&t, "merge").0, "claimed");
}

#[tokio::test]
async fn needs_already_done_make_it_ready_at_once() {
    let t = team();
    handoff_needs(&t, "review", "slice A", &[]).unwrap();
    let a = task_id(&t, "slice A");
    settle_as(&t, &t.rev1.id, t.c1, None);
    handoff_needs(&t, "implement", "merge", &[&a]).unwrap();
    assert_eq!(
        super::crew_queue::taken_by(&t.f, "merge"),
        Some(t.eng.id.clone())
    );
}

#[tokio::test]
async fn a_failed_or_blocked_need_blocks_its_dependents_with_needs_failed() {
    let t = team();
    let (_a, _b) = fanout(&t);
    // A third task needs the merge: it blocks in turn, in the same round.
    let m = task_id(&t, "merge");
    handoff_needs(&t, "review", "ship", &[&m]).unwrap();
    assert_eq!(state(&t, "ship").0, "waiting");

    settle_as(&t, &t.rev1.id, t.c1, Some("blocked"));
    assert_eq!(state(&t, "slice A").0, "blocked");
    assert_eq!(
        state(&t, "merge"),
        ("blocked".into(), Some("needs_failed".into()))
    );
    assert_eq!(
        state(&t, "ship"),
        ("blocked".into(), Some("needs_failed".into()))
    );
    assert!(queue_tasks(&t).is_empty());
    assert!(kinds(&t).contains(&"needs_failed".to_string()));
    // The second slice finishing doesn't free it.
    settle_as(&t, &t.rev2.id, t.c2, None);
    assert_eq!(state(&t, "merge").0, "blocked");
    let blocked = t.f.core.crew_debug(1, 20).unwrap().tasks;
    let m = blocked.iter().find(|x| x.task == "merge").unwrap();
    assert!(m.block_reason.as_deref().unwrap().contains(&_a));
    // Each task carries its run's tag, as the queue and the claims do (H7, B1).
    assert!(!m.run_tag.is_empty());
    assert_eq!(
        m.run_tag,
        crate::core::live_talks::run_tag(&t.f.core.lock().db, &m.run)
    );
}

#[tokio::test]
async fn a_need_that_already_failed_blocks_at_the_handoff() {
    let t = team();
    handoff_needs(&t, "review", "slice A", &[]).unwrap();
    let a = task_id(&t, "slice A");
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    let said = handoff_needs(&t, "implement", "merge", &[&a]).unwrap();
    assert!(
        said.contains("blocked") && said.contains("owner decides"),
        "{said}"
    );
    assert_eq!(
        state(&t, "merge"),
        ("blocked".into(), Some("needs_failed".into()))
    );
}

#[tokio::test]
async fn the_owner_decides_retry_continue_or_cancel() {
    // Retry: the failed slice is queued again, the merge waits for it.
    let t = team();
    fanout(&t);
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    settle_as(&t, &t.rev2.id, t.c2, None);
    let m = task_id(&t, "merge");
    t.f.core.crew_decide(&m, CrewDecision::Retry).unwrap();
    assert_eq!(state(&t, "slice A").0, "ready");
    assert_eq!(state(&t, "merge").0, "waiting");
    assert_eq!(queue_tasks(&t), [("slice A".to_string(), 2)]);
    free(&t.f, &t.rev1.id, t.c1);
    free(&t.f, &t.rev2.id, t.c2);
    t.f.core.drain_queues();
    // The retry went to whichever review mate was free; settle its claim.
    let a = task_id(&t, "slice A");
    let holder: String =
        t.f.core
            .lock()
            .db
            .query_row(
                "SELECT mate_id FROM crew_claims WHERE task_id = ?1 AND state = 'claimed'",
                [&a],
                |r| r.get(0),
            )
            .unwrap();
    let conn = if holder == t.rev1.id { t.c1 } else { t.c2 };
    settle_as(&t, &holder, conn, None);
    assert_eq!(state(&t, "merge").0, "ready");

    // Continue: the merge goes on without the failed slice.
    let t = team();
    fanout(&t);
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    settle_as(&t, &t.rev2.id, t.c2, None);
    let m = task_id(&t, "merge");
    t.f.core.crew_decide(&m, CrewDecision::Continue).unwrap();
    assert_eq!(state(&t, "merge").0, "ready");
    assert_eq!(queue_tasks(&t), [("merge".to_string(), 0)]);
    // Deciding twice is refused: it isn't blocked any more.
    assert!(t.f.core.crew_decide(&m, CrewDecision::Retry).is_err());

    // Cancel: the run's waiting and queued work is gone.
    let t = team();
    fanout(&t);
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    let m = task_id(&t, "merge");
    t.f.core.crew_decide(&m, CrewDecision::Cancel).unwrap();
    assert_eq!(state(&t, "merge").0, "canceled");
    assert!(queue_tasks(&t).is_empty());
    assert!(kinds(&t).contains(&"decision".to_string()));
}

#[tokio::test]
async fn a_leaf_task_that_failed_can_be_retried_or_canceled() {
    let t = team();
    handoff_needs(&t, "review", "slice A", &[]).unwrap();
    let a = task_id(&t, "slice A");
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    assert_eq!(state(&t, "slice A").0, "failed");
    assert!(t.f.core.crew_decide(&a, CrewDecision::Continue).is_err());
    t.f.core.crew_decide(&a, CrewDecision::Retry).unwrap();
    assert_eq!(state(&t, "slice A").0, "ready");
    assert_eq!(queue_tasks(&t).len(), 1);

    let t = team();
    handoff_needs(&t, "review", "slice A", &[]).unwrap();
    let a = task_id(&t, "slice A");
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    t.f.core.crew_decide(&a, CrewDecision::Cancel).unwrap();
    // The record of the failure stays; nothing is queued.
    assert_eq!(state(&t, "slice A").0, "failed");
    assert!(queue_tasks(&t).is_empty());
}

#[tokio::test]
async fn needs_must_name_a_task_of_the_workspace_on_a_stage_handoff() {
    let t = team();
    let e = handoff_needs(&t, "implement", "merge", &["t_nope"]).unwrap_err();
    assert!(e.contains("no task of this workspace"), "{e}");
    handoff_needs(&t, "review", "slice A", &[]).unwrap();
    let a = task_id(&t, "slice A");
    let e = handoff_needs(&t, "eng", "merge", &[&a]).unwrap_err();
    assert!(e.contains("only works on a handoff to a crew stage"), "{e}");
    assert_eq!(
        t.f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_tasks WHERE task = 'merge'",
                [],
                |r| { r.get::<_, i64>(0) }
            )
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn work_goes_to_a_mate_with_no_claim_not_to_an_idle_holder() {
    let t = team();
    handoff_needs(&t, "review", "PR 1", &[]).unwrap();
    // rev1 answers and sits idle, still holding its claim; rev2 is busy.
    free(&t.f, &t.rev1.id, t.c1);
    t.f.core.send(to(&[&t.rev2.id], "busy")).unwrap();
    handoff_needs(&t, "review", "PR 2", &[]).unwrap();
    assert_eq!(super::crew_queue::taken_by(&t.f, "PR 2"), None);
    assert_eq!(queue_tasks(&t), [("PR 2".to_string(), 0)]);
    // Once it completes, the queue gives it the next one.
    settle_as(&t, &t.rev1.id, t.c1, None);
    t.f.core.drain_queues();
    assert_eq!(
        super::crew_queue::taken_by(&t.f, "PR 2"),
        Some(t.rev1.id.clone())
    );
}

/// A claim row on `run`, as if the mate had taken it.
fn claim_row(t: &Team, mate: &str, run: &str, epoch: i64) {
    t.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                      lease_until, claimed_at, renewed_at, from_id, from_label,
                                      task, handed_at)
             VALUES (?1, 1, ?2, 'review', 'review', ?3, 'claimed', ?4, 0, 1, 1, 'x', 'x', 't', 1)",
            params![new_id("cl"), run, mate, epoch],
        )
        .unwrap();
}

#[tokio::test]
async fn fence_and_complete_look_at_the_claim_on_their_own_run() {
    let t = team();
    claim_row(&t, &t.rev1.id, "run-x", 1);
    claim_row(&t, &t.rev1.id, "run-y", 5);
    let db = &t.f.core.lock().db;
    // Each run's own epoch passes; the other's is stale there.
    assert!(crew_claims::fence(db, &t.rev1.id, Some("run-x"), Some(1), "handoff").is_ok());
    assert!(crew_claims::fence(db, &t.rev1.id, Some("run-y"), Some(5), "handoff").is_ok());
    let e = crew_claims::fence(db, &t.rev1.id, Some("run-x"), Some(5), "handoff").unwrap_err();
    assert!(e.contains("yours is epoch 5, now epoch 1"), "{e}");
    // Completing run-x leaves run-y's claim alone.
    assert!(crew_claims::complete(
        db,
        &t.rev1.id,
        Some("run-x"),
        Outcome::Done,
        "done"
    ));
    assert_eq!(
        crew_claims::held(db, &t.rev1.id).map(|(e, r, _)| (e, r)),
        Some((5, "run-y".to_string()))
    );
}

#[tokio::test]
async fn a_queued_task_another_task_needs_rises_to_needs_priority() {
    let t = team();
    handoff_needs(&t, "review", "slice A", &[]).unwrap();
    t.f.core.send(to(&[&t.rev2.id], "busy")).unwrap();
    // Both reviewers are taken: these two wait in the queue as new work.
    handoff_needs(&t, "review", "slice B", &[]).unwrap();
    handoff_needs(&t, "review", "other", &[]).unwrap();
    assert_eq!(
        queue_tasks(&t),
        [("slice B".to_string(), 0), ("other".to_string(), 0)]
    );
    // The merge step waits on slice B: slice B goes first, the merge is not
    // queued yet, and unrelated work keeps its place.
    let b = task_id(&t, "slice B");
    handoff_needs(&t, "implement", "merge", &[&b]).unwrap();
    assert_eq!(
        queue_tasks(&t),
        [("slice B".to_string(), 1), ("other".to_string(), 0)]
    );
}

#[tokio::test]
async fn a_blocked_fanout_is_a_card_in_the_router_chat_the_owner_decides() {
    use ttyl_api::api::RouterMessageKind::Status;
    let cards = |t: &Team| -> Vec<ttyl_api::api::RouterChatMessage> {
        t.f.core
            .router_chat(1)
            .unwrap()
            .messages
            .into_iter()
            .filter(|m| {
                m.kind == Status
                    && m.run.is_some()
                    && m.state
                        .as_deref()
                        .is_some_and(|s| matches!(s, "fanout" | "decided" | "resolved"))
            })
            .collect()
    };
    let t = team();
    fanout(&t);
    assert!(cards(&t).is_empty());
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    t.f.core.flush_router_chat();
    let card = cards(&t).pop().expect("the blocked merge posts a card");
    assert_eq!(card.state.as_deref(), Some("fanout"));
    assert_eq!(card.waits.len(), 2);
    let state_of = |c: &ttyl_api::api::RouterChatMessage, task: &str| {
        c.waits
            .iter()
            .find(|w| w.task == task)
            .unwrap()
            .state
            .clone()
    };
    assert_eq!(state_of(&card, "slice A"), "failed");
    assert_eq!(state_of(&card, "slice B"), "claimed");

    // A need changing state sends the card again, same id.
    let mut rx = t.f.core.event_sender().subscribe();
    settle_as(&t, &t.rev2.id, t.c2, None);
    t.f.core.flush_router_chat();
    let card2 = cards(&t).pop().unwrap();
    assert_eq!(card2.id, card.id);
    assert_eq!(state_of(&card2, "slice B"), "completed");
    assert!(rx.try_recv().is_ok(), "the refreshed card went out");

    // The owner retries from the card; it closes and can't be decided twice.
    let done =
        t.f.core
            .decide_fanout(1, &card.id, CrewDecision::Retry)
            .unwrap();
    assert_eq!(done.state, "decided");
    assert_eq!(state(&t, "slice A").0, "ready");
    let closed = cards(&t).pop().unwrap();
    assert_eq!(
        (closed.state.as_deref(), closed.answer.as_deref()),
        (Some("decided"), Some("retry"))
    );
    assert!(matches!(
        t.f.core.decide_fanout(1, &card.id, CrewDecision::Cancel),
        Err(CoreError::Conflict(_))
    ));
    assert!(matches!(
        t.f.core.decide_fanout(1, "rc_nope", CrewDecision::Cancel),
        Err(CoreError::NotFound(_))
    ));

    // Decided on the command line instead: the card closes as resolved.
    let t = team();
    fanout(&t);
    settle_as(&t, &t.rev1.id, t.c1, Some("failed"));
    t.f.core.flush_router_chat();
    let m = task_id(&t, "merge");
    t.f.core.crew_decide(&m, CrewDecision::Cancel).unwrap();
    t.f.core.flush_router_chat();
    assert_eq!(cards(&t).pop().unwrap().state.as_deref(), Some("resolved"));
}

#[test]
fn a_task_names_only_one_pull_request() {
    use crate::core::crew_tasks::names_only;
    for t in [
        "re-review #904",
        "Re-review PR #904 at f5e05e1",
        "review o/r#904, CI green",
        "see https://github.com/o/r/pull/904",
        "PR 904",
        "re-review → #904 — é PR 904 é",
        "é/pull/ → o/r#904",
    ] {
        assert!(names_only(t, "o/r", 904, &[]), "{t}");
    }
    for t in [
        "re-review #904 and #905",
        "#592 (review): PR #904",
        "review other/repo#904",
        "no pull request here",
        "re-review #9041",
        "→ #904 — #905 é",
    ] {
        assert!(!names_only(t, "o/r", 904, &[]), "{t}");
    }
}

#[test]
fn pr_refs_survive_non_ascii_text() {
    use crate::core::crew_tasks::names_only;
    for t in [
        "Review PR #904 `lucas` → `sam`",
        "é — PR 904 — é",
        "→ https://github.com/o/r/pull/904 →",
        "résumé → re-review #904 é",
    ] {
        assert!(names_only(t, "o/r", 904, &[]), "{t}");
    }
    assert!(!names_only("→ PR 905 → #904", "o/r", 904, &[]));
}

/// A merged (or closed) pull request takes its queued re-review tasks with
/// it (#906); a task naming something else, and one a mate holds, stay.
#[tokio::test]
async fn a_merged_pull_request_drops_the_queued_tasks_that_name_only_it() {
    let t = team();
    for id in [&t.rev1.id, &t.rev2.id] {
        t.f.core.send(to(&[id], "busy")).unwrap();
    }
    for task in [
        "check o/r#7",
        "re-review o/r#7 again",
        "re-review o/r#8",
        "fix #592 in o/r#7",
    ] {
        handoff_needs(&t, "review", task, &[]).unwrap();
    }
    let dep = task_id(&t, "re-review o/r#7 again");
    handoff_needs(&t, "implement", "merge after", &[&dep]).unwrap();
    assert_eq!(queue_tasks(&t).len(), 4);

    let card = "pr_card";
    t.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at)
             VALUES (?1, ?2, NULL, 'o/r', 7, 's', 'open', 0)",
            rusqlite::params![card, t.pm.id],
        )
        .unwrap();
    t.f.core.finish_merge(card, Ok("abc".into())).unwrap();

    let left: Vec<String> = queue_tasks(&t).into_iter().map(|(t, _)| t).collect();
    assert!(left.contains(&"re-review o/r#8".to_string()), "{left:?}");
    assert!(left.contains(&"fix #592 in o/r#7".to_string()), "{left:?}");
    assert!(
        !left
            .iter()
            .any(|t| t.starts_with("re-review o/r#7") || t == "check o/r#7"),
        "{left:?}"
    );
    assert_eq!(state(&t, "check o/r#7").0, "completed");
    // A task that needed a dropped one moves on instead of blocking.
    assert_ne!(state(&t, "merge after").0, "blocked");
    assert_eq!(kinds(&t).iter().filter(|k| *k == "task_dropped").count(), 2);
}

#[test]
fn issues_a_pull_request_closes_count_as_the_pull_request() {
    use crate::core::crew_tasks::{closing_issues, names_only};
    assert_eq!(
        closing_issues("Closes #910.\n\nfixes: #12, and resolved #13. Prefixes #14"),
        vec![910, 12, 13]
    );
    assert!(closing_issues("Refs #5").is_empty());
    assert!(names_only("Fix #910", "o/r", 911, &[910]));
    assert!(names_only(
        "Re-review PR #916: add-on to #915",
        "o/r",
        916,
        &[915]
    ));
    assert!(!names_only("Fix #910", "o/r", 911, &[]));
    assert!(!names_only("Fix #910 and #912", "o/r", 911, &[910]));
}

/// The settled pull request ends the claims on its tasks too, even when the
/// task names only the issue it closes (#920).
#[tokio::test]
async fn a_merged_pull_request_ends_the_claims_on_its_tasks() {
    let t = team();
    handoff_needs(&t, "review", "Fix #910", &[]).unwrap();
    handoff_needs(&t, "review", "review o/r#8", &[]).unwrap();
    assert_eq!(
        t.f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_claims WHERE state = 'claimed'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        2
    );
    t.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at, closes)
             VALUES ('pr_card', ?1, NULL, 'o/r', 911, 's', 'open', 0, '910')",
            rusqlite::params![t.pm.id],
        )
        .unwrap();
    t.f.core.finish_merge("pr_card", Ok("abc".into())).unwrap();

    let held: Vec<String> = {
        let inner = t.f.core.lock();
        let mut s = inner
            .db
            .prepare("SELECT task FROM crew_claims WHERE state = 'claimed'")
            .unwrap();
        s.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert_eq!(held, vec!["review o/r#8".to_string()]);
    assert_eq!(state(&t, "Fix #910").0, "completed");
}

/// `Review PR #942 (closes #920)` is about #942: its issue isn't a second
/// pull request, so a re-review supersedes it.
#[tokio::test]
async fn a_review_task_naming_its_issue_still_supersedes() {
    let t = team();
    for id in [&t.rev1.id, &t.rev2.id] {
        t.f.core.send(to(&[id], "busy")).unwrap();
    }
    handoff_needs(&t, "review", "Review PR #942 (closes #920) at aaa", &[]).unwrap();
    handoff_needs(&t, "review", "Review PR #942 (closes #920) at bbb", &[]).unwrap();
    let left: Vec<String> = queue_tasks(&t).into_iter().map(|(t, _)| t).collect();
    assert_eq!(
        left,
        vec!["Review PR #942 (closes #920) at bbb".to_string()]
    );
}

/// A pull request closed without merging doesn't end claims, and its issue
/// stays open, so a task naming only the issue stays too.
#[tokio::test]
async fn a_closed_pull_request_leaves_claims_and_issue_tasks() {
    let t = team();
    handoff_needs(&t, "review", "Fix #910", &[]).unwrap();
    handoff_needs(&t, "review", "review o/r#911", &[]).unwrap();
    let db = &t.f.core.lock().db;
    let ws = 1;
    let ended = crate::core::crew_tasks::drop_for_pr(db, ws, "o/r", 911, &[910], false);
    assert!(ended.is_empty());
    let n: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM crew_claims WHERE state = 'claimed'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 2);
}

/// `request_merge` for one pull request doesn't end the claim on another.
#[tokio::test]
async fn request_merge_keeps_a_review_claim_on_another_pull_request() {
    let t = team();
    handoff_needs(&t, "review", "review o/r#8", &[]).unwrap();
    let mate = {
        let inner = t.f.core.lock();
        inner
            .db
            .query_row(
                "SELECT mate_id FROM crew_claims WHERE state = 'claimed'",
                [],
                |r| r.get::<_, String>(0),
            )
            .unwrap()
    };
    let claimed = |t: &Team| -> i64 {
        t.f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_claims WHERE state = 'claimed'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    };
    {
        let mut inner = t.f.core.lock();
        let _ =
            t.f.core
                .on_request_merge(&mut inner, &mate, "o/r#9", "ready");
    }
    assert_eq!(claimed(&t), 1);
    {
        let mut inner = t.f.core.lock();
        let _ =
            t.f.core
                .on_request_merge(&mut inner, &mate, "o/r#8", "ready");
    }
    assert_eq!(claimed(&t), 0);
}

/// Only the review stage supersedes: three `implement` tasks about one pull
/// request all stay queued.
#[tokio::test]
async fn implement_tasks_for_one_pull_request_all_stay_queued() {
    let t = team();
    t.f.core.send(to(&[&t.eng.id], "busy")).unwrap();
    for f in ["A", "B", "C"] {
        handoff_needs(
            &t,
            "implement",
            &format!("fix review finding {f} on o/r#7"),
            &[],
        )
        .unwrap();
    }
    assert_eq!(queue_tasks(&t).len(), 3);
}

/// A re-review of a pull request replaces the queued ones for it (#920).
#[tokio::test]
async fn a_new_review_task_supersedes_the_queued_ones_for_the_same_pull_request() {
    let t = team();
    for id in [&t.rev1.id, &t.rev2.id] {
        t.f.core.send(to(&[id], "busy")).unwrap();
    }
    handoff_needs(&t, "review", "re-review o/r#7 at aaa", &[]).unwrap();
    handoff_needs(&t, "review", "re-review o/r#8 at bbb", &[]).unwrap();
    handoff_needs(&t, "review", "re-review o/r#7 at ccc", &[]).unwrap();
    let left: Vec<String> = queue_tasks(&t).into_iter().map(|(t, _)| t).collect();
    assert_eq!(left.len(), 2, "{left:?}");
    assert!(
        !left.contains(&"re-review o/r#7 at aaa".to_string()),
        "{left:?}"
    );
    assert_eq!(state(&t, "re-review o/r#7 at aaa").0, "canceled");
}

/// Asking for the merge ends the reviewer's claim (#920).
#[tokio::test]
async fn request_merge_ends_the_review_claim() {
    let t = team();
    handoff_needs(&t, "review", "review o/r#7", &[]).unwrap();
    let (mate, conn) = if crew_claims::held(&t.f.core.lock().db, &t.rev1.id).is_some() {
        (t.rev1.id.clone(), t.c1)
    } else {
        (t.rev2.id.clone(), t.c2)
    };
    assert!(matches!(
        t.f.core.channel_frame(
            &mate,
            conn,
            ChannelFrame::RequestMerge {
                req: 3,
                pr: "o/r#7".into(),
                summary: "ready".into(),
                epoch: None,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert!(crew_claims::held(&t.f.core.lock().db, &mate).is_none());
    assert_eq!(state(&t, "review o/r#7").0, "completed");
}

#[tokio::test]
async fn request_merge_keeps_a_direct_claim_on_the_same_run() {
    let t = team();
    let review = "Review o/r#7";
    handoff_needs(&t, "review", review, &[]).unwrap();
    let (reviewer, epoch, run): (String, i64, String) =
        t.f.core
            .lock()
            .db
            .query_row(
                "SELECT mate_id, epoch, run FROM crew_claims WHERE task = ?1",
                [review],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
    let direct_epoch = epoch + 1;
    claim_row(&t, &reviewer, &run, direct_epoch);
    {
        let mut inner = t.f.core.lock();
        inner
            .db
            .execute(
                "UPDATE crew_claims SET stage = 'direct', task = 'Verify the native app'
             WHERE mate_id = ?1 AND run = ?2 AND epoch = ?3",
                params![reviewer, run, direct_epoch],
            )
            .unwrap();
        t.f.core
            .on_request_merge(&mut inner, &reviewer, "o/r#7", "ready")
            .unwrap();
        assert_eq!(
            crew_claims::held_on(&inner.db, &reviewer, Some(&run)),
            Some((direct_epoch, run, "direct".into()))
        );
    }
    assert_eq!(state(&t, review).0, "completed");
}

/// The crew's own task format names an issue too; with no `closes` row yet
/// (a first card), the claim still ends.
#[tokio::test]
async fn request_merge_ends_a_claim_whose_task_names_the_closing_issue() {
    let t = team();
    let task = "Review PR #942 (closes #920)";
    handoff_needs(&t, "review", task, &[]).unwrap();
    let mate = if crew_claims::held(&t.f.core.lock().db, &t.rev1.id).is_some() {
        t.rev1.id.clone()
    } else {
        t.rev2.id.clone()
    };
    {
        let mut inner = t.f.core.lock();
        let _ =
            t.f.core
                .on_request_merge(&mut inner, &mate, "o/r#942", "ready");
    }
    assert!(crew_claims::held(&t.f.core.lock().db, &mate).is_none());
    assert_eq!(state(&t, task).0, "completed");
}

#[tokio::test]
async fn the_first_merge_keeps_a_multiline_review_claim_live() {
    let t = team();
    let task = "Review o/r#7 at aaa (closes #6). Coordinate with #3\nThen re-review o/r#8 at bbb";
    handoff_needs(&t, "review", task, &[]).unwrap();
    let card: String = {
        let mut inner = t.f.core.lock();
        let db = &inner.db;
        let (mate, claimed_at): (String, i64) = db
            .query_row(
                "SELECT mate_id, claimed_at FROM crew_claims WHERE task = ?1",
                [task],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        t.f.core
            .on_request_merge(&mut inner, &mate, "o/r#7", "ready")
            .unwrap();
        // Keep the card inside the claim's lifetime so settlement can correlate it.
        inner
            .db
            .execute(
                "UPDATE merges SET created_at = ?1 WHERE repo = 'o/r' AND number = 7",
                [claimed_at],
            )
            .unwrap();
        inner
            .db
            .query_row("SELECT id FROM merges WHERE number = 7", [], |r| r.get(0))
            .unwrap()
    };
    assert_eq!(state(&t, task).0, "claimed");

    t.f.core.finish_merge(&card, Ok("abc".into())).unwrap();
    crate::core::crew_tasks::reconcile_merged(&t.f.core.lock().db);

    assert_eq!(state(&t, task).0, "claimed");
    let board = t.f.core.crew_debug(1, 10).unwrap();
    assert!(board.leases.iter().any(|lease| lease.task == task));
}

#[test]
fn review_matching_ignores_bare_mate_mentions_and_preserves_pr_references() {
    use crate::core::crew_tasks::settled_task;

    assert!(settled_task(
        "review",
        "Review PR #7. Coordinate with #3",
        "o/r",
        7,
        &[],
    ));
    for task in [
        "Review PR #7. Coordinate with #3 and review #8",
        "Review PR #7. Coordinate with PR #8",
        "Review PR #7. Coordinate with o/r#8",
    ] {
        assert!(!settled_task("review", task, "o/r", 7, &[]), "{task}");
    }
}

#[tokio::test]
async fn merged_reviews_stay_terminal_across_restarts_and_idle_sweeps() {
    use crate::core::factory::Handing;

    let mut t = team();
    let now = now_ms();
    let handoff = |task: &str| Handing {
        source_claim_id: None,
        workspace: 1,
        run: "shared-run".into(),
        from: t.pm.id.clone(),
        from_label: "pm".into(),
        task: task.into(),
        context: None,
        at: now,
    };
    let active = "Review o/r#1027 (closes #1007). Coordinate with #3.";
    let ready = "Implement Captain artifact references";
    let revised = "Re-review o/r#1028 at revised head";
    let next = "Review o/r#1029";
    let follow_up = "Update the release notes for o/r#1027";
    {
        let inner = t.f.core.lock();
        let db = &inner.db;
        crew_claims::take_direct(db, &handoff("Review o/r#1019"), "review", &t.rev1.id).unwrap();
        for (id, task, task_state) in [
            ("active", active, "ready"),
            ("ready", ready, "ready"),
            ("revised", revised, "ready"),
            ("next", next, "ready"),
            ("blocked", "Re-review o/r#1030 after fixes", "blocked"),
        ] {
            let (stage, role) = if id == "ready" {
                ("app", "eng")
            } else {
                ("review", "review")
            };
            super::super::crew_tasks::create(
                db,
                id,
                &handoff(task),
                stage,
                role,
                &[],
                task_state,
                None,
            );
        }
        crew_claims::take(
            db,
            &handoff(active),
            "review",
            "review",
            &t.rev1.id,
            Some("active"),
        )
        .unwrap();
        crew_claims::take(db, &handoff(ready), "app", "eng", &t.eng.id, Some("ready")).unwrap();
        db.execute(
            "UPDATE crew_claims SET state = 'canceled', claimed_at = ?1, ended_at = ?2
             WHERE task_id = 'ready'",
            // Still held when the review goes out at now + 3.
            params![now - 2, now + 5],
        )
        .unwrap();
        let review_handoff = Handing {
            from: t.eng.id.clone(),
            at: now + 3,
            ..handoff("Review o/r#1020")
        };
        super::super::crew_tasks::create(
            db,
            "old-review",
            &review_handoff,
            "review",
            "review",
            &[],
            "completed",
            None,
        );
        super::super::crew_tasks::set_state(db, "ready", "ready");
        crew_claims::take_direct(db, &handoff(follow_up), "eng", &t.eng.id).unwrap();
        db.execute(
            "UPDATE crew_claims SET claimed_at = ?1 WHERE task = ?2",
            params![now + 4, follow_up],
        )
        .unwrap();
        for id in ["ready", "revised", "next"] {
            assert!(super::super::crew_tasks::enqueue(db, id, 0, None));
        }
        let status = super::super::factory::crew_status(&inner, &t.pm.id).unwrap();
        assert!(status.contains("shared-run: Review o/r#1027"), "{status}");
        assert!(!status.contains("shared-run: Review o/r#1019"), "{status}");

        // A linked PR polled from GitHub and an already-settled merge card.
        // Persist both before restarting, as if the daemon stopped before cleanup.
        db.execute(
            "INSERT INTO mate_prs (mate_id, repo, number, state, created_at)
             VALUES (?1, 'o/r', 1027, 'merged', ?2)",
            params![t.pm.id, now],
        )
        .unwrap();
        db.execute(
            "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at)
             VALUES ('merged', ?1, 'shared-run', 'o/r', 1020, 'merged', 'merged', ?2)",
            params![t.rev2.id, now + 4],
        )
        .unwrap();
        db.execute(
            "UPDATE crew_claims SET renewed_at = 0, lease_until = 0 WHERE task_id = 'active'",
            [],
        )
        .unwrap();
    }
    let cfg = t.f.core.config().clone();
    let path = t.f._dir.path().join("restart.db");
    t.f.core
        .lock()
        .db
        .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    for offset in [0, 10_000] {
        t.f.core = Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&path).unwrap(),
        )
        .unwrap();
        t.f.core.tick_claims(now + offset);
        t.f.core.tick_claims(now + offset + 5_000);
        assert_eq!(state(&t, active).0, "completed");
        assert_eq!(state(&t, ready).0, "completed");
        assert_eq!(state(&t, "Re-review o/r#1030 after fixes").0, "blocked");
        let board = t.f.core.crew_debug(1, 30).unwrap();
        assert_eq!(board.leases.len(), 1);
        assert_eq!(board.leases[0].task, follow_up);
        assert_eq!(
            board
                .queue
                .iter()
                .map(|q| q.task.as_str())
                .collect::<Vec<_>>(),
            [revised, next]
        );
        assert!(!kinds(&t).iter().any(|kind| kind == "requeue"));
    }
    t.f.core
        .set_hub_url("ws://127.0.0.1:1/channel".into())
        .unwrap();
    t.f.core
        .set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
    t.f.core.drain_queues();
    let board = t.f.core.crew_debug(1, 30).unwrap();
    let reviews = board
        .leases
        .iter()
        .filter(|l| l.stage == "review")
        .collect::<Vec<_>>();
    assert_eq!(reviews.len(), 2);
    assert_ne!(reviews[0].mate_id, reviews[1].mate_id);
    assert_eq!(
        reviews.iter().map(|l| l.task.as_str()).collect::<Vec<_>>(),
        [revised, next]
    );
}

/// An outgoing review settles the slice its sender held when it was sent. A
/// claim that ended earlier (and was requeued) is not that source.
#[tokio::test]
async fn an_outgoing_review_ignores_a_source_claim_that_ended_before_it() {
    let t = team();
    let db = &t.f.core.lock().db;
    let mate = &t.rev1.id;
    db.execute_batch(&format!(
        "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id, from_label,
                                 task, handed_at, created_at, context)
         VALUES ('ta', 1, 'run-r', 'implement', 'eng', 'ready', 'pm', 'pm', 'Implement slice', 50, 50, NULL),
                ('tb', 1, 'run-r', 'review', 'review', 'ready', '{mate}', 'r', 'Review #7 at aaa', 300, 300,
                 'https://github.com/o/r/pull/7');
         INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label, task,
                                 priority, prefer_until, enqueued_at, handed_at, task_id)
         VALUES ('qa', 1, 'implement', 'eng', 'run-r', 'pm', 'pm', 'Implement slice', 0, 0, 250, 50, 'ta');
         INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                  lease_until, claimed_at, renewed_at, ended_at, from_id,
                                  from_label, task, handed_at, task_id)
         VALUES ('ca', 1, 'run-r', 'implement', 'eng', '{mate}', 'lost', 1, 0, 100, 100, 200,
                 'pm', 'pm', 'Implement slice', 50, 'ta');"
    ))
    .unwrap();
    let live = |db: &rusqlite::Connection| -> i64 {
        db.query_row("SELECT COUNT(*) FROM crew_queue WHERE id = 'qa'", [], |r| {
            r.get(0)
        })
        .unwrap()
    };
    crate::core::crew_tasks::drop_for_pr(db, 1, "o/r", 7, &[], true);
    assert_eq!(live(db), 1, "requeued slice stays live");
    let state: String = db
        .query_row("SELECT state FROM crew_tasks WHERE id = 'ta'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_ne!(state, "completed");

    // A legacy handoff cannot prove which side of an exact boundary it was on.
    db.execute("UPDATE crew_claims SET ended_at = 300 WHERE id = 'ca'", [])
        .unwrap();
    crate::core::crew_tasks::drop_for_pr(db, 1, "o/r", 7, &[], true);
    assert_eq!(live(db), 1, "legacy expiry boundary stays live");

    // A recorded source can disambiguate that same timestamp.
    db.execute(
        "UPDATE crew_tasks SET source_claim_id = 'ca' WHERE id = 'tb'",
        [],
    )
    .unwrap();
    crate::core::crew_tasks::drop_for_pr(db, 1, "other/repo", 7, &[], true);
    assert_eq!(
        live(db),
        1,
        "same-numbered PR in another repo leaves the slice live"
    );
    crate::core::crew_tasks::drop_for_pr(db, 1, "o/r", 7, &[], true);
    assert_eq!(live(db), 0, "only the captured source slice settles");
}

#[tokio::test]
async fn review_handoffs_record_the_source_before_completing_it() {
    use crate::core::factory::Handing;

    let t = team();
    for (run, target, table) in [
        ("staged", "review".to_string(), "crew_tasks"),
        ("direct", format!("#{}", t.rev1.number), "handoffs"),
    ] {
        let task = format!("Review o/r#7 ({run})");
        let source = {
            let inner = t.f.core.lock();
            crew_claims::take(
                &inner.db,
                &Handing {
                    from: t.eng.id.clone(),
                    from_label: "eng".into(),
                    workspace: 1,
                    run: run.into(),
                    task: "Implement".into(),
                    context: None,
                    source_claim_id: None,
                    at: now_ms(),
                },
                "triage",
                "pm",
                &t.pm.id,
                None,
            )
            .unwrap();
            inner
                .db
                .query_row("SELECT id FROM crew_claims WHERE run = ?1", [run], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap()
        };
        handoff_needs(&t, &target, &task, &[]).unwrap();
        let inner = t.f.core.lock();
        let recorded: Option<String> = inner
            .db
            .query_row(
                &format!("SELECT source_claim_id FROM {table} WHERE task = ?1"),
                [&task],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(recorded.as_deref(), Some(source.as_str()));
    }
}

fn claims_of(t: &Team, state: &str) -> Vec<String> {
    let inner = t.f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT task FROM crew_claims WHERE state = ?1 ORDER BY rowid")
        .unwrap();
    stmt.query_map([state], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// A review whose pull request merged while its claim sat idle stays done:
/// idle expiries and restarts (tick gaps) never put it back as rework, an
/// unrelated review stays live, and the two reviewers hold distinct PRs.
#[tokio::test]
async fn a_settled_review_stays_terminal_through_idle_expiry_and_restarts() {
    let t = team();
    handoff_needs(&t, "review", "Review o/r#1020 at aaa", &[]).unwrap();
    handoff_needs(&t, "review", "Review o/r#1031 at bbb", &[]).unwrap();
    t.f.core.drain_queues();
    // Two existing reviewers claim distinct queued PRs.
    let mut held = claims_of(&t, "claimed");
    held.sort();
    assert_eq!(held, ["Review o/r#1020 at aaa", "Review o/r#1031 at bbb"]);
    let who: i64 =
        t.f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(DISTINCT mate_id) FROM crew_claims WHERE state = 'claimed'",
                [],
                |r| r.get(0),
            )
            .unwrap();
    assert_eq!(who, 2);
    super::crew_queue::free(&t.f, &t.rev1.id, t.c1);
    super::crew_queue::free(&t.f, &t.rev2.id, t.c2);

    // #1020 merges, but nobody calls `complete`; the claim goes idle.
    t.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at)
             VALUES ('m1', ?1, NULL, 'o/r', 1020, 's', 'merged', 0)",
            [&t.rev1.id],
        )
        .unwrap();
    let t0 = now_ms();
    let grace = crate::core::crew_claims::IDLE_GRACE_MS;
    // Idle sweeps, a restart gap between, then sweeps again.
    for start in [t0, t0 + grace + 30 * 60_000] {
        let mut at = start;
        while at <= start + grace + 2 * 60_000 {
            t.f.core.tick_claims(at);
            at += 60_000;
        }
    }
    t.f.core.drain_queues();

    assert_eq!(state(&t, "Review o/r#1020 at aaa").0, "completed");
    let queue: Vec<String> = queue_tasks(&t).into_iter().map(|(t, _)| t).collect();
    assert!(
        !queue.iter().any(|q| q.contains("#1020")),
        "settled work is not rework: {queue:?}"
    );
    assert!(!claims_of(&t, "claimed").iter().any(|c| c.contains("#1020")));
    // The unrelated review is still live (queued or claimed), not completed.
    assert_ne!(state(&t, "Review o/r#1031 at bbb").0, "completed");
}

/// A bare `#42` is its own workspace's pull request: a merged `a/one#42`
/// from another workspace neither completes the queued or claimed review nor
/// lets idle expiry treat it as settled. The same merge from this workspace
/// does settle it.
#[tokio::test]
async fn a_merge_in_another_workspace_settles_nothing_here() {
    let t = team();
    let other = named(&t.f.core, "other", None);
    {
        let inner = t.f.core.lock();
        inner
            .db
            .execute(
                "UPDATE mates SET workspace = 2, session_id = NULL WHERE id = ?1",
                [&other.id],
            )
            .unwrap();
        inner
            .db
            .execute(
                "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at)
                 VALUES ('mx', ?1, NULL, 'a/one', 42, 's', 'merged', 0)",
                [&other.id],
            )
            .unwrap();
    }
    handoff_needs(&t, "review", "Review #42 at aaa", &[]).unwrap();
    t.f.core.drain_queues();
    assert_eq!(claims_of(&t, "claimed"), ["Review #42 at aaa"]);

    // Tick, then idle expiry past the grace: the claim is lost as rework
    // (back in the queue), never completed as settled.
    let t0 = now_ms();
    let grace = crate::core::crew_claims::IDLE_GRACE_MS;
    let mut at = t0;
    while at <= t0 + grace + 2 * 60_000 {
        t.f.core.tick_claims(at);
        at += 60_000;
    }
    assert_ne!(state(&t, "Review #42 at aaa").0, "completed");
    let queue: Vec<String> = queue_tasks(&t).into_iter().map(|(t, _)| t).collect();
    assert!(
        queue.iter().any(|q| q.contains("#42")) || !claims_of(&t, "claimed").is_empty(),
        "still live: {queue:?}"
    );

    // The same number merged from this workspace does settle it.
    t.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at)
             VALUES ('my', ?1, NULL, 'b/two', 42, 's', 'merged', 0)",
            [&t.rev1.id],
        )
        .unwrap();
    let inner = t.f.core.lock();
    assert_eq!(
        crate::core::crew_tasks::settled_pr(&inner.db, 1, "Review #42 at aaa", None),
        Some(("b/two".to_string(), 42))
    );
    assert_eq!(
        crate::core::crew_tasks::settled_pr(&inner.db, 2, "Review #42 at aaa", None),
        Some(("a/one".to_string(), 42))
    );
}

fn handoff_ctx(t: &Team, to: &str, task: &str, context: &str, needs: &[&str]) -> String {
    match t.f.core.channel_frame(
        &t.pm.id,
        t.pc,
        ChannelFrame::Handoff {
            req: 9,
            to: to.into(),
            task: task.into(),
            context: Some(context.into()),
            needs: needs.iter().map(|n| n.to_string()).collect(),
            epoch: None,
            cwd: None,
        },
    ) {
        Some(DaemonFrame::Answer { text, .. }) => text,
        other => panic!("{other:?}"),
    }
}

/// One workspace, two repositories, both with a #42. A task that says `#42`
/// and carries `b/two`'s URL in its context is about `b/two#42` only: the
/// merge of `a/one#42` leaves it queued, claimed and its dependent blocked;
/// the merge of `b/two#42` settles it. A bare `#42` with no context is
/// ambiguous and stays live for both.
#[tokio::test]
async fn context_qualifies_a_bare_ref_when_two_repos_share_a_number() {
    let t = team();
    {
        let inner = t.f.core.lock();
        for (id, repo) in [("ma", "a/one"), ("mb", "b/two")] {
            inner
                .db
                .execute(
                    "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at)
                     VALUES (?1, ?2, NULL, ?3, 42, 's', 'merged', 0)",
                    rusqlite::params![id, t.rev1.id, repo],
                )
                .unwrap();
        }
    }
    let url = "https://github.com/b/two/pull/42";
    // Both reviewers busy: the first task queues; a dependent waits on it.
    for id in [&t.rev1.id, &t.rev2.id] {
        t.f.core.send(to(&[id], "busy")).unwrap();
    }
    handoff_ctx(&t, "review", "Review #42 at aaa", url, &[]);
    let first = task_id(&t, "Review #42 at aaa");
    handoff_ctx(&t, "review", "Review #42 at bbb", url, &[&first]);

    {
        let db = &t.f.core.lock().db;
        let gone = |db: &rusqlite::Connection| -> Vec<String> {
            let mut s = db
                .prepare("SELECT task FROM crew_queue ORDER BY task")
                .unwrap();
            s.query_map([], |r| r.get(0)).unwrap().flatten().collect()
        };
        crate::core::crew_tasks::drop_for_pr(db, 1, "a/one", 42, &[], true);
        let left = gone(db);
        let st = |task: &str| -> String {
            db.query_row(
                "SELECT state FROM crew_tasks WHERE task = ?1",
                [task],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert_ne!(st("Review #42 at aaa"), "completed");
        assert_eq!(st("Review #42 at bbb"), "waiting");
        assert!(left.contains(&"Review #42 at aaa".to_string()), "{left:?}");
        crate::core::crew_tasks::drop_for_pr(db, 1, "b/two", 42, &[], true);
        let left = gone(db);
        assert!(!left.contains(&"Review #42 at aaa".to_string()), "{left:?}");
        assert_eq!(st("Review #42 at aaa"), "completed");
        // The bare, context-free ref is ambiguous: neither merge takes it.
        db.execute(
            "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label,
                                     task, context, priority, prefer_until, enqueued_at, handed_at)
             SELECT 'qc', workspace, stage, role, run, from_id, from_label,
                    'Review #42 at ccc', NULL, priority, 0, enqueued_at, handed_at
             FROM crew_queue LIMIT 1",
            [],
        )
        .unwrap();
        let _ = left;
        for repo in ["a/one", "b/two"] {
            crate::core::crew_tasks::drop_for_pr(db, 1, repo, 42, &[], true);
        }
        let left = gone(db);
        assert!(left.contains(&"Review #42 at ccc".to_string()), "{left:?}");
        assert_eq!(
            crate::core::crew_tasks::settled_pr(db, 1, "Review #42 at ccc", None),
            None
        );
        assert_eq!(
            crate::core::crew_tasks::settled_pr(db, 1, "Review #42 at aaa", Some(url)),
            Some(("b/two".to_string(), 42))
        );
        assert_eq!(
            crate::core::crew_tasks::settled_pr(
                db,
                1,
                "Review #42 at aaa",
                Some("https://github.com/a/one/pull/42")
            ),
            Some(("a/one".to_string(), 42))
        );
    }
}
