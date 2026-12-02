//! Every owner message records how it found its mate
//! (docs/PROJECTS-PHASE-4.md, 4.0).

use super::*;
use serde_json::json;
use ttyl_api::api::{RouteRule, Via};

/// The routes stored for a message: rule, workspace, decision and state.
fn routes_of(f: &Fixture, msg_id: &str) -> Vec<(String, u32, serde_json::Value, String)> {
    let inner = f.core.lock();
    let mut stmt = inner
        .db
        .prepare("SELECT rule, workspace, decision, state FROM routes WHERE msg_id = ?1")
        .unwrap();
    stmt.query_map([msg_id], |r| {
        let decision: String = r.get(2)?;
        Ok((
            r.get(0)?,
            r.get(1)?,
            serde_json::from_str(&decision).unwrap(),
            r.get(3)?,
        ))
    })
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

/// The route's rule on the message as the box reads it back.
fn rule_shown(f: &Fixture, mate: &str, msg_id: &str) -> Option<RouteRule> {
    f.core
        .messages(mate, None, 50)
        .unwrap()
        .into_iter()
        .find(|m| m.id == msg_id)
        .and_then(|m| m.route)
        .map(|r| r.rule)
}

fn delivered(rule: &str, workspace: u32, mate: &str) -> (String, u32, serde_json::Value, String) {
    (
        rule.into(),
        workspace,
        json!({ "continue": { "mate_id": mate } }),
        "delivered".into(),
    )
}

#[tokio::test]
async fn each_fixed_rule_stores_one_route_with_that_rule() {
    let f = fixture();
    let eng = in_ws(&f.core, "eng", None, 2);
    let (_, mut stream) = f.core.subscribe();
    // `box` is both the box's answer buttons and the phone's mate screen.
    for (via, stored, shown) in [
        (Via::Mention, "mention", RouteRule::Mention),
        (Via::Leading, "leading", RouteRule::Leading),
        (Via::Sticky, "sticky", RouteRule::Sticky),
        (Via::Box, "box", RouteRule::Box),
    ] {
        let r = f
            .core
            .send(SendMessage {
                via: Some(via),
                ..to(&[&eng.id], "hi")
            })
            .unwrap();
        let msg = &r.deliveries[0].msg_id;
        assert_eq!(routes_of(&f, msg), vec![delivered(stored, 2, &eng.id)]);
        assert_eq!(rule_shown(&f, &eng.id, msg), Some(shown));
        let mut sent = None;
        while let Ok(ev) = stream.try_recv() {
            if let StreamEvent::Message { message } = ev {
                if &message.id == msg {
                    sent = message.route.map(|r| r.rule);
                }
            }
        }
        assert_eq!(sent, Some(shown), "the stream carries the route too");
    }
}

#[tokio::test]
async fn a_message_that_starts_a_mate_stores_new() {
    let f = fixture();
    let r = f
        .core
        .send(SendMessage {
            via: Some(Via::New),
            new_name: Some("invoices".into()),
            ..to(&[], "sort my invoices")
        })
        .unwrap();
    let mate = &r.created[0];
    let msg = &r.deliveries[0].msg_id;
    assert_eq!(routes_of(&f, msg), vec![delivered("new", 1, mate)]);
    assert_eq!(rule_shown(&f, mate, msg), Some(RouteRule::New));
}

#[tokio::test]
async fn all_stores_one_route_per_mate() {
    let f = fixture();
    let a = new(&f.core);
    let b = in_ws(&f.core, "docs", None, 3);
    let r = f
        .core
        .send(SendMessage {
            targets: Targets {
                all: true,
                ..Default::default()
            },
            via: Some(Via::Mention),
            ..to(&[], "status?")
        })
        .unwrap();
    assert_eq!(r.deliveries.len(), 2);
    for (d, mate, ws) in [(&r.deliveries[0], &a.id, 1), (&r.deliveries[1], &b.id, 3)] {
        assert_eq!(&d.mate_id, mate);
        assert_eq!(
            routes_of(&f, &d.msg_id),
            vec![delivered("mention", ws, mate)]
        );
    }
    let count: i64 = f
        .core
        .lock()
        .db
        .query_row("SELECT count(*) FROM routes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 2);
}

#[tokio::test]
async fn a_body_with_no_via_stores_unknown() {
    let f = fixture();
    let a = new(&f.core);
    // What an old client posts.
    let old: SendMessage =
        serde_json::from_value(json!({ "targets": { "ids": [a.id] }, "text": "hi" })).unwrap();
    let r = f.core.send(old).unwrap();
    let msg = &r.deliveries[0].msg_id;
    assert_eq!(routes_of(&f, msg), vec![delivered("unknown", 1, &a.id)]);
    assert_eq!(rule_shown(&f, &a.id, msg), Some(RouteRule::Unknown));

    // A rename the owner types is an owner message too.
    let r = f
        .core
        .send(SendMessage {
            via: Some(Via::Sticky),
            ..to(&[&a.id], "your name is pam")
        })
        .unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().name.as_deref(), Some("pam"));
    let msg = &r.deliveries[0].msg_id;
    assert_eq!(routes_of(&f, msg), vec![delivered("sticky", 1, &a.id)]);
}

#[test]
fn a_rule_reads_back_as_it_was_stored() {
    for rule in [
        RouteRule::Mention,
        RouteRule::Leading,
        RouteRule::Sticky,
        RouteRule::Box,
        RouteRule::New,
        RouteRule::OnlyMate,
        RouteRule::Router,
        RouteRule::Lead,
        RouteRule::Owner,
        RouteRule::Unknown,
    ] {
        let wire = serde_json::to_value(rule).unwrap();
        assert_eq!(wire, json!(rule.as_str()), "the column matches the wire");
        assert_eq!(RouteRule::parse(rule.as_str()), rule);
    }
    assert_eq!(RouteRule::parse("from a later ttyld"), RouteRule::Unknown);
}
