//! Leased claims and epoch fencing (#561).

use super::crew_queue::{busy, free, queued, review_profile, said, taken_by, team_on};
use super::*;
use crate::core::crew_claims::{self, IDLE_GRACE_MS, LEASE_MS, REMIND_MS};
use crate::core::factory::Handing;

const MIN: i64 = 60_000;

fn handing(from: &str, run: &str, task: &str) -> Handing {
    Handing {
        from: from.into(),
        from_label: "#2 eng".into(),
        workspace: 1,
        run: run.into(),
        task: task.into(),
        context: None,
        at: now_ms(),
    }
}

/// The state and epoch of the claims of `mate`, oldest first.
fn rows(f: &Fixture, mate: &str) -> Vec<(String, i64)> {
    let inner = f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT state, epoch FROM crew_claims WHERE mate_id = ?1 ORDER BY rowid")
        .unwrap();
    stmt.query_map([mate], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn kinds(f: &Fixture) -> Vec<String> {
    f.core
        .crew_events(1, None, None, 200)
        .unwrap()
        .events
        .into_iter()
        .map(|e| e.kind)
        .collect()
}

/// `eng` hands `task` to stage `review`; the one free review mate takes it
/// and then goes idle again, holding the claim.
struct Held {
    f: Fixture,
    eng: MateView,
    ec: u64,
    rev: MateView,
    rc: u64,
}

fn held() -> Held {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (rc, _rrx) = connect(&f.core, &rev.id);
    std::mem::forget(_erx);
    std::mem::forget(_rrx);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(rev.id.clone()));
    free(&f, &rev.id, rc);
    Held {
        f,
        eng,
        ec,
        rev,
        rc,
    }
}

fn frame(h: &Held, id: &str, conn: u64, fr: ChannelFrame) -> Option<DaemonFrame> {
    h.f.core.channel_frame(id, conn, fr)
}

fn refused(r: Option<DaemonFrame>) -> String {
    match r {
        Some(DaemonFrame::Ack {
            ok: false,
            error: Some(e),
            ..
        }) => e,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn a_take_is_a_claim_and_a_retake_bumps_the_epoch() {
    let h = held();
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
    let run: String =
        h.f.core
            .lock()
            .db
            .query_row("SELECT run FROM crew_claims", [], |r| r.get(0))
            .unwrap();
    assert_eq!(
        crew_claims::epoch_for(&h.f.core.lock().db, &h.rev.id, &run),
        Some(1)
    );
    // The same run taken again (a bounce) is a newer epoch.
    let eng2 = named(&h.f.core, "rev2", Some("review"));
    crew_claims::take(
        &h.f.core.lock().db,
        &handing(&h.eng.id, &run, "PR 1 again"),
        "review",
        "review",
        &eng2.id,
        None,
    );
    assert_eq!(rows(&h.f, &eng2.id), [("claimed".to_string(), 2)]);
    // The one it replaced no longer holds anything.
    assert_eq!(rows(&h.f, &h.rev.id), [("canceled".to_string(), 1)]);
    assert!(kinds(&h.f).contains(&"claim".to_string()));
}

#[tokio::test]
async fn a_stale_epoch_is_refused_on_handoff_complete_request_merge_and_next() {
    let h = held();
    let run: String =
        h.f.core
            .lock()
            .db
            .query_row("SELECT run FROM crew_claims", [], |r| r.get(0))
            .unwrap();
    // Someone else takes the stage: the review mate's epoch 1 is stale.
    let rev2 = named(&h.f.core, "rev2", Some("review"));
    crew_claims::take(
        &h.f.core.lock().db,
        &handing(&h.eng.id, &run, "PR 1 again"),
        "review",
        "review",
        &rev2.id,
        None,
    );
    let before: i64 =
        h.f.core
            .lock()
            .db
            .query_row("SELECT COUNT(*) FROM handoffs", [], |r| r.get(0))
            .unwrap();

    let e = refused(frame(
        &h,
        &h.rev.id,
        h.rc,
        ChannelFrame::Handoff {
            req: 1,
            to: "eng".into(),
            task: "back to you".into(),
            context: None,
            needs: vec![],
            epoch: Some(1),
            cwd: None,
            keep: false,
        },
    ));
    assert!(
        e.contains("handoff refused") && e.contains("claim is lost"),
        "{e}"
    );
    let after: i64 =
        h.f.core
            .lock()
            .db
            .query_row("SELECT COUNT(*) FROM handoffs", [], |r| r.get(0))
            .unwrap();
    assert_eq!(before, after, "a refused handoff must hand nothing off");

    let e = refused(frame(
        &h,
        &h.rev.id,
        h.rc,
        ChannelFrame::Complete {
            req: 2,
            epoch: Some(1),
            note: None,
            outcome: None,
        },
    ));
    assert!(e.contains("complete refused"), "{e}");

    let e = refused(frame(
        &h,
        &h.rev.id,
        h.rc,
        ChannelFrame::RequestMerge {
            req: 3,
            pr: "o/r#3".into(),
            summary: "Adds CSV export; 212 tests pass.".into(),
            epoch: Some(1),
        },
    ));
    assert!(e.contains("request_merge refused"), "{e}");
    let cards: i64 =
        h.f.core
            .lock()
            .db
            .query_row("SELECT COUNT(*) FROM merges", [], |r| r.get(0))
            .unwrap();
    assert_eq!(cards, 0, "a stale request_merge must not file a card");

    // `next` (#563) fences with the same call.
    let e = crew_claims::fence(&h.f.core.lock().db, &h.rev.id, None, Some(1), "next").unwrap_err();
    assert!(e.contains("next refused") && e.contains("epoch 1"), "{e}");

    // Each refusal is in the log for `ttyl crew debug`.
    let refusals = kinds(&h.f).iter().filter(|k| *k == "claim_refused").count();
    assert_eq!(refusals, 4);
}

#[tokio::test]
async fn the_current_epoch_works_and_a_handoff_ends_the_claim() {
    let h = held();
    // Its own epoch is fine for a merge card, a complete-less handoff ends it.
    assert!(matches!(
        frame(
            &h,
            &h.rev.id,
            h.rc,
            ChannelFrame::RequestMerge {
                req: 3,
                pr: "o/r#3".into(),
                summary: "Adds CSV export; 212 tests pass.".into(),
                epoch: Some(1),
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert!(matches!(
        frame(
            &h,
            &h.rev.id,
            h.rc,
            ChannelFrame::Handoff {
                req: 4,
                to: "eng".into(),
                task: "approved".into(),
                context: None,
                needs: vec![],
                epoch: Some(1),
                cwd: None,
                keep: false,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert_eq!(rows(&h.f, &h.rev.id), [("completed".to_string(), 1)]);
    // And now a complete has nothing to complete.
    let e = refused(frame(
        &h,
        &h.rev.id,
        h.rc,
        ChannelFrame::Complete {
            req: 5,
            epoch: None,
            note: None,
            outcome: None,
        },
    ));
    assert!(e.contains("no claim"), "{e}");
    let _ = h.ec;
}

#[tokio::test]
async fn complete_releases_the_claim() {
    let h = held();
    assert!(matches!(
        frame(
            &h,
            &h.rev.id,
            h.rc,
            ChannelFrame::Complete {
                req: 2,
                epoch: Some(1),
                note: Some("nothing to review".into()),
                outcome: None,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert_eq!(rows(&h.f, &h.rev.id), [("completed".to_string(), 1)]);
    assert!(kinds(&h.f).contains(&"claim_done".to_string()));
}

#[tokio::test]
async fn a_completed_claim_does_not_fence_the_next_call() {
    let h = held();
    let ack = |r| matches!(r, Some(DaemonFrame::Ack { ok: true, .. }));
    assert!(ack(frame(
        &h,
        &h.rev.id,
        h.rc,
        ChannelFrame::Complete {
            req: 2,
            epoch: Some(1),
            note: None,
            outcome: None,
        },
    )));
    // `next` still carries epoch 1: its own finished claim, not a lost one (#906).
    crew_claims::fence(&h.f.core.lock().db, &h.rev.id, None, Some(1), "next").unwrap();
    assert!(!kinds(&h.f).contains(&"claim_refused".to_string()));
}

#[tokio::test]
async fn a_second_handoff_after_the_first_ended_the_claim_goes_through() {
    let h = held();
    let go = |req| ChannelFrame::Handoff {
        req,
        to: "eng".into(),
        task: format!("fix {req}"),
        context: None,
        needs: vec![],
        epoch: Some(1),
        cwd: None,
        keep: false,
    };
    for req in [4, 5] {
        assert!(
            matches!(
                frame(&h, &h.rev.id, h.rc, go(req)),
                Some(DaemonFrame::Ack { ok: true, .. })
            ),
            "handoff {req}"
        );
    }
    assert_eq!(rows(&h.f, &h.rev.id), [("completed".to_string(), 1)]);
}

#[tokio::test]
async fn a_failed_claim_does_not_fence_but_a_canceled_one_still_does() {
    let h = held();
    let run = run_of(&h);
    h.f.core.release_run(&run).unwrap();
    assert_eq!(rows(&h.f, &h.rev.id), [("canceled".to_string(), 1)]);
    let e = crew_claims::fence(&h.f.core.lock().db, &h.rev.id, None, Some(1), "next").unwrap_err();
    assert!(e.contains("claim is lost") && e.contains("no claim"), "{e}");

    let h = held();
    h.f.core
        .lock()
        .db
        .execute("UPDATE crew_claims SET state = 'failed'", [])
        .unwrap();
    crew_claims::fence(&h.f.core.lock().db, &h.rev.id, None, Some(1), "next").unwrap();
}

/// Ticks every minute (under the lease, so no gap) from `from` to `to`.
/// A tick of a crew whose mates answer the reminder to close their task and
/// still leave it open.
pub(super) fn idle_tick(f: &Fixture, at: i64) {
    f.core.tick_claims(at);
    let mut inner = f.core.lock();
    let mates: Vec<String> = inner.live.keys().cloned().collect();
    for id in mates {
        let n = inner
            .db
            .execute(
                "UPDATE messages SET answered_at = created_at, delivered_at = created_at
                 WHERE mate_id = ?1 AND from_label = 'router' AND answered_at IS NULL
                   AND text LIKE 'You stopped, but you still hold %'",
                [&id],
            )
            .unwrap();
        if n > 0 {
            f.core.refresh(&mut inner, &id, false);
        }
    }
}

fn tick_through(f: &Fixture, from: i64, to: i64) {
    let mut t = from;
    while t <= to {
        idle_tick(f, t);
        t += MIN;
    }
}

#[tokio::test]
async fn a_lapsed_claim_tells_its_worker_at_once() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (rc, mut rrx) = connect(&f.core, &rev.id);
    std::mem::forget(_erx);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    free(&f, &rev.id, rc);
    while rrx.try_recv().is_ok() {}
    let t0 = now_ms();
    tick_through(&f, t0, t0 + IDLE_GRACE_MS + 2 * MIN);
    let mut got = vec![];
    while let Ok(fr) = rrx.try_recv() {
        got.push(fr);
    }
    assert!(
        got.iter()
            .any(|fr| matches!(fr, DaemonFrame::ClaimLost { epoch: Some(1) })),
        "{got:?}"
    );
}

/// A lapsed claim: its holder is told, the mate that then takes the work isn't.
#[tokio::test]
async fn a_lapse_tells_the_old_holder_and_not_the_next_one() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (rc, mut rrx) = connect(&f.core, &rev.id);
    std::mem::forget(_erx);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(rev.id.clone()));
    free(&f, &rev.id, rc);
    let rev2 = named(&f.core, "rev2", Some("review"));
    let (r2c, mut r2rx) = connect(&f.core, &rev2.id);
    while rrx.try_recv().is_ok() {}
    while r2rx.try_recv().is_ok() {}
    // rev sits idle past its grace: the claim lapses and rev2 takes it.
    let t0 = now_ms();
    tick_through(&f, t0, t0 + IDLE_GRACE_MS + 2 * MIN);
    free(&f, &rev2.id, r2c);
    f.core.drain_queues();
    assert!(queued(&f).is_empty());
    let lost = |rx: &mut mpsc::UnboundedReceiver<DaemonFrame>| {
        let mut v = vec![];
        while let Ok(fr) = rx.try_recv() {
            if let DaemonFrame::ClaimLost { epoch } = fr {
                v.push(epoch);
            }
        }
        v
    };
    assert_eq!(lost(&mut rrx), [Some(1)]);
    assert!(lost(&mut r2rx).is_empty());
    assert_eq!(rows(&f, &rev2.id), [("claimed".to_string(), 2)]);
}

/// A claim with no task of its own, taken over by a queued handoff of the
/// same run: the new claim supersedes it, and only its holder hears so (#657).
#[tokio::test]
async fn superseding_a_live_claim_tells_the_old_holder_only() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let lead = named(&f.core, "lead", None);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (lc, _lrx) = connect(&f.core, &lead.id);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_rc, mut rrx) = connect(&f.core, &rev.id);
    std::mem::forget(_lrx);
    std::mem::forget(_erx);
    // eng works a run its lead gave it, so its handoffs are in that run.
    handoff(&f.core, &lead.id, lc, "eng", "build it").unwrap();
    let run: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT run FROM messages WHERE mate_id = ?1 AND kind = 'handoff'",
            [&eng.id],
            |r| r.get(0),
        )
        .unwrap();
    // rev holds the review stage of that run, busy, with no task of its own.
    crew_claims::take(
        &f.core.lock().db,
        &handing(&eng.id, &run, "PR 1"),
        "review",
        "review",
        &rev.id,
        None,
    );
    busy(&f, &rev.id);
    let said = said(&f, &eng.id, ec, "review", "PR 1 again");
    assert!(said.contains("queued"), "{said}");
    let rev2 = named(&f.core, "rev2", Some("review"));
    let (r2c, mut r2rx) = connect(&f.core, &rev2.id);
    free(&f, &rev2.id, r2c);
    while rrx.try_recv().is_ok() {}
    while r2rx.try_recv().is_ok() {}
    f.core.drain_queues();
    assert!(queued(&f).is_empty());
    let lost = |rx: &mut mpsc::UnboundedReceiver<DaemonFrame>| {
        let mut v = vec![];
        while let Ok(fr) = rx.try_recv() {
            if let DaemonFrame::ClaimLost { epoch } = fr {
                v.push(epoch);
            }
        }
        v
    };
    // Epoch 1 is eng's, from the lead's direct handoff (#675).
    assert_eq!(lost(&mut rrx), [Some(2)]);
    assert!(lost(&mut r2rx).is_empty());
    assert_eq!(rows(&f, &rev.id), [("canceled".to_string(), 2)]);
    assert_eq!(rows(&f, &rev2.id), [("claimed".to_string(), 3)]);
}

#[tokio::test]
async fn an_idle_claim_lapses_and_its_work_goes_back_as_rework() {
    let h = held();
    let t0 = now_ms();
    // The first tick has no earlier one: a gap, so it only extends.
    tick_through(&h.f, t0, t0 + IDLE_GRACE_MS - MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
    assert!(queued(&h.f).is_empty());

    tick_through(&h.f, t0 + IDLE_GRACE_MS, t0 + IDLE_GRACE_MS + 2 * MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("canceled".to_string(), 1)]);
    assert_eq!(queued(&h.f), ["PR 1"]);
    let (prio, avoid): (i64, Option<String>) =
        h.f.core
            .lock()
            .db
            .query_row("SELECT priority, avoid_id FROM crew_queue", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
    assert_eq!(prio, 2, "rework");
    assert_eq!(avoid.as_deref(), Some(h.rev.id.as_str()));
    // Both the loss and the requeue are logged, for `ttyl crew debug`.
    let k = kinds(&h.f);
    assert!(k.contains(&"claim_lost".to_string()), "{k:?}");
    assert!(k.contains(&"requeue".to_string()), "{k:?}");
    let debug = h.f.core.crew_debug(1, 50).unwrap();
    assert!(debug.claims.iter().any(|e| e.kind == "claim_lost"));
    assert!(debug.claims.iter().any(|e| e.kind == "requeue"));

    // The mate that lost it isn't handed it straight back.
    h.f.core.drain_queues();
    assert_eq!(queued(&h.f), ["PR 1"]);
    // And it's fenced: its old epoch is refused.
    let e = refused(frame(
        &h,
        &h.rev.id,
        h.rc,
        ChannelFrame::Complete {
            req: 2,
            epoch: Some(1),
            note: None,
            outcome: None,
        },
    ));
    assert!(e.contains("claim is lost") && e.contains("no claim"), "{e}");
}

fn run_of(h: &Held) -> String {
    h.f.core
        .lock()
        .db
        .query_row("SELECT run FROM crew_claims", [], |r| r.get(0))
        .unwrap()
}

/// Release on a stuck note (#659): the claim ends, its work is at the front
/// of the stage queue and not offered to the one that held it, and the
/// worker is told.
#[tokio::test]
async fn releasing_a_run_ends_the_claim_and_queues_it_at_the_front() {
    let h = held();
    let run = run_of(&h);
    let (_c, mut rx) = connect(&h.f.core, &h.rev.id);
    while rx.try_recv().is_ok() {}
    crate::core::router_chat::post_stuck(&h.f.core.lock().db, 1, &run, "PR 1 is stuck", now_ms());
    let out = h.f.core.release_run(&run).unwrap();
    let note = h.f.core.router_chat(1).unwrap().messages;
    assert_eq!(note.last().unwrap().state.as_deref(), Some("released"));
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].1, "review");
    assert_eq!(rows(&h.f, &h.rev.id), [("canceled".to_string(), 1)]);
    assert_eq!(queued(&h.f), ["PR 1"]);
    let (prio, avoid): (i64, Option<String>) =
        h.f.core
            .lock()
            .db
            .query_row("SELECT priority, avoid_id FROM crew_queue", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
    assert!(prio > crate::core::crew_queue::REWORK, "front of the queue");
    assert_eq!(avoid.as_deref(), Some(h.rev.id.as_str()));
    let mut got = vec![];
    while let Ok(fr) = rx.try_recv() {
        got.push(fr);
    }
    assert!(
        got.iter()
            .any(|fr| matches!(fr, DaemonFrame::ClaimLost { epoch: Some(1) })),
        "{got:?}"
    );
    // Nothing left to release.
    assert!(h.f.core.release_run(&run).is_err());
}

/// Pause on a bounce card: the claim ends, the run waits in the queue and
/// no mate gets it, not even a free one, until the owner resumes it.
#[tokio::test]
async fn a_paused_run_waits_until_resumed() {
    let h = held();
    let run = run_of(&h);
    let (_c, _rx) = connect(&h.f.core, &h.rev.id);
    let out = h.f.core.hold_run(&run, true).unwrap();
    assert_eq!(out.len(), 1);
    assert_eq!(rows(&h.f, &h.rev.id), [("canceled".to_string(), 1)]);
    assert_eq!(queued(&h.f), ["PR 1"]);
    // The one it was taken from may have it again: the hold alone keeps it.
    h.f.core
        .lock()
        .db
        .execute("UPDATE crew_queue SET avoid_id = NULL", [])
        .unwrap();
    h.f.core.drain_queues();
    assert_eq!(queued(&h.f), ["PR 1"]);
    // Pausing again changes nothing and is no error.
    assert!(h.f.core.hold_run(&run, true).unwrap().is_empty());
    h.f.core.hold_run(&run, false).unwrap();
    assert!(queued(&h.f).is_empty());
    assert_eq!(taken_by(&h.f, "PR 1"), Some(h.rev.id.clone()));
    let kinds: Vec<String> =
        h.f.core
            .crew_events(1, None, None, 100)
            .unwrap()
            .events
            .into_iter()
            .map(|e| e.kind)
            .collect();
    assert!(kinds.contains(&"run_held".to_string()), "{kinds:?}");
    assert!(kinds.contains(&"run_resumed".to_string()), "{kinds:?}");
    // An unknown run is refused.
    assert!(h.f.core.hold_run("r_nope", true).is_err());
}

#[tokio::test]
async fn nudging_a_run_asks_its_holder_and_a_free_run_is_refused() {
    let h = held();
    let run = run_of(&h);
    let told = h.f.core.nudge_run(&run).unwrap();
    assert_eq!(told.len(), 1);
    let said: String =
        h.f.core
            .lock()
            .db
            .query_row(
                "SELECT text FROM messages WHERE mate_id = ?1 ORDER BY seq DESC LIMIT 1",
                [&h.rev.id],
                |r| r.get(0),
            )
            .unwrap();
    assert!(said.contains("nudged") && said.contains("review"), "{said}");
    // The claim stays.
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
    assert!(h.f.core.nudge_run("no-such-run").is_err());
}

#[tokio::test]
async fn a_mate_in_a_turn_keeps_its_lease() {
    let h = held();
    busy(&h.f, &h.rev.id);
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + 3 * IDLE_GRACE_MS);
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
    let lease: i64 =
        h.f.core
            .lock()
            .db
            .query_row("SELECT lease_until FROM crew_claims", [], |r| r.get(0))
            .unwrap();
    assert_eq!(lease, t0 + 3 * IDLE_GRACE_MS + LEASE_MS);
}

/// The claim's session id, bound when the work was taken.
fn claim_session(f: &Fixture, mate: &str) -> String {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT session_id FROM crew_claims WHERE mate_id = ?1",
            [mate],
            |r| r.get::<_, Option<String>>(0),
        )
        .unwrap()
        .expect("the claim is bound to its session")
}

/// Moves the mate's current session to a new open one.
fn move_to_open_session(f: &Fixture, mate: &str) {
    let inner = f.core.lock();
    inner
        .db
        .execute(
            "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, created_at, updated_at)
             VALUES ('other', 1, ?1, 'other', 'active', 'claude', 1, 1)",
            [mate],
        )
        .unwrap();
    inner
        .db
        .execute(
            "UPDATE mates SET session_id = 'other' WHERE id = ?1",
            [mate],
        )
        .unwrap();
}

/// A mate busy in another open session doesn't renew a claim, but the claim
/// isn't over either (#921): it stays, and nothing is queued again.
#[tokio::test]
async fn a_mate_in_another_open_session_keeps_its_claim_unrenewed() {
    let h = held();
    claim_session(&h.f, &h.rev.id);
    busy(&h.f, &h.rev.id);
    move_to_open_session(&h.f, &h.rev.id);
    let lease = |h: &Held| -> i64 {
        h.f.core
            .lock()
            .db
            .query_row("SELECT renewed_at FROM crew_claims", [], |r| r.get(0))
            .unwrap()
    };
    let t0 = now_ms();
    h.f.core.tick_claims(t0);
    let before = lease(&h);
    h.f.core.tick_claims(t0 + MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
    assert_eq!(lease(&h), before, "not renewed");
    assert!(queued(&h.f).is_empty());
}

/// The claim's own session wrapping up or ending ends the claim as done.
#[tokio::test]
async fn a_claim_ends_when_its_own_session_is_over() {
    for over in [
        "UPDATE sessions SET state = 'done' WHERE id = ?1",
        "DELETE FROM sessions WHERE id = ?1",
    ] {
        let h = held();
        let session = claim_session(&h.f, &h.rev.id);
        move_to_open_session(&h.f, &h.rev.id);
        h.f.core.lock().db.execute(over, [&session]).unwrap();
        let t0 = now_ms();
        tick_through(&h.f, t0, t0 + MIN);
        assert_eq!(
            rows(&h.f, &h.rev.id),
            [("completed".to_string(), 1)],
            "{over}"
        );
        assert!(queued(&h.f).is_empty(), "{over}");
    }
}

/// A wrap-up (what every switch and idle sleep does to the session it
/// leaves) only pauses the session: the claim stays, its lease just lapses
/// as before.
#[tokio::test]
async fn a_wrapped_up_session_does_not_end_its_claim() {
    let h = held();
    let session = claim_session(&h.f, &h.rev.id);
    move_to_open_session(&h.f, &h.rev.id);
    h.f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET wrapped_at = COALESCE((SELECT MAX(seq) FROM messages WHERE session_id = ?1), 0)
             WHERE id = ?1",
            [&session],
        )
        .unwrap();
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
}

/// A claim just taken (as `next` does mid-turn) while the mate's current
/// session is another one isn't ended before its work arrives.
#[tokio::test]
async fn a_claim_taken_before_the_mate_switches_in_is_not_ended() {
    let h = held();
    claim_session(&h.f, &h.rev.id);
    move_to_open_session(&h.f, &h.rev.id);
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
}

/// A mate that handed the run's work on before going idle isn't asked to
/// redo it: the lapsed claim ends as completed and nothing is queued (#921).
#[tokio::test]
async fn a_lapsed_claim_whose_work_was_handed_on_is_not_redone() {
    let h = held();
    h.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label, task,
                                     priority, prefer_until, enqueued_at, handed_at)
             SELECT 'q_next', workspace, 'implement', 'implement', run, mate_id, 'x', 'next step',
                    0, 0, claimed_at + 1, claimed_at + 1
             FROM crew_claims",
            [],
        )
        .unwrap();
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + IDLE_GRACE_MS + 2 * MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("completed".to_string(), 1)]);
    let why: String =
        h.f.core
            .lock()
            .db
            .query_row(
                "SELECT reason FROM crew_claims WHERE mate_id = ?1 ORDER BY rowid DESC LIMIT 1",
                [&h.rev.id],
                |r| r.get(0),
            )
            .unwrap();
    assert_eq!(why, "its work was handed on");
    assert!(
        !queued(&h.f).iter().any(|t| t.contains("PR 1")),
        "no rework"
    );
}

fn stuck_notes(f: &Fixture) -> Vec<String> {
    let inner = f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT text FROM router_chat WHERE kind = 'status' AND state = 'stuck'")
        .unwrap();
    let rows = stmt.query_map([], |r| r.get(0)).unwrap();
    rows.flatten().collect()
}

#[tokio::test]
async fn a_claim_held_past_stuck_after_posts_one_note() {
    let h = held();
    busy(&h.f, &h.rev.id);
    let t0 = now_ms();
    // The default is an hour.
    tick_through(&h.f, t0, t0 + 50 * MIN);
    assert!(stuck_notes(&h.f).is_empty());
    tick_through(&h.f, t0 + 51 * MIN, t0 + 130 * MIN);
    let notes = stuck_notes(&h.f);
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(
        notes[0].contains("limit 1h") && notes[0].contains("held by"),
        "{notes:?}"
    );
}

/// The default map with `bounces: 0` on the edge into `review`, and a second
/// claim of the run on `review` in `state` (an earlier visit).
fn earlier_visit(h: &Held, state: &str) {
    let dir = h.f.core.lock().data_dir.clone();
    let path = crate::core::crew::map_path(&dir, 1);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        path,
        crate::core::crew::DEFAULT_MAP.replace(
            "        when: PR open and tests pass\n",
            "        when: PR open and tests pass\n        bounces: 0\n",
        ),
    )
    .unwrap();
    h.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                      lease_until, claimed_at, renewed_at, ended_at, from_id,
                                      from_label, task, handed_at)
             SELECT 'old', workspace, run, stage, role, mate_id, ?1, 0, lease_until, claimed_at,
                    renewed_at, renewed_at, from_id, from_label, task, handed_at
             FROM crew_claims WHERE state = 'claimed'",
            [state],
        )
        .unwrap();
}

#[tokio::test]
async fn a_run_that_came_back_past_the_bounce_limit_posts_one_note() {
    let h = held();
    busy(&h.f, &h.rev.id);
    earlier_visit(&h, "completed");
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + 5 * MIN);
    let notes = stuck_notes(&h.f);
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(
        notes[0].contains("came back to review 1 times · limit 0"),
        "{notes:?}"
    );
}

#[tokio::test]
async fn a_lost_claim_that_is_taken_again_is_not_a_bounce() {
    let h = held();
    busy(&h.f, &h.rev.id);
    earlier_visit(&h, "canceled");
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + 5 * MIN);
    assert!(stuck_notes(&h.f).is_empty());
}

#[tokio::test]
async fn a_machine_that_slept_posts_no_stuck_note() {
    let h = held();
    busy(&h.f, &h.rev.id);
    let t0 = now_ms();
    h.f.core.tick_claims(t0);
    // Two hours asleep: the first tick back is a gap.
    let wake = t0 + 120 * MIN;
    h.f.core.tick_claims(wake);
    assert!(stuck_notes(&h.f).is_empty());
    // The next ticks, seconds later, don't count the sleep either...
    h.f.core.tick_claims(wake + 5_000);
    h.f.core.tick_claims(wake + MIN);
    assert!(stuck_notes(&h.f).is_empty());
    // ...but an hour awake does.
    tick_through(&h.f, wake + 2 * MIN, wake + 62 * MIN);
    assert_eq!(stuck_notes(&h.f).len(), 1);
}

#[tokio::test]
async fn a_gap_between_ticks_extends_leases_instead_of_expiring_them() {
    let h = held();
    let t0 = now_ms();
    h.f.core.tick_claims(t0);
    idle_tick(&h.f, t0 + MIN);
    // The machine slept for an hour: every idle claim is long past its
    // grace, and none may change hands because of it.
    let wake = t0 + 60 * MIN;
    h.f.core.tick_claims(wake);
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
    let lease: i64 =
        h.f.core
            .lock()
            .db
            .query_row("SELECT lease_until FROM crew_claims", [], |r| r.get(0))
            .unwrap();
    assert!(lease >= wake + LEASE_MS, "{lease} vs {wake}");
    // The next ordinary tick finds it fresh, still not expired.
    idle_tick(&h.f, wake + MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("claimed".to_string(), 1)]);
    assert!(queued(&h.f).is_empty());
    // It then runs down the normal way.
    tick_through(&h.f, wake + 2 * MIN, wake + IDLE_GRACE_MS + 2 * MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("canceled".to_string(), 1)]);
}

#[tokio::test]
async fn nothing_is_claimed_or_fenced_while_crew_is_off() {
    let f = fixture();
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_rc, _rrx) = connect(&f.core, &rev.id);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    let n: i64 = f
        .core
        .lock()
        .db
        .query_row("SELECT COUNT(*) FROM crew_claims", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 0);
    // A worker with no claim is not fenced, whatever it sends.
    assert!(crew_claims::fence(&f.core.lock().db, &rev.id, None, None, "handoff").is_ok());
}

/// The claim is written before the work is delivered, so the event that
/// carries it holds the epoch (without one the worker is never fenced).
#[tokio::test]
async fn the_delivered_event_carries_the_epoch_direct_and_from_the_queue() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (rc, mut rrx) = connect(&f.core, &rev.id);

    // Direct: a free mate takes it at once.
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    let got = events(&mut rrx);
    let e = got
        .iter()
        .find(|(c, _)| c.contains("PR 1"))
        .expect("delivered");
    assert_eq!(e.1.epoch.as_deref(), Some("1"), "{got:?}");
    free(&f, &rev.id, rc);
    let _ = events(&mut rrx);

    // Queued: the only mate is busy when it comes; a fresh one that joins
    // pulls it, and what it is delivered carries its epoch (per run, so 1).
    busy(&f, &rev.id);
    let said = said(&f, &eng.id, ec, "review", "PR 2");
    assert!(said.contains("queued"), "{said}");
    assert_eq!(queued(&f), ["PR 2"]);
    let rev2 = named(&f.core, "rev2", Some("review"));
    let (_r2c, mut r2rx) = connect(&f.core, &rev2.id);
    f.core.drain_queues();
    assert_eq!(taken_by(&f, "PR 2"), Some(rev2.id.clone()));
    assert!(queued(&f).is_empty());
    let got = events(&mut r2rx);
    let e = got
        .iter()
        .find(|(c, _)| c.contains("PR 2"))
        .unwrap_or_else(|| panic!("drained: {got:?}"));
    assert_eq!(e.1.epoch.as_deref(), Some("1"), "{got:?}");
}

/// An idle holder sleeps before its claim lapses, so on wake its worker has
/// no epoch: ttyld fences it by the claim of the session it is in.
#[tokio::test]
async fn a_worker_without_an_epoch_is_fenced_once_its_claim_lapsed() {
    let h = held();
    // Still holding it: not fenced, as a restarted worker should work on.
    assert!(crew_claims::fence(&h.f.core.lock().db, &h.rev.id, None, None, "complete").is_ok());
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + IDLE_GRACE_MS + 2 * MIN);
    assert_eq!(rows(&h.f, &h.rev.id), [("canceled".to_string(), 1)]);
    for fr in [
        ChannelFrame::Complete {
            req: 3,
            epoch: None,
            note: None,
            outcome: None,
        },
        ChannelFrame::Handoff {
            req: 4,
            to: "eng".into(),
            task: "done".into(),
            context: None,
            needs: vec![],
            epoch: None,
            cwd: None,
            keep: false,
        },
    ] {
        let e = refused(frame(&h, &h.rev.id, h.rc, fr));
        assert!(e.contains("claim is lost"), "{e}");
    }
    assert!(kinds(&h.f).contains(&"claim_refused".to_string()));
}

/// A hand-off to a mate by name ends the sender's task and creates none for
/// the receiver (#649): the router's row for the run must not read done, and
/// no finish note goes out while the receiver works.
#[tokio::test]
async fn a_direct_handoff_does_not_end_the_run_in_the_router_chat() {
    let h = held();
    let run: String =
        h.f.core
            .lock()
            .db
            .query_row("SELECT run FROM crew_claims", [], |r| r.get(0))
            .unwrap();
    h.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO router_chat (id, workspace, role, text, tasks, created_at, kind, run,
                                      state, emitted, state_at)
             VALUES ('rc_t', 1, 'router', 'PR 1', '[]', 1, 'task', ?1, 'running', 1, 1)",
            [&run],
        )
        .unwrap();
    assert!(matches!(
        frame(
            &h,
            &h.rev.id,
            h.rc,
            ChannelFrame::Handoff {
                req: 4,
                to: "eng".into(),
                task: "approved".into(),
                context: None,
                needs: vec![],
                epoch: Some(1),
                cwd: None,
                keep: false,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert_eq!(rows(&h.f, &h.rev.id), [("completed".to_string(), 1)]);
    for _ in 0..2 {
        h.f.core.flush_router_chat();
    }
    let (state, notes): (String, i64) =
        h.f.core
            .lock()
            .db
            .query_row(
                "SELECT (SELECT state FROM router_chat WHERE id = 'rc_t'),
                    (SELECT COUNT(*) FROM router_chat WHERE kind = 'status')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
    assert_eq!((state.as_str(), notes), ("running", 0));

    // The receiver holds the run from the handoff (#675), so its `complete`
    // ends it: the row reads done and the note is the finish note.
    assert_eq!(rows(&h.f, &h.eng.id), [("claimed".to_string(), 2)]);
    assert!(matches!(
        frame(
            &h,
            &h.eng.id,
            h.ec,
            ChannelFrame::Complete {
                req: 5,
                epoch: Some(2),
                note: Some("merged #612".into()),
                outcome: None,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    for _ in 0..2 {
        h.f.core.flush_router_chat();
    }
    let (state, note): (String, String) =
        h.f.core
            .lock()
            .db
            .query_row(
                "SELECT (SELECT state FROM router_chat WHERE id = 'rc_t'),
                    (SELECT text FROM router_chat WHERE kind = 'status' AND state = 'done')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
    assert_eq!(state, "done");
    assert!(note.contains("merged #612"), "{note}");
}

/// `rev` hands the run straight to `eng` (#675) and `eng` is left holding
/// the direct claim; returns the run.
fn direct_to_eng(h: &Held) -> String {
    let run: String =
        h.f.core
            .lock()
            .db
            .query_row("SELECT run FROM crew_claims", [], |r| r.get(0))
            .unwrap();
    assert!(matches!(
        frame(
            h,
            &h.rev.id,
            h.rc,
            ChannelFrame::Handoff {
                req: 4,
                to: "eng".into(),
                task: "approved".into(),
                context: None,
                needs: vec![],
                epoch: Some(1),
                cwd: None,
                keep: false,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert_eq!(rows(&h.f, &h.eng.id), [("claimed".to_string(), 2)]);
    run
}

/// A direct receiver can still complete its claim during the idle grace.
#[tokio::test]
async fn an_idle_direct_receiver_can_complete_during_the_grace() {
    let h = held();
    direct_to_eng(&h);
    free(&h.f, &h.eng.id, h.ec);
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + IDLE_GRACE_MS - MIN);
    assert_eq!(rows(&h.f, &h.eng.id), [("claimed".to_string(), 2)]);
    assert!(!kinds(&h.f).contains(&"claim_lost".to_string()));
    // It doesn't keep eng from queued work.
    assert!(!crew_claims::holds_stage(&h.f.core.lock().db, &h.eng.id));
    assert!(matches!(
        frame(
            &h,
            &h.eng.id,
            h.ec,
            ChannelFrame::Complete {
                req: 5,
                epoch: Some(2),
                note: None,
                outcome: None,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert_eq!(rows(&h.f, &h.eng.id), [("completed".to_string(), 2)]);
}

fn assert_direct_ended(h: &Held, run: &str) {
    assert_eq!(rows(&h.f, &h.eng.id), [("completed".to_string(), 2)]);
    assert!(queued(&h.f).is_empty());
    let events = h.f.core.crew_events(1, None, None, 200).unwrap().events;
    assert!(!events.iter().any(|e| e.kind == "claim_lost"));
    assert_eq!(
        events
            .iter()
            .filter(|e| e.kind == "claim_done"
                && e.mate_id.as_deref() == Some(h.eng.id.as_str())
                && e.run.as_deref() == Some(run)
                && e.detail == crew_claims::DIRECT_ENDED)
            .count(),
        1
    );
}

#[tokio::test]
async fn a_direct_claim_ends_when_its_open_mates_session_is_done_or_archived() {
    for state in ["done", "archived"] {
        let h = held();
        let run = direct_to_eng(&h);
        let session = claim_session(&h.f, &h.eng.id);
        let t0 = now_ms();
        h.f.core.tick_claims(t0);
        h.f.core
            .lock()
            .db
            .execute(
                "UPDATE sessions SET state = ?1 WHERE id = ?2",
                [state, &session],
            )
            .unwrap();
        h.f.core.tick_claims(t0 + MIN);
        assert_direct_ended(&h, &run);
    }
}

#[tokio::test]
async fn a_direct_claim_ends_when_its_mate_switches_sessions() {
    let h = held();
    let run = direct_to_eng(&h);
    free(&h.f, &h.eng.id, h.ec);
    claim_session(&h.f, &h.eng.id);
    let t0 = now_ms();
    h.f.core.tick_claims(t0);
    move_to_open_session(&h.f, &h.eng.id);
    h.f.core.tick_claims(t0 + MIN);
    assert_direct_ended(&h, &run);
}

#[tokio::test]
async fn a_direct_claim_waits_for_delivery_to_its_session() {
    let h = held();
    direct_to_eng(&h);
    let session = claim_session(&h.f, &h.eng.id);
    move_to_open_session(&h.f, &h.eng.id);
    let updated = h.f.core.lock().db.execute(
        "UPDATE messages SET delivered_at = NULL, answered_at = NULL
         WHERE session_id = ?1 AND role = 'user' AND kind = 'handoff'",
        [&session],
    );
    assert_eq!(updated.unwrap(), 1);
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + IDLE_GRACE_MS + MIN);
    assert_eq!(rows(&h.f, &h.eng.id), [("claimed".to_string(), 2)]);
}

#[tokio::test]
async fn a_repeat_direct_handoff_to_a_done_session_keeps_its_claim_through_delivery() {
    let h = held();
    let run = direct_to_eng(&h);
    let core = &h.f.core;
    let eng = &h.eng.id;
    let first = claim_session(&h.f, eng);
    free(&h.f, eng, h.ec);
    assert!(matches!(
        core.channel_frame(
            eng,
            h.ec,
            ChannelFrame::Complete {
                req: 5,
                epoch: Some(2),
                note: None,
                outcome: None,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));

    let (conn, mut rx) = connect(core, eng);
    core.switch_session(eng, None).unwrap();
    answer_wrap_up(core, eng, conn, &mut rx, "First pass finished.");
    let other = core.get(eng).unwrap().session.unwrap();
    assert_ne!(other, first);
    core.lock()
        .db
        .execute("UPDATE sessions SET state = 'done' WHERE id = ?1", [&first])
        .unwrap();
    let (conn, mut rx) = connect(core, eng);
    busy(&h.f, eng);
    assert_eq!(core.get(eng).unwrap().status, Status::Running);
    assert!(events(&mut rx).iter().any(|(text, _)| text == "busy"));

    handoff(core, &h.rev.id, h.rc, "eng", "Follow-up").unwrap();
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + MIN);
    assert_eq!(
        core.get(eng).unwrap().session.as_deref(),
        Some(other.as_str())
    );
    assert!(events(&mut rx).is_empty());
    let expected = [("completed".to_string(), 2), ("claimed".to_string(), 3)];
    assert_eq!(rows(&h.f, eng), expected);

    reply(core, eng, conn, "Other work finished.");
    core.switch_due(Some(eng));
    answer_wrap_up(core, eng, conn, &mut rx, "Switched back for the follow-up.");
    assert_eq!(
        core.get(eng).unwrap().session.as_deref(),
        Some(first.as_str())
    );
    let (_conn, mut rx) = connect(core, eng);
    let got = events(&mut rx);
    let follow_up = got
        .iter()
        .find(|(text, _)| text.starts_with("Follow-up"))
        .unwrap();
    assert_eq!(follow_up.1.epoch.as_deref(), Some("3"));
    core.tick_claims(t0 + 2 * MIN);
    assert_eq!(rows(&h.f, eng), expected);
    crew_claims::fence(&core.lock().db, eng, Some(&run), Some(3), "complete").unwrap();
}

#[tokio::test]
async fn a_direct_claim_ends_when_its_open_mate_exhausts_the_idle_grace() {
    let h = held();
    let run = direct_to_eng(&h);
    free(&h.f, &h.eng.id, h.ec);
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + IDLE_GRACE_MS - MIN);
    h.f.core.tick_claims(t0 + IDLE_GRACE_MS - 1);
    assert_eq!(rows(&h.f, &h.eng.id), [("claimed".to_string(), 2)]);
    h.f.core.tick_claims(t0 + IDLE_GRACE_MS);
    assert_direct_ended(&h, &run);
}

/// A direct receiver that finishes `failed` ends the run failed, not done.
#[tokio::test]
async fn a_direct_receiver_that_fails_ends_the_run_failed() {
    let h = held();
    let run = direct_to_eng(&h);
    h.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO router_chat (id, workspace, role, text, tasks, created_at, kind, run,
                                      state, emitted, state_at)
             VALUES ('rc_t', 1, 'router', 'PR 1', '[]', 1, 'task', ?1, 'running', 1, 1)",
            [&run],
        )
        .unwrap();
    assert!(matches!(
        frame(
            &h,
            &h.eng.id,
            h.ec,
            ChannelFrame::Complete {
                req: 5,
                epoch: Some(2),
                note: Some("CI never went green".into()),
                outcome: Some("failed".into()),
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    for _ in 0..2 {
        h.f.core.flush_router_chat();
    }
    let (state, note): (String, String) =
        h.f.core
            .lock()
            .db
            .query_row(
                "SELECT (SELECT state FROM router_chat WHERE id = 'rc_t'),
                    (SELECT text FROM router_chat WHERE kind = 'status')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
    assert_eq!(state, "failed");
    assert!(note.contains("CI never went green"), "{note}");
}

/// A direct claim whose session is gone ends quietly: nothing is queued.
#[tokio::test]
async fn a_direct_claim_ends_with_its_session_and_queues_nothing() {
    let h = held();
    let run = direct_to_eng(&h);
    h.f.core.lock().live.remove(&h.eng.id);
    let t0 = now_ms();
    tick_through(&h.f, t0, t0 + 3 * IDLE_GRACE_MS);
    assert_direct_ended(&h, &run);
}

/// One run handed straight to two mates gives both a live claim, each with
/// its own epoch (#919): the second used to fail the unique index and burn
/// an epoch.
#[tokio::test]
async fn a_second_direct_handoff_from_one_run_gets_its_own_claim() {
    let h = held();
    let run = direct_to_eng(&h);
    let pm = named(&h.f.core, "pm", None);
    let (_pc, _prx) = connect(&h.f.core, &pm.id);
    assert!(matches!(
        frame(
            &h,
            &h.rev.id,
            h.rc,
            ChannelFrame::Handoff {
                req: 6,
                to: "pm".into(),
                task: "also this".into(),
                context: None,
                needs: vec![],
                epoch: None,
                cwd: None,
                keep: false,
            },
        ),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert_eq!(rows(&h.f, &h.eng.id), [("claimed".to_string(), 2)]);
    assert_eq!(rows(&h.f, &pm.id), [("claimed".to_string(), 3)]);
    let runs: i64 =
        h.f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_claims WHERE run = ?1 AND state = 'claimed'",
                [&run],
                |r| r.get(0),
            )
            .unwrap();
    assert_eq!(runs, 2);
}

/// A worker restarted mid-claim missed the event with its epoch (#910): ttyld
/// tells it the current one on connect, and a mate with no claim hears nothing.
#[tokio::test]
async fn a_restarted_worker_is_told_the_epoch_it_holds() {
    let h = held();
    h.f.core.channel_closed(&h.rev.id, h.rc);
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sec = secret(&h.f.core, &h.rev.id);
    let conn = h.f.core.channel_hello(&h.rev.id, &sec, tx).unwrap();
    let mut claims = vec![];
    while let Ok(fr) = rx.try_recv() {
        if let DaemonFrame::Claim { epoch } = fr {
            claims.push(epoch);
        }
    }
    assert_eq!(claims, [1]);
    // The engineer holds no claim: a reconnect brings no `Claim`.
    h.f.core.channel_closed(&h.eng.id, h.ec);
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sec = secret(&h.f.core, &h.eng.id);
    h.f.core.channel_hello(&h.eng.id, &sec, tx).unwrap();
    while let Ok(fr) = rx.try_recv() {
        assert!(!matches!(fr, DaemonFrame::Claim { .. }));
    }
    // Its next handoff, carrying that epoch, goes through.
    let go = ChannelFrame::Handoff {
        req: 9,
        to: "eng".into(),
        task: "fix".into(),
        context: None,
        needs: vec![],
        epoch: Some(1),
        cwd: None,
        keep: false,
    };
    assert!(matches!(
        h.f.core.channel_frame(&h.rev.id, conn, go),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
}

#[tokio::test]
async fn a_run_less_message_after_the_handoff_does_not_split_the_run() {
    // A feed digest, owner chat or wrap-up lands after the handoff (#918).
    let h = held();
    let run: String =
        h.f.core
            .lock()
            .db
            .query_row("SELECT run FROM crew_claims", [], |r| r.get(0))
            .unwrap();
    h.f.core
        .send(super::to(&[&h.rev.id], "how is it going?"))
        .unwrap();
    assert_eq!(
        crate::core::factory::current_run(&h.f.core.lock(), &h.rev.id),
        Some(run.clone())
    );
    handoff(&h.f.core, &h.rev.id, h.rc, "eng", "changes requested").unwrap();
    // The claim on the real run ended, and the handoff stayed in that run.
    assert_eq!(rows(&h.f, &h.rev.id), [("completed".to_string(), 1)]);
    let runs: Vec<String> = {
        let inner = h.f.core.lock();
        let mut stmt = inner
            .db
            .prepare("SELECT DISTINCT run FROM crew_claims")
            .unwrap();
        stmt.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert_eq!(runs, [run]);
}

/// A newer direct claim beside a stage claim doesn't take over what the mate
/// is shown on or what `held` reports: the lane title is the stage task.
#[tokio::test]
async fn a_newer_direct_claim_does_not_replace_the_stage_claim_as_the_active_task() {
    let h = held();
    let stage_run = run_of(&h);
    busy(&h.f, &h.rev.id);
    h.f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, session_id, mate_id, state,
                                      epoch, lease_until, claimed_at, renewed_at, from_id,
                                      from_label, task, context, handed_at, task_id)
             SELECT 'cl_native', workspace, 'run_native', 'direct', role, NULL, mate_id, 'claimed',
                    9, lease_until, claimed_at + 1000, renewed_at, from_id, from_label,
                    'native follow-up', NULL, handed_at, NULL
             FROM crew_claims WHERE mate_id = ?1",
            [&h.rev.id],
        )
        .unwrap();
    let (_, run, stage) = crew_claims::held(&h.f.core.lock().db, &h.rev.id).unwrap();
    assert_eq!(
        (run.as_str(), stage.as_str()),
        (stage_run.as_str(), "review")
    );
    let board = h.f.core.crew_debug(1, 10).unwrap();
    let mate = board
        .stages
        .iter()
        .flat_map(|s| s.mates.iter())
        .find(|m| m.mate_id == h.rev.id)
        .unwrap();
    assert_eq!(mate.run.as_deref(), Some(stage_run.as_str()));
}

/// What the router told `mate` that no handoff brought.
fn reminders(f: &Fixture, mate: &str) -> Vec<String> {
    let inner = f.core.lock();
    let mut stmt = inner
        .db
        .prepare(
            "SELECT text FROM messages WHERE mate_id = ?1 AND from_label = 'router'
             ORDER BY seq",
        )
        .unwrap();
    stmt.query_map([mate], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

#[tokio::test]
async fn a_mate_that_stops_with_its_task_open_is_asked_once_to_close_it() {
    let h = held();
    let t0 = now_ms();
    h.f.core.tick_claims(t0);
    h.f.core.tick_claims(t0 + REMIND_MS - 1);
    assert!(reminders(&h.f, &h.rev.id).is_empty(), "too early");
    h.f.core.tick_claims(t0 + REMIND_MS);
    let said = reminders(&h.f, &h.rev.id);
    assert_eq!(said.len(), 1);
    assert!(said[0].contains("`PR 1`") && said[0].contains("`review`"));
    assert!(said[0].contains("`complete`"), "{}", said[0]);

    // It answers and still doesn't close it: no second one.
    free(&h.f, &h.rev.id, h.rc);
    h.f.core.tick_claims(t0 + 3 * REMIND_MS);
    h.f.core.tick_claims(t0 + 5 * REMIND_MS);
    assert_eq!(reminders(&h.f, &h.rev.id).len(), 1);

    // Work it was given since, left open again, is worth another.
    busy(&h.f, &h.rev.id);
    free(&h.f, &h.rev.id, h.rc);
    h.f.core.tick_claims(t0 + 6 * REMIND_MS);
    assert_eq!(reminders(&h.f, &h.rev.id).len(), 2);
}

#[tokio::test]
async fn a_mate_that_closed_its_task_or_still_works_on_it_is_not_reminded() {
    let h = held();
    let t0 = now_ms();
    h.f.core.tick_claims(t0);
    // A build it left running isn't the end of its work.
    let running = |on: bool| {
        h.f.core.lock().live.get_mut(&h.rev.id).unwrap().background = match on {
            true => vec![ttyl_api::channel::BackgroundCommand {
                id: "bg".into(),
                command: "cargo build".into(),
                started_at: t0,
            }],
            false => vec![],
        }
    };
    running(true);
    h.f.core.tick_claims(t0 + REMIND_MS);
    assert!(reminders(&h.f, &h.rev.id).is_empty());
    running(false);
    frame(
        &h,
        &h.rev.id,
        h.rc,
        ChannelFrame::Complete {
            req: 1,
            epoch: Some(1),
            note: None,
            outcome: None,
        },
    );
    h.f.core.tick_claims(t0 + 2 * REMIND_MS);
    assert!(reminders(&h.f, &h.rev.id).is_empty());
}

#[tokio::test]
async fn the_message_that_brings_stage_work_says_to_close_it_and_the_chat_does_not() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_rc, mut rrx) = connect(&f.core, &rev.id);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    let mut got = None;
    while let Ok(fr) = rrx.try_recv() {
        if let DaemonFrame::Event { content, .. } = fr {
            got = Some(content);
        }
    }
    let got = got.expect("the task was delivered");
    assert!(got.starts_with("PR 1"), "{got}");
    assert!(
        got.contains("stage `review`") && got.contains("`complete`"),
        "{got}"
    );
    let stored: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT text FROM messages WHERE mate_id = ?1 AND kind = 'handoff'",
            [&rev.id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!stored.contains("`complete`"), "{stored}");
}
