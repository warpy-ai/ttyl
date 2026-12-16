//! Crew map 2 (#783): map mode, pinned lines and scan triggers.

use super::crew_queue::team_on;
use super::*;
use ttyl_api::api::{
    ApplyCrewMap, MapMode, MapProposalAnswer, PutCrewMapSettings, RouterMessageKind,
};

/// Workspace 1 with crew on, one repo with an `app/` folder, and a planner
/// and an app mate, so a scan drafts `triage` and `app` stages.
fn scanned() -> Fixture {
    let f = fixture();
    team_on(&f);
    let repo = f._dir.path().join("repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    std::fs::create_dir_all(repo.join("app")).unwrap();
    named(&f.core, "lead", None);
    named(&f.core, "desktop-ui", None);
    let inner = f.core.lock();
    inner
        .db
        .execute(
            "UPDATE workspaces SET dirs = ?1 WHERE n = 1",
            [serde_json::to_string(&[repo.to_string_lossy()]).unwrap()],
        )
        .unwrap();
    inner
        .db
        .execute(
            "UPDATE mates SET role = 'the React and Tauri app' WHERE name = 'desktop-ui'",
            [],
        )
        .unwrap();
    drop(inner);
    f
}

fn mode(f: &Fixture, m: MapMode) {
    f.core
        .put_crew_map_settings(
            1,
            PutCrewMapSettings {
                mode: Some(m),
                unpin: vec![],
            },
        )
        .unwrap();
}

/// The map cards in the router chat, oldest first, as `(state, id)`.
fn cards(f: &Fixture) -> Vec<(String, String)> {
    f.core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .filter(|m| m.kind == RouterMessageKind::Status)
        .filter_map(|m| Some((m.state.filter(|s| s.starts_with("map_"))?, m.id)))
        .collect()
}

#[test]
fn the_mode_defaults_to_propose_and_is_kept() {
    let f = scanned();
    assert_eq!(f.core.crew_map_settings(1).unwrap().mode, MapMode::Propose);
    mode(&f, MapMode::Auto);
    assert_eq!(f.core.crew_map_settings(1).unwrap().mode, MapMode::Auto);
    mode(&f, MapMode::Manual);
    assert_eq!(f.core.crew_map_settings(1).unwrap().mode, MapMode::Manual);
}

#[test]
fn a_draft_names_its_stages_and_reasons_and_saves_nothing() {
    let f = scanned();
    let d = f.core.draft_crew_map(1).unwrap();
    assert!(d.changed && d.valid, "{d:?}");
    assert!(d
        .stages
        .iter()
        .any(|s| s.stage == "app" && s.role == "desktop-ui"));
    assert!(d.reasons.iter().any(|r| r.stage == "app"));
    assert!(!f.core.crew_map_file(1).unwrap().stored);
}

#[test]
fn propose_posts_one_card_and_accepting_it_saves_the_map_without_pins() {
    let f = scanned();
    let r = f.core.rescan_crew_map(1).unwrap();
    assert_eq!(r.outcome, "proposed");
    // The same draft is not posted twice.
    assert_eq!(f.core.rescan_crew_map(1).unwrap().card, r.card);
    let open = cards(&f);
    assert_eq!(open.len(), 1);
    assert_eq!(open[0].0, "map_proposal");
    assert!(!f.core.crew_map_file(1).unwrap().stored);

    let id = r.card.unwrap();
    let done = f
        .core
        .answer_map_proposal(1, &id, MapProposalAnswer::Accept)
        .unwrap();
    assert_eq!(done.state, "accepted");
    let file = f.core.crew_map_file(1).unwrap();
    assert!(file.stored && file.error.is_none());
    assert!(file.stages.iter().any(|s| s.stage == "app"));
    assert!(f.core.crew_map_settings(1).unwrap().pins.is_empty());
    assert_eq!(cards(&f)[0].0, "map_accepted");
    // Answered once.
    assert!(f
        .core
        .answer_map_proposal(1, &id, MapProposalAnswer::Accept)
        .is_err());
    // The map now fits the workspace.
    assert_eq!(f.core.rescan_crew_map(1).unwrap().outcome, "unchanged");
}

#[test]
fn not_now_keeps_the_map_and_a_newer_scan_replaces_an_open_card() {
    let f = scanned();
    let first = f.core.rescan_crew_map(1).unwrap().card.unwrap();
    let done = f
        .core
        .answer_map_proposal(1, &first, MapProposalAnswer::NotNow)
        .unwrap();
    assert_eq!(done.state, "declined");
    assert!(!f.core.crew_map_file(1).unwrap().stored);

    let second = f.core.rescan_crew_map(1).unwrap().card.unwrap();
    named(&f.core, "ios", None);
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "UPDATE mates SET role = 'the iPhone app' WHERE name = 'ios'",
                [],
            )
            .unwrap();
    }
    std::fs::create_dir_all(f._dir.path().join("repo/ios")).unwrap();
    let third = f.core.rescan_crew_map(1).unwrap().card.unwrap();
    assert_ne!(second, third);
    let states: Vec<String> = cards(&f).into_iter().map(|c| c.0).collect();
    assert_eq!(states, ["map_declined", "map_superseded", "map_proposal"]);
}

#[test]
fn edit_hands_back_the_proposal_and_pins_only_what_the_owner_changed() {
    let f = scanned();
    let card = f.core.rescan_crew_map(1).unwrap().card.unwrap();
    let edit = f
        .core
        .answer_map_proposal(1, &card, MapProposalAnswer::Edit)
        .unwrap();
    assert_eq!(edit.state, "edited");
    assert!(!edit.map.stored);
    // The owner changes one line of the proposal and saves it against it.
    let text = edit
        .map
        .text
        .replacen("a spec, or an answer", "a short spec", 1);
    assert_ne!(text, edit.map.text);
    f.core.save_crew_map_from(1, &text, Some(&card)).unwrap();
    let pins = f.core.crew_map_settings(1).unwrap().pins;
    assert_eq!(
        pins.iter().map(|p| p.key.as_str()).collect::<Vec<_>>(),
        ["triage.out"]
    );
    assert_eq!(pins[0].line, "out: a short spec");
}

#[test]
fn settings_carry_the_open_proposal_and_whether_undo_is_there() {
    let f = scanned();
    let s = f.core.crew_map_settings(1).unwrap();
    assert!(s.proposal.is_none() && !s.can_undo);

    let card = f.core.rescan_crew_map(1).unwrap().card.unwrap();
    let p = f.core.crew_map_settings(1).unwrap().proposal.unwrap();
    assert_eq!(p.card, card);
    assert!(p.text.contains("app:"));

    // An owner's save against the card, without answering it first, settles it.
    let text = p.text.replacen("a spec, or an answer", "a short spec", 1);
    f.core.save_crew_map_from(1, &text, Some(&card)).unwrap();
    assert!(f.core.crew_map_settings(1).unwrap().proposal.is_none());

    // Auto: the change can be undone, once.
    let g = scanned();
    mode(&g, MapMode::Auto);
    g.core.rescan_crew_map(1).unwrap();
    assert!(g.core.crew_map_settings(1).unwrap().can_undo);
    g.core.undo_crew_map(1).unwrap();
    assert!(!g.core.crew_map_settings(1).unwrap().can_undo);
}

#[test]
fn auto_applies_posts_one_undoable_line_and_undo_restores_the_default() {
    let f = scanned();
    mode(&f, MapMode::Auto);
    let r = f.core.rescan_crew_map(1).unwrap();
    assert_eq!(r.outcome, "applied");
    assert!(f.core.crew_map_file(1).unwrap().stored);
    assert_eq!(cards(&f), [("map_applied".to_string(), r.card.unwrap())]);

    f.core.undo_crew_map(1).unwrap();
    assert!(!f.core.crew_map_file(1).unwrap().stored);
    assert_eq!(cards(&f)[0].0, "map_undone");
    assert!(matches!(
        f.core.undo_crew_map(1),
        Err(CoreError::Conflict(_))
    ));
}

#[test]
fn a_hand_edit_is_pinned_and_a_scan_keeps_it() {
    let f = scanned();
    f.core.apply_crew_map(1, ApplyCrewMap::default()).unwrap();
    assert!(f.core.crew_map_settings(1).unwrap().pins.is_empty());

    // The owner rewrites the triage output in the editor.
    let text = f.core.crew_map_file(1).unwrap().text.replacen(
        "out: a spec, or an answer",
        "out: a one-line plan",
        1,
    );
    f.core.save_crew_map(1, &text).unwrap();
    let pins = f.core.crew_map_settings(1).unwrap().pins;
    assert_eq!(pins.len(), 1);
    assert_eq!(
        (pins[0].key.as_str(), pins[0].stage.as_str()),
        ("triage.out", "triage")
    );

    // A new mate and area changes the draft, but not that line.
    named(&f.core, "ios", None);
    f.core
        .lock()
        .db
        .execute(
            "UPDATE mates SET role = 'the iPhone app' WHERE name = 'ios'",
            [],
        )
        .unwrap();
    std::fs::create_dir_all(f._dir.path().join("repo/ios")).unwrap();
    let d = f.core.draft_crew_map(1).unwrap();
    assert!(d.changed && d.valid, "{d:?}");
    assert!(d.text.contains("out: a one-line plan"), "{}", d.text);
    assert!(d.stages.iter().any(|s| s.stage == "ios"));
    assert_eq!(d.pinned.len(), 1);

    // Letting go of the pin lets the scan have the line back.
    f.core
        .put_crew_map_settings(
            1,
            PutCrewMapSettings {
                mode: None,
                unpin: vec!["triage.out".into()],
            },
        )
        .unwrap();
    let d = f.core.draft_crew_map(1).unwrap();
    assert!(d.text.contains("out: a spec, or an answer"));
    assert!(d.pinned.is_empty());
}

#[test]
fn an_invalid_draft_is_never_applied_even_in_auto() {
    let f = scanned();
    f.core.apply_crew_map(1, ApplyCrewMap::default()).unwrap();
    // The owner pins a role, then the mate that had it goes away.
    named(&f.core, "builder", None);
    let text =
        f.core
            .crew_map_file(1)
            .unwrap()
            .text
            .replacen("role: desktop-ui", "role: builder", 1);
    f.core.save_crew_map(1, &text).unwrap();
    let before = f.core.crew_map_file(1).unwrap().text;
    {
        let inner = f.core.lock();
        inner.db.pragma_update(None, "foreign_keys", "OFF").unwrap();
        inner
            .db
            .execute("DELETE FROM mates WHERE name = 'builder'", [])
            .unwrap();
    }
    mode(&f, MapMode::Auto);
    let r = f.core.rescan_crew_map(1).unwrap();
    assert_eq!(r.outcome, "invalid");
    assert_eq!(f.core.crew_map_file(1).unwrap().text, before);
    let c = cards(&f);
    assert_eq!(c.last().unwrap().0, "map_invalid");
    let msg = f
        .core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .find(|m| m.state.as_deref() == Some("map_invalid"))
        .unwrap();
    assert!(msg.text.contains("builder"), "{}", msg.text);
}

fn age_pending(f: &Fixture) {
    f.core
        .lock()
        .db
        .execute("UPDATE workspaces SET map_fp_at = 0 WHERE n = 1", [])
        .unwrap();
}

#[test]
fn a_workspace_on_the_default_map_is_scanned_once_after_the_change_settles() {
    let f = scanned();
    let now = now_ms();
    // First sight: noted, then scanned when it has settled.
    f.core.tick_crew_maps(now);
    assert!(cards(&f).is_empty());
    age_pending(&f);
    f.core.tick_crew_maps(now);
    assert_eq!(cards(&f).len(), 1);
    assert_eq!(cards(&f)[0].0, "map_proposal");
    // Nothing changed since: no second scan.
    f.core.tick_crew_maps(now);
    age_pending(&f);
    f.core.tick_crew_maps(now);
    assert_eq!(cards(&f).len(), 1);

    // A mate is renamed: scanned again.
    f.core
        .lock()
        .db
        .execute(
            "UPDATE mates SET name = 'app-ui' WHERE name = 'desktop-ui'",
            [],
        )
        .unwrap();
    f.core.tick_crew_maps(now);
    age_pending(&f);
    f.core.tick_crew_maps(now);
    let states: Vec<String> = cards(&f).into_iter().map(|c| c.0).collect();
    assert_eq!(states, ["map_superseded", "map_proposal"]);
}

#[test]
fn manual_never_scans_by_itself_and_a_map_written_by_hand_is_not_scanned_over() {
    let f = scanned();
    mode(&f, MapMode::Manual);
    let now = now_ms();
    f.core.tick_crew_maps(now);
    age_pending(&f);
    f.core.tick_crew_maps(now);
    assert!(cards(&f).is_empty());
    // A rescan the owner asks for still works.
    assert_eq!(f.core.rescan_crew_map(1).unwrap().outcome, "proposed");

    // A hand-written map: on first sight its edits are pinned, not scanned over.
    let g = scanned();
    let hand = crate::core::crew::DEFAULT_MAP.replacen("role: eng", "role: lead", 1);
    g.core.save_crew_map_raw(1, &hand).unwrap();
    g.core.tick_crew_maps(now);
    age_pending(&g);
    g.core.tick_crew_maps(now);
    assert!(cards(&g).is_empty());
    let pins = g.core.crew_map_settings(1).unwrap().pins;
    assert_eq!(pins.len(), 1);
    assert_eq!(pins[0].key, "implement.role");
}

#[cfg(unix)]
#[tokio::test]
async fn the_router_rescans_when_asked_to_map_the_workspace_again() {
    let f = scanned();
    let chat = f
        .core
        .router_say(1, "please map this workspace again")
        .await
        .unwrap();
    assert!(chat.messages.iter().any(|m| m.role == "owner"));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.state.as_deref() == Some("map_proposal")));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.role == "router" && m.text.contains("posted a card")));
}

fn file_text(f: &Fixture) -> String {
    std::fs::read_to_string(crate::core::crew::map_path(&f.core.lock().data_dir, 1))
        .unwrap_or_default()
}

#[test]
fn accepting_a_stale_proposal_cannot_undo_a_later_hand_edit() {
    let f = scanned();
    let id = f.core.rescan_crew_map(1).unwrap().card.unwrap();
    let edited =
        crate::core::crew::DEFAULT_MAP.replacen("when: the spec is ready", "when: tiny", 1);
    f.core.save_crew_map(1, &edited).unwrap();
    // The card was superseded by the owner's save.
    assert_eq!(cards(&f)[0].0, "map_superseded");
    assert!(f
        .core
        .answer_map_proposal(1, &id, MapProposalAnswer::Accept)
        .is_err());
    assert!(file_text(&f).contains("when: tiny"));
}

#[test]
fn undo_is_gone_once_anything_else_wrote_the_map() {
    let f = scanned();
    mode(&f, MapMode::Auto);
    assert_eq!(f.core.rescan_crew_map(1).unwrap().outcome, "applied");
    let cur = file_text(&f);
    f.core
        .save_crew_map(
            1,
            &cur.replacen("out: a spec, or an answer", "out: a spec", 1),
        )
        .unwrap();
    assert!(matches!(
        f.core.undo_crew_map(1),
        Err(CoreError::Conflict(_))
    ));
    assert!(file_text(&f).contains("out: a spec\n"));
    assert_eq!(cards(&f)[0].0, "map_kept");
}

#[test]
fn a_pin_the_scan_cannot_fit_is_named_not_fatal() {
    let f = scanned();
    f.core.apply_crew_map(1, ApplyCrewMap::default()).unwrap();
    // The owner pins a line in a stage a later scan no longer drafts.
    let text = f.core.crew_map_file(1).unwrap().text;
    let with_extra = format!(
        "{}  extra:\n    role: lead\n    to:\n      - stage: end\n",
        text.replacen(
            "      - stage: end\n        when: the answer",
            "      - stage: extra\n        when: odd\n      - stage: end\n        when: the answer",
            1
        )
    );
    f.core.save_crew_map(1, &with_extra).unwrap();
    assert!(!f.core.crew_map_settings(1).unwrap().pins.is_empty());
    let d = f.core.draft_crew_map(1).unwrap();
    assert!(d.valid, "{d:?}");
    assert!(!d.dropped.is_empty(), "{d:?}");
    let r = f.core.rescan_crew_map(1).unwrap();
    assert_ne!(r.outcome, "invalid");
}
