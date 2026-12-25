//! Tasks that wait: they free their mate, don't lapse, and go on where they
//! stopped (core/crew_waits.rs).

use super::crew_queue::{busy, free, queued, review_profile, said, taken_by, team_on};
use super::*;
use crate::core::crew_claims::IDLE_GRACE_MS;

const MIN: i64 = 60_000;

type Rx = mpsc::UnboundedReceiver<DaemonFrame>;

/// `eng` hands work to stage `review`, and the one review mate takes PR 1.
struct Held {
    f: Fixture,
    eng: MateView,
    ec: u64,
    rev: MateView,
    rc: u64,
    rrx: Rx,
    first: String,
}

fn held() -> Held {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let rev = named(&f.core, "review", None);
    let (ec, erx) = connect(&f.core, &eng.id);
    let (rc, rrx) = connect(&f.core, &rev.id);
    std::mem::forget(erx);
    handoff(&f.core, &eng.id, ec, "review", "PR 1").unwrap();
    assert_eq!(taken_by(&f, "PR 1"), Some(rev.id.clone()));
    let first = session(&f, &rev.id);
    Held {
        f,
        eng,
        ec,
        rev,
        rc,
        rrx,
        first,
    }
}

fn session(f: &Fixture, id: &str) -> String {
    f.core.get(id).unwrap().session.unwrap()
}

fn status(f: &Fixture, id: &str, conn: u64, state: ChannelState, note: &str) {
    let ack = f.core.channel_frame(
        id,
        conn,
        ChannelFrame::SetStatus {
            req: 1,
            state,
            note: Some(note.into()),
            emoji: None,
        },
    );
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
}

/// Replies to everything `id` was asked, without checking what it is after.
fn answer_all(f: &Fixture, id: &str, conn: u64, text: &str) {
    let open: Vec<String> = {
        let inner = f.core.lock();
        let mut stmt = inner
            .db
            .prepare(
                "SELECT id FROM messages WHERE mate_id = ?1 AND role = 'user'
                   AND delivered_at IS NOT NULL AND answered_at IS NULL ORDER BY seq",
            )
            .unwrap();
        stmt.query_map([id], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert!(!open.is_empty());
    for msg_id in open {
        f.core.channel_frame(
            id,
            conn,
            ChannelFrame::Reply {
                req: 2,
                text: text.into(),
                msg_id: Some(msg_id),
                options: vec![],
                speak: None,
            },
        );
    }
}

fn wait(f: &Fixture, id: &str, conn: u64, needs: &[&str], minutes: Option<u32>) -> (bool, String) {
    match f.core.channel_frame(
        id,
        conn,
        ChannelFrame::Wait {
            req: 3,
            needs: needs.iter().map(|s| s.to_string()).collect(),
            minutes,
            note: None,
            epoch: None,
        },
    ) {
        Some(DaemonFrame::Answer { text, .. }) => (true, text),
        Some(DaemonFrame::Ack {
            ok: false, error, ..
        }) => (false, error.unwrap_or_default()),
        other => panic!("unexpected {other:?}"),
    }
}

/// `(task, state, wait_kind)` of the claims of `mate`, oldest first.
fn waits(f: &Fixture, mate: &str) -> Vec<(String, String, Option<String>)> {
    let inner = f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT task, state, wait_kind FROM crew_claims WHERE mate_id = ?1 ORDER BY rowid")
        .unwrap();
    stmt.query_map([mate], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn row(task: &str, state: &str, kind: Option<&str>) -> (String, String, Option<String>) {
    (task.into(), state.into(), kind.map(Into::into))
}

fn tick(f: &Fixture, from: i64, to: i64) {
    let mut t = from;
    while t <= to {
        super::crew_claims::idle_tick(f, t);
        f.core.tick_waits(t);
        t += MIN;
    }
}

/// The open question cards of the Captain's chat: `(id, text)`.
fn cards(f: &Fixture) -> Vec<(String, String)> {
    f.core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .filter(|m| {
            m.kind == ttyl_api::api::RouterMessageKind::Ask && m.state.as_deref() == Some("open")
        })
        .map(|m| (m.id, m.text))
        .collect()
}

fn answer(f: &Fixture, id: &str, text: &str) {
    let got = f.core.answer_ask(1, id, text).unwrap();
    assert_eq!(got.state, "answered");
}

/// Moves `id` to the session its oldest undelivered message is in, as the
/// tick does, and connects it there.
fn switch(f: &Fixture, id: &str, conn: u64, rx: &mut Rx) -> (u64, Rx) {
    let was = session(f, id);
    f.core.switch_due(Some(id));
    if session(f, id) == was {
        answer_wrap_up(&f.core, id, conn, rx, "Noted.");
    }
    assert_ne!(session(f, id), was);
    connect(&f.core, id)
}

/// Dec 23: the lead's task lapsed while it sat idle, then it said it was
/// blocked. The question went nowhere and the queue behind it stood still.
#[tokio::test]
async fn a_lead_that_reports_blocked_after_its_claim_lapsed_gets_task_and_answer_back() {
    let mut h = held();
    let (f, rev) = (&h.f, &h.rev);
    answer_all(f, &rev.id, h.rc, "Looking at it.");
    let t0 = now_ms();
    tick(f, t0, t0 + IDLE_GRACE_MS + MIN);
    assert_eq!(waits(f, &rev.id), [row("PR 1", "canceled", None)]);
    assert_eq!(queued(f), ["PR 1"]);

    busy(f, &rev.id);
    status(f, &rev.id, h.rc, ChannelState::Blocked, "need the path");
    assert_eq!(
        waits(f, &rev.id),
        [
            row("PR 1", "canceled", None),
            row("PR 1", "claimed", Some("owner"))
        ]
    );
    assert!(queued(f).is_empty());
    answer_all(f, &rev.id, h.rc, "Where is the game project?");
    let asked = cards(f);
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].1, "Where is the game project?");

    // It waits as long as it takes, and the mate takes the next task.
    let t1 = now_ms();
    tick(f, t1, t1 + 3 * IDLE_GRACE_MS);
    said(f, &h.eng.id, h.ec, "review", "PR 2");
    f.core.drain_queues();
    assert_eq!(taken_by(f, "PR 2"), Some(rev.id.clone()));
    let (rc, mut rrx) = switch(f, &rev.id, h.rc, &mut h.rrx);
    assert!(events(&mut rrx).iter().any(|(t, _)| t.starts_with("PR 2")));
    assert_eq!(cards(f).len(), 1);

    // The answer waits for the turn on PR 2, then lands where PR 1 stopped.
    answer(f, &asked[0].0, "It's in ~/games/riocht");
    assert!(cards(f).is_empty());
    assert_ne!(session(f, &rev.id), h.first);
    assert_eq!(waits(f, &rev.id)[1], row("PR 1", "claimed", None));
    answer_all(f, &rev.id, rc, "PR 2 is done.");
    f.core.channel_frame(
        &rev.id,
        rc,
        ChannelFrame::Complete {
            req: 4,
            epoch: None,
            note: None,
            outcome: None,
        },
    );
    let (_rc, mut rrx) = switch(f, &rev.id, rc, &mut rrx);
    assert_eq!(session(f, &rev.id), h.first);
    let got = events(&mut rrx);
    assert!(
        got.iter().any(|(t, _)| t == "It's in ~/games/riocht"),
        "{got:?}"
    );
    assert_eq!(waits(f, &rev.id)[1], row("PR 1", "claimed", None));
    assert_eq!(waits(f, &rev.id)[2], row("PR 2", "completed", None));
}

#[tokio::test]
async fn a_blocked_mate_that_never_replies_still_gets_a_card_and_a_box_answer_closes_it() {
    let h = held();
    let f = &h.f;
    status(f, &h.rev.id, h.rc, ChannelState::Blocked, "which database");
    // Not while the turn runs: the reply may still come.
    f.core.tick_waits(now_ms());
    assert!(cards(f).is_empty());
    f.core
        .lock()
        .db
        .execute(
            "UPDATE messages SET answered_at = 1 WHERE mate_id = ?1",
            [&h.rev.id],
        )
        .unwrap();
    f.core.refresh(&mut f.core.lock(), &h.rev.id, false);
    f.core.tick_waits(now_ms());
    f.core.tick_waits(now_ms());
    let asked = cards(f);
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].1, "which database");

    busy(f, &h.rev.id);
    assert!(cards(f).is_empty());
    assert_eq!(waits(f, &h.rev.id), [row("PR 1", "claimed", None)]);
}

#[tokio::test]
async fn an_answer_for_a_mate_that_is_gone_goes_back_to_the_queue_with_its_task() {
    let h = held();
    let f = &h.f;
    status(f, &h.rev.id, h.rc, ChannelState::Blocked, "which database");
    answer_all(f, &h.rev.id, h.rc, "Which database?");
    let asked = cards(f);
    f.core.lock().live.remove(&h.rev.id);
    answer(f, &asked[0].0, "sqlite");
    assert!(cards(f).is_empty());
    assert_eq!(queued(f), ["PR 1"]);
    let context: String = f
        .core
        .lock()
        .db
        .query_row("SELECT context FROM crew_queue", [], |r| r.get(0))
        .unwrap();
    assert!(context.contains("The owner answered: sqlite"), "{context}");
}

#[tokio::test]
async fn waiting_on_time_ends_when_it_comes() {
    let mut h = held();
    let f = &h.f;
    assert!(
        !wait(f, &h.eng.id, h.ec, &[], Some(5)).0,
        "eng holds nothing"
    );
    assert!(
        !wait(f, &h.rev.id, h.rc, &[], None).0,
        "nothing to wait for"
    );
    assert!(!wait(f, &h.rev.id, h.rc, &["t_nope"], None).0);
    let t0 = now_ms();
    assert!(wait(f, &h.rev.id, h.rc, &[], Some(30)).0);
    free(f, &h.rev.id, h.rc);
    tick(f, t0, t0 + 29 * MIN);
    assert_eq!(waits(f, &h.rev.id), [row("PR 1", "claimed", Some("time"))]);
    events(&mut h.rrx);
    f.core.tick_waits(t0 + 31 * MIN);
    assert_eq!(waits(f, &h.rev.id), [row("PR 1", "claimed", None)]);
    let got = events(&mut h.rrx);
    assert!(got[0].0.starts_with("The time you set is up."), "{got:?}");
}

#[tokio::test]
async fn a_lead_keeps_its_task_and_hears_when_the_work_it_split_off_ends() {
    let mut h = held();
    let f = &h.f;
    // The review mate splits work off to `implement`, and keeps its own task.
    let ack = f.core.channel_frame(
        &h.rev.id,
        h.rc,
        ChannelFrame::Handoff {
            req: 5,
            to: "implement".into(),
            task: "Part A".into(),
            context: None,
            needs: vec![],
            epoch: None,
            cwd: None,
            keep: true,
        },
    );
    assert!(
        !matches!(ack, Some(DaemonFrame::Ack { ok: false, .. })),
        "{ack:?}"
    );
    assert_eq!(waits(f, &h.rev.id), [row("PR 1", "claimed", None)]);
    assert_eq!(f.core.get(&h.rev.id).unwrap().status, Status::Running);
    let part: String = f
        .core
        .lock()
        .db
        .query_row("SELECT id FROM crew_tasks WHERE task = 'Part A'", [], |r| {
            r.get(0)
        })
        .unwrap();
    let (ok, said) = wait(f, &h.rev.id, h.rc, &[&part], None);
    assert!(ok, "{said}");
    free(f, &h.rev.id, h.rc);
    let t0 = now_ms();
    tick(f, t0, t0 + 3 * IDLE_GRACE_MS);
    assert_eq!(waits(f, &h.rev.id), [row("PR 1", "claimed", Some("tasks"))]);
    events(&mut h.rrx);

    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_tasks SET state = 'completed' WHERE id = ?1",
            [&part],
        )
        .unwrap();
    f.core.tick_waits(now_ms());
    let got = events(&mut h.rrx);
    assert!(got[0].0.contains("Part A"), "{got:?}");
    assert_eq!(waits(f, &h.rev.id), [row("PR 1", "claimed", None)]);
    let (ok, said) = wait(f, &h.rev.id, h.rc, &[&part], None);
    assert!(ok && said.starts_with("Nothing to wait for"), "{said}");
}

#[tokio::test]
async fn a_merge_card_parks_the_task_and_settling_it_wakes_the_mate() {
    let mut h = held();
    let f = &h.f;
    let ack = f.core.channel_frame(
        &h.rev.id,
        h.rc,
        ChannelFrame::RequestMerge {
            req: 6,
            pr: "https://github.com/example/app/pull/42".into(),
            summary: "Adds export".into(),
            epoch: None,
        },
    );
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
    answer_all(f, &h.rev.id, h.rc, "Asked for the merge.");
    let t0 = now_ms();
    tick(f, t0, t0 + 2 * IDLE_GRACE_MS);
    assert_eq!(waits(f, &h.rev.id), [row("PR 1", "claimed", Some("merge"))]);
    // The card shows as `ask`, and still the mate takes the next task.
    said(f, &h.eng.id, h.ec, "review", "PR 2");
    f.core.drain_queues();
    assert_eq!(taken_by(f, "PR 2"), Some(h.rev.id.clone()));
    let (rc, mut rrx) = switch(f, &h.rev.id, h.rc, &mut h.rrx);
    let id: String = f
        .core
        .lock()
        .db
        .query_row("SELECT id FROM merges", [], |r| r.get(0))
        .unwrap();
    f.core.decline_merge(&id, Some("not yet".into())).unwrap();
    assert_eq!(waits(f, &h.rev.id)[0], row("PR 1", "claimed", None));
    answer_all(f, &h.rev.id, rc, "PR 2 looks good.");
    switch(f, &h.rev.id, rc, &mut rrx);
    assert_eq!(session(f, &h.rev.id), h.first);
}

#[tokio::test]
async fn a_mate_with_a_permission_prompt_open_takes_nothing() {
    let h = held();
    let f = &h.f;
    status(f, &h.rev.id, h.rc, ChannelState::Blocked, "which database");
    answer_all(f, &h.rev.id, h.rc, "Which database?");
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO approvals (id, mate_id, request_id, tool_name, description, input_preview, created_at)
             VALUES ('a1', ?1, 'r1', 'Bash', 'x', 'x', 1)",
            [&h.rev.id],
        )
        .unwrap();
    f.core.refresh(&mut f.core.lock(), &h.rev.id, false);
    said(f, &h.eng.id, h.ec, "review", "PR 2");
    f.core.drain_queues();
    assert_eq!(queued(f), ["PR 2"]);
}

#[tokio::test]
async fn queued_work_follows_the_map_and_a_role_nobody_has_gets_a_card() {
    let f = fixture();
    team_on(&f);
    let now = now_ms();
    let put = |id: &str, stage: &str, role: &str| {
        f.core
            .lock()
            .db
            .execute(
                "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label, task,
                                         priority, enqueued_at, handed_at, prefer_until)
                 VALUES (?1, 1, ?2, ?3, ?1, 'm', 'M', ?1, 0, ?4, ?4, 0)",
                params![id, stage, role, now],
            )
            .unwrap();
    };
    put("moved", "triage", "someone-else");
    put("gone", "no-such-stage", "nobody");
    crate::core::crew_waits::follow_map(&f.core.lock());
    let rows: Vec<(String, String)> = {
        let inner = f.core.lock();
        let mut stmt = inner
            .db
            .prepare("SELECT stage, role FROM crew_queue")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert_eq!(rows[0].0, "triage");
    assert_ne!(rows[0].1, "someone-else");
    assert_eq!(rows[0], rows[1]);

    super::crew_queue::by_hand(&f);
    f.core.propose_mates(now);
    f.core.propose_mates(now + MIN);
    let said: Vec<String> = f
        .core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .filter(|m| m.state.as_deref() == Some("proposal"))
        .map(|m| m.text)
        .collect();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(
        said[0].ends_with(&format!("Start {}?", rows[0].1)),
        "{said:?}"
    );
}

/// Dec 24: wrapping up its last session, a mate called `complete` for the
/// work it had handed on, and that closed the next task before it saw it.
#[tokio::test]
async fn a_mate_ending_its_last_session_cant_close_the_task_it_wasnt_given_yet() {
    let mut h = held();
    let (f, rev) = (&h.f, &h.rev);
    let complete = |conn: u64| {
        let fr = ChannelFrame::Complete {
            req: 9,
            epoch: None,
            note: Some("handed on".into()),
            outcome: None,
        };
        match f.core.channel_frame(&rev.id, conn, fr) {
            Some(DaemonFrame::Ack { ok, .. }) => ok,
            other => panic!("{other:?}"),
        }
    };
    answer_all(f, &rev.id, h.rc, "PR 1 is fine.");
    assert!(complete(h.rc));
    said(f, &h.eng.id, h.ec, "review", "PR 2");
    f.core.drain_queues();
    assert_eq!(taken_by(f, "PR 2"), Some(rev.id.clone()));
    assert_eq!(session(f, &rev.id), h.first);

    assert!(!complete(h.rc), "it was told of no second task");
    let open = [row("PR 1", "completed", None), row("PR 2", "claimed", None)];
    assert_eq!(waits(f, &rev.id), open);

    // In the session of PR 2 the same call closes it.
    let (rc, _rrx) = switch(f, &rev.id, h.rc, &mut h.rrx);
    answer_all(f, &rev.id, rc, "PR 2 is fine.");
    assert!(complete(rc));
    assert_eq!(waits(f, &rev.id)[1], row("PR 2", "completed", None));
}
