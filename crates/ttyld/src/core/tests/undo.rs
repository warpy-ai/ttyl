//! Undo and reassign (docs/PROJECTS-PHASE-4.md, 4.5), with a stub quick
//! call: every cell of the undo and reassign table.

// Most tests here run a /bin/sh script as the quick-call worker, so on
// Windows, where they are left out, their helpers go unused.
#![cfg_attr(not(unix), allow(dead_code, unused_imports))]

use std::time::{Duration, Instant};

use super::router::{
    answering, box_of, calls, current_session, decided, message_of, pick, routed, routed_fixture,
    script, shelved, shelved_on, team, until_in, wrap_up_asked, wrap_up_with, ASKED, PICKED, SENT,
};
use super::*;
use crate::core::routes::{transition, Effect, Move, Refused, Stage};
use ttyl_api::api::{RouteDecision, RouteState, RouteView};

fn route_of(f: &Fixture, id: &str) -> RouteView {
    crate::core::routes::view(&f.core.lock().db, id).unwrap()
}

/// The owner's lines in mate `id`'s box: the text, and whether it reads
/// withdrawn.
fn asked_of(f: &Fixture, id: &str) -> Vec<(String, bool)> {
    f.core
        .messages(id, None, 50)
        .unwrap()
        .into_iter()
        .filter(|m| m.role == Role::User)
        .map(|m| (m.text, m.withdrawn))
        .collect()
}

fn line(text: &str, withdrawn: bool) -> (String, bool) {
    (text.to_owned(), withdrawn)
}

fn refused<T: std::fmt::Debug>(r: Result<T>) -> String {
    match r {
        Err(CoreError::Conflict(why)) => why,
        other => panic!("not refused: {other:?}"),
    }
}

/// The router picks `eng`, `secs` after it is asked.
fn slow_eng(f: &Fixture, secs: f32) {
    slow(f, r#"{"mate": "eng"}"#, secs);
}

/// The router answers `answer`, `secs` after it is asked.
fn slow(f: &Fixture, answer: &str, secs: f32) {
    answering(f, answer);
    script(
        f,
        &format!("cat > question.json; echo called >> calls; sleep {secs}; cat answer.json"),
    );
}

/// Waits until the router's `n`th call has started.
async fn calling(f: &Fixture, n: usize) {
    let until = Instant::now() + Duration::from_secs(10);
    while calls(f) < n {
        assert!(Instant::now() < until, "the router never called");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Waits until project 1's router has answered `n` calls and stopped.
async fn router_done(f: &Fixture, n: usize) {
    let until = Instant::now() + Duration::from_secs(10);
    while calls(f) < n || f.core.lock().routing.contains(&1) {
        assert!(
            Instant::now() < until,
            "the router never finished: {} calls, routing {:?}",
            calls(f),
            f.core.lock().routing
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn stopped(rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) -> bool {
    std::iter::from_fn(|| rx.try_recv().ok()).any(|f| matches!(f, DaemonFrame::Stop { .. }))
}

#[tokio::test]
#[cfg(unix)]
async fn an_undo_while_the_router_decides_drops_its_answer() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    slow_eng(&f, 0.4);
    let id = routed(&f, 1, "fix the login redirect").route.unwrap().id;
    calling(&f, 1).await;

    let back = f.core.undo_route(&id).unwrap();
    assert_eq!(back.text, "fix the login redirect");
    assert_eq!(back.route.state, RouteState::Undone);
    router_done(&f, 1).await;
    assert!(asked_of(&f, &eng.id).is_empty(), "the answer reached eng");
    let r = route_of(&f, &id);
    assert_eq!((r.state, r.decision), (RouteState::Undone, None));

    // The project's queue goes on.
    answering(&f, r#"{"mate": "eng"}"#);
    decided(&f, &routed(&f, 1, "fix it after all")).await;
    assert_eq!(asked_of(&f, &eng.id), [line("fix it after all", false)]);
}

#[tokio::test]
#[cfg(unix)]
async fn a_reassign_while_the_router_decides_sends_it_now() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    slow_eng(&f, 0.4);
    let id = routed(&f, 1, "review the CSV export").route.unwrap().id;
    calling(&f, 1).await;

    let new = f.core.reassign_route(&id, &review.id).unwrap();
    assert_eq!(
        (new.rule, new.state, new.reassigned_from),
        (RouteRule::Owner, RouteState::Delivered, None)
    );
    assert_eq!(
        new.decision,
        Some(RouteDecision::Continue {
            mate_id: review.id.clone()
        })
    );
    assert_eq!(
        asked_of(&f, &review.id),
        [line("review the CSV export", false)]
    );
    router_done(&f, 1).await;
    assert!(asked_of(&f, &eng.id).is_empty(), "the answer reached eng");
    let old = route_of(&f, &id);
    assert_eq!(
        (old.state, old.reassigned_to),
        (RouteState::Reassigned, Some(review.id))
    );
}

#[cfg(unix)]
#[tokio::test]
async fn an_undo_before_the_worker_takes_it_removes_it_and_the_session_a_clear_made() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    // eng is mid-turn, so it doesn't move to the new session yet.
    let _chan = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "run the migration")).unwrap();
    let before = current_session(&f, &eng.id);
    answering(
        &f,
        r#"{"mate": "eng", "session": "new", "title": "CSV export"}"#,
    );
    let route = decided(&f, &routed(&f, 1, "add a CSV export")).await;
    assert_eq!(
        (route.rule, route.why.as_deref()),
        (RouteRule::Router, None)
    );
    let msg = f.core.lock().db.query_row(
        "SELECT msg_id FROM routes WHERE id = ?1",
        [&route.id],
        |r| r.get::<_, String>(0),
    );
    let msg = msg.unwrap();
    let fresh = message_of(&f, &route.id).2.unwrap();
    assert_ne!(fresh, before);

    let (_, mut stream) = f.core.subscribe();
    let back = f.core.undo_route(&route.id).unwrap();
    assert_eq!(back.text, "add a CSV export");
    assert_eq!(asked_of(&f, &eng.id), [line("run the migration", false)]);
    let sessions = f.core.mate_sessions(&eng.id).unwrap();
    assert!(
        sessions.iter().all(|s| s.id != fresh),
        "the clear's session stayed"
    );
    assert_eq!(current_session(&f, &eng.id), before);
    let mut deleted = false;
    let mut undone = false;
    while let Ok(ev) = stream.try_recv() {
        match ev {
            StreamEvent::MessageDeleted { id, .. } => deleted |= id == msg,
            StreamEvent::Route { route: r } => {
                undone |= r.id == route.id && r.state == RouteState::Undone
            }
            _ => {}
        }
    }
    assert!(deleted && undone, "the app wasn't told");
}

#[tokio::test]
#[cfg(unix)]
async fn once_the_worker_took_it_an_undo_or_a_reassign_stops_the_turn_and_withdraws_it() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    let (_conn, mut rx) = connect(&f.core, &eng.id);
    answering(&f, r#"{"mate": "eng"}"#);
    let route = decided(&f, &routed(&f, 1, "fix the flaky test")).await;
    assert!(events(&mut rx)
        .iter()
        .any(|(c, _)| c.contains("fix the flaky test")));

    let back = f.core.undo_route(&route.id).unwrap();
    assert_eq!(back.text, "fix the flaky test");
    assert!(stopped(&mut rx), "the turn went on");
    assert_eq!(asked_of(&f, &eng.id), [line("fix the flaky test", true)]);
    let log = f.core.messages(&eng.id, None, 50).unwrap();
    assert!(log
        .iter()
        .any(|m| m.role == Role::System && m.text == "Stopped: you took your message back"));
    let shown = log.iter().find(|m| m.role == Role::User).unwrap();
    assert_eq!(shown.route.as_ref().unwrap().state, RouteState::Undone);

    // A reassign does the same before review gets it.
    let route = decided(&f, &routed(&f, 1, "fix the build")).await;
    events(&mut rx);
    f.core.reassign_route(&route.id, &review.id).unwrap();
    assert!(stopped(&mut rx), "the turn went on");
    assert_eq!(
        asked_of(&f, &eng.id),
        [
            line("fix the flaky test", true),
            line("fix the build", true)
        ]
    );
    assert_eq!(asked_of(&f, &review.id), [line("fix the build", false)]);
}

#[tokio::test]
#[cfg(unix)]
async fn after_an_answer_an_undo_is_refused_and_a_reassign_leaves_the_answer() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    let (conn, _rx) = connect(&f.core, &eng.id);
    answering(&f, r#"{"mate": "eng"}"#);
    let route = decided(&f, &routed(&f, 1, "why is the test flaky?")).await;
    reply(
        &f.core,
        &eng.id,
        conn,
        "It sleeps 100 ms; I'll mock the clock.",
    );

    let why = refused(f.core.undo_route(&route.id));
    assert!(why.contains("eng already answered it"), "{why}");
    assert_eq!(route_of(&f, &route.id).state, RouteState::Delivered);

    let new = f.core.reassign_route(&route.id, &review.id).unwrap();
    assert_eq!(
        (new.rule, new.reassigned_from.as_deref()),
        (RouteRule::Owner, Some(eng.id.as_str()))
    );
    // review's box shows where it came from.
    let shown = f.core.messages(&review.id, None, 5).unwrap().pop().unwrap();
    assert_eq!(shown.text, "why is the test flaky?");
    assert_eq!(shown.route.as_deref(), Some(&new));
    // eng keeps it and its answer.
    assert_eq!(
        asked_of(&f, &eng.id),
        [line("why is the test flaky?", false)]
    );
    let log = f.core.messages(&eng.id, None, 50).unwrap();
    assert!(log.iter().any(|m| m.role == Role::Mate));
    let old = log.iter().find(|m| m.role == Role::User).unwrap();
    let old = old.route.clone().unwrap();
    assert_eq!(
        (old.state, old.reassigned_to),
        (RouteState::Reassigned, Some(review.id))
    );
}

#[tokio::test]
#[cfg(unix)]
async fn an_undone_or_reassigned_route_moves_no_more() {
    let f = routed_fixture();
    let (pm, eng, review) = team(&f);
    answering(&f, r#"{"mate": "eng"}"#);
    let a = decided(&f, &routed(&f, 1, "first")).await;
    f.core.undo_route(&a.id).unwrap();
    assert_eq!(refused(f.core.undo_route(&a.id)), "it was already undone");
    assert_eq!(
        refused(f.core.reassign_route(&a.id, &review.id)),
        "it was already undone"
    );

    // eng hadn't started on it: the reassign takes it out of eng's queue.
    let b = decided(&f, &routed(&f, 1, "second")).await;
    let new = f.core.reassign_route(&b.id, &review.id).unwrap();
    assert!(asked_of(&f, &eng.id).is_empty());
    assert_eq!(asked_of(&f, &review.id), [line("second", false)]);
    assert_eq!(
        refused(f.core.undo_route(&b.id)),
        "it was already reassigned"
    );
    assert_eq!(
        refused(f.core.reassign_route(&b.id, &pm.id)),
        "it was already reassigned"
    );
    // The new route moves like any other.
    assert_eq!(f.core.undo_route(&new.id).unwrap().text, "second");
    assert!(asked_of(&f, &review.id).is_empty());

    let c = decided(&f, &routed(&f, 1, "third")).await;
    assert_eq!(
        refused(f.core.reassign_route(&c.id, &eng.id)),
        "it's already with #2 eng"
    );
    assert!(matches!(
        f.core.undo_route("rt_nope"),
        Err(CoreError::NotFound(_))
    ));
}

/// What mate `id`'s agent reads next, after the owner sends it `text`.
fn next_prompt(
    f: &Fixture,
    id: &str,
    rx: &mut mpsc::UnboundedReceiver<DaemonFrame>,
    text: &str,
) -> String {
    events(rx);
    f.core.send(to(&[id], text)).unwrap();
    let got = events(rx);
    assert_eq!(got.len(), 1, "{got:?}");
    got.into_iter().next().unwrap().0
}

#[tokio::test]
#[cfg(unix)]
async fn the_agent_hears_of_a_withdrawn_message_on_its_next_turn_once() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    let (_conn, mut rx) = connect(&f.core, &eng.id);
    let (_rconn, mut rrx) = connect(&f.core, &review.id);
    answering(&f, r#"{"mate": "eng"}"#);
    let route = decided(&f, &routed(&f, 1, "fix the flaky test")).await;
    f.core.undo_route(&route.id).unwrap();

    // A slash command goes as typed; the note waits for the next message.
    assert_eq!(next_prompt(&f, &eng.id, &mut rx, "/compact"), "/compact");
    assert_eq!(
        next_prompt(&f, &eng.id, &mut rx, "look at the README"),
        "The owner withdrew their message \"fix the flaky test\". Don't act on it.\n\n\
         look at the README"
    );
    assert_eq!(
        next_prompt(&f, &eng.id, &mut rx, "and the changelog"),
        "and the changelog"
    );

    // A reassign that withdraws it says so too; review reads it plain.
    let route = decided(&f, &routed(&f, 1, "fix the build")).await;
    events(&mut rrx);
    f.core.reassign_route(&route.id, &review.id).unwrap();
    let got = events(&mut rrx);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].0, "fix the build");
    assert_eq!(
        next_prompt(&f, &eng.id, &mut rx, "ship it"),
        "The owner withdrew their message \"fix the build\". Don't act on it.\n\nship it"
    );
}

#[tokio::test]
async fn an_undo_before_the_worker_takes_it_tells_the_agent_nothing() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    answering(&f, r#"{"mate": "eng"}"#);
    let route = decided(&f, &routed(&f, 1, "fix the flaky test")).await;
    f.core.undo_route(&route.id).unwrap();

    let (_conn, mut rx) = connect(&f.core, &eng.id);
    assert_eq!(
        next_prompt(&f, &eng.id, &mut rx, "look at the README"),
        "look at the README"
    );
}

// ---- a pickup's message (docs/PROJECTS-PHASE-5.md, 5.6) -----------------

#[test]
fn the_table_moves_a_pickup_by_where_its_message_stands() {
    use RouteState::{Reassigned, Undone};
    let cells = [
        (Stage::Deciding, Move::Undo, Ok((Effect::Drop, Undone))),
        (
            Stage::Deciding,
            Move::Reassign,
            Ok((Effect::Drop, Reassigned)),
        ),
        (Stage::PickedUp, Move::Undo, Ok((Effect::Shelve, Undone))),
        (
            Stage::PickedUp,
            Move::Reassign,
            Ok((Effect::PassOn, Reassigned)),
        ),
        (Stage::PickedUp, Move::Accept, Err(Refused::NotProposed)),
        (Stage::Taken, Move::Undo, Ok((Effect::Withdraw, Undone))),
        (
            Stage::Taken,
            Move::Reassign,
            Ok((Effect::Withdraw, Reassigned)),
        ),
        (Stage::Answered, Move::Undo, Err(Refused::Answered)),
        (
            Stage::Answered,
            Move::Reassign,
            Ok((Effect::Keep, Reassigned)),
        ),
    ];
    for (stage, by, want) in cells {
        assert_eq!(transition(stage, by), want, "{stage:?} {by:?}");
    }
}

/// Backlog session `s`: its mate, its state, and its messages that are
/// nobody's.
fn shelf_of(f: &Fixture, s: &str) -> (Option<String>, SessionState, i64) {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT mate_id, state,
                    (SELECT count(*) FROM messages WHERE session_id = ?1 AND mate_id = '')
             FROM sessions WHERE id = ?1",
            [s],
            |r| {
                Ok((
                    r.get(0)?,
                    SessionState::parse(&r.get::<_, String>(1)?),
                    r.get(2)?,
                ))
            },
        )
        .unwrap()
}

/// In the backlog as the import left it: nobody's, with its two messages.
fn in_backlog() -> (Option<String>, SessionState, i64) {
    (None, SessionState::Backlog, 2)
}

/// `mate` has a session of its own with an answered message, so a pickup
/// waits for it to wrap that up: its channel and that session.
fn busy(f: &Fixture, mate: &str) -> ((u64, mpsc::UnboundedReceiver<DaemonFrame>), String) {
    let (conn, rx) = connect(&f.core, mate);
    f.core.send(to(&[mate], "run the tests")).unwrap();
    reply(&f.core, mate, conn, "All green.");
    ((conn, rx), current_session(f, mate))
}

/// Waits until `mate` wraps its session up to move to another.
async fn wrapping(f: &Fixture, mate: &str) {
    let until = Instant::now() + Duration::from_secs(10);
    while f.core.lock().live[mate].wrap_up.is_none() {
        assert!(Instant::now() < until, "{mate} never wrapped up");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
#[cfg(unix)]
async fn a_pickup_undone_or_reassigned_while_the_router_decides_leaves_the_backlog_alone() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    let s = shelved(&f, "th_login", "login redirect loop", ASKED);
    slow(&f, &pick("eng", &s), 0.4);

    let id = routed(&f, 1, SENT).route.unwrap().id;
    calling(&f, 1).await;
    assert_eq!(f.core.undo_route(&id).unwrap().text, SENT);
    router_done(&f, 1).await;
    assert!(box_of(&f, &eng.id).is_empty(), "the answer reached eng");
    assert_eq!(shelf_of(&f, &s), in_backlog());

    let id = routed(&f, 1, SENT).route.unwrap().id;
    calling(&f, 2).await;
    let new = f.core.reassign_route(&id, &review.id).unwrap();
    assert_eq!(
        new.decision,
        Some(RouteDecision::Continue {
            mate_id: review.id.clone()
        })
    );
    assert_eq!(asked_of(&f, &review.id), [line(SENT, false)]);
    router_done(&f, 2).await;
    assert!(box_of(&f, &eng.id).is_empty(), "the answer reached eng");
    assert_eq!(shelf_of(&f, &s), in_backlog());
}

#[tokio::test]
#[cfg(unix)]
async fn before_the_mate_moves_in_an_undo_puts_the_session_back_in_the_backlog() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    let s = shelved(&f, "th_login", "login redirect loop", ASKED);
    let (mut chan, own) = busy(&f, &eng.id);
    let before = box_of(&f, &eng.id);
    answering(&f, &pick("eng", &s));
    let route = decided(&f, &routed(&f, 1, SENT)).await;
    // Only the message shows in eng's box until eng moves in.
    assert_eq!(box_of(&f, &eng.id).len(), before.len() + 1);
    wrapping(&f, &eng.id).await;

    let (_, mut stream) = f.core.subscribe();
    let back = f.core.undo_route(&route.id).unwrap();
    assert_eq!(
        (back.text.as_str(), back.route.state),
        (SENT, RouteState::Undone)
    );
    // As the import left it, last active when it was, and eng's box is
    // eng's own again.
    assert_eq!(shelf_of(&f, &s), in_backlog());
    let listed = f
        .core
        .workspace_sessions_in(1, Some(SessionState::Backlog), None, 10)
        .unwrap();
    assert_eq!(
        listed
            .iter()
            .map(|v| (v.id.as_str(), v.title.as_str()))
            .collect::<Vec<_>>(),
        [(s.as_str(), "login redirect loop")]
    );
    assert_eq!(listed[0].updated_at, 1_762_948_800_000);
    assert_eq!(box_of(&f, &eng.id), before);
    // The app hears that the four rows left eng's box and the session came back.
    let mut left = 0;
    let mut back_in = false;
    while let Ok(ev) = stream.try_recv() {
        match ev {
            StreamEvent::MessageDeleted { mate_id, .. } => left += usize::from(mate_id == eng.id),
            StreamEvent::Session { session } if session.id == s => {
                back_in = session.state == SessionState::Backlog && session.mate_id.is_none()
            }
            _ => {}
        }
    }
    assert!(left >= 4 && back_in, "{left} rows left, back in: {back_in}");

    // eng wraps its own session up and stays there.
    wrap_up_with(&f, &eng.id, &mut chan, "Ran the tests.").await;
    assert_eq!(current_session(&f, &eng.id), own);
    // It can be picked up again, once.
    f.core.pick_up(&s, &eng.id).unwrap();
    let shown = box_of(&f, &eng.id);
    let once = |text: &str| shown.iter().filter(|(_, t)| t == text).count() == 1;
    assert!(
        once(PICKED) && once(ASKED) && !shown.iter().any(|(_, t)| t == SENT),
        "{shown:?}"
    );
}

#[tokio::test]
#[cfg(unix)]
async fn before_the_mate_moves_in_a_reassign_gives_the_session_and_the_message_on() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    let s = shelved(&f, "th_login", "login redirect loop", ASKED);
    let (mut chan, own) = busy(&f, &eng.id);
    let before = box_of(&f, &eng.id);
    answering(&f, &pick("eng", &s));
    let route = decided(&f, &routed(&f, 1, SENT)).await;
    wrapping(&f, &eng.id).await;

    let new = f.core.reassign_route(&route.id, &review.id).unwrap();
    assert_eq!(
        (new.rule, new.reassigned_from.as_deref()),
        (RouteRule::Owner, Some(eng.id.as_str()))
    );
    assert_eq!(
        new.decision,
        Some(RouteDecision::PickUp {
            mate_id: review.id.clone(),
            session_id: s.clone()
        })
    );
    assert_eq!(new.session_title.as_deref(), Some("login redirect loop"));
    assert_eq!(
        message_of(&f, &new.id),
        (review.id.clone(), SENT.into(), Some(s.clone()))
    );
    let old = route_of(&f, &route.id);
    assert_eq!(
        (old.state, old.reassigned_to),
        (RouteState::Reassigned, Some(review.id.clone()))
    );
    // review picked it up as eng would have, and moves in: it has nothing
    // of its own to wrap up.
    assert_eq!(
        box_of(&f, &review.id),
        [
            (Role::System, PICKED.into()),
            (Role::User, ASKED.into()),
            (Role::Mate, "The callback sets the cookie twice.".into()),
            (Role::User, SENT.into()),
        ]
    );
    until_in(&f, &review.id, &s).await;
    // eng never had it, and stays in its own session.
    assert_eq!(box_of(&f, &eng.id), before);
    wrap_up_with(&f, &eng.id, &mut chan, "Ran the tests.").await;
    assert_eq!(current_session(&f, &eng.id), own);
}

#[tokio::test]
#[cfg(unix)]
async fn a_pickup_undone_or_reassigned_while_its_mate_leaves_for_it_stays_where_the_owner_put_it() {
    for reassign in [false, true] {
        let f = routed_fixture();
        let _pm = in_ws(&f.core, "pm", None, 1);
        let eng = f
            .core
            .create(CreateMate {
                name: Some("eng".into()),
                model: Some("antigravity".into()),
                workspace: Some(1),
                ..Default::default()
            })
            .unwrap();
        let review = in_ws(&f.core, "review", None, 1);
        // An Antigravity conversation: before eng moves in, ttyld asks
        // Antigravity whether the owner left it, outside the lock. That
        // ask waits while there is a `hold`.
        let s = shelved_on(
            &f,
            "antigravity",
            "acp",
            "th_login",
            "login redirect loop",
            ASKED,
        );
        let ((conn, mut rx), own) = busy(&f, &eng.id);
        answering(&f, &pick("eng", &s));
        let (hold, asked) = (f._dir.path().join("hold"), f._dir.path().join("asked"));
        script(
            &f,
            &format!(
                r#"if [ "$TTYL_SESSIONS" = 1 ]; then
                     cat > /dev/null; echo >> '{asked}'
                     while [ -e '{hold}' ]; do sleep 0.02; done
                     echo '{{"lists":true,"sessions":[]}}'
                   else
                     cat > question.json; echo called >> calls; cat answer.json
                   fi"#,
                asked = asked.display(),
                hold = hold.display()
            ),
        );
        std::fs::write(&hold, "").unwrap();
        let route = decided(&f, &routed(&f, 1, SENT)).await;

        // eng answers its wrap-up, and the owner moves the pickup while
        // Antigravity is asked.
        wrap_up_asked(&eng.id, &mut rx).await;
        let core = Arc::clone(&f.core);
        let id = eng.id.clone();
        let wrapped = std::thread::spawn(move || reply(&core, &id, conn, "Ran the tests."));
        let until = Instant::now() + Duration::from_secs(10);
        while !asked.exists() {
            assert!(Instant::now() < until, "Antigravity was never asked");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        if reassign {
            f.core.reassign_route(&route.id, &review.id).unwrap();
        } else {
            f.core.undo_route(&route.id).unwrap();
        }
        std::fs::remove_file(&hold).unwrap();
        wrapped.join().unwrap();

        // eng stays in its own session, and the session is where the owner
        // put it: back in the backlog, or review's.
        assert_eq!(current_session(&f, &eng.id), own, "reassign: {reassign}");
        if reassign {
            until_in(&f, &review.id, &s).await;
            let (mate, state, _) = shelf_of(&f, &s);
            assert_eq!(
                (mate.as_deref(), state),
                (Some(review.id.as_str()), SessionState::Active)
            );
        } else {
            assert_eq!(shelf_of(&f, &s), in_backlog());
        }
    }
}

#[tokio::test]
#[cfg(unix)]
async fn with_a_second_message_waiting_there_a_pickups_undo_or_reassign_takes_only_its_own() {
    const AGAIN: &str = "the login redirect drops the cart too";
    for reassign in [false, true] {
        let f = routed_fixture();
        let (_pm, eng, review) = team(&f);
        let s = shelved(&f, "th_login", "login redirect loop", ASKED);
        let (mut chan, _own) = busy(&f, &eng.id);
        answering(&f, &pick("eng", &s));
        let first = decided(&f, &routed(&f, 1, SENT)).await;
        wrapping(&f, &eng.id).await;
        // While eng wraps up, the router sends it a second message there:
        // the session is eng's now, so it switches back to it.
        let second = decided(&f, &routed(&f, 1, AGAIN)).await;
        assert_eq!(
            second.decision,
            Some(RouteDecision::SwitchBack {
                mate_id: eng.id.clone(),
                session_id: s.clone()
            })
        );

        if reassign {
            let new = f.core.reassign_route(&first.id, &review.id).unwrap();
            assert_eq!(
                new.decision,
                Some(RouteDecision::Continue {
                    mate_id: review.id.clone()
                })
            );
            assert_eq!(asked_of(&f, &review.id), [line(SENT, false)]);
        } else {
            assert_eq!(f.core.undo_route(&first.id).unwrap().text, SENT);
        }
        // Only the first message went. The session stays eng's, with its
        // history, the pickup's line and the second message, and eng
        // moves in once it has wrapped up. Until then eng's box shows the
        // second message waiting, and the history only once eng moves in.
        let shown = box_of(&f, &eng.id);
        let has = |shown: &[(Role, String)], text: &str| shown.iter().any(|(_, t)| t == text);
        assert!(
            has(&shown, AGAIN) && !has(&shown, SENT) && !has(&shown, PICKED) && !has(&shown, ASKED),
            "reassign: {reassign}: {shown:?}"
        );
        assert_eq!(
            message_of(&f, &second.id),
            (eng.id.clone(), AGAIN.into(), Some(s.clone()))
        );
        wrap_up_with(&f, &eng.id, &mut chan, "Ran the tests.").await;
        until_in(&f, &eng.id, &s).await;
        let shown = box_of(&f, &eng.id);
        let at = |text: &str| shown.iter().position(|(_, t)| t == text);
        assert!(
            at(PICKED) < at(ASKED) && at(ASKED) < at(AGAIN) && at(PICKED).is_some(),
            "reassign: {reassign}: {shown:?}"
        );
    }
}

#[tokio::test]
#[cfg(unix)]
async fn once_the_mate_took_a_pickup_an_undo_or_a_reassign_withdraws_it_and_the_session_stays() {
    let f = routed_fixture();
    let (pm, eng, review) = team(&f);
    let a = shelved(&f, "th_a", "login redirect loop", ASKED);
    let b = shelved(&f, "th_b", "logout button stays", "the logout button stays");
    // Nothing of its own to wrap up: the mate moves in at once, and its
    // worker takes the message.
    let taken = async |mate: &MateView, s: &str, text: &str| {
        answering(&f, &pick(mate.name.as_deref().unwrap(), s));
        let route = decided(&f, &routed(&f, 1, text)).await;
        until_in(&f, &mate.id, s).await;
        let (_c, mut rx) = connect(&f.core, &mate.id);
        assert!(events(&mut rx).iter().any(|(c, _)| c == text));
        (route, rx)
    };

    let (route, mut rx) = taken(&eng, &a, SENT).await;
    f.core.undo_route(&route.id).unwrap();
    assert!(stopped(&mut rx), "the turn went on");
    assert_eq!(asked_of(&f, &eng.id).last(), Some(&line(SENT, true)));
    assert_eq!(shelf_of(&f, &a).0.as_deref(), Some(eng.id.as_str()));
    assert_eq!(current_session(&f, &eng.id), a);

    let (route, mut rx) = taken(&pm, &b, "the logout button is back").await;
    f.core.reassign_route(&route.id, &review.id).unwrap();
    assert!(stopped(&mut rx), "the turn went on");
    assert_eq!(
        asked_of(&f, &pm.id).last(),
        Some(&line("the logout button is back", true))
    );
    assert_eq!(
        asked_of(&f, &review.id),
        [line("the logout button is back", false)]
    );
    assert_eq!(shelf_of(&f, &b).0.as_deref(), Some(pm.id.as_str()));
    assert_eq!(current_session(&f, &pm.id), b);
}

#[tokio::test]
#[cfg(unix)]
async fn after_an_answer_a_pickups_undo_is_refused_and_a_reassign_leaves_the_session() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    let s = shelved(&f, "th_login", "login redirect loop", ASKED);
    answering(&f, &pick("eng", &s));
    let route = decided(&f, &routed(&f, 1, SENT)).await;
    until_in(&f, &eng.id, &s).await;
    let (conn, _rx) = connect(&f.core, &eng.id);
    reply(
        &f.core,
        &eng.id,
        conn,
        "The redirect is back: the deploy reverted #57.",
    );

    let why = refused(f.core.undo_route(&route.id));
    assert!(why.contains("eng already answered it"), "{why}");
    f.core.reassign_route(&route.id, &review.id).unwrap();
    assert_eq!(asked_of(&f, &review.id), [line(SENT, false)]);
    assert_eq!(shelf_of(&f, &s).0.as_deref(), Some(eng.id.as_str()));
    assert_eq!(current_session(&f, &eng.id), s);
}
