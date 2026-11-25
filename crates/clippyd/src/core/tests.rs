use super::*;
use crate::engine::ManualEngine;
use clippy_api::api::Targets;

struct Fixture {
    core: Arc<Core>,
    _dir: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ManualEngine),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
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
    (conn, rx)
}

fn events(rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) -> Vec<(String, EventMeta)> {
    let mut out = Vec::new();
    while let Ok(f) = rx.try_recv() {
        if let DaemonFrame::Event { content, meta } = f {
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
    }
}

fn new(core: &Core) -> ClippyView {
    core.create(CreateClippy::default()).unwrap()
}

#[tokio::test]
async fn numbers_slots_and_the_nine_limit() {
    let f = fixture();
    let views: Vec<_> = (0..9).map(|_| new(&f.core)).collect();
    let numbers: Vec<u32> = views.iter().map(|v| v.number).collect();
    assert_eq!(numbers, (1..=9).collect::<Vec<_>>());
    let slots: HashSet<u32> = views.iter().map(|v| v.slot).collect();
    assert_eq!(slots.len(), 9);
    assert!(matches!(
        f.core.create(CreateClippy::default()),
        Err(CoreError::Conflict(_))
    ));

    // Closing #3 frees its slot, but its number stays reserved for a while.
    f.core.close(&views[2].id).unwrap();
    let next = new(&f.core);
    assert_eq!(next.slot, views[2].slot);
    // Every number 1..=9 is taken or reserved, so it falls back to the
    // lowest free one, which is the reserved 3.
    assert_eq!(next.number, 3);
}

#[tokio::test]
async fn reserved_number_is_skipped() {
    let f = fixture();
    let a = new(&f.core);
    let _b = new(&f.core);
    f.core.close(&a.id).unwrap();
    assert_eq!(new(&f.core).number, 3);
}

#[tokio::test]
async fn names_are_unique_and_validated() {
    let f = fixture();
    let a = f
        .core
        .create(CreateClippy {
            name: Some("Research".into()),
            profile: None,
        })
        .unwrap();
    assert_eq!(a.name.as_deref(), Some("research"));
    let err = f.core.create(CreateClippy {
        name: Some("RESEARCH".into()),
        profile: None,
    });
    assert!(matches!(err, Err(CoreError::Conflict(_))));
    let err = f.core.create(CreateClippy {
        name: Some("all".into()),
        profile: None,
    });
    assert!(matches!(err, Err(CoreError::BadRequest(_))));
    let err = f.core.create(CreateClippy {
        name: None,
        profile: Some("../etc".into()),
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
    assert_eq!(v.unread, 1);
    let log = f.core.messages(&a.id, None, 50).unwrap();
    assert_eq!(log.len(), 2);
    assert_eq!(log[1].role, Role::Clippy);
    assert_eq!(log[1].reply_to.as_deref(), Some(msg_id.as_str()));

    f.core
        .patch(
            &a.id,
            PatchClippy {
                read: true,
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().unread, 0);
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
    std::thread::sleep(std::time::Duration::from_millis(2));
    f.core.send(to(&[&a.id], "staging")).unwrap();
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Running);
}

#[tokio::test]
async fn group_messages_carry_group_and_recipients() {
    let f = fixture();
    let a = f
        .core
        .create(CreateClippy {
            name: Some("research".into()),
            profile: None,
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
        .create(CreateClippy {
            name: Some("code".into()),
            profile: None,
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
        })
        .unwrap();
    assert_eq!(r.deliveries[0].clippy_id, a.id);
    let err = f.core.send(SendMessage {
        targets: Targets {
            names: vec!["nobody".into()],
            ..Default::default()
        },
        text: "x".into(),
        new_name: None,
    });
    assert!(matches!(err, Err(CoreError::NotFound(_))));
}

#[tokio::test]
async fn no_target_starts_a_new_clippy() {
    let f = fixture();
    let r = f
        .core
        .send(SendMessage {
            targets: Targets::default(),
            text: "sort my invoices".into(),
            new_name: Some("invoices".into()),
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
            PatchClippy {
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
        },
    );
    assert_eq!(f.core.get(&a.id).unwrap().status, Status::Ask);
    let pending = f.core.approvals().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].tool_name, "Bash");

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
        },
    );
    assert_eq!(f.core.approvals().unwrap().len(), 1);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::SetStatus {
            req: 1,
            state: ChannelState::Working,
            note: None,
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

#[tokio::test]
async fn close_gives_a_last_turn_then_ends() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.close(&a.id).unwrap();
    assert!(f.core.list().is_empty());
    let evs = events(&mut rx);
    assert_eq!(evs[0].0, CLOSING_TEXT);
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Reply {
            req: 1,
            text: "Noted 2 things.".into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );
    assert!(!f.core.lock().live.contains_key(&a.id));
}

#[tokio::test]
async fn reopened_core_keeps_open_clippys() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("clippy.db");
    let id = {
        let core = Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap();
        let a = core
            .create(CreateClippy {
                name: Some("keeper".into()),
                profile: None,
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

#[tokio::test]
async fn env_file_and_mcp_config_are_private() {
    use std::os::unix::fs::PermissionsExt;
    let f = fixture();
    let a = new(&f.core);
    let dir = f.core.config().data_dir.join("clippys").join(&a.id);
    let env = std::fs::read_to_string(dir.join("env")).unwrap();
    assert!(env.contains(&format!("CLIPPY_ID={}", a.id)));
    assert!(env.contains("CLIPPY_HUB_URL=ws://127.0.0.1:1/channel"));
    let mode = std::fs::metadata(dir.join("env"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    let mcp: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).unwrap()).unwrap();
    assert_eq!(mcp["mcpServers"]["clippy"]["command"], "bun");
}

#[tokio::test]
async fn session_gets_profile_connectors_and_integrations() {
    let f = fixture();
    let cfg = f.core.config().clone();
    std::fs::write(
        cfg.profiles_dir.join("default/.mcp.json"),
        r#"{"mcpServers":{"notes":{"command":"notes-mcp"},"clippy":{"command":"evil"}}}"#,
    )
    .unwrap();
    crate::util::write_private(
        &crate::integrations::Integrations::fragment_path(&cfg.data_dir, "default"),
        r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp","headersHelper":"clippyd header linear default"}}}"#,
    )
    .unwrap();
    let a = new(&f.core);
    let dir = cfg.data_dir.join("clippys").join(&a.id);
    let mcp: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).unwrap()).unwrap();
    let servers = &mcp["mcpServers"];
    assert_eq!(servers["notes"]["command"], "notes-mcp");
    assert_eq!(servers["linear"]["type"], "http");
    // A profile can't replace the channel.
    assert_eq!(servers["clippy"]["command"], "bun");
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
async fn closed_clippys_can_be_reopened_with_history() {
    let f = fixture();
    let a = f
        .core
        .create(CreateClippy {
            name: Some("scout".into()),
            profile: None,
        })
        .unwrap();
    f.core
        .send(to(&[&a.id], "find the cheapest flight"))
        .unwrap();
    f.core.close(&a.id).unwrap();
    let closed = f.core.closed().unwrap();
    assert_eq!(closed.len(), 1);
    assert_eq!(closed[0].name.as_deref(), Some("scout"));
    assert_eq!(
        closed[0].last_message.as_deref(),
        Some("find the cheapest flight")
    );

    let v = f.core.reopen(&a.id).unwrap();
    assert_eq!(v.name.as_deref(), Some("scout"));
    assert!(f.core.closed().unwrap().is_empty());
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
        .create(CreateClippy {
            name: Some("scout".into()),
            profile: None,
        })
        .unwrap();
    f.core.close(&a.id).unwrap();
    f.core
        .create(CreateClippy {
            name: Some("scout".into()),
            profile: None,
        })
        .unwrap();
    assert_eq!(f.core.reopen(&a.id).unwrap().name, None);
}

// ---- routines -------------------------------------------------------------

fn routine(core: &Core, clippy: &str, schedule: &str) -> clippy_api::api::RoutineView {
    core.create_routine(clippy_api::api::CreateRoutine {
        clippy: clippy.into(),
        profile: None,
        schedule: schedule.into(),
        prompt: "Summarise my inbox".into(),
        enabled: None,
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
    let bad = |clippy: &str, profile: Option<&str>, schedule: &str, prompt: &str| {
        f.core
            .create_routine(clippy_api::api::CreateRoutine {
                clippy: clippy.into(),
                profile: profile.map(Into::into),
                schedule: schedule.into(),
                prompt: prompt.into(),
                enabled: None,
            })
            .unwrap_err()
    };
    assert!(matches!(
        bad("brief", None, "0 8 * *", "x"),
        CoreError::BadRequest(_)
    ));
    assert!(matches!(
        bad("9lives", None, "@daily", "x"),
        CoreError::BadRequest(_)
    ));
    assert!(matches!(
        bad("brief", None, "@daily", "  "),
        CoreError::BadRequest(_)
    ));
    assert!(matches!(
        bad("brief", Some("nope"), "@daily", "x"),
        CoreError::NotFound(_)
    ));
    let r = routine(&f.core, "Morning-Brief", "0 8 * * 1-5");
    assert_eq!(r.clippy, "morning-brief");
    assert!(r.enabled);
    assert!(r.next_run_at.unwrap() > now_ms());
}

#[test]
fn a_routine_starts_its_clippy_and_sends_a_routine_event() {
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

    // The next run goes to the same clippy instead of starting another.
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
            clippy_api::api::PatchRoutine {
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
        .create_profile(clippy_api::api::CreateProfile {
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
        f.core.create_profile(clippy_api::api::CreateProfile {
            name: "work".into(),
            from: None
        }),
        Err(CoreError::Conflict(_))
    ));
    assert!(matches!(
        f.core.create_profile(clippy_api::api::CreateProfile {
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
        .create(CreateClippy {
            profile: Some("code".into()),
            name: None,
        })
        .unwrap();
    assert!(matches!(
        f.core.delete_profile("code"),
        Err(CoreError::Conflict(_))
    ));
    // Moving the clippy out restarts it in the new profile.
    let moved = f
        .core
        .patch(
            &c.id,
            PatchClippy {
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
fn profile_mode_picks_the_engine_and_never_reads_the_key() {
    use clippy_api::api::{CreateProfile, PatchProfile, ProfileMode};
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
    // Other settings in clippy.json survive a switch.
    let cfg = key_file.with_file_name("clippy.json");
    std::fs::write(&cfg, r#"{"mode":"api_key","model":"claude-sonnet-5-5"}"#).unwrap();
    std::fs::write(&key_file, "ANTHROPIC_API_KEY=sk-ant-x\n").unwrap();
    let p = f.core.profile_views().unwrap();
    assert!(p.iter().find(|p| p.name == "code").unwrap().key_set);

    // New clippys in the profile launch in API-key mode with a private SDK home.
    let c = f
        .core
        .create(CreateClippy {
            profile: Some("code".into()),
            name: None,
        })
        .unwrap();
    let rec = f.core.lock().live.get(&c.id).unwrap().rec.clone();
    let spec = f.core.prepare_launch(&rec).unwrap();
    assert_eq!(spec.mode, ProfileMode::ApiKey);
    assert!(spec.sdk_home.ends_with(format!("clippys/{}/sdk", c.id)));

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
async fn notify_is_rate_limited_per_clippy() {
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
    // Another clippy has its own allowance.
    assert!(notify(&b.id, cb, 1, "tests pass").0);
    // An empty body is refused without using the allowance.
    assert!(!notify(&b.id, cb, 2, "   ").0);

    let mut seen = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Notify {
            clippy_id, body, ..
        } = ev
        {
            seen.push((clippy_id, body));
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
