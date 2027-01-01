use super::artifacts::MAX_ARTIFACT_BYTES;
use super::*;
use crate::engine::ManualEngine;
use ttyl_api::api::{
    ArtifactChanges, ArtifactView, MergeState, PrState, PutWorkspace, SearchSource, SearchStatus,
    Targets,
};

struct Fixture {
    core: Arc<Core>,
    _dir: tempfile::TempDir,
}

fn fixture() -> Fixture {
    fixture_with_engine(Arc::new(ManualEngine))
}

fn fixture_with_engine(engine: Arc<dyn crate::engine::Engine>) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        engine,
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    core.set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
    Fixture { core, _dir: dir }
}

fn secret(core: &Core, id: &str) -> String {
    core.lock().live.get(id).unwrap().rec.secret.clone()
}

/// Connects a fake channel and returns its receiving end.
fn connect(core: &Core, id: &str) -> (u64, mpsc::UnboundedReceiver<DaemonFrame>) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let conn = core.channel_hello(id, &secret(core, id), tx).expect("auth");
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Welcome { .. })));
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Settings { .. })));
    (conn, rx)
}

fn events(rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) -> Vec<(String, EventMeta)> {
    let mut out = Vec::new();
    while let Ok(f) = rx.try_recv() {
        if let DaemonFrame::Event { content, meta, .. } = f {
            out.push((content, meta));
        }
    }
    out
}

fn to(ids: &[&str], text: &str) -> SendMessage {
    SendMessage {
        targets: Targets {
            ids: ids.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        },
        text: text.into(),
        new_name: None,
        new_workspace: None,
        new_model: None,
        attachments: Vec::new(),
        steer: false,
        at_reset: false,
        via: None,
        route: None,
        backlog: None,
        idempotency_key: None,
        tone: None,
    }
}

fn new(core: &Core) -> MateView {
    core.create(CreateMate::default()).unwrap()
}

#[tokio::test]
async fn numbers_and_slots_go_past_nine() {
    let f = fixture();
    // Nine run at most, and a mate still starting can't settle to make room
    // for #10: let the first nine finish starting, as a slow machine may not.
    let mut views: Vec<_> = (0..9).map(|_| new(&f.core)).collect();
    for v in &views {
        f.core
            .wait_started(&v.id, std::time::Duration::from_secs(10));
    }
    views.push(new(&f.core));
    let numbers: Vec<u32> = views.iter().map(|v| v.number).collect();
    assert_eq!(numbers, (1..=10).collect::<Vec<_>>());
    let slots: HashSet<u32> = views.iter().map(|v| v.slot).collect();
    assert_eq!(slots.len(), 10);

    // #10 takes messages like any other mate.
    let tenth = &views[9];
    let (_conn, mut rx) = connect(&f.core, &tenth.id);
    f.core.send(to(&[&tenth.id], "hello ten")).unwrap();
    assert_eq!(events(&mut rx).last().unwrap().0, "hello ten");
    assert_eq!(f.core.get(&tenth.id).unwrap().status, Status::Running);

    // Closing #3 frees its slot, but its number stays reserved for a while,
    // so the next mate takes 11.
    f.core.archive(&views[2].id).unwrap();
    let next = new(&f.core);
    assert_eq!(next.slot, views[2].slot);
    assert_eq!(next.number, 11);
}

#[tokio::test]
async fn reserved_number_is_skipped() {
    let f = fixture();
    let a = new(&f.core);
    let _b = new(&f.core);
    f.core.archive(&a.id).unwrap();
    assert_eq!(new(&f.core).number, 3);
}

#[tokio::test]
async fn archiving_leaves_the_roster_and_keeps_every_session() {
    use ttyl_api::api::SessionState;
    let f = fixture();
    let a = new(&f.core);
    f.core.send(to(&[&a.id], "fix the login test")).unwrap();
    f.core.switch_session(&a.id, None).unwrap();
    f.core.send(to(&[&a.id], "now the docs")).unwrap();

    f.core.archive(&a.id).unwrap();
    assert!(f.core.list().iter().all(|m| m.id != a.id));
    assert_eq!(f.core.archived().unwrap()[0].id, a.id);
    let kept = f.core.mate_sessions(&a.id).unwrap();
    assert_eq!(kept.len(), 2);
    assert!(kept.iter().all(|s| s.state == SessionState::Archived));

    let back = f.core.reopen(&a.id).unwrap();
    assert!(f.core.list().iter().any(|m| m.id == a.id));
    assert!(f.core.archived().unwrap().is_empty());
    assert_eq!(session_state(&f.core, &back.id).1, SessionState::Active);
    assert_eq!(f.core.mate_sessions(&a.id).unwrap().len(), 2);
}

#[tokio::test]
async fn names_are_unique_and_validated() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            name: Some("Research".into()),
            profile: None,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(a.name.as_deref(), Some("research"));
    let err = f.core.create(CreateMate {
        name: Some("RESEARCH".into()),
        profile: None,
        ..Default::default()
    });
    assert!(matches!(err, Err(CoreError::Conflict(_))));
    let err = f.core.create(CreateMate {
        name: Some("all".into()),
        profile: None,
        ..Default::default()
    });
    assert!(matches!(err, Err(CoreError::BadRequest(_))));
    let err = f.core.create(CreateMate {
        name: None,
        profile: Some("../etc".into()),
        ..Default::default()
    });
    assert!(matches!(err, Err(CoreError::NotFound(_))));
}

#[tokio::test]
async fn bad_secret_is_refused() {
    let f = fixture();
    let a = new(&f.core);
    let (tx, _rx) = mpsc::unbounded_channel();
    assert!(f.core.channel_hello(&a.id, "nope", tx.clone()).is_none());
    assert!(f.core.channel_hello("c_unknown", "nope", tx).is_none());
}

#[tokio::test]
async fn messages_queue_until_the_channel_connects() {
    let f = fixture();
    let a = new(&f.core);
    f.core.send(to(&[&a.id], "first")).unwrap();
    f.core.send(to(&[&a.id], "second")).unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);

    let (_conn, mut rx) = connect(&f.core, &a.id);
    let evs = events(&mut rx);
    let texts: Vec<_> = evs.iter().map(|e| e.0.as_str()).collect();
    assert_eq!(texts, ["first", "second"]);
    assert_eq!(evs[0].1.kind, EventKind::Chat);
    assert_eq!(evs[0].1.sender, "owner");
    assert!(evs[0].1.group.is_none());
}

#[tokio::test]
async fn reply_answers_and_returns_to_waiting() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    let sent = f.core.send(to(&[&a.id], "hi")).unwrap();
    let msg_id = sent.deliveries[0].msg_id.clone();
    assert_eq!(events(&mut rx).len(), 1);
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);

    let ack = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::SetStatus {
            req: 1,
            state: ChannelState::Working,
            note: Some("reading 4 files".into()),
            emoji: Some("🔍".into()),
        },
    );
    assert!(matches!(
        ack,
        Some(DaemonFrame::Ack {
            req: 1,
            ok: true,
            ..
        })
    ));
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.status_note.as_deref(), Some("reading 4 files"));
    assert_eq!(v.status_emoji.as_deref(), Some("🔍"));

    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Reply {
            req: 2,
            text: "Hello.".into(),
            msg_id: Some(msg_id.clone()),
            options: vec![],
            speak: None,
        },
    );
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.status, Status::Waiting);
    assert_eq!(v.status_emoji, None, "the reply ends the working emoji");
    assert_eq!(v.unread, 1);
    let log = f.core.messages(&a.id, None, 50).unwrap();
    assert_eq!(log.len(), 2);
    assert_eq!(log[1].role, Role::Mate);
    assert_eq!(log[1].reply_to.as_deref(), Some(msg_id.as_str()));

    f.core
        .patch(
            &a.id,
            PatchMate {
                read: true,
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().unread, 0);
}

#[tokio::test]
async fn mates_start_in_workspace_one_and_can_move() {
    let f = fixture();
    let a = new(&f.core);
    assert_eq!(a.workspace, 1);
    let moved = f
        .core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(3),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(moved.workspace, 3);
    assert_eq!(f.core.get(&a.id).unwrap().workspace, 3);
    // Workspaces have no cap: moving to a number nobody used makes it.
    let moved = f
        .core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(40),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(moved.workspace, 40);
    assert!(f.core.workspaces().iter().any(|w| w.n == 40));
    // There is no workspace 0.
    let zero = f.core.patch(
        &a.id,
        PatchMate {
            workspace: Some(0),
            ..Default::default()
        },
    );
    assert!(matches!(zero, Err(CoreError::NotFound(_))));
}

#[tokio::test]
async fn a_mate_can_start_in_a_workspace_on_a_model_and_switch() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            name: Some("pam".into()),
            workspace: Some(2),
            model: Some("haiku".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!((a.workspace, a.model.as_deref()), (2, Some("haiku")));
    let bad = f.core.create(CreateMate {
        model: Some("Opus; rm".into()),
        ..Default::default()
    });
    assert!(matches!(bad, Err(CoreError::BadRequest(_))));
    // Any number past 9 works, and makes that workspace.
    let twelve = f
        .core
        .create(CreateMate {
            workspace: Some(12),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(twelve.workspace, 12);
    assert!(f.core.workspaces().iter().any(|w| w.n == 12));
    let out = f.core.create(CreateMate {
        workspace: Some(0),
        ..Default::default()
    });
    assert!(matches!(out, Err(CoreError::NotFound(_))));
    let b = f
        .core
        .patch(
            &a.id,
            PatchMate {
                model: Some("opus".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(b.model.as_deref(), Some("opus"));
    let c = f
        .core
        .patch(
            &a.id,
            PatchMate {
                model: Some(String::new()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(c.model, None);
}

#[tokio::test]
async fn an_empty_workspace_shows_and_removing_one_moves_its_mates() {
    let f = fixture();
    f.core
        .put_workspace(
            4,
            PutWorkspace {
                ..Default::default()
            },
        )
        .unwrap();
    assert!(f.core.workspaces().iter().any(|w| w.n == 4));
    let a = new(&f.core);
    f.core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(4),
                ..Default::default()
            },
        )
        .unwrap();
    let (_, mut stream) = f.core.subscribe();
    let moved = f.core.remove_workspace(4).unwrap();
    assert_eq!(moved, vec![a.id.clone()]);
    assert_eq!(f.core.get(&a.id).unwrap().workspace, 1);
    assert!(!f.core.workspaces().iter().any(|w| w.n == 4));
    let mut removed = false;
    while let Ok(ev) = stream.try_recv() {
        removed |= matches!(ev, StreamEvent::WorkspaceRemoved { n: 4 });
    }
    assert!(removed);
    assert!(matches!(
        f.core.remove_workspace(1),
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test]
async fn mate_task_route_accepts_a_live_only_workspace_until_it_is_removed() {
    let f = fixture();
    let mate = f
        .core
        .create(CreateMate {
            workspace: Some(4),
            ..Default::default()
        })
        .unwrap();
    // Model a legacy workspace listed from a live mate alone.
    f.core
        .lock()
        .db
        .execute("DELETE FROM workspaces WHERE n = 4", [])
        .unwrap();
    assert!(f.core.workspaces().iter().any(|w| w.n == 4));

    let route = "/v1/workspaces/4/mate-tasks";
    let (status, _, body) = api_with(&f.core, "PUT", route, r#"{"mate_tasks":2}"#).await;
    assert_eq!(status, 200);
    let view: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(view["mate_tasks"], 2);
    assert_eq!(f.core.workspace(4).unwrap().mate_tasks, 2);

    assert_eq!(f.core.remove_workspace(4).unwrap(), [mate.id]);
    let (status, _, _) = api_with(&f.core, "PUT", route, r#"{"mate_tasks":3}"#).await;
    assert_eq!(status, 404);
    assert!(!f.core.workspaces().iter().any(|w| w.n == 4));
}

#[tokio::test]
async fn racing_mate_task_writes_cannot_bring_back_deleted_workspaces() {
    let f = fixture();
    // Exercise contention for the core lock with either operation going first.
    for n in 2..18 {
        f.core.put_workspace(n, Default::default()).unwrap();
        let (_, mut events) = f.core.subscribe();
        let start = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let write = scope.spawn(|| {
                start.wait();
                f.core.set_mate_tasks(n, 2)
            });
            start.wait();
            f.core.remove_workspace(n).unwrap();
            match write.join().unwrap() {
                Ok(view) => assert_eq!(view.mate_tasks, 2),
                Err(CoreError::NotFound(_)) => {}
                Err(err) => panic!("unexpected write error: {err}"),
            }
        });
        assert!(!f.core.workspaces().iter().any(|w| w.n == n));
        let mut removed = false;
        while let Ok(event) = events.try_recv() {
            match event {
                StreamEvent::WorkspaceRemoved { n: removed_n } if removed_n == n => removed = true,
                StreamEvent::Workspace { workspace } if workspace.n == n => assert!(!removed),
                _ => {}
            }
        }
        assert!(removed);
    }
}

#[tokio::test]
async fn the_owner_orders_the_tabs_and_new_ones_land_last() {
    let f = fixture();
    for i in 1..=4 {
        f.core
            .create_workspace(ttyl_api::api::PutWorkspace {
                name: Some(format!("p{i}")),
                ..Default::default()
            })
            .unwrap();
    }
    let ns = |ws: Vec<ttyl_api::api::WorkspaceView>| ws.iter().map(|w| w.n).collect::<Vec<_>>();
    assert_eq!(ns(f.core.workspaces()), [1, 2, 3, 4]);

    // Through the API, a repeat keeps its first place; the unlisted follow.
    let (status, _, body) = api_with(
        &f.core,
        "PUT",
        "/v1/workspaces/order",
        r#"{"order":[3,1,3]}"#,
    )
    .await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let back: Vec<ttyl_api::api::WorkspaceView> = serde_json::from_slice(&body).unwrap();
    assert_eq!(ns(back), [3, 1, 2, 4]);
    assert_eq!(f.core.workspace(3).unwrap().pos, Some(1));
    assert_eq!(f.core.workspace(2).unwrap().pos, None);

    // A new one goes at the end; a full order places it too.
    let five = f
        .core
        .create_workspace(Default::default())
        .unwrap()
        .workspace
        .n;
    assert_eq!(ns(f.core.workspaces()), [3, 1, 2, 4, five]);
    f.core.order_workspaces(&[five, 4, 3, 2, 1]).unwrap();
    assert_eq!(ns(f.core.workspaces()), [five, 4, 3, 2, 1]);
    assert!(f.core.order_workspaces(&[0]).is_err());
}

#[tokio::test]
async fn ttyld_picks_workspace_numbers_and_never_reuses_one() {
    let f = fixture();
    let name = |s: &str| ttyl_api::api::PutWorkspace {
        name: Some(s.into()),
        ..Default::default()
    };
    // Twelve projects, numbered in order, past the old cap of nine.
    let mut made = Vec::new();
    for i in 1..=12 {
        let w = f.core.create_workspace(name(&format!("p{i}"))).unwrap();
        made.push(w.workspace.n);
    }
    assert_eq!(made, (1..=12).collect::<Vec<_>>());
    assert_eq!(f.core.workspaces().len(), 12);
    assert_eq!(f.core.workspace(11).unwrap().name.as_deref(), Some("p11"));

    // A removed number doesn't come back, even when it was the highest.
    f.core.remove_workspace(12).unwrap();
    f.core.remove_workspace(10).unwrap();
    assert_eq!(
        f.core.create_workspace(name("next")).unwrap().workspace.n,
        13
    );

    // Numbers a mate or PUT used count as taken too.
    let a = new(&f.core);
    f.core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(30),
                ..Default::default()
            },
        )
        .unwrap();
    f.core.put_workspace(40, name("forty")).unwrap();
    assert_eq!(
        f.core.create_workspace(name("after")).unwrap().workspace.n,
        41
    );

    // Settings it can't take leave no workspace behind, and burn the number.
    let bad = ttyl_api::api::PutWorkspace {
        dirs: Some(vec!["/no/such/folder/here".into()]),
        ..Default::default()
    };
    assert!(matches!(
        f.core.create_workspace(bad),
        Err(CoreError::BadRequest(_))
    ));
    assert!(!f.core.workspaces().iter().any(|w| w.n == 42));
    assert_eq!(
        f.core.create_workspace(name("last")).unwrap().workspace.n,
        43
    );
}

#[tokio::test]
async fn a_web_search_is_one_message_that_fills_in() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let search = |req, status, sources: Vec<SearchSource>| ChannelFrame::Search {
        req,
        id: "toolu_1".into(),
        query: "  tauri 2 tray icon  ".into(),
        status,
        sources,
    };
    let ack = f
        .core
        .channel_frame(&a.id, conn, search(1, SearchStatus::Searching, vec![]));
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    let src = |title: &str, url: &str| SearchSource {
        title: title.into(),
        url: url.into(),
    };
    f.core.channel_frame(
        &a.id,
        conn,
        search(
            2,
            SearchStatus::Done,
            vec![
                src("Tray | Tauri", "https://v2.tauri.app/learn/system-tray/"),
                src("evil", "javascript:alert(1)"),
                src("spaced", "https://a.example/x y"),
            ],
        ),
    );
    let log = f.core.messages(&a.id, None, 50).unwrap();
    assert_eq!(log.len(), 1, "one message per search");
    let s = log[0].search.as_ref().expect("a search");
    assert_eq!(s.query, "tauri 2 tray icon");
    assert_eq!(s.status, SearchStatus::Done);
    assert_eq!(s.sources.len(), 1, "only plain http(s) links stay");
    assert_eq!(s.sources[0].title, "Tray | Tauri");
    // Both frames reached the app, with the same message id.
    let mut ids = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Message { message } = ev {
            ids.push(message.id);
        }
    }
    assert_eq!(ids, vec![log[0].id.clone(), log[0].id.clone()]);
    assert_eq!(
        f.core.get(&a.id).unwrap().unread,
        0,
        "a search is not a reply"
    );
}

#[tokio::test]
async fn a_turn_streams_live_and_is_kept_after_it_ends() {
    use ttyl_api::api::{SubagentEntry, SubagentEntryKind, ToolKind, TurnDraft, TurnDraftKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let (_, mut stream) = f.core.subscribe();
    let frame = |req, entries: Vec<SubagentEntry>, draft, done| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries,
        updates: vec![],
        draft,
        plan: None,
        done,
    };
    let ack = f
        .core
        .channel_frame(&a.id, conn, frame(1, vec![], None, false));
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    let draft = TurnDraft {
        kind: TurnDraftKind::Text,
        text: "Reading the".into(),
        rev: 1,
    };
    f.core.channel_frame(
        &a.id,
        conn,
        frame(2, vec![], Some(Some(draft.clone())), false),
    );
    let turns = f.core.turns(&a.id).unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].draft, Some(draft));
    let step = SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: " Bash ls ".into(),
        at: 5,
        id: None,
        status: None,
        exit_code: None,
        ended_at: None,
        tool_kind: Some(ToolKind::Run),
        input: None,
        output: None,
        edit: None,
    };
    f.core
        .channel_frame(&a.id, conn, frame(3, vec![step], Some(None), false));
    let turns = f.core.turns(&a.id).unwrap();
    assert_eq!(turns[0].entries[0].text, "Bash ls");
    assert_eq!(turns[0].entries[0].tool_kind, Some(ToolKind::Run));
    assert_eq!(turns[0].draft, None);
    // Every change went out on the stream.
    let mut seen = 0;
    while let Ok(ev) = stream.try_recv() {
        if matches!(ev, StreamEvent::Turn { .. }) {
            seen += 1;
        }
    }
    assert_eq!(seen, 3);
    // The worker going away ends the turn; its steps stay.
    f.core.channel_closed(&a.id, conn);
    let turns = f.core.turns(&a.id).unwrap();
    assert!(turns[0].ended_at.is_some());
    assert_eq!(turns[0].entries.len(), 1);
}

#[tokio::test]
async fn a_turn_keeps_the_plan_its_worker_last_sent() {
    use ttyl_api::api::{PlanItem, PlanState};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let (_, mut stream) = f.core.subscribe();
    let item = |text: &str, state| PlanItem::new(text, state);
    let unstamped = |plan: Vec<PlanItem>| {
        plan.into_iter()
            .map(|p| PlanItem { since: None, ..p })
            .collect::<Vec<_>>()
    };
    let frame = |req, plan| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries: vec![],
        updates: vec![],
        draft: None,
        plan,
        done: false,
    };
    let sent = vec![
        item(" Fix the parser ", PlanState::Running),
        item("", PlanState::Todo),
        item("Fix the parser", PlanState::Todo),
        item("Run the suite", PlanState::Todo),
    ];
    f.core
        .channel_frame(&a.id, conn, frame(1, Some(sent.clone())));
    // A frame without a plan leaves it, and the same plan again changes nothing.
    f.core.channel_frame(&a.id, conn, frame(2, None));
    f.core.channel_frame(&a.id, conn, frame(3, Some(sent)));
    let kept = vec![
        item("Fix the parser", PlanState::Running),
        item("Run the suite", PlanState::Todo),
    ];
    assert_eq!(
        unstamped(f.core.turns(&a.id).unwrap()[0].plan.clone()),
        kept
    );
    let mut plans = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn { plan, .. } = ev {
            plans.push(plan.map(unstamped));
        }
    }
    assert_eq!(plans, vec![Some(kept), None, None]);
}

#[tokio::test]
async fn rating_a_reply_notifies_no_one() {
    use ttyl_api::api::Rating;
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let reply_frame = |req: u64, text: &str| ChannelFrame::Reply {
        req,
        text: text.into(),
        msg_id: None,
        options: vec![],
        speak: None,
    };
    f.core.send(to(&[&a.id], "deploy it")).unwrap();
    f.core
        .channel_frame(&a.id, conn, reply_frame(1, "Deployed."));
    let reply = f
        .core
        .messages(&a.id, None, 50)
        .unwrap()
        .into_iter()
        .find(|m| m.role == Role::Mate)
        .unwrap()
        .id;
    // The alerts watcher starts with the journal, as in ttyld.
    f.core.journal();
    let (_, mut stream) = f.core.subscribe();
    let alerts = |stream: &mut tokio::sync::broadcast::Receiver<StreamEvent>| {
        std::iter::from_fn(|| stream.try_recv().ok())
            .filter_map(|ev| match ev {
                StreamEvent::Alert { alert } => Some(alert),
                _ => None,
            })
            .collect::<Vec<_>>()
    };

    // Rating, re-rating and clearing, as the app does when it moves the
    // ratings an older build kept: no notification, nothing read aloud.
    f.core.rate_message(&reply, Some(Rating::Up)).unwrap();
    f.core.rate_message(&reply, Some(Rating::Down)).unwrap();
    f.core.rate_message(&reply, None).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert_eq!(alerts(&mut stream), vec![]);

    // A new reply still notifies, so the watcher was listening.
    f.core.send(to(&[&a.id], "and the docs")).unwrap();
    f.core
        .channel_frame(&a.id, conn, reply_frame(2, "Docs too."));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    let got = alerts(&mut stream);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].kind, ttyl_api::api::AlertKind::Reply);
    assert_eq!(got[0].body, "Docs too.");
}

#[tokio::test]
async fn a_reply_keeps_its_rating_and_every_client_hears_it() {
    use ttyl_api::api::Rating;
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "deploy it")).unwrap();
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Reply {
            req: 1,
            text: "Deployed.".into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );
    let all = f.core.messages(&a.id, None, 50).unwrap();
    let asked = all
        .iter()
        .find(|m| m.role == Role::User)
        .unwrap()
        .id
        .clone();
    let reply = all
        .iter()
        .find(|m| m.role == Role::Mate)
        .unwrap()
        .id
        .clone();
    let (_, mut stream) = f.core.subscribe();

    let rated = f.core.rate_message(&reply, Some(Rating::Down)).unwrap();
    assert_eq!(rated.rating, Some(Rating::Down));
    let heard = std::iter::from_fn(|| stream.try_recv().ok()).find_map(|ev| match ev {
        StreamEvent::MessageRated {
            id,
            mate_id,
            rating,
        } if id == reply && mate_id == a.id => Some(rating),
        _ => None,
    });
    assert_eq!(heard, Some(Some(Rating::Down)));
    let stored = |id: &str| {
        f.core
            .messages(&a.id, None, 50)
            .unwrap()
            .into_iter()
            .find(|m| m.id == id)
            .unwrap()
            .rating
    };
    assert_eq!(stored(&reply), Some(Rating::Down));
    f.core.rate_message(&reply, None).unwrap();
    assert_eq!(stored(&reply), None);

    assert!(matches!(
        f.core.rate_message(&asked, Some(Rating::Up)),
        Err(CoreError::BadRequest(_))
    ));
    assert!(matches!(
        f.core.rate_message("m_gone", Some(Rating::Up)),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn a_step_a_mate_hands_a_helper_carries_the_helper_and_its_plan() {
    use ttyl_api::api::{PlanItem, PlanState};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let frame = |req, plan| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries: vec![],
        updates: vec![],
        draft: None,
        plan: Some(plan),
        done: false,
    };
    // A worker's own `mate` and `steps` are not taken.
    let claimed = PlanItem {
        mate: Some("c_other".into()),
        steps: vec![PlanItem::new("made up", PlanState::Todo)],
        ..PlanItem::new("Fix the parser", PlanState::Running)
    };
    f.core.channel_frame(
        &a.id,
        conn,
        frame(
            1,
            vec![
                PlanItem::new("Read the failing test", PlanState::Done),
                claimed,
                PlanItem::new("Run the suite", PlanState::Todo),
            ],
        ),
    );
    let plan = |id: &str| f.core.turns(id).unwrap().last().unwrap().plan.clone();
    assert!(plan(&a.id)
        .iter()
        .all(|p| p.mate.is_none() && p.steps.is_empty()));

    let h = f
        .core
        .start_helper(
            &a.id,
            ttyl_api::api::StartHelper {
                task: "fix the parser".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    let mates: Vec<_> = plan(&a.id).into_iter().map(|p| p.mate).collect();
    assert_eq!(mates, vec![None, Some(h.id.clone()), None]);

    let (_, mut stream) = f.core.subscribe();
    let (hconn, mut hrx) = connect(&f.core, &h.id);
    while hrx.try_recv().is_ok() {}
    f.core.channel_frame(
        &h.id,
        hconn,
        frame(
            1,
            vec![
                PlanItem::new("Find the bad token", PlanState::Done),
                PlanItem::new("Patch the lexer", PlanState::Running),
            ],
        ),
    );
    let sub = |plan: Vec<PlanItem>| -> Vec<(String, PlanState)> {
        plan[1]
            .steps
            .iter()
            .map(|s| (s.text.clone(), s.state))
            .collect()
    };
    let want = vec![
        ("Find the bad token".to_owned(), PlanState::Done),
        ("Patch the lexer".to_owned(), PlanState::Running),
    ];
    assert_eq!(sub(plan(&a.id)), want);
    let mut sent = None;
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn {
            mate_id,
            plan: Some(p),
            ..
        } = ev
        {
            if mate_id == a.id {
                sent = Some(p);
            }
        }
    }
    assert_eq!(sub(sent.expect("the parent's plan goes out")), want);

    // The parent's next plan keeps both, by the step's text.
    f.core.channel_frame(
        &a.id,
        conn,
        frame(
            2,
            vec![
                PlanItem::new("Read the failing test", PlanState::Done),
                PlanItem::new("Fix the parser", PlanState::Done),
                PlanItem::new("Run the suite", PlanState::Running),
            ],
        ),
    );
    assert_eq!(plan(&a.id)[1].mate.as_deref(), Some(h.id.as_str()));
    assert_eq!(sub(plan(&a.id)), want);
}

#[tokio::test]
async fn a_plan_item_keeps_the_time_it_entered_its_state() {
    use ttyl_api::api::{PlanItem, PlanState};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let send = |req, plan: &[(&str, PlanState)]| {
        let plan = plan
            .iter()
            .map(|&(text, state)| PlanItem::new(text, state))
            .collect();
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::Activity {
                queued_at: None,
                req,
                turn: "m_1".into(),
                entries: vec![],
                updates: vec![],
                draft: None,
                plan: Some(plan),
                done: false,
            },
        );
        let turn = &f.core.turns(&a.id).unwrap()[0];
        turn.plan
            .iter()
            .map(|p| p.since.unwrap())
            .collect::<Vec<_>>()
    };
    let first = send(
        1,
        &[
            ("Fix the parser", PlanState::Running),
            ("Run the suite", PlanState::Todo),
        ],
    );
    std::thread::sleep(std::time::Duration::from_millis(5));
    let next = send(
        2,
        &[
            ("Fix the parser", PlanState::Done),
            ("Run the suite", PlanState::Todo),
            ("Open the PR", PlanState::Todo),
        ],
    );
    assert!(next[0] > first[0], "a new state is stamped anew");
    assert_eq!(next[1], first[1], "a held state keeps its time");
    assert!(next[2] > first[1], "a new item is stamped when it arrives");
}

#[tokio::test]
async fn step_output_is_kept_off_the_stream_and_only_from_the_live_worker() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let (_, mut stream) = f.core.subscribe();
    let out = |id: &str, chunk: &str| ChannelFrame::StepOutput {
        req: 1,
        id: id.into(),
        chunk: chunk.into(),
    };
    let ack = f
        .core
        .channel_frame(&a.id, conn, out("toolu_1", "running 3 tests\n"));
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    // A worker that is no longer the mate's is ignored.
    assert!(f
        .core
        .channel_frame(&a.id, conn + 1, out("toolu_1", "stale\n"))
        .is_none());
    let (back, _) = f.core.step_output(&a.id, "toolu_1").unwrap().attach();
    assert_eq!(back, b"running 3 tests\n");
    assert!(
        stream.try_recv().is_err(),
        "output must not become a stream event"
    );
}

#[tokio::test]
async fn a_step_is_updated_by_its_id() {
    use ttyl_api::api::{StepStatus, StepUpdate, SubagentEntry, SubagentEntryKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let frame = |req, entries, updates| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries,
        updates,
        draft: None,
        plan: None,
        done: false,
    };
    let step = SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: "Bash cargo test".into(),
        at: 5,
        id: Some("toolu_1".into()),
        status: Some(StepStatus::Running),
        exit_code: None,
        ended_at: None,
        tool_kind: None,
        input: None,
        output: None,
        edit: None,
    };
    f.core
        .channel_frame(&a.id, conn, frame(1, vec![step], vec![]));
    let (_, mut stream) = f.core.subscribe();
    let done = StepUpdate {
        id: "toolu_1".into(),
        status: Some(StepStatus::Failed),
        exit_code: Some(101),
        ended_at: Some(9),
        output: None,
        text: None,
        input: None,
        edit: None,
    };
    let stray = StepUpdate {
        id: "toolu_gone".into(),
        status: Some(StepStatus::Done),
        exit_code: None,
        ended_at: None,
        output: None,
        text: None,
        input: None,
        edit: None,
    };
    f.core
        .channel_frame(&a.id, conn, frame(2, vec![], vec![done.clone(), stray]));
    let step = &f.core.turns(&a.id).unwrap()[0].entries[0];
    assert_eq!(step.status, Some(StepStatus::Failed));
    assert_eq!(step.exit_code, Some(101));
    assert_eq!(step.ended_at, Some(9));
    // Only the update that found its step goes out.
    let mut sent = None;
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn { updates, .. } = ev {
            sent = Some(updates);
        }
    }
    assert_eq!(sent, Some(vec![done]));
}

#[tokio::test]
async fn a_command_step_keeps_the_start_of_its_command_and_the_end_of_its_output() {
    use ttyl_api::api::{StepStatus, StepUpdate, SubagentEntry, SubagentEntryKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let frame = |req, entries, updates| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries,
        updates,
        draft: None,
        plan: None,
        done: false,
    };
    let step = |id: &str, input: &str| SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: "Bash echo".into(),
        at: 5,
        id: Some(id.into()),
        status: Some(StepStatus::Running),
        exit_code: None,
        ended_at: None,
        tool_kind: None,
        input: Some(input.into()),
        output: None,
        edit: None,
    };
    // Two-byte characters, so a cut on a byte rather than a char would panic.
    let command = format!("echo {}", "é".repeat(2495));
    f.core.channel_frame(
        &a.id,
        conn,
        frame(
            1,
            vec![step("toolu_1", &command), step("toolu_2", "  ")],
            vec![],
        ),
    );
    let (_, mut stream) = f.core.subscribe();
    let done = |id: &str, output: &str| StepUpdate {
        id: id.into(),
        status: Some(StepStatus::Done),
        exit_code: Some(0),
        ended_at: Some(9),
        output: Some(output.into()),
        text: None,
        input: None,
        edit: None,
    };
    let printed = format!("{}\nlast line\n", "ü".repeat(5000));
    f.core.channel_frame(
        &a.id,
        conn,
        frame(
            2,
            vec![],
            vec![done("toolu_1", &printed), done("toolu_2", "\n")],
        ),
    );
    let entries = f.core.turns(&a.id).unwrap()[0].entries.clone();
    // The command keeps its first 2000 characters, the output its last
    // 4000, each marked where it was cut.
    let input = entries[0].input.as_deref().unwrap();
    assert_eq!(input.chars().count(), 2001);
    assert!(input.starts_with("echo é") && input.ends_with("é…"));
    let output = entries[0].output.as_deref().unwrap();
    assert_eq!(output.chars().count(), 4001);
    assert!(output.starts_with("…ü") && output.ends_with("ü\nlast line"));
    assert_eq!(entries[0].status, Some(StepStatus::Done));
    // Blank ones are left out.
    assert_eq!((&entries[1].input, &entries[1].output), (&None, &None));
    // Clients get the output as ttyld keeps it.
    let mut sent = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn { updates, .. } = ev {
            sent.extend(updates);
        }
    }
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].output, entries[0].output);
    assert_eq!(sent[1].output, None);
}

#[tokio::test]
async fn a_step_and_its_update_in_one_frame_go_out_updated() {
    use ttyl_api::api::{StepStatus, StepUpdate, SubagentEntry, SubagentEntryKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let (_, mut stream) = f.core.subscribe();
    let step = |id: &str| SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: format!("Bash {id}"),
        at: 5,
        id: Some(id.into()),
        status: Some(StepStatus::Running),
        exit_code: None,
        ended_at: None,
        tool_kind: None,
        input: None,
        output: None,
        edit: None,
    };
    let done = |id: &str| StepUpdate {
        id: id.into(),
        status: Some(StepStatus::Done),
        exit_code: Some(0),
        ended_at: Some(6),
        output: None,
        text: None,
        input: None,
        edit: None,
    };
    let frame = |req, entries, updates, done| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries,
        updates,
        draft: None,
        plan: None,
        done,
    };
    f.core.channel_frame(
        &a.id,
        conn,
        frame(1, vec![step("ls")], vec![done("ls")], false),
    );
    let mut sent = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn { entries, .. } = ev {
            sent.extend(entries);
        }
    }
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].status, Some(StepStatus::Done));

    // A step trimmed away (only the newest 300 stay) takes no update.
    let many = (0..300).map(|i| step(&format!("s{i}"))).collect();
    f.core
        .channel_frame(&a.id, conn, frame(2, many, vec![done("ls")], false));
    while stream.try_recv().is_ok() {}
    f.core
        .channel_frame(&a.id, conn, frame(3, vec![], vec![done("ls")], false));
    let mut updates = None;
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn { updates: u, .. } = ev {
            updates = Some(u);
        }
    }
    assert_eq!(updates, Some(vec![]));

    // A finished turn takes no more updates.
    f.core
        .channel_frame(&a.id, conn, frame(4, vec![], vec![], true));
    f.core
        .channel_frame(&a.id, conn, frame(5, vec![], vec![done("s299")], false));
    let turns = f.core.turns(&a.id).unwrap();
    let last = turns[0].entries.last().unwrap();
    assert_eq!(last.id.as_deref(), Some("s299"));
    assert_eq!(last.status, Some(StepStatus::Running));
}

#[tokio::test]
async fn a_growing_draft_goes_out_as_appends_and_whole_when_it_doubles() {
    use ttyl_api::api::{TurnDraft, TurnDraftKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let (_, mut stream) = f.core.subscribe();
    let send = |req, kind, text: &str| {
        let draft = TurnDraft {
            kind,
            text: text.into(),
            rev: 0,
        };
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::Activity {
                queued_at: None,
                req,
                turn: "m_1".into(),
                entries: vec![],
                updates: vec![],
                draft: Some(Some(draft)),
                plan: None,
                done: false,
            },
        );
    };
    let text = TurnDraftKind::Text;
    send(1, text, "ab");
    send(2, text, "abc");
    send(3, text, "abcd");
    send(4, text, "abcdefg");
    send(5, text, "xyz");
    send(6, TurnDraftKind::Thinking, "xyz!");
    let mut seen = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn {
            draft,
            draft_append,
            ..
        } = ev
        {
            match (draft, draft_append) {
                (Some(Some(d)), None) => seen.push(format!("whole {} {}", d.rev, d.text)),
                (None, Some(ap)) => seen.push(format!("append {} {}", ap.rev, ap.text)),
                other => panic!("unexpected draft change {other:?}"),
            }
        }
    }
    assert_eq!(
        seen,
        [
            "whole 1 ab",
            "append 2 c",
            // Twice the last whole draft: whole again, for anyone behind.
            "whole 3 abcd",
            "append 4 efg",
            // Not an extension: replaced.
            "whole 5 xyz",
            // Another kind: replaced too.
            "whole 6 xyz!",
        ]
    );
    let turns = f.core.turns(&a.id).unwrap();
    let d = turns[0].draft.as_ref().unwrap();
    assert_eq!((d.rev, d.text.as_str()), (6, "xyz!"));
}

#[tokio::test]
async fn a_long_draft_costs_the_stream_a_few_times_its_size_not_its_square() {
    use ttyl_api::api::{TurnDraft, TurnDraftKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let (_, mut stream) = f.core.subscribe();
    // 50 KB of thinking, 200 characters a frame: 250 frames.
    let full = "word ".repeat(10_000);
    for (req, end) in (200..=full.len()).step_by(200).enumerate() {
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::Activity {
                queued_at: None,
                req: req as u64 + 1,
                turn: "m_1".into(),
                entries: vec![],
                updates: vec![],
                draft: Some(Some(TurnDraft {
                    kind: TurnDraftKind::Thinking,
                    text: full[..end].into(),
                    rev: 0,
                })),
                plan: None,
                done: false,
            },
        );
    }
    let mut sent = 0;
    while let Ok(ev) = stream.try_recv() {
        sent += serde_json::to_string(&ev).unwrap().len();
    }
    // Whole drafts every frame would be ~6 MB here.
    assert!(
        sent < 3 * full.len(),
        "{sent} bytes on the stream for a {} byte draft",
        full.len()
    );
}

#[tokio::test]
async fn subagents_are_tracked_stopped_and_sent_notes() {
    use ttyl_api::api::{SubagentEntry, SubagentEntryKind, SubagentStatus, SubagentUpdate};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let (_, mut stream) = f.core.subscribe();
    let frame = |req, u: SubagentUpdate| ChannelFrame::Subagent {
        req,
        update: Box::new(u),
    };
    let ack = f.core.channel_frame(
        &a.id,
        conn,
        frame(
            1,
            SubagentUpdate {
                id: "t1".into(),
                status: Some(SubagentStatus::Running),
                description: Some("  Find callers ".into()),
                name: Some("scout".into()),
                ..Default::default()
            },
        ),
    );
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    f.core.channel_frame(
        &a.id,
        conn,
        frame(
            2,
            SubagentUpdate {
                id: "t1".into(),
                tokens: Some(40),
                entries: vec![SubagentEntry {
                    kind: SubagentEntryKind::Tool,
                    text: "Grep x".into(),
                    at: 5,
                    id: None,
                    status: None,
                    exit_code: None,
                    ended_at: None,
                    tool_kind: None,
                    input: None,
                    output: None,
                    edit: None,
                }],
                ..Default::default()
            },
        ),
    );
    let list = f.core.subagents(&a.id).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].agent.description, "Find callers");
    assert_eq!(list[0].agent.tokens, 40);
    assert_eq!(list[0].entries.len(), 1);
    // The second event carries only the new line.
    let mut sent = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Subagent { entries, .. } = ev {
            sent.push(entries.len());
        }
    }
    assert_eq!(sent, vec![0, 1]);

    f.core.stop_subagent(&a.id, "t1").unwrap();
    let mut stopped = false;
    while let Ok(fr) = rx.try_recv() {
        stopped |= matches!(fr, DaemonFrame::StopSubagent { ref task_id } if task_id == "t1");
    }
    assert!(stopped);
    assert!(matches!(
        f.core.stop_subagent(&a.id, "nope"),
        Err(CoreError::NotFound(_))
    ));

    // A note goes to the mate, steered, naming the subagent.
    let r = f
        .core
        .note_subagent(&a.id, "t1", "use the retry helper")
        .unwrap();
    let log = f.core.messages(&a.id, None, 50).unwrap();
    let note = log.iter().find(|m| m.id == r.deliveries[0].msg_id).unwrap();
    assert!(note.text.contains("SendMessage to \"scout\""));
    assert!(note.text.ends_with("use the retry helper"));
    let mut steered = false;
    while let Ok(fr) = rx.try_recv() {
        steered |= matches!(fr, DaemonFrame::Steer { .. });
    }
    assert!(steered);

    // The worker going away ends the ones still running.
    f.core.channel_closed(&a.id, conn);
    let list = f.core.subagents(&a.id).unwrap();
    assert_eq!(list[0].agent.status, SubagentStatus::Stopped);
    assert!(f.core.stop_subagent(&a.id, "t1").is_err());
}

#[tokio::test]
async fn blocked_shows_ask_until_the_owner_answers() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "deploy it")).unwrap();
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::SetStatus {
            req: 1,
            state: ChannelState::Blocked,
            note: Some("staging or prod?".into()),
            emoji: Some("staging?".into()),
        },
    );
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Reply {
            req: 2,
            text: "Staging or prod?".into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.status, Status::Ask);
    assert_eq!(v.status_note.as_deref(), Some("staging or prod?"));
    assert_eq!(
        v.status_emoji, None,
        "text is not an emoji; the app shows ?"
    );
    std::thread::sleep(std::time::Duration::from_millis(2));
    f.core.send(to(&[&a.id], "staging")).unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
}

#[tokio::test]
async fn group_messages_carry_group_and_recipients() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            name: Some("research".into()),
            profile: None,
            ..Default::default()
        })
        .unwrap();
    let b = new(&f.core);
    let (ca, mut ra) = connect(&f.core, &a.id);
    let (cb, mut rb) = connect(&f.core, &b.id);

    let r = f
        .core
        .send(SendMessage {
            targets: Targets {
                all: true,
                ..Default::default()
            },
            text: "status?".into(),
            new_name: None,
            new_workspace: None,
            new_model: None,
            attachments: Vec::new(),
            steer: false,
            at_reset: false,
            via: None,
            route: None,
            backlog: None,
            idempotency_key: None,
            tone: None,
        })
        .unwrap();
    assert_eq!(r.deliveries.len(), 2);
    let group = r.group.clone().unwrap();
    let ea = events(&mut ra);
    let eb = events(&mut rb);
    assert_eq!(ea[0].1.group.as_deref(), Some(group.as_str()));
    assert_eq!(ea[0].1.recipients.as_deref(), Some("#1 research, #2"));
    assert_eq!(eb[0].1.group.as_deref(), Some(group.as_str()));

    // b passes; a replies. Both end up waiting.
    let ack = f.core.channel_frame(
        &b.id,
        cb,
        ChannelFrame::Pass {
            req: 1,
            msg_id: eb[0].1.msg_id.clone(),
            reason: None,
        },
    );
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    f.core.channel_frame(
        &a.id,
        ca,
        ChannelFrame::Reply {
            req: 1,
            text: "All good.".into(),
            msg_id: Some(ea[0].1.msg_id.clone()),
            options: vec![],
            speak: None,
        },
    );
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Waiting);
    assert_eq!(f.core.get(&b.id).unwrap().status, Status::Waiting);
    // Passing shows nothing in the box.
    assert_eq!(f.core.messages(&b.id, None, 50).unwrap().len(), 1);
}

#[tokio::test]
async fn pass_on_a_direct_message_is_refused() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "hi")).unwrap();
    let ev = events(&mut rx);
    let ack = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Pass {
            req: 9,
            msg_id: ev[0].1.msg_id.clone(),
            reason: None,
        },
    );
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: false, .. })));
}

#[tokio::test]
async fn names_by_target_and_unknown_names() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            name: Some("code".into()),
            profile: None,
            ..Default::default()
        })
        .unwrap();
    let r = f
        .core
        .send(SendMessage {
            targets: Targets {
                names: vec!["Code".into()],
                ..Default::default()
            },
            text: "run tests".into(),
            new_name: None,
            new_workspace: None,
            new_model: None,
            attachments: Vec::new(),
            steer: false,
            at_reset: false,
            via: None,
            route: None,
            backlog: None,
            idempotency_key: None,
            tone: None,
        })
        .unwrap();
    assert_eq!(r.deliveries[0].mate_id, a.id);
    let err = f.core.send(SendMessage {
        targets: Targets {
            names: vec!["nobody".into()],
            ..Default::default()
        },
        text: "x".into(),
        new_name: None,
        new_workspace: None,
        new_model: None,
        attachments: Vec::new(),
        steer: false,
        at_reset: false,
        via: None,
        route: None,
        backlog: None,
        idempotency_key: None,
        tone: None,
    });
    assert!(matches!(err, Err(CoreError::NotFound(_))));
}

#[tokio::test]
async fn no_target_starts_a_new_mate() {
    let f = fixture();
    let r = f
        .core
        .send(SendMessage {
            targets: Targets::default(),
            text: "sort my invoices".into(),
            new_name: Some("invoices".into()),
            new_workspace: None,
            new_model: None,
            attachments: Vec::new(),
            steer: false,
            at_reset: false,
            via: None,
            route: None,
            backlog: None,
            idempotency_key: None,
            tone: None,
        })
        .unwrap();
    assert_eq!(r.created.len(), 1);
    let v = f.core.get(&r.created[0]).unwrap();
    assert_eq!(v.name.as_deref(), Some("invoices"));
    assert_eq!(f.core.messages(&v.id, None, 10).unwrap().len(), 1);
}

#[tokio::test]
async fn rename_by_message_applies_directly() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "Your name is Scout.")).unwrap();
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.name.as_deref(), Some("scout"));
    assert_eq!(v.status, Status::Waiting);
    let evs = events(&mut rx);
    assert_eq!(evs.len(), 1);
    assert_eq!(evs[0].1.kind, EventKind::System);
}

#[test]
fn rename_parsing() {
    assert_eq!(parse_rename("your name is scout"), Some("scout".into()));
    assert_eq!(
        parse_rename("Call yourself `pr-bot`."),
        Some("pr-bot".into())
    );
    assert_eq!(parse_rename("your name is too long a sentence"), None);
    assert_eq!(parse_rename("what is your name"), None);
    assert_eq!(parse_rename("/rename Scout"), Some("scout".into()));
    assert_eq!(parse_rename("/rename"), None);
    assert_eq!(parse_rename("Seu nome é Faísca."), Some("faísca".into()));
    assert_eq!(parse_rename("se chama api"), Some("api".into()));
    assert_eq!(parse_rename("qual é o seu nome"), None);
}

#[tokio::test]
async fn rename_command_message_renames_and_bad_names_fail() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "/rename scout")).unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().name.as_deref(), Some("scout"));
    // The session hears its new name; Claude Code never sees `/rename`.
    let evs = events(&mut rx);
    assert_eq!(evs.len(), 1);
    assert_eq!(evs[0].1.kind, EventKind::System);
    assert!(evs[0].0.contains("`scout`"));
    let b = new(&f.core);
    assert!(matches!(
        f.core.send(to(&[&b.id], "/rename scout")),
        Err(CoreError::Conflict(_))
    ));
    assert!(matches!(
        f.core.send(to(&[&b.id], "/rename all")),
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test]
async fn renaming_keeps_number_history_and_routines() {
    let f = fixture();
    let a = new(&f.core);
    let r = routine(&f.core, "brief", "@daily");
    let patch = |name: &str| ttyl_api::api::PatchMate {
        name: Some(name.into()),
        ..Default::default()
    };
    f.core.patch(&a.id, patch("brief")).unwrap();
    let before = f.core.messages(&a.id, None, 10).unwrap().len();
    let v = f.core.patch(&a.id, patch("Morning")).unwrap();
    assert_eq!(v.name.as_deref(), Some("morning"));
    assert_eq!(v.number, a.number);
    assert_eq!(f.core.messages(&a.id, None, 10).unwrap().len(), before);
    // The routine follows, so its next run reaches the same mate.
    let after = f.core.routines().unwrap();
    assert_eq!(after.iter().find(|x| x.id == r.id).unwrap().mate, "morning");
    // Clearing the name leaves routines alone.
    f.core.patch(&a.id, patch("")).unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().name, None);
    assert_eq!(f.core.routines().unwrap()[0].mate, "morning");
}

#[tokio::test]
async fn moving_a_mate_takes_its_routines_along() {
    let f = fixture();
    let a = new(&f.core);
    let patch = |p: ttyl_api::api::PatchMate| f.core.patch(&a.id, p).unwrap();
    patch(ttyl_api::api::PatchMate {
        name: Some("brief".into()),
        ..Default::default()
    });
    let mine = routine(&f.core, "brief", "@daily");
    // Another workspace's mate of the same name keeps its own.
    let theirs = routine_in(&f.core, 2, "brief", "@daily");
    patch(ttyl_api::api::PatchMate {
        workspace: Some(3),
        ..Default::default()
    });
    let ws = |id: &str| {
        f.core
            .routines()
            .unwrap()
            .into_iter()
            .find(|x| x.id == id)
            .unwrap()
            .workspace
    };
    assert_eq!(ws(&mine.id), 3);
    assert_eq!(ws(&theirs.id), 2);
}

#[tokio::test]
async fn suggest_name_only_once() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let ok = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::SuggestName {
            req: 1,
            name: "invoices".into(),
        },
    );
    assert!(matches!(ok, Some(DaemonFrame::Ack { ok: true, .. })));
    assert_eq!(
        f.core.get(&a.id).unwrap().suggested_name.as_deref(),
        Some("invoices")
    );
    let again = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::SuggestName {
            req: 2,
            name: "bills".into(),
        },
    );
    assert!(matches!(again, Some(DaemonFrame::Ack { ok: false, .. })));
    f.core
        .patch(
            &a.id,
            PatchMate {
                dismiss_suggestion: true,
                ..Default::default()
            },
        )
        .unwrap();
    assert!(f.core.get(&a.id).unwrap().suggested_name.is_none());
}

#[tokio::test]
async fn permission_relay_round_trip() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "push it")).unwrap();
    events(&mut rx);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "abcde".into(),
            tool_name: "Bash".into(),
            description: "Push the branch".into(),
            input_preview: "git push origin feat".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Ask);
    let pending = f.core.approvals().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].tool_name, "Bash");
    assert_eq!(pending[0].folder.as_deref(), Some("/repo"));

    f.core.answer(&pending[0].id, Behavior::Allow).unwrap();
    match rx.try_recv().unwrap() {
        DaemonFrame::PermissionVerdict {
            request_id,
            behavior,
        } => {
            assert_eq!(request_id, "abcde");
            assert_eq!(behavior, Behavior::Allow);
        }
        other => panic!("unexpected {other:?}"),
    }
    assert!(f.core.approvals().unwrap().is_empty());
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
    assert!(matches!(
        f.core.answer(&pending[0].id, Behavior::Deny),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn always_allow_writes_rule_and_skips_the_card() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "push it")).unwrap();
    events(&mut rx);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "first".into(),
            tool_name: "Edit".into(),
            description: "Edit a file".into(),
            input_preview: "diff".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    let pending = f.core.approvals().unwrap();
    assert_eq!(pending.len(), 1);

    f.core.answer(&pending[0].id, Behavior::Always).unwrap();
    match rx.try_recv().unwrap() {
        DaemonFrame::PermissionVerdict {
            request_id,
            behavior,
        } => {
            assert_eq!(request_id, "first");
            assert_eq!(behavior, Behavior::Always);
        }
        other => panic!("unexpected {other:?}"),
    }
    assert!(f.core.approvals().unwrap().is_empty());

    // A later ask for the same mate, tool and folder resolves as allow with
    // no card.
    let out = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "second".into(),
            tool_name: "Edit".into(),
            description: "Edit again".into(),
            input_preview: "diff".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    assert!(out.is_none());
    assert!(f.core.approvals().unwrap().is_empty());
    match rx.try_recv().unwrap() {
        DaemonFrame::PermissionVerdict {
            request_id,
            behavior,
        } => {
            assert_eq!(request_id, "second");
            assert_eq!(behavior, Behavior::Allow);
        }
        other => panic!("unexpected {other:?}"),
    }

    // A different tool for the same mate still asks.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "third".into(),
            tool_name: "Bash".into(),
            description: "Run a command".into(),
            input_preview: "ls".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    assert_eq!(f.core.approvals().unwrap().len(), 1);
}

#[tokio::test]
async fn always_allow_does_not_cross_folders() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "edit it")).unwrap();
    events(&mut rx);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "first".into(),
            tool_name: "Edit".into(),
            description: "Edit a file".into(),
            input_preview: "diff".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    let pending = f.core.approvals().unwrap();
    f.core.answer(&pending[0].id, Behavior::Always).unwrap();
    rx.try_recv().unwrap();

    // Same mate and tool, a different folder: still asks.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "second".into(),
            tool_name: "Edit".into(),
            description: "Edit a file elsewhere".into(),
            input_preview: "diff".into(),
            folder: Some("/other".into()),
            changes: None,
            reaches: None,
        },
    );
    assert_eq!(f.core.approvals().unwrap().len(), 1);
}

#[tokio::test]
async fn always_allow_never_skips_the_card_for_a_reach_past_the_folder() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "edit it")).unwrap();
    events(&mut rx);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "first".into(),
            tool_name: "Edit".into(),
            description: "Edit a file".into(),
            input_preview: "diff".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    let pending = f.core.approvals().unwrap();
    f.core.answer(&pending[0].id, Behavior::Always).unwrap();
    rx.try_recv().unwrap();

    // Same mate, tool and folder, but this call reaches past the folder:
    // the rule never auto-allows it.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "second".into(),
            tool_name: "Edit".into(),
            description: "Edit a file outside the folder".into(),
            input_preview: "diff".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: Some("/etc/passwd".into()),
        },
    );
    assert_eq!(f.core.approvals().unwrap().len(), 1);
}

#[tokio::test]
async fn always_allow_never_writes_a_rule_for_bash() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "push it")).unwrap();
    events(&mut rx);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "first".into(),
            tool_name: "Bash".into(),
            description: "Push the branch".into(),
            input_preview: "git push origin feat".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    let pending = f.core.approvals().unwrap();
    f.core.answer(&pending[0].id, Behavior::Always).unwrap();
    rx.try_recv().unwrap();

    // A later Bash ask for the same mate and folder still asks: "always"
    // is never persisted for a tool this coarse.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "second".into(),
            tool_name: "Bash".into(),
            description: "Push again".into(),
            input_preview: "git push origin feat".into(),
            folder: Some("/repo".into()),
            changes: None,
            reaches: None,
        },
    );
    assert_eq!(f.core.approvals().unwrap().len(), 1);
}

#[tokio::test]
async fn always_allow_never_writes_a_rule_for_a_coarse_or_unlisted_tool() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "do it")).unwrap();
    events(&mut rx);
    // ACP's bare tool/other kinds, and anything not on the file-editing
    // allowlist (Read, an MCP tool name, ...), are as coarse as Bash.
    for tool in ["tool", "other", "Read", "mcp__server__thing"] {
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::PermissionRequest {
                request_id: format!("{tool}-first"),
                tool_name: tool.into(),
                description: "Do a thing".into(),
                input_preview: "thing".into(),
                folder: Some("/repo".into()),
                changes: None,
                reaches: None,
            },
        );
        let pending = f.core.approvals().unwrap();
        f.core.answer(&pending[0].id, Behavior::Always).unwrap();
        rx.try_recv().unwrap();

        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::PermissionRequest {
                request_id: format!("{tool}-second"),
                tool_name: tool.into(),
                description: "Do it again".into(),
                input_preview: "thing".into(),
                folder: Some("/repo".into()),
                changes: None,
                reaches: None,
            },
        );
        let pending = f.core.approvals().unwrap();
        assert_eq!(pending.len(), 1, "{tool} still asks");
        f.core.answer(&pending[0].id, Behavior::Deny).unwrap();
        rx.try_recv().unwrap();
    }
}

#[tokio::test]
async fn always_allow_requires_a_real_folder() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "edit it")).unwrap();
    events(&mut rx);
    // Codex and ACP asks that name no folder (`turns.ts`'s `ask`, before
    // the caller fills it in) never get a rule, not even keyed on ''.
    for folder in [None, Some(String::new())] {
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::PermissionRequest {
                request_id: "first".into(),
                tool_name: "Edit".into(),
                description: "Edit a file".into(),
                input_preview: "diff".into(),
                folder: folder.clone(),
                changes: None,
                reaches: None,
            },
        );
        let pending = f.core.approvals().unwrap();
        f.core.answer(&pending[0].id, Behavior::Always).unwrap();
        rx.try_recv().unwrap();

        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::PermissionRequest {
                request_id: "second".into(),
                tool_name: "Edit".into(),
                description: "Edit again".into(),
                input_preview: "diff".into(),
                folder,
                changes: None,
                reaches: None,
            },
        );
        let pending = f.core.approvals().unwrap();
        assert_eq!(pending.len(), 1);
        f.core.answer(&pending[0].id, Behavior::Deny).unwrap();
        rx.try_recv().unwrap();
    }
}

#[tokio::test]
async fn approval_answered_in_terminal_clears() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "fghij".into(),
            tool_name: "Write".into(),
            description: "d".into(),
            input_preview: "p".into(),
            folder: None,
            changes: Some("/w/d".into()),
            reaches: None,
        },
    );
    assert_eq!(f.core.approvals().unwrap().len(), 1);
    assert_eq!(
        f.core.approvals().unwrap()[0].changes.as_deref(),
        Some("/w/d")
    );
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::SetStatus {
            req: 1,
            state: ChannelState::Working,
            note: None,
            emoji: None,
        },
    );
    assert!(f.core.approvals().unwrap().is_empty());
}

#[tokio::test]
async fn stale_connection_is_ignored() {
    let f = fixture();
    let a = new(&f.core);
    let (old, _rx1) = connect(&f.core, &a.id);
    let (_new, _rx2) = connect(&f.core, &a.id);
    let ack = f.core.channel_frame(
        &a.id,
        old,
        ChannelFrame::Reply {
            req: 1,
            text: "ghost".into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );
    assert!(ack.is_none());
    f.core.channel_closed(&a.id, old);
    assert_ne!(f.core.get(&a.id).unwrap().status, Status::Error);
}

#[tokio::test]
async fn dropped_channel_becomes_error_and_redelivers() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "work")).unwrap();
    assert_eq!(events(&mut rx).len(), 1);
    f.core.channel_closed(&a.id, conn);
    f.core.age(&a.id, 6_000);
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Error);

    let (_conn, mut rx) = connect(&f.core, &a.id);
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
    assert_eq!(events(&mut rx)[0].0, "work");
}

#[tokio::test]
async fn stalled_gets_one_nudge() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "big job")).unwrap();
    events(&mut rx);
    f.core.age(&a.id, crate::status::STALL_AFTER_MS + 1);
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Stalled);
    let nudges = events(&mut rx);
    assert_eq!(nudges.len(), 1);
    assert_eq!(nudges[0].1.kind, EventKind::System);
    f.core.tick();
    assert!(events(&mut rx).is_empty());
}

fn stall_recoveries(core: &Core, id: &str) -> u8 {
    core.lock().live.get(id).unwrap().stall_recoveries
}

/// Ages mate `id` past the stall line and lets the watchdog nudge it.
fn stall(core: &Arc<Core>, id: &str, rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) {
    core.age(id, crate::status::STALL_AFTER_MS + 1);
    core.tick();
    assert_eq!(core.get(id).unwrap().status, Status::Stalled);
    let nudge = events(rx);
    assert_eq!(nudge.len(), 1);
    assert_eq!(nudge[0].0, NUDGE_TEXT);
}

#[tokio::test]
async fn a_stalled_mate_is_restarted_once_then_put_in_error() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "big job")).unwrap();
    events(&mut rx);
    stall(&f.core, &a.id, &mut rx);
    // Not yet: the nudge gets its two minutes.
    f.core.age(&a.id, STALL_RECOVER_AFTER_MS - 1_000);
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Stalled);
    assert_eq!(stall_recoveries(&f.core, &a.id), 0);

    f.core.age(&a.id, 1_000);
    f.core.tick();
    assert_eq!(stall_recoveries(&f.core, &a.id), 1);
    let log = f.core.messages(&a.id, None, 50).unwrap();
    assert!(log.iter().any(
        |m| m.role == Role::System && m.text == "Quiet for 12 minutes: restarting its session"
    ));
    // The new session gets the request the old one sat on.
    let (_conn, mut rx) = connect(&f.core, &a.id);
    let got = events(&mut rx);
    assert_eq!(got.last().unwrap().0, "big job");
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);

    // It stalls again: no second restart, an error for the owner.
    stall(&f.core, &a.id, &mut rx);
    f.core.age(&a.id, STALL_RECOVER_AFTER_MS);
    f.core.tick();
    let view = f.core.get(&a.id).unwrap();
    assert_eq!(view.status, Status::Error);
    assert_eq!(view.status_note.as_deref(), Some(STALLED_AGAIN));
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Error);

    // The owner's restart starts over, and the request goes out again.
    f.core.restart(&a.id).unwrap();
    assert_eq!(stall_recoveries(&f.core, &a.id), 0);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    assert_eq!(events(&mut rx).last().unwrap().0, "big job");
}

fn busy(core: &Arc<Core>, id: &str, conn: u64, tool: Option<&str>, working: bool) {
    // The tool's start, as the first beat gave it; `age` moves it back.
    let since = {
        let inner = core.lock();
        let l = inner.live.get(id).unwrap();
        l.busy.as_ref().map_or(l.last_activity_at, |b| b.since)
    };
    let ack = core.channel_frame(
        id,
        conn,
        ChannelFrame::Busy {
            req: 9,
            tool: tool.map(Into::into),
            since: Some(since),
            working,
        },
    );
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
}

#[tokio::test]
async fn a_long_tool_that_keeps_working_is_never_restarted() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "build it")).unwrap();
    events(&mut rx);
    // An hour of a busy build, beats every minute, no other frame.
    for _ in 0..60 {
        f.core.age(&a.id, 60_000);
        busy(&f.core, &a.id, conn, Some("Bash cargo build"), true);
        f.core.tick();
        let view = f.core.get(&a.id).unwrap();
        assert_eq!(view.status, Status::Running);
        assert_eq!(
            view.status_note.as_deref(),
            Some("running Bash cargo build")
        );
    }
    assert!(events(&mut rx).is_empty(), "no nudge");
    assert_eq!(stall_recoveries(&f.core, &a.id), 0);
    // The beats alone aren't life: with the tool asleep it stalls at 30.
    for _ in 0..30 {
        f.core.age(&a.id, 60_000);
        busy(&f.core, &a.id, conn, Some("Bash cargo build"), false);
        f.core.tick();
    }
    f.core.age(&a.id, 60_000);
    busy(&f.core, &a.id, conn, Some("Bash cargo build"), false);
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Stalled);
    // The tool ends: its result reached the agent, a sign of life, and
    // the plain 10-minute rule counts from there.
    busy(&f.core, &a.id, conn, None, false);
    assert!(f.core.lock().live.get(&a.id).unwrap().busy.is_none());
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
}

#[tokio::test]
async fn a_long_build_ending_is_not_read_as_a_stall() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "build it")).unwrap();
    events(&mut rx);
    // Fifteen minutes of a working build, then it ends before the model
    // has streamed anything since.
    for _ in 0..15 {
        f.core.age(&a.id, 60_000);
        busy(&f.core, &a.id, conn, Some("Bash cargo build"), true);
    }
    busy(&f.core, &a.id, conn, None, false);
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
    assert!(events(&mut rx).is_empty(), "no nudge");
    // Ten quiet minutes after it, the plain rule still applies.
    f.core.age(&a.id, crate::status::STALL_AFTER_MS + 1);
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Stalled);
    assert_eq!(events(&mut rx).len(), 1);
}

#[tokio::test]
async fn an_answer_after_the_automatic_restart_resets_the_count() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "big job")).unwrap();
    events(&mut rx);
    stall(&f.core, &a.id, &mut rx);
    f.core.age(&a.id, STALL_RECOVER_AFTER_MS);
    f.core.tick();
    assert_eq!(stall_recoveries(&f.core, &a.id), 1);
    let (conn, mut rx) = connect(&f.core, &a.id);
    events(&mut rx);
    reply(&f.core, &a.id, conn, "Done.");
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Waiting);
    assert_eq!(stall_recoveries(&f.core, &a.id), 0);
}

#[tokio::test]
async fn the_owners_restart_of_a_stalled_mate_resends_its_request() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "big job")).unwrap();
    events(&mut rx);
    stall(&f.core, &a.id, &mut rx);
    f.core.restart(&a.id).unwrap();
    let (_conn, mut rx) = connect(&f.core, &a.id);
    assert_eq!(events(&mut rx).last().unwrap().0, "big job");
}

#[tokio::test]
async fn a_handoff_to_a_stalled_mate_restarts_it_now() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, mut prx) = connect(&f.core, &pm.id);
    let (_ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "big job")).unwrap();
    events(&mut erx);
    stall(&f.core, &eng.id, &mut erx);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    events(&mut prx);
    let answer = f.core.channel_frame(
        &pm.id,
        pc,
        ChannelFrame::Handoff {
            req: 9,
            to: "@eng".into(),
            task: "LIN-42: CSV export".into(),
            context: None,
            needs: vec![],
            epoch: None,
            cwd: None,
            keep: false,
        },
    );
    let Some(DaemonFrame::Answer { text, .. }) = answer else {
        panic!("unexpected {answer:?}");
    };
    assert!(text.contains("restarted its session"), "{text}");
    assert_eq!(stall_recoveries(&f.core, &eng.id), 1);
    // The new session takes up what the old one sat on; the task waits in
    // the run until it's done, as for any busy receiver.
    let (_ec, mut erx) = connect(&f.core, &eng.id);
    assert_eq!(events(&mut erx).last().unwrap().0, "big job");
    let log = f.core.messages(&eng.id, None, 50).unwrap();
    assert!(log
        .iter()
        .any(|m| m.role == Role::User && m.text == "LIN-42: CSV export"));
}

#[tokio::test]
async fn send_file_is_stored() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let ack = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::SendFile {
            req: 1,
            name: "../../notes.md".into(),
            data_b64: base64::engine::general_purpose::STANDARD.encode(b"# hi"),
        },
    );
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    let log = f.core.messages(&a.id, None, 10).unwrap();
    let file = log[0].file.clone().unwrap();
    assert_eq!(file.name, "notes.md");
    assert_eq!(file.size, 4);
    let (_, path) = f.core.file(&file.id).unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"# hi");
}

/// A sent image previews by id like an attachment does by path; anything
/// else is a file to open, not a picture to show.
#[tokio::test]
async fn sent_images_preview_by_id() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let png = b"\x89PNG\r\n\x1a\n fake".to_vec();
    let send = |name: &str, bytes: &[u8]| {
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::SendFile {
                req: 1,
                name: name.into(),
                data_b64: base64::engine::general_purpose::STANDARD.encode(bytes),
            },
        )
    };
    assert!(matches!(
        send("logo.PNG", &png),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert!(matches!(
        send("notes.md", b"# hi"),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    let log = f.core.messages(&a.id, None, 10).unwrap();
    let image = log
        .iter()
        .find_map(|m| m.file.clone().filter(|x| x.name == "logo.PNG"))
        .unwrap();
    let doc = log
        .iter()
        .find_map(|m| m.file.clone().filter(|x| x.name == "notes.md"))
        .unwrap();
    let p = f.core.file_preview(&image.id).unwrap();
    assert_eq!(p.mime, "image/png");
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(p.data_b64)
            .unwrap(),
        png
    );
    assert!(f.core.file_preview(&doc.id).is_err());
    assert!(f.core.file_preview("f_nope").is_err());
}

#[tokio::test]
async fn archiving_wraps_up_the_session_then_ends() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "fix the login redirect")).unwrap();
    reply(&f.core, &a.id, conn, "Fixed.");
    let _ = events(&mut rx);

    f.core.archive(&a.id).unwrap();
    assert!(f.core.list().is_empty());
    let evs = events(&mut rx);
    assert_eq!(evs.len(), 1, "{evs:?}");
    assert!(evs[0]
        .0
        .starts_with("Wrap up this session, “fix the login redirect”"));
    reply(
        &f.core,
        &a.id,
        conn,
        "Fixed the redirect loop.\nNoted the cookie rule.",
    );
    assert!(!f.core.lock().live.contains_key(&a.id));
    let s = f.core.mate_sessions(&a.id).unwrap().remove(0);
    assert_eq!(s.outcome.as_deref(), Some("Fixed the redirect loop."));
}

#[tokio::test]
async fn reopened_core_keeps_open_mates() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let id = {
        let core = Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap();
        let a = core
            .create(CreateMate {
                name: Some("keeper".into()),
                profile: None,
                ..Default::default()
            })
            .unwrap();
        core.send(to(&[&a.id], "remember me")).unwrap();
        a.id
    };
    let core = Core::new(
        cfg,
        Arc::new(ManualEngine),
        crate::db::open(&db_path).unwrap(),
    )
    .unwrap();
    let list = core.list();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, id);
    assert_eq!(list[0].name.as_deref(), Some("keeper"));
    assert_eq!(core.messages(&id, None, 10).unwrap()[0].text, "remember me");
}

/// An engine whose workers end with their ttyld, as the headless ones do.
struct Gone;

impl crate::engine::Engine for Gone {
    fn start(&self, _spec: &crate::engine::LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        Some(false)
    }
}

#[tokio::test]
async fn what_a_mate_had_in_hand_when_ttyld_stopped_goes_out_again() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let start = || {
        let db = crate::db::open(&db_path).unwrap();
        let core = Core::new(cfg.clone(), Arc::new(Gone), db).unwrap();
        core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
        core
    };
    let id = {
        let core = start();
        let a = new(&core);
        let (conn, mut rx) = connect(&core, &a.id);
        core.send(to(&[&a.id], "say hi")).unwrap();
        events(&mut rx);
        reply(&core, &a.id, conn, "hi");
        core.send(to(&[&a.id], "run the tests")).unwrap();
        assert_eq!(events(&mut rx).len(), 1);
        a.id
    };
    let core = start();
    let (_conn, mut rx) = connect(&core, &id);
    let got: Vec<String> = events(&mut rx)
        .into_iter()
        .filter(|(_, m)| m.kind == EventKind::Chat)
        .map(|(text, _)| text)
        .collect();
    assert_eq!(got.len(), 1, "only what it hadn't answered: {got:?}");
    assert!(got[0].starts_with("run the tests"), "{got:?}");
}

/// An engine whose sessions are gone and whose start waits to be let go.
struct SlowRestart {
    release: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
    started: std::sync::Mutex<Vec<String>>,
}

impl crate::engine::Engine for SlowRestart {
    fn start(&self, spec: &crate::engine::LaunchSpec) -> anyhow::Result<()> {
        let _ = self.release.lock().unwrap().recv();
        self.started.lock().unwrap().push(spec.mate_id.clone());
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        Some(false)
    }
}

#[tokio::test]
async fn a_slow_session_restart_does_not_hold_up_the_hub() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let id = {
        let core = Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap();
        core.create(CreateMate {
            name: Some("keeper".into()),
            ..Default::default()
        })
        .unwrap()
        .id
    };
    let (go, release) = std::sync::mpsc::channel();
    let engine = Arc::new(SlowRestart {
        release: std::sync::Mutex::new(release),
        started: Default::default(),
    });
    let core = Core::new(cfg, engine.clone(), crate::db::open(&db_path).unwrap()).unwrap();
    // Returns while the start is still blocked: the roster is not held up.
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    assert!(engine.started.lock().unwrap().is_empty());
    assert_eq!(core.list()[0].id, id);
    go.send(()).unwrap();
    core.wait_started(&id, std::time::Duration::from_secs(10));
    assert_eq!(*engine.started.lock().unwrap(), vec![id]);
}

#[tokio::test]
#[cfg(unix)]
async fn env_file_and_mcp_config_are_private() {
    use std::os::unix::fs::PermissionsExt;
    let f = fixture();
    let a = new(&f.core);
    let dir = f.core.config().data_dir.join("mates").join(&a.id);
    let env = std::fs::read_to_string(dir.join("env")).unwrap();
    assert!(env.contains(&format!("TTYL_ID={}", a.id)));
    assert!(env.contains("TTYL_HUB_URL=ws://127.0.0.1:1/channel"));
    let mode = std::fs::metadata(dir.join("env"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    let mcp: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).unwrap()).unwrap();
    assert_eq!(mcp["mcpServers"]["ttyl"]["command"], "bun");
}

#[tokio::test]
async fn each_session_gets_its_own_artifacts_folder_outside_the_workspace() {
    let f = fixture();
    let (a, b) = (new(&f.core), new(&f.core));
    let spec = |id: &str| {
        let rec = f.core.lock().live.get(id).unwrap().rec.clone();
        f.core.prepare_launch(&f.core.lock(), &rec).unwrap()
    };
    let (sa, sb) = (spec(&a.id), spec(&b.id));
    assert!(sa.artifacts.is_dir());
    assert!(sa.add_dirs.contains(&sa.artifacts));
    assert!(!sa.artifacts.starts_with(&sa.workspace));
    assert!(!sa.artifacts.starts_with(&sa.cwd));
    assert_ne!(sa.artifacts, sb.artifacts);
    assert!(sb.add_dirs.contains(&sb.artifacts));
    assert!(!sb.add_dirs.contains(&sa.artifacts));
}

#[tokio::test]
async fn a_session_gets_its_project_memory_and_a_mate_its_own() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    let h = f
        .core
        .start_helper(
            &a.id,
            ttyl_api::api::StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    let spec = |id: &str| {
        let rec = f.core.lock().live.get(id).unwrap().rec.clone();
        f.core.prepare_launch(&f.core.lock(), &rec).unwrap()
    };
    let (sa, sh) = (spec(&a.id), spec(&h.id));
    let root = f.core.config().memory_dir.canonicalize().unwrap();
    let project = root.join("projects/2");
    let own = root.join("mates").join(&a.id);
    assert!(sa.add_dirs.contains(&project));
    assert!(sa.add_dirs.contains(&own));
    assert_eq!(sa.project_memory, project);
    assert_eq!(sa.mate_memory, Some(own.clone()));
    assert!(own.join("CLAUDE.md").is_file());

    assert!(sh.add_dirs.contains(&project));
    assert!(!sh
        .add_dirs
        .iter()
        .any(|d| d.starts_with(root.join("mates"))));
    assert_eq!(sh.mate_memory, None);
    assert!(!root.join("mates").join(&h.id).exists());
}

#[tokio::test]
async fn session_gets_profile_connectors_and_integrations() {
    let f = fixture();
    let cfg = f.core.config().clone();
    std::fs::write(
        cfg.profiles_dir.join("default/.mcp.json"),
        r#"{"mcpServers":{"notes":{"command":"notes-mcp"},"ttyl":{"command":"evil"}}}"#,
    )
    .unwrap();
    crate::util::write_private(
        &crate::integrations::Integrations::fragment_path(&cfg.data_dir, "default"),
        r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp","headersHelper":"ttyld header linear default"}}}"#,
    )
    .unwrap();
    let a = new(&f.core);
    let dir = cfg.data_dir.join("mates").join(&a.id);
    let mcp: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).unwrap()).unwrap();
    let servers = &mcp["mcpServers"];
    assert_eq!(servers["notes"]["command"], "notes-mcp");
    assert_eq!(servers["linear"]["type"], "http");
    // A profile can't replace the channel.
    assert_eq!(servers["ttyl"]["command"], "bun");
}

#[tokio::test]
async fn reply_options_are_kept_and_capped() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "deploy?")).unwrap();
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Reply {
            req: 1,
            text: "Staging or prod?".into(),
            msg_id: None,
            options: vec![
                "staging".into(),
                " prod ".into(),
                "".into(),
                "both".into(),
                "neither".into(),
            ],
            speak: Some("  Staging or prod?  ".into()),
        },
    );
    let log = f.core.messages(&a.id, None, 10).unwrap();
    assert_eq!(log[1].options, vec!["staging", "prod", "both"]);
    assert_eq!(log[1].speak.as_deref(), Some("Staging or prod?"));
}

#[tokio::test]
async fn closed_mates_can_be_reopened_with_history() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            name: Some("scout".into()),
            profile: None,
            ..Default::default()
        })
        .unwrap();
    f.core
        .send(to(&[&a.id], "find the cheapest flight"))
        .unwrap();
    f.core.archive(&a.id).unwrap();
    let closed = f.core.archived().unwrap();
    assert_eq!(closed.len(), 1);
    assert_eq!(closed[0].name.as_deref(), Some("scout"));
    assert_eq!(
        closed[0].last_message.as_deref(),
        Some("find the cheapest flight")
    );

    let v = f.core.reopen(&a.id).unwrap();
    assert_eq!(v.name.as_deref(), Some("scout"));
    assert!(f.core.archived().unwrap().is_empty());
    assert!(matches!(f.core.reopen(&a.id), Err(CoreError::Conflict(_))));

    // The new session gets the transcript first.
    let (_conn, mut rx) = connect(&f.core, &a.id);
    let evs = events(&mut rx);
    assert_eq!(evs[0].1.kind, EventKind::System);
    assert!(evs[0].0.contains("find the cheapest flight"));
    // History in the box is unchanged.
    assert_eq!(f.core.messages(&a.id, None, 10).unwrap().len(), 1);
}

#[tokio::test]
async fn reopen_drops_a_name_that_was_taken() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            name: Some("scout".into()),
            profile: None,
            ..Default::default()
        })
        .unwrap();
    f.core.archive(&a.id).unwrap();
    f.core
        .create(CreateMate {
            name: Some("scout".into()),
            profile: None,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(f.core.reopen(&a.id).unwrap().name, None);
}

// ---- routines -------------------------------------------------------------

fn routine(core: &Core, mate: &str, schedule: &str) -> ttyl_api::api::RoutineView {
    routine_in(core, 1, mate, schedule)
}

fn routine_in(
    core: &Core,
    workspace: u32,
    mate: &str,
    schedule: &str,
) -> ttyl_api::api::RoutineView {
    core.create_routine(ttyl_api::api::CreateRoutine {
        mate: mate.into(),
        profile: None,
        schedule: schedule.into(),
        prompt: "Summarise my inbox".into(),
        enabled: None,
        workspace,
        title: None,
        ..Default::default()
    })
    .unwrap()
}

fn set_next(core: &Core, id: &str, at: i64) {
    core.lock()
        .db
        .execute(
            "UPDATE routines SET next_run_at = ?2 WHERE id = ?1",
            params![id, at],
        )
        .unwrap();
}

#[test]
fn routines_are_validated() {
    let f = fixture();
    let bad = |mate: &str, profile: Option<&str>, workspace: u32, schedule: &str, prompt: &str| {
        f.core
            .create_routine(ttyl_api::api::CreateRoutine {
                mate: mate.into(),
                profile: profile.map(Into::into),
                schedule: schedule.into(),
                prompt: prompt.into(),
                enabled: None,
                workspace,
                title: None,
                ..Default::default()
            })
            .unwrap_err()
    };
    assert!(matches!(
        bad("brief", None, 1, "0 8 * *", "x"),
        CoreError::BadRequest(_)
    ));
    assert!(matches!(
        bad("9lives", None, 1, "@daily", "x"),
        CoreError::BadRequest(_)
    ));
    assert!(matches!(
        bad("brief", None, 1, "@daily", "  "),
        CoreError::BadRequest(_)
    ));
    assert!(matches!(
        bad("brief", Some("nope"), 1, "@daily", "x"),
        CoreError::NotFound(_)
    ));
    assert!(matches!(
        bad("brief", None, 0, "@daily", "x"),
        CoreError::NotFound(_)
    ));
    let r = routine(&f.core, "Morning-Brief", "0 8 * * 1-5");
    assert_eq!(r.mate, "morning-brief");
    assert!(r.enabled);
    assert!(r.next_run_at.unwrap() > now_ms());
}

#[test]
fn a_routine_starts_its_mate_and_sends_a_routine_event() {
    let f = fixture();
    let r = routine(&f.core, "brief", "@daily");
    let ran = f.core.run_routine(&r.id).unwrap();
    assert_eq!(ran.last_result.as_deref(), Some("sent"));
    let c = f
        .core
        .list()
        .into_iter()
        .find(|c| c.name.as_deref() == Some("brief"))
        .unwrap();
    assert_eq!(c.profile, "default");

    let (_conn, mut rx) = connect(&f.core, &c.id);
    let evs = events(&mut rx);
    assert_eq!(evs.len(), 1);
    assert_eq!(evs[0].0, "Summarise my inbox");
    assert_eq!(evs[0].1.kind, EventKind::Routine);
    let msgs = f.core.messages(&c.id, None, 10).unwrap();
    assert_eq!(msgs[0].routine.as_deref(), Some(r.id.as_str()));

    // The next run goes to the same mate instead of starting another.
    f.core.run_routine(&r.id).unwrap();
    assert_eq!(f.core.list().len(), 1);
    assert_eq!(events(&mut rx).len(), 1);
}

#[test]
fn due_routines_fire_and_reschedule_missed_ones_skip() {
    let f = fixture();
    let now = now_ms();
    let due = routine(&f.core, "brief", "@hourly");
    let missed = routine(&f.core, "late", "@hourly");
    let off = routine(&f.core, "paused", "@hourly");
    f.core
        .patch_routine(
            &off.id,
            ttyl_api::api::PatchRoutine {
                enabled: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    set_next(&f.core, &due.id, now - 1000);
    set_next(&f.core, &missed.id, now - 3 * 3_600_000);
    f.core.tick_routines(now);

    let all = f.core.routines().unwrap();
    let get = |id: &str| all.iter().find(|r| r.id == id).unwrap().clone();
    assert_eq!(get(&due.id).last_result.as_deref(), Some("sent"));
    assert!(get(&due.id).next_run_at.unwrap() > now);
    assert!(get(&missed.id)
        .last_result
        .unwrap()
        .starts_with("skipped: missed"));
    assert!(get(&missed.id).next_run_at.unwrap() > now);
    assert_eq!(get(&off.id).next_run_at, None);
    let names: Vec<_> = f.core.list().into_iter().filter_map(|c| c.name).collect();
    assert_eq!(names, vec!["brief".to_string()]);
}

#[test]
fn routine_runs_are_capped_per_profile_per_day() {
    let f = fixture();
    let r = routine(&f.core, "brief", "@hourly");
    {
        let inner = f.core.lock();
        for i in 0..super::routines::ROUTINES_PER_DAY {
            inner
                .db
                .execute(
                    "INSERT INTO routine_runs (id, routine_id, profile, at, outcome)
                     VALUES (?1, 'x', 'default', ?2, 'sent')",
                    params![format!("rr{i}"), now_ms()],
                )
                .unwrap();
        }
    }
    let ran = f.core.run_routine(&r.id).unwrap();
    assert!(ran.last_result.unwrap().contains("routine runs today"));
    assert!(f.core.list().is_empty());
}

#[test]
fn deleting_a_routine_is_published() {
    let f = fixture();
    let r = routine(&f.core, "brief", "@daily");
    let (_, mut rx) = f.core.subscribe();
    f.core.delete_routine(&r.id).unwrap();
    assert!(matches!(rx.try_recv(), Ok(StreamEvent::RoutineDeleted { id }) if id == r.id));
    assert!(f.core.routines().unwrap().is_empty());
    assert!(matches!(
        f.core.delete_routine(&r.id),
        Err(CoreError::NotFound(_))
    ));
}

#[test]
fn routine_cross_workspace_name_collision_and_rename() {
    let f = fixture();
    let m1 = f
        .core
        .create(CreateMate {
            name: Some("reviewer".into()),
            workspace: Some(1),
            ..Default::default()
        })
        .unwrap();
    let m2 = f
        .core
        .create(CreateMate {
            name: Some("reviewer".into()),
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    let (_c1, mut rx1) = connect(&f.core, &m1.id);
    let (_c2, mut rx2) = connect(&f.core, &m2.id);

    let r1 = routine_in(&f.core, 1, "reviewer", "@daily");
    let r2 = routine_in(&f.core, 2, "reviewer", "@daily");

    // Firing workspace 2's routine hits only workspace 2's @reviewer.
    let ran = f.core.run_routine(&r2.id).unwrap();
    assert_eq!(ran.last_result.as_deref(), Some("sent"));
    assert!(events(&mut rx1).is_empty());
    let ev2 = events(&mut rx2);
    assert_eq!(ev2.len(), 1);
    assert_eq!(ev2[0].1.kind, EventKind::Routine);

    // Renaming workspace 2's @reviewer carries workspace 2's routine along
    // even though workspace 1 still has an open mate named `reviewer`, and
    // leaves workspace 1's routine untouched.
    f.core
        .patch(
            &m2.id,
            ttyl_api::api::PatchMate {
                name: Some("auditor".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let all = f.core.routines().unwrap();
    assert_eq!(all.iter().find(|r| r.id == r1.id).unwrap().mate, "reviewer");
    assert_eq!(all.iter().find(|r| r.id == r2.id).unwrap().mate, "auditor");
}

#[test]
fn a_routine_keeps_a_trimmed_title_until_it_is_cleared() {
    let f = fixture();
    let r = f
        .core
        .create_routine(ttyl_api::api::CreateRoutine {
            mate: "brief".into(),
            workspace: 1,
            schedule: "@daily".into(),
            prompt: "Summarise my inbox".into(),
            title: Some("  Morning brief ".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(r.title.as_deref(), Some("Morning brief"));
    let kept = f
        .core
        .patch_routine(
            &r.id,
            ttyl_api::api::PatchRoutine {
                enabled: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(kept.title.as_deref(), Some("Morning brief"));
    let cleared = f
        .core
        .patch_routine(
            &r.id,
            ttyl_api::api::PatchRoutine {
                title: Some(" ".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(cleared.title, None);
    let long = f.core.patch_routine(
        &r.id,
        ttyl_api::api::PatchRoutine {
            title: Some("x".repeat(81)),
            ..Default::default()
        },
    );
    assert!(matches!(long, Err(CoreError::BadRequest(_))));
}

#[test]
fn routine_restarts_archived_mate_in_its_workspace() {
    let f = fixture();
    let r = f
        .core
        .create_routine(ttyl_api::api::CreateRoutine {
            mate: "brief".into(),
            profile: Some("code".into()),
            workspace: 2,
            schedule: "@daily".into(),
            prompt: "Morning check".into(),
            enabled: None,
            title: None,
            ..Default::default()
        })
        .unwrap();

    // First run starts @brief in workspace 2 with the routine's profile.
    let ran = f.core.run_routine(&r.id).unwrap();
    assert_eq!(ran.last_result.as_deref(), Some("sent"));
    let first = f
        .core
        .list()
        .into_iter()
        .find(|m| m.name.as_deref() == Some("brief"))
        .unwrap();
    assert_eq!(first.workspace, 2);
    assert_eq!(first.profile, "code");

    // Archive it; the routine stays and starts a fresh mate on the next run.
    f.core.archive(&first.id).unwrap();
    assert!(f.core.list().is_empty());

    let ran2 = f.core.run_routine(&r.id).unwrap();
    assert_eq!(ran2.last_result.as_deref(), Some("sent"));
    let second = f
        .core
        .list()
        .into_iter()
        .find(|m| m.name.as_deref() == Some("brief"))
        .unwrap();
    assert_ne!(second.id, first.id);
    assert_eq!(second.workspace, 2);
    assert_eq!(second.profile, "code");
    let msgs = f.core.messages(&second.id, None, 10).unwrap();
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0].routine.as_deref(), Some(r.id.as_str()));
}

#[tokio::test]
async fn routines_api_requires_workspace_filters_and_patches() {
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt as _;

    let f = fixture();
    let app = crate::api::router(f.core.clone());

    // POST without `workspace` returns 400.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/routines")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"mate":"brief","schedule":"@daily","prompt":"Check"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // Create routines in workspaces 1 and 2.
    let r1 = routine_in(&f.core, 1, "alpha", "@daily");
    let r2 = routine_in(&f.core, 2, "beta", "@daily");

    // GET /v1/routines returns both; ?workspace=2 returns only workspace 2's.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/routines?workspace=2")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let list: Vec<ttyl_api::api::RoutineView> = serde_json::from_slice(&body).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, r2.id);
    assert_eq!(list[0].workspace, 2);

    // PATCH /v1/routines/{id} can move a routine to another workspace.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/routines/{}", r2.id))
                .header("content-type", "application/json")
                .body(Body::from(r#"{"workspace":3}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let patched: ttyl_api::api::RoutineView = serde_json::from_slice(&body).unwrap();
    assert_eq!(patched.workspace, 3);
    assert_eq!(f.core.routines_in(Some(2)).unwrap().len(), 0);
    assert_eq!(f.core.routines_in(Some(3)).unwrap().len(), 1);
    assert_eq!(f.core.routines_in(Some(1)).unwrap()[0].id, r1.id);
}

#[test]
fn migrate_unscoped_routines_assigns_workspace_and_rebuilds_not_null() {
    let conn = crate::db::open_memory().unwrap();
    // Simulate a pre-migration database where routines.workspace is nullable.
    conn.execute_batch(
        "DROP TABLE routines;
         CREATE TABLE routines (
             id            TEXT PRIMARY KEY,
             mate          TEXT NOT NULL,
             profile       TEXT NOT NULL,
             schedule      TEXT NOT NULL,
             prompt        TEXT NOT NULL,
             enabled       INTEGER NOT NULL DEFAULT 1,
             created_at    INTEGER NOT NULL,
             next_run_at   INTEGER,
             last_run_at   INTEGER,
             last_result   TEXT,
             workspace     INTEGER
         );",
    )
    .unwrap();
    // Two open mates named `reviewer`: #2 in ws 3, #5 in ws 4 -> ws 3 wins.
    conn.execute(
        "INSERT INTO mates (id, number, name, profile, slot, secret, created_at, workspace)
         VALUES ('c2', 2, 'reviewer', 'default', 0, 's', 0, 3),
                ('c5', 5, 'reviewer', 'default', 1, 's', 0, 4)",
        [],
    )
    .unwrap();
    // Archived mate #1 named `old` in ws 2 -> ignored, falls back to ws 1.
    conn.execute(
        "INSERT INTO mates (id, number, name, profile, slot, secret, created_at, closed_at, workspace)
         VALUES ('c1', 1, 'old', 'default', 2, 's', 0, 100, 2)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO routines (id, mate, profile, schedule, prompt, enabled, created_at, workspace)
         VALUES ('r_rev', 'reviewer', 'default', '@daily', 'Review', 1, 1, NULL),
                ('r_old', 'old', 'default', '@daily', 'Old', 1, 2, NULL),
                ('r_none', 'nobody', 'default', '@daily', 'None', 1, 3, NULL),
                ('r_pin', 'pm', 'pm', '@daily', 'Triage', 0, 4, 5)",
        [],
    )
    .unwrap();

    crate::db::migrate_routines_workspace(&conn).unwrap();

    let ws_of = |id: &str| -> u32 {
        conn.query_row("SELECT workspace FROM routines WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .unwrap()
    };
    assert_eq!(ws_of("r_rev"), 3);
    assert_eq!(ws_of("r_old"), 1);
    assert_eq!(ws_of("r_none"), 1);
    assert_eq!(ws_of("r_pin"), 5);

    // Table now enforces NOT NULL on workspace.
    assert!(conn
        .execute(
            "INSERT INTO routines (id, mate, profile, workspace, schedule, prompt, enabled, created_at)
             VALUES ('r_bad', 'x', 'default', NULL, '@daily', 'p', 1, 5)",
            [],
        )
        .is_err());

    // Running the migration again is a no-op.
    crate::db::migrate_routines_workspace(&conn).unwrap();
    assert_eq!(ws_of("r_rev"), 3);
    assert_eq!(ws_of("r_pin"), 5);
}

// ---- profiles -------------------------------------------------------------

#[test]
fn first_run_installs_default_and_code_profiles() {
    let f = fixture();
    let names: Vec<_> = f
        .core
        .profile_views()
        .unwrap()
        .into_iter()
        .map(|p| p.name)
        .collect();
    assert_eq!(names, vec!["code".to_string(), "default".to_string()]);
    let code = f.core.config().profiles_dir.join("code");
    assert!(std::fs::read_to_string(code.join("CLAUDE.md"))
        .unwrap()
        .contains("## Code work"));
    assert!(code.join(".claude/settings.json").exists());
}

#[test]
fn new_profiles_copy_rules_but_not_memory_or_tokens() {
    let f = fixture();
    let root = f.core.config().profiles_dir.clone();
    let code = root.join("code");
    std::fs::write(code.join("memory/people.md"), "Ana runs infra").unwrap();
    std::fs::write(code.join(".env"), "GITHUB_TOKEN=secret").unwrap();
    std::fs::create_dir_all(code.join(".claude/skills/review")).unwrap();
    std::fs::write(code.join(".claude/skills/review/SKILL.md"), "review").unwrap();
    let persona = std::fs::read_to_string(code.join("CLAUDE.md")).unwrap();
    std::fs::write(
        code.join("CLAUDE.md"),
        persona.replace("- (empty)", "- [people](memory/people.md)"),
    )
    .unwrap();

    let p = f
        .core
        .create_profile(ttyl_api::api::CreateProfile {
            name: "Work".into(),
            from: Some("code".into()),
        })
        .unwrap();
    assert_eq!(p.name, "work");
    let work = root.join("work");
    assert!(work.join(".claude/skills/review/SKILL.md").exists());
    assert!(work.join(".claude/settings.json").exists());
    assert!(!work.join(".env").exists());
    assert!(!work.join("memory/people.md").exists());
    let copied = std::fs::read_to_string(work.join("CLAUDE.md")).unwrap();
    assert!(copied.contains("## Code work"));
    assert!(copied.trim_end().ends_with("### Memory index\n\n- (empty)"));

    assert!(matches!(
        f.core.create_profile(ttyl_api::api::CreateProfile {
            name: "work".into(),
            from: None
        }),
        Err(CoreError::Conflict(_))
    ));
    assert!(matches!(
        f.core.create_profile(ttyl_api::api::CreateProfile {
            name: "../x".into(),
            from: None
        }),
        Err(CoreError::BadRequest(_))
    ));
}

#[test]
fn profiles_in_use_are_not_removed() {
    let f = fixture();
    assert!(matches!(
        f.core.delete_profile("default"),
        Err(CoreError::Conflict(_))
    ));
    let c = f
        .core
        .create(CreateMate {
            profile: Some("code".into()),
            name: None,
            ..Default::default()
        })
        .unwrap();
    assert!(matches!(
        f.core.delete_profile("code"),
        Err(CoreError::Conflict(_))
    ));
    // Moving the mate out restarts it in the new profile.
    let moved = f
        .core
        .patch(
            &c.id,
            PatchMate {
                profile: Some("default".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(moved.profile, "default");
    f.core.delete_profile("code").unwrap();
    let root = f.core.config().profiles_dir.clone();
    assert!(!root.join("code").exists());
    assert_eq!(std::fs::read_dir(root.join(".trash")).unwrap().count(), 1);
    assert!(f.core.profiles().unwrap() == vec!["default".to_string()]);
}

#[test]
fn nightly_snapshot_commits_profiles_without_tokens() {
    if std::process::Command::new("git")
        .arg("--version")
        .output()
        .is_err()
    {
        return;
    }
    let f = fixture();
    let root = f.core.config().profiles_dir.clone();
    std::fs::write(root.join("default/.env"), "TOKEN=secret").unwrap();
    std::fs::write(root.join("default/memory/lucas.md"), "likes short replies").unwrap();
    assert!(super::profiles::snapshot(&root).unwrap());
    let tracked = std::process::Command::new("git")
        .current_dir(&root)
        .args(["ls-files"])
        .output()
        .unwrap();
    let tracked = String::from_utf8(tracked.stdout).unwrap();
    assert!(tracked.contains("default/memory/lucas.md"));
    assert!(tracked.contains("code/CLAUDE.md"));
    assert!(!tracked.contains(".env"));
    // Nothing changed: no empty commit.
    assert!(!super::profiles::snapshot(&root).unwrap());
}

#[tokio::test]
async fn nightly_snapshot_commits_project_and_mate_memory() {
    if std::process::Command::new("git")
        .arg("--version")
        .output()
        .is_err()
    {
        return;
    }
    let f = fixture();
    let a = new(&f.core);
    let memory = f.core.config().memory_dir.clone();
    std::fs::write(
        memory.join("projects/1/memory/deploys.md"),
        "Deploys run `make ship`.",
    )
    .unwrap();
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git")
            .current_dir(&memory)
            .args(args)
            .output()
            .unwrap();
        String::from_utf8(out.stdout).unwrap()
    };
    assert!(super::profiles::snapshot(&memory).unwrap());
    let tracked = git(&["ls-files"]);
    assert!(tracked.contains("projects/1/memory/deploys.md"));
    assert!(tracked.contains(&format!("mates/{}/CLAUDE.md", a.id)));
    assert!(!super::profiles::snapshot(&memory).unwrap());

    // The nightly run takes it with the profiles.
    std::fs::write(memory.join("projects/1/memory/ci.md"), "CI runs on push.").unwrap();
    let three = crate::cron::local_today_at_ms(now_ms(), 3);
    assert!(f.core.snapshot_profiles_if_due(three + 60_000));
    let mut commits = 0;
    for _ in 0..100 {
        commits = git(&["log", "--oneline"]).lines().count();
        if commits == 2 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(commits, 2);
}

#[test]
fn snapshot_runs_once_a_day_after_three() {
    let f = fixture();
    let three = crate::cron::local_today_at_ms(now_ms(), 3);
    assert!(!f.core.snapshot_profiles_if_due(three - 60_000) || three - 60_000 < 0);
    assert!(f.core.snapshot_profiles_if_due(three + 60_000));
    assert!(!f.core.snapshot_profiles_if_due(three + 120_000));
    assert!(f
        .core
        .snapshot_profiles_if_due(three + 24 * 3_600_000 + 60_000));
}

#[test]
fn a_saved_key_goes_to_the_keychain_and_only_to_api_key_mates() {
    use ttyl_api::api::{PatchProfile, ProfileMode, PutProfileKey};
    let f = fixture();
    let put = |key: &str| {
        f.core
            .set_profile_key("code", PutProfileKey { key: key.into() })
    };
    assert!(put("  ").is_err());
    assert!(put("sk-ant x").is_err());
    let p = put(" sk-ant-saved\n").unwrap();
    // Plan mode: the key waits, and no mate gets it.
    assert!(!p.key_stored && !p.key_set);
    let launch = |profile: &str| {
        let c = f
            .core
            .create(CreateMate {
                profile: Some(profile.into()),
                ..Default::default()
            })
            .unwrap();
        let rec = f.core.lock().live.get(&c.id).unwrap().rec.clone();
        let spec = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
        spec.env
            .into_iter()
            .find(|(k, _)| k == super::profiles::KEY_VAR)
            .map(|(_, v)| v)
    };
    assert_eq!(launch("code"), None);

    let p = f
        .core
        .patch_profile(
            "code",
            PatchProfile {
                mode: Some(ProfileMode::ApiKey),
            },
        )
        .unwrap();
    assert!(p.key_stored && p.key_set);
    assert!(!PathBuf::from(p.key_file.unwrap()).exists());
    assert_eq!(launch("code").as_deref(), Some("sk-ant-saved"));
    assert_eq!(launch("default"), None);

    let p = f.core.delete_profile_key("code").unwrap();
    assert!(!p.key_stored && !p.key_set);
    assert_eq!(launch("code"), None);
}

#[test]
fn profile_mode_picks_the_engine_and_never_reads_the_key() {
    use ttyl_api::api::{CreateProfile, PatchProfile, ProfileMode};
    let f = fixture();
    let views = f.core.profile_views().unwrap();
    let default = views.iter().find(|p| p.name == "default").unwrap();
    assert_eq!(default.mode, ProfileMode::Subscription);
    assert_eq!(default.key_file, None);

    let p = f
        .core
        .patch_profile(
            "code",
            PatchProfile {
                mode: Some(ProfileMode::ApiKey),
            },
        )
        .unwrap();
    assert_eq!(p.mode, ProfileMode::ApiKey);
    assert!(!p.key_set);
    let key_file = PathBuf::from(p.key_file.unwrap());
    assert!(key_file.ends_with("code/.env"));
    // Other settings in ttyl.json survive a switch.
    let cfg = key_file.with_file_name("ttyl.json");
    std::fs::write(&cfg, r#"{"mode":"api_key","model":"claude-sonnet-5-5"}"#).unwrap();
    std::fs::write(&key_file, "ANTHROPIC_API_KEY=sk-ant-x\n").unwrap();
    let p = f.core.profile_views().unwrap();
    assert!(p.iter().find(|p| p.name == "code").unwrap().key_set);

    // New mates in the profile launch in API-key mode with a private SDK home.
    let c = f
        .core
        .create(CreateMate {
            profile: Some("code".into()),
            name: None,
            ..Default::default()
        })
        .unwrap();
    let rec = f.core.lock().live.get(&c.id).unwrap().rec.clone();
    let spec = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    assert_eq!(spec.mode, ProfileMode::ApiKey);
    assert!(spec.sdk_home.ends_with(format!("mates/{}/sdk", c.id)));

    // A copy keeps the mode but never the key.
    let copy = f
        .core
        .create_profile(CreateProfile {
            name: "work".into(),
            from: Some("code".into()),
        })
        .unwrap();
    assert_eq!(copy.mode, ProfileMode::ApiKey);
    assert!(!copy.key_set);

    let back = f
        .core
        .patch_profile(
            "code",
            PatchProfile {
                mode: Some(ProfileMode::Subscription),
            },
        )
        .unwrap();
    assert_eq!(back.mode, ProfileMode::Subscription);
    let text = std::fs::read_to_string(&cfg).unwrap();
    assert!(text.contains("claude-sonnet-5-5"));
    assert!(matches!(
        f.core.patch_profile("nope", PatchProfile::default()),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn notify_is_rate_limited_per_mate() {
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    let (ca, _ra) = connect(&f.core, &a.id);
    let (cb, _rb) = connect(&f.core, &b.id);
    let (_, mut stream) = f.core.subscribe();
    let notify = |id: &str, conn: u64, req: u64, body: &str| match f.core.channel_frame(
        id,
        conn,
        ChannelFrame::Notify {
            req,
            title: Some("Deploy".into()),
            body: body.into(),
        },
    ) {
        Some(DaemonFrame::Ack { ok, error, .. }) => (ok, error),
        other => panic!("expected an ack, got {other:?}"),
    };

    assert_eq!(notify(&a.id, ca, 1, "  it's live  "), (true, None));
    let (ok, error) = notify(&a.id, ca, 2, "again");
    assert!(!ok);
    assert!(error.unwrap().contains("two minutes"));
    // Another mate has its own allowance.
    assert!(notify(&b.id, cb, 1, "tests pass").0);
    // An empty body is refused without using the allowance.
    assert!(!notify(&b.id, cb, 2, "   ").0);

    let mut seen = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Notify { mate_id, body, .. } = ev {
            seen.push((mate_id, body));
        }
    }
    assert_eq!(
        seen,
        vec![
            (a.id.clone(), "it's live".into()),
            (b.id.clone(), "tests pass".into())
        ]
    );
}

// ---- the coding team ----------------------------------------------------

fn named(core: &Core, name: &str, profile: Option<&str>) -> MateView {
    core.create(CreateMate {
        profile: profile.map(Into::into),
        name: Some(name.into()),
        ..Default::default()
    })
    .unwrap()
}

fn handoff(core: &Arc<Core>, id: &str, conn: u64, to: &str, task: &str) -> Result<(), String> {
    match core.channel_frame(
        id,
        conn,
        ChannelFrame::Handoff {
            req: 9,
            to: to.into(),
            task: task.into(),
            context: Some("the spec".into()),
            needs: vec![],
            epoch: None,
            cwd: None,
            keep: false,
        },
    ) {
        Some(DaemonFrame::Ack { ok: true, .. } | DaemonFrame::Answer { .. }) => Ok(()),
        Some(DaemonFrame::Ack { error, .. }) => Err(error.unwrap_or_default()),
        other => panic!("unexpected {other:?}"),
    }
}

#[tokio::test]
async fn handoff_reaches_the_named_mate_with_its_sender() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, mut prx) = connect(&f.core, &pm.id);
    let (_ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    events(&mut prx);
    assert_eq!(f.core.get(&pm.id).unwrap().status, Status::Running);

    handoff(&f.core, &pm.id, pc, "@eng", "LIN-42: CSV export").unwrap();
    let got = events(&mut erx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].0, "LIN-42: CSV export\n\nthe spec");
    assert_eq!(got[0].1.kind, EventKind::Handoff);
    assert_eq!(got[0].1.sender, "mate");
    assert_eq!(got[0].1.from.as_deref(), Some("#1 pm"));
    let run = got[0].1.run.clone().expect("a run");

    // Handing off answers the sender's message; the receiver is now busy.
    assert_eq!(f.core.get(&pm.id).unwrap().status, Status::Waiting);
    assert_eq!(f.core.get(&eng.id).unwrap().status, Status::Running);
    let pm_log = f.core.messages(&pm.id, None, 50).unwrap();
    assert_eq!(pm_log.last().unwrap().role, Role::System);
    assert!(pm_log.last().unwrap().text.starts_with("Handed to #2 eng"));
    let eng_log = f.core.messages(&eng.id, None, 50).unwrap();
    assert_eq!(eng_log[0].from.as_deref(), Some("#1 pm"));

    let runs = f.core.runs(10, false, None).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].id, run);
    assert_eq!(runs[0].steps[0].to_label, "#2 eng");

    // Errors go back to the sender as the tool result.
    let err = handoff(&f.core, &pm.id, pc, "pm", "x").unwrap_err();
    assert!(err.contains("that's you"), "{err}");
    // A name no new mate can have isn't a proposal.
    let err = handoff(&f.core, &pm.id, pc, "design team", "x").unwrap_err();
    assert!(
        err.contains("is in workspace 1 and") && err.contains("Mates there: #2 eng"),
        "{err}"
    );
    let err = handoff(&f.core, &pm.id, pc, "#7", "x").unwrap_err();
    assert!(err.contains("no mate #7"), "{err}");
}

#[tokio::test]
async fn handoff_starts_a_mate_in_the_role_profile_and_keeps_the_run() {
    let f = fixture();
    f.core
        .create_profile(ttyl_api::api::CreateProfile {
            name: "review".into(),
            from: None,
        })
        .unwrap();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "LIN-42").unwrap();
    let run = events(&mut erx)[0].1.run.clone().unwrap();

    handoff(&f.core, &eng.id, ec, "review", "Review o/r#7").unwrap();
    let review = f
        .core
        .list()
        .into_iter()
        .find(|c| c.name.as_deref() == Some("review"))
        .expect("review started");
    assert_eq!(review.profile, "review");
    // Queued until its session connects.
    let (_rc, mut rrx) = connect(&f.core, &review.id);
    let got = events(&mut rrx);
    assert_eq!(got[0].1.run.as_deref(), Some(run.as_str()));
    assert_eq!(got[0].1.from.as_deref(), Some("#2 eng"));
    assert_eq!(f.core.runs(10, false, None).unwrap()[0].steps.len(), 2);

    // A new owner message starts a new run.
    f.core.send(to(&[&pm.id], "take LIN-43")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "LIN-43").unwrap();
    let runs = f.core.runs(10, false, None).unwrap();
    assert_eq!(runs.len(), 2);
    assert_ne!(runs[0].id, run);
}

#[tokio::test]
async fn team_runs_leave_out_handoffs_between_other_mates() {
    let f = fixture();
    let home = named(&f.core, "home", None);
    let heater = named(&f.core, "heater", None);
    let (hc, _hrx) = connect(&f.core, &home.id);
    let (_tc, mut trx) = connect(&f.core, &heater.id);
    f.core
        .send(to(&[&home.id], "how's the heater today?"))
        .unwrap();
    handoff(
        &f.core,
        &home.id,
        hc,
        "heater",
        "Lucas asks: how's the heater today?",
    )
    .unwrap();
    events(&mut trx);

    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (_ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "LIN-42: CSV export").unwrap();
    events(&mut erx);

    assert_eq!(f.core.runs(10, false, None).unwrap().len(), 2);
    let team = f.core.runs(10, true, None).unwrap();
    assert_eq!(team.len(), 1);
    assert_eq!(team[0].steps[0].task, "LIN-42: CSV export");
    let act = f.core.activity(30, None).unwrap();
    assert_eq!(act.days.iter().map(|d| d.count).sum::<u32>(), 1);
}

#[tokio::test]
async fn runs_stop_after_too_many_handoffs() {
    let f = fixture();
    let a = named(&f.core, "a", None);
    let b = named(&f.core, "b", None);
    let (ac, _arx) = connect(&f.core, &a.id);
    let (bc, _brx) = connect(&f.core, &b.id);
    f.core.send(to(&[&a.id], "go")).unwrap();
    for i in 0..factory::MAX_RUN_HANDOFFS {
        let (from, conn, target) = if i % 2 == 0 {
            (&a.id, ac, "b")
        } else {
            (&b.id, bc, "a")
        };
        handoff(&f.core, from, conn, target, "ping").unwrap();
    }
    let err = handoff(&f.core, &a.id, ac, "b", "ping").unwrap_err();
    assert!(err.contains("reply to the owner"), "{err}");
}

fn request_merge(core: &Arc<Core>, id: &str, conn: u64, pr: &str) -> Option<DaemonFrame> {
    core.channel_frame(
        id,
        conn,
        ChannelFrame::RequestMerge {
            req: 3,
            pr: pr.into(),
            summary: "Adds CSV export; 212 tests pass.".into(),
            epoch: None,
        },
    )
}

#[tokio::test]
async fn merge_cards_wait_for_the_owner_and_report_back() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let review = named(&f.core, "review", None);
    let (pc, mut prx) = connect(&f.core, &pm.id);
    let (rc, mut rrx) = connect(&f.core, &review.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "review", "Review o/r#7").unwrap();
    events(&mut prx);
    let run = events(&mut rrx)[0].1.run.clone();

    let bad = request_merge(&f.core, &review.id, rc, "not a pr");
    assert!(matches!(bad, Some(DaemonFrame::Ack { ok: false, .. })));
    let ok = request_merge(&f.core, &review.id, rc, "https://github.com/o/r/pull/7");
    assert!(matches!(ok, Some(DaemonFrame::Ack { ok: true, .. })));
    // Asking twice keeps one card.
    request_merge(&f.core, &review.id, rc, "o/r#7");
    let merges = f.core.merges().unwrap();
    assert_eq!(merges.len(), 1);
    let m = &merges[0];
    assert_eq!((m.repo.as_str(), m.number), ("o/r", 7));
    assert_eq!(m.run, run);
    assert_eq!(m.url, "https://github.com/o/r/pull/7");
    assert_eq!(f.core.get(&review.id).unwrap().status, Status::Ask);

    // A failed merge leaves the card open with the reason.
    let (profile, repo, number) = f.core.begin_merge(&m.id).unwrap();
    assert_eq!(
        (profile.as_str(), repo.as_str(), number),
        ("default", "o/r", 7)
    );
    assert!(f.core.begin_merge(&m.id).is_err(), "no double merge");
    let v = f
        .core
        .finish_merge(&m.id, Err("checks are failing".into()))
        .unwrap();
    assert_eq!(v.state, MergeState::Open);
    assert_eq!(v.note.as_deref(), Some("checks are failing"));

    f.core.begin_merge(&m.id).unwrap();
    let v = f.core.finish_merge(&m.id, Ok("deadbeef".into())).unwrap();
    assert_eq!(v.state, MergeState::Merged);
    assert_ne!(f.core.get(&review.id).unwrap().status, Status::Ask);
    // The reviewer and the mate that started the run both hear about it.
    let r = events(&mut rrx);
    assert!(r
        .iter()
        .any(|(t, m)| m.kind == EventKind::System && t.contains("merged o/r#7")));
    let p = events(&mut prx);
    assert!(p
        .iter()
        .any(|(t, m)| m.kind == EventKind::System && t.contains("Close out the issue")));
    assert_eq!(
        f.core.runs(10, false, None).unwrap()[0].merges[0].state,
        MergeState::Merged
    );
    // The Team tab's graph counts the handoffs and the merge.
    let act = f.core.activity(30, None).unwrap();
    assert!(act.days.iter().map(|d| d.count).sum::<u32>() >= 2);
    assert_eq!(act.repos.len(), 1);
    assert_eq!(act.repos[0].repo, "o/r");
    assert_eq!(act.repos[0].merged, 1);
}

/// The Project home's Activity tab (H1, H2): runs shipped are the runs that
/// reached a merge, each counted once on the day of its first merge. Each
/// mate's share is the shipped runs it handed off, took or merged, with its
/// role in the crew. A run that never merged, or merged before the window,
/// doesn't count.
#[test]
fn activity_counts_runs_shipped_and_each_mates_part() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let review = named(&f.core, "review", None);
    let now = now_ms();
    let day = 86_400_000;
    let old = now - 40 * day;
    {
        let inner = f.core.lock();
        let db = &inner.db;
        for (id, run, from, to, at) in [
            // r1 ships: pm → eng → review, then two merges.
            ("h1", "r1", pm.id.as_str(), eng.id.as_str(), now - 3 * day),
            (
                "h2",
                "r1",
                eng.id.as_str(),
                review.id.as_str(),
                now - 2 * day,
            ),
            // r2 ships: the router hands it to eng, who merges it.
            ("h3", "r2", "router", eng.id.as_str(), now - day),
            // r3 never merges.
            ("h4", "r3", "router", pm.id.as_str(), now - day),
            // r4 merged before the window.
            ("h5", "r4", pm.id.as_str(), eng.id.as_str(), old),
        ] {
            db.execute(
                "INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task, msg_id, created_at)
                 VALUES (?1, ?2, ?3, '', ?4, '', 't', 'm', ?5)",
                params![id, run, from, to, at],
            )
            .unwrap();
        }
        for (id, run, at) in [
            ("g1", Some("r1"), now - 2 * day + 60_000),
            ("g2", Some("r1"), now - 60_000),
            ("g3", Some("r2"), now - 30_000),
            ("g4", Some("r4"), old),
            ("g5", None, now - 30_000),
        ] {
            db.execute(
                "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at, resolved_at)
                 VALUES (?1, ?2, ?3, 'o/r', 1, 's', 'merged', ?4, ?4)",
                params![id, eng.id, run, at],
            )
            .unwrap();
        }
    }
    let act = f.core.activity(30, None).unwrap();
    assert_eq!(act.shipped.iter().map(|d| d.count).sum::<u32>(), 2);
    // r1 ships on its first merge's day, not on the second's.
    let first = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT date(?1 / 1000, 'unixepoch', 'localtime')",
            [now - 2 * day + 60_000],
            |r| r.get::<_, String>(0),
        )
        .unwrap();
    assert!(act.shipped.iter().any(|d| d.date == first));
    let mut got: Vec<(&str, &str, u32)> = act
        .mate_runs
        .iter()
        .map(|m| {
            (
                m.mate_id.as_str(),
                m.role.as_str(),
                m.days.iter().map(|d| d.count).sum(),
            )
        })
        .collect();
    got.sort();
    let mut want = vec![
        (eng.id.as_str(), "eng", 2),
        (pm.id.as_str(), "pm", 1),
        (review.id.as_str(), "review", 1),
        ("router", "router", 1),
    ];
    want.sort();
    assert_eq!(got, want);
}

#[tokio::test]
async fn declining_a_merge_tells_the_mate() {
    let f = fixture();
    let review = named(&f.core, "review", None);
    let (rc, mut rrx) = connect(&f.core, &review.id);
    request_merge(&f.core, &review.id, rc, "o/r#9");
    let id = f.core.merges().unwrap()[0].id.clone();
    let v = f
        .core
        .decline_merge(&id, Some("rename the flag first".into()))
        .unwrap();
    assert_eq!(v.state, MergeState::Declined);
    let got = events(&mut rrx);
    assert!(got.iter().any(|(t, _)| t.contains("rename the flag first")));
    assert!(f.core.begin_merge(&id).is_err());
}

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .current_dir(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[tokio::test]
async fn team_setup_gives_each_mate_its_own_worktree() {
    let f = fixture();
    let repo_dir = tempfile::tempdir().unwrap();
    let repo = repo_dir.path().join("app");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    std::fs::write(repo.join("README.md"), "hi\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "init"]);

    // The team works in the workspace's repositories: none, no team.
    let err = f.core.setup_team(2).unwrap_err();
    assert!(err.to_string().contains("add a git repository"), "{err}");

    f.core
        .put_workspace(
            2,
            ttyl_api::api::PutWorkspace {
                repos: Some(vec![repo.display().to_string()]),
                ..Default::default()
            },
        )
        .unwrap();
    let view = f.core.setup_team(2).unwrap();
    assert!(view.on);
    assert_eq!(view.workspace, 2);
    assert!(view.repos[0].ends_with("app"));
    assert_eq!(
        view.roles
            .iter()
            .map(|r| r.role.as_str())
            .collect::<Vec<_>>(),
        ["pm", "eng", "review"]
    );
    assert!(view.roles.iter().all(|r| r.installed));
    // pm, eng and review show up as mates in workspace 2.
    assert!(view.roles.iter().all(|r| r.mate.is_some()));
    for r in &view.roles {
        let m = f.core.get(r.mate.as_deref().unwrap()).unwrap();
        assert_eq!(m.workspace, 2);
        assert_eq!(m.profile, r.role);
    }
    assert!(f.core.workspace(2).unwrap().team);
    assert!(!f.core.workspace(1).unwrap().team);
    let triage = f.core.routines().unwrap();
    assert_eq!(triage.len(), 1);
    assert_eq!(triage[0].workspace, 2);
    assert!(!triage[0].enabled, "triage starts paused");
    // Setting up again changes nothing that exists.
    f.core.setup_team(2).unwrap();
    assert_eq!(f.core.routines().unwrap().len(), 1);
    assert_eq!(f.core.list().len(), 3);
    // The role profiles carry no repository of their own any more.
    let profiles = f.core.config().profiles_dir.clone();
    let cfg = std::fs::read_to_string(profiles.join("eng/ttyl.json")).unwrap();
    assert!(cfg.contains("\"role\"") && !cfg.contains("repos"), "{cfg}");

    let persona = std::fs::read_to_string(profiles.join("eng/CLAUDE.md")).unwrap();
    assert!(persona.contains("You are an eng mate"));
    let settings = std::fs::read_to_string(profiles.join("review/.claude/settings.json")).unwrap();
    assert!(settings.contains("mcp__github__merge_pull_request"));

    let id_of = |role: usize| view.roles[role].mate.clone().unwrap();
    let eng = f.core.get(&id_of(1)).unwrap();
    let review = f.core.get(&id_of(2)).unwrap();
    // Sessions (and their worktrees) start behind the answer.
    for m in [&eng, &review] {
        f.core
            .wait_started(&m.id, std::time::Duration::from_secs(10));
    }
    let wt_eng = profiles.join("eng/workspaces").join(&eng.id).join("app");
    let wt_review = profiles
        .join("review/workspaces")
        .join(&review.id)
        .join("app");
    assert!(wt_eng.join("README.md").exists(), "eng has a worktree");
    assert!(wt_review.join("README.md").exists(), "review has its own");
    assert_eq!(
        f.core.team(2).unwrap().roles[1].mate.as_deref(),
        Some(eng.id.as_str())
    );
    // Linear by default; the owner can pick another tracker.
    assert_eq!(view.issues, "linear");
    assert!(view.roles[0].missing.contains(&"linear".to_string()));
    assert!(f.core.set_team_issues(2, "trello").is_err());
    let jira = f.core.set_team_issues(2, "jira").unwrap();
    assert_eq!(jira.issues, "jira");
    assert!(jira.roles[0].missing.contains(&"jira".to_string()));
    assert!(!jira.roles[0].missing.contains(&"linear".to_string()));
    let triage = &f.core.routines().unwrap()[0];
    assert!(triage.prompt.contains("look in Jira"), "{}", triage.prompt);
    let gh = f.core.set_team_issues(2, "github").unwrap();
    assert_eq!(gh.roles[0].missing, ["github"]);

    // Workspace 1 has no team, and its view finds none of workspace 2's.
    let one = f.core.team(1).unwrap();
    assert!(!one.on && one.roles.iter().all(|r| r.mate.is_none()));

    // Closing removes a clean worktree; dirty ones stay.
    std::fs::write(wt_review.join("notes.txt"), "wip\n").unwrap();
    let core = Arc::clone(&f.core);
    core.archive(&eng.id).unwrap();
    core.archive(&review.id).unwrap();
    for _ in 0..100 {
        if !wt_eng.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(!wt_eng.exists(), "clean worktree removed");
    assert!(wt_review.exists(), "dirty worktree kept");
}

fn in_ws(core: &Core, name: &str, profile: Option<&str>, ws: u32) -> MateView {
    core.create(CreateMate {
        profile: profile.map(Into::into),
        name: Some(name.into()),
        workspace: Some(ws),
        ..Default::default()
    })
    .unwrap()
}

#[tokio::test]
async fn a_workspaces_runs_are_any_of_its_mates_runs_and_no_others() {
    let f = fixture();
    let lead = in_ws(&f.core, "lead", None, 2);
    let dev = in_ws(&f.core, "dev", None, 2);
    let lead3 = in_ws(&f.core, "lead", None, 3);
    let dev3 = in_ws(&f.core, "dev", None, 3);
    for (from, to_name) in [(&lead, "dev"), (&lead3, "dev")] {
        let (c, _rx) = connect(&f.core, &from.id);
        f.core.send(to(&[&from.id], "take it")).unwrap();
        handoff(&f.core, &from.id, c, to_name, "build the thing").unwrap();
    }
    let _ = (dev, dev3);
    // Not team mates (pm, eng, review): the team filter has none of them.
    assert!(f.core.runs(10, true, Some(2)).unwrap().is_empty());
    let in2 = f.core.runs(10, false, Some(2)).unwrap();
    let in3 = f.core.runs(10, false, Some(3)).unwrap();
    assert_eq!((in2.len(), in3.len()), (1, 1));
    assert_ne!(in2[0].id, in3[0].id);
    assert_eq!(in2[0].steps[0].from_id, lead.id);
    assert!(f.core.runs(10, false, Some(4)).unwrap().is_empty());
    assert_eq!(f.core.runs(10, false, None).unwrap().len(), 2);
}

#[tokio::test]
async fn each_workspace_has_its_own_team_and_handoffs_stay_inside_it() {
    let f = fixture();
    // Names repeat across workspaces, never inside one.
    let pm2 = in_ws(&f.core, "pm", None, 2);
    let eng2 = in_ws(&f.core, "eng", None, 2);
    let pm3 = in_ws(&f.core, "pm", None, 3);
    let eng3 = in_ws(&f.core, "eng", None, 3);
    let dup = f.core.create(CreateMate {
        name: Some("pm".into()),
        workspace: Some(3),
        ..Default::default()
    });
    assert!(matches!(dup, Err(CoreError::Conflict(_))));
    // Moving a mate where its name is taken is refused.
    let moved = f.core.patch(
        &pm3.id,
        PatchMate {
            workspace: Some(2),
            ..Default::default()
        },
    );
    assert!(matches!(moved, Err(CoreError::Conflict(_))));

    let (c3, _r3) = connect(&f.core, &pm3.id);
    let (_e3, mut erx3) = connect(&f.core, &eng3.id);
    let (_e2, mut erx2) = connect(&f.core, &eng2.id);
    f.core.send(to(&[&pm3.id], "take LIN-7")).unwrap();
    handoff(&f.core, &pm3.id, c3, "eng", "LIN-7: dark mode").unwrap();
    assert_eq!(events(&mut erx3).len(), 1, "workspace 3's eng gets it");
    assert!(events(&mut erx2).is_empty(), "workspace 2's eng doesn't");

    let in2 = f.core.runs(10, true, Some(2)).unwrap();
    let in3 = f.core.runs(10, true, Some(3)).unwrap();
    assert!(in2.is_empty());
    assert_eq!(in3.len(), 1);
    let _ = pm2;

    // Removing workspace 3 moves its mates to 1 under their names when
    // free there (pm and eng aren't taken in 1).
    f.core.remove_workspace(3).unwrap();
    assert_eq!(f.core.get(&pm3.id).unwrap().name.as_deref(), Some("pm"));
    assert_eq!(f.core.get(&pm3.id).unwrap().workspace, 1);
}

#[test]
fn the_old_global_team_moves_into_the_workspace_with_its_repository() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("web");
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    let profiles = dir.path().join("profiles");
    std::fs::create_dir_all(profiles.join("pm")).unwrap();
    std::fs::write(
        profiles.join("pm/ttyl.json"),
        serde_json::json!({"role": "pm", "repos": [repo]}).to_string(),
    )
    .unwrap();
    let db = crate::db::open_memory().unwrap();
    let r = repo.display().to_string();
    db.execute(
        "INSERT INTO meta (key, value) VALUES ('factory_repo', ?1)",
        [&r],
    )
    .unwrap();
    db.execute(
        "INSERT INTO workspaces (n, name, repos, context, updated_at) VALUES (4, 'web', ?1, '', 0)",
        [serde_json::json!([r]).to_string()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO routines (id, mate, profile, workspace, schedule, prompt, enabled, created_at)
         VALUES ('r1', 'pm', 'pm', 1, '0 9 * * 1-5', 'Triage', 0, 0)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO mates (id, number, name, profile, slot, secret, created_at)
         VALUES ('c_pm', 1, 'pm', 'pm', 0, 'x', 0)",
        [],
    )
    .unwrap();
    sessions::backfill(&db).unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: profiles.clone(),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ManualEngine),
        db,
    )
    .unwrap();
    assert!(core.workspace(4).unwrap().team);
    // The team's mates move in with their sessions.
    assert_eq!(core.get("c_pm").unwrap().workspace, 4);
    assert_eq!(
        core.workspace_sessions(4, None, 10).unwrap(),
        core.mate_sessions("c_pm").unwrap()
    );
    assert_eq!(core.routines().unwrap()[0].workspace, 4);
    assert_eq!(core.team(4).unwrap().routine_id.as_deref(), Some("r1"));
    let cfg = std::fs::read_to_string(profiles.join("pm/ttyl.json")).unwrap();
    assert!(!cfg.contains("repos"), "{cfg}");
    let left: Option<String> = core
        .lock()
        .db
        .query_row(
            "SELECT value FROM meta WHERE key = 'factory_repo'",
            [],
            |r| r.get(0),
        )
        .optional()
        .unwrap();
    assert_eq!(left, None);
}

#[tokio::test]
async fn a_workspace_gives_its_mates_a_folder_variables_and_context() {
    let f = fixture();
    let a = new(&f.core);
    f.core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
    let folder = tempfile::tempdir().unwrap();
    let (_c, mut rx) = connect(&f.core, &a.id);
    events(&mut rx);

    let out = f
        .core
        .put_workspace(
            2,
            ttyl_api::api::PutWorkspace {
                name: Some("api".into()),
                dir: Some(folder.path().display().to_string()),
                context: Some("Use pnpm, never npm.".into()),
                env: Some([("API_BASE".to_string(), Some("http://x".to_string()))].into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(out.workspace.name.as_deref(), Some("api"));
    assert_eq!(out.workspace.env_keys, vec!["API_BASE".to_string()]);
    // The mate was idle, so it restarted to pick up the folder.
    assert_eq!(out.restarted, vec![a.id.clone()]);
    assert!(out.pending.is_empty());
    // Its new session gets the context as soon as it connects.
    let (_c, mut rx) = connect(&f.core, &a.id);
    let sent = events(&mut rx);
    assert!(sent.iter().any(|(t, m)| m.kind == EventKind::System
        && t.contains("workspace 2 (api)")
        && t.contains("Use pnpm")));

    // The next launch runs in the folder, with the variable.
    let rec = f.core.lock().live.get(&a.id).unwrap().rec.clone();
    let spec = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    assert_eq!(spec.cwd, folder.path().canonicalize().unwrap());
    assert!(spec.add_dirs.contains(&spec.workspace));
    assert_eq!(spec.env, vec![("API_BASE".into(), "http://x".into())]);
    // Values stay in a private file, never in the view.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = workspaces::env_path(&f.core.cfg.data_dir, 2);
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    // The same context isn't sent twice to one session.
    f.core.send_context(&a.id);
    assert!(events(&mut rx).is_empty());

    // Bad input is refused.
    for bad in [
        ttyl_api::api::PutWorkspace {
            dir: Some("relative/path".into()),
            ..Default::default()
        },
        ttyl_api::api::PutWorkspace {
            dirs: Some(vec!["/no/such/folder/here".into()]),
            ..Default::default()
        },
        ttyl_api::api::PutWorkspace {
            env: Some([("ANTHROPIC_API_KEY".to_string(), Some("k".to_string()))].into()),
            ..Default::default()
        },
    ] {
        assert!(matches!(
            f.core.put_workspace(2, bad),
            Err(CoreError::BadRequest(_))
        ));
    }
    assert!(f.core.workspace(0).is_err());
    assert!(f.core.workspace(10).is_ok());
    let listed = f.core.workspaces();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].mates, vec![a.id.clone()]);
}

#[tokio::test]
async fn mates_work_in_the_workspace_directories_unless_worktrees_are_on() {
    let f = fixture();
    let a = new(&f.core);
    let root = tempfile::tempdir().unwrap();
    let api = root.path().join("api");
    let docs = root.path().join("docs");
    std::fs::create_dir_all(&docs).unwrap();
    std::fs::create_dir_all(&api).unwrap();
    for args in [
        &["init", "-q", "-b", "main"][..],
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "x",
        ][..],
    ] {
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&api)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    let (api, docs) = (api.canonicalize().unwrap(), docs.canonicalize().unwrap());
    let out = f
        .core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                dirs: Some(vec![api.display().to_string(), docs.display().to_string()]),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(!out.workspace.worktrees);
    assert_eq!(out.workspace.dir.as_deref(), Some(api.to_str().unwrap()));
    assert_eq!(out.workspace.repos, vec![api.display().to_string()]);

    // The session runs in the first directory, the second beside it, and
    // no worktree is made.
    let rec = f.core.lock().live.get(&a.id).unwrap().rec.clone();
    let spec = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    assert_eq!(spec.cwd, api);
    assert!(spec.add_dirs.contains(&docs));
    assert!(spec.add_dirs.contains(&spec.workspace));
    assert!(spec.repos.is_empty());
    assert!(!spec.workspace.join("api").exists());
    assert_eq!(f.core.mate_cwd(&a.id).unwrap(), api);
    let set = f.core.mate_set(&a.id).unwrap();
    assert_eq!(PathBuf::from(&set.root), api);
    assert!(set.repos.is_empty());
    assert!(f.core.start_branch(&a.id, "ttyl/x").is_err());

    // With worktrees on, the mate gets its own worktree and runs there.
    let out = f
        .core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                worktrees: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(out.workspace.worktrees);
    let spec = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    assert_eq!(spec.repos, vec![api.clone()]);
    assert_eq!(spec.cwd, spec.workspace.join("api"));
    assert!(spec.add_dirs.contains(&docs));
    assert!(spec.workspace.join("api/.git").exists());
    assert_eq!(f.core.mate_cwd(&a.id).unwrap(), spec.workspace.join("api"));

    // Older clients' `dir` replaces only the first directory.
    let out = f
        .core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                dir: Some(docs.display().to_string()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(out.workspace.dirs, vec![docs.display().to_string()]);
}

#[tokio::test]
async fn workspaces_saved_before_directories_keep_their_folder_and_repositories() {
    let f = fixture();
    let dir = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "INSERT INTO workspaces (n, dir, repos, context, updated_at) VALUES (3, ?1, ?2, '', 0)",
                params![
                    dir.path().display().to_string(),
                    serde_json::to_string(&[repo.path().display().to_string()]).unwrap()
                ],
            )
            .unwrap();
        inner
            .db
            .execute(
                "INSERT INTO workspaces (n, context, updated_at, team) VALUES (4, '', 0, 1)",
                [],
            )
            .unwrap();
    }
    let w = f.core.workspace(3).unwrap();
    assert_eq!(
        w.dirs,
        vec![
            dir.path().display().to_string(),
            repo.path().display().to_string()
        ]
    );
    // Only a coding team keeps its worktrees.
    assert!(!w.worktrees);
    assert!(f.core.workspace(4).unwrap().worktrees);
}

#[tokio::test]
async fn a_folder_of_repos_gives_every_mate_a_worktree_of_each() {
    let f = fixture();
    let a = new(&f.core);
    let root = tempfile::tempdir().unwrap();
    let init = |p: &Path| {
        std::fs::create_dir_all(p).unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "x",
            ][..],
        ] {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(p)
                .args(args)
                .status()
                .unwrap()
                .success());
        }
        p.canonicalize().unwrap()
    };
    let api = init(&root.path().join("api"));
    let web = init(&root.path().join("web"));
    let out = f
        .core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                sources: Some(vec![ttyl_api::api::WorkspaceSource {
                    kind: ttyl_api::api::SourceKind::Folder,
                    path: root.path().display().to_string(),
                    excluded: vec![],
                }]),
                worktrees: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(out.workspace.sources.len(), 1);
    let found: Vec<PathBuf> = out
        .workspace
        .resolved
        .iter()
        .map(|r| PathBuf::from(&r.path))
        .collect();
    assert_eq!(found, vec![api.clone(), web.clone()]);
    let rec = f.core.lock().live.get(&a.id).unwrap().rec.clone();
    let spec = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    assert!(spec.repos.contains(&api) && spec.repos.contains(&web));
    assert!(spec.add_dirs.contains(&web.join(".git")));
    // Several repositories: the session runs in the mate's own folder,
    // where the restart put a worktree of each and the set files.
    assert_eq!(spec.cwd, spec.workspace);
    assert!(spec.workspace.join("api/.git").exists());
    assert!(spec.workspace.join("web/.git").exists());
    assert!(spec.workspace.join("AGENTS.md").exists());
    assert!(spec.workspace.join("ttyl.code-workspace").exists());
    let set = f.core.mate_set(&a.id).unwrap();
    assert_eq!(
        set.repos
            .iter()
            .map(|r| r.folder.as_str())
            .collect::<Vec<_>>(),
        vec!["api", "web"]
    );
    assert!(set.editor_file.is_some());

    // Unticking one leaves it out of the next launch.
    f.core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                sources: Some(vec![ttyl_api::api::WorkspaceSource {
                    kind: ttyl_api::api::SourceKind::Folder,
                    path: root.path().display().to_string(),
                    excluded: vec![web.display().to_string()],
                }]),
                ..Default::default()
            },
        )
        .unwrap();
    let spec = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    assert!(spec.repos.contains(&api) && !spec.repos.contains(&web));

    // A source that is no longer what it was picked as is refused.
    assert!(matches!(
        f.core.put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                sources: Some(vec![ttyl_api::api::WorkspaceSource {
                    kind: ttyl_api::api::SourceKind::Repo,
                    path: root.path().display().to_string(),
                    excluded: vec![],
                }]),
                ..Default::default()
            },
        ),
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test]
async fn one_branch_goes_across_every_worktree_or_none() {
    let f = fixture();
    let a = new(&f.core);
    let root = tempfile::tempdir().unwrap();
    let git = |p: &Path, args: &[&str]| {
        let o = std::process::Command::new("git")
            .arg("-C")
            .arg(p)
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            o.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&o.stderr)
        );
        String::from_utf8_lossy(&o.stdout).trim().to_owned()
    };
    for n in ["api", "web"] {
        let p = root.path().join(n);
        std::fs::create_dir_all(&p).unwrap();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["commit", "-q", "--allow-empty", "-m", "x"]);
    }
    f.core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                sources: Some(vec![ttyl_api::api::WorkspaceSource {
                    kind: ttyl_api::api::SourceKind::Folder,
                    path: root.path().display().to_string(),
                    excluded: vec![],
                }]),
                worktrees: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    let set = f.core.mate_set(&a.id).unwrap();
    let (api, web) = (
        PathBuf::from(&set.repos[0].path),
        PathBuf::from(&set.repos[1].path),
    );

    // Uncommitted work anywhere: nothing moves.
    std::fs::write(web.join("wip.txt"), "x").unwrap();
    let err = f.core.start_branch(&a.id, "ttyl/receipts").unwrap_err();
    assert!(err.to_string().contains("web"), "{err}");
    std::fs::remove_file(web.join("wip.txt")).unwrap();
    assert!(git(&api, &["branch", "--show-current"]).is_empty());

    // Both get it; no remote, so the base is HEAD and marked stale.
    let r = f.core.start_branch(&a.id, "ttyl/receipts").unwrap();
    assert_eq!(
        r.repos
            .iter()
            .map(|b| b.outcome.as_str())
            .collect::<Vec<_>>(),
        vec!["created", "created"]
    );
    assert!(r.repos[0].stale);
    assert_eq!(git(&web, &["branch", "--show-current"]), "ttyl/receipts");
    assert_eq!(
        f.core.get(&a.id).unwrap().branch.as_deref(),
        Some("ttyl/receipts")
    );
    // Again: kept.
    let r = f.core.start_branch(&a.id, "ttyl/receipts").unwrap();
    assert!(r.repos.iter().all(|b| b.outcome == "kept"));

    // A name someone else made in one repository: refused, and the other
    // repository is put back as it was.
    git(&web, &["branch", "theirs"]);
    let err = f.core.start_branch(&a.id, "theirs").unwrap_err();
    assert!(err.to_string().contains("isn't this mate's"), "{err}");
    assert_eq!(git(&api, &["branch", "--show-current"]), "ttyl/receipts");
    assert!(git(&api, &["branch", "--list", "theirs"]).is_empty());
    assert!(f.core.start_branch(&a.id, "bad..name").is_err());

    // The mate's own tool says what happened, per folder.
    let (conn, _rx) = connect(&f.core, &a.id);
    let ack = f.core.channel_frame(
        &a.id,
        conn,
        ttyl_api::channel::ChannelFrame::StartBranch {
            req: 9,
            name: "ttyl/second".into(),
        },
    );
    match ack {
        Some(ttyl_api::channel::DaemonFrame::Answer { req: 9, text }) => {
            assert!(text.contains("api/: created"), "{text}")
        }
        other => panic!("{other:?}"),
    }
}

fn write(p: &Path, body: &str) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, body).unwrap();
}

/// A small Claude Code plugin: a manifest, a command, a skill, an agent.
fn sample_plugin(dir: &Path) {
    write(
        &dir.join(".claude-plugin/plugin.json"),
        r#"{"name":"Kit","version":"1.2.0","description":"Handy things"}"#,
    );
    write(
        &dir.join("commands/ship.md"),
        "---\ndescription: Ship it\nargument-hint: <branch>\n---\nShip $ARGUMENTS",
    );
    write(
        &dir.join("skills/tidy/SKILL.md"),
        "---\nname: tidy\ndescription: Tidy up code\n---\nbody",
    );
    write(&dir.join("agents/critic.md"), "---\nname: critic\n---\n");
    write(&dir.join(".git/HEAD"), "ref: refs/heads/main");
}

#[tokio::test]
async fn plugins_are_added_once_for_every_mate() {
    let f = fixture();
    let src = f._dir.path().join("src/kit");
    sample_plugin(&src);
    let (_, mut events) = f.core.subscribe();
    let p = f
        .core
        .add_plugin(ttyl_api::api::AddPlugin {
            source: src.display().to_string(),
            plugin: None,
        })
        .unwrap();
    assert_eq!(p.name, "kit");
    assert_eq!(p.version.as_deref(), Some("1.2.0"));
    let names: Vec<&str> = p.commands.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["kit:ship", "kit:tidy"]);
    assert_eq!(p.commands[0].argument_hint.as_deref(), Some("<branch>"));
    assert_eq!(p.agents, ["critic"]);
    // Copied into ttyl, without the git folder.
    let copy = PathBuf::from(&p.path);
    assert!(copy.starts_with(f._dir.path().join("data/plugins")));
    assert!(copy.join("commands/ship.md").is_file());
    assert!(!copy.join(".git").exists());
    assert!(
        matches!(events.try_recv(), Ok(StreamEvent::Plugins { plugins }) if plugins.len() == 1)
    );

    // Every mate's launch gets it, whichever workspace it is in.
    let a = new(&f.core);
    let b = new(&f.core);
    f.core
        .patch(
            &b.id,
            PatchMate {
                workspace: Some(3),
                ..Default::default()
            },
        )
        .unwrap();
    for id in [&a.id, &b.id] {
        let spec = {
            let inner = f.core.lock();
            let rec = inner.live.get(id).unwrap().rec.clone();
            f.core.prepare_launch(&inner, &rec).unwrap()
        };
        assert_eq!(spec.plugins, vec![copy.clone()]);
        let list: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&spec.plugins_file).unwrap()).unwrap();
        assert_eq!(list["plugins"][0]["name"], "kit");
    }

    // Adding it again updates it in place.
    write(&src.join("commands/undo.md"), "Undo");
    let again = f
        .core
        .add_plugin(ttyl_api::api::AddPlugin {
            source: src.display().to_string(),
            plugin: None,
        })
        .unwrap();
    assert_eq!(again.commands.len(), 3);
    assert_eq!(f.core.plugins().len(), 1);

    f.core.remove_plugin("kit").unwrap();
    assert!(f.core.plugins().is_empty());
    assert!(!copy.exists());
    assert!(matches!(
        f.core.remove_plugin("kit"),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn plugins_switch_off_and_on_without_losing_files() {
    let f = fixture();
    let src = f._dir.path().join("src/kit");
    sample_plugin(&src);
    let p = f
        .core
        .add_plugin(ttyl_api::api::AddPlugin {
            source: src.display().to_string(),
            plugin: None,
        })
        .unwrap();
    assert!(p.enabled);
    let copy = PathBuf::from(&p.path);
    let mate = new(&f.core);
    let launch = || {
        let inner = f.core.lock();
        let rec = inner.live.get(&mate.id).unwrap().rec.clone();
        f.core.prepare_launch(&inner, &rec).unwrap()
    };
    let (_, mut events) = f.core.subscribe();

    let off = f.core.set_plugin_enabled("kit", false).unwrap();
    assert!(!off.enabled);
    assert_eq!(off.commands.len(), 2);
    assert!(matches!(
        events.try_recv(),
        Ok(StreamEvent::Plugins { plugins }) if plugins.len() == 1 && !plugins[0].enabled
    ));
    // Still listed and still on disk, but no session loads it.
    assert_eq!(f.core.plugins().len(), 1);
    assert!(copy.join("commands/ship.md").is_file());
    let spec = launch();
    assert!(spec.plugins.is_empty());
    let list: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&spec.plugins_file).unwrap()).unwrap();
    assert_eq!(list["plugins"][0]["enabled"], false);

    // An update keeps it off.
    let again = f
        .core
        .add_plugin(ttyl_api::api::AddPlugin {
            source: src.display().to_string(),
            plugin: None,
        })
        .unwrap();
    assert!(!again.enabled);

    assert!(f.core.set_plugin_enabled("kit", true).unwrap().enabled);
    assert_eq!(launch().plugins, vec![copy]);
    assert!(matches!(
        f.core.set_plugin_enabled("nope", false),
        Err(CoreError::NotFound(_))
    ));
}

#[test]
fn plugin_lists_from_before_the_switch_are_on() {
    let dir = tempfile::tempdir().unwrap();
    let kit = dir.path().join("plugins/kit");
    std::fs::create_dir_all(&kit).unwrap();
    std::fs::write(
        dir.path().join("plugins.json"),
        serde_json::json!({"plugins": [{
            "name": "kit",
            "path": kit,
            "source": "owner/kit",
            "installed_at": 1
        }]})
        .to_string(),
    )
    .unwrap();
    let list = plugins::load(dir.path());
    assert_eq!(list.len(), 1);
    assert!(list[0].enabled);
    // Views from an older ttyld (no field) read as on too.
    let view: ttyl_api::api::PluginView = serde_json::from_value(serde_json::json!({
        "name": "kit", "version": null, "description": null, "source": "s",
        "path": "p", "installed_at": 1
    }))
    .unwrap();
    assert!(view.enabled);
}

#[tokio::test]
async fn plugins_from_a_zip_and_a_marketplace() {
    let f = fixture();
    // A zip that wraps the plugin in one folder, like a release download.
    let stage = f._dir.path().join("stage");
    sample_plugin(&stage.join("kit-1.2.0"));
    let zip = f._dir.path().join("kit.zip");
    let ok = std::process::Command::new("zip")
        .args(["-qr"])
        .arg(&zip)
        .arg("kit-1.2.0")
        .current_dir(&stage)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if ok {
        let p = f
            .core
            .add_plugin(ttyl_api::api::AddPlugin {
                source: zip.display().to_string(),
                plugin: None,
            })
            .unwrap();
        assert_eq!(p.name, "kit");
    }

    // A marketplace: several plugins in one repository.
    let market = f._dir.path().join("market");
    write(
        &market.join(".claude-plugin/marketplace.json"),
        r#"{"name":"m","plugins":[{"name":"one","source":"./plugins/one"},{"name":"two","source":"./plugins/two"},{"name":"evil","source":"../../etc"}]}"#,
    );
    write(&market.join("plugins/one/commands/hi.md"), "hi");
    write(
        &market.join("plugins/two/skills/s/SKILL.md"),
        "---\nname: s\n---\n",
    );
    let add = |plugin: Option<&str>| {
        f.core.add_plugin(ttyl_api::api::AddPlugin {
            source: market.display().to_string(),
            plugin: plugin.map(str::to_owned),
        })
    };
    let err = add(None).unwrap_err().to_string();
    assert!(err.contains("one, two"), "{err}");
    assert_eq!(add(Some("two")).unwrap().commands[0].name, "two:s");
    assert!(add(Some("evil")).is_err());
    assert!(add(Some("nope")).is_err());

    // Not a plugin at all.
    let empty = f._dir.path().join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    assert!(f
        .core
        .add_plugin(ttyl_api::api::AddPlugin {
            source: empty.display().to_string(),
            plugin: None,
        })
        .is_err());
}

#[tokio::test]
async fn queue_stop_and_send_now() {
    let f = fixture();
    let m = new(&f.core);
    // Before the session connects, a message waits in ttyld and can be
    // taken back.
    let early = f.core.send(to(&[&m.id], "first draft")).unwrap();
    let early_id = early.deliveries[0].msg_id.clone();
    assert_eq!(f.core.get(&m.id).unwrap().queued.len(), 1);
    let back = f.core.unqueue(&m.id, &early_id).unwrap();
    assert_eq!(back.text, "first draft");
    assert!(f.core.get(&m.id).unwrap().queued.is_empty());

    let (conn, mut rx) = connect(&f.core, &m.id);
    let a = f.core.send(to(&[&m.id], "do a")).unwrap().deliveries[0]
        .msg_id
        .clone();
    let b = f.core.send(to(&[&m.id], "do b")).unwrap().deliveries[0]
        .msg_id
        .clone();
    let c = f.core.send(to(&[&m.id], "do c")).unwrap().deliveries[0]
        .msg_id
        .clone();
    assert_eq!(events(&mut rx).len(), 3);
    // Delivered messages only count as queued once the worker says so.
    assert!(f.core.get(&m.id).unwrap().queued.is_empty());
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::Queue {
            req: 1,
            waiting: vec![b.clone(), c.clone()],
            dropped: vec![],
        },
    );
    let q: Vec<String> = f
        .core
        .get(&m.id)
        .unwrap()
        .queued
        .into_iter()
        .map(|q| q.id)
        .collect();
    assert_eq!(q, vec![b.clone(), c.clone()]);

    // Removing a waiting message asks the worker; its answer deletes it.
    assert_eq!(f.core.unqueue(&m.id, &c).unwrap().text, "do c");
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Unqueue { msg_id }) if msg_id == c));
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::Queue {
            req: 2,
            waiting: vec![b.clone()],
            dropped: vec![c.clone()],
        },
    );
    assert!(f
        .core
        .messages(&m.id, None, 50)
        .unwrap()
        .iter()
        .all(|x| x.id != c));
    // The running message can't be taken back.
    assert!(matches!(
        f.core.unqueue(&m.id, &a),
        Err(CoreError::Conflict(_))
    ));

    // Send now stops `a` and leaves `b` to run next, unanswered.
    f.core.send_now(&m.id, &b).unwrap();
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::SendNow { msg_id }) if msg_id == b));
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Stop { .. })));
    let v = f.core.get(&m.id).unwrap();
    assert!(v.queued.is_empty());
    assert_eq!(v.status, Status::Running);

    // Stop ends `b` too; nothing is left running, so a second stop is refused.
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::Queue {
            req: 3,
            waiting: vec![],
            dropped: vec![],
        },
    );
    let v = f.core.stop(&m.id).unwrap();
    assert_eq!(v.status, Status::Waiting);
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Stop { .. })));
    let log = f.core.messages(&m.id, None, 50).unwrap();
    assert!(log
        .iter()
        .any(|x| x.role == Role::System && x.text == "Stopped"));
    assert!(matches!(f.core.stop(&m.id), Err(CoreError::Conflict(_))));
}

#[tokio::test]
async fn sessions_report_their_slash_commands() {
    let f = fixture();
    let m = new(&f.core);
    let (conn, _rx) = connect(&f.core, &m.id);
    assert!(f.core.get(&m.id).unwrap().commands.is_empty());
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::Commands {
            req: 1,
            names: vec![
                "goal".into(),
                "compact".into(),
                "huddle:unslop".into(),
                "bad name".into(),
                "compact".into(),
            ],
        },
    );
    assert_eq!(
        f.core.get(&m.id).unwrap().commands,
        vec!["compact", "goal", "huddle:unslop"]
    );
}

#[tokio::test]
async fn stats_list_each_open_mate_with_its_state() {
    let f = fixture();
    let m = new(&f.core);
    let (_conn, _rx) = connect(&f.core, &m.id);
    let stats = f.core.stats();
    let mine = stats
        .mates
        .iter()
        .find(|x| x.id == m.id)
        .expect("the mate is listed");
    assert_eq!(mine.state, "loaded");
    assert_eq!(mine.number, m.number);
    // ttyld itself is measurable wherever there is a reader.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    assert!(stats.ttyld_footprint_bytes.is_some());
    // The JSON a client reads leaves out what it has no number for.
    let json = serde_json::to_value(&stats).unwrap();
    assert!(json["mates"][0].get("state").is_some());
}

#[tokio::test]
async fn attachments_reach_the_session_by_path() {
    let f = fixture();
    let m = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &m.id);
    // A pasted screenshot is saved by ttyld; a folder is attached as is.
    let shot = f
        .core
        .upload(
            "Screen Shot.png",
            &base64::engine::general_purpose::STANDARD.encode(b"\x89PNG fake"),
        )
        .unwrap();
    assert_eq!(shot.kind, AttachmentKind::Image);
    assert!(Path::new(&shot.path).ends_with("Screen Shot.png"));
    let folder = f._dir.path().join("project");
    std::fs::create_dir_all(&folder).unwrap();
    let mut req = to(&[&m.id], "what's wrong here?");
    req.attachments = vec![
        AttachIn {
            path: shot.path.clone(),
        },
        AttachIn {
            path: folder.display().to_string(),
        },
    ];
    f.core.send(req).unwrap();
    let f0 = rx.try_recv().unwrap();
    let DaemonFrame::Event {
        content,
        attachments,
        ..
    } = f0
    else {
        panic!("not an event")
    };
    assert!(content.starts_with("what's wrong here?\n\nAttached:\n- "));
    assert!(content.contains("Screen Shot.png (image)"));
    assert!(content.contains("project (folder)"));
    assert_eq!(attachments.len(), 2);
    let log = f.core.messages(&m.id, None, 10).unwrap();
    // The box shows the text as typed, with the attachments beside it.
    assert_eq!(log[0].text, "what's wrong here?");
    assert_eq!(log[0].attachments[1].kind, AttachmentKind::Folder);

    // The app previews attached images, and nothing else.
    let p = f.core.preview(&shot.path).unwrap();
    assert_eq!(p.mime, "image/png");
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(p.data_b64)
            .unwrap(),
        b"\x89PNG fake"
    );
    assert!(matches!(
        f.core.preview(&folder.display().to_string()),
        Err(CoreError::BadRequest(_))
    ));
    // A phone previews what was uploaded, and no other image on the Mac,
    // even one reached by climbing out of the uploads.
    assert_eq!(f.core.preview_upload(&shot.path).unwrap().mime, "image/png");
    let outside = f._dir.path().join("elsewhere.png");
    std::fs::write(&outside, b"\x89PNG fake").unwrap();
    assert!(f.core.preview(&outside.display().to_string()).is_ok());
    let climb = Path::new(&shot.path)
        .parent()
        .unwrap()
        .join("../../../elsewhere.png");
    for p in [outside.display().to_string(), climb.display().to_string()] {
        assert!(
            matches!(f.core.preview_upload(&p), Err(CoreError::BadRequest(_))),
            "{p}"
        );
    }

    // The phone can fetch what was attached by its place in the list, but
    // not a folder or a place past the end.
    let id = &log[0].id;
    let (name, path) = f.core.message_attachment(id, 0).unwrap();
    assert_eq!(name, "Screen Shot.png");
    assert_eq!(path.display().to_string(), shot.path);
    assert!(matches!(
        f.core.message_attachment(id, 1),
        Err(CoreError::BadRequest(_))
    ));
    assert!(matches!(
        f.core.message_attachment(id, 2),
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        f.core.message_attachment("nope", 0),
        Err(CoreError::NotFound(_))
    ));

    // An attachment alone is a message; a relative path is not allowed.
    let mut only = to(&[&m.id], "");
    only.attachments = vec![AttachIn { path: shot.path }];
    f.core.send(only).unwrap();
    let mut bad = to(&[&m.id], "hi");
    bad.attachments = vec![AttachIn {
        path: "notes.txt".into(),
    }];
    assert!(matches!(f.core.send(bad), Err(CoreError::BadRequest(_))));
}

#[tokio::test]
async fn effort_and_permission_mode_reach_the_session() {
    let f = fixture();
    let m = new(&f.core);
    assert_eq!(m.permission_mode, PermissionMode::Auto);
    assert_eq!(m.effort, None);
    let (_conn, mut rx) = connect(&f.core, &m.id);
    let v = f
        .core
        .patch(
            &m.id,
            PatchMate {
                effort: Some("high".into()),
                permission_mode: Some(PermissionMode::Plan),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(v.effort.as_deref(), Some("high"));
    assert_eq!(v.permission_mode, PermissionMode::Plan);
    assert_eq!(
        rx.try_recv().unwrap(),
        DaemonFrame::Settings {
            effort: Some("high".into()),
            permission_mode: PermissionMode::Plan
        }
    );
    // A reconnecting session gets them with its welcome.
    let (tx, mut rx2) = mpsc::unbounded_channel();
    f.core
        .channel_hello(&m.id, &secret(&f.core, &m.id), tx)
        .unwrap();
    assert!(matches!(rx2.try_recv(), Ok(DaemonFrame::Welcome { .. })));
    assert!(matches!(
        rx2.try_recv(),
        Ok(DaemonFrame::Settings {
            permission_mode: PermissionMode::Plan,
            ..
        })
    ));
    // "" goes back to the model's default; nonsense is refused.
    let v = f
        .core
        .patch(
            &m.id,
            PatchMate {
                effort: Some(String::new()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(v.effort, None);
    assert!(matches!(
        f.core.patch(
            &m.id,
            PatchMate {
                effort: Some("turbo".into()),
                ..Default::default()
            }
        ),
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test]
async fn a_new_pick_clears_the_mode_the_agent_reported() {
    let f = fixture();
    let m = new(&f.core);
    assert_eq!(m.permission_mode, PermissionMode::Auto);
    let (conn, _rx) = connect(&f.core, &m.id);
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::ModeApplied {
            req: 1,
            mode: Some(PermissionMode::AcceptEdits),
        },
    );
    assert_eq!(
        f.core.get(&m.id).unwrap().mode_applied,
        Some(PermissionMode::AcceptEdits)
    );
    // What it reported was for the old pick: until it says again, nothing.
    let v = f
        .core
        .patch(
            &m.id,
            PatchMate {
                permission_mode: Some(PermissionMode::Ask),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(v.mode_applied, None);
}

#[tokio::test]
async fn steer_a_queued_message_or_send_one_steered() {
    let f = fixture();
    let m = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &m.id);
    let _a = f.core.send(to(&[&m.id], "do a")).unwrap();
    let b = f.core.send(to(&[&m.id], "do b")).unwrap().deliveries[0]
        .msg_id
        .clone();
    assert_eq!(events(&mut rx).len(), 2);
    // Only a message waiting behind the turn can be steered.
    assert!(matches!(
        f.core.steer(&m.id, &b),
        Err(CoreError::Conflict(_))
    ));
    f.core.channel_frame(
        &m.id,
        conn,
        ChannelFrame::Queue {
            req: 1,
            waiting: vec![b.clone()],
            dropped: vec![],
        },
    );
    let v = f.core.steer(&m.id, &b).unwrap();
    assert!(v.queued.is_empty());
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Steer { msg_id }) if msg_id == b));
    // Nothing is stopped.
    assert!(rx.try_recv().is_err());

    // Sent steered (⌥⏎): the steer frame follows the event.
    let mut req = to(&[&m.id], "use bun");
    req.steer = true;
    let c = f.core.send(req).unwrap().deliveries[0].msg_id.clone();
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Event { meta, .. }) if meta.msg_id == c));
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Steer { msg_id }) if msg_id == c));
}

#[tokio::test]
async fn mates_show_and_read_each_others_boxes() {
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    let (ca, _ra) = connect(&f.core, &a.id);
    let (cb, _rb) = connect(&f.core, &b.id);
    let (_, mut stream) = f.core.subscribe();
    f.core.send(to(&[&b.id], "add CSV export")).unwrap();
    f.core.channel_frame(
        &b.id,
        cb,
        ChannelFrame::Reply {
            req: 1,
            text: "On it.".into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );

    // show_box: by number, or its own box with no mate.
    let show = |mate: Option<&str>, req| {
        f.core.channel_frame(
            &a.id,
            ca,
            ChannelFrame::ShowBox {
                req,
                mate: mate.map(Into::into),
            },
        )
    };
    assert!(matches!(
        show(Some(&format!("#{}", b.number)), 1),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    assert!(matches!(
        show(None, 2),
        Some(DaemonFrame::Ack { ok: true, .. })
    ));
    let Some(DaemonFrame::Ack {
        ok: false, error, ..
    }) = show(Some("nobody"), 3)
    else {
        panic!("expected a refusal")
    };
    assert!(error.unwrap().contains("Open mates"));
    let mut shown = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::ShowBox { mate_id, by } = ev {
            shown.push((mate_id, by));
        }
    }
    assert_eq!(
        shown,
        vec![(b.id.clone(), a.id.clone()), (a.id.clone(), a.id.clone())]
    );

    // read_box answers with the transcript, oldest first.
    let read = f.core.channel_frame(
        &a.id,
        ca,
        ChannelFrame::ReadBox {
            req: 4,
            mate: b.number.to_string(),
            limit: Some(5),
            session: None,
        },
    );
    let Some(DaemonFrame::Answer { req: 4, text }) = read else {
        panic!("expected an answer, got {read:?}")
    };
    let owner = text.find("owner: add CSV export").expect("owner line");
    let reply = text.find(": On it.").expect("reply line");
    assert!(owner < reply);
}

// ---- helpers ------------------------------------------------------------

fn helper_frame(
    core: &Arc<Core>,
    id: &str,
    conn: u64,
    frame: ChannelFrame,
) -> Result<String, String> {
    match core.channel_frame(id, conn, frame) {
        Some(DaemonFrame::Answer { text, .. }) => Ok(text),
        Some(DaemonFrame::Ack { error, .. }) => Err(error.unwrap_or_default()),
        other => panic!("unexpected {other:?}"),
    }
}

fn start(task: &str, name: Option<&str>) -> ChannelFrame {
    ChannelFrame::StartHelper {
        req: 1,
        task: task.into(),
        name: name.map(Into::into),
        model: None,
        agent_type: None,
    }
}

#[tokio::test]
async fn helpers_start_report_and_close_with_their_parent() {
    let f = fixture();
    let p = named(&f.core, "pam", None);
    let (pc, mut prx) = connect(&f.core, &p.id);

    let said = helper_frame(
        &f.core,
        &p.id,
        pc,
        start("Fix the flaky e2e tests", Some("e2e")),
    )
    .unwrap();
    assert!(said.contains("#10 e2e"), "{said}");
    let h = f
        .core
        .list()
        .into_iter()
        .find(|m| m.name.as_deref() == Some("e2e"))
        .unwrap();
    assert_eq!(h.number, 10);
    assert_eq!(h.parent.as_deref(), Some(p.id.as_str()));
    assert_eq!(h.slot, p.slot);
    // Its first message is the task, from its parent.
    let log = f.core.messages(&h.id, None, 10).unwrap();
    assert_eq!(log[0].text, "Fix the flaky e2e tests");
    assert_eq!(
        log[0].from.as_deref(),
        Some(format!("#{} pam", p.number).as_str())
    );

    // Its reply reaches the parent.
    let (hc, _hrx) = connect(&f.core, &h.id);
    f.core.channel_frame(
        &h.id,
        hc,
        ChannelFrame::Reply {
            req: 2,
            text: "All green now.".into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );
    let got = events(&mut prx);
    assert!(
        got.iter().any(|(t, _)| t.contains("All green now.")),
        "{got:?}"
    );

    // A helper can't start one; a parent has at most four.
    let err = helper_frame(&f.core, &h.id, hc, start("more", None)).unwrap_err();
    assert!(err.contains("can't start helpers"), "{err}");
    for i in 0..3 {
        helper_frame(&f.core, &p.id, pc, start(&format!("task {i}"), Some("e2e"))).unwrap();
    }
    let err = helper_frame(&f.core, &p.id, pc, start("fifth", None)).unwrap_err();
    assert!(err.contains("close one first"), "{err}");
    // Name clashes get a number.
    assert!(f
        .core
        .list()
        .iter()
        .any(|m| m.name.as_deref() == Some("e2e-2")));

    // Helpers don't count against the nine.
    for _ in 0..8 {
        new(&f.core);
    }

    // Steer and close by name.
    assert_eq!(
        helper_frame(
            &f.core,
            &p.id,
            pc,
            ChannelFrame::MessageHelper {
                req: 3,
                helper: "e2e".into(),
                text: "also lint".into()
            }
        )
        .unwrap(),
        "Sent."
    );
    let err = helper_frame(
        &f.core,
        &p.id,
        pc,
        ChannelFrame::CloseHelper {
            req: 4,
            helper: "nobody".into(),
        },
    )
    .unwrap_err();
    assert!(err.contains("e2e"), "{err}");
    helper_frame(
        &f.core,
        &p.id,
        pc,
        ChannelFrame::CloseHelper {
            req: 5,
            helper: "#10".into(),
        },
    )
    .unwrap();
    assert!(f.core.list().iter().all(|m| m.id != h.id));

    // Closing the parent closes the rest.
    f.core.archive(&p.id).unwrap();
    assert!(f.core.list().iter().all(|m| m.parent.is_none()));
}

// ---- inbox (core/attention.rs) ----------------------------------------

fn reply(core: &Arc<Core>, id: &str, conn: u64, text: &str) {
    core.channel_frame(
        id,
        conn,
        ChannelFrame::Reply {
            req: 9,
            text: text.into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );
}

/// The mate gets ttyld's wrap-up prompt and answers it, as its worker
/// would; what waited for the wrap-up (a switch, sleep, archive) then runs.
fn answer_wrap_up(
    core: &Arc<Core>,
    id: &str,
    conn: u64,
    rx: &mut mpsc::UnboundedReceiver<DaemonFrame>,
    outcome: &str,
) {
    let got = events(rx);
    assert!(
        got.iter()
            .any(|(c, m)| m.kind == EventKind::System && c.starts_with("Wrap up this session")),
        "no wrap-up in {got:?}"
    );
    reply(core, id, conn, outcome);
}

fn later(core: &Core, id: &str, l: ttyl_api::api::Later) -> MateView {
    core.patch(
        id,
        PatchMate {
            later: Some(l),
            ..Default::default()
        },
    )
    .unwrap()
}

fn read(core: &Core, id: &str) -> MateView {
    core.patch(
        id,
        PatchMate {
            read: true,
            ..Default::default()
        },
    )
    .unwrap()
}

#[tokio::test]
async fn a_reply_needs_you_until_read_then_settles() {
    use ttyl_api::api::Attention;
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "find the CSV bug")).unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().attention, Attention::Working);
    reply(&f.core, &a.id, conn, "Found it.\nThe parser drops quotes.");
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.attention, Attention::NeedsYou);
    assert_eq!(v.last_reply.as_deref(), Some("Found it."));
    assert!(v.settled_since.is_none());
    let v = read(&f.core, &a.id);
    assert_eq!(v.attention, Attention::Settled);
    assert!(v.settled_since.is_some());
}

#[tokio::test]
async fn later_until_it_changes_wakes_on_the_next_reply() {
    use ttyl_api::api::{Attention, Later};
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "watch CI")).unwrap();
    reply(&f.core, &a.id, conn, "Still red.");
    let v = later(&f.core, &a.id, Later::Changes);
    assert_eq!(v.attention, Attention::Later);
    assert_eq!(v.later_until, Some(0));
    // It survives a restart of ttyld's state.
    f.core.load_later();
    assert_eq!(f.core.get(&a.id).unwrap().later_until, Some(0));

    reply(&f.core, &a.id, conn, "Green now.");
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.attention, Attention::NeedsYou);
    assert!(v.back);
    assert_eq!(v.later_until, None);
    let v = read(&f.core, &a.id);
    assert!(!v.back);
    assert_eq!(v.attention, Attention::Settled);
}

#[tokio::test]
async fn later_until_a_time_wakes_on_the_tick_and_talking_cancels_it() {
    use ttyl_api::api::{Attention, Later};
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "hi")).unwrap();
    reply(&f.core, &a.id, conn, "Hi.");
    read(&f.core, &a.id);
    assert!(f
        .core
        .patch(
            &a.id,
            PatchMate {
                later: Some(Later::Until(1)),
                ..Default::default()
            }
        )
        .is_err());
    let soon = now_ms() + 60_000;
    assert_eq!(
        later(&f.core, &a.id, Later::Until(soon)).attention,
        Attention::Later
    );
    f.core.tick();
    assert_eq!(f.core.get(&a.id).unwrap().attention, Attention::Later);
    f.core.lock().live.get_mut(&a.id).unwrap().inbox.later_until = Some(now_ms() - 1);
    f.core.tick();
    let v = f.core.get(&a.id).unwrap();
    assert_eq!((v.attention, v.back), (Attention::NeedsYou, true));

    later(&f.core, &a.id, Later::Until(soon));
    f.core.send(to(&[&a.id], "actually, now")).unwrap();
    let v = f.core.get(&a.id).unwrap();
    assert_eq!((v.attention, v.later_until), (Attention::Working, None));
}

/// The id and state of the mate's current session.
fn session_state(core: &Core, id: &str) -> (String, ttyl_api::api::SessionState) {
    let current = core.get(id).unwrap().session.unwrap();
    let s = core
        .mate_sessions(id)
        .unwrap()
        .into_iter()
        .find(|s| s.id == current)
        .unwrap();
    (s.id, s.state)
}

fn running(core: &Core, views: &[MateView]) -> usize {
    views
        .iter()
        .filter(|v| !core.get(&v.id).unwrap().asleep)
        .count()
}

#[tokio::test]
async fn a_tenth_running_session_settles_the_oldest_idle_one() {
    use ttyl_api::api::SessionState;
    let f = fixture();
    let views: Vec<_> = (0..9).map(|_| new(&f.core)).collect();
    for v in &views {
        f.core.send(to(&[&v.id], "hi")).unwrap();
        f.core
            .wait_started(&v.id, std::time::Duration::from_secs(10));
    }
    // All nine are busy: a tenth opens asleep, and none of them settles.
    let tenth = new(&f.core);
    assert_eq!(tenth.number, 10);
    assert!(tenth.asleep);
    assert_eq!(running(&f.core, &views), 9);

    // Two finish; #1 has been quiet longer.
    for v in &views[..2] {
        let (conn, _rx) = connect(&f.core, &v.id);
        reply(&f.core, &v.id, conn, "Done.");
        read(&f.core, &v.id);
    }
    f.core.age(&views[0].id, 60_000);
    let eleventh = new(&f.core);
    assert_eq!(eleventh.number, 11);
    assert!(!eleventh.asleep);

    // #1 sleeps with its session settled, but stays in the roster with its
    // number. #2 runs on.
    let first = f.core.get(&views[0].id).unwrap();
    assert!(first.asleep);
    assert_eq!(first.number, 1);
    assert_eq!(session_state(&f.core, &views[0].id).1, SessionState::Done);
    assert!(!f.core.get(&views[1].id).unwrap().asleep);
    assert_eq!(f.core.list().len(), 11);
    let mut all = views.clone();
    all.extend([tenth, eleventh]);
    assert_eq!(running(&f.core, &all), 9);
}

#[tokio::test]
async fn a_sleeping_mate_waits_for_room_to_wake() {
    let f = fixture();
    let a = new(&f.core);
    f.core
        .wait_started(&a.id, std::time::Duration::from_secs(10));
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "hi")).unwrap();
    reply(&f.core, &a.id, conn, "Done.");
    read(&f.core, &a.id);
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Said hi.");
    assert!(f.core.get(&a.id).unwrap().asleep);
    let b = new(&f.core);
    {
        let mut inner = f.core.lock();
        f.core.fall_asleep(&mut inner, &b.id, now_ms(), "test");
    }
    // Nine others start and stay busy.
    let busy: Vec<_> = (0..9).map(|_| new(&f.core)).collect();
    for v in &busy {
        f.core.send(to(&[&v.id], "work")).unwrap();
    }
    // Waking `a` or `b` would make ten: their messages wait, in the order
    // they were written, and say why.
    f.core.send(to(&[&a.id], "one more thing")).unwrap();
    f.core.send(to(&[&b.id], "you too")).unwrap();
    let note = |id: &str| {
        let v = f.core.get(id).unwrap();
        assert!(v.asleep);
        (v.status, v.status_note.unwrap_or_default())
    };
    assert_eq!(
        note(&a.id),
        (
            Status::Running,
            "9 running is the most; 1 mate finishing first".into()
        )
    );
    assert_eq!(
        note(&b.id).1,
        "9 running is the most; 2 mates finishing first"
    );
    f.core.wake_due();
    assert_eq!(
        note(&a.id).1,
        "9 running is the most; 1 mate finishing first"
    );
    assert_eq!(running(&f.core, &busy), 9);

    // One busy mate finishes: it makes room for `a`, written to first,
    // which gets its message. `b` is next in line.
    f.core
        .wait_started(&busy[0].id, std::time::Duration::from_secs(10));
    let (conn, _rx) = connect(&f.core, &busy[0].id);
    reply(&f.core, &busy[0].id, conn, "Done.");
    f.core.wake_due();
    assert!(f.core.get(&busy[0].id).unwrap().asleep);
    assert!(!f.core.get(&a.id).unwrap().asleep);
    assert_eq!(
        note(&b.id).1,
        "9 running is the most; 1 mate finishing first"
    );
    f.core
        .wait_started(&a.id, std::time::Duration::from_secs(10));
    let (_conn, mut rx) = connect(&f.core, &a.id);
    assert_eq!(events(&mut rx).last().unwrap().0, "one more thing");
}

#[tokio::test]
async fn a_mate_asleep_from_start_is_not_working() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "channel.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let open = |cfg: Config| {
        Core::new(
            cfg,
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap()
    };
    // One mate more than may run, none with anything to do.
    {
        let core = open(cfg.clone());
        for _ in 0..=super::cap::BLIND {
            let v = new(&core);
            core.wait_started(&v.id, std::time::Duration::from_secs(10));
        }
    }
    // ttyld starts again: the mate past nine sleeps, and reads as idle
    // from the first snapshot on, so nothing holds the machine awake.
    let core = open(cfg);
    let (snapshot, _rx) = core.subscribe();
    let StreamEvent::Snapshot { mates, .. } = &snapshot else {
        panic!("not a snapshot");
    };
    let asleep: Vec<_> = mates.iter().filter(|m| m.asleep).collect();
    assert_eq!(asleep.len(), 1);
    assert_eq!(
        (asleep[0].status, asleep[0].status_note.as_deref()),
        (Status::Waiting, None)
    );
    assert!(!crate::awake::Working::default().apply(&snapshot));
}

#[tokio::test]
async fn a_mate_settled_for_a_day_sleeps_and_wakes_in_its_session() {
    use ttyl_api::api::SessionState;
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    for v in [&a, &b] {
        f.core
            .wait_started(&v.id, std::time::Duration::from_secs(10));
        let (conn, _rx) = connect(&f.core, &v.id);
        f.core.send(to(&[&v.id], "hi")).unwrap();
        reply(&f.core, &v.id, conn, "Hi.");
        read(&f.core, &v.id);
        f.core
            .lock()
            .live
            .get_mut(&v.id)
            .unwrap()
            .inbox
            .settled_since = Some(now_ms() - ttyl_api::api::SETTLE_AFTER_MS - 1);
    }
    // An open box doesn't keep it from settling: nothing leaves the roster.
    f.core
        .patch(
            &b.id,
            PatchMate {
                window: Some(WindowState {
                    x: 0.0,
                    y: 0.0,
                    width: 400.0,
                    height: 300.0,
                    open: true,
                    expanded: false,
                }),
                ..Default::default()
            },
        )
        .unwrap();
    let (session, _) = session_state(&f.core, &a.id);
    f.core.tick();
    for v in [&a, &b] {
        let now = f.core.get(&v.id).unwrap();
        assert!(now.asleep);
        assert_eq!(now.number, v.number);
        assert_eq!(session_state(&f.core, &v.id).1, SessionState::Done);
    }
    assert_eq!(f.core.list().len(), 2);
    // The inbox's Settled group lists both sessions, with their mates.
    let settled = |core: &Core| -> Vec<String> {
        let mut m: Vec<String> = core
            .settled_sessions()
            .unwrap()
            .into_iter()
            .map(|s| s.mate_id.unwrap())
            .collect();
        m.sort();
        m
    };
    let mut both = vec![a.id.clone(), b.id.clone()];
    both.sort();
    assert_eq!(settled(&f.core), both);

    // The next message wakes it in the same session, active again, and it
    // leaves the Settled list. An archived mate's sessions leave it too.
    f.core.send(to(&[&a.id], "back to it")).unwrap();
    assert!(!f.core.get(&a.id).unwrap().asleep);
    assert_eq!(
        session_state(&f.core, &a.id),
        (session, SessionState::Active)
    );
    assert_eq!(settled(&f.core), vec![b.id.clone()]);
    f.core.archive(&b.id).unwrap();
    assert!(settled(&f.core).is_empty());
}

// ---- pull requests (core/prs.rs) -----------------------------------------

fn pr_state(state: PrState) -> crate::github::PullCheck {
    crate::github::PullCheck::Now {
        state,
        title: Some("Ship it".into()),
        etag: Some("\"e1\"".into()),
        merge_sha: None,
    }
}

#[tokio::test]
async fn a_mate_settles_when_its_last_pull_request_merges() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "fix it")).unwrap();
    reply(
        &f.core,
        &a.id,
        conn,
        "Opened https://github.com/o/r/pull/7 and https://github.com/o/r/pull/8.",
    );
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.prs.len(), 2);
    assert_eq!(v.prs[0].url, "https://github.com/o/r/pull/7");
    assert_eq!(
        (v.unread, v.attention),
        (1, ttyl_api::api::Attention::NeedsYou)
    );

    // Seen open first, then one merges while the other is still open.
    f.core
        .record_pr(&a.id, "o/r", 7, pr_state(PrState::Open), true);
    f.core
        .record_pr(&a.id, "o/r", 8, pr_state(PrState::Open), true);
    f.core
        .record_pr(&a.id, "o/r", 7, pr_state(PrState::Merged), false);
    f.core.settle_merged();
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.prs[0].state, PrState::Merged);
    assert_eq!(v.prs[0].title.as_deref(), Some("Ship it"));
    assert_eq!(v.unread, 1, "#8 is still open");

    f.core
        .record_pr(&a.id, "o/r", 8, pr_state(PrState::Merged), false);
    f.core.settle_merged();
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(
        (v.unread, v.attention),
        (0, ttyl_api::api::Attention::Settled)
    );
    let log = f.core.messages(&a.id, None, 50).unwrap();
    let last = log.last().unwrap();
    assert_eq!(last.role, Role::System);
    assert_eq!(last.text, "o/r#7, o/r#8 merged, so this mate is settled.");

    // Once only.
    f.core.settle_merged();
    assert_eq!(f.core.messages(&a.id, None, 50).unwrap().len(), log.len());
}

#[tokio::test]
async fn an_old_merged_link_or_a_busy_mate_does_not_settle() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "why?")).unwrap();
    reply(
        &f.core,
        &a.id,
        conn,
        "Like in https://github.com/o/r/pull/1",
    );
    // Already merged the first time ttyld looked: old work.
    f.core
        .record_pr(&a.id, "o/r", 1, pr_state(PrState::Merged), true);
    f.core.settle_merged();
    assert_eq!(f.core.get(&a.id).unwrap().unread, 1);

    // Its own pull request merges while it is busy with the next ask.
    f.core.send(to(&[&a.id], "and now?")).unwrap();
    reply(&f.core, &a.id, conn, "https://github.com/o/r/pull/2");
    f.core
        .record_pr(&a.id, "o/r", 2, pr_state(PrState::Open), true);
    f.core.send(to(&[&a.id], "one more thing")).unwrap();
    f.core
        .record_pr(&a.id, "o/r", 2, pr_state(PrState::Merged), false);
    f.core.settle_merged();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
    assert!(f
        .core
        .messages(&a.id, None, 50)
        .unwrap()
        .iter()
        .all(|m| m.role != Role::System));
}

#[tokio::test]
async fn a_watched_pull_request_wakes_its_mate_with_news() {
    use ttyl_api::api::{PullCheckRun, PullDetail};
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "open a PR")).unwrap();
    reply(&f.core, &a.id, conn, "Opened https://github.com/o/r/pull/7");
    let mut pr = PullDetail {
        repo: "o/r".into(),
        number: 7,
        url: "https://github.com/o/r/pull/7".into(),
        title: "Ship it".into(),
        body: String::new(),
        body_html: None,
        state: PrState::Open,
        author: None,
        head: "feat".into(),
        base: "main".into(),
        head_sha: "a".into(),
        merge_sha: None,
        created_at: None,
        updated_at: None,
        additions: 1,
        deletions: 0,
        changed_files: 1,
        commits: 1,
        mergeable: Some(true),
        mergeable_state: Some("clean".into()),
        checks: vec![],
        files: vec![],
        timeline: vec![],
        can_act: true,
    };
    let before = f.core.messages(&a.id, None, 50).unwrap().len();
    f.core.record_watch(&a.id, &pr, None);
    let prev = super::prs::watch_news(None, &pr).0;
    assert_eq!(f.core.messages(&a.id, None, 50).unwrap().len(), before);

    pr.checks.push(PullCheckRun {
        name: "test".into(),
        status: "completed".into(),
        conclusion: Some("failure".into()),
        url: None,
    });
    f.core.record_watch(&a.id, &pr, Some(&prev));
    let log = f.core.messages(&a.id, None, 50).unwrap();
    let last = log.last().unwrap();
    assert_eq!(last.from.as_deref(), Some("GitHub"));
    assert!(last
        .text
        .starts_with("News on o/r#7 (Ship it):\n- Checks failing on `feat`: `test`."));
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
}

// ---- usage (core/usage.rs) ------------------------------------------------

#[tokio::test]
async fn usage_comes_from_the_sessions_and_holds_messages_until_reset() {
    use ttyl_api::api::LimitStatus;
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    assert!(f.core.usage().windows.is_empty());

    let reset_s = (now_ms() / 1000 + 3600) as f64;
    for (kind, status, used) in [
        ("seven_day", "allowed", 0.4),
        ("five_hour", "rejected", 1.0),
    ] {
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::RateLimit {
                req: 1,
                kind: Some(kind.into()),
                status: status.into(),
                utilization: Some(used),
                resets_at: Some(reset_s),
            },
        );
    }
    let u = f.core.usage();
    assert_eq!(u.windows[0].kind, "five_hour", "the session window first");
    assert_eq!(u.windows[0].status, LimitStatus::Limited);
    assert_eq!(u.windows[0].used, Some(100.0));
    assert_eq!(u.windows[1].used, Some(40.0));
    let reset_ms = reset_s as i64 * 1000;
    assert_eq!(u.limited_until, Some(reset_ms));

    // Held: stored and shown as queued, not sent, and the mate stays idle.
    let mut req = to(&[&a.id], "carry on");
    req.at_reset = true;
    let sent = f.core.send(req).unwrap();
    let held = sent.deliveries[0].msg_id.clone();
    assert!(events(&mut rx).is_empty());
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.status, Status::Waiting);
    let q = v.queued;
    assert_eq!(
        q[0].hold_until,
        Some(reset_ms + super::usage::RESET_MARGIN_MS)
    );

    // Not due yet; then the limit resets and it goes.
    f.core.release_due(now_ms());
    assert!(events(&mut rx).is_empty());
    f.core.release_due(reset_ms + super::usage::RESET_MARGIN_MS);
    let got = events(&mut rx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].1.msg_id, held);
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
    assert_eq!(f.core.usage().limited_until, None, "the reset has passed");
}

#[tokio::test]
async fn a_held_message_can_go_now_and_without_a_limit_nothing_is_held() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    let mut req = to(&[&a.id], "no limit hit");
    req.at_reset = true;
    f.core.send(req).unwrap();
    assert_eq!(events(&mut rx).len(), 1, "goes at once");

    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::RateLimit {
            req: 1,
            kind: None,
            status: "rejected".into(),
            utilization: None,
            resets_at: Some((now_ms() + 3_600_000) as f64),
        },
    );
    let mut req = to(&[&a.id], "later please");
    req.at_reset = true;
    let held = f.core.send(req).unwrap().deliveries[0].msg_id.clone();
    assert!(events(&mut rx).is_empty());
    f.core.send_now(&a.id, &held).unwrap();
    let got = events(&mut rx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].1.msg_id, held);
}

// ---- hibernation (core/sleep.rs) -------------------------------------------

#[derive(Default)]
struct Counting {
    starts: std::sync::Mutex<Vec<String>>,
    stops: std::sync::Mutex<Vec<String>>,
}

impl crate::engine::Engine for Counting {
    fn start(&self, spec: &crate::engine::LaunchSpec) -> anyhow::Result<()> {
        self.starts.lock().unwrap().push(spec.mate_id.clone());
        Ok(())
    }
    fn stop(&self, mate_id: &str) {
        self.stops.lock().unwrap().push(mate_id.into());
    }
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
}

#[tokio::test]
async fn an_idle_mate_sleeps_and_wakes_on_its_next_message() {
    let dir = tempfile::tempdir().unwrap();
    let engine = Arc::new(Counting::default());
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        engine.clone(),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    let a = new(&core);
    let (conn, mut rx) = connect(&core, &a.id);
    core.send(to(&[&a.id], "hi")).unwrap();
    reply(&core, &a.id, conn, "hello");
    // The first start runs on its own thread: count only once it's done,
    // or a slow runner counts it again as the wake below.
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let starts = engine.starts.lock().unwrap().len();

    // Not idle long enough yet.
    core.hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    assert!(!core.get(&a.id).unwrap().asleep);

    core.age(&a.id, 120_000);
    core.hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    // It wraps up first, then sleeps.
    assert!(!core.get(&a.id).unwrap().asleep);
    answer_wrap_up(&core, &a.id, conn, &mut rx, "Said hello.");
    let v = core.get(&a.id).unwrap();
    assert!(v.asleep);
    assert_eq!(v.status, Status::Waiting, "asleep is not an error");
    assert_eq!(*engine.stops.lock().unwrap(), vec![a.id.clone()]);
    // The old channel closing late changes nothing.
    core.channel_closed(&a.id, conn);
    core.tick();
    assert_eq!(core.get(&a.id).unwrap().status, Status::Waiting);

    // A message wakes it: the session starts and the message waits for it.
    core.send(to(&[&a.id], "one more thing")).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(100));
    assert_eq!(engine.starts.lock().unwrap().len(), starts + 1);
    let v = core.get(&a.id).unwrap();
    assert!(!v.asleep);
    assert_eq!(v.status, Status::Running);
    let (_conn, mut rx) = connect(&core, &a.id);
    let got = events(&mut rx);
    assert_eq!(got.last().unwrap().0, "one more thing");
}

/// An engine whose start waits for the test to open its gate, and which
/// reports the session gone until it has started.
struct Gated {
    gate: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
    started: std::sync::atomic::AtomicBool,
}

impl crate::engine::Engine for Gated {
    fn start(&self, _spec: &crate::engine::LaunchSpec) -> anyhow::Result<()> {
        let _ = self
            .gate
            .lock()
            .unwrap()
            .recv_timeout(std::time::Duration::from_secs(10));
        self.started
            .store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        Some(self.started.load(std::sync::atomic::Ordering::SeqCst))
    }
}

#[tokio::test]
async fn a_new_mate_shows_while_its_session_starts() {
    let dir = tempfile::tempdir().unwrap();
    let (open, gate) = std::sync::mpsc::channel();
    let engine = Arc::new(Gated {
        gate: std::sync::Mutex::new(gate),
        started: Default::default(),
    });
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        engine.clone(),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    // Created, and a message queued for it, before its session is up.
    let sent = core.send(to(&[], "hello")).unwrap();
    assert!(!engine.started.load(std::sync::atomic::Ordering::SeqCst));
    let id = sent.created[0].clone();
    assert_eq!(core.get(&id).unwrap().status, Status::Running);
    // The watchdog doesn't take a session that is still starting for dead.
    core.tick();
    assert_eq!(core.get(&id).unwrap().status, Status::Running);
    open.send(()).unwrap();
    core.wait_started(&id, std::time::Duration::from_secs(10));
    assert!(engine.started.load(std::sync::atomic::Ordering::SeqCst));
    let (_conn, mut rx) = connect(&core, &id);
    assert_eq!(events(&mut rx).last().unwrap().0, "hello");
}

#[tokio::test]
async fn a_busy_mate_never_sleeps() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "long job")).unwrap();
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    assert!(!f.core.get(&a.id).unwrap().asleep);
}

#[tokio::test]
async fn switching_agent_hands_over_a_brief_but_a_model_change_does_not() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "fix the parser")).unwrap();
    reply(
        &f.core,
        &a.id,
        conn,
        "done, see https://github.com/o/r/pull/3",
    );
    let patch = |m: &str| {
        f.core
            .patch(
                &a.id,
                PatchMate {
                    model: Some(m.into()),
                    ..Default::default()
                },
            )
            .unwrap()
    };
    let notes = |rx: &mut mpsc::UnboundedReceiver<DaemonFrame>| -> Vec<String> {
        events(rx)
            .into_iter()
            .filter(|(_, m)| m.kind == EventKind::System)
            .map(|(c, _)| c)
            .collect()
    };

    patch("opus");
    let (_c, mut rx) = connect(&f.core, &a.id);
    let got = notes(&mut rx);
    assert!(got
        .iter()
        .any(|n| n.contains("Your previous session ended.")));
    assert!(!got.iter().any(|n| n.contains("moved you")));

    patch("codex");
    let (_c, mut rx) = connect(&f.core, &a.id);
    let got = notes(&mut rx);
    let brief = got
        .iter()
        .find(|n| n.starts_with("The owner moved you from Claude Code to Codex."))
        .expect("a brief");
    assert!(brief.contains("- o/r#3 (open)"));
}

#[tokio::test]
async fn skills_go_to_the_profiles_picked() {
    let f = fixture();
    let profiles = f.core.profiles().unwrap();
    assert!(profiles.contains(&"default".to_string()) && profiles.contains(&"code".to_string()));
    let skill = |p: &str| {
        f.core
            .cfg
            .profiles_dir
            .join(p)
            .join(".claude/skills/change-review")
    };

    // A starter skill, for every profile.
    let preview = f.core.preview_skills("ttyl:change-review").unwrap();
    assert_eq!(preview.kind, "skills");
    assert_eq!(preview.skills[0].name, "change-review");
    let added = f
        .core
        .add_skills(ttyl_api::api::AddSkills {
            source: "ttyl:change-review".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(added.len(), 1);
    assert!(added[0].profiles.is_none());
    for p in &profiles {
        assert!(skill(p).join("SKILL.md").is_file(), "{p}");
    }
    assert!(f
        .core
        .skill_catalog()
        .iter()
        .any(|l| l.id == "change-review" && l.added));

    // Only `code`: the others lose ttyld's copy.
    f.core
        .set_skill_profiles("change-review", Some(vec!["code".into()]))
        .unwrap();
    assert!(skill("code").join("SKILL.md").is_file());
    assert!(!skill("default").exists());

    // A skill the owner wrote by hand is never touched.
    let own = f
        .core
        .cfg
        .profiles_dir
        .join("default/.claude/skills/change-review");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("SKILL.md"), "mine").unwrap();
    f.core.set_skill_profiles("change-review", None).unwrap();
    assert_eq!(
        std::fs::read_to_string(own.join("SKILL.md")).unwrap(),
        "mine"
    );

    // Removing takes ttyld's copies out, and only those.
    f.core.remove_skill("change-review").unwrap();
    assert!(!skill("code").exists());
    assert!(own.join("SKILL.md").is_file());
    assert!(f.core.skills().is_empty());

    // A folder of skills from disk; pick one.
    let src = f._dir.path().join("src/pack");
    std::fs::create_dir_all(src.join("a")).unwrap();
    std::fs::write(
        src.join("a/SKILL.md"),
        "---\nname: alpha\ndescription: A\n---\n",
    )
    .unwrap();
    std::fs::create_dir_all(src.join("b")).unwrap();
    std::fs::write(src.join("b/SKILL.md"), "---\nname: beta\n---\n").unwrap();
    let preview = f.core.preview_skills(&src.display().to_string()).unwrap();
    let names: Vec<&str> = preview.skills.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["alpha", "beta"]);
    f.core
        .add_skills(ttyl_api::api::AddSkills {
            source: src.display().to_string(),
            skills: vec!["beta".into()],
            profiles: Some(vec!["default".into()]),
        })
        .unwrap();
    let all = f.core.skills();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].name, "beta");
    assert!(f
        .core
        .cfg
        .profiles_dir
        .join("default/.claude/skills/beta/SKILL.md")
        .is_file());
    assert!(!f
        .core
        .cfg
        .profiles_dir
        .join("code/.claude/skills/beta")
        .exists());
    // A profile made later gets the skills meant for it.
    f.core.set_skill_profiles("beta", None).unwrap();
    f.core
        .create_profile(ttyl_api::api::CreateProfile {
            name: "writer".into(),
            ..Default::default()
        })
        .unwrap();
    assert!(f
        .core
        .cfg
        .profiles_dir
        .join("writer/.claude/skills/beta/SKILL.md")
        .is_file());
}

// ---- pull request sets (core/pr_sets.rs) ----------------------------------

#[tokio::test]
async fn a_set_merge_card_asks_when_only_some_are_green() {
    use ttyl_api::api::{MergeScope, PullCheckRun, PullDetail};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "ship it everywhere")).unwrap();
    reply(
        &f.core,
        &a.id,
        conn,
        "Opened https://github.com/o/api/pull/1 and https://github.com/o/web/pull/2",
    );
    let pr = |repo: &str, number: u64, failing: bool| PullDetail {
        repo: repo.into(),
        number,
        url: format!("https://github.com/{repo}/pull/{number}"),
        title: "Ship it".into(),
        body: String::new(),
        body_html: None,
        state: PrState::Open,
        author: None,
        head: "ttyl/ship".into(),
        base: "main".into(),
        head_sha: "a".into(),
        merge_sha: None,
        created_at: None,
        updated_at: None,
        additions: 1,
        deletions: 0,
        changed_files: 1,
        commits: 1,
        mergeable: Some(true),
        mergeable_state: Some("clean".into()),
        checks: vec![PullCheckRun {
            name: "ci".into(),
            status: "completed".into(),
            conclusion: Some(if failing { "failure" } else { "success" }.into()),
            url: None,
        }],
        files: vec![],
        timeline: vec![],
        can_act: true,
    };
    f.core.record_watch(&a.id, &pr("o/api", 1, false), None);
    f.core.record_watch(&a.id, &pr("o/web", 2, true), None);
    request_merge(&f.core, &a.id, conn, "o/api#1");
    let m = f.core.merges().unwrap().remove(0);
    let set: Vec<(&str, u64, Option<bool>)> = m
        .set
        .iter()
        .map(|p| (p.repo.as_str(), p.number, p.green))
        .collect();
    assert_eq!(
        set,
        vec![("o/api", 1, Some(true)), ("o/web", 2, Some(false))]
    );

    // Mixed: a plain yes is refused, so the owner chooses.
    let err = f
        .core
        .merge_card(&m.id, None, Default::default())
        .await
        .unwrap_err();
    assert!(err.to_string().contains("only some"), "{err}");
    let v = f
        .core
        .merge_card(
            &m.id,
            Some(MergeScope::Wait),
            ttyl_api::api::MergeMethod::Squash,
        )
        .await
        .unwrap();
    assert!(v.waiting);
    assert_eq!(v.state, MergeState::Open);
    // The pick is kept for when the set goes green.
    let kept: Option<String> = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT merge_method FROM merges WHERE id = ?1",
            [&m.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept.as_deref(), Some("squash"));

    // Green only: o/api#1 is tried, and the refusal is on the card.
    let v = f
        .core
        .merge_card(&m.id, Some(MergeScope::Green), Default::default())
        .await
        .unwrap();
    assert_eq!(v.state, MergeState::Open);
    assert!(!v.waiting);
    assert!(
        v.note
            .as_deref()
            .unwrap()
            .starts_with("GitHub refused o/api#1"),
        "{:?}",
        v.note
    );

    // Both merge: the card closes, o/web#2 gets a merged card of its own,
    // and the mate hears about both.
    events(&mut rx);
    f.core.member_merged(&m.id, "o/api", 1, "s1");
    f.core.member_merged(&m.id, "o/web", 2, "s2");
    let v = f
        .core
        .finish_set_merge(&m.id, &["o/api#1".into(), "o/web#2".into()], None)
        .unwrap();
    assert_eq!(v.state, MergeState::Merged);
    let all = f.core.merges().unwrap();
    assert!(all
        .iter()
        .any(|x| x.repo == "o/web" && x.number == 2 && x.state == MergeState::Merged));
    let got = events(&mut rx);
    assert!(got
        .iter()
        .any(|(t, _)| t.contains("merged o/api#1, o/web#2")));
}

// ---- the cleanup sweep (core/cleanup.rs) ----------------------------------

#[tokio::test]
async fn the_sweep_clears_what_closed_mates_left_and_keeps_unsaved_work() {
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    let root = tempfile::tempdir().unwrap();
    let remotes = tempfile::tempdir().unwrap();
    let git = |p: &Path, args: &[&str]| {
        let o = std::process::Command::new("git")
            .arg("-C")
            .arg(p)
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            o.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&o.stderr)
        );
        String::from_utf8_lossy(&o.stdout).trim().to_owned()
    };
    for n in ["api", "web"] {
        let p = root.path().join(n);
        std::fs::create_dir_all(&p).unwrap();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["commit", "-q", "--allow-empty", "-m", "x"]);
    }
    let origin = remotes.path().join("api.git");
    git(remotes.path(), &["init", "-q", "--bare", "api.git"]);
    let api_repo = root.path().join("api");
    git(
        &api_repo,
        &["remote", "add", "origin", &origin.display().to_string()],
    );
    git(&api_repo, &["push", "-q", "origin", "main"]);
    f.core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                sources: Some(vec![ttyl_api::api::WorkspaceSource {
                    kind: ttyl_api::api::SourceKind::Folder,
                    path: root.path().display().to_string(),
                    excluded: vec![],
                }]),
                worktrees: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    let set = f.core.mate_set(&a.id).unwrap();
    let (api, web) = (
        PathBuf::from(&set.repos[0].path),
        PathBuf::from(&set.repos[1].path),
    );
    // The sweep reports worktrees as git lists them, symlinks resolved: on
    // macOS the temporary folder's /var is /private/var. On Windows git
    // writes `C:/…`, with no `\\?\`.
    let real = |p: &Path| {
        let real = std::fs::canonicalize(p).unwrap().display().to_string();
        if cfg!(windows) {
            real.trim_start_matches(r"\\?\").replace('\\', "/")
        } else {
            real
        }
    };
    let (api_real, web_real) = (real(&api), real(&web));
    f.core.start_branch(&a.id, "ttyl/done").unwrap();
    // api: committed and pushed. web: committed, never pushed, and a file
    // left uncommitted.
    git(&api, &["commit", "-q", "--allow-empty", "-m", "api work"]);
    git(&api, &["push", "-q", "origin", "ttyl/done"]);
    git(&web, &["commit", "-q", "--allow-empty", "-m", "web work"]);
    std::fs::write(web.join("wip.txt"), "x").unwrap();
    let b_set = f.core.mate_set(&b.id).unwrap();

    // a closes; b stays open.
    {
        let mut inner = f.core.lock();
        inner.live.remove(&a.id);
        inner
            .db
            .execute("UPDATE mates SET closed_at = 1 WHERE id = ?1", [&a.id])
            .unwrap();
    }
    assert!(f.core.sweep_due());
    let v = f.core.sweep();
    assert_eq!(v.removed, vec![api_real]);
    assert!(!api.exists());
    assert_eq!(v.deleted_branches.len(), 1, "{v:?}");
    assert!(v.deleted_branches[0].ends_with("api: ttyl/done"));
    assert!(git(&api_repo, &["branch", "--list", "ttyl/done"]).is_empty());
    // web is kept with its reason, and so is its branch (checked out there).
    assert!(web.exists());
    assert_eq!(v.kept.len(), 1, "{v:?}");
    assert_eq!(v.kept[0].reason, "uncommitted changes");
    assert_eq!(v.kept[0].workspace, Some(1));
    // The open mate's worktrees are untouched.
    for r in &b_set.repos {
        assert!(Path::new(&r.path).exists());
    }

    // Once the file is gone, web's worktree goes; the branch stays, as its
    // commit is on no remote.
    std::fs::remove_file(web.join("wip.txt")).unwrap();
    let v = f.core.sweep();
    assert_eq!(v.removed, vec![web_real]);
    assert_eq!(v.kept.len(), 1);
    assert_eq!(v.kept[0].reason, "unpushed commits");
    assert_eq!(v.kept[0].branch.as_deref(), Some("ttyl/done"));
    assert_eq!(f.core.cleanup(), v);
    assert!(!f.core.sweep_due());
}

#[test]
fn the_locale_is_validated_and_stored() {
    // Only English here: the language is process-wide and other tests
    // read English notifications.
    let f = fixture();
    assert!(matches!(
        f.core.set_locale("fr"),
        Err(CoreError::BadRequest(_))
    ));
    assert_eq!(f.core.set_locale("en-GB").unwrap().locale, "en");
    let stored: String = f
        .core
        .lock()
        .db
        .query_row("SELECT value FROM meta WHERE key = 'locale'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(stored, "en");
}

#[test]
fn the_appearance_is_validated_and_kept() {
    use ttyl_api::api::{Appearance, ColorScheme, Density, InputMode, PanelStyle, TerminalColours};
    let f = fixture();
    assert_eq!(f.core.appearance(), Appearance::default());

    let moss = Appearance {
        theme: "moss".into(),
        dark_theme: "ink".into(),
        light_theme: "moss".into(),
        scheme: ColorScheme::Light,
        style: PanelStyle::Seamless,
        density: Density::Compact,
        accent: Some("#3D6EF5".into()),
        translucent: false,
        input: InputMode::Inline,
        terminal_colours: TerminalColours::Ttyl,
        themes: Vec::new(),
    };
    let saved = f.core.set_appearance(moss.clone()).unwrap();
    assert_eq!(saved.accent.as_deref(), Some("#3d6ef5"));
    assert_eq!(f.core.appearance(), saved);

    for bad in [
        Appearance {
            theme: "../etc".into(),
            ..moss.clone()
        },
        Appearance {
            theme: String::new(),
            ..moss.clone()
        },
        Appearance {
            dark_theme: "../etc".into(),
            ..moss.clone()
        },
        Appearance {
            light_theme: "Not A Slug".into(),
            ..moss.clone()
        },
        Appearance {
            accent: Some("blue".into()),
            ..moss.clone()
        },
        Appearance {
            accent: Some("#fff".into()),
            ..moss.clone()
        },
    ] {
        assert!(matches!(
            f.core.set_appearance(bad),
            Err(CoreError::BadRequest(_))
        ));
    }
    assert_eq!(f.core.appearance(), saved, "a refused one changes nothing");

    // A saved one reaches every client, so a phone matching the Mac follows it.
    let (_, mut rx) = f.core.subscribe();
    let plum = f
        .core
        .set_appearance(Appearance {
            theme: "plum".into(),
            ..saved.clone()
        })
        .unwrap();
    assert!(
        matches!(rx.try_recv(), Ok(StreamEvent::Appearance { appearance }) if appearance == plum)
    );
    assert!(f
        .core
        .set_appearance(Appearance {
            theme: "../etc".into(),
            ..plum.clone()
        })
        .is_err());
    assert!(rx.try_recv().is_err(), "a refused one says nothing");

    // A body with fields left out keeps their defaults.
    let partial: Appearance = serde_json::from_str(r#"{"theme":"plum"}"#).unwrap();
    assert!(partial.themes.is_empty());
    assert_eq!(
        partial,
        Appearance {
            theme: "plum".into(),
            ..Appearance::default()
        }
    );
}

#[test]
fn imported_themes_are_validated_kept_and_sent_with_the_appearance() {
    use ttyl_api::api::{Appearance, ImportedTheme, ThemePalette};
    let f = fixture();
    let palette = |bg: &str| ThemePalette {
        bg: bg.into(),
        fg: "#F0F0F0".into(),
        accent: "#3d6ef5".into(),
        ..ThemePalette::default()
    };
    let mine = ImportedTheme {
        id: "mine".into(),
        name: "  Mine ".into(),
        light: None,
        dark: Some(palette("#101010")),
    };
    let (_, mut rx) = f.core.subscribe();
    let saved = f
        .core
        .set_appearance(Appearance {
            theme: "mine".into(),
            themes: vec![mine.clone()],
            ..Appearance::default()
        })
        .unwrap();
    let kept = &saved.themes[0];
    assert_eq!(kept.name, "Mine");
    assert_eq!(kept.dark.as_ref().unwrap().fg, "#f0f0f0");
    assert_eq!(f.core.appearance(), saved);
    assert!(
        matches!(rx.try_recv(), Ok(StreamEvent::Appearance { appearance }) if appearance.themes == saved.themes),
        "the phone hears the imported theme with the look"
    );

    let with = |t: ImportedTheme| Appearance {
        themes: vec![t],
        ..saved.clone()
    };
    for bad in [
        with(ImportedTheme {
            id: "Mine!".into(),
            ..mine.clone()
        }),
        with(ImportedTheme {
            name: " ".into(),
            ..mine.clone()
        }),
        with(ImportedTheme {
            dark: None,
            ..mine.clone()
        }),
        with(ImportedTheme {
            light: Some(palette("black")),
            ..mine.clone()
        }),
        with(ImportedTheme {
            dark: Some(ThemePalette {
                cursor: Some("yellow".into()),
                ..palette("#101010")
            }),
            ..mine.clone()
        }),
        with(ImportedTheme {
            dark: Some(ThemePalette {
                ansi: Some(std::array::from_fn(|i| {
                    if i == 9 {
                        "red".into()
                    } else {
                        "#000000".into()
                    }
                })),
                ..palette("#101010")
            }),
            ..mine.clone()
        }),
        Appearance {
            themes: vec![mine.clone(), mine.clone()],
            ..saved.clone()
        },
    ] {
        assert!(matches!(
            f.core.set_appearance(bad),
            Err(CoreError::BadRequest(_))
        ));
    }
    assert_eq!(f.core.appearance(), saved, "a refused one changes nothing");

    let slotted = f
        .core
        .set_appearance(with(ImportedTheme {
            dark: Some(ThemePalette {
                selection: Some("#FFD166".into()),
                ansi: Some(std::array::from_fn(|_| "#ABCDEF".into())),
                ..palette("#101010")
            }),
            ..mine.clone()
        }))
        .unwrap();
    let dark = slotted.themes[0].dark.as_ref().unwrap();
    assert_eq!(
        (
            dark.selection.as_deref(),
            dark.ansi.as_ref().map(|a| a[15].as_str()),
            dark.cursor.as_deref()
        ),
        (Some("#ffd166"), Some("#abcdef"), None),
        "the slots and the 16 colours are kept, lowercased, and an unset one stays unset"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn step_output_over_the_socket() {
    use futures_util::StreamExt;
    use tokio_tungstenite::tungstenite::Message as WsMessage;
    let f = fixture();
    let mate = f.core.create(CreateMate::default()).unwrap();
    let socket = f._dir.path().join("s.sock");
    let core = f.core.clone();
    let sock = socket.clone();
    tokio::spawn(async move { crate::serve_socket(core, &sock).await });
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let client = ttyl_client::Client::new(&socket);
    async fn next<S, E>(ws: &mut S) -> String
    where
        S: futures_util::Stream<Item = Result<WsMessage, E>> + Unpin,
        E: std::fmt::Debug,
    {
        match tokio::time::timeout(std::time::Duration::from_secs(5), ws.next()).await {
            Ok(Some(Ok(WsMessage::Binary(b)))) => String::from_utf8_lossy(&b).into_owned(),
            other => panic!("no output: {other:?}"),
        }
    }
    f.core
        .step_outputs
        .append(&mate.id, "toolu_1", "compiling\n")
        .unwrap();
    let path = format!("/v1/mates/{}/steps/toolu_1/output", mate.id);
    let mut ws = client.ws(&path).await.unwrap();
    // What it printed so far, then what comes next.
    assert_eq!(next(&mut ws).await, "compiling\n");
    f.core
        .step_outputs
        .append(&mate.id, "toolu_1", "3 passed\n")
        .unwrap();
    assert_eq!(next(&mut ws).await, "3 passed\n");
    // A mate that isn't open has no steps to show.
    assert!(client
        .ws("/v1/mates/c_nobody/steps/toolu_1/output")
        .await
        .is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_has_terminals_of_its_own() {
    use ttyl_api::api::{OpenTerm, TermView};
    let f = fixture();
    let dir = f._dir.path().join("project");
    std::fs::create_dir_all(&dir).unwrap();
    for n in [1, 2] {
        f.core
            .put_workspace(
                n,
                PutWorkspace {
                    dirs: Some(vec![dir.display().to_string()]),
                    ..Default::default()
                },
            )
            .unwrap();
    }
    let mate = f.core.create(CreateMate::default()).unwrap();
    let opened = f.core.open_workspace_term(2, &OpenTerm::default()).unwrap();
    assert_eq!(opened.mate_id, "router.2");
    assert_eq!(opened.opened_by, "owner");

    // Listed for its own workspace, not for another or for a mate.
    let listed: Vec<TermView> = api_json(&f.core, "/v1/workspaces/2/terms").await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, opened.id);
    let other: Vec<TermView> = api_json(&f.core, "/v1/workspaces/1/terms").await;
    assert!(other.is_empty());
    let mates: Vec<TermView> = api_json(&f.core, &format!("/v1/mates/{}/terms", mate.id)).await;
    assert!(mates.is_empty());

    // A sign-in needs an agent to sign in.
    let login = OpenTerm {
        kind: Some("login".into()),
        ..Default::default()
    };
    assert!(f.core.open_workspace_term(2, &login).is_err());

    // They go with the workspace.
    f.core.remove_workspace(2).unwrap();
    assert!(f.core.list_workspace_terms(2).unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn session_terminals_over_the_socket() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message as WsMessage;
    let f = fixture();
    let mate = f.core.create(CreateMate::default()).unwrap();
    let socket = f._dir.path().join("t.sock");
    let core = f.core.clone();
    let sock = socket.clone();
    tokio::spawn(async move { crate::serve_socket(core, &sock).await });
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let client = ttyl_client::Client::new(&socket);
    let term: ttyl_api::api::TermView = client
        .post(
            &format!("/v1/mates/{}/terms", mate.id),
            &ttyl_api::api::OpenTerm::default(),
        )
        .await
        .unwrap();
    assert_eq!(term.kind, "shell");
    let listed: Vec<ttyl_api::api::TermView> = client
        .get(&format!("/v1/mates/{}/terms", mate.id))
        .await
        .unwrap();
    assert_eq!(listed.len(), 1);

    let mut ws = client
        .ws(&format!("/v1/terms/{}/io", term.id))
        .await
        .unwrap();
    // On Windows the shell is PowerShell, and ConPTY's Enter is `\r`.
    let line = if cfg!(windows) {
        "echo \"ws-$((6*7)) $env:TTYL_MATE\"\r"
    } else {
        "echo ws-$((6*7)) $TTYL_MATE\n"
    };
    ws.send(WsMessage::Text(line.into())).await.unwrap();
    let mut seen = String::new();
    let want = format!("ws-42 {}", mate.id);
    let read = async {
        while let Some(Ok(m)) = ws.next().await {
            if let WsMessage::Binary(b) = m {
                seen.push_str(&String::from_utf8_lossy(&b));
                if seen.contains(&want) {
                    return;
                }
            }
        }
    };
    tokio::time::timeout(crate::terms::SHELL_START, read)
        .await
        .unwrap_or_else(|_| panic!("no echo in: {seen}"));

    // A second client attaching later gets the scrollback first.
    let mut late = client
        .ws(&format!("/v1/terms/{}/io", term.id))
        .await
        .unwrap();
    match tokio::time::timeout(std::time::Duration::from_secs(5), late.next()).await {
        Ok(Some(Ok(WsMessage::Binary(b)))) => {
            assert!(String::from_utf8_lossy(&b).contains(&want))
        }
        other => panic!("no scrollback: {other:?}"),
    }

    let _: () = client
        .request(
            hyper::Method::POST,
            &format!("/v1/terms/{}/resize", term.id),
            Some(&ttyl_api::api::ResizeTerm { cols: 90, rows: 20 }),
        )
        .await
        .unwrap();
    // Closing the mate closes its terminals.
    f.core.archive(&mate.id).unwrap();
    assert!(f.core.terms.list(&mate.id).is_empty());
}

fn artifact_events(
    rx: &mut broadcast::Receiver<StreamEvent>,
) -> (Vec<MessageView>, Vec<ArtifactView>) {
    let (mut msgs, mut arts) = (Vec::new(), Vec::new());
    while let Ok(ev) = rx.try_recv() {
        match ev {
            StreamEvent::Message { message } => msgs.push(message),
            StreamEvent::Artifact { artifact } => arts.push(artifact),
            _ => {}
        }
    }
    (msgs, arts)
}

#[tokio::test]
async fn publishing_again_makes_the_next_version() {
    let f = fixture();
    let a = new(&f.core);
    let (_, mut stream) = f.core.subscribe();
    let path = Path::new("/work/plans/meal-plan.md");
    let (id, n) = f
        .core
        .publish_artifact(&a.id, path, b"# Monday", None)
        .unwrap();
    assert_eq!(n, 1);
    let (id2, n) = f
        .core
        .publish_artifact(&a.id, path, b"# Monday\n# Tuesday", None)
        .unwrap();
    assert_eq!((id2.as_str(), n), (id.as_str(), 2));

    let view = f.core.artifact(&id).unwrap();
    assert_eq!(view.title, "Meal plan");
    assert_eq!(view.kind, ArtifactKind::Doc);
    assert_eq!(view.name, "meal-plan.md");
    assert_eq!(view.mate_id, a.id);
    assert_eq!(view.workspace_id, 1);
    assert_eq!(view.latest, 2);
    let versions: Vec<(u32, u64)> = view.versions.iter().map(|v| (v.n, v.size)).collect();
    assert_eq!(versions, vec![(1, 8), (2, 18)]);

    let log = f.core.messages(&a.id, None, 10).unwrap();
    let announced: Vec<_> = log
        .iter()
        .map(|m| (m.role, m.text.as_str(), m.artifact.clone()))
        .collect();
    let at = |version| ArtifactRef {
        id: id.clone(),
        title: "Meal plan".into(),
        kind: ArtifactKind::Doc,
        version,
    };
    assert_eq!(
        announced,
        vec![
            (Role::Mate, "Meal plan", Some(at(1))),
            (Role::Mate, "Meal plan", Some(at(2))),
        ]
    );

    let (msgs, arts) = artifact_events(&mut stream);
    let streamed: Vec<_> = msgs.into_iter().map(|m| m.artifact).collect();
    assert_eq!(streamed, vec![Some(at(1)), Some(at(2))]);
    assert_eq!(
        arts.iter().map(|a| a.latest).collect::<Vec<_>>(),
        vec![1, 2]
    );
}

#[tokio::test]
async fn the_same_bytes_again_add_nothing() {
    let f = fixture();
    let a = new(&f.core);
    let path = Path::new("/work/notes.md");
    let (id, _) = f.core.publish_artifact(&a.id, path, b"same", None).unwrap();
    let (_, mut stream) = f.core.subscribe();
    assert_eq!(
        f.core.publish_artifact(&a.id, path, b"same", None).unwrap(),
        (id.clone(), 1)
    );
    assert_eq!(f.core.artifact(&id).unwrap().versions.len(), 1);
    assert_eq!(f.core.messages(&a.id, None, 10).unwrap().len(), 1);
    let (msgs, arts) = artifact_events(&mut stream);
    assert!(msgs.is_empty() && arts.is_empty());

    // A new title alone renames it, still without a version or a message.
    assert_eq!(
        f.core
            .publish_artifact(&a.id, path, b"same", Some("  Trip\nnotes "))
            .unwrap(),
        (id.clone(), 1)
    );
    assert_eq!(f.core.artifact(&id).unwrap().title, "Trip notes");
    assert_eq!(f.core.messages(&a.id, None, 10).unwrap().len(), 1);
    let (msgs, arts) = artifact_events(&mut stream);
    assert!(msgs.is_empty());
    assert_eq!(arts.len(), 1);
}

#[tokio::test]
async fn each_mate_has_its_own_artifact_for_a_path() {
    let f = fixture();
    let (a, b) = (new(&f.core), new(&f.core));
    let path = Path::new("/work/plan.md");
    let (ida, _) = f.core.publish_artifact(&a.id, path, b"a", None).unwrap();
    let (idb, n) = f.core.publish_artifact(&b.id, path, b"a", None).unwrap();
    assert_ne!(ida, idb);
    assert_eq!(n, 1);
    assert_eq!(f.core.artifact(&idb).unwrap().mate_id, b.id);
    assert!(matches!(
        f.core.publish_artifact("c_nobody", path, b"a", None),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn old_versions_are_pruned_but_the_first_is_kept() {
    let f = fixture();
    let a = new(&f.core);
    let path = Path::new("/work/log.txt");
    let mut id = String::new();
    for i in 1..=52 {
        let (got, n) = f
            .core
            .publish_artifact(&a.id, path, format!("run {i}").as_bytes(), None)
            .unwrap();
        assert_eq!(n, i);
        id = got;
    }
    let view = f.core.artifact(&id).unwrap();
    let kept: Vec<u32> = view.versions.iter().map(|v| v.n).collect();
    let want: Vec<u32> = std::iter::once(1).chain(4..=52).collect();
    assert_eq!(kept, want);
    assert_eq!(view.latest, 52);
    assert_eq!(view.kind, ArtifactKind::Code);
    let dir = f.core.config().data_dir.join("artifacts").join(&id);
    let mut files: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    files.sort_by_key(|f| f.trim_end_matches(".txt").parse::<u32>().unwrap());
    let want: Vec<String> = want.iter().map(|n| format!("{n}.txt")).collect();
    assert_eq!(files, want);
    // Messages for pruned versions still say which version they announced.
    let log = f.core.messages(&a.id, None, 100).unwrap();
    assert_eq!(log.len(), 52);
    assert_eq!(log[1].artifact.as_ref().unwrap().version, 2);
}

#[tokio::test]
async fn artifacts_take_text_and_images_only() {
    let f = fixture();
    let a = new(&f.core);
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    let (id, _) = f
        .core
        .publish_artifact(&a.id, Path::new("/w/chart.PNG"), png, Some("Sales"))
        .unwrap();
    let view = f.core.artifact(&id).unwrap();
    assert_eq!(
        (view.kind, view.title.as_str()),
        (ArtifactKind::Image, "Sales")
    );
    for (name, kind) in [
        ("t.csv", ArtifactKind::Table),
        ("t.tsv", ArtifactKind::Table),
        ("p.html", ArtifactKind::Page),
        ("d.markdown", ArtifactKind::Doc),
        ("logo.svg", ArtifactKind::Image),
        ("flow.mmd", ArtifactKind::Diagram),
        ("Flow.MERMAID", ArtifactKind::Diagram),
        ("Makefile", ArtifactKind::Code),
        ("main.rs", ArtifactKind::Code),
    ] {
        let (id, _) = f
            .core
            .publish_artifact(&a.id, &Path::new("/w").join(name), b"x", None)
            .unwrap();
        assert_eq!(f.core.artifact(&id).unwrap().kind, kind, "{name}");
    }
    for (name, bytes) in [
        ("report.pdf", &b"%PDF-1.7\n\xe2\xe3\xcf\xd3"[..]),
        ("notes.md", &b"a\0b"[..]),
        ("logo.svg", &b"\xff\xfe<svg>"[..]),
    ] {
        assert!(
            matches!(
                f.core
                    .publish_artifact(&a.id, &Path::new("/x").join(name), bytes, None),
                Err(CoreError::BadRequest(_))
            ),
            "{name}"
        );
    }
    let big = vec![b'a'; MAX_ARTIFACT_BYTES + 1];
    assert!(matches!(
        f.core
            .publish_artifact(&a.id, Path::new("/w/big.txt"), &big, None),
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test]
async fn the_artifact_tool_publishes_and_acks_the_version() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let publish = |req: u64, path: &str, bytes: &[u8]| match f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Artifact {
            req,
            path: path.into(),
            title: None,
            data_b64: base64::engine::general_purpose::STANDARD.encode(bytes),
        },
    ) {
        Some(DaemonFrame::Ack {
            req: r,
            ok,
            error,
            artifact,
        }) if r == req => (ok, error, artifact),
        other => panic!("not an ack for {req}: {other:?}"),
    };
    let (true, None, Some(v1)) = publish(1, "/work/meal-plan.md", b"# Monday") else {
        panic!("v1 not published")
    };
    assert_eq!((v1.version, v1.title.as_str()), (1, "Meal plan"));
    let (true, None, Some(v2)) = publish(2, "/work/meal-plan.md", b"# Monday\n# Tuesday") else {
        panic!("v2 not published")
    };
    assert_eq!((v2.id.as_str(), v2.version), (v1.id.as_str(), 2));
    assert_eq!(f.core.artifact(&v1.id).unwrap().latest, 2);
    let log = f.core.messages(&a.id, None, 10).unwrap();
    let refs: Vec<_> = log
        .iter()
        .filter_map(|m| m.artifact.as_ref().map(|r| (r.id.as_str(), r.version)))
        .collect();
    assert_eq!(refs, [(v1.id.as_str(), 1), (v1.id.as_str(), 2)]);

    let (ok, error, artifact) = publish(3, "/work/report.pdf", b"%PDF-1.7\n\0\xe2");
    assert!(!ok);
    assert_eq!(artifact, None);
    assert!(error.unwrap().contains("send_file"));
    assert_eq!(f.core.artifacts(None, Some(&a.id)).unwrap().len(), 1);
}

#[tokio::test]
async fn restoring_a_version_publishes_its_bytes_as_the_next() {
    let f = fixture();
    let a = new(&f.core);
    let path = Path::new("/work/meal-plan.md");
    let (id, _) = f
        .core
        .publish_artifact(&a.id, path, b"Tuesday: soup\n", None)
        .unwrap();
    f.core
        .publish_artifact(&a.id, path, b"Tuesday: tacos\n", None)
        .unwrap();
    let (_, mut stream) = f.core.subscribe();

    let view = f.core.restore_artifact(&id, 1).unwrap();
    assert_eq!(view.latest, 3);
    let (_, v3) = f.core.artifact_file(&id, 3).unwrap();
    assert_eq!(std::fs::read(v3).unwrap(), b"Tuesday: soup\n");
    let last = f.core.messages(&a.id, None, 10).unwrap().pop().unwrap();
    assert_eq!(
        (last.role, last.text.as_str()),
        (Role::Mate, "Restored v1 as v3")
    );
    assert_eq!(last.artifact.unwrap().version, 3);
    let (msgs, arts) = artifact_events(&mut stream);
    assert_eq!(msgs.len(), 1);
    assert_eq!(arts.last().unwrap().latest, 3);

    // v1 is now the latest's bytes, so restoring it again adds nothing.
    assert_eq!(f.core.restore_artifact(&id, 1).unwrap().latest, 3);
    assert_eq!(f.core.messages(&a.id, None, 10).unwrap().len(), 3);
    assert_eq!(artifact_events(&mut stream).0.len(), 0);

    for (id, n) in [(id.as_str(), 9), ("a_nothing", 1)] {
        assert!(matches!(
            f.core.restore_artifact(id, n),
            Err(CoreError::NotFound(_))
        ));
    }
}

#[tokio::test]
async fn changes_are_a_diff_of_two_text_versions() {
    let f = fixture();
    let a = new(&f.core);
    let path = Path::new("/work/meal-plan.md");
    let (id, _) = f
        .core
        .publish_artifact(&a.id, path, b"Monday: rice\nTuesday: soup\n", None)
        .unwrap();
    f.core
        .publish_artifact(&a.id, path, b"Monday: rice\nTuesday: tacos\n", None)
        .unwrap();
    assert_eq!(
        f.core.artifact_changes(&id, 1, 2).unwrap(),
        "--- a/v1\n+++ b/v2\n@@ -1,2 +1,2 @@\n Monday: rice\n-Tuesday: soup\n+Tuesday: tacos\n"
    );
    assert_eq!(f.core.artifact_changes(&id, 2, 2).unwrap(), "");
    assert!(matches!(
        f.core.artifact_changes(&id, 1, 7),
        Err(CoreError::NotFound(_))
    ));

    let (img, _) = f
        .core
        .publish_artifact(&a.id, Path::new("/w/logo.svg"), b"<svg/>", None)
        .unwrap();
    f.core
        .publish_artifact(&a.id, Path::new("/w/logo.svg"), b"<svg></svg>", None)
        .unwrap();
    assert!(matches!(
        f.core.artifact_changes(&img, 1, 2),
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test]
async fn restore_and_changes_routes() {
    let f = fixture();
    let a = new(&f.core);
    let path = Path::new("/work/plan.md");
    let (doc, _) = f
        .core
        .publish_artifact(&a.id, path, b"one\n", None)
        .unwrap();
    f.core
        .publish_artifact(&a.id, path, b"two\n", None)
        .unwrap();
    let (png, _) = f
        .core
        .publish_artifact(&a.id, Path::new("/w/c.png"), b"\x89PNG", None)
        .unwrap();

    let (status, _, body) = api_with(
        &f.core,
        "POST",
        &format!("/v1/artifacts/{doc}/restore"),
        r#"{"version":1}"#,
    )
    .await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let view: ArtifactView = serde_json::from_slice(&body).unwrap();
    assert_eq!(view.latest, 3);
    for (uri, body) in [
        (format!("/v1/artifacts/{doc}/restore"), r#"{"version":8}"#),
        ("/v1/artifacts/a_none/restore".into(), r#"{"version":1}"#),
    ] {
        assert_eq!(api_with(&f.core, "POST", &uri, body).await.0, 404, "{uri}");
    }

    let changes: ArtifactChanges =
        api_json(&f.core, &format!("/v1/artifacts/{doc}/changes?from=2&to=3")).await;
    assert_eq!(
        changes,
        ArtifactChanges {
            from: 2,
            to: 3,
            diff: "--- a/v2\n+++ b/v3\n@@ -1 +1 @@\n-two\n+one\n".into(),
        }
    );
    for (uri, want) in [
        (format!("/v1/artifacts/{png}/changes?from=1&to=1"), 400),
        (format!("/v1/artifacts/{doc}/changes?from=1&to=9"), 404),
        (format!("/v1/artifacts/{doc}/changes?from=1"), 400),
    ] {
        assert_eq!(api(&f.core, "GET", &uri).await.0, want, "{uri}");
    }
}

/// Tests have no `ttyl-preview` beside them (the variable, if a test sets
/// it, names a missing one), so a page answers `unavailable`.
#[tokio::test]
async fn the_render_route_is_unavailable_without_the_helper() {
    let f = fixture();
    let (status, _, body) = api_with(
        &f.core,
        "POST",
        "/v1/render",
        r#"{"name": "a.html", "data_b64": "PHA+aGk8L3A+"}"#,
    )
    .await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(v["unavailable"].as_str().is_some(), "{v}");
    for (json, why) in [
        (
            r#"{"name": "a.md", "data_b64": "eA=="}"#,
            ".html page or a .mmd diagram",
        ),
        (
            r#"{"name": "a.html", "data_b64": "!!"}"#,
            "not valid base64",
        ),
    ] {
        let (status, _, body) = api_with(&f.core, "POST", "/v1/render", json).await;
        assert_eq!(status, 400);
        assert!(String::from_utf8_lossy(&body).contains(why), "{json}");
    }
}

async fn api(
    core: &Arc<Core>,
    method: &str,
    uri: &str,
) -> (axum::http::StatusCode, axum::http::HeaderMap, Vec<u8>) {
    api_with(core, method, uri, "").await
}

async fn api_with(
    core: &Arc<Core>,
    method: &str,
    uri: &str,
    json: &str,
) -> (axum::http::StatusCode, axum::http::HeaderMap, Vec<u8>) {
    use tower::ServiceExt;
    let req = axum::http::Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(axum::body::Body::from(json.to_owned()))
        .unwrap();
    let res = crate::api::router(core.clone()).oneshot(req).await.unwrap();
    let (parts, body) = res.into_parts();
    let body = axum::body::to_bytes(body, usize::MAX).await.unwrap();
    (parts.status, parts.headers, body.to_vec())
}

async fn api_json<T: serde::de::DeserializeOwned>(core: &Arc<Core>, uri: &str) -> T {
    let (status, _, body) = api(core, "GET", uri).await;
    assert_eq!(status, 200, "{uri}: {}", String::from_utf8_lossy(&body));
    serde_json::from_slice(&body).unwrap()
}

#[tokio::test]
async fn artifact_routes_list_read_and_delete() {
    let f = fixture();
    let (a, b) = (new(&f.core), new(&f.core));
    f.core
        .patch(
            &b.id,
            PatchMate {
                workspace: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
    let plan = Path::new("/work/plan.md");
    let (doc, _) = f.core.publish_artifact(&a.id, plan, b"# v1", None).unwrap();
    f.core.publish_artifact(&a.id, plan, b"# v2", None).unwrap();
    let (code, _) = f
        .core
        .publish_artifact(&a.id, Path::new("/work/main.rs"), b"fn main() {}", None)
        .unwrap();
    let (svg, _) = f
        .core
        .publish_artifact(&b.id, Path::new("/web/logo.svg"), b"<svg/>", None)
        .unwrap();

    let ids = |list: Vec<ArtifactView>| list.into_iter().map(|a| a.id).collect::<HashSet<_>>();
    let set = |want: &[&String]| want.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
    assert_eq!(
        ids(api_json(&f.core, "/v1/artifacts").await),
        set(&[&doc, &code, &svg])
    );
    assert_eq!(
        ids(api_json(&f.core, &format!("/v1/artifacts?mate={}", a.id)).await),
        set(&[&doc, &code])
    );
    assert_eq!(
        ids(api_json(&f.core, "/v1/artifacts?workspace=2").await),
        set(&[&svg])
    );
    assert_eq!(
        ids(api_json(&f.core, &format!("/v1/artifacts?workspace=2&mate={}", a.id)).await),
        set(&[])
    );

    let view: ArtifactView = api_json(&f.core, &format!("/v1/artifacts/{doc}")).await;
    assert_eq!((view.title.as_str(), view.latest), ("Plan", 2));

    for (id, n, body, ct) in [
        (&doc, 1, &b"# v1"[..], "text/markdown; charset=utf-8"),
        (&doc, 2, &b"# v2"[..], "text/markdown; charset=utf-8"),
        (&code, 1, &b"fn main() {}"[..], "text/plain; charset=utf-8"),
        (&svg, 1, &b"<svg/>"[..], "image/svg+xml"),
    ] {
        let (status, headers, got) =
            api(&f.core, "GET", &format!("/v1/artifacts/{id}/v/{n}/raw")).await;
        assert_eq!(status, 200);
        assert_eq!(got, body);
        assert_eq!(headers["content-type"], ct);
        assert_eq!(headers["x-content-type-options"], "nosniff");
        assert_eq!(headers["content-security-policy"], "sandbox");
        assert_eq!(headers["content-disposition"], "inline");
    }
    let (status, _, _) = api(&f.core, "GET", &format!("/v1/artifacts/{doc}/v/3/raw")).await;
    assert_eq!(status, 404);

    let log: serde_json::Value = api_json(&f.core, &format!("/v1/mates/{}/messages", a.id)).await;
    assert_eq!(
        log[0]["artifact"],
        serde_json::json!({ "id": doc, "title": "Plan", "kind": "doc", "version": 1 })
    );

    let (status, _, _) = api(&f.core, "DELETE", &format!("/v1/artifacts/{doc}")).await;
    assert_eq!(status, 204);
    for uri in [
        format!("/v1/artifacts/{doc}"),
        format!("/v1/artifacts/{doc}/v/2/raw"),
    ] {
        assert_eq!(api(&f.core, "GET", &uri).await.0, 404, "{uri}");
    }
    assert_eq!(
        api(&f.core, "DELETE", &format!("/v1/artifacts/{doc}"))
            .await
            .0,
        404
    );
    assert!(!f
        .core
        .config()
        .data_dir
        .join("artifacts")
        .join(&doc)
        .exists());
    let log = f.core.messages(&a.id, None, 10).unwrap();
    let texts: Vec<_> = log
        .iter()
        .map(|m| (m.text.as_str(), m.artifact.is_some()))
        .collect();
    assert_eq!(
        texts,
        vec![("Plan", false), ("Plan", false), ("Main", true)]
    );
}

/// Runs a turn of the mate's session to its end.
fn run_turn(core: &Arc<Core>, id: &str, conn: u64, turn: &str) {
    for done in [false, true] {
        let ack = core.channel_frame(
            id,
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
        assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    }
}

/// The mate's box: each message's text and the artifact version it carries.
fn box_log(core: &Core, id: &str) -> Vec<(String, Option<u32>)> {
    core.messages(id, None, 50)
        .unwrap()
        .into_iter()
        .map(|m| (m.text, m.artifact.map(|a| a.version)))
        .collect()
}

/// The folder the mate's worker is told to publish from (`TTYL_ARTIFACTS`).
fn artifacts_of(core: &Core, id: &str) -> PathBuf {
    let rec = core.lock().live.get(id).unwrap().rec.clone();
    core.prepare_launch(&core.lock(), &rec).unwrap().artifacts
}

/// The sessions of the messages announcing the mate's artifact versions.
fn announced_in(core: &Core, id: &str) -> Vec<Option<String>> {
    core.messages(id, None, 50)
        .unwrap()
        .into_iter()
        .filter(|m| m.artifact.is_some())
        .map(|m| m.session)
        .collect()
}

/// Each of the mate's artifacts in workspace `n`: its title and latest
/// version.
fn artifacts_in(core: &Core, id: &str, n: u32) -> Vec<(String, u32)> {
    core.artifacts(Some(n), Some(id))
        .unwrap()
        .into_iter()
        .map(|a| (a.title, a.latest))
        .collect()
}

#[tokio::test]
async fn the_artifacts_folder_is_published_when_a_turn_ends() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let plan = artifacts_of(&f.core, &a.id).join("meal-plan.md");
    std::fs::write(&plan, "# Monday").unwrap();
    assert!(f.core.artifacts(None, Some(&a.id)).unwrap().is_empty());

    run_turn(&f.core, &a.id, conn, "m_1");
    let list = f.core.artifacts(None, Some(&a.id)).unwrap();
    assert_eq!(list.len(), 1);
    let id = list[0].id.clone();
    assert_eq!((list[0].title.as_str(), list[0].latest), ("Meal plan", 1));
    assert_eq!(box_log(&f.core, &a.id), vec![("Meal plan".into(), Some(1))]);

    // Untouched, it adds nothing.
    run_turn(&f.core, &a.id, conn, "m_2");
    assert_eq!(f.core.artifact(&id).unwrap().latest, 1);
    assert_eq!(box_log(&f.core, &a.id).len(), 1);

    std::fs::write(&plan, "# Monday\n# Tuesday").unwrap();
    run_turn(&f.core, &a.id, conn, "m_3");
    assert_eq!(f.core.artifacts(None, Some(&a.id)).unwrap().len(), 1);
    assert_eq!(f.core.artifact(&id).unwrap().latest, 2);
    assert_eq!(
        box_log(&f.core, &a.id),
        vec![("Meal plan".into(), Some(1)), ("Meal plan".into(), Some(2))]
    );
    let raw = |n| std::fs::read_to_string(f.core.artifact_file(&id, n).unwrap().1).unwrap();
    assert_eq!(
        (raw(1), raw(2)),
        ("# Monday".into(), "# Monday\n# Tuesday".into())
    );

    // A turn the worker never finished ends when it goes away.
    std::fs::write(&plan, "# Wednesday").unwrap();
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Activity {
            queued_at: None,
            req: 1,
            turn: "m_4".into(),
            entries: vec![],
            updates: vec![],
            draft: None,
            plan: None,
            done: false,
        },
    );
    f.core.channel_closed(&a.id, conn);
    assert_eq!(f.core.artifact(&id).unwrap().latest, 3);
}

#[tokio::test]
#[cfg(unix)]
async fn the_folder_publishes_its_own_files_in_write_order_and_skips_the_rest() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let dir = artifacts_of(&f.core, &a.id);
    let at = |name: &str, secs: u64| {
        let file = std::fs::File::options()
            .write(true)
            .open(dir.join(name))
            .unwrap();
        file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs))
            .unwrap();
    };
    std::fs::write(dir.join("tuesday.md"), "# Tuesday").unwrap();
    std::fs::write(dir.join("monday.md"), "# Monday").unwrap();
    at("tuesday.md", 1_000);
    at("monday.md", 2_000);
    std::fs::write(dir.join("chart.bin"), b"\x89PNG\0\x01").unwrap();
    std::fs::File::create(dir.join("huge.txt"))
        .unwrap()
        .set_len(MAX_ARTIFACT_BYTES as u64 + 1)
        .unwrap();
    std::fs::write(dir.join(".draft.md"), "# draft").unwrap();
    std::fs::create_dir(dir.join("old")).unwrap();
    std::fs::write(dir.join("old/plan.md"), "# old").unwrap();
    let outside = f.core.config().data_dir.join("secret.md");
    std::fs::write(&outside, "# not mine").unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("link.md")).unwrap();

    run_turn(&f.core, &a.id, conn, "m_1");
    let published = vec![("Tuesday".into(), Some(1)), ("Monday".into(), Some(1))];
    assert_eq!(box_log(&f.core, &a.id), published);
    // What it refused isn't tried again, and never reaches the box.
    run_turn(&f.core, &a.id, conn, "m_2");
    assert_eq!(box_log(&f.core, &a.id), published);
    assert_eq!(f.core.artifacts(None, Some(&a.id)).unwrap().len(), 2);
}

#[tokio::test]
async fn each_mate_publishes_only_its_own_folder() {
    let f = fixture();
    let (a, b) = (new(&f.core), new(&f.core));
    let (ca, _ra) = connect(&f.core, &a.id);
    let (cb, _rb) = connect(&f.core, &b.id);
    let (da, db) = (artifacts_of(&f.core, &a.id), artifacts_of(&f.core, &b.id));
    assert_ne!(da, db);
    std::fs::write(da.join("plan.md"), "a's plan").unwrap();
    run_turn(&f.core, &b.id, cb, "m_1");
    assert!(f.core.artifacts(None, Some(&b.id)).unwrap().is_empty());
    run_turn(&f.core, &a.id, ca, "m_2");
    assert_eq!(f.core.artifacts(None, Some(&a.id)).unwrap().len(), 1);

    std::fs::write(db.join("plan.md"), "b's plan").unwrap();
    run_turn(&f.core, &b.id, cb, "m_3");
    let (la, lb) = (
        f.core.artifacts(None, Some(&a.id)).unwrap(),
        f.core.artifacts(None, Some(&b.id)).unwrap(),
    );
    assert_eq!((la.len(), lb.len()), (1, 1));
    assert_ne!(la[0].id, lb[0].id);
    assert_eq!(la[0].latest, 1);
    assert_eq!(box_log(&f.core, &a.id).len(), 1);
}

#[tokio::test]
async fn a_deleted_folder_artifact_stays_deleted() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let plan = artifacts_of(&f.core, &a.id).join("plan.md");
    std::fs::write(&plan, "# plan").unwrap();
    run_turn(&f.core, &a.id, conn, "m_1");
    let id = f.core.artifacts(None, Some(&a.id)).unwrap()[0].id.clone();

    f.core.delete_artifact(&id).unwrap();
    assert!(!plan.exists());
    run_turn(&f.core, &a.id, conn, "m_2");
    assert!(f.core.artifacts(None, Some(&a.id)).unwrap().is_empty());

    // A file published from elsewhere is the mate's own, and stays.
    let elsewhere = f.core.config().data_dir.join("notes.md");
    std::fs::write(&elsewhere, "# notes").unwrap();
    let (other, _) = f
        .core
        .publish_artifact(&a.id, &elsewhere, b"# notes", None)
        .unwrap();
    f.core.delete_artifact(&other).unwrap();
    assert!(elsewhere.exists());
}

#[tokio::test]
async fn a_clear_announces_the_last_turns_file_in_the_session_that_wrote_it() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let first = f.core.mate_sessions(&a.id).unwrap()[0].id.clone();
    // The owner clears the mate before the turn that wrote it ends.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Activity {
            queued_at: None,
            req: 1,
            turn: "m_1".into(),
            entries: vec![],
            updates: vec![],
            draft: None,
            plan: None,
            done: false,
        },
    );
    std::fs::write(artifacts_of(&f.core, &a.id).join("plan.md"), "# plan").unwrap();
    let next = f.core.switch_session(&a.id, None).unwrap().id;
    let (conn, _rx) = connect(&f.core, &a.id);
    run_turn(&f.core, &a.id, conn, "m_2");
    assert_eq!(
        announced_in(&f.core, &a.id),
        vec![Some(first)],
        "the new session is {next}"
    );
}

#[tokio::test]
async fn a_moved_mate_starts_a_new_artifact_in_its_new_workspace() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    for (turn, text) in [("m_1", "# one"), ("m_2", "# one, again")] {
        std::fs::write(artifacts_of(&f.core, &a.id).join("plan.md"), text).unwrap();
        run_turn(&f.core, &a.id, conn, turn);
    }

    // Workspace 2 has its own folder, so the move restarts the mate there.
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
    f.core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
    let (conn, _rx) = connect(&f.core, &a.id);
    std::fs::write(artifacts_of(&f.core, &a.id).join("plan.md"), "# two").unwrap();
    run_turn(&f.core, &a.id, conn, "m_3");

    assert_eq!(artifacts_in(&f.core, &a.id, 1), vec![("Plan".into(), 2)]);
    assert_eq!(artifacts_in(&f.core, &a.id, 2), vec![("Plan".into(), 1)]);
}

#[tokio::test]
async fn a_mate_moved_without_a_restart_still_publishes_its_folder() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let folder = artifacts_of(&f.core, &a.id);
    f.core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
    std::fs::write(folder.join("notes.md"), "# notes").unwrap();
    run_turn(&f.core, &a.id, conn, "m_1");
    assert_eq!(artifacts_in(&f.core, &a.id, 2), vec![("Notes".into(), 1)]);
}

#[tokio::test]
async fn an_artifacts_session_is_the_session_of_its_latest_version() {
    let f = fixture();
    let a = new(&f.core);
    let plan = Path::new("/work/plan.md");
    let (id, _) = f.core.publish_artifact(&a.id, plan, b"# v1", None).unwrap();
    let first = f.core.get(&a.id).unwrap().session;
    assert_eq!(f.core.artifact_session(&id).unwrap(), first);

    let next = f.core.switch_session(&a.id, None).unwrap().id;
    assert_eq!(f.core.artifact_session(&id).unwrap(), first);
    f.core.publish_artifact(&a.id, plan, b"# v2", None).unwrap();
    assert_eq!(f.core.artifact_session(&id).unwrap(), Some(next));
    assert!(matches!(
        f.core.artifact_session("a_nope"),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn a_message_about_an_artifact_waits_in_its_session_across_a_clear() {
    let f = fixture();
    let a = new(&f.core);
    let (id, _) = f
        .core
        .publish_artifact(&a.id, Path::new("/work/plan.md"), b"# plan", None)
        .unwrap();
    let first = f.core.get(&a.id).unwrap().session;
    // Nothing reaches the mate: its worker isn't connected.
    f.core.send(to(&[&a.id], "tighten the intro")).unwrap();
    f.core.send(to(&[&a.id], "then the docs")).unwrap();
    f.core
        .lock()
        .db
        .execute(
            "UPDATE messages SET artifact_id = ?2, artifact_version = 1
             WHERE mate_id = ?1 AND text = ?3",
            params![a.id, id, "tighten the intro"],
        )
        .unwrap();

    let next = Some(f.core.switch_session(&a.id, None).unwrap().id);
    let session_of = |text: &str| {
        f.core
            .messages(&a.id, None, 50)
            .unwrap()
            .into_iter()
            .find(|m| m.text == text)
            .unwrap()
            .session
    };
    assert_eq!(session_of("tighten the intro"), first);
    assert_eq!(session_of("then the docs"), next);

    f.core.switch_due(Some(&a.id));
    assert_eq!(f.core.get(&a.id).unwrap().session, first);
}

/// Every row a query returns, its columns joined with ` | `.
fn table(db: &Connection, sql: &str) -> Vec<String> {
    use rusqlite::types::Value;
    let mut stmt = db.prepare(sql).unwrap();
    let n = stmt.column_count();
    stmt.query_map([], |r| {
        let cols = (0..n)
            .map(|i| {
                Ok(match r.get::<_, Value>(i)? {
                    Value::Null => "NULL".into(),
                    Value::Integer(v) => v.to_string(),
                    Value::Real(v) => v.to_string(),
                    Value::Text(t) => t,
                    Value::Blob(b) => format!("{b:?}"),
                })
            })
            .collect::<rusqlite::Result<Vec<String>>>()?;
        Ok(cols.join(" | "))
    })
    .unwrap()
    .collect::<rusqlite::Result<_>>()
    .unwrap()
}

#[test]
fn mates_from_before_sessions_get_one_session_each() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mate.db");
    let old = Connection::open(&path).unwrap();
    old.execute_batch(include_str!("../../tests/fixtures/pre_sessions.sql"))
        .unwrap();
    old.execute_batch(
        "INSERT INTO mates (id, number, profile, slot, secret, created_at, closed_at,
                            workspace, model)
         VALUES ('c_pm', 1, 'pm', 0, 'x', 100, NULL, 2, NULL),
                ('c_eng', 2, 'eng', 1, 'x', 200, NULL, 2, 'codex/gpt-5.5'),
                ('c_old', 3, 'default', 2, 'x', 300, 900, 1, 'sonnet');
         INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at)
         VALUES ('m1', 1, 'c_pm', 'user', 'system', 'Your previous session ended.', 110),
                ('m2', 2, 'c_pm', 'user', 'chat', '  ', 120),
                ('m3', 3, 'c_pm', 'user', 'chat',
                 'Plan the
                  login page for the new onboarding flow, with SSO and passkeys', 130),
                ('m4', 4, 'c_pm', 'mate', 'chat', 'On it.', 140),
                ('m5', 5, 'c_eng', 'user', 'handoff', 'Build the login page', 210),
                ('m6', 6, 'c_eng', 'mate', 'chat', 'Built it.', 220),
                ('m7', 7, 'c_pm', 'user', 'handoff', 'Review the login page', 230),
                ('m8', 8, 'c_old', 'user', 'chat', 'Summarize my inbox', 310),
                ('m9', 9, 'c_old', 'mate', 'chat', 'Three emails.', 320),
                ('m10', 10, 'c_pm', 'user', 'chat', 'Looks good', 400);
         INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task, msg_id,
                               created_at)
         VALUES ('h2', 'r_1', 'c_eng', '#2 eng', 'c_pm', '#1 pm', 'Review the login page',
                 'm7', 230),
                ('h1', 'r_1', 'c_pm', '#1 pm', 'c_eng', '#2 eng', 'Build the login page',
                 'm5', 210);",
    )
    .unwrap();
    drop(old);

    let db = crate::db::open(&path).unwrap();
    // Open mates' sessions are active, the closed one's archived. The title is
    // the first owner chat message with words in it, on one line.
    assert_eq!(
        table(
            &db,
            "SELECT m.id, s.state, s.title, s.agent, s.workspace, s.created_at, s.updated_at,
                    s.run_id, s.native_id
             FROM mates m JOIN sessions s ON s.id = m.session_id AND s.mate_id = m.id
             ORDER BY m.number"
        ),
        [
            "c_pm | active | Plan the login page for the new onboarding flow, with SSO a… \
             | claude | 2 | 100 | 400 | NULL | NULL",
            "c_eng | active | Untitled | codex | 2 | 200 | 220 | NULL | NULL",
            "c_old | archived | Summarize my inbox | claude | 1 | 300 | 320 | NULL | NULL",
        ]
    );
    assert_eq!(table(&db, "SELECT COUNT(*) FROM sessions"), ["3"]);
    assert_eq!(
        table(
            &db,
            "SELECT COUNT(*) FROM messages m JOIN mates c ON c.id = m.mate_id
             WHERE m.session_id = c.session_id"
        ),
        ["10"]
    );
    // The run takes its sender's workspace and its first handoff's task.
    assert_eq!(
        table(
            &db,
            "SELECT id, workspace, title, state, created_at FROM runs"
        ),
        ["r_1 | 2 | Build the login page | done | 210"]
    );

    let everything = |db: &Connection| {
        [
            "SELECT * FROM sessions ORDER BY id",
            "SELECT * FROM runs ORDER BY id",
            "SELECT id, session_id FROM mates ORDER BY id",
            "SELECT id, session_id FROM messages ORDER BY id",
        ]
        .map(|q| table(db, q))
    };
    let first = everything(&db);
    drop(db);
    assert_eq!(everything(&crate::db::open(&path).unwrap()), first);
}

/// The sessions published on the stream since the last call.
fn published_sessions(
    rx: &mut tokio::sync::broadcast::Receiver<StreamEvent>,
) -> Vec<ttyl_api::api::SessionView> {
    let mut out = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        if let StreamEvent::Session { session } = ev {
            out.push(session);
        }
    }
    out
}

#[tokio::test]
async fn a_new_mate_works_in_one_session_the_owner_names() {
    let f = fixture();
    let (_, mut rx) = f.core.subscribe();
    let a = f
        .core
        .create(CreateMate {
            workspace: Some(3),
            model: Some("codex".into()),
            ..Default::default()
        })
        .unwrap();
    let started = f.core.mate_sessions(&a.id).unwrap();
    assert_eq!(started.len(), 1);
    let s = &started[0];
    assert_eq!(s.title, "New session");
    assert_eq!(s.state, SessionState::Active);
    assert_eq!(s.agent, "codex");
    assert_eq!(s.mate_id.as_deref(), Some(a.id.as_str()));
    assert_eq!(s.run_id, None);
    assert_eq!(s.last_message, None);
    assert_eq!(published_sessions(&mut rx), started);

    f.core
        .send(to(&[&a.id], "Fix the flaky\n  login test, it fails on CI"))
        .unwrap();
    f.core.send(to(&[&a.id], "And the signup one")).unwrap();
    let named = f.core.mate_sessions(&a.id).unwrap();
    assert_eq!(named.len(), 1);
    assert_eq!(named[0].id, s.id);
    assert_eq!(named[0].title, "Fix the flaky login test, it fails on CI");
    assert_eq!(named[0].last_message.as_deref(), Some("And the signup one"));
    assert!(named[0].updated_at >= s.updated_at);
    // Only naming it is published; each message is its own event.
    let titles: Vec<String> = published_sessions(&mut rx)
        .into_iter()
        .map(|s| s.title)
        .collect();
    assert_eq!(titles, ["Fix the flaky login test, it fails on CI"]);
    {
        let inner = f.core.lock();
        assert_eq!(
            table(
                &inner.db,
                &format!(
                    "SELECT session_id, COUNT(*) FROM messages WHERE mate_id = '{}'
                     GROUP BY session_id",
                    a.id
                )
            ),
            [format!("{} | 2", s.id)]
        );
    }

    // It's listed in its mate's workspace, and goes along when the mate
    // moves.
    assert_eq!(f.core.workspace_sessions(3, None, 10).unwrap(), named);
    f.core
        .patch(
            &a.id,
            PatchMate {
                workspace: Some(4),
                model: Some("opus".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(f.core.workspace_sessions(3, None, 10).unwrap().is_empty());
    let moved = f.core.workspace_sessions(4, None, 10).unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0].agent, "claude");

    f.core.archive(&a.id).unwrap();
    assert_eq!(
        f.core.mate_sessions(&a.id).unwrap()[0].state,
        SessionState::Archived
    );
    f.core.reopen(&a.id).unwrap();
    let back = f.core.mate_sessions(&a.id).unwrap();
    assert_eq!(back.len(), 1);
    assert_eq!(back[0].state, SessionState::Active);
    assert_eq!(back[0].title, "Fix the flaky login test, it fails on CI");
}

#[tokio::test]
async fn sessions_page_newest_first() {
    let f = fixture();
    let ids: Vec<String> = (0..3).map(|_| new(&f.core).id).collect();
    for (i, id) in ids.iter().enumerate() {
        f.core
            .lock()
            .db
            .execute(
                "UPDATE sessions SET updated_at = ?2 WHERE mate_id = ?1",
                params![id, 1_000 + i as i64],
            )
            .unwrap();
    }
    let page = |before| {
        f.core
            .workspace_sessions(1, before, 2)
            .unwrap()
            .into_iter()
            .map(|s| s.mate_id.unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(page(None), [ids[2].clone(), ids[1].clone()]);
    assert_eq!(page(Some(1_001)), [ids[0].clone()]);
    assert!(matches!(
        f.core.mate_sessions("c_nobody"),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn a_handoff_gives_its_run_a_row() {
    let f = fixture();
    let pm = f
        .core
        .create(CreateMate {
            name: Some("pm".into()),
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    let eng = f
        .core
        .create(CreateMate {
            name: Some("eng".into()),
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, _erx) = connect(&f.core, &eng.id);
    handoff(&f.core, &pm.id, pc, "eng", "LIN-42: CSV export").unwrap();
    handoff(&f.core, &eng.id, ec, "pm", "Review LIN-42").unwrap();
    let run = f.core.runs(10, false, None).unwrap()[0].id.clone();
    let inner = f.core.lock();
    assert_eq!(
        table(&inner.db, "SELECT id, workspace, title, state FROM runs"),
        [format!("{run} | 2 | LIN-42: CSV export | active")]
    );
}

#[tokio::test]
async fn session_routes_return_what_the_core_has() {
    use ttyl_api::api::SessionView;
    let f = fixture();
    let a = new(&f.core);
    let b = f
        .core
        .create(CreateMate {
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    f.core
        .send(to(&[&a.id], "Draft the release notes"))
        .unwrap();

    let mine: Vec<SessionView> = api_json(&f.core, &format!("/v1/mates/{}/sessions", a.id)).await;
    assert_eq!(mine, f.core.mate_sessions(&a.id).unwrap());
    assert_eq!(mine[0].title, "Draft the release notes");
    let two: Vec<SessionView> = api_json(&f.core, "/v1/workspaces/2/sessions?limit=5").await;
    assert_eq!(two, f.core.workspace_sessions(2, None, 5).unwrap());
    assert_eq!(two[0].mate_id.as_deref(), Some(b.id.as_str()));
    let older: Vec<SessionView> = api_json(
        &f.core,
        &format!("/v1/workspaces/1/sessions?before={}", mine[0].updated_at),
    )
    .await;
    assert!(older.is_empty());
    let (status, _, _) = api(&f.core, "GET", "/v1/mates/c_nobody/sessions").await;
    assert_eq!(status, 404);
}

/// The worker's resume file for an agent, as the worker reads it.
fn resume_file(f: &Fixture, mate: &str, name: &str) -> PathBuf {
    f._dir
        .path()
        .join("data/mates")
        .join(mate)
        .join("sdk")
        .join(name)
}

/// Saves a conversation id the way the worker does.
fn worker_saves(f: &Fixture, mate: &str, name: &str, id: &str) {
    let p = resume_file(f, mate, name);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, id).unwrap();
}

/// What a newly connected worker hears from ttyld before any owner message.
fn notes_on_connect(f: &Fixture, mate: &str) -> Vec<String> {
    let (_c, mut rx) = connect(&f.core, mate);
    events(&mut rx)
        .into_iter()
        .filter(|(_, m)| m.kind == EventKind::System)
        .map(|(c, _)| c)
        .collect()
}

async fn post(f: &Fixture, uri: &str) -> ttyl_api::api::SessionView {
    let (status, _, body) = api(&f.core, "POST", uri).await;
    assert_eq!(status, 200, "{uri}: {}", String::from_utf8_lossy(&body));
    serde_json::from_slice(&body).unwrap()
}

#[tokio::test]
async fn clearing_saves_the_session_and_resuming_brings_its_conversation_back() {
    for (model, file) in [
        ("opus", "session"),
        ("codex", "codex-thread"),
        ("opencode", "acp-opencode-session"),
    ] {
        let f = fixture();
        let a = f
            .core
            .create(CreateMate {
                model: Some(model.into()),
                ..Default::default()
            })
            .unwrap();
        let (c, mut rx) = connect(&f.core, &a.id);
        f.core.send(to(&[&a.id], "The code word is otter")).unwrap();
        worker_saves(&f, &a.id, file, "native-otter");
        let first = f.core.mate_sessions(&a.id).unwrap().remove(0);

        // Clear: the mate wraps its session up, then gets a new current
        // session, the old one waiting. The new worker starts fresh, with
        // no replay of the old conversation.
        let wrapping = post(&f, &format!("/v1/mates/{}/clear", a.id)).await;
        assert_eq!(wrapping.id, first.id, "{model}");
        answer_wrap_up(&f.core, &a.id, c, &mut rx, "Noted the code word.");
        let fresh = f.core.mate_sessions(&a.id).unwrap().remove(0);
        assert_ne!(fresh.id, first.id, "{model}");
        assert_eq!(fresh.state, SessionState::Active);
        assert_eq!(fresh.title, "New session");
        assert!(!resume_file(&f, &a.id, file).exists(), "{model}");
        assert!(notes_on_connect(&f, &a.id).is_empty(), "{model}");
        let listed = f.core.mate_sessions(&a.id).unwrap();
        let saved = listed.iter().find(|s| s.id == first.id).unwrap();
        assert_eq!(saved.state, SessionState::Waiting);
        assert_eq!(saved.title, "The code word is otter");
        let mate = f.core.get(&a.id).unwrap();
        assert_eq!(mate.session.as_deref(), Some(fresh.id.as_str()));

        f.core.send(to(&[&a.id], "What is the code word?")).unwrap();
        worker_saves(&f, &a.id, file, "native-fresh");
        // Each message keeps the session it was said in: the box draws
        // its divider there.
        let said: Vec<Option<String>> = f
            .core
            .messages(&a.id, None, 10)
            .unwrap()
            .into_iter()
            .filter(|m| m.role == Role::User && !m.wrap_up)
            .map(|m| m.session)
            .collect();
        assert_eq!(
            said,
            [Some(first.id.clone()), Some(fresh.id.clone())],
            "{model}"
        );

        // Resume: the worker resumes the first conversation natively.
        let back = post(
            &f,
            &format!("/v1/mates/{}/sessions/{}/resume", a.id, first.id),
        )
        .await;
        assert_eq!(back.id, first.id);
        assert_eq!(back.state, SessionState::Active);
        assert_eq!(
            std::fs::read_to_string(resume_file(&f, &a.id, file)).unwrap(),
            "native-otter",
            "{model}"
        );
        assert!(notes_on_connect(&f, &a.id).is_empty(), "{model}");
        let states: Vec<(String, SessionState)> = f
            .core
            .mate_sessions(&a.id)
            .unwrap()
            .into_iter()
            .map(|s| (s.id, s.state))
            .collect();
        assert!(states.contains(&(first.id.clone(), SessionState::Active)));
        assert!(states.contains(&(fresh.id.clone(), SessionState::Waiting)));

        // And back again: the second conversation was saved too.
        post(
            &f,
            &format!("/v1/mates/{}/sessions/{}/resume", a.id, fresh.id),
        )
        .await;
        assert_eq!(
            std::fs::read_to_string(resume_file(&f, &a.id, file)).unwrap(),
            "native-fresh",
            "{model}"
        );
    }
}

#[tokio::test]
async fn resuming_a_session_from_another_agent_sends_the_brief() {
    let f = fixture();
    let a = f
        .core
        .create(CreateMate {
            model: Some("codex".into()),
            ..Default::default()
        })
        .unwrap();
    let (c, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "The code word is otter")).unwrap();
    worker_saves(&f, &a.id, "codex-thread", "thread-otter");
    let first = f.core.mate_sessions(&a.id).unwrap().remove(0);
    f.core.switch_session(&a.id, None).unwrap();
    answer_wrap_up(&f.core, &a.id, c, &mut rx, "Noted the code word.");
    f.core
        .patch(
            &a.id,
            PatchMate {
                model: Some("opus".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let _ = notes_on_connect(&f, &a.id);

    let back = f.core.switch_session(&a.id, Some(&first.id)).unwrap();
    assert_eq!(back.agent, "claude");
    assert!(!resume_file(&f, &a.id, "session").exists());
    let notes = notes_on_connect(&f, &a.id);
    assert!(
        notes
            .iter()
            .any(|n| n.contains("Owner: The code word is otter")),
        "the session's messages: {notes:?}"
    );
    assert!(
        notes
            .iter()
            .any(|n| n.starts_with("The owner moved you from Codex to Claude Code.")),
        "the brief: {notes:?}"
    );
}

#[tokio::test]
async fn clear_from_any_surface_and_bad_resumes() {
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    let (c, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "Draft the notes")).unwrap();
    let _ = events(&mut rx);
    let first = f.core.mate_sessions(&a.id).unwrap().remove(0);

    // `/clear` typed anywhere clears, after the wrap-up; the agent never
    // sees it.
    let sent = f.core.send(to(&[&a.id], "/clear")).unwrap();
    assert!(sent.deliveries.is_empty());
    answer_wrap_up(&f.core, &a.id, c, &mut rx, "Drafted the notes.");
    assert_eq!(f.core.mate_sessions(&a.id).unwrap().len(), 2);
    let (_c, mut rx) = connect(&f.core, &a.id);
    assert!(events(&mut rx).is_empty());

    let current = f.core.get(&a.id).unwrap().session.unwrap();
    let uri = |m: &str, s: &str| format!("/v1/mates/{m}/sessions/{s}/resume");
    assert_eq!(api(&f.core, "POST", &uri(&a.id, &current)).await.0, 409);
    assert_eq!(api(&f.core, "POST", &uri(&b.id, &first.id)).await.0, 404);
    assert_eq!(api(&f.core, "POST", &uri(&a.id, "se_nope")).await.0, 404);
    assert_eq!(
        api(&f.core, "POST", "/v1/mates/c_nobody/clear").await.0,
        404
    );
}

#[tokio::test]
async fn the_sweep_keeps_a_closed_mates_worktree_while_a_session_waits() {
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    let root = tempfile::tempdir().unwrap();
    let repo = root.path().join("api");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "x"]);
    f.core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                sources: Some(vec![ttyl_api::api::WorkspaceSource {
                    kind: ttyl_api::api::SourceKind::Folder,
                    path: root.path().display().to_string(),
                    excluded: vec![],
                }]),
                worktrees: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    // Each starts again in its worktree; a sets a session aside.
    f.core.restart(&b.id).unwrap();
    f.core.switch_session(&a.id, None).unwrap();
    let tree = |m: &str| PathBuf::from(&f.core.mate_set(m).unwrap().repos[0].path);
    let (a_tree, b_tree) = (tree(&a.id), tree(&b.id));
    assert!(a_tree.exists() && b_tree.exists());
    for m in [&a.id, &b.id] {
        let mut inner = f.core.lock();
        inner.live.remove(m.as_str());
        inner
            .db
            .execute("UPDATE mates SET closed_at = 1 WHERE id = ?1", [m])
            .unwrap();
    }
    let v = f.core.sweep();
    assert!(a_tree.exists(), "a waiting session keeps it: {v:?}");
    assert!(!b_tree.exists(), "{v:?}");
}

// ---- handoff on sessions and runs (phase 2.3) ----------------------------

/// The mate's sessions by id.
fn sessions_of(f: &Fixture, mate: &str) -> HashMap<String, ttyl_api::api::SessionView> {
    f.core
        .mate_sessions(mate)
        .unwrap()
        .into_iter()
        .map(|s| (s.id.clone(), s))
        .collect()
}

#[tokio::test]
async fn handoffs_in_a_run_resume_the_receivers_session_and_a_new_run_gets_a_new_one() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let review = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    let (rc, _rrx) = connect(&f.core, &review.id);
    let session = |m: &str| f.core.get(m).unwrap().session.unwrap();

    // pm → eng: eng's unused session becomes its session in the run.
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    let pm_session = session(&pm.id);
    handoff(&f.core, &pm.id, pc, "eng", "LIN-42: CSV export").unwrap();
    let got = events(&mut erx);
    assert_eq!(got.len(), 1);
    let r1 = got[0].1.run.clone().unwrap();
    let s1 = session(&eng.id);
    assert_eq!(sessions_of(&f, &eng.id).len(), 1);
    let eng_s1 = &sessions_of(&f, &eng.id)[&s1];
    assert_eq!(eng_s1.run_id.as_deref(), Some(r1.as_str()));
    assert_eq!(eng_s1.title, "LIN-42: CSV export");
    // The sender's session joins the run and waits; it stays current.
    let pm_s = &sessions_of(&f, &pm.id)[&pm_session];
    assert_eq!(pm_s.run_id.as_deref(), Some(r1.as_str()));
    assert_eq!(pm_s.state, SessionState::Waiting);
    assert_eq!(session(&pm.id), pm_session);
    worker_saves(&f, &eng.id, "session", "native-lin-42");

    // eng → review, in the same run.
    handoff(&f.core, &eng.id, ec, "review", "Review o/r#7").unwrap();
    assert_eq!(sessions_of(&f, &eng.id)[&s1].state, SessionState::Waiting);

    // A second run: eng wraps its session up and clears into a new one,
    // titled from the task.
    f.core.send(to(&[&pm.id], "take LIN-43")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "LIN-43: PDF export").unwrap();
    let got = events(&mut erx);
    assert_eq!(
        got.len(),
        1,
        "the old worker gets only its wrap-up: {got:?}"
    );
    assert!(got[0]
        .0
        .starts_with("Wrap up this session, “LIN-42: CSV export”"));
    reply(&f.core, &eng.id, ec, "Handed LIN-42 to review.");
    let s2 = session(&eng.id);
    assert_ne!(s2, s1);
    let eng_s2 = &sessions_of(&f, &eng.id)[&s2];
    assert_eq!(eng_s2.title, "LIN-43: PDF export");
    assert_eq!(eng_s2.state, SessionState::Active);
    let r2 = eng_s2.run_id.clone().unwrap();
    assert_ne!(r2, r1);
    assert!(!resume_file(&f, &eng.id, "session").exists());
    let (ec, mut erx) = connect(&f.core, &eng.id);
    let got = events(&mut erx);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].0, "LIN-43: PDF export\n\nthe spec");
    worker_saves(&f, &eng.id, "session", "native-lin-43");
    reply(&f.core, &eng.id, ec, "On it.");

    // review → eng in the first run: eng wraps up and resumes the session
    // that wrote it.
    handoff(&f.core, &review.id, rc, "eng", "Changes: add a header row").unwrap();
    answer_wrap_up(&f.core, &eng.id, ec, &mut erx, "Started LIN-43.");
    assert_eq!(session(&eng.id), s1);
    assert_eq!(
        std::fs::read_to_string(resume_file(&f, &eng.id, "session")).unwrap(),
        "native-lin-42"
    );
    let sessions = sessions_of(&f, &eng.id);
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[&s1].state, SessionState::Active);
    assert_eq!(sessions[&s2].state, SessionState::Waiting);
    let (_ec, mut erx) = connect(&f.core, &eng.id);
    let got = events(&mut erx);
    // A native resume: no replay, only the handoff.
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].1.kind, EventKind::Handoff);
    assert_eq!(got[0].1.run.as_deref(), Some(r1.as_str()));
    let in_s1: Vec<String> = f
        .core
        .messages(&eng.id, None, 50)
        .unwrap()
        .into_iter()
        .filter(|m| m.role == Role::User && !m.wrap_up && m.session.as_deref() == Some(s1.as_str()))
        .map(|m| m.text)
        .collect();
    assert_eq!(
        in_s1,
        [
            "LIN-42: CSV export\n\nthe spec",
            "Changes: add a header row\n\nthe spec"
        ]
    );
}

#[tokio::test]
async fn a_handoff_waits_for_a_busy_receivers_turn_and_arrives_once() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let review = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    let (_rc, _rrx) = connect(&f.core, &review.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "LIN-42").unwrap();
    let s1 = f.core.get(&eng.id).unwrap().session.unwrap();
    worker_saves(&f, &eng.id, "session", "native-lin-42");
    handoff(&f.core, &eng.id, ec, "review", "Review o/r#7").unwrap();
    let rc = connect(&f.core, &review.id).0;

    // The owner clears eng and gives it something else; it is mid-turn.
    f.core.switch_session(&eng.id, None).unwrap();
    answer_wrap_up(&f.core, &eng.id, ec, &mut erx, "Handed LIN-42 to review.");
    let s2 = f.core.get(&eng.id).unwrap().session.unwrap();
    let (ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "Draft the notes")).unwrap();
    assert_eq!(events(&mut erx).len(), 1);
    let turn = |done| ChannelFrame::Activity {
        queued_at: None,
        req: 1,
        turn: "t1".into(),
        entries: vec![],
        updates: vec![],
        draft: None,
        plan: None,
        done,
    };
    f.core.channel_frame(&eng.id, ec, turn(false));

    // review hands back: eng isn't restarted, and the message waits.
    handoff(&f.core, &review.id, rc, "eng", "Changes: add a header row").unwrap();
    f.core.tick();
    assert_eq!(
        f.core.get(&eng.id).unwrap().session.as_deref(),
        Some(s2.as_str())
    );
    assert!(events(&mut erx).is_empty());

    // The reply alone doesn't end the turn; its end does.
    reply(&f.core, &eng.id, ec, "Notes drafted.");
    f.core.tick();
    assert_eq!(
        f.core.get(&eng.id).unwrap().session.as_deref(),
        Some(s2.as_str())
    );
    f.core.channel_frame(&eng.id, ec, turn(true));
    f.core.tick();
    answer_wrap_up(&f.core, &eng.id, ec, &mut erx, "Drafted the notes.");
    assert_eq!(
        f.core.get(&eng.id).unwrap().session.as_deref(),
        Some(s1.as_str())
    );
    assert_eq!(
        std::fs::read_to_string(resume_file(&f, &eng.id, "session")).unwrap(),
        "native-lin-42"
    );

    // Delivered once, into the run's session; the owner's message stays in its own.
    let (_ec, mut erx) = connect(&f.core, &eng.id);
    let got = events(&mut erx);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].0, "Changes: add a header row\n\nthe spec");
    let (_ec, mut erx) = connect(&f.core, &eng.id);
    assert!(events(&mut erx).is_empty());
    let log = f.core.messages(&eng.id, None, 50).unwrap();
    let of = |text: &str| {
        log.iter()
            .find(|m| m.text.starts_with(text))
            .unwrap()
            .session
            .clone()
    };
    assert_eq!(of("Changes: add a header row"), Some(s1.clone()));
    assert_eq!(of("Draft the notes"), Some(s2));
}

#[tokio::test]
async fn read_box_reads_the_current_session_or_the_one_asked_for() {
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    let (ca, _arx) = connect(&f.core, &a.id);
    let (b1, mut brx) = connect(&f.core, &b.id);
    f.core.send(to(&[&b.id], "The code word is otter")).unwrap();
    let first = f.core.get(&b.id).unwrap().session.unwrap();
    f.core.switch_session(&b.id, None).unwrap();
    answer_wrap_up(&f.core, &b.id, b1, &mut brx, "Noted the code word.");
    let _b2 = connect(&f.core, &b.id);
    f.core.send(to(&[&b.id], "Draft the notes")).unwrap();
    let read = |session: Option<&str>| {
        helper_frame(
            &f.core,
            &a.id,
            ca,
            ChannelFrame::ReadBox {
                req: 4,
                mate: b.number.to_string(),
                limit: None,
                session: session.map(Into::into),
            },
        )
    };

    let now = read(None).unwrap();
    assert!(now.contains("owner: Draft the notes"), "{now}");
    assert!(!now.contains("otter"), "{now}");
    let then = read(Some(&first)).unwrap();
    assert!(then.contains("owner: The code word is otter"), "{then}");
    // ttyld's wrap-up prompt isn't the owner's; the mate's answer shows.
    assert!(!then.contains("Wrap up this session"), "{then}");
    assert!(then.contains("Noted the code word."), "{then}");
    assert!(!then.contains("Draft the notes"), "{then}");
    assert!(
        then.contains(&first),
        "the header names the session: {then}"
    );
    // Another mate's session isn't one of b's.
    let mine = f.core.get(&a.id).unwrap().session.unwrap();
    let err = read(Some(&mine)).unwrap_err();
    assert!(err.contains("has no session"), "{err}");
}

#[tokio::test]
async fn a_mate_that_only_answered_a_note_takes_the_run_in_its_session() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let review = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (rc, mut rrx) = connect(&f.core, &review.id);
    // A new team mate answers ttyld's workspace note before any work.
    reply(&f.core, &review.id, rc, "Noted: issues come from Linear.");
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "review", "Review o/r#7").unwrap();
    assert_eq!(events(&mut rrx).len(), 1, "no restart");
    let sessions = f.core.mate_sessions(&review.id).unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].title, "Review o/r#7");
    assert!(sessions[0].run_id.is_some());
}

// ---- the wrap-up (phase 3.1) ---------------------------------------------

/// The mate's reply to one message, as its worker sends it.
fn reply_to(core: &Arc<Core>, id: &str, conn: u64, msg_id: &str, text: &str) {
    core.channel_frame(
        id,
        conn,
        ChannelFrame::Reply {
            req: 9,
            text: text.into(),
            msg_id: Some(msg_id.into()),
            options: vec![],
            speak: None,
        },
    );
}

/// What the audit log says the mate did, oldest first, of these kinds.
fn audited(core: &Core, id: &str, kinds: &[&str]) -> Vec<String> {
    table(
        &core.lock().db,
        &format!("SELECT kind FROM audit_log WHERE mate_id = '{id}' ORDER BY id"),
    )
    .into_iter()
    .filter(|k| kinds.contains(&k.as_str()))
    .collect()
}

/// Wrap-up prompts still waiting for an answer: none once a wrap-up ends.
fn open_wrap_ups(core: &Core, id: &str) -> Vec<String> {
    table(
        &core.lock().db,
        &format!(
            "SELECT id FROM messages
             WHERE mate_id = '{id}' AND kind = 'wrap_up' AND role = 'user' AND answered_at IS NULL"
        ),
    )
}

/// A mate that got some work done in its session, with its channel.
fn worked(
    f: &Fixture,
    ask: &str,
    answer: &str,
) -> (MateView, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
    let a = new(&f.core);
    f.core
        .wait_started(&a.id, std::time::Duration::from_secs(10));
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], ask)).unwrap();
    reply(&f.core, &a.id, conn, answer);
    let _ = events(&mut rx);
    (a, conn, rx)
}

#[tokio::test]
async fn a_clear_wraps_the_session_up_then_switches_after_the_answer() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "fix the login redirect", "Fixed.");
    let first = f.core.get(&a.id).unwrap().session.unwrap();

    let current = f.core.switch_session(&a.id, None).unwrap();
    assert_eq!(current.id, first, "it stays while it wraps up");
    let got = events(&mut rx);
    assert_eq!(got.len(), 1, "{got:?}");
    let (prompt, meta) = &got[0];
    assert_eq!(meta.kind, EventKind::System);
    assert!(
        prompt.starts_with("Wrap up this session, “fix the login redirect”"),
        "{prompt}"
    );
    // Windows paths take `\`; the folders are the same either way.
    let slashed = prompt.replace('\\', "/");
    for folder in [
        "profiles/default/memory/".to_owned(),
        "projects/1/memory/".to_owned(),
        format!("mates/{}/memory/", a.id),
    ] {
        assert!(slashed.contains(&folder), "{folder} in {prompt}");
    }

    // A reply to something else doesn't end it; the one to the prompt does.
    let asked = f.core.messages(&a.id, None, 10).unwrap()[0].id.clone();
    reply_to(&f.core, &a.id, conn, &asked, "Also: the tests pass.");
    assert_eq!(f.core.get(&a.id).unwrap().session, Some(first.clone()));
    reply_to(
        &f.core,
        &a.id,
        conn,
        &meta.msg_id,
        "Fixed the redirect loop, opened #57.\nFiled the cookie rule in projects/1.",
    );
    let next = f.core.get(&a.id).unwrap().session.unwrap();
    assert_ne!(next, first);
    let saved = &sessions_of(&f, &a.id)[&first];
    assert_eq!(
        saved.outcome.as_deref(),
        Some("Fixed the redirect loop, opened #57.")
    );
    assert_eq!(audited(&f.core, &a.id, &["wrap_up"]).len(), 1);

    // The box keeps both in the old session, marked; the answer isn't unread.
    let wrap: Vec<(Role, Option<String>)> = f
        .core
        .messages(&a.id, None, 50)
        .unwrap()
        .into_iter()
        .filter(|m| m.wrap_up)
        .map(|m| (m.role, m.session))
        .collect();
    assert_eq!(
        wrap,
        [(Role::User, Some(first.clone())), (Role::Mate, Some(first))]
    );
    assert_eq!(
        f.core.get(&a.id).unwrap().unread,
        2,
        "Fixed. and the tests line"
    );
}

#[tokio::test]
async fn a_clear_with_nothing_new_since_the_last_wrap_up_switches_at_once() {
    let f = fixture();
    // A new session: nothing said in it.
    let a = new(&f.core);
    let (_c, mut rx) = connect(&f.core, &a.id);
    let first = f.core.get(&a.id).unwrap().session.unwrap();
    let next = f.core.switch_session(&a.id, None).unwrap().id;
    assert_ne!(next, first);
    assert!(events(&mut rx).is_empty());

    // Wrapped up when it went to sleep, then woken with nothing new: the
    // clear needs no turn.
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "fix the login redirect")).unwrap();
    reply(&f.core, &a.id, conn, "Fixed.");
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Fixed the redirect loop.");
    assert!(f.core.get(&a.id).unwrap().asleep);
    let (_c, mut rx) = connect(&f.core, &a.id);
    let third = f.core.switch_session(&a.id, None).unwrap().id;
    assert_ne!(third, next);
    assert!(events(&mut rx).is_empty());
    assert_eq!(
        sessions_of(&f, &a.id)[&next].outcome.as_deref(),
        Some("Fixed the redirect loop.")
    );
}

#[tokio::test]
async fn a_wrap_up_with_no_answer_ends_after_45_seconds_with_the_last_reply() {
    let f = fixture();
    let (a, conn, mut rx) = worked(
        &f,
        "fix the login redirect",
        "\n  Fixed the redirect loop.\nThe cookie was stale.",
    );
    let first = f.core.get(&a.id).unwrap().session.unwrap();
    f.core.switch_session(&a.id, None).unwrap();
    assert_eq!(events(&mut rx).len(), 1);
    // It asks to write a memory file, and nobody answers.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::PermissionRequest {
            request_id: "p1".into(),
            tool_name: "Write".into(),
            description: "memory/redirects.md".into(),
            input_preview: "Redirects loop when the cookie is stale.".into(),
            folder: None,
            changes: None,
            reaches: None,
        },
    );
    assert_eq!(f.core.approvals().unwrap().len(), 1);

    let asked = now_ms();
    f.core.settle_wrap_ups(asked + wrap_up::WRAP_UP_MS - 1_000);
    assert_eq!(f.core.get(&a.id).unwrap().session, Some(first.clone()));
    f.core.settle_wrap_ups(asked + wrap_up::WRAP_UP_MS);
    assert_ne!(f.core.get(&a.id).unwrap().session, Some(first.clone()));
    // Its turn was stopped, and the card went with it.
    let mut stopped = false;
    while let Ok(frame) = rx.try_recv() {
        stopped |= matches!(frame, DaemonFrame::Stop { .. });
    }
    assert!(stopped);
    assert!(f.core.approvals().unwrap().is_empty());
    assert_eq!(
        sessions_of(&f, &a.id)[&first].outcome.as_deref(),
        Some("Fixed the redirect loop.")
    );
    assert!(open_wrap_ups(&f.core, &a.id).is_empty());
}

#[tokio::test]
async fn what_the_owner_sends_during_a_wrap_up_goes_to_the_next_session() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "write the plan", "Done: plan.md.");
    let first = f.core.get(&a.id).unwrap().session.unwrap();
    let (doc, _) = f
        .core
        .publish_artifact(&a.id, Path::new("/work/plan.md"), b"# plan", None)
        .unwrap();
    f.core.switch_session(&a.id, None).unwrap();
    let prompt = events(&mut rx).remove(0).1.msg_id;

    // Sent meanwhile: the owner's message waits, shown queued, and so does
    // a comment on the plan, which belongs to the plan's session.
    f.core.send(to(&[&a.id], "now the docs")).unwrap();
    {
        let mut inner = f.core.lock();
        f.core
            .deliver(
                &mut inner,
                &a.id,
                EventKind::Chat,
                "Comments on Plan",
                &[],
                None,
                None,
                Some(About::Artifact(ArtifactRef {
                    id: doc,
                    title: "Plan".into(),
                    kind: ArtifactKind::Doc,
                    version: 1,
                })),
                IntoSession::Session(first.clone()),
                None,
                now_ms(),
            )
            .unwrap();
    }
    assert!(events(&mut rx).is_empty(), "both wait for the wrap-up");
    let queued: Vec<String> = f
        .core
        .get(&a.id)
        .unwrap()
        .queued
        .into_iter()
        .map(|q| q.text)
        .collect();
    assert_eq!(queued, ["now the docs", "Comments on Plan"]);

    reply_to(&f.core, &a.id, conn, &prompt, "Wrote the plan.");
    let next = f.core.get(&a.id).unwrap().session.unwrap();
    assert_ne!(next, first);
    let log = f.core.messages(&a.id, None, 50).unwrap();
    let at = |text: &str| log.iter().position(|m| m.text == text).unwrap();
    assert_eq!(log[at("now the docs")].session, Some(next));
    assert_eq!(log[at("Comments on Plan")].session, Some(first));
    // In the box it comes after the wrap-up, where its session starts.
    assert!(at("now the docs") > at("Wrote the plan."));

    // The new worker gets the owner's message only.
    let (_c, mut rx) = connect(&f.core, &a.id);
    let got: Vec<String> = events(&mut rx).into_iter().map(|(c, _)| c).collect();
    assert_eq!(got, ["now the docs"]);
}

#[tokio::test]
async fn hibernation_wraps_up_once_then_sleeps() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "fix the login redirect", "Fixed.");
    read(&f.core, &a.id);
    let first = f.core.get(&a.id).unwrap().session.unwrap();
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    assert!(!f.core.get(&a.id).unwrap().asleep);
    answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Fixed the redirect loop.");
    let v = f.core.get(&a.id).unwrap();
    assert!(v.asleep);
    assert_eq!(v.session, Some(first.clone()), "sleep keeps the session");
    assert_eq!(v.unread, 0, "the answer needs no reading");
    assert_eq!(
        sessions_of(&f, &a.id)[&first].outcome.as_deref(),
        Some("Fixed the redirect loop.")
    );

    // Its worker starts again with nothing new: the next idle stretch
    // sleeps with no turn.
    let (_c, mut rx) = connect(&f.core, &a.id);
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    assert!(f.core.get(&a.id).unwrap().asleep);
    assert!(events(&mut rx).is_empty());
    assert_eq!(
        audited(&f.core, &a.id, &["wrap_up", "mate_asleep"]),
        ["wrap_up", "mate_asleep", "mate_asleep"]
    );
}

#[tokio::test]
async fn a_turn_still_open_when_its_mate_falls_asleep_ends() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "fix the login redirect", "Fixed.");
    read(&f.core, &a.id);
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    // The worker answers the wrap-up before it says its turn is over
    // (the reply tool, or a reply stored ahead of the turn's end): the
    // mate sleeps on that reply, and the turn's end comes too late.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Activity {
            queued_at: None,
            req: 1,
            turn: "wrap".into(),
            entries: vec![],
            updates: vec![],
            draft: None,
            plan: None,
            done: false,
        },
    );
    answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Fixed the redirect loop.");
    assert!(f.core.get(&a.id).unwrap().asleep);
    let turns = f.core.turns(&a.id).unwrap();
    assert!(turns.last().unwrap().ended_at.is_some());
}

#[tokio::test]
async fn a_turn_still_open_when_its_mate_switches_sessions_ends() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "fix the login redirect", "Fixed.");
    let first = f.core.get(&a.id).unwrap().session.unwrap();
    f.core.switch_session(&a.id, None).unwrap();
    let (_, mut stream) = f.core.subscribe();
    // The worker answers the wrap-up before it says its turn is over: the
    // switch restarts it on that reply, and the turn's end comes too late.
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Activity {
            queued_at: None,
            req: 1,
            turn: "wrap".into(),
            entries: vec![],
            updates: vec![],
            draft: None,
            plan: None,
            done: false,
        },
    );
    answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Fixed the redirect loop.");
    assert_ne!(f.core.get(&a.id).unwrap().session, Some(first));
    let mut ended = false;
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Turn {
            mate_id,
            turn,
            ended_at: Some(_),
            ..
        } = ev
        {
            ended |= mate_id == a.id && turn == "wrap";
        }
    }
    assert!(ended, "clients never hear the wrap-up turn end");
}

#[tokio::test]
async fn making_room_stores_the_last_reply_with_no_turn() {
    let f = fixture();
    // The oldest idle mate makes room for a tenth: no turn, the fallback.
    let (a, _conn, mut rx) = worked(&f, "fix the login redirect", "Fixed the redirect loop.");
    read(&f.core, &a.id);
    f.core.age(&a.id, 60_000);
    let busy: Vec<_> = (0..8).map(|_| new(&f.core)).collect();
    for v in &busy {
        f.core.send(to(&[&v.id], "work")).unwrap();
    }
    let first = f.core.get(&a.id).unwrap().session.unwrap();
    new(&f.core);
    assert!(f.core.get(&a.id).unwrap().asleep);
    assert!(events(&mut rx).is_empty());
    assert_eq!(
        sessions_of(&f, &a.id)[&first].outcome.as_deref(),
        Some("Fixed the redirect loop.")
    );
    assert!(audited(&f.core, &a.id, &["wrap_up"]).is_empty());
}

#[tokio::test]
async fn archiving_a_sleeping_mate_stores_the_last_reply_with_no_turn() {
    let f = fixture();
    // Asleep with work never wrapped up, as a mate past nine is when ttyld
    // starts.
    let (b, _conn, mut rx) = worked(&f, "draft the notes", "Drafted.");
    let session = f.core.get(&b.id).unwrap().session.unwrap();
    {
        let mut inner = f.core.lock();
        f.core.fall_asleep(&mut inner, &b.id, now_ms(), "test");
    }
    f.core.archive(&b.id).unwrap();
    assert!(!f.core.lock().live.contains_key(&b.id));
    assert!(events(&mut rx).is_empty());
    assert_eq!(
        sessions_of(&f, &b.id)[&session].outcome.as_deref(),
        Some("Drafted.")
    );
    assert!(audited(&f.core, &b.id, &["wrap_up"]).is_empty());
}

#[tokio::test]
async fn an_archive_during_a_clears_wrap_up_wins() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "fix the login redirect", "Fixed.");
    f.core.switch_session(&a.id, None).unwrap();
    f.core.archive(&a.id).unwrap();
    assert!(f.core.list().is_empty());
    // One wrap-up only; its answer closes the mate instead of switching.
    answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Fixed the redirect loop.");
    assert!(!f.core.lock().live.contains_key(&a.id));
    assert_eq!(f.core.mate_sessions(&a.id).unwrap().len(), 1);
}

#[tokio::test]
async fn a_restart_during_a_wrap_up_ends_it_and_the_switch_still_happens() {
    let f = fixture();
    let (a, _conn, mut rx) = worked(&f, "fix the login redirect", "Fixed the redirect loop.");
    let first = f.core.get(&a.id).unwrap().session.unwrap();
    f.core.switch_session(&a.id, None).unwrap();
    assert_eq!(events(&mut rx).len(), 1);
    f.core.restart(&a.id).unwrap();
    let next = f.core.get(&a.id).unwrap().session.unwrap();
    assert_ne!(next, first);
    assert_eq!(
        sessions_of(&f, &a.id)[&first].outcome.as_deref(),
        Some("Fixed the redirect loop.")
    );
    assert!(open_wrap_ups(&f.core, &a.id).is_empty());
}

#[tokio::test]
async fn the_journal_keeps_one_line_per_session_across_its_wrap_ups() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "fix the login redirect", "Fixed.");
    let mate_dir = f.core.config().memory_dir.join("mates").join(&a.id);
    let lines = || -> Vec<String> {
        std::fs::read_to_string(mate_dir.join("JOURNAL.md"))
            .unwrap()
            .lines()
            .filter(|l| l.starts_with("- "))
            .map(Into::into)
            .collect()
    };
    // It falls asleep: the first wrap-up.
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    answer_wrap_up(
        &f.core,
        &a.id,
        conn,
        &mut rx,
        "Looked into the redirect loop.",
    );
    let first = lines();
    assert_eq!(first.len(), 1, "{first:?}");
    assert!(
        first[0].ends_with(" · fix the login redirect · active · Looked into the redirect loop.")
    );

    // More work in the same session, then a clear: its line is rewritten.
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "and the cookie")).unwrap();
    reply(&f.core, &a.id, conn, "Done.");
    f.core.switch_session(&a.id, None).unwrap();
    answer_wrap_up(
        &f.core,
        &a.id,
        conn,
        &mut rx,
        "Fixed the redirect loop, opened #57.",
    );
    let now = lines();
    assert_eq!(now.len(), 1, "{now:?}");
    assert!(
        now[0].ends_with(
            " · fix the login redirect · waiting · Fixed the redirect loop, opened #57."
        ),
        "{now:?}"
    );
    let index = std::fs::read_to_string(mate_dir.join("CLAUDE.md")).unwrap();
    assert!(index.ends_with("\n@JOURNAL.md\n"));
}

#[tokio::test]
async fn a_wrap_up_asks_to_merge_subjects_when_an_index_is_over_its_cap() {
    let f = fixture();
    let (a, _conn, mut rx) = worked(&f, "fix the login redirect", "Fixed.");
    let memory = f.core.config().memory_dir.join("projects/1/memory");
    for i in 0..40 {
        std::fs::write(
            memory.join(format!("subject-{i:02}.md")),
            format!("{i:02} {}", "fact ".repeat(30)),
        )
        .unwrap();
    }
    f.core.switch_session(&a.id, None).unwrap();
    // Windows paths take `\`; the folders are the same either way.
    let prompt = events(&mut rx).remove(0).0.replace('\\', "/");
    assert!(
        prompt.contains("projects/1/CLAUDE.md is over its 4 KB cap: merge related subjects"),
        "{prompt}"
    );
    assert!(!prompt.contains(&format!("mates/{}/CLAUDE.md is over", a.id)));
}

#[test]
fn artifact_folder_lives_under_data_dir_not_workspace() {
    let f = fixture();
    let checkout = f._dir.path().join("checkout");
    std::fs::create_dir_all(&checkout).unwrap();
    let folder = f.core.artifact_folder("c_test", 1).unwrap();
    let canon_data = f.core.cfg.data_dir.canonicalize().unwrap();
    let canon_checkout = checkout.canonicalize().unwrap();
    assert!(
        folder.starts_with(&canon_data),
        "expected {} inside {}",
        folder.display(),
        canon_data.display()
    );
    assert!(
        !folder.starts_with(&canon_checkout),
        "artifact folder must never pollute workspace checkout"
    );
}

mod artifact_drafts;
mod background;
mod backlog;
mod bounds;
mod budget;
mod builds;
mod call;
mod captain;
mod captain_coding;
mod compact;
mod consolidate;
mod crew_claims;
#[cfg(unix)]
mod crew_delegate;
mod crew_drift;
mod crew_events;
mod crew_feed;
mod crew_guard;
mod crew_map_apply;
mod crew_map_route;
mod crew_progress;
mod crew_queue;
mod crew_rubrics;
mod crew_run_scores;
mod crew_scores;
mod crew_tasks;
mod crew_touches;
mod crew_waits;
mod defaults;
mod finished_helpers;
mod grants;
mod import;
mod launch;
mod lead;
mod mate_busy;
mod mem_caps;
mod merge_facts;
#[cfg(unix)]
mod old_worker;
mod pickup;
mod placed;
mod pressure;
mod proposals;
mod reassign;
mod recall;
mod retired_lead;
mod roster;
mod router;
mod router_chat;
mod routes;
mod second;
#[cfg(unix)]
mod sign_in;
mod steer;
mod steer_rules;
mod studio;
mod team;
mod tree;
mod turn_changes;
mod turn_marks;
mod undo;
#[cfg(unix)]
mod worker_exit;

#[tokio::test]
async fn a_mates_browser_call_is_answered_on_its_channel_only() {
    use ttyl_api::channel::BrowserCall;
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let tabs = f.core.on_browser(&a.id, conn, 7, BrowserCall::Tabs).await;
    assert!(
        matches!(&tabs, Some(DaemonFrame::Browser { req: 7, text, png_b64: None }) if text.starts_with("No tabs")),
        "{tabs:?}"
    );
    let snap = f
        .core
        .on_browser(&a.id, conn, 8, BrowserCall::Snapshot { tab: None })
        .await;
    assert!(
        matches!(&snap, Some(DaemonFrame::Ack { req: 8, ok: false, error: Some(e), .. }) if e.contains("browser_open")),
        "{snap:?}"
    );
    assert_eq!(
        f.core
            .on_browser(&a.id, conn + 1, 9, BrowserCall::Tabs)
            .await,
        None
    );
}

#[tokio::test]
async fn ttyl_app_reaches_the_desktop_app_on_the_stream() {
    use ttyl_api::api::AppAction;
    let f = fixture();
    let (_, mut stream) = f.core.subscribe();
    let (status, _, body) = api_with(&f.core, "POST", "/v1/app/action", r#""talk_toggle""#).await;
    assert_eq!(status, 204, "{}", String::from_utf8_lossy(&body));
    let (status, _, _) = api_with(&f.core, "POST", "/v1/app/action", r#""reboot""#).await;
    assert!(status.is_client_error(), "{status}");
    let mut relayed = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::AppAction { action } = ev {
            relayed.push(action);
        }
    }
    assert_eq!(relayed, [AppAction::TalkToggle]);
}

#[tokio::test]
async fn send_idempotency_deduplicates_within_device_scope() {
    let f = fixture();
    let m = new(&f.core);
    let mut req = to(&[&m.id], "ship it");
    req.idempotency_key = Some("k-send-1".into());

    let first = f.core.send_idempotent("dev_a", req.clone()).unwrap();
    let repeat = f.core.send_idempotent("dev_a", req.clone()).unwrap();
    assert_eq!(first, repeat);
    assert_eq!(f.core.messages(&m.id, None, 10).unwrap().len(), 1);

    // Another paired device with the same key is a separate scope.
    let other = f.core.send_idempotent("dev_b", req).unwrap();
    assert_ne!(first.deliveries[0].msg_id, other.deliveries[0].msg_id);
    assert_eq!(f.core.messages(&m.id, None, 10).unwrap().len(), 2);

    // Empty or overlong keys are refused.
    for bad in ["", &"x".repeat(129)] {
        let mut r = to(&[&m.id], "nope");
        r.idempotency_key = Some(bad.into());
        assert!(matches!(
            f.core.send_idempotent("dev_a", r),
            Err(CoreError::BadRequest(_))
        ));
    }
}

#[tokio::test]
async fn upload_idempotency_deduplicates_within_device_scope() {
    let f = fixture();
    let payload = base64::engine::general_purpose::STANDARD.encode(b"hello");
    let req = ttyl_api::api::Upload {
        name: "note.txt".into(),
        data_b64: payload.clone(),
        idempotency_key: Some("k-up-1".into()),
    };

    let first = f.core.upload_idempotent("dev_a", &req).unwrap();
    let repeat = f.core.upload_idempotent("dev_a", &req).unwrap();
    assert_eq!(first, repeat);

    let other = f.core.upload_idempotent("dev_b", &req).unwrap();
    assert_ne!(first.path, other.path);

    let bad = ttyl_api::api::Upload {
        name: "note.txt".into(),
        data_b64: payload,
        idempotency_key: Some(String::new()),
    };
    assert!(matches!(
        f.core.upload_idempotent("dev_a", &bad),
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reconnecting_stream_gets_what_it_missed() {
    use futures_util::StreamExt;
    use ttyl_api::api::StreamFrame;
    use ttyl_client::StreamCursor;
    let f = fixture();
    let socket = f._dir.path().join("r.sock");
    let core = f.core.clone();
    let sock = socket.clone();
    tokio::spawn(async move { crate::serve_socket(core, &sock).await });
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let client = ttyl_client::Client::new(&socket);
    async fn next<S>(s: &mut S) -> StreamFrame
    where
        S: futures_util::Stream<Item = Result<StreamFrame, ttyl_client::StreamError>> + Unpin,
    {
        match tokio::time::timeout(std::time::Duration::from_secs(5), s.next()).await {
            Ok(Some(Ok(f))) => f,
            other => panic!("no frame: {other:?}"),
        }
    }
    let closed = |id: &str| StreamEvent::MateClosed { id: id.into() };
    let id_of = |f: &StreamFrame| match &f.event {
        StreamEvent::MateClosed { id } => id.clone(),
        other => panic!("unexpected {other:?}"),
    };

    let mut cursor = StreamCursor::default();
    let mut frames = client.stream_from(&cursor).await.unwrap();
    let hello = next(&mut frames).await;
    assert!(matches!(hello.event, StreamEvent::Hello { .. }));
    cursor.see(&hello);
    let snap = next(&mut frames).await;
    assert!(matches!(snap.event, StreamEvent::Snapshot { .. }));
    cursor.see(&snap);
    f.core.emit(closed("a"));
    let a = next(&mut frames).await;
    assert_eq!(id_of(&a), "a");
    cursor.see(&a);
    drop(frames);

    // While it's away.
    for id in ["b", "c", "d"] {
        f.core.emit(closed(id));
    }
    // Let the journal number them.
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    let mut frames = client.stream_from(&cursor).await.unwrap();
    let hello = next(&mut frames).await;
    assert!(matches!(hello.event, StreamEvent::Hello { .. }));
    cursor.see(&hello);
    let mut got = vec![];
    for _ in 0..3 {
        let fr = next(&mut frames).await;
        cursor.see(&fr);
        got.push(id_of(&fr));
    }
    assert_eq!(got, ["b", "c", "d"], "replayed in order, no snapshot");
    f.core.emit(closed("e"));
    assert_eq!(id_of(&next(&mut frames).await), "e");
}

/// `GET /v1/host` (docs/HOSTS.md): this machine, its agents and its mates.
#[tokio::test]
async fn host_reports_the_machine_agents_and_mates() {
    let f = fixture();
    f.core.seed_host_agents(vec![ttyl_setup::AgentCheck {
        id: "claude".into(),
        label: "Claude Code".into(),
        maker: "Anthropic".into(),
        installed: ttyl_setup::State::Ok,
        path: None,
        signed_in: ttyl_setup::State::Ok,
        method: None,
        detail: None,
        install: None,
        login: String::new(),
    }]);
    f.core.create(CreateMate::default()).unwrap();
    std::fs::write(
        f.core.cfg.data_dir.join("host.json"),
        r#"{"mode":"manual","max_mates":3}"#,
    )
    .unwrap();
    let h: ttyl_api::api::HostView = api_json(&f.core, "/v1/host").await;
    assert_eq!(h.os, std::env::consts::OS);
    assert_eq!(h.arch, std::env::consts::ARCH);
    assert_eq!(h.version, env!("CARGO_PKG_VERSION"));
    assert!(h.cpu_cores >= 1);
    assert_eq!(h.mates, 1);
    assert_eq!(h.max_mates, 3);
    assert_eq!(h.mode, ttyl_api::api::HostMode::Manual);
    assert!(!h.lending);
    assert_eq!(h.agents.len(), 1);
    assert_eq!(h.agents[0].signed_in, Some(true));
}

#[test]
fn the_hosts_audit_lists_host_changes_newest_first() {
    let f = fixture();
    f.core
        .host_audit("host_added", "linux-box", None, "linux-box");
    f.core
        .host_audit("mate_start", "ignored", None, "not a host line");
    f.core.host_audit(
        "host_mate_start",
        "linux-box",
        Some("linux-box:c_1"),
        "scout",
    );
    let log = f.core.host_audit_log(10);
    let kinds: Vec<_> = log.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(kinds, ["host_mate_start", "host_added"]);
    assert_eq!(log[0].host, "linux-box");
    assert_eq!(log[0].mate_id.as_deref(), Some("linux-box:c_1"));
    assert_eq!(log[0].detail, "scout");
    assert_eq!(f.core.host_audit_log(1).len(), 1);
}

#[tokio::test]
async fn a_step_that_started_as_a_tool_name_takes_its_line_and_command_later() {
    use ttyl_api::api::{StepStatus, StepUpdate, SubagentEntry, SubagentEntryKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let frame = |req, entries, updates| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries,
        updates,
        draft: None,
        plan: None,
        done: false,
    };
    let step = SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: "Bash".into(),
        at: 1,
        id: Some("toolu_1".into()),
        status: Some(StepStatus::Running),
        exit_code: None,
        ended_at: None,
        tool_kind: None,
        input: None,
        output: None,
        edit: None,
    };
    f.core
        .channel_frame(&a.id, conn, frame(1, vec![step], vec![]));
    let retext = StepUpdate {
        id: "toolu_1".into(),
        status: None,
        exit_code: None,
        ended_at: None,
        output: None,
        text: Some("Bash ls -la".into()),
        input: Some("ls -la".into()),
        edit: None,
    };
    f.core
        .channel_frame(&a.id, conn, frame(2, vec![], vec![retext]));
    let step = &f.core.turns(&a.id).unwrap()[0].entries[0];
    assert_eq!(step.text, "Bash ls -la");
    assert_eq!(step.input.as_deref(), Some("ls -la"));
    assert_eq!(step.status, Some(StepStatus::Running));
}

#[tokio::test]
async fn the_most_recently_used_mates_stay_loaded_when_the_rest_sleep() {
    let f = fixture();
    let mut rxs = Vec::new();
    let ids: Vec<String> = (0..4)
        .map(|_| {
            let m = new(&f.core);
            let (conn, rx) = connect(&f.core, &m.id);
            rxs.push(rx);
            f.core.send(to(&[&m.id], "hi")).unwrap();
            reply(&f.core, &m.id, conn, "hello");
            m.id
        })
        .collect();
    // Idle for 10, 9, 8 and 7 minutes: the last two were used most recently.
    for (i, id) in ids.iter().enumerate() {
        f.core.age(id, 600_000 - 60_000 * i as i64);
    }
    f.core
        .hibernate_older_than(now_ms(), 300_000, 300_000, 2, usize::MAX);
    let wrapping: Vec<bool> = ids
        .iter()
        .map(|id| f.core.lock().live[id].wrap_up.is_some())
        .collect();
    assert_eq!(wrapping, vec![true, true, false, false]);
}

/// Acceptance for #555: with the default crew map, the team-run filter and
/// the issues line are byte for byte what they were when pm, eng and review
/// were hard-coded.
#[test]
fn default_crew_map_leaves_the_stand_up_output_unchanged() {
    let roles: Vec<String> = crew::CrewMap::default_map()
        .roles()
        .iter()
        .map(|r| r.to_string())
        .collect();
    let some = factory::team_runs(Some(7), &roles);
    let want_some = "SELECT h.run FROM handoffs h JOIN mates m ON m.id IN (h.from_id, h.to_id)
             WHERE m.workspace = 7
               AND (m.name IN ('pm', 'eng', 'review') OR m.profile IN ('pm', 'eng', 'review'))
             UNION SELECT g.run FROM merges g JOIN mates m ON m.id = g.mate_id
             WHERE g.run IS NOT NULL AND m.workspace = 7";
    assert_eq!(some, want_some);
    let none = factory::team_runs(None, &roles);
    let want_none = "SELECT h.run FROM handoffs h JOIN mates m ON m.id IN (h.from_id, h.to_id)
             WHERE m.name IN ('pm', 'eng', 'review') OR m.profile IN ('pm', 'eng', 'review')
             UNION SELECT run FROM merges WHERE run IS NOT NULL";
    assert_eq!(none, want_none);
    assert_eq!(
        factory::issues_line("linear", &crew::CrewMap::default_map().roles()),
        "This workspace's coding team (pm, eng, review) takes its issues from Linear: read, \
         comment on and move issues with the Linear tools, not another tracker's."
    );
}

/// Acceptance for #603: with the flag off a coding team's context is the
/// fixed text whatever map file is there, the map shows up when it is on,
/// and the next context read sees the change with no restart.
#[test]
fn the_crew_flag_gates_the_map_in_a_teams_context() {
    let f = fixture();
    let db = &f.core.lock().db;
    db.execute(
        "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (1, '', 0, 1, 0)",
        [],
    )
    .unwrap();
    let path = crew::map_path(&f.core.cfg.data_dir, 1);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        &path,
        "stages:\n  a:\n    role: nobody\n    to:\n      - stage: end\n",
    )
    .unwrap();
    let text = |db: &rusqlite::Connection| {
        let loaded = factory::crew_map(db, &f.core.cfg.data_dir, 1);
        workspaces::context_text(
            1,
            &workspaces::load(db, 1),
            &loaded.map,
            loaded.error.as_deref(),
            "eng",
        )
        .unwrap()
    };
    let off = text(db);
    assert_eq!(
        off,
        format!(
            "You are in workspace 1. {}",
            factory::issues_line("linear", &crew::CrewMap::default_map().roles())
        )
    );
    assert!(!workspaces::load(db, 1).crew);
    db.execute("UPDATE workspaces SET crew = 1 WHERE n = 1", [])
        .unwrap();
    let on = text(db);
    assert!(on.contains("The crew map file has a problem"), "{on}");
    assert!(
        on.contains("- implement (eng)") || on.contains("implement"),
        "{on}"
    );
    db.execute("UPDATE workspaces SET crew = 0 WHERE n = 1", [])
        .unwrap();
    assert_eq!(text(db), off);
    // #788: Crew depends on the `crew` flag alone, not the legacy `team` one.
    db.execute("UPDATE workspaces SET team = 0, crew = 1 WHERE n = 1", [])
        .unwrap();
    assert!(factory::crew_on(db, 1));
    db.execute("UPDATE workspaces SET team = 1, crew = 0 WHERE n = 1", [])
        .unwrap();
    assert!(!factory::crew_on(db, 1));
}

/// #603: the baseline reads handoffs, replies, delivery, audit events and
/// merge cards of one workspace's mates, and splits at the switch-on.
#[test]
fn the_crew_baseline_measures_the_flow_before_and_with_the_flag() {
    let f = fixture();
    // Crew is on by default (#868); this one starts from an explicit off.
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, updated_at, crew) VALUES (1, 0, 0)",
            [],
        )
        .unwrap();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let t0 = now_ms() - 10 * 86_400_000;
    {
        let inner = f.core.lock();
        let db = &inner.db;
        let msg = |id: &str, mate: &str, role: &str, at: i64, delivered: Option<i64>| {
            db.execute(
                "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, delivered_at)
                 VALUES (?1, ?2, ?3, ?4, 'chat', '', ?5, ?6)",
                params![id, at, mate, role, at, delivered],
            )
            .unwrap();
        };
        // Run r1: pm hands to eng at t0, delivered 20 s later, eng replies at 60 s;
        // a merge card at 600 s, merged at 900 s.
        db.execute(
            "INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task, msg_id, created_at)
             VALUES ('h1', 'r1', ?1, 'pm', ?2, 'eng', 't', 'in1', ?3)",
            params![pm.id, eng.id, t0],
        )
        .unwrap();
        msg("in1", &eng.id, "system", t0, Some(t0 + 20_000));
        msg("out1", &eng.id, "mate", t0 + 60_000, None);
        db.execute(
            "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at, resolved_at)
             VALUES ('g1', ?1, 'r1', 'o/r', 1, 's', 'merged', ?2, ?3)",
            params![eng.id, t0 + 600_000, t0 + 900_000],
        )
        .unwrap();
        // Run r2: handed over, never answered, no card.
        db.execute(
            "INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task, msg_id, created_at)
             VALUES ('h2', 'r2', ?1, 'pm', ?2, 'eng', 't', 'none', ?3)",
            params![pm.id, eng.id, t0 + 3_600_000],
        )
        .unwrap();
        for (kind, at) in [
            ("stall_restart", t0 + 5),
            ("session_error", t0 + 6),
            ("session_error", t0 + 7),
        ] {
            db.execute(
                "INSERT INTO audit_log (at, kind, mate_id, detail) VALUES (?1, ?2, ?3, '')",
                params![at, kind, eng.id],
            )
            .unwrap();
        }
    }
    // Never switched on: the last 30 days are the baseline, no `on` period.
    let b = f.core.crew_baseline(1, 30).unwrap();
    assert!(!b.crew && b.on.is_none());
    let w = &b.before;
    assert_eq!((w.handoffs, w.runs), (2, 2));
    assert_eq!(w.handoffs_per_run, Some(1.0));
    assert_eq!(w.reply_median_s, Some(60.0));
    assert_eq!(w.unanswered, 1);
    assert_eq!(w.wait_median_s, Some(20.0));
    assert_eq!((w.runs_with_card, w.cards_merged), (1, 1));
    assert_eq!(w.to_card_median_s, Some(600.0));
    assert_eq!(w.to_merged_median_s, Some(900.0));
    assert!((w.stall_restarts_per_day - 1.0 / 30.0).abs() < 1e-9);
    assert!((w.session_errors_per_day - 2.0 / 30.0).abs() < 1e-9);
    // Another workspace sees none of it.
    assert_eq!(f.core.crew_baseline(2, 30).unwrap().before.handoffs, 0);

    // Switching the flag on splits the time; the flip is audited.
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                crew: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    let b = f.core.crew_baseline(1, 30).unwrap();
    assert!(b.crew && b.crew_on_at.is_some() && b.crew_off_at.is_none());
    assert_eq!(
        b.before.handoffs, 2,
        "everything happened before the switch"
    );
    assert_eq!(b.on.as_ref().unwrap().handoffs, 0);
    assert_eq!(
        f.core
            .workspaces()
            .iter()
            .find(|w| w.n == 1)
            .map(|w| w.crew),
        Some(true)
    );
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                crew: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    let b = f.core.crew_baseline(1, 30).unwrap();
    assert!(!b.crew && b.crew_off_at.is_some());
}

#[test]
fn chat_with_defaults_to_mates_and_router_and_saves_router_only() {
    use ttyl_api::api::ChatWith;
    let f = fixture();
    let chat = |n: u32| {
        f.core
            .workspaces()
            .iter()
            .find(|w| w.n == n)
            .map(|w| w.chat_with)
    };
    // Existing workspaces read as Mates and router.
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                name: Some("one".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(chat(1), Some(ChatWith::Mates));
    // Router only sticks, and other changes leave it alone.
    let out = f
        .core
        .put_workspace(
            1,
            PutWorkspace {
                chat_with: Some(ChatWith::Router),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(out.workspace.chat_with, ChatWith::Router);
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                context: Some("notes".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(chat(1), Some(ChatWith::Router));
    // The wire form is snake case, and a client that leaves it out gets the default.
    assert_eq!(
        serde_json::to_value(ChatWith::Router).unwrap(),
        serde_json::json!("router")
    );
    let put: PutWorkspace =
        serde_json::from_value(serde_json::json!({ "chat_with": "mates" })).unwrap();
    assert_eq!(put.chat_with, Some(ChatWith::Mates));
    assert_eq!(ChatWith::parse("something else"), ChatWith::Mates);
}

#[test]
fn a_custom_crew_map_changes_which_runs_count_as_the_team() {
    let roles = vec!["pm".to_string(), "qa".to_string(), "it's".to_string()];
    let sql = factory::team_runs(Some(1), &roles);
    assert!(sql.contains("('pm', 'qa', 'it''s')"), "{sql}");
}

#[tokio::test]
async fn crew_tool_shows_the_map_and_who_is_busy() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (_ec, _erx) = connect(&f.core, &eng.id);
    let crew = |req| helper_frame(&f.core, &pm.id, pc, ChannelFrame::Crew { req }).unwrap();

    // A workspace without a coding team has no crew: the answer is empty.
    assert_eq!(crew(0), "");
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (1, '', 0, 1, 0)
             ON CONFLICT(n) DO UPDATE SET team = 1, crew = 0",
            [],
        )
        .unwrap();
    // A coding team with the flag off has no crew either (#603).
    assert_eq!(crew(1), "");
    f.core
        .lock()
        .db
        .execute("UPDATE workspaces SET crew = 1 WHERE n = 1", [])
        .unwrap();

    let text = crew(1);
    assert!(text.contains("- implement (eng)"), "{text}");
    assert!(
        text.contains("-> review when PR open and tests pass"),
        "{text}"
    );
    assert!(text.contains("Your role, pm, serves: triage."), "{text}");
    // No review mate yet, and an idle eng.
    assert!(text.contains("- review (review): no mate"), "{text}");
    assert!(text.contains("eng idle"), "{text}");
    assert!(!text.contains("problem"), "{text}");

    // A broken map file never wedges the tool: the default stands in.
    let path = crew::map_path(&f.core.cfg.data_dir, 1);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        &path,
        "stages:\n  a:\n    role: nobody\n    to:\n      - stage: end\n",
    )
    .unwrap();
    let text = crew(2);
    assert!(text.contains("unknown role `nobody`"), "{text}");
    assert!(text.contains("- implement (eng)"), "{text}");
}

/// #581: the editor reads the default map when there is no file, checks a
/// draft without writing it, refuses an invalid save and leaves the file
/// alone, saves a valid one, and reset drops it for the default again.
#[test]
fn the_crew_map_editor_checks_saves_and_resets() {
    let f = fixture();
    let path = crew::map_path(&f.core.cfg.data_dir, 1);
    let fresh = f.core.crew_map_file(1).unwrap();
    assert!(!fresh.stored);
    assert_eq!(fresh.edited_at, None, "the default map has no edit time");
    assert_eq!(fresh.text, crew::DEFAULT_MAP);
    assert_eq!(fresh.error, None);
    assert_eq!(
        fresh
            .stages
            .iter()
            .map(|s| s.stage.as_str())
            .collect::<Vec<_>>(),
        ["triage", "implement", "review"]
    );
    assert!(fresh.roles.iter().any(|r| r == "eng"));
    assert_eq!(
        fresh.stages[1].split.helper.as_deref(),
        Some("long work the owner may watch")
    );

    let bad = "stages:\n  a:\n    role: nobody\n    to:\n      - stage: end\n";
    let checked = f.core.check_crew_map(1, bad).unwrap();
    assert!(checked.error.is_some());
    assert!(checked.stages.is_empty());
    assert!(!path.exists(), "check never writes");
    assert!(matches!(
        f.core.save_crew_map(1, bad),
        Err(CoreError::BadRequest(_))
    ));
    assert!(!path.exists(), "an invalid map is not saved");

    let good =
        "stages:\n  build:\n    role: eng\n    to:\n      - stage: end\n        when: done\n";
    let before = crate::util::now_ms() - 2_000;
    let saved = f.core.save_crew_map(1, good).unwrap();
    assert!(saved.stored);
    assert!(saved.edited_at.is_some_and(|at| at >= before));
    assert_eq!(saved.error, None);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), good);
    let read = f.core.crew_map_file(1).unwrap();
    assert!(read.stored);
    assert_eq!(read.edited_at, saved.edited_at);
    assert_eq!(read.stages.len(), 1);
    assert_eq!(read.stages[0].to[0].when.as_deref(), Some("done"));

    let reset = f.core.reset_crew_map(1).unwrap();
    assert!(!reset.stored);
    assert!(!path.exists());
    assert_eq!(reset.text, crew::DEFAULT_MAP);
}

/// #868: an unset flag is on, an explicit off stays off, and the one-time
/// backfill turns on workspaces saved off that never had Crew switched off.
#[test]
fn crew_is_on_by_default_and_the_backfill_keeps_an_explicit_off() {
    let f = fixture();
    let db = &f.core.lock().db;
    for (n, crew, off_at) in [
        (1, "NULL", "NULL"),
        (2, "0", "NULL"),
        (3, "0", "5"),
        (4, "1", "NULL"),
    ] {
        db.execute(
            &format!("INSERT INTO workspaces (n, updated_at, crew, crew_off_at) VALUES ({n}, 0, {crew}, {off_at})"),
            [],
        )
        .unwrap();
    }
    assert!(workspaces::load(db, 1).crew);
    assert!(!workspaces::load(db, 2).crew);
    db.execute("DELETE FROM meta WHERE key = 'crew_default_on'", [])
        .unwrap();
    crate::db::migrate_crew_default_on(db).unwrap();
    assert!(
        workspaces::load(db, 2).crew,
        "saved off, never switched off: on"
    );
    assert!(!workspaces::load(db, 3).crew, "an explicit off stays off");
    assert!(workspaces::load(db, 4).crew);
    // Once: a later off is not undone.
    db.execute("UPDATE workspaces SET crew = 0 WHERE n = 2", [])
        .unwrap();
    crate::db::migrate_crew_default_on(db).unwrap();
    assert!(!workspaces::load(db, 2).crew);
}

/// #868: a workspace created after the backfill, with no `crew` field, is
/// saved with Crew on (not an explicit off).
#[test]
fn a_new_workspace_saved_without_a_crew_field_is_on() {
    let f = fixture();
    f.core
        .put_workspace(
            7,
            PutWorkspace {
                context: Some("hi".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let db = &f.core.lock().db;
    assert!(workspaces::load(db, 7).crew);
    let off: Option<i64> = db
        .query_row("SELECT crew_off_at FROM workspaces WHERE n = 7", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(off.is_none());
}

#[tokio::test]
async fn model_access_holds_mate_queue_across_worker_dispatch_and_recovers() {
    let f = fixture();
    let mate = f
        .core
        .create(CreateMate {
            model: Some("codex/test-model".into()),
            ..Default::default()
        })
        .unwrap();
    let (conn, mut rx) = connect(&f.core, &mate.id);
    f.core.send(to(&[&mate.id], "first")).unwrap();
    f.core.send(to(&[&mate.id], "second")).unwrap();
    let original = events(&mut rx);
    assert_eq!(original.len(), 2);

    let generation = f.core.agents().generation("codex");
    f.core.agents().deny_model(generation, "codex/test-model");

    let ack = f.core.channel_frame(
        &mate.id,
        conn,
        ChannelFrame::ModelDispatch {
            req: 1,
            msg_id: original[0].1.msg_id.clone(),
            waiting: vec![original[1].1.msg_id.clone()],
        },
    );
    assert!(matches!(ack, Some(DaemonFrame::Answer { text, .. }) if text == "held"));
    f.core.send(to(&[&mate.id], "third")).unwrap();
    assert!(events(&mut rx).is_empty());
    let held = f.core.get(&mate.id).unwrap();
    assert_eq!(held.model.as_deref(), Some("codex/test-model"));
    assert!(held.model_access_held);

    f.core.agents().connection_changed("codex", false);
    f.core.resume_model_dispatch();
    let sent = events(&mut rx);
    assert_eq!(
        sent.iter()
            .map(|(text, _)| text.as_str())
            .collect::<Vec<_>>(),
        ["first", "second", "third"]
    );
    assert_eq!(sent[0].1.msg_id, original[0].1.msg_id);
    assert_eq!(sent[1].1.msg_id, original[1].1.msg_id);
    f.core.resume_model_dispatch();
    assert!(events(&mut rx).is_empty());
}

#[tokio::test]
async fn a_denial_belongs_to_the_model_that_dispatched() {
    let f = fixture();
    let mate = f
        .core
        .create(CreateMate {
            model: Some("codex/earlier".into()),
            ..Default::default()
        })
        .unwrap();
    let (conn, mut rx) = connect(&f.core, &mate.id);
    f.core.send(to(&[&mate.id], "first")).unwrap();
    let sent = events(&mut rx);
    let msg_id = sent[0].1.msg_id.clone();
    let started = f.core.channel_frame(
        &mate.id,
        conn,
        ChannelFrame::ModelDispatch {
            req: 1,
            msg_id: msg_id.clone(),
            waiting: vec![],
        },
    );
    assert!(
        matches!(started, Some(DaemonFrame::Answer { text, .. }) if text.parse::<u64>().is_ok())
    );

    // Settings can stage the new selection while the old turn is active.
    f.core.lock().live.get_mut(&mate.id).unwrap().rec.model = Some("codex/later".into());
    let ack = f.core.channel_frame(
        &mate.id,
        conn,
        ChannelFrame::ModelAccessDenied {
            req: 2,
            msg_id,
            waiting: vec![],
        },
    );
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    assert!(f
        .core
        .agents()
        .model_access(Some("codex/earlier"))
        .is_some());
    assert!(f.core.agents().model_access(Some("codex/later")).is_none());
}
