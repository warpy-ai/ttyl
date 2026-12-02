//! Undo and reassign (docs/PROJECTS-PHASE-4.md, 4.5), with a stub quick
//! call: every cell of the undo and reassign table.

use std::time::{Duration, Instant};

use super::router::{
    answering, calls, current_session, decided, message_of, routed, routed_fixture, script, team,
};
use super::*;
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
    answering(f, r#"{"mate": "eng"}"#);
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
    std::iter::from_fn(|| rx.try_recv().ok()).any(|f| matches!(f, DaemonFrame::Stop))
}

#[tokio::test]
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
