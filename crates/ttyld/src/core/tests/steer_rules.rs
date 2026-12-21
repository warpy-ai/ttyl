//! The Captain's rules inside the crew's bounds (docs/CREW-STEERING.md).

use super::bounds::{bounds, lines, put, settings, settle};
use super::crew_queue::free;
use super::*;
use ttyl_api::api::RouterMessageKind;
#[cfg(unix)]
use ttyl_api::api::{BudgetCap, RouterSteer};

/// Mate `id` takes `stage` of `run`.
fn claim(f: &Fixture, id: &str, run: &str, stage: &str) {
    let inner = f.core.lock();
    inner
        .db
        .execute(
            "UPDATE crew_claims SET state = 'completed', ended_at = 1
             WHERE mate_id = ?1 AND state = 'claimed'",
            [id],
        )
        .unwrap();
    inner
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                      lease_until, claimed_at, renewed_at, ended_at, from_id,
                                      from_label, task, handed_at)
             VALUES (?1, 1, ?2, ?3, ?3, ?4, 'claimed', 0, 0, ?5, 0, 0, 'm', 'M', 'Fix #77', 0)",
            params![new_id("cl"), run, stage, id, now_ms()],
        )
        .unwrap();
}

/// `run` is handed back into `stage`, which it was in before.
fn bounce(f: &Fixture, run: &str, stage: &str) {
    let inner = f.core.lock();
    inner
        .db
        .execute(
            "UPDATE crew_claims SET state = 'completed', ended_at = 1
             WHERE run = ?1 AND state = 'claimed'",
            [run],
        )
        .unwrap();
    crate::core::router_chat::note_event(
        &inner.db,
        1,
        "handoff",
        None,
        Some(run),
        &format!("to stage {stage} (#2 eng): fix it"),
    );
}

/// What the mate's box says, its system lines only.
fn box_lines(f: &Fixture, id: &str) -> Vec<String> {
    f.core
        .messages(id, None, 50)
        .unwrap()
        .into_iter()
        .filter(|m| m.role == Role::System)
        .map(|m| m.text)
        .collect()
}

#[tokio::test]
async fn a_bounce_raises_effort_one_step_and_never_past_the_bounds() {
    let f = fixture();
    let m = new(&f.core);
    settle(&f, &m.id, "", "high", PermissionMode::Ask);
    // An agent that takes no effort ignores the effort rules and bounds.
    let g = new(&f.core);
    settle(&f, &g.id, "gemini", "max", PermissionMode::Ask);
    let (conn, _rx) = connect(&f.core, &m.id);
    let (gconn, _grx) = connect(&f.core, &g.id);
    put(
        &f,
        Some(bounds(
            PermissionMode::Ask,
            "low",
            "xhigh",
            &["claude", "gemini"],
        )),
    )
    .unwrap();

    claim(&f, "other", "r_77", "implement");
    bounce(&f, "r_77", "implement");
    claim(&f, &m.id, "r_77", "implement");
    f.core.send(to(&[&m.id], "fix it")).unwrap();
    assert_eq!(settings(&f, &m.id).1.as_deref(), Some("xhigh"));
    let steer = lines(&f, RouterMessageKind::Steer);
    assert_eq!(steer.len(), 1);
    assert!(
        steer[0].text.contains("bounced back once"),
        "{}",
        steer[0].text
    );
    assert_eq!(steer[0].run.as_deref(), Some("r_77"));
    assert!(box_lines(&f, &m.id)
        .contains(&"Captain raised effort High → XHigh · bounced once".to_owned()));

    // Back again: already at the top of the bounds, so it stays.
    free(&f, &m.id, conn);
    bounce(&f, "r_77", "implement");
    claim(&f, &m.id, "r_77", "implement");
    f.core.send(to(&[&m.id], "fix it again")).unwrap();
    assert_eq!(settings(&f, &m.id).1.as_deref(), Some("xhigh"));
    assert_eq!(lines(&f, RouterMessageKind::Steer).len(), 1);

    bounce(&f, "r_77", "implement");
    claim(&f, &g.id, "r_77", "implement");
    f.core.send(to(&[&g.id], "your turn")).unwrap();
    assert_eq!(settings(&f, &g.id).1.as_deref(), Some("max"));
    assert_eq!(lines(&f, RouterMessageKind::Steer).len(), 1);
    let _ = gconn;
}

#[cfg(unix)]
#[tokio::test]
async fn a_capped_mate_moves_to_another_agent_and_back_when_the_budget_resets() {
    let f = super::bounds::with_agents(&["claude", "codex"]);
    let m = new(&f.core);
    settle(&f, &m.id, "opus", "high", PermissionMode::Ask);
    let (_conn, _rx) = connect(&f.core, &m.id);
    put(
        &f,
        Some(bounds(
            PermissionMode::Ask,
            "low",
            "max",
            &["claude", "codex"],
        )),
    )
    .unwrap();
    f.core
        .put_budget(BudgetCap {
            scope: "mate".into(),
            key: m.id.clone(),
            budget_usd: Some(1.0),
        })
        .unwrap();
    let day = 86_400_000;
    let at = 20_000 * day + 5;
    {
        let mut inner = f.core.lock();
        f.core.record_spend(&mut inner, &m.id, 2.0, at);
        // Moved, not held.
        assert!(inner.live[&m.id].budget_paused.is_none());
    }
    assert_eq!(settings(&f, &m.id).0.as_deref(), Some("codex"));
    let steer = lines(&f, RouterMessageKind::Steer);
    assert_eq!(steer.len(), 1);
    let RouterSteer {
        field,
        from,
        to,
        timer,
        until,
    } = steer[0].steer.clone().unwrap();
    assert_eq!(
        (field.as_str(), from.as_str(), to.as_str(), timer, until),
        ("model", "opus", "codex", true, Some(20_001 * day))
    );

    // Not yet.
    f.core.tick_steer_timers(20_001 * day - 1);
    assert_eq!(settings(&f, &m.id).0.as_deref(), Some("codex"));
    f.core.tick_steer_timers(20_001 * day);
    assert_eq!(settings(&f, &m.id).0.as_deref(), Some("opus"));
    let steer = lines(&f, RouterMessageKind::Steer);
    assert_eq!(steer.len(), 2);
    // The first line's timer ran out; the second says why it went back.
    assert!(!steer[0].steer.as_ref().unwrap().timer);
    assert_eq!(steer[1].text, "Its daily budget reset, so it goes back.");
    assert_eq!(steer[1].to_label.as_deref(), Some("Opus · High"));
    assert!(!f.core.get(&m.id).unwrap().steer.pinned);
}

#[tokio::test]
async fn auto_outside_the_bounds_asks_and_allowing_it_lasts_for_the_run() {
    let f = fixture();
    let m = new(&f.core);
    settle(&f, &m.id, "", "high", PermissionMode::Auto);
    let (conn, _rx) = connect(&f.core, &m.id);
    put(
        &f,
        Some(bounds(
            PermissionMode::AcceptEdits,
            "low",
            "max",
            &["claude"],
        )),
    )
    .unwrap();
    claim(&f, &m.id, "r_1", "implement");
    f.core.send(to(&[&m.id], "build it")).unwrap();
    assert_eq!(settings(&f, &m.id).2, PermissionMode::AcceptEdits);
    let ask = lines(&f, RouterMessageKind::Ask).pop().unwrap();
    assert_eq!(ask.mate_id.as_deref(), Some(m.id.as_str()));
    assert_eq!(ask.state.as_deref(), Some("open"));
    let tag = ask.run_tag.clone().unwrap();
    assert_eq!(ask.options, [format!("Allow for {tag}"), "Not now".into()]);
    let raw = ask.steer.clone().unwrap();
    assert_eq!(
        (raw.field.as_str(), raw.from.as_str(), raw.to.as_str()),
        ("permission_mode", "accept_edits", "auto")
    );

    let asked_before = f.core.messages(&m.id, None, 50).unwrap().len();
    f.core.answer_ask(1, &ask.id, &ask.options[0]).unwrap();
    assert_eq!(settings(&f, &m.id).2, PermissionMode::Auto);
    assert_eq!(
        lines(&f, RouterMessageKind::Ask)
            .pop()
            .unwrap()
            .state
            .as_deref(),
        Some("answered")
    );
    // The answer is for the Captain: the mate's session isn't told.
    let said: Vec<_> = f
        .core
        .messages(&m.id, None, 50)
        .unwrap()
        .into_iter()
        .skip(asked_before)
        .filter(|m| m.role == Role::User)
        .collect();
    assert!(said.is_empty(), "{said:?}");

    // Its next turn in the same run keeps Auto.
    free(&f, &m.id, conn);
    f.core.send(to(&[&m.id], "and the tests")).unwrap();
    assert_eq!(settings(&f, &m.id).2, PermissionMode::Auto);

    // The run ended: back inside the bounds, and no new ask.
    free(&f, &m.id, conn);
    claim(&f, &m.id, "r_2", "implement");
    f.core.send(to(&[&m.id], "next one")).unwrap();
    assert_eq!(settings(&f, &m.id).2, PermissionMode::AcceptEdits);
    assert_eq!(lines(&f, RouterMessageKind::Ask).len(), 1);
}

#[tokio::test]
async fn not_now_leaves_the_mate_inside_the_bounds() {
    let f = fixture();
    let m = new(&f.core);
    settle(&f, &m.id, "", "high", PermissionMode::Auto);
    let (_conn, _rx) = connect(&f.core, &m.id);
    put(
        &f,
        Some(bounds(PermissionMode::Ask, "low", "max", &["claude"])),
    )
    .unwrap();
    claim(&f, &m.id, "r_1", "implement");
    f.core.send(to(&[&m.id], "build it")).unwrap();
    let ask = lines(&f, RouterMessageKind::Ask).pop().unwrap();
    f.core.answer_ask(1, &ask.id, "Not now").unwrap();
    assert_eq!(settings(&f, &m.id).2, PermissionMode::Ask);
    assert!(!crate::core::steer_rules::auto_allowed(
        &f.core.lock().db,
        &m.id,
        "r_1"
    ));
}

#[tokio::test]
async fn undoing_a_captain_change_puts_it_back_and_pins_the_mate() {
    let f = fixture();
    let m = new(&f.core);
    settle(&f, &m.id, "", "max", PermissionMode::Ask);
    let (conn, _rx) = connect(&f.core, &m.id);
    put(
        &f,
        Some(bounds(PermissionMode::Ask, "low", "high", &["claude"])),
    )
    .unwrap();
    f.core.send(to(&[&m.id], "go")).unwrap();
    assert_eq!(settings(&f, &m.id).1.as_deref(), Some("high"));
    let line = lines(&f, RouterMessageKind::Steer).pop().unwrap();

    let undone = f.core.undo_steer(1, &line.id).unwrap();
    assert_eq!(undone.id, line.id);
    assert_eq!(undone.state.as_deref(), Some("undone"));
    let v = f.core.get(&m.id).unwrap();
    assert_eq!(v.effort.as_deref(), Some("max"));
    assert_eq!((v.steer.by.as_str(), v.steer.pinned), ("owner", true));
    assert!(matches!(
        f.core.undo_steer(1, &line.id),
        Err(CoreError::Conflict(_))
    ));
    assert!(matches!(
        f.core.undo_steer(1, "rc_nope"),
        Err(CoreError::NotFound(_))
    ));
    // Pinned: the Captain doesn't do it again.
    free(&f, &m.id, conn);
    f.core.send(to(&[&m.id], "again")).unwrap();
    assert_eq!(settings(&f, &m.id).1.as_deref(), Some("max"));
    assert_eq!(lines(&f, RouterMessageKind::Steer).len(), 1);
}

#[tokio::test]
async fn an_easy_stage_starts_low_and_its_effort_comes_back_after() {
    let f = fixture();
    let m = new(&f.core);
    settle(&f, &m.id, "", "high", PermissionMode::Ask);
    let (conn, _rx) = connect(&f.core, &m.id);
    let mut b = bounds(PermissionMode::Ask, "low", "max", &["claude"]);
    b.rules.lower_on_easy = true;
    b.rules.raise_on_bounce = false;
    put(&f, Some(b)).unwrap();
    claim(&f, &m.id, "r_1", "triage");
    f.core.send(to(&[&m.id], "sort this")).unwrap();
    assert_eq!(settings(&f, &m.id).1.as_deref(), Some("low"));
    let lowered = lines(&f, RouterMessageKind::Steer).pop().unwrap();
    assert!(lowered.steer.unwrap().timer);

    free(&f, &m.id, conn);
    claim(&f, &m.id, "r_1", "implement");
    f.core.send(to(&[&m.id], "now build it")).unwrap();
    assert_eq!(settings(&f, &m.id).1.as_deref(), Some("high"));
    let steer = lines(&f, RouterMessageKind::Steer);
    assert_eq!(steer.len(), 2);
    assert!(!steer[0].steer.as_ref().unwrap().timer);
}
