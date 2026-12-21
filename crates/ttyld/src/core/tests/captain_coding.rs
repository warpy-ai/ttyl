use super::*;
use ttyl_api::api::{PatchRouter, RouterArtifactIn, RouterChatMessage, RouterChatSay, RouterPick};

fn git(dir: &Path, args: &[&str]) {
    let output = factory::git_in(
        dir,
        &[
            &[
                "-c",
                "user.name=Captain test",
                "-c",
                "user.email=captain@example.test",
            ],
            args,
        ]
        .concat(),
    )
    .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn pick(core: &Core, agent: &str, model: &str) {
    core.set_router(PatchRouter {
        pick: Some(Some(RouterPick {
            agent: agent.into(),
            model: Some(model.into()),
        })),
        ..Default::default()
    })
    .unwrap();
}

fn say(text: &str) -> RouterChatSay {
    RouterChatSay {
        text: text.into(),
        attachments: vec![],
        artifacts: vec![],
        client_turn: None,
    }
}

fn last_turn(core: &Core, workspace: u32) -> RouterChatMessage {
    core.router_chat(workspace)
        .unwrap()
        .messages
        .into_iter()
        .rev()
        .find(|line| line.coding_turn.is_some())
        .unwrap()
}

fn activity(core: &Arc<Core>, mate: &str, conn: u64, turn: &str, done: bool) {
    core.channel_frame(
        mate,
        conn,
        ChannelFrame::Activity {
            queued_at: None,
            req: 1,
            turn: turn.into(),
            entries: vec![],
            updates: vec![],
            draft: None,
            plan: None,
            done,
        },
    );
}

fn reply(core: &Arc<Core>, mate: &str, conn: u64, turn: &str, text: &str) {
    let ack = core.channel_frame(
        mate,
        conn,
        ChannelFrame::Reply {
            req: 2,
            text: text.into(),
            msg_id: Some(turn.into()),
            options: vec![],
            speak: None,
        },
    );
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
}

#[tokio::test]
async fn captain_coding_isolates_shared_repo_turns_and_reloads_after_restart() {
    let temp = tempfile::tempdir().unwrap();
    let repo = temp.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    std::fs::write(repo.join("same.txt"), "base\n").unwrap();
    git(&repo, &["add", "same.txt"]);
    git(&repo, &["commit", "-qm", "base"]);
    let config = || Config {
        data_dir: temp.path().join("data"),
        profiles_dir: temp.path().join("profiles"),
        memory_dir: temp.path().join("memory"),
        channel_command: vec!["bun".into(), "channel.ts".into()],
    };
    let db = temp.path().join("db.sqlite");
    let boot = || {
        Core::new(
            config(),
            Arc::new(ManualEngine),
            crate::db::open(&db).unwrap(),
        )
        .unwrap()
    };
    let core = boot();
    let spec = || PutWorkspace {
        dirs: Some(vec![repo.to_string_lossy().into_owned()]),
        crew: Some(true),
        worktrees: Some(false),
        ..Default::default()
    };
    let a = core.create_workspace(spec()).unwrap().workspace.n;
    let b = core.create_workspace(spec()).unwrap().workspace.n;
    let specialist = core
        .create(CreateMate {
            workspace: Some(a),
            ..Default::default()
        })
        .unwrap();
    pick(&core, "claude", "sonnet");
    let (_, mut stream) = core.subscribe();

    let (a_started, b_started) = tokio::join!(
        core.captain_code(a, say("Write A")),
        core.captain_code(b, say("Write B")),
    );
    a_started.unwrap();
    b_started.unwrap();
    let first = last_turn(&core, a);
    let second = last_turn(&core, b);
    let mate_a = first.mate_id.unwrap();
    let mate_b = second.mate_id.unwrap();
    let turn_a = first.coding_turn.unwrap();
    let turn_b = second.coding_turn.unwrap();
    let worktree_a = core.mate_cwd(&mate_a).unwrap();
    let worktree_b = core.mate_cwd(&mate_b).unwrap();
    assert_ne!(worktree_a, worktree_b);
    assert_ne!(worktree_a, repo);
    assert_ne!(worktree_b, repo);
    let session = core.get(&mate_a).unwrap().session.unwrap();
    assert_eq!(core.get(&mate_a).unwrap().model.as_deref(), Some("sonnet"));
    let (conn_a, mut rx_a) = connect(&core, &mate_a);
    let (conn_b, mut rx_b) = connect(&core, &mate_b);
    assert!(events(&mut rx_a)
        .iter()
        .any(|(text, meta)| text.contains("Write A") && meta.msg_id == turn_a));
    assert!(events(&mut rx_b)
        .iter()
        .any(|(text, meta)| text.contains("Write B") && meta.msg_id == turn_b));
    activity(&core, &mate_a, conn_a, &turn_a, false);
    activity(&core, &mate_b, conn_b, &turn_b, false);

    core.channel_frame(
        &mate_a,
        conn_a,
        ChannelFrame::PermissionRequest {
            request_id: "edit-a".into(),
            tool_name: "Write".into(),
            description: "Edit same.txt".into(),
            input_preview: "same.txt".into(),
            folder: Some(worktree_a.to_string_lossy().into_owned()),
            changes: None,
            reaches: None,
        },
    );
    let approval = core
        .approvals()
        .unwrap()
        .into_iter()
        .find(|row| row.mate_id == mate_a)
        .unwrap();
    core.answer(&approval.id, Behavior::Allow).unwrap();
    assert!(std::iter::from_fn(|| rx_a.try_recv().ok()).any(|frame| matches!(frame, DaemonFrame::PermissionVerdict { request_id, behavior: Behavior::Allow } if request_id == "edit-a")));
    std::fs::write(worktree_a.join("same.txt"), "from A\n").unwrap();
    std::fs::write(worktree_b.join("same.txt"), "from B\n").unwrap();
    git(&worktree_a, &["diff", "--check"]);
    git(&worktree_b, &["diff", "--check"]);

    let (artifact, _) = core
        .publish_artifact(&mate_a, &worktree_a.join("private.md"), b"# A only", None)
        .unwrap();
    assert!(core.cancel_captain_turn(b, &turn_a).is_err());
    assert!(core.captain_changes(b, &turn_a).is_err());
    let private = core
        .captain_code(
            b,
            RouterChatSay {
                artifacts: vec![RouterArtifactIn::Latest(artifact)],
                ..say("Read A's artifact")
            },
        )
        .await;
    assert!(matches!(private, Err(CoreError::BadRequest(e)) if e.contains("no matching version")));
    assert!(core.reassign_session(&session, &specialist.id).is_err());
    assert_eq!(last_turn(&core, b).state.as_deref(), Some("running"));

    // B is active when A's turn ends. Both persisted output and events keep A's address.
    activity(&core, &mate_a, conn_a, &turn_a, true);
    reply(&core, &mate_a, conn_a, &turn_a, "A passed");
    assert_eq!(last_turn(&core, a).text, "A passed");
    assert!(!core
        .router_chat(b)
        .unwrap()
        .messages
        .iter()
        .any(|m| m.text.contains("A passed")));
    assert!(std::iter::from_fn(|| stream.try_recv().ok()).any(|event| matches!(event,
        StreamEvent::RouterChat { workspace, message } if workspace == a && message.text == "A passed"
    )));
    let changed = core.captain_changes(a, &turn_a).unwrap();
    assert_eq!(changed.files.len(), 1);
    let patch = &changed.files[0].patch;
    assert!(patch.contains("+from A"));
    assert!(!patch.contains("from B"));
    assert_eq!(
        std::fs::read_to_string(repo.join("same.txt")).unwrap(),
        "base\n"
    );

    core.cancel_captain_turn(b, &turn_b).unwrap();
    let commands: Vec<_> = std::iter::from_fn(|| rx_b.try_recv().ok()).collect();
    assert!(commands
        .iter()
        .any(|frame| matches!(frame, DaemonFrame::Unqueue { msg_id } if msg_id == &turn_b)));
    assert!(commands.iter().any(|frame| matches!(
        frame,
        DaemonFrame::Stop {
            keep_background: false
        }
    )));

    reply(&core, &mate_b, conn_b, &turn_b, "late B");
    activity(&core, &mate_b, conn_b, &turn_b, true);
    assert_eq!(last_turn(&core, b).state.as_deref(), Some("canceled"));
    core.channel_closed(&mate_b, conn_b);
    core.captain_code(b, say("Cancel before delivery"))
        .await
        .unwrap();
    let queued = last_turn(&core, b).coding_turn.unwrap();
    core.cancel_captain_turn(b, &queued).unwrap();
    let untouched = core.captain_changes(b, &queued).unwrap();
    assert!(!untouched.running && untouched.files.is_empty());

    core.captain_code(a, say("Follow up in A")).await.unwrap();
    assert_eq!(
        last_turn(&core, a).mate_id.as_deref(),
        Some(mate_a.as_str())
    );
    assert_eq!(
        core.get(&mate_a).unwrap().session.as_deref(),
        Some(session.as_str())
    );
    assert_eq!(
        std::fs::read_to_string(worktree_a.join("same.txt")).unwrap(),
        "from A\n"
    );
    // Wait for the persisted Changes write before simulating an abrupt daemon restart.
    for _ in 0..200 {
        if core.saved_captain_changes(&mate_a, &turn_a).is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(core.saved_captain_changes(&mate_a, &turn_a).is_some());
    drop(core);

    let restarted = boot();
    assert_eq!(
        last_turn(&restarted, a).state.as_deref(),
        Some("interrupted")
    );
    assert_eq!(
        restarted.captain_changes(a, &turn_a).unwrap().files.len(),
        1
    );
    let (conn, mut rx) = connect(&restarted, &mate_a);
    assert!(events(&mut rx).is_empty());
    restarted
        .captain_code(a, say("Continue after restart"))
        .await
        .unwrap();
    assert_eq!(
        restarted.get(&mate_a).unwrap().session.as_deref(),
        Some(session.as_str())
    );
    assert!(events(&mut rx)
        .iter()
        .any(|(text, _)| text.contains("Continue after restart")));
    restarted.channel_closed(&mate_a, conn);
}

#[tokio::test]
async fn captain_coding_rejects_crew_off_and_unsupported_backends_before_launch() {
    let f = fixture();
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                crew: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(
        matches!(f.core.captain_code(1, say("test")).await, Err(CoreError::Conflict(e)) if e.contains("Crew"))
    );
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                crew: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    pick(&f.core, "codex", "gpt-6.2-sol");
    assert!(
        matches!(f.core.captain_code(1, say("test")).await, Err(CoreError::Conflict(e)) if e.contains("Claude"))
    );
    assert!(f.core.list().is_empty());
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());
}
