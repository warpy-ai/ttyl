use super::*;
use ttyl_api::api::{RouterArtifactIn, RouterChatMessage};

pub(super) fn git(dir: &Path, args: &[&str]) {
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

pub(super) fn init_repo(root: &Path, name: &str) -> PathBuf {
    let repo = root.join(name);
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    std::fs::write(repo.join("same.txt"), "base\n").unwrap();
    git(&repo, &["add", "same.txt"]);
    git(&repo, &["commit", "-qm", "base"]);
    repo
}

#[cfg(unix)]
pub(super) fn pick(core: &Core, agent: &str, model: &str) {
    use ttyl_api::api::{PatchRouter, RouterPick};
    core.set_router(PatchRouter {
        pick: Some(Some(RouterPick {
            agent: agent.into(),
            model: Some(model.into()),
        })),
        ..Default::default()
    })
    .unwrap();
}

/// A coding turn on `model`, as the Captain starts one from its answer.
pub(super) async fn code(core: &Arc<Core>, n: u32, model: &str, text: &str) -> Result<()> {
    let (core, model, text) = (core.clone(), model.to_owned(), text.to_owned());
    tokio::task::spawn_blocking(move || core.run_captain_turn(n, &text, &[], &model))
        .await
        .unwrap()
}

pub(super) fn last_turn(core: &Core, workspace: u32) -> RouterChatMessage {
    core.router_chat(workspace)
        .unwrap()
        .messages
        .into_iter()
        .rev()
        .find(|line| line.coding_turn.is_some())
        .unwrap()
}

pub(super) fn activity(core: &Arc<Core>, mate: &str, conn: u64, turn: &str, done: bool) {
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

pub(super) fn reply(core: &Arc<Core>, mate: &str, conn: u64, turn: &str, text: &str) {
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
    let repo = init_repo(temp.path(), "repo");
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
    let (_, mut stream) = core.subscribe();

    let (a_started, b_started) = tokio::join!(
        code(&core, a, "sonnet", "Write A"),
        code(&core, b, "sonnet", "Write B"),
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
        .router_say_turn(
            b,
            "Read A's artifact",
            &[],
            &[RouterArtifactIn::Latest(artifact)],
            None,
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
    code(&core, b, "sonnet", "Cancel before delivery")
        .await
        .unwrap();
    let queued = last_turn(&core, b).coding_turn.unwrap();
    core.cancel_captain_turn(b, &queued).unwrap();
    let untouched = core.captain_changes(b, &queued).unwrap();
    assert!(!untouched.running && untouched.files.is_empty());

    code(&core, a, "sonnet", "Follow up in A").await.unwrap();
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
    code(&restarted, a, "sonnet", "Continue after restart")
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
async fn captain_coding_needs_the_crew_on() {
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
        matches!(code(&f.core, 1, "sonnet", "test").await, Err(CoreError::Conflict(e)) if e.contains("Crew"))
    );
    assert!(f.core.list().is_empty());
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());
}

/// The owner moves the Captain from Claude to Codex between two turns: the
/// same mate goes on in the same worktrees, and hears what was done there.
#[tokio::test]
async fn captain_coding_goes_on_in_its_worktree_on_another_agent() {
    let f = fixture();
    let repo = init_repo(f._dir.path(), "repo");
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                dirs: Some(vec![repo.display().to_string()]),
                crew: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    code(&f.core, 1, "sonnet", "Edit the file").await.unwrap();
    let first = last_turn(&f.core, 1);
    let (mate, turn) = (first.mate_id.unwrap(), first.coding_turn.unwrap());
    let session = f.core.get(&mate).unwrap().session;
    let (conn, mut rx) = connect(&f.core, &mate);
    let _ = events(&mut rx);
    activity(&f.core, &mate, conn, &turn, false);
    let cwd = f.core.mate_cwd(&mate).unwrap();
    std::fs::write(cwd.join("same.txt"), "edited\n").unwrap();
    activity(&f.core, &mate, conn, &turn, true);
    reply(&f.core, &mate, conn, &turn, "Edited the file");
    f.core.channel_closed(&mate, conn);

    code(&f.core, 1, "codex/gpt-6.2-sol", "Edit it again")
        .await
        .unwrap();
    let second = last_turn(&f.core, 1);
    assert_eq!(second.mate_id.as_deref(), Some(mate.as_str()));
    let now = f.core.get(&mate).unwrap();
    assert_eq!(now.model.as_deref(), Some("codex/gpt-6.2-sol"));
    assert_eq!(now.session, session);
    assert_eq!(f.core.mate_cwd(&mate).unwrap(), cwd);
    assert_eq!(
        std::fs::read_to_string(cwd.join("same.txt")).unwrap(),
        "edited\n"
    );
    let turn = second.coding_turn.unwrap();
    let (conn, mut rx) = connect(&f.core, &mate);
    let got = events(&mut rx);
    let at = |what: &str| got.iter().position(|(text, _)| text.contains(what));
    let brief = at("from Claude Code to Codex").expect("the brief");
    let work = at("Edit it again").expect("the work");
    assert!(brief < work, "{got:?}");
    assert_eq!(got[work].1.msg_id, turn);
    activity(&f.core, &mate, conn, &turn, true);
    reply(&f.core, &mate, conn, &turn, "Edited it again");
    assert_eq!(last_turn(&f.core, 1).text, "Edited it again");
}

#[tokio::test]
async fn captain_coding_replaces_the_worker_after_repository_changes_once_idle() {
    let f = fixture();
    let first = init_repo(f._dir.path(), "first");
    let second = init_repo(f._dir.path(), "second");
    let dirs = |repos: &[&Path]| PutWorkspace {
        dirs: Some(
            repos
                .iter()
                .map(|repo| repo.display().to_string())
                .collect(),
        ),
        crew: Some(true),
        ..Default::default()
    };
    f.core.put_workspace(1, dirs(&[&first])).unwrap();
    code(&f.core, 1, "sonnet", "Start in first").await.unwrap();
    let original = last_turn(&f.core, 1);
    let old = original.mate_id.unwrap();
    let turn = original.coding_turn.unwrap();

    let update = f.core.put_workspace(1, dirs(&[&first, &second])).unwrap();
    assert!(!update.restarted.contains(&old));
    assert!(matches!(
        code(&f.core, 1, "sonnet", "Try while the old turn is active").await,
        Err(CoreError::Conflict(reason)) if reason.contains("current coding turn")
    ));
    assert_eq!(last_turn(&f.core, 1).state.as_deref(), Some("running"));
    f.core.cancel_captain_turn(1, &turn).unwrap();
    code(&f.core, 1, "sonnet", "Use both repositories")
        .await
        .unwrap();

    let new = last_turn(&f.core, 1).mate_id.unwrap();
    assert_ne!(new, old);
    assert!(f.core.get(&old).is_err());
    let cwd = f.core.mate_cwd(&new).unwrap();
    assert!(cwd.join("first/.git").is_file());
    assert!(cwd.join("second/.git").is_file());
    let history = f.core.router_chat(1).unwrap().messages;
    assert!(history
        .iter()
        .any(|line| line.id == original.id && line.state.as_deref() == Some("canceled")));
}

#[tokio::test]
async fn captain_coding_archive_allows_a_new_worker_and_preserves_old_changes() {
    let f = fixture();
    let repo = init_repo(f._dir.path(), "repo");
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                dirs: Some(vec![repo.display().to_string()]),
                crew: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    code(&f.core, 1, "sonnet", "Edit the file").await.unwrap();
    let original = last_turn(&f.core, 1);
    let old = original.mate_id.unwrap();
    let turn = original.coding_turn.unwrap();
    let (conn, mut rx) = connect(&f.core, &old);
    assert!(events(&mut rx).iter().any(|(_, meta)| meta.msg_id == turn));
    activity(&f.core, &old, conn, &turn, false);
    std::fs::write(f.core.mate_cwd(&old).unwrap().join("same.txt"), "edited\n").unwrap();
    activity(&f.core, &old, conn, &turn, true);
    reply(&f.core, &old, conn, &turn, "Edited the file");
    for _ in 0..200 {
        if f.core.saved_captain_changes(&old, &turn).is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(f.core.saved_captain_changes(&old, &turn).is_some());
    f.core.channel_closed(&old, conn);
    f.core.archive(&old).unwrap();

    code(&f.core, 1, "sonnet", "Start after archive")
        .await
        .unwrap();
    let new = last_turn(&f.core, 1).mate_id.unwrap();
    assert_ne!(new, old);
    assert!(f.core.reopen(&old).is_err());
    let changes = f.core.captain_changes(1, &turn).unwrap();
    assert_eq!(changes.files[0].path, "same.txt");
    assert!(changes.files[0].patch.contains("+edited"));
    let history = f.core.router_chat(1).unwrap().messages;
    assert!(history
        .iter()
        .any(|line| line.id == original.id && line.text == "Edited the file"));
}
