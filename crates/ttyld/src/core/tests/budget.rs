//! Daily budgets (#825).

use super::*;
use std::time::Duration;
use ttyl_api::api::{BudgetCap, RouterMessageKind};

const DAY: i64 = 86_400_000;

fn mate(f: &Fixture) -> (String, mpsc::UnboundedReceiver<DaemonFrame>) {
    let m = new(&f.core);
    f.core.wait_started(&m.id, Duration::from_secs(10));
    let (_conn, rx) = connect(&f.core, &m.id);
    (m.id, rx)
}

fn cap(f: &Fixture, scope: &str, key: &str, usd: Option<f64>) {
    f.core
        .put_budget(BudgetCap {
            scope: scope.into(),
            key: key.into(),
            budget_usd: usd,
        })
        .unwrap();
}

fn spend(f: &Fixture, id: &str, usd: f64, at: i64) {
    let mut inner = f.core.lock();
    f.core.record_spend(&mut inner, id, usd, at);
}

fn delivered(f: &Fixture, id: &str) -> bool {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT delivered_at IS NOT NULL FROM messages
             WHERE mate_id = ?1 AND role = 'user' ORDER BY seq DESC LIMIT 1",
            [id],
            |r| r.get(0),
        )
        .unwrap()
}

fn cards(f: &Fixture) -> Vec<String> {
    f.core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .filter(|m| m.kind == RouterMessageKind::Status)
        .filter_map(|m| m.state.filter(|s| s.starts_with("budget_")))
        .collect()
}

fn paused(f: &Fixture, id: &str) -> bool {
    let inner = f.core.lock();
    inner.is_mate_budget_paused(&inner.live[id])
}

#[tokio::test]
async fn a_mate_past_its_budget_is_held_after_the_turn_and_resumes_on_the_owners_say() {
    let f = fixture();
    let (id, _rx) = mate(&f);
    cap(&f, "mate", &id, Some(1.0));
    let now = now_ms();
    spend(&f, &id, 0.6, now);
    assert!(!paused(&f, &id));
    spend(&f, &id, 0.5, now);
    assert!(paused(&f, &id));
    assert_eq!(cards(&f), ["budget_paused"]);

    // A message sent now waits.
    f.core.send(to(&[&id], "one more thing")).unwrap();
    assert!(!delivered(&f, &id));
    // More spend doesn't post a second card.
    spend(&f, &id, 0.1, now);
    assert_eq!(cards(&f).len(), 1);

    let v = f.core.resume_budget(Some(&id), None).unwrap();
    assert!(!paused(&f, &id));
    assert!(delivered(&f, &id));
    assert_eq!(cards(&f), ["budget_resumed"]);
    assert!(v.today.iter().any(|l| l.key == id && !l.paused));
    // Resumed for the day: further spend doesn't hold it again.
    spend(&f, &id, 5.0, now);
    assert!(!paused(&f, &id));
}

#[tokio::test]
async fn the_hold_ends_with_the_day() {
    let f = fixture();
    let (id, _rx) = mate(&f);
    cap(&f, "mate", &id, Some(0.5));
    let now = now_ms();
    spend(&f, &id, 0.6, now);
    assert!(paused(&f, &id));
    f.core.tick_budget(now);
    assert!(paused(&f, &id));
    f.core.tick_budget(now + DAY);
    assert!(!paused(&f, &id));
    assert_eq!(cards(&f), ["budget_ended"]);
}

#[tokio::test]
async fn a_profile_default_applies_and_a_mate_row_wins_over_it() {
    let f = fixture();
    let (a, _rx) = mate(&f);
    let (b, _rx2) = mate(&f);
    let profile = f.core.get(&a).unwrap().profile;
    cap(&f, "profile", &profile, Some(1.0));
    cap(&f, "mate", &b, Some(10.0));
    let now = now_ms();
    spend(&f, &a, 1.5, now);
    spend(&f, &b, 1.5, now);
    assert!(paused(&f, &a));
    assert!(!paused(&f, &b));
    // Removing the row takes the limit away for the next spend.
    cap(&f, "mate", &b, None);
    spend(&f, &b, 0.1, now);
    assert!(paused(&f, &b));
}

#[tokio::test]
async fn a_workspace_budget_holds_all_its_mates_with_one_card() {
    let f = fixture();
    let (a, _rx) = mate(&f);
    let (b, _rx2) = mate(&f);
    cap(&f, "workspace", "1", Some(2.0));
    let now = now_ms();
    spend(&f, &a, 1.2, now);
    spend(&f, &b, 1.2, now);
    assert!(paused(&f, &a) && paused(&f, &b));
    assert_eq!(cards(&f).len(), 1);
    f.core.resume_budget(None, Some(1)).unwrap();
    assert!(!paused(&f, &a) && !paused(&f, &b));
    spend(&f, &a, 9.0, now);
    assert!(!paused(&f, &a), "the workspace was resumed for the day");
}

#[tokio::test]
async fn nothing_is_held_without_a_budget_and_bad_rows_are_refused() {
    let f = fixture();
    let (id, _rx) = mate(&f);
    spend(&f, &id, 500.0, now_ms());
    assert!(!paused(&f, &id));
    let bad = |scope: &str, usd| {
        f.core
            .put_budget(BudgetCap {
                scope: scope.into(),
                key: "k".into(),
                budget_usd: usd,
            })
            .is_err()
    };
    assert!(bad("team", Some(1.0)));
    assert!(bad("mate", Some(0.0)));
    assert!(bad("mate", Some(f64::NAN)));
    // Non-canonical or non-numeric workspace keys are refused.
    for ws_key in ["abc", "01", "0", "-1"] {
        assert!(f
            .core
            .put_budget(BudgetCap {
                scope: "workspace".into(),
                key: ws_key.into(),
                budget_usd: Some(1.0),
            })
            .is_err());
    }
    // Resuming workspace 0 or a nonexistent workspace is refused.
    assert!(f.core.resume_budget(None, Some(0)).is_err());
    assert!(f.core.resume_budget(None, Some(999)).is_err());
    let v = f.core.budget().unwrap();
    assert!(v.caps.is_empty());
    assert_eq!(v.today[0].spent_usd, 500.0);
}

#[tokio::test]
async fn a_turns_cost_on_its_usage_frame_counts_toward_the_day() {
    use ttyl_api::channel::{ChannelFrame, TurnTokens};
    let f = fixture();
    let m = new(&f.core);
    f.core.wait_started(&m.id, Duration::from_secs(10));
    let (conn, _rx) = connect(&f.core, &m.id);
    cap(&f, "mate", &m.id, Some(1.0));
    let frame = |cost| ChannelFrame::TurnUsage {
        req: 5,
        tokens: TurnTokens::default(),
        context: None,
        cache_ttl_ms: None,
        compaction: None,
        cost_usd: cost,
    };
    f.core.channel_frame(&m.id, conn, frame(Some(0.7)));
    f.core.channel_frame(&m.id, conn, frame(None));
    assert!(!paused(&f, &m.id));
    f.core.channel_frame(&m.id, conn, frame(Some(0.7)));
    assert!(paused(&f, &m.id));
    let v = f.core.budget().unwrap();
    assert!((v.today[0].spent_usd - 1.4).abs() < 1e-9);
}

#[tokio::test]
async fn a_workspace_resume_leaves_a_mates_own_limit_in_force() {
    let f = fixture();
    let (a, _rx) = mate(&f);
    let (b, _rx2) = mate(&f);
    cap(&f, "workspace", "1", Some(2.0));
    cap(&f, "mate", &a, Some(0.5));
    let now = now_ms();
    spend(&f, &a, 2.5, now);
    assert!(paused(&f, &a));
    assert!(paused(&f, &b));
    // Resuming workspace 1 lifts b's hold, but a stays held on its own 0.50 cap.
    f.core.resume_budget(None, Some(1)).unwrap();
    assert!(!paused(&f, &b));
    assert!(paused(&f, &a), "its own 0.50 limit still holds");
    // Resuming a itself lifts its own hold.
    f.core.resume_budget(Some(&a), None).unwrap();
    assert!(!paused(&f, &a));
}

#[tokio::test]
async fn resuming_one_mate_under_a_workspace_hold_keeps_the_workspace_card_and_hold() {
    let f = fixture();
    let (a, _rx) = mate(&f);
    let (b, _rx2) = mate(&f);
    cap(&f, "workspace", "1", Some(2.0));
    let now = now_ms();
    spend(&f, &a, 1.2, now);
    spend(&f, &b, 1.2, now);
    assert!(paused(&f, &a) && paused(&f, &b));
    assert_eq!(cards(&f), ["budget_paused"]);
    let v = f.core.budget().unwrap();
    assert!(v
        .today
        .iter()
        .any(|l| l.scope == "workspace" && l.key == "1" && l.paused));

    // Resuming a single mate does not settle the shared workspace card or lift the workspace hold.
    f.core.resume_budget(Some(&a), None).unwrap();
    assert_eq!(cards(&f), ["budget_paused"]);
    assert!(paused(&f, &a) && paused(&f, &b));
    let v = f.core.budget().unwrap();
    assert!(v
        .today
        .iter()
        .any(|l| l.scope == "workspace" && l.key == "1" && l.paused));

    // Resuming the workspace lifts both and settles the card.
    let v = f.core.resume_budget(None, Some(1)).unwrap();
    assert!(!paused(&f, &a) && !paused(&f, &b));
    assert_eq!(cards(&f), ["budget_resumed"]);
    assert!(v
        .today
        .iter()
        .any(|l| l.scope == "workspace" && l.key == "1" && !l.paused));
}

#[tokio::test]
async fn raising_or_clearing_a_budget_unpauses_held_mates_and_workspaces() {
    let f = fixture();
    let (a, _rx) = mate(&f);
    let (b, _rx2) = mate(&f);
    cap(&f, "mate", &a, Some(1.0));
    let now = now_ms();
    spend(&f, &a, 1.5, now);
    assert!(paused(&f, &a));
    f.core.send(to(&[&a], "waiting on higher cap")).unwrap();
    assert!(!delivered(&f, &a));

    // Raising the mate cap above today's spend unpauses, settles the card, and delivers.
    cap(&f, "mate", &a, Some(2.0));
    assert!(!paused(&f, &a));
    assert!(delivered(&f, &a));
    assert_eq!(cards(&f), ["budget_resumed"]);

    // Workspace cap: clearing it unpauses all mates in the workspace.
    cap(&f, "workspace", "1", Some(1.0));
    spend(&f, &b, 0.5, now);
    assert!(paused(&f, &a) && paused(&f, &b));
    f.core.send(to(&[&b], "waiting on ws clear")).unwrap();
    assert!(!delivered(&f, &b));

    cap(&f, "workspace", "1", None);
    assert!(!paused(&f, &a) && !paused(&f, &b));
    assert!(delivered(&f, &b));
    assert_eq!(cards(&f), ["budget_resumed", "budget_resumed"]);
}

#[tokio::test]
async fn paused_mates_skip_wake_due_and_wrap_up_turns() {
    use ttyl_api::channel::ChannelFrame;
    let f = fixture();
    let m = new(&f.core);
    f.core.wait_started(&m.id, Duration::from_secs(10));
    let (conn, _rx) = connect(&f.core, &m.id);
    // Give the session an answered message so wrap_up would normally ask for a wrap-up turn.
    let sent = f.core.send(to(&[&m.id], "work done")).unwrap();
    assert!(delivered(&f, &m.id));
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::Reply {
            req: 1,
            text: "done".into(),
            msg_id: Some(sent.deliveries[0].msg_id.clone()),
            options: vec![],
            speak: None,
        },
    );
    cap(&f, "mate", &m.id, Some(1.0));
    spend(&f, &m.id, 1.5, now_ms());
    assert!(paused(&f, &m.id));

    // wrap_up skips the LLM turn when paused and runs the After::Sleep action directly.
    f.core.wrap_up(&m.id, wrap_up::After::Sleep).unwrap();
    assert!(f.core.lock().live[&m.id].wrap_up.is_none());
    assert!(f.core.lock().live[&m.id].asleep.is_some());

    // Queue a new message while asleep and paused: neither send nor wake_due wakes it.
    f.core.send(to(&[&m.id], "still paused")).unwrap();
    assert!(f.core.lock().live[&m.id].asleep.is_some());
    f.core.wake_due();
    assert!(f.core.lock().live[&m.id].asleep.is_some());
}

#[tokio::test]
async fn queued_messages_on_a_budget_paused_mate_do_not_stall_or_block_sleep() {
    let f = fixture();
    let (id, mut rx) = mate(&f);
    cap(&f, "mate", &id, Some(1.0));
    spend(&f, &id, 1.5, now_ms());
    assert!(paused(&f, &id));

    // Queued message waits undelivered, does not flip status to Running, and
    // does not count as pending for sleep.
    f.core.send(to(&[&id], "queued while paused")).unwrap();
    assert!(!delivered(&f, &id));
    assert_eq!(f.core.get(&id).unwrap().status, Status::Waiting);
    assert!(!sleep::pending(&f.core.lock(), &id, now_ms()));

    // Aging past STALL_AFTER_MS must not flip to Stalled or send a nudge turn.
    f.core.age(&id, 11 * 60_000);
    f.core.tick();
    assert_eq!(f.core.get(&id).unwrap().status, Status::Waiting);
    assert!(f.core.lock().live[&id].nudged_at.is_none());
    assert!(rx.try_recv().is_err(), "no nudge frame sent while paused");

    // sleep_now puts the paused mate to sleep despite the undelivered message.
    f.core.sleep_now(&id);
    assert!(f.core.lock().live[&id].asleep.is_some());

    // Resuming the budget wakes the sleeping mate immediately.
    f.core.resume_budget(Some(&id), None).unwrap();
    assert!(!paused(&f, &id));
    assert!(f.core.lock().live[&id].asleep.is_none());
}

#[tokio::test]
async fn restart_preserves_budget_state_and_switch_due_skips_paused_mates() {
    let f = fixture();
    let (id, _rx) = mate(&f);
    let orig_session: String = f
        .core
        .lock()
        .db
        .query_row("SELECT session_id FROM mates WHERE id = ?1", [&id], |r| {
            r.get(0)
        })
        .unwrap();

    // Pause the mate on its own cap.
    cap(&f, "mate", &id, Some(1.0));
    let now = now_ms();
    spend(&f, &id, 1.5, now);
    assert!(paused(&f, &id));

    // Restart preserves the mate's budget hold and card.
    f.core.restart(&id).unwrap();
    f.core.wait_started(&id, Duration::from_secs(10));
    assert!(paused(&f, &id));
    assert_eq!(cards(&f), ["budget_paused"]);

    // Queue a message for a different session while paused: switch_due skips it.
    let other_session = "s_other_budget".to_string();
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "INSERT INTO sessions (id, mate_id, workspace, title, state, agent, created_at, updated_at)
                 VALUES (?1, ?2, 1, 'other', 'open', 'claude', ?3, ?3)",
                params![other_session, id, now],
            )
            .unwrap();
        inner
            .db
            .execute(
                "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
                 VALUES ('m_other', 999, ?1, 'user', 'chat', 'switch me', ?2, ?3)",
                params![id, now, other_session],
            )
            .unwrap();
    }
    f.core.switch_due(None);
    let current: String = f
        .core
        .lock()
        .db
        .query_row("SELECT session_id FROM mates WHERE id = ?1", [&id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(current, orig_session, "switch_due skipped paused mate");

    // Resuming lifts the hold and runs switch_due, moving to the waiting session.
    f.core.resume_budget(Some(&id), None).unwrap();
    f.core.wait_started(&id, Duration::from_secs(10));
    let current: String = f
        .core
        .lock()
        .db
        .query_row("SELECT session_id FROM mates WHERE id = ?1", [&id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(current, other_session);

    // Restart also preserves budget_resumed_day so further spend today doesn't re-pause.
    f.core.restart(&id).unwrap();
    f.core.wait_started(&id, Duration::from_secs(10));
    spend(&f, &id, 5.0, now);
    assert!(!paused(&f, &id));
}

#[tokio::test]
async fn crew_stage_routing_skips_budget_paused_mates_and_drains_on_unpause() {
    let f = fixture();
    crew_queue::team_on(&f);
    crew_queue::review_profile(&f);

    let sender = new(&f.core);
    f.core.wait_started(&sender.id, Duration::from_secs(10));
    let (sender_conn, _srx) = connect(&f.core, &sender.id);

    let r1 = f
        .core
        .create(CreateMate {
            name: Some("rev-1".into()),
            profile: Some("review".into()),
            workspace: Some(1),
            ..Default::default()
        })
        .unwrap();
    f.core.wait_started(&r1.id, Duration::from_secs(10));
    let (_c1, _rx1) = connect(&f.core, &r1.id);

    let r2 = f
        .core
        .create(CreateMate {
            name: Some("rev-2".into()),
            profile: Some("review".into()),
            workspace: Some(1),
            ..Default::default()
        })
        .unwrap();
    f.core.wait_started(&r2.id, Duration::from_secs(10));
    let (_c2, _rx2) = connect(&f.core, &r2.id);

    // Pause rev-1 on its per-mate cap; stage handoff must skip rev-1 and pick rev-2.
    cap(&f, "mate", &r1.id, Some(1.0));
    spend(&f, &r1.id, 1.5, now_ms());
    assert!(paused(&f, &r1.id));

    crew_queue::said(&f, &sender.id, sender_conn, "review", "task-1");
    assert_eq!(
        crew_queue::taken_by(&f, "task-1").as_deref(),
        Some(r2.id.as_str())
    );

    // Now rev-2 is busy and rev-1 is paused: a second task queues instead of going to rev-1.
    crew_queue::said(&f, &sender.id, sender_conn, "review", "task-2");
    assert_eq!(crew_queue::taken_by(&f, "task-2"), None);
    assert_eq!(crew_queue::queued(&f), vec!["task-2"]);

    // Resuming rev-1 drains the queue and delivers task-2 to rev-1.
    f.core.resume_budget(Some(&r1.id), None).unwrap();
    assert_eq!(
        crew_queue::taken_by(&f, "task-2").as_deref(),
        Some(r1.id.as_str())
    );
    assert!(crew_queue::queued(&f).is_empty());
}

#[tokio::test]
async fn turn_usage_pause_flushes_router_chat_and_unpause_revives_dead_mate() {
    use ttyl_api::channel::{ChannelFrame, TurnTokens};
    let f = fixture();
    let m = new(&f.core);
    f.core.wait_started(&m.id, Duration::from_secs(10));
    let (conn, _rx) = connect(&f.core, &m.id);
    cap(&f, "mate", &m.id, Some(1.0));

    // TurnUsage crossing the cap flushes router chat immediately (emitted = 1).
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::TurnUsage {
            req: 1,
            tokens: TurnTokens::default(),
            context: None,
            cache_ttl_ms: None,
            compaction: None,
            cost_usd: Some(1.5),
        },
    );
    assert!(paused(&f, &m.id));
    let emitted: i64 = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT emitted FROM router_chat WHERE state = 'budget_paused' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(emitted, 1, "budget_paused card emitted immediately");

    // Simulate a dead session with an undelivered message while paused.
    {
        let mut inner = f.core.lock();
        let l = inner.live.get_mut(&m.id).unwrap();
        l.channel = None;
        l.session_dead = Some(SESSION_ENDED.into());
    }
    f.core.send(to(&[&m.id], "revive me on unpause")).unwrap();
    assert_eq!(
        f.core.lock().live[&m.id].session_dead.as_deref(),
        Some(SESSION_ENDED)
    );

    // Raising the cap revives the dead mate immediately.
    cap(&f, "mate", &m.id, Some(5.0));
    assert!(!paused(&f, &m.id));
    assert!(f.core.lock().live[&m.id].session_dead.is_none());
}
