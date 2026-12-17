//! The weekly drift pass (#786).

use super::crew_queue::{review_profile, team_on};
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
    let ended = state == "completed";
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
        task(
            &f,
            &format!("t{i}a"),
            &format!("r{i}"),
            "review",
            "completed",
        );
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
        cards[0].starts_with("Weekly check of the crew map.\n- "),
        "{}",
        cards[0]
    );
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
    let now = now_ms();
    for i in 0..3 {
        for k in 0..3 {
            // In-flight fan-out slices.
            task(
                &f,
                &format!("f{i}{k}"),
                &format!("fan{i}"),
                "review",
                "claimed",
            );
            // Completed fan-out slices created together and finished later.
            f.core
                .lock()
                .db
                .execute(
                    "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id,
                                             from_label, task, handed_at, created_at, ended_at)
                     VALUES (?1, 1, ?2, 'implement', 'r', 'completed', 'm', 'm', 't', ?3, ?3, ?4)",
                    params![
                        format!("c{i}{k}"),
                        format!("done_fan{i}"),
                        now - 2 * DAY,
                        now - DAY,
                    ],
                )
                .unwrap();
        }
    }
    let _ = f.core.crew_drift(1).unwrap();
    let text = drift_cards(&f).pop().unwrap_or_default();
    assert!(!text.contains("came back"), "{text}");
}

#[tokio::test]
async fn staged_handoffs_through_receive_handoff_are_not_flagged_as_outside_stage() {
    let f = fixture();
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None);
    let (ec, _erx) = connect(&f.core, &eng.id);

    // 3 immediate staged deliveries via hand_to_stage -> receive_handoff.
    let mut _rxs = Vec::new();
    for i in 0..3 {
        let rev = named(&f.core, &format!("rev{i}"), Some("review"));
        let (_rc, rrx) = connect(&f.core, &rev.id);
        _rxs.push(rrx);
        handoff(&f.core, &eng.id, ec, "review", &format!("PR {i}")).unwrap();
    }
    // 4th queues because every review mate is busy, then drains via receive_handoff.
    handoff(&f.core, &eng.id, ec, "review", "PR 3").unwrap();
    let rev4 = named(&f.core, "rev3", Some("review"));
    let (_r4c, _r4rx) = connect(&f.core, &rev4.id);
    f.core.drain_queues();

    let events = f.core.crew_events(1, None, None, 100).unwrap().events;
    let handoffs: Vec<_> = events.iter().filter(|e| e.kind == "handoff").collect();
    assert!(handoffs.len() >= 4, "{handoffs:?}");
    assert!(
        handoffs.iter().all(|e| e.detail.starts_with("to stage ")),
        "{handoffs:?}"
    );

    let out = f.core.crew_drift(1).unwrap();
    assert_eq!(out.outcome, "unchanged");
    assert!(drift_cards(&f).is_empty());
}

#[test]
fn idle_stage_gate_holds_after_crew_events_pruned_using_crew_tasks() {
    let f = fixture();
    team_on(&f);
    let now = now_ms();
    // Recent crew_events only (as after pruning), but an old crew_tasks row.
    event(&f, now - 2 * DAY, "claim", "x");
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id, from_label,
                                     task, handed_at, created_at, ended_at)
             VALUES ('old1', 1, 'r_old', 'implement', 'r', 'completed', 'm', 'm', 't', ?1, ?1, ?1)",
            [now - 25 * DAY],
        )
        .unwrap();

    let out = f.core.crew_drift(1).unwrap();
    assert_eq!(out.outcome, "proposed");
    let text = drift_cards(&f).pop().unwrap();
    assert!(
        text.contains("Nothing has entered `triage` in 3 weeks"),
        "{text}"
    );
    assert!(
        text.contains("Nothing has entered `review` in 3 weeks"),
        "{text}"
    );
}

#[test]
fn tasks_that_waited_on_needs_are_not_immediately_piled_up_when_settled() {
    let f = fixture();
    team_on(&f);
    let now = now_ms();
    task(&f, "dep", "r_dep", "implement", "claimed");
    for i in 0..3 {
        f.core
            .lock()
            .db
            .execute(
                "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, needs, from_id,
                                         from_label, task, handed_at, created_at)
                 VALUES (?1, 1, ?2, 'review', 'review', 'waiting', '[\"dep\"]', 'm', 'm', 't',
                         ?3, ?3)",
                params![format!("w{i}"), format!("rw{i}"), now - 2 * DAY],
            )
            .unwrap();
    }
    {
        let inner = f.core.lock();
        crate::core::crew_tasks::ended(&inner.db, 1, "dep", "completed", "done");
    }
    let out = f.core.crew_drift(1).unwrap();
    assert_eq!(out.outcome, "unchanged");
    assert!(drift_cards(&f).is_empty());
}
