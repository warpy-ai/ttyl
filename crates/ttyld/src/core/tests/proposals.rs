//! Proposed mates (docs/PROJECTS-PHASE-4.md, 4.6): the router, or a mate's
//! handoff to a name nobody has, proposes a new mate, and nothing starts
//! until the owner accepts it.

// Most tests here run a /bin/sh script as the quick-call worker, so on
// Windows, where they are left out, their helpers go unused.
#![cfg_attr(not(unix), allow(dead_code, unused_imports))]

use std::time::{Duration, Instant};

use super::router::{answering, routed, routed_fixture, team};
use super::*;
use crate::core::routes::{transition, Effect, Move, Refused, Stage};
use ttyl_api::api::{RouteDecision, RouteState, RouteView};

fn route_of(f: &Fixture, id: &str) -> RouteView {
    crate::core::routes::view(&f.core.lock().db, id).unwrap()
}

fn refused<T: std::fmt::Debug>(r: Result<T>) -> String {
    match r {
        Err(CoreError::Conflict(why)) => why,
        other => panic!("not refused: {other:?}"),
    }
}

/// The owner's lines in mate `id`'s box.
fn asked_of(f: &Fixture, id: &str) -> Vec<String> {
    f.core
        .messages(id, None, 50)
        .unwrap()
        .into_iter()
        .filter(|m| m.role == Role::User)
        .map(|m| m.text)
        .collect()
}

fn names(f: &Fixture) -> Vec<String> {
    let mut n: Vec<String> = f.core.list().into_iter().filter_map(|m| m.name).collect();
    n.sort();
    n
}

fn mate_named(f: &Fixture, name: &str) -> MateView {
    f.core
        .list()
        .into_iter()
        .find(|m| m.name.as_deref() == Some(name))
        .unwrap_or_else(|| panic!("no mate {name}"))
}

/// The router proposes `billing` for the next routed message.
fn proposing(f: &Fixture) {
    answering(
        f,
        r#"{"new_mate": {"name": "billing", "role": "payments, Stripe webhooks"}}"#,
    );
}

/// A routed send's route once the router proposed a mate.
async fn proposed(f: &Fixture, r: &SendResult) -> RouteView {
    let id = &r.route.as_ref().expect("no route").id;
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let route = route_of(f, id);
        if route.state == RouteState::Proposed {
            return route;
        }
        assert!(Instant::now() < until, "{id} never proposed: {route:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn propose(name: &str, role: &str, mate: Option<&str>) -> Option<RouteDecision> {
    Some(RouteDecision::Propose {
        name: name.into(),
        role: role.into(),
        mate_id: mate.map(Into::into),
    })
}

#[test]
fn the_table_moves_a_proposal_and_refuses_the_rest() {
    use RouteState::{Delivered, Reassigned, Undone};
    // Accept starts the mate; undo leaves nothing but the card to drop;
    // a reassign gives it to a mate there is.
    assert_eq!(
        transition(Stage::Proposed, Move::Accept),
        Ok((Effect::Create, Delivered))
    );
    assert_eq!(
        transition(Stage::Proposed, Move::Undo),
        Ok((Effect::Drop, Undone))
    );
    assert_eq!(
        transition(Stage::Proposed, Move::Reassign),
        Ok((Effect::Drop, Reassigned))
    );
    // Only a proposal is accepted.
    for stage in [
        Stage::Deciding,
        Stage::Queued,
        Stage::Taken,
        Stage::Answered,
    ] {
        assert_eq!(
            transition(stage, Move::Accept),
            Err(Refused::NotProposed),
            "{stage:?}"
        );
    }
    assert_eq!(
        transition(Stage::Undone, Move::Accept),
        Err(Refused::Undone)
    );
    assert_eq!(
        transition(Stage::Reassigned, Move::Accept),
        Err(Refused::Reassigned)
    );
}

#[tokio::test]
#[cfg(unix)]
async fn a_proposal_creates_no_mate_and_delivers_nothing() {
    let f = routed_fixture();
    let (pm, eng, review) = team(&f);
    let (_, mut stream) = f.core.subscribe();
    proposing(&f);
    let route = proposed(&f, &routed(&f, 1, "set up Stripe webhooks for refunds")).await;

    assert_eq!(
        (route.rule, route.decision.clone(), route.why.clone()),
        (
            RouteRule::Router,
            propose("billing", "payments, Stripe webhooks", None),
            None
        )
    );
    assert_eq!(
        route.text.as_deref(),
        Some("set up Stripe webhooks for refunds")
    );
    assert_eq!(names(&f), ["eng", "pm", "review"]);
    for m in [&pm, &eng, &review] {
        assert!(asked_of(&f, &m.id).is_empty(), "{:?} got it", m.name);
    }
    assert_eq!(f.core.proposals().unwrap(), std::slice::from_ref(&route));
    // The app hears of it.
    let heard = std::iter::from_fn(|| stream.try_recv().ok()).any(|ev| {
        matches!(ev, StreamEvent::Route { route: r } if r.id == route.id && r.state == RouteState::Proposed)
    });
    assert!(heard, "no route event for the proposal");
}

#[tokio::test]
#[cfg(unix)]
async fn accept_starts_the_proposed_mate_and_delivers() {
    let f = routed_fixture();
    let (_pm, _eng, _review) = team(&f);
    proposing(&f);
    let id = proposed(&f, &routed(&f, 1, "set up Stripe webhooks for refunds"))
        .await
        .id;

    let route = f.core.accept_route(&id, None).unwrap();
    let billing = mate_named(&f, "billing");
    assert_eq!(
        (route.state, route.decision.clone()),
        (
            RouteState::Delivered,
            propose("billing", "payments, Stripe webhooks", Some(&billing.id))
        )
    );
    // In the project, on the model new mates get, with the proposed role.
    assert_eq!(billing.workspace, 1);
    assert_eq!(billing.model, None);
    assert_eq!(billing.role.as_deref(), Some("payments, Stripe webhooks"));
    assert_eq!(
        asked_of(&f, &billing.id),
        ["set up Stripe webhooks for refunds"]
    );
    // Its box reads the route.
    let shown = f.core.messages(&billing.id, None, 50).unwrap();
    assert_eq!(shown[0].route.as_deref(), Some(&route));
    assert!(f.core.proposals().unwrap().is_empty());

    assert_eq!(
        refused(f.core.accept_route(&id, None)),
        "it was already accepted"
    );
    assert_eq!(names(&f), ["billing", "eng", "pm", "review"]);
}

#[tokio::test]
#[cfg(unix)]
async fn accept_starts_the_proposed_mate_with_the_routes_requested_model() {
    let f = routed_fixture();
    let (_pm, _eng, _review) = team(&f);
    proposing(&f);
    let id = proposed(
        &f,
        &f.core
            .send(SendMessage {
                route: Some(1),
                new_model: Some("opus".into()),
                ..to(&[], "set up Stripe webhooks for refunds")
            })
            .unwrap(),
    )
    .await
    .id;

    f.core.accept_route(&id, None).unwrap();
    let billing = mate_named(&f, "billing");
    assert_eq!(billing.model.as_deref(), Some("opus"));
}

#[tokio::test]
#[cfg(unix)]
async fn accept_with_a_mate_delivers_there_and_starts_none() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    proposing(&f);
    let id = proposed(&f, &routed(&f, 1, "set up Stripe webhooks for refunds"))
        .await
        .id;

    let new = f.core.accept_route(&id, Some(&eng.id)).unwrap();
    assert_eq!(
        (new.rule, new.state, new.reassigned_from.clone()),
        (RouteRule::Owner, RouteState::Delivered, None)
    );
    assert_eq!(
        asked_of(&f, &eng.id),
        ["set up Stripe webhooks for refunds"]
    );
    assert_eq!(names(&f), ["eng", "pm", "review"]);
    let old = route_of(&f, &id);
    assert_eq!(
        (old.state, old.reassigned_to),
        (RouteState::Reassigned, Some(eng.id.clone()))
    );
    assert_eq!(
        refused(f.core.accept_route(&id, None)),
        "it was already reassigned"
    );
}

#[tokio::test]
#[cfg(unix)]
async fn a_name_taken_by_then_is_refused_with_the_clash() {
    let f = routed_fixture();
    let (_pm, _eng, _review) = team(&f);
    proposing(&f);
    let id = proposed(&f, &routed(&f, 1, "set up Stripe webhooks for refunds"))
        .await
        .id;
    let billing = in_ws(&f.core, "billing", None, 1);

    let why = refused(f.core.accept_route(&id, None));
    assert_eq!(
        why,
        format!(
            "#{} billing is in workspace 1 now, so a new `billing` can't start there; give it \
             the message instead",
            billing.number
        )
    );
    assert_eq!(route_of(&f, &id).state, RouteState::Proposed);
    assert_eq!(names(&f), ["billing", "eng", "pm", "review"]);
    // Giving it to that mate still works.
    f.core.accept_route(&id, Some(&billing.id)).unwrap();
    assert_eq!(
        asked_of(&f, &billing.id),
        ["set up Stripe webhooks for refunds"]
    );
}

#[tokio::test]
#[cfg(unix)]
async fn undo_of_a_proposal_drops_the_card_and_gives_the_text_back() {
    let f = routed_fixture();
    let (_pm, _eng, _review) = team(&f);
    proposing(&f);
    let id = proposed(&f, &routed(&f, 1, "set up Stripe webhooks for refunds"))
        .await
        .id;

    let back = f.core.undo_route(&id).unwrap();
    assert_eq!(
        (back.text.as_str(), back.route.state),
        ("set up Stripe webhooks for refunds", RouteState::Undone)
    );
    assert!(f.core.proposals().unwrap().is_empty());
    assert_eq!(names(&f), ["eng", "pm", "review"]);
    assert_eq!(
        refused(f.core.accept_route(&id, None)),
        "it was already undone"
    );
    assert_eq!(refused(f.core.undo_route(&id)), "it was already undone");
}

#[tokio::test]
async fn accept_refuses_a_route_that_proposed_nothing() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    let sent = f
        .core
        .send(to(&[&eng.id], "fix the login redirect"))
        .unwrap();
    let msg = &sent.deliveries[0].msg_id;
    let id: String = f
        .core
        .lock()
        .db
        .query_row("SELECT id FROM routes WHERE msg_id = ?1", [msg], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(
        refused(f.core.accept_route(&id, None)),
        "it proposes no new mate"
    );
}

// ---- a handoff to a name nobody has --------------------------------------

/// `pm` takes a task from the owner and hands it to `billing2`, which no
/// mate or profile has: ttyld's answer and the proposal.
fn pm_proposes(
    f: &Fixture,
) -> (
    MateView,
    MateView,
    (u64, mpsc::UnboundedReceiver<DaemonFrame>),
    RouteView,
) {
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, mut prx) = connect(&f.core, &pm.id);
    f.core.send(to(&[&pm.id], "take LIN-50")).unwrap();
    events(&mut prx);

    let answer = handoff_answer(
        &f.core,
        &pm.id,
        pc,
        "billing2",
        "set up Stripe webhooks for refunds",
        Some("the spec"),
    );
    let Some(DaemonFrame::Answer { text, .. }) = answer else {
        panic!("not an answer: {answer:?}");
    };
    assert_eq!(
        text,
        "proposed a new mate `billing2` to the owner; it gets the task once they accept. \
         Now reply to the person with one line"
    );
    let [route] = f.core.proposals().unwrap().try_into().unwrap();
    (pm, eng, (pc, prx), route)
}

fn handoff_answer(
    core: &Arc<Core>,
    id: &str,
    conn: u64,
    to: &str,
    task: &str,
    context: Option<&str>,
) -> Option<DaemonFrame> {
    core.channel_frame(
        id,
        conn,
        ChannelFrame::Handoff {
            req: 9,
            to: to.into(),
            task: task.into(),
            context: context.map(Into::into),
            needs: vec![],
            epoch: None,
            cwd: None,
            keep: false,
        },
    )
}

#[tokio::test]
async fn a_handoff_to_an_unknown_name_is_a_proposal_from_its_sender() {
    let f = fixture();
    let (pm, _eng, _pm_chan, route) = pm_proposes(&f);

    assert_eq!(
        (
            route.rule,
            route.state,
            route.workspace,
            route.from.as_deref(),
            route.text.as_deref()
        ),
        (
            RouteRule::Handoff,
            RouteState::Proposed,
            1,
            Some(pm.id.as_str()),
            Some("set up Stripe webhooks for refunds")
        )
    );
    assert_eq!(
        route.decision,
        propose("billing2", "set up Stripe webhooks for refunds", None)
    );
    assert_eq!(names(&f), ["eng", "pm"]);
    // The sender's part is done, as with any handoff.
    assert_eq!(f.core.get(&pm.id).unwrap().status, Status::Waiting);
    let note = f.core.messages(&pm.id, None, 50).unwrap().pop().unwrap();
    assert_eq!(
        (note.role, note.text.as_str()),
        (
            Role::System,
            "Proposed a new mate `billing2` to the owner: set up Stripe webhooks for refunds"
        )
    );
}

#[tokio::test]
async fn accepting_a_handoff_proposal_lands_in_its_run() {
    let f = fixture();
    let (pm, _eng, _pm_chan, route) = pm_proposes(&f);
    let run = f
        .core
        .messages(&pm.id, None, 50)
        .unwrap()
        .pop()
        .unwrap()
        .run
        .expect("the note has the run");

    let accepted = f.core.accept_route(&route.id, None).unwrap();
    let billing2 = mate_named(&f, "billing2");
    assert_eq!(accepted.state, RouteState::Delivered);
    assert_eq!(
        billing2.role.as_deref(),
        Some("set up Stripe webhooks for refunds")
    );
    let (_bc, mut brx) = connect(&f.core, &billing2.id);
    let got = events(&mut brx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].0, "set up Stripe webhooks for refunds\n\nthe spec");
    assert_eq!(got[0].1.kind, EventKind::Handoff);
    assert_eq!(got[0].1.from.as_deref(), Some("#1 pm"));
    assert_eq!(got[0].1.run.as_deref(), Some(run.as_str()));

    let runs = f.core.runs(10, false, None).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].id, run);
    assert_eq!(
        (
            runs[0].steps[0].from_label.as_str(),
            runs[0].steps[0].to_label.as_str()
        ),
        ("#1 pm", billing2_label(&billing2).as_str())
    );
}

fn billing2_label(m: &MateView) -> String {
    format!("#{} billing2", m.number)
}

#[tokio::test]
async fn redirecting_a_handoff_proposal_hands_it_to_that_mate() {
    let f = fixture();
    let (_pm, eng, _pm_chan, route) = pm_proposes(&f);
    let (_ec, mut erx) = connect(&f.core, &eng.id);

    let new = f.core.accept_route(&route.id, Some(&eng.id)).unwrap();
    assert_eq!(new.rule, RouteRule::Owner);
    let got = events(&mut erx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].1.kind, EventKind::Handoff);
    assert_eq!(got[0].1.from.as_deref(), Some("#1 pm"));
    assert_eq!(names(&f), ["eng", "pm"]);
    assert_eq!(f.core.runs(10, false, None).unwrap()[0].steps.len(), 1);
}

#[tokio::test]
async fn a_declined_handoff_tells_its_sender_and_still_counts() {
    let f = fixture();
    let (pm, _eng, (_pc, mut prx), route) = pm_proposes(&f);
    let run = f
        .core
        .messages(&pm.id, None, 50)
        .unwrap()
        .pop()
        .unwrap()
        .run;
    let sent = |f: &Fixture| {
        let inner = f.core.lock();
        Core::handoffs_sent(&inner, &pm.id, run.as_deref(), now_ms())
    };
    // Counted when sent: one this hour, one in the run.
    assert_eq!(sent(&f), (1, 1));

    f.core.undo_route(&route.id).unwrap();
    let told: Vec<String> = events(&mut prx)
        .into_iter()
        .filter(|(_, m)| m.kind == EventKind::System)
        .map(|(c, _)| c)
        .collect();
    assert_eq!(
        told,
        [
            "The owner didn't start `billing2`, so nobody got your handoff \"set up Stripe \
          webhooks for refunds\". Hand it to a mate in the project, or tell the owner where \
          it stands."
        ]
    );
    assert_eq!(sent(&f), (1, 1), "a declined proposal still counts");
}

#[tokio::test]
async fn an_accepted_handoff_proposal_counts_once() {
    let f = fixture();
    let (pm, _eng, _chan, route) = pm_proposes(&f);
    let run = f
        .core
        .messages(&pm.id, None, 50)
        .unwrap()
        .pop()
        .unwrap()
        .run;
    f.core.accept_route(&route.id, None).unwrap();
    let inner = f.core.lock();
    assert_eq!(
        Core::handoffs_sent(&inner, &pm.id, run.as_deref(), now_ms()),
        (1, 1)
    );
}

#[tokio::test]
async fn a_run_s_active_step_is_where_an_accepted_handoff_proposal_landed() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let review = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&pm.id], "take LIN-50")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "LIN-50: refunds").unwrap();
    events(&mut erx);
    // eng's step hands off twice in the run: a proposal, then a handoff
    // that lands before the owner accepts it.
    let answer = handoff_answer(&f.core, &eng.id, ec, "billing2", "Stripe webhooks", None);
    assert!(
        matches!(answer, Some(DaemonFrame::Answer { .. })),
        "{answer:?}"
    );
    std::thread::sleep(Duration::from_millis(5));
    handoff(&f.core, &eng.id, ec, "review", "review the refund email").unwrap();
    let active = |f: &Fixture| {
        let [run] = f.core.runs(5, false, None).unwrap().try_into().unwrap();
        run.active.and_then(|s| s.mate_id)
    };
    assert_eq!(active(&f), Some(review.id.clone()));

    let [route] = f.core.proposals().unwrap().try_into().unwrap();
    f.core.accept_route(&route.id, None).unwrap();
    let billing2 = mate_named(&f, "billing2");
    assert_eq!(active(&f), Some(billing2.id));
}
