//! A route change the owner asks Captain for (R11 C2): one card, accepted
//! by the owner in every mode, rechecked at acceptance, with a guarded undo.

use super::crew_queue::team_on;
use super::*;
use crate::core::crew_map_route::{Proposed, RouteEdit};
use ttyl_api::api::{MapMode, MapProposalAnswer, PutCrewMapSettings, RouterMessageKind};

const MAP: &str = "\
stages:
  triage:
    role: pm
    to:
      - stage: app
        when: the spec is ready
      - stage: review
        when: only a review is asked
  app:
    role: eng
    to:
      - stage: end
        when: tests pass
        guard: pr_open
        bounces: 2
  review:
    role: review
    to:
      - stage: app
        when: changes are needed
      - stage: end
        when: approved
";

/// "Send successful app work to review."
fn to_review() -> RouteEdit {
    RouteEdit {
        stage: "app".into(),
        edge: Some("end".into()),
        to: "review".into(),
        when: None,
    }
}

fn edit(stage: &str, edge: Option<&str>, to: &str, when: Option<&str>) -> RouteEdit {
    RouteEdit {
        stage: stage.into(),
        edge: edge.map(Into::into),
        to: to.into(),
        when: when.map(Into::into),
    }
}

fn crew(f: &Fixture, n: u32) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (?1, '', 0, 1, 1)
             ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
            [n],
        )
        .unwrap();
}

/// Workspace 1 (and 2 when `two`) with crew on and [`MAP`] saved.
fn mapped(two: bool) -> Fixture {
    let f = fixture();
    team_on(&f);
    f.core.save_crew_map_raw(1, MAP).unwrap();
    if two {
        crew(&f, 2);
        f.core.save_crew_map_raw(2, MAP).unwrap();
    }
    f
}

fn mode(f: &Fixture, n: u32, m: MapMode) {
    f.core
        .put_crew_map_settings(
            n,
            PutCrewMapSettings {
                mode: Some(m),
                unpin: vec![],
            },
        )
        .unwrap();
}

fn file_text(f: &Fixture, n: u32) -> Option<String> {
    std::fs::read_to_string(crate::core::crew::map_path(&f.core.lock().data_dir, n)).ok()
}

fn card_of(p: Proposed) -> String {
    match p {
        Proposed::Card(c) => c,
        other => panic!("expected a card, got {other:?}"),
    }
}

fn card_state(f: &Fixture, n: u32, card: &str) -> String {
    f.core
        .router_chat(n)
        .unwrap()
        .messages
        .into_iter()
        .find(|m| m.id == card)
        .and_then(|m| m.state)
        .unwrap_or_default()
}

/// An edge as `(target, when, guard, bounces)`.
type EdgeRow = (String, Option<String>, Option<String>, Option<u32>);

fn app_edges(f: &Fixture, n: u32) -> Vec<EdgeRow> {
    f.core
        .crew_map_file(n)
        .unwrap()
        .stages
        .into_iter()
        .find(|s| s.stage == "app")
        .unwrap()
        .to
        .into_iter()
        .map(|e| (e.stage, e.when, e.guard, e.bounces))
        .collect()
}

fn claim(f: &Fixture, n: u32, stage: &str) {
    claim_as(f, "c1", n, stage);
}

fn claim_as(f: &Fixture, id: &str, n: u32, stage: &str) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at, task_id)
             VALUES (?3, ?1, 'r1', ?2, 'eng', 'm', 'claimed', 1, 0, 0, 0, 'f', 'f', 'x', 0, ?3)",
            rusqlite::params![n, stage, id],
        )
        .unwrap();
}

fn unclaim(f: &Fixture) {
    f.core
        .lock()
        .db
        .execute("UPDATE crew_claims SET state = 'done' WHERE id = 'c1'", [])
        .unwrap();
}

fn accept(f: &Fixture, n: u32, card: &str) -> Result<ttyl_api::api::MapProposalAnswered> {
    f.core
        .answer_map_proposal(n, card, MapProposalAnswer::Accept)
}

#[test]
fn a_route_change_is_a_card_even_in_auto_and_accepting_changes_only_that_edge() {
    let f = mapped(false);
    mode(&f, 1, MapMode::Auto);
    let before = file_text(&f, 1).unwrap();
    let card = card_of(f.core.propose_route(1, &to_review()));
    // Nothing is written before the owner accepts, Auto or not.
    assert_eq!(file_text(&f, 1).unwrap(), before);
    assert_eq!(card_state(&f, 1, &card), "map_proposal");
    let msg = f
        .core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .find(|m| m.id == card)
        .unwrap();
    assert_eq!(msg.kind, RouterMessageKind::Status);
    assert!(
        msg.text.contains("Before: `app` → `end` when tests pass")
            && msg.text.contains("After: `app` → `review` when tests pass")
            && msg.text.contains("guard `pr_open`")
            && msg.text.contains("bounce limit 2"),
        "{}",
        msg.text
    );
    // The card's diff is against the map in use, in the same layout.
    let s = f.core.crew_map_settings(1).unwrap();
    let p = s.proposal.unwrap();
    assert_eq!(p.card, card);
    let base = p.base.unwrap();
    let (old, new): (Vec<&str>, Vec<&str>) = (base.lines().collect(), p.text.lines().collect());
    let changed: Vec<(&str, &str)> = old
        .iter()
        .zip(&new)
        .filter(|(a, b)| a != b)
        .map(|(a, b)| (*a, *b))
        .collect();
    assert_eq!(changed, [("      - stage: end", "      - stage: review")]);
    assert!(!s.can_undo);

    let done = accept(&f, 1, &card).unwrap();
    assert_eq!(done.state, "accepted");
    assert_eq!(
        app_edges(&f, 1),
        [(
            "review".into(),
            Some("tests pass".into()),
            Some("pr_open".into()),
            Some(2)
        )]
    );
    assert_eq!(card_state(&f, 1, &card), "map_accepted");
    let s = f.core.crew_map_settings(1).unwrap();
    assert!(s.can_undo);
    assert_eq!(
        s.undo_route.as_deref(),
        Some("Put `app` → `review` back to `end`")
    );
    // The change is pinned like a hand edit, so a scan keeps it.
    let keys: Vec<String> = s.pins.into_iter().map(|p| p.key).collect();
    assert!(keys.contains(&"app.to.review.when".to_string()), "{keys:?}");
    // Answered once.
    assert!(accept(&f, 1, &card).is_err());
}

#[test]
fn asking_again_once_it_matches_says_so_and_posts_nothing() {
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &card).unwrap();
    let cards = |f: &Fixture| {
        f.core
            .router_chat(1)
            .unwrap()
            .messages
            .iter()
            .filter(|m| m.state.as_deref() == Some("map_proposal"))
            .count()
    };
    assert!(matches!(
        f.core.propose_route(1, &to_review()),
        Proposed::Already(_)
    ));
    assert!(matches!(
        f.core
            .propose_route(1, &edit("app", Some("review"), "review", None)),
        Proposed::Already(_)
    ));
    assert_eq!(cards(&f), 0);
    // The same open card is not posted twice.
    let f = mapped(false);
    let a = card_of(f.core.propose_route(1, &to_review()));
    let b = card_of(f.core.propose_route(1, &edit("app", None, "review", None)));
    assert_eq!(a, b);
    assert_eq!(cards(&f), 1);
}

#[test]
fn changes_that_break_the_map_or_its_order_are_refused() {
    let f = mapped(false);
    let refused = |e: RouteEdit| match f.core.propose_route(1, &e) {
        Proposed::Refused(why) => why,
        other => panic!("{e:?} gave {other:?}"),
    };
    assert!(refused(edit("deploy", None, "review", None)).contains("no stage `deploy`"));
    assert!(refused(edit("app", Some("end"), "qa", None)).contains("no stage `qa`"));
    assert!(refused(edit("app", Some("end"), "app", None)).contains("to itself"));
    assert!(refused(edit("app", Some("review"), "triage", None)).contains("no edge to `review`"));
    // Two edges and no say which.
    assert!(refused(edit("triage", None, "end", None)).contains("say which one"));
    // One edge per target.
    assert!(refused(edit("review", Some("end"), "app", None)).contains("already has an edge"));
    // An earlier edge with the same condition would always win.
    assert!(refused(edit(
        "triage",
        Some("review"),
        "end",
        Some("the spec is ready")
    ))
    .contains("never be used"));
    // The reverse order: a later edge with the same condition would never
    // be used once the earlier one takes it.
    let why = refused(edit(
        "triage",
        Some("app"),
        "app",
        Some("only a review is asked"),
    ));
    assert!(why.contains("comes later"), "{why}");
    assert!(why.contains("review"), "{why}");
    // A `when` is one line: it can't write a guard (or anything else) in.
    let why = refused(edit(
        "app",
        Some("end"),
        "review",
        Some("ok\n        guard: cmd: touch /tmp/x"),
    ));
    assert!(why.contains("one line"), "{why}");
    // The parser's checks: retargeting the only way into `review` strands it.
    let why = refused(edit("triage", Some("review"), "end", Some("nothing to do")));
    assert!(why.contains("review"), "{why}");
    assert!(f
        .core
        .router_chat(1)
        .unwrap()
        .messages
        .iter()
        .all(|m| m.state.as_deref() != Some("map_proposal")));
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
}

#[test]
fn two_workspaces_with_the_same_stages_stay_apart() {
    let f = mapped(true);
    let card = card_of(f.core.propose_route(1, &to_review()));
    // A card is answered in its own workspace only.
    assert!(matches!(accept(&f, 2, &card), Err(CoreError::NotFound(_))));
    assert_eq!(card_state(&f, 1, &card), "map_proposal");
    accept(&f, 1, &card).unwrap();
    assert_eq!(app_edges(&f, 1)[0].0, "review");
    assert_eq!(file_text(&f, 2).unwrap(), MAP);
    assert!(!f.core.crew_map_settings(2).unwrap().can_undo);
    // Undo in the other workspace finds nothing of workspace 1's.
    assert!(f.core.undo_crew_map(2).is_err());
    assert_eq!(app_edges(&f, 1)[0].0, "review");
    // And workspace 2 drafts against its own map.
    let other = card_of(f.core.propose_route(2, &to_review()));
    assert_ne!(other, card);
    assert_eq!(file_text(&f, 2).unwrap(), MAP);
}

#[test]
fn a_card_drafted_before_a_hand_edit_or_a_pin_change_is_stale() {
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    // The owner edits the map in the editor meanwhile.
    let edited = MAP.replace("when: approved", "when: approved and merged");
    f.core.save_crew_map(1, &edited).unwrap();
    assert!(matches!(accept(&f, 1, &card), Err(CoreError::Conflict(_))));
    assert_eq!(file_text(&f, 1).unwrap(), edited);

    // A pin let go of since the card is a change too.
    let f = mapped(false);
    let pinned = MAP.replace("when: approved", "when: approved and merged");
    f.core.save_crew_map(1, &pinned).unwrap();
    assert!(!f.core.crew_map_settings(1).unwrap().pins.is_empty());
    let card = card_of(f.core.propose_route(1, &to_review()));
    f.core
        .put_crew_map_settings(
            1,
            PutCrewMapSettings {
                mode: None,
                unpin: vec!["review.to.end.when".into()],
            },
        )
        .unwrap();
    let err = accept(&f, 1, &card).unwrap_err().to_string();
    assert!(err.contains("pinned"), "{err}");
    assert_eq!(card_state(&f, 1, &card), "map_superseded");
    assert_eq!(file_text(&f, 1).unwrap(), pinned);
}

#[test]
fn work_in_the_stage_defers_accept_and_undo() {
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    claim(&f, 1, "app");
    let err = accept(&f, 1, &card).unwrap_err().to_string();
    assert!(err.contains("worked in `app`"), "{err}");
    // Deferred, not dropped: the card waits and the map is as it was.
    assert_eq!(card_state(&f, 1, &card), "map_proposal");
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
    // A claim in another workspace's `app` is not this one's.
    unclaim(&f);
    claim_as(&f, "c2", 2, "app");
    accept(&f, 1, &card).unwrap();

    f.core
        .lock()
        .db
        .execute("DELETE FROM crew_claims", [])
        .unwrap();
    claim(&f, 1, "app");
    let err = f.core.undo_crew_map(1).unwrap_err().to_string();
    assert!(err.contains("worked in `app`"), "{err}");
    assert!(f.core.crew_map_settings(1).unwrap().can_undo);
    unclaim(&f);
    f.core.undo_crew_map(1).unwrap();
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
}

#[test]
fn undo_puts_back_the_map_and_pins_or_the_default() {
    // From a saved map with a pinned line.
    let f = mapped(false);
    let pinned = MAP.replace("when: tests pass", "when: tests pass on CI");
    f.core.save_crew_map(1, &pinned).unwrap();
    let pins_before = f.core.crew_map_settings(1).unwrap().pins;
    assert_eq!(pins_before.len(), 1);
    let card = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &card).unwrap();
    // The pinned `when` moved with the edge.
    let keys: Vec<String> = f
        .core
        .crew_map_settings(1)
        .unwrap()
        .pins
        .into_iter()
        .map(|p| p.key)
        .collect();
    assert!(keys.contains(&"app.to.review.when".into()), "{keys:?}");
    assert!(!keys.contains(&"app.to.end.when".into()), "{keys:?}");
    f.core.undo_crew_map(1).unwrap();
    assert_eq!(file_text(&f, 1).unwrap(), pinned);
    assert_eq!(f.core.crew_map_settings(1).unwrap().pins, pins_before);
    assert_eq!(card_state(&f, 1, &card), "map_undone");
    let s = f.core.crew_map_settings(1).unwrap();
    assert!(!s.can_undo && s.undo_route.is_none());

    // From the default map: undo drops the file again.
    let f = fixture();
    team_on(&f);
    // `review` would be left with no way in.
    assert!(matches!(
        f.core
            .propose_route(1, &edit("implement", Some("review"), "end", None)),
        Proposed::Refused(_)
    ));
    let card = card_of(f.core.propose_route(
        1,
        &edit("implement", None, "review", Some("PR open and CI green")),
    ));
    accept(&f, 1, &card).unwrap();
    assert!(f.core.crew_map_file(1).unwrap().stored);
    f.core.undo_crew_map(1).unwrap();
    assert!(!f.core.crew_map_file(1).unwrap().stored);
    assert!(f.core.crew_map_settings(1).unwrap().pins.is_empty());
}

#[test]
fn undo_is_gone_once_anything_else_writes_the_map() {
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &card).unwrap();
    let later = file_text(&f, 1)
        .unwrap()
        .replace("when: approved", "when: approved twice");
    f.core.save_crew_map(1, &later).unwrap();
    assert!(!f.core.crew_map_settings(1).unwrap().can_undo);
    assert!(f.core.undo_crew_map(1).is_err());
    assert_eq!(file_text(&f, 1).unwrap(), later);
}

#[test]
fn a_restart_mid_apply_or_mid_undo_finishes_or_rolls_back() {
    let set = |f: &Fixture, sql: &str| {
        f.core.lock().db.execute(sql, []).unwrap();
    };
    // The file was written, the rest wasn't: the apply finishes.
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &card).unwrap();
    let after_pins = f.core.crew_map_settings(1).unwrap().pins;
    set(&f, "UPDATE crew_map_route_undo SET state = 'applying'");
    set(&f, "UPDATE workspaces SET map_pins = '[]'");
    set(
        &f,
        "UPDATE router_chat SET state = 'map_proposal' WHERE state = 'map_accepted'",
    );
    let s = f.core.crew_map_settings(1).unwrap();
    assert!(s.can_undo);
    assert_eq!(s.pins, after_pins);
    assert_eq!(card_state(&f, 1, &card), "map_accepted");

    // The file was never written: nothing to finish, nothing to undo.
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_map_route_undo (workspace, card, state, stage, route,
               before_text, before_pins, after_rev, after_pins, at)
             VALUES (1, ?1, 'applying', 'app', '{}', NULL, '[]', 'f:0', '[]', 0)",
            [&card],
        )
        .unwrap();
    assert!(!f.core.crew_map_settings(1).unwrap().can_undo);
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
    accept(&f, 1, &card).unwrap();

    // Undo wrote the old map back, then stopped: it finishes.
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &card).unwrap();
    set(&f, "UPDATE crew_map_route_undo SET state = 'undoing'");
    std::fs::write(crate::core::crew::map_path(&f.core.lock().data_dir, 1), MAP).unwrap();
    let s = f.core.crew_map_settings(1).unwrap();
    assert!(!s.can_undo);
    assert!(s.pins.is_empty());
    assert_eq!(card_state(&f, 1, &card), "map_undone");

    // Undo stopped before writing: the change stays undoable.
    let f = mapped(false);
    let card = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &card).unwrap();
    set(&f, "UPDATE crew_map_route_undo SET state = 'undoing'");
    assert!(f.core.crew_map_settings(1).unwrap().can_undo);
    f.core.undo_crew_map(1).unwrap();
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
}

#[test]
fn a_failed_second_change_leaves_the_first_one_undoable() {
    let f = mapped(false);
    let a = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &a).unwrap();
    let after_a = file_text(&f, 1).unwrap();
    let b = card_of(f.core.propose_route(
        1,
        &edit("review", Some("end"), "end", Some("approved and merged")),
    ));
    // The map can't be written: a directory sits where its temp file goes.
    let tmp = crate::core::crew::map_path(&f.core.lock().data_dir, 1).with_extension("yml.tmp");
    std::fs::create_dir_all(&tmp).unwrap();
    assert!(accept(&f, 1, &b).is_err());
    std::fs::remove_dir_all(&tmp).unwrap();
    assert_eq!(file_text(&f, 1).unwrap(), after_a);
    assert!(f.core.crew_map_settings(1).unwrap().can_undo);
    f.core.undo_crew_map(1).unwrap();
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
    assert_eq!(card_state(&f, 1, &a), "map_undone");
}

#[test]
fn a_restart_before_the_second_change_writes_keeps_the_first_undoable() {
    let f = mapped(false);
    let a = card_of(f.core.propose_route(1, &to_review()));
    accept(&f, 1, &a).unwrap();
    // B's row went in, holding A's in `prev`, and ttyld stopped before
    // writing the map.
    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_map_route_undo SET
               prev = json_object('card', card, 'stage', stage, 'route', route,
                 'before_text', before_text, 'before_pins', before_pins,
                 'after_rev', after_rev, 'after_pins', after_pins, 'at', at),
               card = 'b', state = 'applying', stage = 'review', route = '{}',
               before_text = 'x', after_rev = 'f:0'",
            [],
        )
        .unwrap();
    assert!(f.core.crew_map_settings(1).unwrap().can_undo);
    f.core.undo_crew_map(1).unwrap();
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
    assert_eq!(card_state(&f, 1, &a), "map_undone");
}

#[test]
fn the_router_reads_a_route_object() {
    use crate::core::router_chat::parse;
    let a = parse(
        r#"{"reply": "Card posted.", "route": {"stage": " app ", "edge": "`end`", "to": "review", "when": ""}}"#,
    );
    assert_eq!(a.route, Some(to_review()));
    assert!(a.tasks.is_empty());
    assert_eq!(
        parse(r#"{"reply": "x", "route": {"stage": "app"}}"#).route,
        None
    );
    assert_eq!(
        parse(r#"{"route": {"stage": "app", "to": "review"}}"#)
            .route
            .unwrap()
            .edge,
        None
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_router_posts_the_change_as_a_card_and_says_what_came_of_it() {
    use super::router::{answering, routed_fixture};
    let f = routed_fixture();
    team_on(&f);
    f.core.save_crew_map_raw(1, MAP).unwrap();
    mode(&f, 1, MapMode::Auto);
    answering(
        &f,
        &serde_json::json!({
            "reply": "Done, I changed the map.",
            "route": {"stage": "app", "edge": "end", "to": "review"}
        })
        .to_string(),
    );
    let chat = f
        .core
        .router_say(1, "send successful app work to review")
        .await
        .unwrap();
    assert!(chat
        .messages
        .iter()
        .any(|m| m.state.as_deref() == Some("map_proposal")));
    let last = chat.messages.last().unwrap();
    assert!(
        last.text.contains("Nothing changes until you accept it"),
        "{}",
        last.text
    );
    assert_eq!(file_text(&f, 1).unwrap(), MAP);
    // Asked again before accepting: the same card, no second one.
    f.core
        .router_say(1, "send successful app work to review")
        .await
        .unwrap();
    let open = f
        .core
        .router_chat(1)
        .unwrap()
        .messages
        .iter()
        .filter(|m| m.state.as_deref() == Some("map_proposal"))
        .count();
    assert_eq!(open, 1);
    // A change the map can't take is said plainly and posts nothing.
    answering(
        &f,
        &serde_json::json!({
            "reply": "Done.",
            "route": {"stage": "app", "edge": "end", "to": "deploy"}
        })
        .to_string(),
    );
    let chat = f
        .core
        .router_say(1, "send app work to deploy")
        .await
        .unwrap();
    let last = chat.messages.last().unwrap();
    assert!(
        last.text.contains("can't make that route change"),
        "{}",
        last.text
    );
}
