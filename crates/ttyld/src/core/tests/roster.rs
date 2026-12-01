//! Global mates and invites (docs/PROJECTS-PHASE-3.md, 3.3).

use super::*;

fn make_global(f: &Fixture, id: &str, on: bool) -> Result<MateView> {
    f.core.patch(
        id,
        PatchMate {
            global: Some(on),
            ..Default::default()
        },
    )
}

fn found(f: &Fixture, name: &str, n: u32) -> Option<String> {
    by_name(&f.core.lock(), name, Some(n)).map(|l| l.rec.id.clone())
}

/// A global `research` homed in workspace 1, with `pm` in workspace 2.
fn research_and_pm2(f: &Fixture) -> (MateView, MateView) {
    let research = in_ws(&f.core, "research", None, 1);
    make_global(f, &research.id, true).unwrap();
    let pm2 = in_ws(&f.core, "pm", None, 2);
    (research, pm2)
}

#[tokio::test]
async fn an_invite_needs_a_global_mate_and_a_free_name() {
    let f = fixture();
    let research = in_ws(&f.core, "research", None, 1);
    let other = in_ws(&f.core, "research", None, 2);

    let refused = f.core.invite(2, &research.id);
    assert!(
        matches!(refused, Err(CoreError::Conflict(_))),
        "{refused:?}"
    );
    let view = make_global(&f, &research.id, true).unwrap();
    assert!(view.global);
    // Workspace 2 has its own `research`.
    let refused = f.core.invite(2, &research.id);
    assert!(
        matches!(refused, Err(CoreError::Conflict(_))),
        "{refused:?}"
    );

    f.core.archive(&other.id).unwrap();
    let view = f.core.invite(2, &research.id).unwrap();
    assert_eq!(view.invited, vec![2]);
    assert_eq!(f.core.invite(2, &research.id).unwrap().invited, vec![2]);
    let listed = f.core.list().into_iter().find(|m| m.id == research.id);
    assert_eq!(listed.unwrap().invited, vec![2]);

    // Its name is taken in workspace 2 now, and it can't take one that is.
    let pm2 = in_ws(&f.core, "pm", None, 2);
    let taken = f.core.create(CreateMate {
        name: Some("research".into()),
        workspace: Some(2),
        ..Default::default()
    });
    assert!(matches!(taken, Err(CoreError::Conflict(_))), "{taken:?}");
    let rename = |id: &str, name: &str| {
        f.core.patch(
            id,
            PatchMate {
                name: Some(name.into()),
                ..Default::default()
            },
        )
    };
    assert!(matches!(
        rename(&pm2.id, "research"),
        Err(CoreError::Conflict(_))
    ));
    assert!(matches!(
        rename(&research.id, "pm"),
        Err(CoreError::Conflict(_))
    ));

    // It stays global while invited anywhere.
    let off = make_global(&f, &research.id, false);
    assert!(matches!(off, Err(CoreError::Conflict(_))), "{off:?}");
    // A project's own mate is no invite to take away.
    let own = f.core.uninvite(1, &research.id);
    assert!(matches!(own, Err(CoreError::Conflict(_))), "{own:?}");
    assert!(f.core.uninvite(2, &research.id).unwrap().invited.is_empty());
    assert!(!make_global(&f, &research.id, false).unwrap().global);

    // A helper can't be global.
    let h = f
        .core
        .start_helper(
            &research.id,
            ttyl_api::api::StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    let helper = make_global(&f, &h.id, true);
    assert!(
        matches!(helper, Err(CoreError::BadRequest(_))),
        "{helper:?}"
    );
}

#[tokio::test]
async fn invites_go_through_the_api_and_survive_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let open = || {
        Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap()
    };
    let id = {
        let core = open();
        let research = named(&core, "research", None);
        let patch = format!("/v1/mates/{}", research.id);
        let (status, _, _) = api_with(&core, "PATCH", &patch, r#"{"global": true}"#).await;
        assert_eq!(status, 200);
        let invite = format!(r#"{{"mate_id": "{}"}}"#, research.id);
        let (status, _, body) = api_with(&core, "POST", "/v1/workspaces/3/roster", &invite).await;
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let view: MateView = serde_json::from_slice(&body).unwrap();
        assert_eq!(view.invited, vec![3]);
        let (status, _, _) = api_with(&core, "POST", "/v1/workspaces/2/roster", &invite).await;
        assert_eq!(status, 200);
        let gone = format!("/v1/workspaces/2/roster/{}", research.id);
        let (status, _, _) = api(&core, "DELETE", &gone).await;
        assert_eq!(status, 200);
        research.id
    };
    let core = open();
    let view = core.get(&id).unwrap();
    assert!(view.global);
    assert_eq!(view.invited, vec![3]);
    // An invite makes the workspace.
    assert!(core.workspaces().iter().any(|w| w.n == 3));
}

#[tokio::test]
async fn by_name_finds_a_global_mate_in_a_workspace_once_invited() {
    let f = fixture();
    let (research, pm2) = research_and_pm2(&f);
    assert_eq!(found(&f, "research", 1), Some(research.id.clone()));
    assert_eq!(found(&f, "research", 2), None);

    f.core.invite(2, &research.id).unwrap();
    assert_eq!(found(&f, "research", 2), Some(research.id.clone()));

    // read_box from workspace 2 reaches it by name now.
    let (c2, _rx) = connect(&f.core, &pm2.id);
    let read = f.core.channel_frame(
        &pm2.id,
        c2,
        ChannelFrame::ReadBox {
            req: 4,
            mate: "research".into(),
            limit: None,
            session: None,
        },
    );
    assert!(
        matches!(read, Some(DaemonFrame::Answer { req: 4, .. })),
        "{read:?}"
    );

    f.core.uninvite(2, &research.id).unwrap();
    assert_eq!(found(&f, "research", 2), None);
}

#[tokio::test]
async fn archiving_a_global_mate_drops_its_invites() {
    let f = fixture();
    let (research, _pm2) = research_and_pm2(&f);
    f.core.invite(2, &research.id).unwrap();
    f.core.archive(&research.id).unwrap();
    assert_eq!(found(&f, "research", 2), None);
    let back = f.core.reopen(&research.id).unwrap();
    assert!(back.global);
    assert!(back.invited.is_empty());
}
