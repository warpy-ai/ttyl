//! The crew's bounds and the clamp at a mate's next turn
//! (docs/CREW-STEERING.md).

use super::crew_queue::free;
#[cfg(unix)]
use super::crew_queue::team_on;
#[cfg(unix)]
use super::router::{answering, routed_fixture};
use super::*;
use crate::core::bounds::nearest_model;
#[cfg(unix)]
use ttyl_api::api::BoundsAnswer;
use ttyl_api::api::{
    AgentView, Bounds, BoundsRules, ModelView, PutCrewBounds, RouterChatMessage, RouterMessageKind,
};

pub(super) fn bounds(max_mode: PermissionMode, lo: &str, hi: &str, models: &[&str]) -> Bounds {
    Bounds {
        max_mode,
        effort_min: lo.into(),
        effort_max: hi.into(),
        models: models.iter().map(|m| m.to_string()).collect(),
        rules: BoundsRules::default(),
        set_at: 0,
    }
}

pub(super) fn put(f: &Fixture, b: Option<Bounds>) -> Result<ttyl_api::api::CrewBounds> {
    f.core.put_crew_bounds(1, PutCrewBounds { bounds: b })
}

/// Sets a mate's settings as the Captain last left them: unpinned.
pub(super) fn settle(f: &Fixture, id: &str, model: &str, effort: &str, mode: PermissionMode) {
    f.core
        .patch(
            id,
            PatchMate {
                model: Some(model.into()),
                effort: Some(effort.into()),
                permission_mode: Some(mode),
                pinned: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
}

pub(super) fn lines(f: &Fixture, kind: RouterMessageKind) -> Vec<RouterChatMessage> {
    f.core.flush_router_chat();
    f.core
        .router_chat(1)
        .unwrap()
        .messages
        .into_iter()
        .filter(|m| m.kind == kind)
        .collect()
}

/// A fixture whose Mac has only these agents, each a stub command.
#[cfg(unix)]
pub(super) fn with_agents(ids: &[&str]) -> Fixture {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    for id in ids {
        let command = crate::agents::by_id(id).unwrap().command;
        let path = bin.join(command);
        std::fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let data_dir = dir.path().join("data");
    let catalog = crate::agents::Catalog::new(
        &data_dir,
        vec![bin.clone()],
        bin.join("claude").to_string_lossy().into_owned(),
        false,
        Vec::new(),
    );
    let core = Core::new_with_agents(
        Config {
            data_dir,
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(crate::engine::ManualEngine),
        crate::db::open_memory().unwrap(),
        catalog,
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    core.set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
    Fixture { core, _dir: dir }
}

pub(super) fn settings(f: &Fixture, id: &str) -> (Option<String>, Option<String>, PermissionMode) {
    let m = f.core.get(id).unwrap();
    (m.model, m.effort, m.permission_mode)
}

#[tokio::test]
async fn new_bounds_move_a_mate_at_its_next_turn_and_not_before() {
    let f = fixture();
    let m = new(&f.core);
    settle(&f, &m.id, "", "max", PermissionMode::AcceptEdits);
    let (conn, mut rx) = connect(&f.core, &m.id);
    // Mid-turn.
    f.core.send(to(&[&m.id], "build it")).unwrap();
    events(&mut rx);

    let set = put(
        &f,
        Some(bounds(PermissionMode::Ask, "low", "xhigh", &["claude"])),
    )
    .unwrap();
    assert!(set.can_undo);
    assert!(set.bounds.unwrap().set_at > 0);
    let set_line = lines(&f, RouterMessageKind::Bounds);
    assert_eq!(set_line.len(), 1);
    assert_eq!(set_line[0].state.as_deref(), Some("set"));
    assert!(set_line[0].bounds.is_some());
    // The Captain says who moves and why.
    let note = lines(&f, RouterMessageKind::Status).pop().unwrap().text;
    assert!(note.contains("was on Max, so it drops to XHigh"), "{note}");
    assert!(
        note.contains("was on Accept edits, so it drops to Ask first"),
        "{note}"
    );

    // Nothing moves mid-turn, even with more sent to it.
    f.core.send(to(&[&m.id], "and the docs")).unwrap();
    assert_eq!(
        settings(&f, &m.id),
        (None, Some("max".into()), PermissionMode::AcceptEdits)
    );
    assert!(lines(&f, RouterMessageKind::Steer).is_empty());

    free(&f, &m.id, conn);
    while rx.try_recv().is_ok() {}
    f.core.send(to(&[&m.id], "next")).unwrap();
    assert_eq!(
        settings(&f, &m.id),
        (None, Some("xhigh".into()), PermissionMode::Ask)
    );
    let v = f.core.get(&m.id).unwrap();
    assert_eq!(v.steer.by, "captain");
    assert!(!v.steer.pinned);
    // The worker has the new settings before the message that starts the turn.
    let mut order = Vec::new();
    while let Ok(frame) = rx.try_recv() {
        match frame {
            DaemonFrame::Settings { effort, .. } => order.push(format!("settings {effort:?}")),
            DaemonFrame::Event { content, .. } => order.push(content),
            _ => {}
        }
    }
    assert_eq!(order.last().map(String::as_str), Some("next"));
    assert!(
        order.contains(&"settings Some(\"xhigh\")".to_owned()),
        "{order:?}"
    );
    let steer = lines(&f, RouterMessageKind::Steer);
    let said: Vec<_> = steer
        .iter()
        .map(|l| {
            (
                l.from_label.clone().unwrap(),
                l.to_label.clone().unwrap(),
                l.state.clone().unwrap(),
                l.mate_id.clone().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        said,
        [
            (
                "Accept edits".into(),
                "Ask first".into(),
                "done".into(),
                m.id.clone()
            ),
            ("Max".into(), "XHigh".into(), "done".into(), m.id.clone()),
        ]
    );
    let raw = steer[1].steer.clone().unwrap();
    assert_eq!(
        (raw.field.as_str(), raw.from.as_str(), raw.to.as_str()),
        ("effort", "max", "xhigh")
    );

    // Inside the bounds now: the next turn changes nothing.
    free(&f, &m.id, conn);
    f.core.send(to(&[&m.id], "again")).unwrap();
    assert_eq!(lines(&f, RouterMessageKind::Steer).len(), 2);
}

#[tokio::test]
async fn a_pinned_mate_is_never_moved() {
    let f = fixture();
    let m = new(&f.core);
    // The owner's own pick pins it.
    f.core
        .patch(
            &m.id,
            PatchMate {
                effort: Some("max".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let (_conn, _rx) = connect(&f.core, &m.id);
    put(
        &f,
        Some(bounds(PermissionMode::Ask, "low", "high", &["claude"])),
    )
    .unwrap();
    let note = lines(&f, RouterMessageKind::Status).pop().unwrap().text;
    assert!(note.contains("is pinned, so it stays on"), "{note}");
    f.core.send(to(&[&m.id], "go")).unwrap();
    assert_eq!(f.core.get(&m.id).unwrap().effort.as_deref(), Some("max"));
    assert!(lines(&f, RouterMessageKind::Steer).is_empty());
}

#[tokio::test]
async fn bounds_move_only_their_own_workspace() {
    let f = fixture();
    let m = new(&f.core);
    settle(&f, &m.id, "", "max", PermissionMode::Ask);
    let (_conn, _rx) = connect(&f.core, &m.id);
    f.core
        .put_crew_bounds(
            2,
            PutCrewBounds {
                bounds: Some(bounds(PermissionMode::Plan, "low", "low", &["claude"])),
            },
        )
        .unwrap();
    f.core.send(to(&[&m.id], "go")).unwrap();
    assert_eq!(f.core.get(&m.id).unwrap().effort.as_deref(), Some("max"));
}

#[tokio::test]
async fn undo_puts_the_previous_bounds_back() {
    let f = fixture();
    let first = bounds(PermissionMode::AcceptEdits, "low", "xhigh", &["claude"]);
    let second = bounds(PermissionMode::Plan, "low", "medium", &["claude", "codex"]);
    put(&f, Some(first.clone())).unwrap();
    put(&f, Some(second)).unwrap();

    let back = f.core.undo_crew_bounds(1).unwrap();
    let mut restored = back.bounds.unwrap();
    assert!(restored.set_at > 0);
    restored.set_at = 0;
    assert_eq!(restored, first);
    assert!(!back.can_undo);
    let said = lines(&f, RouterMessageKind::Bounds);
    let states: Vec<_> = said.iter().map(|l| l.state.clone().unwrap()).collect();
    // The second set is undone, and the undo says what came back.
    assert_eq!(states, ["set", "undone", "undone"]);
    assert_eq!(
        said[2].bounds.as_ref().unwrap().max_mode,
        PermissionMode::AcceptEdits
    );
    assert!(matches!(
        f.core.undo_crew_bounds(1),
        Err(CoreError::Conflict(_))
    ));

    // Undoing the first set clears them again.
    let f = fixture();
    put(&f, Some(first)).unwrap();
    let back = f.core.undo_crew_bounds(1).unwrap();
    assert_eq!(back.bounds, None);
    assert_eq!(lines(&f, RouterMessageKind::Bounds)[1].bounds, None);
}

#[tokio::test]
async fn bounds_that_dont_hold_are_refused() {
    let f = fixture();
    let bad = |b: Bounds| matches!(put(&f, Some(b)), Err(CoreError::BadRequest(_)));
    assert!(bad(bounds(
        PermissionMode::Ask,
        "xhigh",
        "low",
        &["claude"]
    )));
    assert!(bad(bounds(
        PermissionMode::Ask,
        "low",
        "turbo",
        &["claude"]
    )));
    assert!(bad(bounds(PermissionMode::Auto, "low", "max", &["claude"])));
    assert!(bad(bounds(PermissionMode::Ask, "low", "max", &[])));
    assert!(bad(bounds(
        PermissionMode::Ask,
        "low",
        "max",
        &["Not a model!"]
    )));
    assert_eq!(f.core.crew_bounds(1).unwrap().bounds, None);
    assert!(lines(&f, RouterMessageKind::Bounds).is_empty());
    // Auto is fine when the Captain needn't ask first.
    let mut auto = bounds(
        PermissionMode::Auto,
        "low",
        "max",
        &["claude", "codex/gpt-5.5"],
    );
    auto.rules.ask_before_auto = false;
    assert!(put(&f, Some(auto)).is_ok());
}

fn agent(id: &str, installed: bool, models: &[(&str, Option<(u8, u8)>)]) -> AgentView {
    AgentView {
        catalog: Default::default(),
        id: id.into(),
        label: id.into(),
        maker: String::new(),
        installed,
        effort: true,
        models: models
            .iter()
            .map(|(m, meters)| ModelView {
                id: Some(m.to_string()),
                label: m.to_string(),
                hint: String::new(),
                intelligence: meters.map(|(i, _)| i),
                speed: meters.map(|(_, s)| s),
            })
            .collect(),
        keeps_history: false,
        router: true,
    }
}

#[test]
fn the_nearest_model_is_the_same_agent_then_family_then_meters_and_always_installed() {
    let agents = [
        agent(
            "claude",
            true,
            &[
                ("opus", Some((4, 3))),
                ("sonnet", Some((3, 4))),
                ("haiku", Some((2, 5))),
            ],
        ),
        agent(
            "codex",
            true,
            &[("codex", None), ("codex/gpt-5.5", Some((4, 3)))],
        ),
        agent("gemini", false, &[("gemini", None)]),
        agent("opencode", true, &[("opencode", None)]),
    ];
    let near = |models: &[&str], from: &str| {
        nearest_model(
            &bounds(PermissionMode::Ask, "low", "max", models),
            Some(from),
            &agents,
            None,
        )
        .flatten()
    };
    // Same agent first, closest meters among its models.
    assert_eq!(
        near(&["sonnet", "haiku", "codex"], "opus").as_deref(),
        Some("sonnet")
    );
    // Same family: every ACP agent is one.
    assert_eq!(
        near(&["claude", "opencode"], "gemini").as_deref(),
        Some("opencode")
    );
    // Else the closest meters.
    assert_eq!(
        near(&["haiku", "codex/gpt-5.5"], "codex/gpt-5.5-codex-mini").as_deref(),
        Some("codex/gpt-5.5")
    );
    assert_eq!(near(&["haiku", "codex"], "fable").as_deref(), Some("haiku"));
    // A model the Mac doesn't have is never chosen.
    assert_eq!(
        nearest_model(
            &bounds(PermissionMode::Ask, "low", "max", &["gemini"]),
            Some("opus"),
            &agents,
            None
        ),
        None
    );
    // Another agent's, when asked for.
    assert_eq!(
        nearest_model(
            &bounds(PermissionMode::Ask, "low", "max", &["claude", "codex"]),
            Some("opus"),
            &agents,
            Some("claude"),
        )
        .flatten()
        .as_deref(),
        Some("codex/gpt-5.5")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_new_model_waits_for_the_session_to_restart_on_it() {
    let f = with_agents(&["claude"]);
    let m = new(&f.core);
    f.core
        .wait_started(&m.id, std::time::Duration::from_secs(10));
    settle(&f, &m.id, "opus", "high", PermissionMode::Ask);
    let (_conn, mut rx) = connect(&f.core, &m.id);
    put(
        &f,
        Some(bounds(
            PermissionMode::Ask,
            "low",
            "max",
            &["sonnet", "haiku"],
        )),
    )
    .unwrap();
    let sent = f.core.send(to(&[&m.id], "ship the parser")).unwrap();
    let msg = &sent.deliveries[0].msg_id;
    // Moved, but the message waits for the session on the new model.
    assert_eq!(f.core.get(&m.id).unwrap().model.as_deref(), Some("sonnet"));
    assert!(events(&mut rx).is_empty());
    let steer = lines(&f, RouterMessageKind::Steer);
    assert_eq!(steer.len(), 1);
    assert_eq!(steer[0].from_label.as_deref(), Some("Opus · High"));
    assert_eq!(steer[0].to_label.as_deref(), Some("Sonnet · High"));
    assert!(f.core.lock().live[&m.id].model_due.is_some());
    f.core.restart_due();
    assert!(f.core.lock().live[&m.id].model_due.is_none());
    // The new session gets it, after what a restart replays.
    let (_conn, mut rx) = connect(&f.core, &m.id);
    let got = events(&mut rx);
    assert!(got.iter().any(|(_, meta)| meta.msg_id == *msg), "{got:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn the_captain_proposes_bounds_as_a_card_the_owner_sets() {
    let f = routed_fixture();
    team_on(&f);
    let proposal = serde_json::json!({
        "reply": "Here's what I'd set. Nothing changes until you do.",
        "bounds": {
            "max_mode": "accept_edits",
            "effort_min": "low",
            "effort_max": "xhigh",
            "models": ["claude", "codex"],
        },
    });
    answering(&f, &proposal.to_string());
    f.core
        .router_say(1, "keep the crew off auto and below max")
        .await
        .unwrap();
    let card = lines(&f, RouterMessageKind::Bounds).pop().unwrap();
    assert_eq!(card.state.as_deref(), Some("proposed"));
    assert_eq!(card.options, ["Set bounds", "Not now"]);
    // The rules it left out are the defaults.
    assert_eq!(card.bounds.as_ref().unwrap().rules, BoundsRules::default());
    assert_eq!(f.core.crew_bounds(1).unwrap().bounds, None);

    let set = f
        .core
        .answer_bounds_card(1, &card.id, BoundsAnswer::Set)
        .unwrap();
    assert_eq!(set.bounds.unwrap().max_mode, PermissionMode::AcceptEdits);
    let said = lines(&f, RouterMessageKind::Bounds);
    // The card is the set line; undo marks it.
    assert_eq!(said.len(), 1);
    assert_eq!(said[0].state.as_deref(), Some("set"));
    assert!(matches!(
        f.core.answer_bounds_card(1, &card.id, BoundsAnswer::Set),
        Err(CoreError::Conflict(_))
    ));
    f.core.undo_crew_bounds(1).unwrap();
    assert_eq!(
        lines(&f, RouterMessageKind::Bounds)[0].state.as_deref(),
        Some("undone")
    );

    // Not now changes nothing.
    answering(&f, &proposal.to_string());
    f.core.router_say(1, "and again").await.unwrap();
    let card = lines(&f, RouterMessageKind::Bounds).pop().unwrap();
    f.core
        .answer_bounds_card(1, &card.id, BoundsAnswer::NotNow)
        .unwrap();
    assert_eq!(
        lines(&f, RouterMessageKind::Bounds)
            .pop()
            .unwrap()
            .state
            .as_deref(),
        Some("declined")
    );
    assert_eq!(f.core.crew_bounds(1).unwrap().bounds, None);
}
