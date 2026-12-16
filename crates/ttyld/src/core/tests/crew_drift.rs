//! The weekly drift pass (#786).

use super::crew_queue::team_on;
use super::*;
use ttyl_api::api::RouterMessageKind;

const DAY: i64 = 86_400_000;

fn event(f: &Fixture, at: i64, kind: &str, detail: &str) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_events (workspace, seq, at, kind, detail)
             VALUES (1, (SELECT COALESCE(MAX(seq), 0) + 1 FROM crew_events WHERE workspace = 1),
                     ?1, ?2, ?3)",
            params![at, kind, detail],
        )
        .unwrap();
}

fn task(f: &Fixture, id: &str, run: &str, stage: &str, state: &str) {
    let ended = state == "done";
    let now = now_ms();
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id, from_label,
                                     task, handed_at, created_at, ended_at)
             VALUES (?1, 1, ?2, ?3, 'r', ?4, 'm', 'm', 't', ?5, ?5, ?6)",
            params![
                id,
                run,
                stage,
                state,
                now - 2 * DAY,
                ended.then_some(now - 2 * DAY)
            ],
        )
        .unwrap();
}

fn drift_cards(f: &Fixture) -> Vec<String> {
    f.core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .filter(|m| m.kind == RouterMessageKind::Status)
        .filter(|m| m.state.as_deref() == Some("map_drift"))
        .map(|m| m.text)
        .collect()
}

fn set_drift_at(f: &Fixture, at: i64) {
    f.core
        .lock()
        .db
        .execute("UPDATE workspaces SET drift_at = ?1 WHERE n = 1", [at])
        .unwrap();
}

#[test]
fn a_quiet_workspace_gets_no_card() {
    let f = fixture();
    team_on(&f);
    let out = f.core.crew_drift(1).unwrap();
    assert_eq!(out.outcome, "unchanged");
    assert!(drift_cards(&f).is_empty());
}

#[test]
fn work_sent_straight_to_a_mate_and_bounces_are_named() {
    let f = fixture();
    team_on(&f);
    let now = now_ms();
    for i in 0..3 {
        event(&f, now - DAY, "handoff", "to qa: check the beta");
        task(&f, &format!("t{i}a"), &format!("r{i}"), "review", "done");
        task(&f, &format!("t{i}b"), &format!("r{i}"), "review", "ready");
    }
    // Staged handoffs and old events don't count.
    for _ in 0..5 {
        event(&f, now - DAY, "handoff", "to stage eng, queued: x");
        event(&f, now - 20 * DAY, "handoff", "to ops: y");
    }
    let out = f.core.crew_drift(1).unwrap();
    assert_eq!(out.outcome, "proposed");
    let cards = drift_cards(&f);
    assert_eq!(cards.len(), 1);
    assert!(
        cards[0].contains("3 handoffs this week went straight to qa"),
        "{}",
        cards[0]
    );
    assert!(
        cards[0].contains("3 runs came back to `review` more than once"),
        "{}",
        cards[0]
    );
    assert!(!cards[0].contains("ops"), "{}", cards[0]);
}

#[test]
fn a_stage_nothing_entered_for_three_weeks_is_idle_once_the_log_is_old_enough() {
    let f = fixture();
    team_on(&f);
    let now = now_ms();
    // A young log can't say a stage is idle.
    event(&f, now - 2 * DAY, "claim", "x");
    assert_eq!(f.core.crew_drift(1).unwrap().outcome, "unchanged");
    event(&f, now - 25 * DAY, "claim", "x");
    assert_eq!(f.core.crew_drift(1).unwrap().outcome, "proposed");
    let text = drift_cards(&f).pop().unwrap();
    assert!(
        text.contains("Nothing has entered `triage` in 3 weeks"),
        "{text}"
    );
    assert!(
        text.contains("`implement`") && text.contains("`review`"),
        "{text}"
    );
}

#[test]
fn the_tick_starts_the_clock_then_posts_once_a_week() {
    let f = fixture();
    team_on(&f);
    let now = now_ms();
    for _ in 0..3 {
        event(&f, now, "handoff", "to qa: check the beta");
    }
    f.core.tick_crew_drift(now);
    assert!(
        drift_cards(&f).is_empty(),
        "first sight only starts the clock"
    );
    f.core.tick_crew_drift(now + 6 * DAY);
    assert!(drift_cards(&f).is_empty());
    f.core.tick_crew_drift(now + 8 * DAY);
    // The events are now older than a week: nothing to say, and no card.
    assert!(drift_cards(&f).is_empty());
    set_drift_at(&f, now - 8 * DAY);
    f.core.tick_crew_drift(now);
    assert_eq!(drift_cards(&f).len(), 1);
    f.core.tick_crew_drift(now + DAY);
    assert_eq!(drift_cards(&f).len(), 1, "at most one a week");
}

#[test]
fn crew_off_is_never_checked() {
    let f = fixture();
    assert!(f.core.crew_drift(1).is_err());
    set_drift_at(&f, 0);
    f.core.tick_crew_drift(now_ms());
    assert!(drift_cards(&f).is_empty());
}

#[test]
fn blocked_and_waiting_tasks_are_not_a_pile_up_and_ready_ones_are() {
    let f = fixture();
    team_on(&f);
    for i in 0..3 {
        task(&f, &format!("b{i}"), &format!("rb{i}"), "review", "blocked");
        task(&f, &format!("w{i}"), &format!("rw{i}"), "review", "waiting");
    }
    assert_eq!(f.core.crew_drift(1).unwrap().outcome, "unchanged");
    for i in 0..3 {
        task(&f, &format!("q{i}"), &format!("rq{i}"), "review", "ready");
    }
    assert_eq!(f.core.crew_drift(1).unwrap().outcome, "proposed");
}

#[test]
fn a_manual_workspace_is_skipped_by_the_tick() {
    use ttyl_api::api::{MapMode, PutCrewMapSettings};
    let f = fixture();
    team_on(&f);
    f.core
        .put_crew_map_settings(
            1,
            PutCrewMapSettings {
                mode: Some(MapMode::Manual),
                unpin: vec![],
            },
        )
        .unwrap();
    for _ in 0..3 {
        event(&f, now_ms(), "handoff", "to qa: x");
    }
    set_drift_at(&f, 0);
    f.core.tick_crew_drift(now_ms());
    assert!(drift_cards(&f).is_empty());
}

#[test]
fn slices_of_one_run_sent_to_a_stage_together_are_not_a_bounce() {
    let f = fixture();
    team_on(&f);
    for i in 0..3 {
        for k in 0..3 {
            task(
                &f,
                &format!("f{i}{k}"),
                &format!("fan{i}"),
                "review",
                "claimed",
            );
        }
    }
    let out = f.core.crew_drift(1).unwrap();
    let text = drift_cards(&f).pop().unwrap_or_default();
    assert!(!text.contains("came back"), "{text}");
    let _ = out;
}
