//! Global mates and invites (docs/PROJECTS-PHASE-3.md, 3.3).

use super::*;
use ttyl_api::api::SessionView;

fn make_global(f: &Fixture, id: &str, on: bool) -> Result<MateView> {
    f.core.patch(
        id,
        PatchMate {
            global: Some(on),
            ..Default::default()
        },
    )
}

fn current(f: &Fixture, id: &str) -> SessionView {
    let session = f.core.get(id).unwrap().session.unwrap();
    sessions_of(f, id).remove(&session).unwrap()
}

fn launch(f: &Fixture, id: &str) -> crate::engine::LaunchSpec {
    let rec = f.core.lock().live.get(id).unwrap().rec.clone();
    f.core.prepare_launch(&f.core.lock(), &rec).unwrap()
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

    // The read left a typed talk, and a refused one a failed talk.
    let talks = f.core.talks(2, None, 10).unwrap().talks;
    assert_eq!(talks.len(), 1, "{talks:?}");
    assert_eq!(talks[0].kind, ttyl_api::api::TalkKind::ReadBox);
    assert_eq!(talks[0].from_id, pm2.id);
    assert_eq!(talks[0].to_id.as_deref(), Some(research.id.as_str()));
    assert_eq!(talks[0].summary, "latest 20 messages");
    assert!(talks[0].ok);
    let _ = f.core.channel_frame(
        &pm2.id,
        c2,
        ChannelFrame::ReadBox {
            req: 5,
            mate: "nobody".into(),
            limit: Some(5),
            session: None,
        },
    );
    let talks = f.core.talks(2, None, 10).unwrap().talks;
    assert_eq!(talks.len(), 2);
    assert!(!talks[0].ok);
    assert_eq!(talks[0].to_id, None);
    assert_eq!(talks[0].summary, "latest 5 messages");

    // The first read is on the live snapshot too: started and ended at once,
    // linked to its stored talk. The refused one has no mate to name.
    let live = f.core.crew_debug(2, 1).unwrap().talking;
    assert_eq!(live.len(), 1, "{live:?}");
    assert_eq!(live[0].kind, ttyl_api::api::LiveTalkKind::ReadBox);
    assert_eq!(live[0].to_id, research.id);
    assert_eq!(live[0].ok, Some(true));
    assert!(live[0].ended_at.is_some_and(|e| e >= live[0].started_at));
    assert_eq!(live[0].talk_id.as_deref(), Some(talks[1].id.as_str()));

    f.core.uninvite(2, &research.id).unwrap();
    assert_eq!(found(&f, "research", 2), None);
}

#[tokio::test]
async fn a_handoff_from_workspace_2_gives_the_global_mate_a_session_there() {
    let f = fixture();
    let (research, pm2) = research_and_pm2(&f);
    let home = current(&f, &research.id);
    let (c2, _rx) = connect(&f.core, &pm2.id);

    // Not in workspace 2's roster yet: refused, naming the workspace.
    let err = handoff(&f.core, &pm2.id, c2, "research", "find the docs").unwrap_err();
    assert!(err.contains("workspace 2"), "{err}");

    f.core.invite(2, &research.id).unwrap();
    handoff(&f.core, &pm2.id, c2, "research", "say the project word").unwrap();
    let now = current(&f, &research.id);
    assert_ne!(now.id, home.id);
    assert_eq!(now.workspace, 2);
    assert_eq!(now.title, "say the project word");
    assert!(now.run_id.is_some());
    assert_eq!(sessions_of(&f, &research.id)[&home.id].workspace, 1);
    // It runs there, with workspace 2's memory and its own.
    let spec = launch(&f, &research.id);
    let memory = f.core.config().memory_dir.canonicalize().unwrap();
    assert_eq!(spec.project_memory, memory.join("projects/2"));
    assert_eq!(
        spec.mate_memory,
        Some(memory.join("mates").join(&research.id))
    );

    // Its current session is in workspace 2, so the invite stays. Once it
    // clears home, the invite can go, and the same handoff is refused.
    let busy = f.core.uninvite(2, &research.id);
    assert!(matches!(busy, Err(CoreError::Conflict(_))), "{busy:?}");
    f.core.switch_session(&research.id, None).unwrap();
    assert_eq!(current(&f, &research.id).workspace, 1);
    f.core.uninvite(2, &research.id).unwrap();
    let err = handoff(&f.core, &pm2.id, c2, "research", "again").unwrap_err();
    assert!(err.contains("workspace 2"), "{err}");
}

#[tokio::test]
async fn a_handoff_joins_an_unused_session_only_in_the_runs_workspace() {
    let f = fixture();
    let (research, pm2) = research_and_pm2(&f);
    f.core.invite(2, &research.id).unwrap();
    f.core.clear(&research.id, Some(2)).unwrap();
    let fresh = current(&f, &research.id);
    assert_eq!(fresh.workspace, 2);

    let (c2, _rx) = connect(&f.core, &pm2.id);
    handoff(&f.core, &pm2.id, c2, "research", "read the notes").unwrap();
    let now = current(&f, &research.id);
    assert_eq!(now.id, fresh.id, "the unused session in 2 joins the run");
    assert!(now.run_id.is_some());
    assert_eq!(sessions_of(&f, &research.id).len(), 2);
}

#[tokio::test]
async fn a_clear_starts_in_a_workspace_of_the_mates_roster() {
    let f = fixture();
    let (research, _pm2) = research_and_pm2(&f);
    let refused = f.core.clear(&research.id, Some(2));
    assert!(
        matches!(refused, Err(CoreError::Conflict(_))),
        "{refused:?}"
    );
    let uri = format!("/v1/mates/{}/clear", research.id);
    let (status, _, _) = api_with(&f.core, "POST", &uri, r#"{"workspace": 2}"#).await;
    assert_eq!(status, 409);

    f.core.invite(2, &research.id).unwrap();
    let (status, _, body) = api_with(&f.core, "POST", &uri, r#"{"workspace": 2}"#).await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let session: SessionView = serde_json::from_slice(&body).unwrap();
    assert_eq!(session.workspace, 2);
    assert_eq!(current(&f, &research.id).workspace, 2);
    let memory = f.core.config().memory_dir.canonicalize().unwrap();
    assert_eq!(
        launch(&f, &research.id).project_memory,
        memory.join("projects/2")
    );

    // A clear with no workspace goes home.
    assert_eq!(post(&f, &uri).await.workspace, 1);
    // A project mate has only its own.
    let pm = in_ws(&f.core, "pm", None, 1);
    let own = f.core.clear(&pm.id, Some(2));
    assert!(matches!(own, Err(CoreError::Conflict(_))), "{own:?}");
}

#[tokio::test]
async fn removing_a_workspace_sends_the_global_mate_working_there_home() {
    let f = fixture();
    let (research, _pm2) = research_and_pm2(&f);
    let dir = tempfile::tempdir().unwrap();
    f.core
        .put_workspace(
            2,
            PutWorkspace {
                dirs: Some(vec![dir.path().display().to_string()]),
                ..Default::default()
            },
        )
        .unwrap();
    f.core.invite(2, &research.id).unwrap();
    f.core.invite(3, &research.id).unwrap();
    f.core.clear(&research.id, Some(2)).unwrap();
    let there = current(&f, &research.id);
    assert_eq!(
        launch(&f, &research.id).cwd,
        dir.path().canonicalize().unwrap()
    );

    f.core.remove_workspace(2).unwrap();
    let view = f.core.get(&research.id).unwrap();
    assert_eq!(view.invited, vec![3]);
    assert_eq!(view.workspace, 1);
    let now = current(&f, &research.id);
    assert_eq!(now.id, there.id);
    assert_eq!(now.workspace, 1);
    assert_ne!(
        launch(&f, &research.id).cwd,
        dir.path().canonicalize().unwrap()
    );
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

#[tokio::test]
async fn a_global_mate_moves_home_without_the_work_it_was_invited_to() {
    let f = fixture();
    let (research, _pm2) = research_and_pm2(&f);
    f.core.invite(2, &research.id).unwrap();
    f.core.clear(&research.id, Some(2)).unwrap();
    let move_to = |n: u32| {
        f.core
            .patch(
                &research.id,
                PatchMate {
                    workspace: Some(n),
                    ..Default::default()
                },
            )
            .unwrap()
    };

    // Working in workspace 2, it moves home to 3: the session stays in 2.
    let moved = move_to(3);
    assert_eq!((moved.workspace, moved.invited.clone()), (3, vec![2]));
    assert_eq!(current(&f, &research.id).workspace, 2);

    // Moving home into a workspace it is invited to drops that invite.
    let moved = move_to(2);
    assert_eq!(moved.workspace, 2);
    assert!(moved.invited.is_empty());
    assert_eq!(current(&f, &research.id).workspace, 2);
}

#[tokio::test]
async fn a_global_mates_artifact_in_workspace_2_is_filed_there() {
    let f = fixture();
    let (research, _pm2) = research_and_pm2(&f);
    f.core.invite(2, &research.id).unwrap();
    f.core.clear(&research.id, Some(2)).unwrap();
    let (conn, _rx) = connect(&f.core, &research.id);
    let folder = artifacts_of(&f.core, &research.id);
    assert!(folder.ends_with("artifacts/2"), "{folder:?}");
    std::fs::write(folder.join("plan.md"), "# research plan").unwrap();
    run_turn(&f.core, &research.id, conn, "m_1");

    assert_eq!(
        artifacts_in(&f.core, &research.id, 2),
        vec![("Plan".into(), 1)]
    );
    assert!(artifacts_in(&f.core, &research.id, 1).is_empty());
}

#[tokio::test]
async fn a_session_reads_its_rosters_memory_and_writes_only_its_own() {
    let f = fixture();
    let (research, pm2) = research_and_pm2(&f);
    let eng2 = in_ws(&f.core, "eng", None, 2);
    let pm1 = in_ws(&f.core, "pm", None, 1);
    let helper = f
        .core
        .start_helper(
            &pm2.id,
            ttyl_api::api::StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    let memory = f.core.config().memory_dir.clone();
    let folder = |id: &str| memory.join("mates").join(id);
    let sorted = |mut v: Vec<std::path::PathBuf>| {
        v.sort();
        v
    };

    // Workspace 2's own mates, helpers aside; never workspace 1's.
    assert_eq!(launch(&f, &pm2.id).team_memory, vec![folder(&eng2.id)]);
    f.core.invite(2, &research.id).unwrap();
    assert_eq!(
        launch(&f, &pm2.id).team_memory,
        sorted(vec![folder(&eng2.id), folder(&research.id)])
    );
    // A helper reads its parent's too.
    assert_eq!(
        launch(&f, &helper.id).team_memory,
        sorted(vec![
            folder(&pm2.id),
            folder(&eng2.id),
            folder(&research.id)
        ])
    );
    // The global mate at home reads workspace 1's roster.
    assert_eq!(launch(&f, &research.id).team_memory, vec![folder(&pm1.id)]);

    // Read only: none of them is a folder Claude may write in.
    let spec = launch(&f, &pm2.id);
    assert!(spec.team_memory.iter().all(|d| !spec.add_dirs.contains(d)));
}

#[tokio::test]
async fn the_app_finds_a_mates_memory_and_a_projects_memory_to_open() {
    let f = fixture();
    let (research, pm2) = research_and_pm2(&f);
    let memory = f.core.config().memory_dir.canonicalize().unwrap();
    let folder = |uri: String| {
        let core = Arc::clone(&f.core);
        async move {
            let (status, _, body) = api(&core, "GET", &uri).await;
            (
                status,
                serde_json::from_slice::<ttyl_api::api::MemoryFolder>(&body).ok(),
            )
        }
    };

    // The mate's own folder, with what its launch writes there.
    let (status, mine) = folder(format!("/v1/mates/{}/memory", research.id)).await;
    assert_eq!(status, 200);
    let mine = std::path::PathBuf::from(mine.unwrap().path);
    assert_eq!(mine, memory.join("mates").join(&research.id));
    assert!(mine.join("CLAUDE.md").is_file() && mine.join("memory").is_dir());

    // A project nobody has worked in yet gets its folder and index.
    let (status, project) = folder("/v1/workspaces/7/memory".into()).await;
    assert_eq!(status, 200);
    let project = std::path::PathBuf::from(project.unwrap().path);
    assert_eq!(project, memory.join("projects/7"));
    assert!(project.join("CLAUDE.md").is_file() && project.join("memory").is_dir());

    // A helper has no memory of its own; an unknown mate has none at all.
    let helper = f
        .core
        .start_helper(
            &pm2.id,
            ttyl_api::api::StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    let (status, _) = folder(format!("/v1/mates/{}/memory", helper.id)).await;
    assert_eq!(status, 400);
    let (status, _) = folder("/v1/mates/c_nobody/memory".into()).await;
    assert_eq!(status, 404);
    let (status, _) = folder("/v1/workspaces/0/memory".into()).await;
    assert_eq!(status, 404);
}
