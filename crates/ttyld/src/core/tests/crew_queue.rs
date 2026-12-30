//! Crew stage queues, priority and affinity (#560).

use super::*;
use crate::core::crew_queue::StageTarget;
use crate::core::factory::Handing;

pub(super) fn team_on(f: &Fixture) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (1, '', 0, 1, 1)
             ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
            [],
        )
        .unwrap();
}

/// The owner keeps the crew by hand, so the Captain starts no mate and a
/// stage with none free asks the owner (core/captain_crew.rs).
pub(super) fn by_hand(f: &Fixture) {
    f.core
        .lock()
        .db
        .execute("UPDATE workspaces SET map_mode = 'manual'", [])
        .unwrap();
}

pub(super) fn busy(f: &Fixture, id: &str) {
    f.core.send(to(&[id], "busy")).unwrap();
}

pub(super) fn free(f: &Fixture, id: &str, conn: u64) {
    // Answers everything the mate was asked, each as its own reply.
    let open: Vec<String> = {
        let inner = f.core.lock();
        let mut stmt = inner
            .db
            .prepare(
                "SELECT id FROM messages WHERE mate_id = ?1 AND role = 'user'
                   AND answered_at IS NULL ORDER BY seq",
            )
            .unwrap();
        stmt.query_map([id], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    for (i, msg_id) in open.into_iter().enumerate() {
        f.core.channel_frame(
            id,
            conn,
            ChannelFrame::Reply {
                req: 100 + i as u64,
                text: "done".into(),
                msg_id: Some(msg_id),
                options: vec![],
                speak: None,
            },
        );
    }
    assert_eq!(f.core.get(id).unwrap().status, Status::Waiting);
}

/// Who the handoff of `task` was delivered to, once it was.
pub(super) fn taken_by(f: &Fixture, task: &str) -> Option<String> {
    f.core
        .lock()
        .db
        .query_row("SELECT to_id FROM handoffs WHERE task = ?1", [task], |r| {
            r.get(0)
        })
        .optional()
        .unwrap()
}

/// The tool's answer to a handoff, or `ok` when it had no special one.
pub(super) fn said(f: &Fixture, id: &str, conn: u64, to: &str, task: &str) -> String {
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
            cwd: None,
            keep: false,
        },
    ) {
        Some(DaemonFrame::Answer { text, .. }) => text,
        Some(DaemonFrame::Ack { ok: true, .. }) => "ok".into(),
        other => panic!("unexpected {other:?}"),
    }
}

pub(super) fn review_profile(f: &Fixture) {
    f.core
        .create_profile(ttyl_api::api::CreateProfile {
            name: "review".into(),
            from: None,
        })
        .unwrap();
}

pub(super) fn queued(f: &Fixture) -> Vec<String> {
    let inner = f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT task FROM crew_queue ORDER BY priority DESC, enqueued_at, rowid")
        .unwrap();
    stmt.query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// Hands `task` in `run` from `from` to stage `review` as if the tool had.
fn stage_handoff(f: &Fixture, from: &str, run: &str, task: &str, at: i64) {
    let mut inner = f.core.lock();
    let h = Handing {
        from: from.into(),
        from_label: "#2 eng".into(),
        workspace: 1,
        run: run.into(),
        task: task.into(),
        context: None,
        at,
    };
    let st = StageTarget {
        stage: "review".into(),
        role: "review".into(),
    };
    f.core
        .hand_to_stage(&mut inner, &h, &st, &[], false)
        .unwrap();
}

fn claims(f: &Fixture) -> Vec<String> {
    f.core
        .crew_events(1, None, None, 100)
        .unwrap()
        .events
        .into_iter()
        .filter(|e| e.kind == "claim")
        .map(|e| e.mate_id.unwrap_or_default())
        .collect()
}

#[tokio::test]
async fn a_stage_goes_to_a_free_mate_and_waits_in_the_queue_when_none_is() {
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let r1 = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (r1c, _r1rx) = connect(&f.core, &r1.id);

    // Free: straight to the mate, and a claim is logged.
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(r1.id.clone()));
    assert!(queued(&f).is_empty());
    assert_eq!(claims(&f), std::slice::from_ref(&r1.id));

    // Busy: it waits, and the sender is done with it.
    assert!(said(&f, &eng.id, ec, "review", "PR 2").contains("queued in stage `review`"));
    assert_eq!(taken_by(&f, "PR 2"), None);
    assert_eq!(queued(&f), ["PR 2"]);
    assert_eq!(f.core.get(&eng.id).unwrap().status, Status::Waiting);
    let crew = helper_frame(&f.core, &eng.id, ec, ChannelFrame::Crew { req: 3 }).unwrap();
    assert!(
        crew.contains("Waiting in a stage queue") && crew.contains("PR 2"),
        "{crew}"
    );

    // A mate that answered but still holds its claim isn't free (#562)...
    free(&f, &r1.id, r1c);
    f.core.drain_queues();
    assert_eq!(taken_by(&f, "PR 2"), None);
    // ...once it completes, it pulls it.
    f.core.channel_frame(
        &r1.id,
        r1c,
        ChannelFrame::Complete {
            req: 7,
            epoch: None,
            note: None,
            outcome: None,
        },
    );
    f.core.drain_queues();
    assert_eq!(taken_by(&f, "PR 2"), Some(r1.id.clone()));
    assert!(queued(&f).is_empty());
    assert_eq!(claims(&f).len(), 2);
}

#[tokio::test]
async fn rework_goes_first_then_the_oldest() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    let mut rs = Vec::new();
    for name in ["review", "rev2", "rev3"] {
        let r = named(&f.core, name, Some("review"));
        let (c, _rx) = connect(&f.core, &r.id);
        busy(&f, &r.id);
        rs.push((r, c, _rx));
    }

    stage_handoff(&f, &eng.id, "r_a", "new, older", 1_000);
    stage_handoff(&f, &eng.id, "r_b", "new, newer", 2_000);
    // r_old went through a review mate before: this is a bounce.
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task, msg_id,
                                   created_at)
             VALUES ('h1', 'r_old', 'x', 'x', ?1, '#3 review', 't', 'm', 0)",
            [&rs[0].0.id],
        )
        .unwrap();
    stage_handoff(&f, &eng.id, "r_old", "rework", 3_000);
    assert_eq!(queued(&f), ["rework", "new, older", "new, newer"]);

    // Its holder is open, but the lease has run out: anyone may take it.
    f.core
        .lock()
        .db
        .execute("UPDATE crew_queue SET prefer_until = 0", [])
        .unwrap();
    for (want, (r, c, _)) in ["rework", "new, older", "new, newer"].into_iter().zip(&rs) {
        free(&f, &r.id, *c);
        f.core.drain_queues();
        assert_eq!(taken_by(&f, want), Some(r.id.clone()), "{want}");
    }
}

#[tokio::test]
async fn a_bounced_run_waits_for_the_mate_that_held_it_then_any_mate() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    let mut rs = Vec::new();
    for name in ["review", "rev2", "rev3"] {
        let r = named(&f.core, name, Some("review"));
        let (c, rx) = connect(&f.core, &r.id);
        busy(&f, &r.id);
        rs.push((r, c, rx));
    }
    let (r1, r2, r3) = (&rs[0], &rs[1], &rs[2]);
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task, msg_id,
                                   created_at)
             VALUES ('h1', 'r_old', 'x', 'x', ?1, '#3 review', 't', 'm', 0)",
            [&r1.0.id],
        )
        .unwrap();
    let now = now_ms();
    stage_handoff(&f, &eng.id, "r_old", "bounced", now);
    stage_handoff(&f, &eng.id, "r_new", "fresh", now + 1);

    // r1 is r_old's holder but busy: it doesn't hold the bounce back, so the
    // free r2 takes it (#656).
    free(&f, &r2.0.id, r2.1);
    f.core.drain_queues();
    assert_eq!(taken_by(&f, "bounced"), Some(r2.0.id.clone()), "r1 is busy");
    free(&f, &r1.0.id, r1.1);
    f.core.drain_queues();
    assert_eq!(taken_by(&f, "fresh"), Some(r1.0.id.clone()));

    // Nobody is free, so it waits in the queue.
    f.core
        .lock()
        .db
        .execute("UPDATE handoffs SET to_id = ?1 WHERE id = 'h1'", [&r1.0.id])
        .unwrap();
    stage_handoff(&f, &eng.id, "r_old", "bounced again", now);
    assert_eq!(queued(&f), ["bounced again"]);
    free(&f, &r3.0.id, r3.1);
    f.core.drain_queues();
    // r1 holds a claim, so it has no free lane: idle r3 takes it at once.
    assert_eq!(taken_by(&f, "bounced again"), Some(r3.0.id.clone()));
}

#[tokio::test]
async fn a_bounced_run_goes_to_its_holder_while_the_holder_is_free() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    let mut rs = Vec::new();
    for name in ["review", "rev2"] {
        let r = named(&f.core, name, Some("review"));
        let (c, rx) = connect(&f.core, &r.id);
        busy(&f, &r.id);
        rs.push((r, c, rx));
    }
    let (r1, r2) = (&rs[0], &rs[1]);
    // r2 held r_old before; r1 comes first in the role.
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task, msg_id,
                                   created_at)
             VALUES ('h1', 'r_old', 'x', 'x', ?1, '#3 review', 't', 'm', 0)",
            [&r2.0.id],
        )
        .unwrap();
    let now = now_ms();
    stage_handoff(&f, &eng.id, "r_old", "bounced", now);
    stage_handoff(&f, &eng.id, "r_new", "fresh", now + 1);
    free(&f, &r1.0.id, r1.1);
    free(&f, &r2.0.id, r2.1);
    f.core.drain_queues();
    assert_eq!(taken_by(&f, "bounced"), Some(r2.0.id.clone()));
    assert_eq!(taken_by(&f, "fresh"), Some(r1.0.id.clone()));
}

fn proposals(f: &Fixture) -> Vec<String> {
    let inner = f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT text FROM router_chat WHERE state = 'proposal' ORDER BY created_at")
        .unwrap();
    let rows = stmt.query_map([], |r| r.get(0)).unwrap();
    rows.flatten().collect()
}

#[tokio::test]
async fn a_stage_whose_mates_are_all_busy_proposes_another_and_asks_again_when_the_wait_doubles() {
    let f = fixture();
    team_on(&f);
    by_hand(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    let r = named(&f.core, "review", Some("review"));
    let (_rc, _rrx) = connect(&f.core, &r.id);
    busy(&f, &r.id);
    let t0 = now_ms();
    stage_handoff(&f, &eng.id, "r_a", "PR 1", t0);
    f.core.propose_mates(t0 + 4 * 60_000);
    assert!(proposals(&f).is_empty(), "not yet");
    f.core.propose_mates(t0 + 5 * 60_000);
    let p = proposals(&f);
    assert_eq!(p.len(), 1, "{p:?}");
    assert!(
        p[0].contains("no free mate") && p[0].contains("Start review-2?"),
        "{p:?}"
    );
    // Again only once the wait has doubled.
    f.core.propose_mates(t0 + 9 * 60_000);
    assert_eq!(proposals(&f).len(), 1);
    f.core.propose_mates(t0 + 10 * 60_000);
    assert_eq!(proposals(&f).len(), 2);
}

/// A paused run waits for the owner, not for a mate: it neither asks for one
/// nor adds to the count and the wait of a card about other work.
#[tokio::test]
async fn paused_runs_dont_propose_another_mate() {
    let f = fixture();
    team_on(&f);
    by_hand(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    let r = named(&f.core, "review", Some("review"));
    let (_rc, _rrx) = connect(&f.core, &r.id);
    busy(&f, &r.id);
    let min = 60_000;
    let t0 = now_ms();
    stage_handoff(&f, &eng.id, "r_a", "PR 1", t0);
    f.core.hold_run("r_a", true).unwrap();
    f.core.propose_mates(t0 + 60 * min);
    assert_eq!(proposals(&f), Vec::<String>::new());
    // Other work in the stage is counted, and timed, without it.
    stage_handoff(&f, &eng.id, "r_b", "PR 2", t0 + 60 * min);
    f.core.propose_mates(t0 + 64 * min);
    assert_eq!(proposals(&f), Vec::<String>::new());
    f.core.propose_mates(t0 + 65 * min);
    let p = proposals(&f);
    assert_eq!(p.len(), 1, "{p:?}");
    assert!(p[0].contains("1 waiting, the oldest for 5 min"), "{p:?}");
    // Resumed, it counts again.
    f.core.hold_run("r_a", false).unwrap();
    f.core.propose_mates(t0 + 66 * min);
    let p = proposals(&f);
    assert_eq!(p.len(), 2, "{p:?}");
    assert!(p[1].contains("2 waiting, the oldest for 66 min"), "{p:?}");
}

/// A pause doesn't start the stage over: once resumed, the run that already
/// has a card gets another only when its wait has doubled.
#[tokio::test]
async fn a_pause_and_resume_doesnt_ask_for_the_same_mate_again() {
    let f = fixture();
    team_on(&f);
    by_hand(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    let r = named(&f.core, "review", Some("review"));
    let (_rc, _rrx) = connect(&f.core, &r.id);
    busy(&f, &r.id);
    let min = 60_000;
    let t0 = now_ms();
    stage_handoff(&f, &eng.id, "r_a", "PR 1", t0);
    f.core.propose_mates(t0 + 5 * min);
    assert_eq!(proposals(&f).len(), 1);
    f.core.hold_run("r_a", true).unwrap();
    f.core.propose_mates(t0 + 6 * min);
    f.core.hold_run("r_a", false).unwrap();
    f.core.propose_mates(t0 + 7 * min);
    assert_eq!(proposals(&f).len(), 1, "{:?}", proposals(&f));
    f.core.propose_mates(t0 + 10 * min);
    assert_eq!(proposals(&f).len(), 2, "{:?}", proposals(&f));
}

/// A card of the router chat waiting on `busy` review, with its id.
fn proposal_card() -> (Fixture, String, MateView, MateView) {
    let f = fixture();
    team_on(&f);
    by_hand(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    std::mem::forget(_erx);
    let r = named(&f.core, "review", Some("review"));
    let (_rc, _rrx) = connect(&f.core, &r.id);
    std::mem::forget(_rrx);
    busy(&f, &r.id);
    let t0 = now_ms();
    stage_handoff(&f, &eng.id, "r_a", "PR 1", t0);
    f.core.propose_mates(t0 + 5 * 60_000);
    let id: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT id FROM router_chat WHERE state = 'proposal'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    (f, id, eng, r)
}

fn card_state(f: &Fixture, id: &str) -> String {
    f.core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .find(|m| m.id == id)
        .and_then(|m| m.state)
        .unwrap()
}

#[tokio::test]
async fn not_now_declines_the_card_once() {
    use ttyl_api::api::ProposalAnswer;
    let (f, id, _, _) = proposal_card();
    let done = f
        .core
        .answer_proposal(1, &id, ProposalAnswer::NotNow)
        .unwrap();
    assert_eq!(done.state, "declined");
    assert_eq!(card_state(&f, &id), "declined");
    assert_eq!(queued(&f), ["PR 1"]);
    assert!(f
        .core
        .answer_proposal(1, &id, ProposalAnswer::NotNow)
        .is_err());
    assert!(f
        .core
        .answer_proposal(2, &id, ProposalAnswer::NotNow)
        .is_err());
}

#[tokio::test]
async fn send_gives_the_waiting_run_to_another_free_mate() {
    use ttyl_api::api::ProposalAnswer;
    let (f, id, eng, r) = proposal_card();
    // A mate with a claim, or the busy reviewer's own claim-free self, aside:
    let ops = named(&f.core, "ops", None);
    let (oc, _orx) = connect(&f.core, &ops.id);
    std::mem::forget(_orx);
    free(&f, &ops.id, oc);
    let done = f
        .core
        .answer_proposal(
            1,
            &id,
            ProposalAnswer::Send {
                mate_id: ops.id.clone(),
            },
        )
        .unwrap();
    assert_eq!(done.state, "sent");
    assert_eq!(done.mate_id.as_deref(), Some(ops.id.as_str()));
    assert!(queued(&f).is_empty());
    assert_eq!(taken_by(&f, "PR 1"), Some(ops.id.clone()));
    assert_eq!(card_state(&f, &id), "sent");
    // The card is answered: a second answer, or a mate that holds a claim, is refused.
    let again = f.core.answer_proposal(
        1,
        &id,
        ProposalAnswer::Send {
            mate_id: r.id.clone(),
        },
    );
    assert!(again.is_err());
    let _ = eng;
}

#[tokio::test]
async fn start_adds_a_mate_of_the_role_with_its_siblings_profile() {
    use ttyl_api::api::ProposalAnswer;
    let (f, id, _, _) = proposal_card();
    let e = f.core.answer_proposal(
        1,
        &id,
        ProposalAnswer::Start {
            model: None,
            profile: Some("nope".into()),
        },
    );
    assert!(matches!(e, Err(CoreError::NotFound(_))), "{e:?}");
    assert_eq!(card_state(&f, &id), "proposal");
    let done = f
        .core
        .answer_proposal(
            1,
            &id,
            ProposalAnswer::Start {
                model: None,
                profile: None,
            },
        )
        .unwrap();
    assert_eq!(done.state, "started");
    assert_eq!(done.label.as_deref(), Some("review-2"));
    assert!(f
        .core
        .list()
        .iter()
        .any(|m| m.name.as_deref() == Some("review-2") && m.profile == "review"));
    assert_eq!(card_state(&f, &id), "started");
}

#[tokio::test]
async fn start_still_works_when_the_queue_drained_before_the_click() {
    use ttyl_api::api::ProposalAnswer;
    // #951: the run left the queue between the card showing and Start.
    let (f, id, _, r) = proposal_card();
    assert_eq!(queued(&f), ["PR 1"]);
    f.core
        .lock()
        .db
        .execute("DELETE FROM crew_queue", [])
        .unwrap();
    // Send has nothing to hand over and is still refused.
    let sent = f.core.answer_proposal(
        1,
        &id,
        ProposalAnswer::Send {
            mate_id: r.id.clone(),
        },
    );
    assert!(
        matches!(&sent, Err(CoreError::Conflict(message)) if message == "nothing waits in `review` any more"),
        "{sent:?}"
    );
    assert_eq!(card_state(&f, &id), "proposal");
    let done = f
        .core
        .answer_proposal(
            1,
            &id,
            ProposalAnswer::Start {
                model: None,
                profile: Some("review".into()),
            },
        )
        .unwrap();
    assert_eq!(done.state, "started");
    assert_eq!(done.label.as_deref(), Some("review-2"));
    let started = f.core.get(done.mate_id.as_deref().unwrap()).unwrap();
    assert_eq!(started.name.as_deref(), Some("review-2"));
    assert_eq!(started.profile, "review");
    assert_eq!(card_state(&f, &id), "started");
}

#[tokio::test]
async fn start_works_when_roles_are_mate_names_on_the_default_profile() {
    use ttyl_api::api::ProposalAnswer;
    // #922: no `review` profile exists; the reviewer is a mate named `review`.
    let f = fixture();
    team_on(&f);
    by_hand(&f);
    let eng = named(&f.core, "eng", None);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    std::mem::forget(_erx);
    let r = named(&f.core, "review", None);
    let (_rc, _rrx) = connect(&f.core, &r.id);
    std::mem::forget(_rrx);
    busy(&f, &r.id);
    let t0 = now_ms();
    stage_handoff(&f, &eng.id, "r_a", "PR 1", t0);
    f.core.propose_mates(t0 + 5 * 60_000);
    let id: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT id FROM router_chat WHERE state = 'proposal'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let done = f
        .core
        .answer_proposal(
            1,
            &id,
            ProposalAnswer::Start {
                model: None,
                profile: None,
            },
        )
        .unwrap();
    assert_eq!(done.label.as_deref(), Some("review-2"));
    let m2 = f.core.get(done.mate_id.as_deref().unwrap()).unwrap();
    assert_eq!(m2.profile, r.profile);
    // It serves the role: it is a `review` mate and takes the queued work.
    let inner = f.core.lock();
    let ids: Vec<_> = crate::core::crew_queue::role_mates(&inner, 1, "review")
        .iter()
        .filter_map(|l| l.rec.name.clone())
        .collect();
    assert_eq!(ids, ["review", "review-2"]);
}

#[test]
fn numbered_names_serve_their_role_only() {
    use crate::core::crew_queue::serves;
    assert!(serves(Some("review-2"), "default", "review"));
    assert!(serves(Some("review"), "default", "review"));
    assert!(serves(Some("x"), "review", "review"));
    assert!(!serves(Some("review-"), "default", "review"));
    assert!(!serves(Some("review-two"), "default", "review"));
    assert!(!serves(Some("reviewer-2"), "default", "review"));
}

#[tokio::test]
async fn a_stage_with_no_mate_starts_one_and_crew_off_changes_nothing() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let _eng = named(&f.core, "eng", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    // Off: `implement` is no mate's name.
    let said = helper_frame(
        &f.core,
        &pm.id,
        pc,
        ChannelFrame::Handoff {
            req: 8,
            to: "implement".into(),
            task: "x".into(),
            context: None,
            needs: vec![],
            epoch: None,
            cwd: None,
            keep: false,
        },
    )
    .unwrap();
    assert!(said.contains("proposed a new mate `implement`"), "{said}");
    // On: it reaches the eng mate.
    team_on(&f);
    handoff(&f.core, &pm.id, pc, "implement", "LIN-9").unwrap();
    assert!(queued(&f).is_empty());
    assert_eq!(claims(&f).len(), 1);
}

#[tokio::test]
async fn crew_debug_shows_queue_stages_claims_and_the_log_tail() {
    let f = fixture();
    // Off: nothing to show.
    let off = f.core.crew_debug(1, 20).unwrap();
    assert!(!off.crew);
    assert_eq!(off.max_running, None);
    team_on(&f);
    // On: the cap the Lanes header reads (#912).
    assert!(f.core.crew_debug(1, 20).unwrap().max_running.unwrap_or(0) > 0);
    let eng = named(&f.core, "eng", None);
    let r1 = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_r1c, _r1rx) = connect(&f.core, &r1.id);

    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    said(&f, &eng.id, ec, "review", "PR 2");

    let d = f.core.crew_debug(1, 20).unwrap();
    assert!(d.crew);
    assert_eq!(d.queue.len(), 1);
    assert_eq!(d.queue[0].task, "PR 2");
    assert_eq!(d.queue[0].kind, "new");
    assert_eq!(d.queue[0].stage, "review");
    let review = d.stages.iter().find(|s| s.stage == "review").unwrap();
    assert_eq!(review.queued, 1);
    assert!(review.mates.iter().any(|m| m.mate_id == r1.id && m.busy));
    // The map's `to` rules ride along for the app's graph (#588).
    let to: Vec<_> = review.to.iter().map(|e| e.stage.as_str()).collect();
    assert_eq!(to, ["implement", "end"]);
    assert_eq!(review.to[0].when.as_deref(), Some("changes are needed"));
    assert_eq!(d.claims.len(), 1);
    assert_eq!(d.claims[0].mate_id.as_deref(), Some(r1.id.as_str()));
    // The held claim carries its task and when it was taken.
    assert_eq!(d.leases.len(), 1);
    assert_eq!(d.leases[0].mate_id, r1.id);
    assert_eq!(d.leases[0].task, "PR 1");
    assert!(d.leases[0].claimed_at > 0);
    assert!(d.leases[0].lease_until > d.leases[0].claimed_at);
    assert!(d.events.iter().any(|e| e.kind == "handoff"));
    assert!(d.last_seq >= d.events.last().unwrap().seq);
    // The tail is the newest events, oldest of them first.
    let one = f.core.crew_debug(1, 1).unwrap();
    assert_eq!(one.events.len(), 1);
    assert_eq!(one.events[0].seq, d.last_seq);
}

#[tokio::test]
async fn crew_lanes_returns_only_the_phone_snapshot_for_the_path_workspace() {
    use axum::{body::Body, http::Request};
    use serde_json::{json, Value};
    use tower::ServiceExt;

    let f = fixture();
    let snapshot = || async {
        // The workspace and event limit cannot be overridden by the query.
        let response = crate::api::router(f.core.clone())
            .oneshot(
                Request::get("/v1/workspaces/1/crew/lanes?workspace=2&tail=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1 << 20)
            .await
            .unwrap();
        serde_json::from_slice::<Value>(&body).unwrap()
    };
    assert_eq!(
        snapshot().await,
        json!({"workspace": 1, "crew": false, "stages": [], "leases": [], "events": []})
    );

    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let reviewer = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (_rc, _rrx) = connect(&f.core, &reviewer.id);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    said(&f, &eng.id, ec, "review", "PR 2");
    let lease = f.core.crew_debug(1, 1).unwrap().leases.remove(0);
    let mut expected_lease = json!({
        "mate_id": reviewer.id,
        "stage": "review",
        "run": lease.run,
        "run_tag": lease.run_tag,
        "task": "PR 1",
    });
    assert_eq!(snapshot().await["leases"], json!([expected_lease]));

    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "UPDATE crew_claims SET wait_kind = 'ci', wait_note = 'Waiting for checks',
                    wait_since = 123 WHERE workspace = 1 AND mate_id = ?1",
                [&reviewer.id],
            )
            .unwrap();
        inner.db.execute(
            "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (2, '', 0, 1, 1)
             ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
            [],
        ).unwrap();
        for i in 0..201 {
            crate::core::crew_events::record(&inner.db, 1, "status", None, None, &i.to_string());
        }
        crate::core::crew_events::record(&inner.db, 2, "status", None, None, "another workspace");
    }

    let view = snapshot().await;
    assert_eq!(view.as_object().unwrap().len(), 5);
    assert_eq!(view["workspace"], 1);
    assert_eq!(view["crew"], true);
    let review = view["stages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|stage| stage["stage"] == "review")
        .unwrap();
    assert_eq!(
        review,
        &json!({
            "stage": "review",
            "mates": [{"mate_id": reviewer.id, "busy": true, "run": lease.run}],
            "queued": 1,
        })
    );
    expected_lease["wait"] = json!({"on": "ci", "note": "Waiting for checks"});
    assert_eq!(view["leases"], json!([expected_lease]));

    let events = view["events"].as_array().unwrap();
    assert_eq!(events.len(), 200);
    for (i, event) in (1..=200).zip(events) {
        assert_eq!(event["detail"], i.to_string());
        assert_eq!(event.as_object().unwrap().len(), 6);
    }
}

#[tokio::test]
async fn crew_today_counts_routes_results_and_merges_since_a_moment() {
    let f = fixture();
    team_on(&f);
    let since = now_ms();
    {
        let inner = f.core.lock();
        let rec = |kind, mate, run, detail| {
            crate::core::crew_events::record(&inner.db, 1, kind, mate, run, detail)
        };
        rec(
            "handoff",
            None,
            Some("r_1"),
            "router to stage triage, queued: a",
        );
        rec(
            "handoff",
            None,
            Some("r_2"),
            "router to stage triage, queued: b",
        );
        // A mate's handoff is not a route.
        rec(
            "handoff",
            Some("c_1"),
            Some("r_1"),
            "to stage review, queued: a",
        );
        rec("claim_done", Some("c_1"), Some("r_1"), "completed");
        // A direct handoff ending with its session returns nothing.
        rec(
            "claim_done",
            Some("c_1"),
            Some("r_3"),
            crate::core::crew_claims::DIRECT_ENDED,
        );
        rec("claim_done", Some("c_1"), None, "moved on to new work");
        rec("merge", Some("c_1"), None, "merged: warpy-ai/ttyl#9");
        rec(
            "merge",
            Some("c_1"),
            None,
            "merge_request: warpy-ai/ttyl#10",
        );
    }
    let today = f.core.crew_today(1, since).unwrap();
    assert_eq!(
        (today.since, today.routed, today.returned, today.merged),
        (since, 2, 1, 1)
    );
    // Nothing counts from after the newest event.
    let later = f.core.crew_today(1, now_ms() + 60_000).unwrap();
    assert_eq!((later.routed, later.returned, later.merged), (0, 0, 0));
}

fn routine_to(
    f: &Fixture,
    target: &str,
    stage: Option<&str>,
) -> Result<ttyl_api::api::RoutineView, CoreError> {
    f.core.create_routine(ttyl_api::api::CreateRoutine {
        mate: String::new(),
        workspace: 1,
        schedule: "@daily".into(),
        prompt: "Check the nightly build".into(),
        target: Some(target.into()),
        stage: stage.map(Into::into),
        ..Default::default()
    })
}

#[tokio::test]
async fn a_routine_aimed_at_a_stage_queues_a_run_there() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let r = named(&f.core, "review", Some("review"));
    let (_c, _rx) = connect(&f.core, &r.id);
    busy(&f, &r.id);
    let routine = routine_to(&f, "stage", Some("review")).unwrap();
    assert_eq!(
        (routine.target.as_str(), routine.stage.as_deref()),
        ("stage", Some("review"))
    );
    assert_eq!(routine.mate, "");
    // The map has no such stage, or the target is nonsense: refused.
    assert!(routine_to(&f, "stage", Some("nowhere")).is_err());
    assert!(routine_to(&f, "stage", None).is_err());
    assert!(routine_to(&f, "elsewhere", None).is_err());
    let fired = f.core.run_routine(&routine.id).unwrap();
    assert_eq!(fired.last_result.as_deref(), Some("sent"));
    assert_eq!(queued(&f), ["Check the nightly build"]);
}

#[tokio::test]
async fn a_routine_aimed_at_the_router_posts_to_its_chat() {
    let f = fixture();
    team_on(&f);
    let routine = routine_to(&f, "router", None).unwrap();
    let fired = f.core.run_routine(&routine.id).unwrap();
    assert_eq!(fired.last_result.as_deref(), Some("sent"));
    let chat = f.core.router_chat(1).unwrap();
    assert!(
        chat.messages
            .iter()
            .any(|m| m.text == "Check the nightly build" && m.role == "router"),
        "{chat:?}"
    );
}

#[tokio::test]
async fn routines_aimed_at_a_stage_or_the_router_skip_when_crew_is_off() {
    let f = fixture();
    let to_stage = routine_to(&f, "stage", Some("review")).unwrap();
    let to_router = routine_to(&f, "router", None).unwrap();
    for id in [&to_stage.id, &to_router.id] {
        let fired = f.core.run_routine(id).unwrap();
        assert_eq!(
            fired.last_result.as_deref(),
            Some("skipped: Crew is off in this workspace")
        );
    }
    assert!(queued(&f).is_empty());
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());
}

#[tokio::test]
async fn a_routine_can_switch_its_target_and_back() {
    let f = fixture();
    let routine = routine_to(&f, "stage", Some("review")).unwrap();
    let patch = |target: &str, mate: Option<&str>| ttyl_api::api::PatchRoutine {
        target: Some(target.into()),
        mate: mate.map(Into::into),
        ..Default::default()
    };
    let r = f
        .core
        .patch_routine(&routine.id, patch("router", None))
        .unwrap();
    assert_eq!(
        (r.target.as_str(), r.stage, r.mate.as_str()),
        ("router", None, "")
    );
    let r = f
        .core
        .patch_routine(&routine.id, patch("mate", Some("pm")))
        .unwrap();
    assert_eq!(
        (r.target.as_str(), r.stage, r.mate.as_str()),
        ("mate", None, "pm")
    );
    // A mate routine can't be left without a mate, and a stage needs one.
    assert!(f
        .core
        .patch_routine(&routine.id, patch("mate", Some("")))
        .is_err());
    assert!(f
        .core
        .patch_routine(&routine.id, patch("stage", None))
        .is_err());
}

#[tokio::test]
async fn a_stage_handoff_to_a_free_mate_posts_the_bounce_note() {
    use ttyl_api::api::RouterMessageKind::Bounce;
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let r1 = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (r1c, _r1rx) = connect(&f.core, &r1.id);
    let bounces = || -> Vec<String> {
        crate::core::router_chat::messages(&f.core.lock().db, 1, 50, false)
            .unwrap()
            .into_iter()
            .filter(|m| m.kind == Bounce)
            .map(|m| m.text)
            .collect()
    };

    // The first visit to review is no bounce.
    handoff(&f.core, &eng.id, ec, "review", "Fix #77").unwrap();
    assert_eq!(taken_by(&f, "Fix #77"), Some(r1.id.clone()));
    assert!(bounces().is_empty());

    // Review sends it back to eng (the run goes along), then eng hands it to
    // review again: a free mate takes it at once, and the note is still posted.
    handoff(&f.core, &r1.id, r1c, "eng", "Needs work").unwrap();
    free(&f, &eng.id, ec);
    handoff(&f.core, &eng.id, ec, "review", "Fix #77 again").unwrap();
    assert_eq!(taken_by(&f, "Fix #77 again"), Some(r1.id.clone()));
    let b = bounces();
    assert_eq!(b.len(), 1, "{b:?}");
    assert!(b[0].ends_with("came back to review · 2nd time"), "{b:?}");
}

#[tokio::test]
async fn a_numbered_mate_has_its_role_in_the_crew_tool_and_the_listing() {
    // #922: `review-2` on the default profile fills `review`.
    let f = fixture();
    team_on(&f);
    let _eng = named(&f.core, "eng", None);
    let _r1 = named(&f.core, "review", None);
    let r2 = named(&f.core, "review-2", None);
    let (r2c, _r2rx) = connect(&f.core, &r2.id);
    let crew = helper_frame(&f.core, &r2.id, r2c, ChannelFrame::Crew { req: 3 }).unwrap();
    assert!(!crew.contains("serves no stage"), "{crew}");
    assert!(crew.contains("Your role, review, serves:"), "{crew}");
    let listed = crew.split("Who works each stage now:").nth(1).unwrap();
    assert!(listed.contains("review-2"), "{crew}");
    assert!(listed.contains("review"), "{crew}");
}

#[tokio::test]
async fn a_held_stage_hands_nothing_out_until_released() {
    let f = fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let r1 = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (r1c, _r1rx) = connect(&f.core, &r1.id);

    // A task claimed before the hold is untouched by it.
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(r1.id.clone()));
    assert!(f.core.crew_stage_hold(1, "review", true).unwrap());
    assert!(!f.core.crew_stage_hold(1, "review", true).unwrap());
    assert_eq!(taken_by(&f, "PR 1"), Some(r1.id.clone()));
    assert!(
        f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed'",
                [&r1.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap()
            == 1
    );

    // New work queues and keeps growing, though the mate frees up.
    free(&f, &r1.id, r1c);
    f.core.channel_frame(
        &r1.id,
        r1c,
        ChannelFrame::Complete {
            req: 7,
            epoch: None,
            note: None,
            outcome: None,
        },
    );
    assert!(said(&f, &eng.id, ec, "review", "PR 2").contains("queued in stage `review`"));
    assert!(said(&f, &eng.id, ec, "review", "PR 3").contains("queued in stage `review`"));
    f.core.drain_queues();
    assert_eq!(queued(&f), ["PR 2", "PR 3"]);
    assert_eq!(taken_by(&f, "PR 2"), None);

    // `next` skips it too, and says why.
    let said_next = f.core.on_next(&r1.id, None).unwrap();
    assert!(said_next.contains("held by the owner"), "{said_next}");
    assert_eq!(queued(&f), ["PR 2", "PR 3"]);

    // The debug view and the log show it.
    let debug = f.core.crew_debug(1, 20).unwrap();
    let review = debug.stages.iter().find(|s| s.stage == "review").unwrap();
    assert!(review.held && review.held_at.is_some());
    assert_eq!(review.held_by.as_deref(), Some("owner"));
    assert_eq!(review.queued, 2);

    // Releasing hands out in the usual order.
    assert!(f.core.crew_stage_hold(1, "review", false).unwrap());
    assert_eq!(taken_by(&f, "PR 2"), Some(r1.id.clone()));
    assert_eq!(queued(&f), ["PR 3"]);
    let kinds: Vec<String> = f
        .core
        .crew_events(1, None, None, 100)
        .unwrap()
        .events
        .into_iter()
        .map(|e| e.kind)
        .collect();
    assert!(kinds.contains(&"stage_held".to_string()));
    assert!(kinds.contains(&"stage_released".to_string()));
    let debug = f.core.crew_debug(1, 20).unwrap();
    assert!(
        !debug
            .stages
            .iter()
            .find(|s| s.stage == "review")
            .unwrap()
            .held
    );

    // An unknown stage is refused.
    assert!(f.core.crew_stage_hold(1, "nope", true).is_err());
}

#[tokio::test]
async fn a_helper_with_the_roles_profile_takes_no_stage_work() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let r = named(&f.core, "rev", Some("review"));
    let (ec, _erx) = connect(&f.core, &eng.id);
    let (rc, _rrx) = connect(&f.core, &r.id);
    // Its helper runs on its profile, which is the stage's role.
    helper_frame(
        &f.core,
        &r.id,
        rc,
        start("look at the tests", Some("tests")),
    )
    .unwrap();
    let h = f
        .core
        .list()
        .into_iter()
        .find(|m| m.name.as_deref() == Some("tests"))
        .unwrap();
    let (hc, _hrx) = connect(&f.core, &h.id);
    free(&f, &h.id, hc);
    busy(&f, &r.id);

    assert!(said(&f, &eng.id, ec, "review", "PR 1").contains("queued in stage `review`"));
    f.core.drain_queues();
    assert_eq!(taken_by(&f, "PR 1"), None);
    assert_eq!(queued(&f), ["PR 1"]);
    // Nor by asking for it.
    let next = helper_frame(
        &f.core,
        &h.id,
        hc,
        ChannelFrame::Next {
            req: 4,
            epoch: None,
        },
    );
    assert!(next.unwrap_err().contains("no stage"), "helpers serve none");
}
