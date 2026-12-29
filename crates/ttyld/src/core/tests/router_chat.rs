//! The router chat (#574), with a stub quick call.
#![cfg_attr(not(unix), allow(dead_code, unused_imports))]

use super::crew_queue::{queued, taken_by, team_on};
use super::router::{answering, asked, routed_fixture, script};
use super::*;
use crate::core::router_chat::{parse, Answer};

fn say(task: &str) -> String {
    serde_json::json!({
        "reply": "On it.",
        "tasks": [{ "task": task }]
    })
    .to_string()
}

#[test]
fn an_answer_is_a_reply_and_up_to_three_tasks() {
    let a = parse(
        r#"{"reply": " Queued. ", "tasks": [{"task": "a"}, "b", {"task": ""}, {"task": "c"}, {"task": "d"}]}"#,
    );
    assert_eq!(
        a,
        Answer {
            reply: "Queued.".into(),
            tasks: vec!["a".into(), "b".into(), "c".into()],
            dropped: 1,
            consults: Vec::new(),
            bounds: None,
            refs: Vec::new(),
            route: None,
            acts: Default::default(),
            code: None,
        }
    );
    // Prose around the object is fine; no object at all is the reply.
    assert_eq!(parse("sure {\"reply\": \"hi\"} ok").reply, "hi");
    let plain = parse("It is on review.");
    assert_eq!(plain.reply, "It is on review.");
    assert_eq!(plain.dropped, 0);
    let c = parse(
        r##"{"consult": [{"mate": "#2", "question": "why sqlite?"}, {"mate": "", "question": "x"}, {"mate": "pm", "question": "a"}, {"mate": "eng", "question": "b"}]}"##,
    );
    // No reply is fine when it asks the mates; at most two, none half-empty.
    assert_eq!(
        c.consults,
        [
            ("#2".into(), "why sqlite?".into()),
            ("pm".into(), "a".into())
        ]
    );
    assert!(c.reply.is_empty());
    assert!(plain.tasks.is_empty());
    // The one change it kept for itself, as an object or a bare string.
    let own = parse(r#"{"code": {"work": " add the flag "}}"#);
    assert_eq!(own.code.as_deref(), Some("add the flag"));
    assert!(own.reply.is_empty());
    assert_eq!(
        parse(r#"{"reply": "mine", "code": "add the flag"}"#)
            .code
            .as_deref(),
        Some("add the flag")
    );
    assert_eq!(
        parse(r#"{"reply": "mine", "code": {"work": " "}}"#).code,
        None
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_chat_needs_a_crew_and_something_to_say() {
    let f = routed_fixture();
    answering(&f, &say("x"));
    assert!(matches!(
        f.core.router_say(1, "build it").await,
        Err(CoreError::Conflict(_))
    ));
    team_on(&f);
    assert!(matches!(
        f.core.router_say(1, "   ").await,
        Err(CoreError::BadRequest(_))
    ));
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());
}

/// The phone drops its connection when it goes to the background. The
/// Captain still answers, and the answer is there when the phone is back.
#[cfg(unix)]
#[tokio::test]
async fn an_answer_lands_after_the_client_that_asked_is_gone() {
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;

    let f = routed_fixture();
    team_on(&f);
    answering(&f, r#"{"reply": "Still here.", "tasks": []}"#);
    script(
        &f,
        "cat > question.json; echo called >> calls; sleep 0.4; cat answer.json",
    );
    let mut ask = Box::pin(
        crate::api::router(f.core.clone()).oneshot(
            Request::post("/v1/workspaces/1/router/chat")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"text": "are you there?"}"#))
                .unwrap(),
        ),
    );
    let called = async {
        while super::router::calls(&f) == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    };
    tokio::select! {
        done = &mut ask => panic!("answered before the client left: {done:?}"),
        () = called => {}
    }
    drop(ask);

    let mut said = Vec::new();
    for _ in 0..300 {
        said = f.core.router_chat(1).unwrap().messages;
        if said.len() == 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let texts: Vec<_> = said.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(texts, ["are you there?", "Still here."]);
}

#[cfg(unix)]
#[tokio::test]
async fn an_ask_becomes_a_task_in_the_first_stage_and_a_question_queues_nothing() {
    let f = routed_fixture();
    team_on(&f);
    answering(&f, &say("Add a --json flag to `ttyl crew debug`"));
    let chat = f
        .core
        .router_say(1, "can we get json out of crew debug?")
        .await
        .unwrap();
    let roles: Vec<_> = chat.messages.iter().map(|m| m.role.as_str()).collect();
    // The reply, then one `task` message for the task it queued.
    assert_eq!(roles, ["owner", "router", "router"]);
    let reply = &chat.messages[1];
    assert_eq!(reply.text, "On it.");
    assert_eq!(reply.tasks.len(), 1);
    assert_eq!(reply.tasks[0].stage, "triage");
    // No pm mate is open here, so it waits in the stage's queue.
    assert_eq!(queued(&f), ["Add a --json flag to `ttyl crew debug`"]);
    {
        let inner = f.core.lock();
        let (state, from): (String, String) = inner
            .db
            .query_row(
                "SELECT state, from_label FROM crew_tasks WHERE id = ?1",
                [&reply.tasks[0].id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((state.as_str(), from.as_str()), ("ready", "Router"));
    }
    // The call carried the map, the task list and the owner's words, and
    // ran no mate's worker.
    let q: serde_json::Value = serde_json::from_slice(
        &std::fs::read(f.core.config().data_dir.join("quick/question.json")).unwrap(),
    )
    .unwrap();
    let prompt = q["prompt"].as_str().unwrap();
    assert!(prompt.contains("New work enters `triage`"), "{prompt}");
    assert!(prompt.contains("can we get json out of crew debug?"));
    assert!(q["system"]
        .as_str()
        .unwrap()
        .contains("you read and edit nothing while you answer"));

    // A question: no task, and the chat remembers both turns.
    answering(&f, r#"{"reply": "Task is waiting for a pm.", "tasks": []}"#);
    let chat = f.core.router_chat(1).unwrap();
    assert_eq!(chat.messages.len(), 3);
    let chat = f
        .core
        .router_say(1, "where is the json task?")
        .await
        .unwrap();
    assert_eq!(chat.messages.len(), 5);
    assert_eq!(queued(&f).len(), 1);
    let q: serde_json::Value = serde_json::from_slice(
        &std::fs::read(f.core.config().data_dir.join("quick/question.json")).unwrap(),
    )
    .unwrap();
    let prompt = q["prompt"].as_str().unwrap();
    assert!(
        prompt.contains("Add a --json flag"),
        "lists the task: {prompt}"
    );
    assert!(
        prompt.contains("Captain: On it."),
        "quotes the chat: {prompt}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_free_pm_gets_the_router_task_as_a_new_run() {
    let f = routed_fixture();
    team_on(&f);
    let pm = named(&f.core, "pm", None);
    answering(&f, &say("write the spec for crew feed"));
    let chat = f.core.router_say(1, "spec the crew feed").await.unwrap();
    assert!(queued(&f).is_empty());
    assert_eq!(
        taken_by(&f, "write the spec for crew feed"),
        Some(pm.id.clone())
    );
    let run = &chat.messages[1].tasks[0].run;
    let from: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT from_label FROM handoffs WHERE run = ?1",
            [run],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(from, "Router");
}

#[cfg(unix)]
#[tokio::test]
async fn delegated_conversation_streams_and_survives_daemon_restart() {
    use super::crew_queue::said;
    use super::router::routed_fixture_with_db;
    use axum::{body, http::Request};
    use tower::ServiceExt;
    use ttyl_api::api::{RouterChatMessage, RouterMessageKind, RouterRef};

    async fn history(core: &Arc<Core>, project: u32) -> Vec<RouterChatMessage> {
        let response = crate::api::router(core.clone())
            .oneshot(
                Request::get(format!("/v1/workspaces/{project}/router/chat"))
                    .body(body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(response.status().is_success());
        serde_json::from_slice::<ttyl_api::api::RouterChat>(
            &body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap()
        .messages
    }

    let f = routed_fixture_with_db(|dir| crate::db::open(&dir.join("history.sqlite")).unwrap());
    team_on(&f);
    let lead = named(&f.core, "lead", None);
    let worker = named(&f.core, "eng", None);
    f.core.save_crew_map_raw(
        1,
        "stages:\n  triage:\n    role: lead\n    to:\n      - stage: build\n  build:\n    role: eng\n    to:\n      - stage: end\n",
    ).unwrap();
    f.core
        .wait_started(&lead.id, std::time::Duration::from_secs(2));
    f.core
        .wait_started(&worker.id, std::time::Duration::from_secs(2));
    let (lead_conn, mut incoming) = connect(&f.core, &lead.id);
    answering(&f, &say("Inspect delegated work"));
    let chat = f.core.router_say(1, "Inspect it").await.unwrap();
    let run = chat.messages[2].run.as_deref().unwrap();
    let lead_turn = events(&mut incoming)
        .into_iter()
        .find(|(_, meta)| meta.run.as_deref() == Some(run))
        .unwrap()
        .1;

    let mut stream = f.core.event_sender().subscribe();
    let submit = |mate: &str, conn, frame| {
        let ack = f.core.channel_frame(mate, conn, frame);
        assert!(
            matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
            "{ack:?}"
        );
    };
    let progress = ChannelFrame::SetStatus {
        req: 1,
        state: ChannelState::Working,
        note: Some("checking the spec".into()),
        emoji: None,
    };
    submit(&lead.id, lead_conn, progress.clone());
    f.core.channel_closed(&lead.id, lead_conn);
    let (lead_conn, _) = connect(&f.core, &lead.id);
    submit(&lead.id, lead_conn, progress);

    // The lead replies on both sides of the real handoff. Its tool reply
    // afterward omits the message ID, as MCP replies commonly do.
    reply_to(
        &f.core,
        &lead.id,
        lead_conn,
        &lead_turn.msg_id,
        "I reviewed the spec.\nHere are the criteria.",
    );
    said(&f, &lead.id, lead_conn, "build", "Check the criteria");
    reply(
        &f.core,
        &lead.id,
        lead_conn,
        "Engineering has the checklist.",
    );

    let (worker_conn, mut incoming) = connect(&f.core, &worker.id);
    let worker_turn = events(&mut incoming)
        .into_iter()
        .find(|(_, meta)| meta.run.as_deref() == Some(run))
        .unwrap()
        .1;
    let activity = |req, done| ChannelFrame::Activity {
        req,
        turn: worker_turn.msg_id.clone(),
        entries: vec![],
        updates: vec![],
        draft: None,
        plan: None,
        done,
        queued_at: None,
    };
    submit(&worker.id, worker_conn, activity(2, false));
    let path = f
        .core
        .artifact_folder(&worker.id, 1)
        .unwrap()
        .join("evidence.md");
    let old_folder = f.core.artifact_folder(&worker.id, 2).unwrap();
    std::fs::write(old_folder.join("other-workspace.md"), "other workspace").unwrap();
    std::fs::write(&path, "first version").unwrap();
    let publish = ChannelFrame::Artifact {
        req: 3,
        path: path.to_str().unwrap().into(),
        title: Some("Criteria evidence".into()),
        data_b64: base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            "first version",
        ),
    };
    submit(&worker.id, worker_conn, publish.clone());
    submit(&worker.id, worker_conn, publish);
    std::fs::write(&path, "revised version").unwrap();
    submit(&worker.id, worker_conn, activity(4, true));
    reply_to(
        &f.core,
        &worker.id,
        worker_conn,
        &worker_turn.msg_id,
        "The revised evidence covers both criteria.",
    );
    submit(
        &worker.id,
        worker_conn,
        ChannelFrame::Complete {
            req: 5,
            epoch: worker_turn
                .epoch
                .as_deref()
                .map(str::parse)
                .transpose()
                .unwrap(),
            note: Some("criteria accepted".into()),
            outcome: None,
        },
    );
    f.core.flush_router_chat();

    f.core
        .send(to(&[&worker.id], "Unrelated box chat"))
        .unwrap();
    assert!(events(&mut incoming)
        .iter()
        .any(|(text, _)| text == "Unrelated box chat"));
    reply(&f.core, &worker.id, worker_conn, "Private box reply");

    let visible = history(&f.core, 1).await;
    let authored: Vec<_> = visible
        .iter()
        .filter(|m| m.role == "mate")
        .cloned()
        .collect();
    assert_eq!(
        authored.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(),
        [
            "Working: checking the spec",
            "I reviewed the spec.\nHere are the criteria.",
            "Engineering has the checklist.",
            "Criteria evidence",
            "Criteria evidence",
            "The revised evidence covers both criteria.",
        ],
    );
    assert_eq!(authored[0].kind, RouterMessageKind::Status);
    assert_eq!(authored[0].state.as_deref(), Some("progress"));
    for (i, m) in authored.iter().enumerate() {
        let mate = if i < 3 { &lead } else { &worker };
        assert_eq!(m.mate_id.as_deref(), Some(mate.id.as_str()));
        assert_eq!(
            m.from_label.as_deref(),
            Some(f.core.lock().live[&mate.id].label().as_str())
        );
        assert_eq!(m.run.as_deref(), Some(run));
    }
    let [RouterRef::Artifact {
        id,
        title,
        version: Some(1),
        source: Some(source),
    }] = authored[3].refs.as_slice()
    else {
        panic!("missing published ref: {:?}", authored[3].refs);
    };
    assert_eq!(source, "evidence.md");
    assert_eq!(
        &authored[4].refs,
        &[RouterRef::Artifact {
            id: id.clone(),
            title: title.clone(),
            version: Some(2),
            source: Some(source.clone()),
        }]
    );
    assert!(visible.iter().any(|m| m.kind == RouterMessageKind::Status
        && m.state.as_deref() == Some("done")
        && m.text.ends_with("criteria accepted")));
    assert!(history(&f.core, 2).await.is_empty());

    let streamed: Vec<_> = std::iter::from_fn(|| stream.try_recv().ok())
        .filter_map(|ev| match ev {
            StreamEvent::RouterChat {
                workspace: 1,
                message,
            } if message.role == "mate" => Some(message),
            _ => None,
        })
        .collect();
    assert_eq!(streamed, authored);

    let config = f.core.config().clone();
    let db = f._dir.path().join("history.sqlite");
    let Fixture { core, _dir } = f;
    drop(core);
    let restarted = Core::new(
        config,
        Arc::new(ManualEngine),
        crate::db::open(&db).unwrap(),
    )
    .unwrap();
    let mut reconnected = restarted.event_sender().subscribe();
    restarted.flush_router_chat();
    assert!(!std::iter::from_fn(|| reconnected.try_recv().ok())
        .any(|ev| matches!(ev, StreamEvent::RouterChat { .. })));
    assert_eq!(history(&restarted, 1).await, visible);
}

#[tokio::test]
async fn a_failed_call_says_so_and_queues_nothing() {
    let f = routed_fixture();
    team_on(&f);
    let chat = f.core.router_say(1, "do a thing").await.unwrap();
    assert_eq!(chat.messages.len(), 2);
    assert!(chat.messages[1].text.contains("Nothing was queued"));
    assert!(queued(&f).is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn tasks_past_the_cap_are_said_in_the_reply() {
    let f = routed_fixture();
    team_on(&f);
    answering(
        &f,
        r#"{"reply": "Queued.", "tasks": [{"task":"a"},{"task":"b"},{"task":"c"},{"task":"d"}]}"#,
    );
    let chat = f.core.router_say(1, "do four things").await.unwrap();
    assert_eq!(queued(&f).len(), 3);
    assert!(chat.messages[1].text.contains("Only queued 3 of 4"));
}

#[cfg(unix)]
#[tokio::test]
async fn messages_are_typed_and_the_stream_follows_a_tasks_state_and_its_run() {
    use ttyl_api::api::{RouterMessageKind::*, StreamEvent};
    let f = routed_fixture();
    team_on(&f);
    let mut rx = f.core.event_sender().subscribe();
    answering(&f, &say("write the spec"));
    let chat = f.core.router_say(1, "spec it").await.unwrap();
    let kinds: Vec<_> = chat.messages.iter().map(|m| m.kind).collect();
    assert_eq!(kinds, [Text, Text, Task]);
    let task = &chat.messages[2];
    assert_eq!(task.text, "write the spec");
    assert_eq!(task.state.as_deref(), Some("ready"));
    assert_eq!(
        task.run.as_deref(),
        Some(chat.messages[1].tasks[0].run.as_str())
    );

    // A task message carries what the crew knows: since when, its mate and needs.
    assert!(task.since.is_some());
    assert_eq!((task.mate_id.clone(), task.needs.clone()), (None, vec![]));
    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_tasks SET needs = ?2 WHERE id = ?1",
            params![task.tasks[0].id, format!("[\"{}\"]", task.tasks[0].id)],
        )
        .unwrap();
    let again = f.core.router_chat(1).unwrap().messages.remove(2);
    assert_eq!(again.needs, vec![task.run.clone().unwrap()]);
    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_tasks SET needs = '[]' WHERE id = ?1",
            [&task.tasks[0].id],
        )
        .unwrap();

    let mut sent = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        if let StreamEvent::RouterChat { workspace, message } = ev {
            assert_eq!(workspace, 1);
            sent.push((message.id, message.kind, message.state));
        }
    }
    let ids: Vec<_> = chat.messages.iter().map(|m| m.id.clone()).collect();
    assert_eq!(
        sent.iter().map(|s| s.0.clone()).collect::<Vec<_>>(),
        ids,
        "each message once, oldest first"
    );

    // The crew task moves: the same message goes out again with its new state.
    let set = |state: &str| {
        f.core
            .lock()
            .db
            .execute(
                "UPDATE crew_tasks SET state = ?2 WHERE id = ?1",
                params![task.tasks[0].id, state],
            )
            .unwrap();
    };
    f.core.flush_router_chat();
    assert!(rx.try_recv().is_err(), "nothing changed, nothing sent");
    let run = task.run.clone().unwrap();
    let next = |rx: &mut tokio::sync::broadcast::Receiver<StreamEvent>| match rx.try_recv() {
        Ok(StreamEvent::RouterChat { message, .. }) => message,
        other => panic!("{other:?}"),
    };
    set("claimed");
    f.core.flush_router_chat();
    let m = next(&mut rx);
    assert_eq!(
        (m.id.as_str(), m.state.as_deref()),
        (task.id.as_str(), Some("running"))
    );
    assert!(rx.try_recv().is_err());

    // Crew bookkeeping only refreshes the delegation row (same id, new
    // mate). Events of another run do nothing.
    {
        let inner = f.core.lock();
        let rec = |kind: &str, mate: Option<&str>, run: &str, detail: &str| {
            crate::core::crew_events::record(&inner.db, 1, kind, mate, Some(run), detail)
        };
        rec("handoff", Some("m_eng"), &run, "to stage review, task t2");
        rec(
            "guard_failed",
            None,
            &run,
            "to stage review: pr_open failed: no PR",
        );
        rec("task_ended", None, &run, "task t1 (review) failed: nope");
        rec("task_ended", None, "r_other", "task t2 failed");
    }
    f.core.flush_router_chat();
    let m = next(&mut rx);
    assert_eq!(m.id, task.id, "the delegation row goes out again");
    assert!(rx.try_recv().is_err(), "and nothing else was posted");
    assert_eq!(f.core.router_chat(1).unwrap().messages.len(), 3);

    // The run ends: the row turns done and exactly one finish note follows,
    // with what the last worker finished with.
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, ended_at, reason, from_id, from_label, task,
                handed_at)
             VALUES ('c1', 1, ?1, 'review', 'review', 'm', 'completed', 1, 0, 0, 0, 5,
                     'merged #611', 'f', 'f', 'x', 0)",
            [&run],
        )
        .unwrap();
    set("completed");
    f.core.flush_router_chat();
    let m = next(&mut rx);
    assert_eq!(
        (m.id.as_str(), m.state.as_deref()),
        (task.id.as_str(), Some("done"))
    );
    let note = next(&mut rx);
    assert_eq!((note.kind, note.state.as_deref()), (Status, Some("done")));
    assert_eq!(note.run.as_deref(), Some(run.as_str()));
    assert_eq!(note.text, "write the spec: merged #611");
    for _ in 0..2 {
        f.core.flush_router_chat();
    }
    assert!(rx.try_recv().is_err(), "the finish note is posted once");
    assert_eq!(f.core.router_chat(1).unwrap().messages.len(), 4);
}

#[cfg(unix)]
#[tokio::test]
async fn a_mates_question_with_options_is_relayed_and_the_answer_goes_back_to_it() {
    use ttyl_api::api::RouterMessageKind::Ask;
    let f = routed_fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    let (conn, _rx) = connect(&f.core, &eng.id);
    answering(&f, &say("write the spec"));
    let chat = f.core.router_say(1, "spec it").await.unwrap();
    let run = chat.messages[2].run.clone().unwrap();
    let ask = |text: &str, options: Vec<String>, req| {
        f.core.channel_frame(
            &eng.id,
            conn,
            ChannelFrame::Reply {
                req,
                text: text.into(),
                msg_id: None,
                options,
                speak: None,
            },
        );
    };

    // No claim on the router's run: the question stays in the mate's box.
    ask("Which db?", vec!["sqlite".into(), "postgres".into()], 1);
    assert_eq!(f.core.router_chat(1).unwrap().messages.len(), 3);

    // The mate holds a claim on that run: options make it an ask line.
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
             VALUES ('c1', 1, ?1, 'spec', 'eng', ?2, 'claimed', 1, 0, 0, 0, 'f', 'f', 'x', 0)",
            params![run, eng.id],
        )
        .unwrap();
    ask("No options here", vec![], 2);
    assert_eq!(f.core.router_chat(1).unwrap().messages.len(), 3);
    ask("Which db?", vec!["sqlite".into(), "postgres".into()], 3);
    let mut rx = f.core.event_sender().subscribe();
    f.core.flush_router_chat();
    let chat = f.core.router_chat(1).unwrap();
    let a = chat.messages.last().unwrap().clone();
    assert_eq!(a.kind, Ask);
    assert_eq!(a.text, "Which db?");
    assert_eq!(a.options, ["sqlite", "postgres"]);
    assert_eq!(a.mate_id.as_deref(), Some(eng.id.as_str()));
    assert_eq!(a.run.as_deref(), Some(run.as_str()));
    assert_eq!(a.state.as_deref(), Some("open"));
    assert!(rx.try_recv().is_ok(), "the ask went out on the stream");

    // The owner answers: the mate gets it, the line closes, and it can't be
    // answered twice.
    assert!(f.core.answer_ask(1, &a.id, "  ").is_err());
    let done = f.core.answer_ask(1, &a.id, "sqlite").unwrap();
    assert_eq!(
        (done.state.as_str(), done.mate_id.as_str()),
        ("answered", eng.id.as_str())
    );
    let again = f.core.router_chat(1).unwrap().messages.pop().unwrap();
    assert_eq!(again.id, a.id);
    assert_eq!(
        (again.state.as_deref(), again.answer.as_deref()),
        (Some("answered"), Some("sqlite"))
    );
    let got: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT text FROM messages WHERE mate_id = ?1 AND role = 'user' ORDER BY seq DESC LIMIT 1",
            [&eng.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(got, "sqlite");
    assert!(matches!(
        f.core.answer_ask(1, &a.id, "again"),
        Err(CoreError::Conflict(_))
    ));
    assert!(matches!(
        f.core.answer_ask(1, "rc_nope", "x"),
        Err(CoreError::NotFound(_))
    ));
}

/// Answers the router's first call with `first`, then every later call
/// (a mate's consult, the router's second call) from `answer.N`.
#[cfg(unix)]
pub(super) fn sequence(f: &Fixture, answers: &[&str]) {
    let dir = f.core.config().data_dir.join("quick");
    for (i, a) in answers.iter().enumerate() {
        let line = serde_json::json!({ "text": a }).to_string();
        std::fs::write(dir.join(format!("answer.{}", i + 1)), format!("{line}\n")).unwrap();
    }
    script(
        f,
        "cat > question.$$.json; echo called >> calls; n=$(wc -l < calls | tr -d ' '); \
         cp question.$$.json question.$n.json; rm question.$$.json; cat answer.$n",
    );
}

/// A crew task of `run` the router didn't queue.
fn other_task(f: &Fixture, id: &str, run: &str, state: &str, ended: Option<i64>) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id, from_label,
                task, handed_at, created_at, ended_at)
             VALUES (?1, 1, ?2, 'review', 'review', ?3, 'm', 'pm', 'Review the feed PR\nmore', 0, ?4, ?5)",
            params![id, run, state, ended.unwrap_or(1), ended],
        )
        .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn a_memory_hit_posts_a_recall_chip_naming_the_mate() {
    let f = routed_fixture();
    team_on(&f);
    let pm = named(&f.core, "pm", None);
    let dir = f
        .core
        .cfg
        .memory_dir
        .join("mates")
        .join(&pm.id)
        .join("memory");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("feed.md"),
        "Feed scoring is deterministic: a model score costs a call per event.\n",
    )
    .unwrap();
    answering(&f, r#"{"reply": "Per pm: deterministic.", "tasks": []}"#);
    let chat = f
        .core
        .router_say(1, "why is the feed deterministic?")
        .await
        .unwrap();
    let chip = chat
        .messages
        .iter()
        .find(|m| m.kind == ttyl_api::api::RouterMessageKind::Recall)
        .expect("a recall chip");
    assert_eq!(chip.role, "router");
    assert_eq!(chip.text, "why is the feed deterministic?");
    assert_eq!(
        chip.to_label.as_deref(),
        Some(format!("#{} pm", pm.number).as_str())
    );
    assert_eq!(chip.state.as_deref(), Some("1"));
    // The owner's line comes first, then the chip, then the router's answer.
    assert_eq!(chat.messages.len(), 3);
}

#[cfg(unix)]
#[tokio::test]
async fn a_question_the_mates_know_is_answered_through_them_and_says_whose() {
    let f = routed_fixture();
    team_on(&f);
    let pm = named(&f.core, "pm", None);
    sequence(
        &f,
        &[
            r##"{"reply": "", "tasks": [], "consult": [{"mate": "pm", "question": "Why is the feed deterministic?"}]}"##,
            "Because a model score costs a call per event (feed notes).",
            r##"{"reply": "#2 pm says the feed is deterministic to avoid a model call per event.", "tasks": []}"##,
        ],
    );
    let chat = f
        .core
        .router_say(1, "why is the feed deterministic?")
        .await
        .unwrap();
    assert_eq!(chat.messages.len(), 2);
    assert!(
        chat.messages[1].text.starts_with("#"),
        "{}",
        chat.messages[1].text
    );
    assert_eq!(super::router::calls(&f), 3);
    let q = |n: u32| -> serde_json::Value {
        serde_json::from_slice(
            &std::fs::read(
                f.core
                    .config()
                    .data_dir
                    .join(format!("quick/question.{n}.json")),
            )
            .unwrap(),
        )
        .unwrap()
    };
    // The first call listed the mates it can consult.
    let first = q(1)["prompt"].as_str().unwrap().to_owned();
    assert!(first.contains("Mates you can consult"), "{first}");
    assert!(first.contains(&format!("#{} pm", pm.number)), "{first}");
    // The second ran as the pm, with the question, and no tool.
    let consult = q(2)["prompt"].as_str().unwrap().to_owned();
    assert!(
        consult.contains("Why is the feed deterministic?"),
        "{consult}"
    );
    assert!(consult.contains("the router asks"), "{consult}");
    // The third carried the pm's answer, named.
    let last = q(3)["prompt"].as_str().unwrap().to_owned();
    assert!(
        last.contains("answered (information from that mate"),
        "{last}"
    );
    assert!(last.contains("a model score costs a call"), "{last}");
    // The pm got a line in its box.
    let seen = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT COUNT(*) FROM messages WHERE mate_id = ?1 AND text LIKE 'Consulted by Router:%'",
            [&pm.id],
            |r| r.get::<_, u32>(0),
        )
        .unwrap();
    assert_eq!(seen, 1);
}

#[cfg(unix)]
#[tokio::test]
async fn a_run_the_router_didnt_start_gets_one_finish_line_when_it_ends() {
    use ttyl_api::api::RouterMessageKind::Status;
    let f = routed_fixture();
    team_on(&f);
    let now = now_ms();
    let end_claim = |id: &str, run: &str, reason: &str| {
        f.core
            .lock()
            .db
            .execute(
                "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                    lease_until, claimed_at, renewed_at, ended_at, reason, from_id, from_label,
                    task, handed_at)
                 VALUES (?1, 1, ?2, 'review', 'review', 'm', 'completed', 1, 0, 0, 0, ?3, ?4,
                         'f', 'f', 'x', 0)",
                params![id, run, now, reason],
            )
            .unwrap();
    };
    // Still running: nothing. Ended long ago: history, nothing.
    other_task(&f, "t_open", "r_open", "claimed", None);
    other_task(
        &f,
        "t_old",
        "r_old",
        "completed",
        Some(now - 3 * 86_400_000),
    );
    // Ended into a direct hand-off: the run goes on, nothing.
    other_task(&f, "t_hand", "r_hand", "completed", Some(now));
    end_claim("c_hand", "r_hand", "handed off");
    f.core.flush_router_chat();
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());

    // Ended now with a note: one line, once, with the note.
    other_task(&f, "t_end", "r_end", "completed", Some(now));
    end_claim("c_end", "r_end", "merged #612");
    for _ in 0..3 {
        f.core.flush_router_chat();
    }
    let chat = f.core.router_chat(1).unwrap();
    assert_eq!(chat.messages.len(), 1);
    let m = &chat.messages[0];
    assert_eq!((m.kind, m.state.as_deref()), (Status, Some("done")));
    assert_eq!(m.run.as_deref(), Some("r_end"));
    assert_eq!(m.text, "Review the feed PR: merged #612");

    // A failed run says so.
    other_task(&f, "t_bad", "r_bad", "failed", Some(now));
    f.core.flush_router_chat();
    let chat = f.core.router_chat(1).unwrap();
    assert_eq!(chat.messages.len(), 2);
    assert_eq!(chat.messages[1].state.as_deref(), Some("failed"));
}

#[cfg(unix)]
#[tokio::test]
async fn consulting_a_mate_that_isnt_there_says_so_and_the_router_still_replies() {
    let f = routed_fixture();
    team_on(&f);
    named(&f.core, "pm", None);
    sequence(
        &f,
        &[
            r##"{"consult": [{"mate": "ghost", "question": "anything?"}]}"##,
            r##"{"reply": "Nobody could say."}"##,
        ],
    );
    let chat = f.core.router_say(1, "who knows?").await.unwrap();
    assert_eq!(chat.messages[1].text, "Nobody could say.");
    // No consult call was made: the router's two calls only.
    assert_eq!(super::router::calls(&f), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn a_task_queued_before_a_consult_is_not_queued_again_by_the_second_reply() {
    let f = routed_fixture();
    team_on(&f);
    named(&f.core, "pm", None);
    sequence(
        &f,
        &[
            r##"{"reply": "", "tasks": [{"task": "write the spec"}], "consult": [{"mate": "pm", "question": "any prior spec?"}]}"##,
            "None yet.",
            r##"{"reply": "pm has no prior spec; queued.", "tasks": [{"task": "write the spec"}]}"##,
        ],
    );
    let chat = f.core.router_say(1, "spec it").await.unwrap();
    let rows: u32 = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT COUNT(*) FROM crew_tasks WHERE task = 'write the spec'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(rows, 1);
    assert_eq!(chat.messages[1].tasks.len(), 1);
    let last: serde_json::Value = serde_json::from_slice(
        &std::fs::read(f.core.config().data_dir.join("quick/question.3.json")).unwrap(),
    )
    .unwrap();
    assert!(last["prompt"].as_str().unwrap().contains("already queued"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_question_from_a_run_the_router_didnt_start_still_reaches_the_owner() {
    use ttyl_api::api::RouterMessageKind::Ask;
    let f = routed_fixture();
    team_on(&f);
    let eng = named(&f.core, "eng", None);
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
             VALUES ('c1', 1, 'r_pm', 'implement', 'eng', ?1, 'claimed', 1, 9999999999999, 0, 0,
                     'pm', 'pm', 'x', 0)",
            [&eng.id],
        )
        .unwrap();
    let ask = |mate: &str, label: &str| {
        let mut inner = f.core.lock();
        let msg = insert_message(
            &mut inner,
            mate,
            Role::Mate,
            EventKind::Chat,
            "Which db?",
            None,
            None,
            None,
        )
        .unwrap();
        crate::core::router_chat::post_ask(
            &inner.db,
            &msg,
            label,
            &["sqlite".into(), "postgres".into()],
        )
    };
    assert!(ask(&eng.id, "#3 eng"));
    let chat = f.core.router_chat(1).unwrap();
    assert_eq!(chat.messages.len(), 1);
    assert_eq!(chat.messages[0].kind, Ask);
    assert_eq!(chat.messages[0].run.as_deref(), Some("r_pm"));
    // A mate with no claim still asks in its own box.
    let pm = named(&f.core, "pm", None);
    assert!(!ask(&pm.id, "#4 pm"));
}

#[test]
fn a_handoff_back_into_a_stage_the_run_left_posts_one_bounce() {
    use ttyl_api::api::RouterMessageKind::Bounce;
    let f = routed_fixture();
    team_on(&f);
    let inner = f.core.lock();
    let db = &inner.db;
    let claim = |id: &str, state: &str| {
        db.execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                      lease_until, claimed_at, renewed_at, ended_at, from_id,
                                      from_label, task, handed_at)
             VALUES (?1, 1, 'r_bnc', 'review', 'review', 'm', ?2, 0, 0, 0, 0, 0, 'm', 'M',
                     'Fix #77', 0)",
            rusqlite::params![id, state],
        )
        .unwrap();
    };
    let bounces = || -> Vec<_> {
        crate::core::router_chat::messages(db, 1, 50, false)
            .unwrap()
            .into_iter()
            .filter(|m| m.kind == Bounce)
            .collect()
    };
    let note = |detail: &str| {
        crate::core::router_chat::note_event(db, 1, "handoff", None, Some("r_bnc"), detail)
    };
    // First visit: nothing to bounce from. A claim still held is a reassign.
    note("to stage review (#2 review): fix");
    claim("c1", "claimed");
    note("to stage review (#2 review): fix");
    assert!(bounces().is_empty());
    // The visit ended: the next handoff into the stage is the 2nd time.
    db.execute(
        "UPDATE crew_claims SET state = 'completed' WHERE id = 'c1'",
        [],
    )
    .unwrap();
    note("to stage review, queued: fix again\nand the rest");
    let b = bounces();
    assert_eq!(b.len(), 1, "{b:?}");
    assert_eq!(b[0].text, "#77 came back to review · 2nd time");
    // The card's facts: no stage left on the way, its 2nd time in review,
    // no limit in the default map, and the first line the sender said.
    assert_eq!(
        b[0].bounce,
        Some(ttyl_api::api::RouterBounce {
            left: None,
            rounds: 2,
            limit: None,
            note: Some("fix again".into()),
        })
    );
    assert_eq!(b[0].to_label.as_deref(), Some("review"));
    assert_eq!(b[0].run.as_deref(), Some("r_bnc"));
    // With a stage the run left on the way back, the note names it (R3 6).
    db.execute(
        "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                  lease_until, claimed_at, renewed_at, ended_at, from_id,
                                  from_label, task, handed_at)
         VALUES ('c2', 1, 'r_bnc', 'implement', 'eng', 'm', 'completed', 0, 0, 0, 0, 9, 'm', 'M',
                 'Fix #77', 0)",
        [],
    )
    .unwrap();
    note("to stage review, queued: again");
    let b = bounces();
    assert_eq!(b.len(), 2, "{b:?}");
    // implement → review has not happened before, so it is still "came back".
    assert_eq!(b[1].text, "#77 came back to review · 2nd time");
    // The count is of that one move: implement → review, then design → review
    // and implement → review again reads 2 times, not 3.
    let visit = |id: &str, stage: &str, at: i64| {
        db.execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                      lease_until, claimed_at, renewed_at, ended_at, from_id,
                                      from_label, task, handed_at)
             VALUES (?1, 1, 'r_bnc', ?2, 'eng', 'm', 'completed', 0, 0, ?3, 0, ?3, 'm', 'M',
                     'Fix #77', 0)",
            rusqlite::params![id, stage, at],
        )
        .unwrap();
    };
    visit("c3", "review", 20);
    visit("c4", "design", 30);
    visit("c5", "review", 40);
    visit("c6", "implement", 50);
    note("to stage review, queued: once more");
    let b = bounces();
    assert_eq!(b[2].text, "#77 went implement → review 2 times");
    let facts = b[2].bounce.as_ref().unwrap();
    assert_eq!(
        (facts.left.as_deref(), facts.rounds),
        (Some("implement"), 2)
    );
    // The mate it keeps coming back to: the latest claim in review.
    assert_eq!(b[2].mate_id.as_deref(), Some("m"));
    // The owner pauses it, then resumes it: the open cards say so, and an
    // ended one stays as it is.
    crate::core::router_chat::settle_bounces(db, "r_bnc", "held", None);
    assert!(bounces().iter().all(|m| m.state.as_deref() == Some("held")));
    crate::core::router_chat::settle_bounces(db, "r_bnc", "resumed", None);
    assert!(bounces()
        .iter()
        .all(|m| m.state.as_deref() == Some("resumed")));
    crate::core::router_chat::settle_bounces(db, "r_bnc", "reassigned", Some("#4 eng"));
    assert!(bounces()
        .iter()
        .all(|m| m.state.as_deref() == Some("resumed")));
}

#[test]
fn a_bounce_does_not_count_the_claim_the_senders_handoff_just_made() {
    use ttyl_api::api::RouterMessageKind::Bounce;
    let f = routed_fixture();
    team_on(&f);
    let inner = f.core.lock();
    let db = &inner.db;
    // implement → review → implement, then the sender (`snd`) hands it to
    // review and a free mate takes it at once: that claim is not a 3rd visit.
    let visit = |id: &str, stage: &str, state: &str, at: i64, from: &str| {
        db.execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                      lease_until, claimed_at, renewed_at, ended_at, from_id,
                                      from_label, task, handed_at)
             VALUES (?1, 1, 'r_bnc', ?2, 'eng', 'm', ?3, 0, 0, ?4, 0, ?4, ?5, 'M',
                     'Fix #77', 0)",
            rusqlite::params![id, stage, state, at, from],
        )
        .unwrap();
    };
    visit("c1", "implement", "completed", 10, "m");
    visit("c2", "review", "completed", 20, "m");
    visit("c3", "implement", "completed", 30, "m");
    visit("c4", "review", "claimed", 40, "snd");
    crate::core::router_chat::note_event(
        db,
        1,
        "handoff",
        Some("snd"),
        Some("r_bnc"),
        "to stage review (#2 review): again",
    );
    let b: Vec<_> = crate::core::router_chat::messages(db, 1, 50, false)
        .unwrap()
        .into_iter()
        .filter(|m| m.kind == Bounce)
        .collect();
    assert_eq!(b.len(), 1, "{b:?}");
    assert_eq!(b[0].text, "#77 went implement → review 2 times");
}

#[test]
fn a_bounce_note_names_the_limit_the_crew_map_sets() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::db::open(&dir.path().join("ttyl.db")).unwrap();
    // No map: the default one sets no limit.
    assert_eq!(
        crate::core::router_chat::bounce_limit(&db, 1, "review"),
        None
    );
    std::fs::create_dir_all(dir.path().join("crew")).unwrap();
    std::fs::write(
        dir.path().join("crew/1.yml"),
        "stages:\n  implement:\n    role: eng\n    in: i\n    out: o\n    to:\n      - stage: review\n        bounces: 2\n      - stage: end\n  review:\n    role: review\n    to:\n      - stage: implement\n        when: changes are needed\n      - stage: end\n",
    )
    .unwrap();
    assert_eq!(
        crate::core::router_chat::bounce_limit(&db, 1, "review"),
        Some(2)
    );
    assert_eq!(
        crate::core::router_chat::bounce_limit(&db, 1, "implement"),
        None
    );
    // In memory there is no folder to read a map from.
    let mem = crate::db::open_memory().unwrap();
    assert_eq!(
        crate::core::router_chat::bounce_limit(&mem, 1, "review"),
        None
    );
}

// Attachments in the router chat (#914).

#[cfg(unix)]
fn attach(paths: &[&std::path::Path]) -> Vec<AttachIn> {
    paths
        .iter()
        .map(|p| AttachIn {
            path: p.display().to_string(),
        })
        .collect()
}

#[cfg(unix)]
#[tokio::test]
async fn a_say_of_files_alone_is_stored_with_them_and_the_router_is_told() {
    let f = routed_fixture();
    team_on(&f);
    let dir = tempfile::tempdir().unwrap();
    let spec = dir.path().join("spec.md");
    std::fs::write(&spec, "# spec").unwrap();
    let shot = dir.path().join("shot.png");
    std::fs::write(&shot, [0u8; 8]).unwrap();
    answering(&f, &say("read the attached spec"));
    let chat = f
        .core
        .router_say_with(1, "", &attach(&[&spec, &shot, dir.path()]), &[])
        .await
        .unwrap();
    let owner = &chat.messages[0];
    assert_eq!(owner.role, "owner");
    assert_eq!(owner.text, "");
    let got: Vec<_> = owner
        .attachments
        .iter()
        .map(|a| (a.name.as_str(), a.kind, a.size))
        .collect();
    assert_eq!(
        got,
        [
            ("spec.md", AttachmentKind::File, 6),
            ("shot.png", AttachmentKind::Image, 8),
            (
                dir.path().file_name().unwrap().to_str().unwrap(),
                AttachmentKind::Folder,
                0
            ),
        ]
    );
    // The line comes back from the store the same, and only the owner's has any.
    let again = f.core.router_chat(1).unwrap();
    assert_eq!(again.messages[0].attachments, owner.attachments);
    assert!(again.messages[1..].iter().all(|m| m.attachments.is_empty()));
    // The router's prompt lists them by name, kind and path.
    let (_, prompt, _) = asked(&f);
    assert!(prompt.contains(&format!("- spec.md (file): {}", spec.display())));
    assert!(prompt.contains(&format!("- shot.png (image): {}", shot.display())));
    assert!(prompt.contains("(folder)"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_task_from_a_say_with_files_delivers_them_to_the_mate_that_takes_it() {
    let f = routed_fixture();
    team_on(&f);
    let dir = tempfile::tempdir().unwrap();
    let spec = dir.path().join("spec.md");
    std::fs::write(&spec, "# spec").unwrap();
    // No pm yet: the task waits in the queue with its files.
    answering(&f, &say("write the spec for the attached notes"));
    let chat = f
        .core
        .router_say_with(1, "spec these", &attach(&[&spec]), &[])
        .await
        .unwrap();
    assert_eq!(queued(&f).len(), 1);
    assert_eq!(chat.messages[0].attachments.len(), 1);
    let pm = named(&f.core, "pm", None);
    f.core.drain_queues();
    assert_eq!(
        taken_by(&f, "write the spec for the attached notes"),
        Some(pm.id.clone())
    );
    let got = f.core.messages(&pm.id, None, 50).unwrap();
    let handoff = got
        .iter()
        .find(|m| m.run.is_some() && m.role == Role::User)
        .expect("the task reached the mate");
    assert_eq!(handoff.attachments.len(), 1);
    assert_eq!(handoff.attachments[0].path, spec.display().to_string());
    assert!(handoff
        .text
        .contains(&format!("- {} (file)", spec.display())));
}

#[cfg(unix)]
#[tokio::test]
async fn a_task_from_a_say_without_files_delivers_none() {
    let f = routed_fixture();
    team_on(&f);
    let pm = named(&f.core, "pm", None);
    answering(&f, &say("write the spec"));
    f.core.router_say(1, "spec it").await.unwrap();
    let got = f.core.messages(&pm.id, None, 50).unwrap();
    let handoff = got
        .iter()
        .find(|m| m.run.is_some() && m.role == Role::User)
        .unwrap();
    assert!(handoff.attachments.is_empty());
    assert!(!handoff.text.contains("Attached:"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_bad_path_is_refused_and_nothing_is_stored_or_asked() {
    let f = routed_fixture();
    team_on(&f);
    answering(&f, &say("x"));
    for bad in ["relative/spec.md", "/no/such/file-914"] {
        let r = f
            .core
            .router_say_with(
                1,
                "look at this",
                &[AttachIn {
                    path: bad.to_owned(),
                }],
                &[],
            )
            .await;
        assert!(matches!(r, Err(CoreError::BadRequest(_))), "{bad}");
    }
    // Nothing to say and nothing attached is still refused.
    assert!(matches!(
        f.core.router_say_with(1, " ", &[], &[]).await,
        Err(CoreError::BadRequest(_))
    ));
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());
    assert!(queued(&f).is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn an_artifact_goes_with_a_say_by_id_and_reaches_the_mate_as_its_file() {
    let f = routed_fixture();
    team_on(&f);
    let maker = named(&f.core, "eng", None);
    let (plan, _) = f
        .core
        .publish_artifact(
            &maker.id,
            std::path::Path::new("/work/launch.md"),
            b"# Launch",
            Some("Launch plan"),
        )
        .unwrap();
    // No pm yet: the task waits in the queue with the artifact.
    answering(&f, &say("check the launch plan"));
    let chat = f
        .core
        .router_say_with(
            1,
            "",
            &[],
            &[ttyl_api::api::RouterArtifactIn::Latest(plan.clone())],
        )
        .await
        .unwrap();
    let a = &chat.messages[0].attachments;
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].name, "Launch plan");
    assert_eq!(a[0].artifact.as_deref(), Some(plan.as_str()));
    assert_eq!(a[0].kind, AttachmentKind::File);
    assert_eq!(std::fs::read(&a[0].path).unwrap(), b"# Launch");
    // The store gives the line back with its artifact.
    assert_eq!(f.core.router_chat(1).unwrap().messages[0].attachments, *a);
    let (_, prompt, _) = asked(&f);
    assert!(prompt.contains(&format!(
        "- Launch plan (artifact, id: {plan}, version: 1, source: launch.md, published by #{} eng): {}",
        maker.number, a[0].path
    )));
    let pm = named(&f.core, "pm", None);
    f.core.drain_queues();
    let handoff = f
        .core
        .messages(&pm.id, None, 50)
        .unwrap()
        .into_iter()
        .find(|m| m.run.is_some() && m.role == Role::User)
        .expect("the task reached the mate");
    assert_eq!(handoff.attachments, *a);
    assert!(handoff
        .text
        .contains(&format!("- {} (artifact “Launch plan”)", a[0].path)));
}

#[cfg(unix)]
#[tokio::test]
async fn the_captain_receives_the_chosen_artifact_version_and_exact_url() {
    use ttyl_api::api::RouterArtifactIn;
    let f = routed_fixture();
    team_on(&f);
    let maker = named(&f.core, "eng", None);
    let designer = named(&f.core, "design", None);
    let publish = |mate_id: &str, source, bytes: &[u8]| {
        f.core
            .publish_artifact(
                mate_id,
                std::path::Path::new(source),
                bytes,
                Some("Launch plan"),
            )
            .unwrap()
            .0
    };
    let other = publish(&designer.id, "/work/production.md", b"alternate");
    let id = publish(&maker.id, "/work/production.md", b"first");
    publish(&maker.id, "/work/production.md", b"selected");
    publish(&maker.id, "/work/production.md", b"newer");
    let msg = "Check this against https://example.com/launch?type=release&ref=a%2Bb#ready";
    let input: ttyl_api::api::RouterChatSay = serde_json::from_value(serde_json::json!({
        "text": msg, "artifacts": [{"id": id, "version": 2}]
    }))
    .unwrap();

    // A reference outside this workspace is rejected before recording a line.
    assert!(matches!(
        f.core.router_say_with(2, msg, &[], &input.artifacts).await,
        Err(CoreError::BadRequest(_))
    ));
    assert!(f.core.router_chat(2).unwrap().messages.is_empty());
    assert!(matches!(
        f.core
            .router_say_with(
                1,
                msg,
                &[],
                &[RouterArtifactIn::Pinned {
                    id: id.clone(),
                    version: 99
                }]
            )
            .await,
        Err(CoreError::BadRequest(_))
    ));
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());

    answering(&f, r#"{"reply":"I received the launch context."}"#);
    let chat = f
        .core
        .router_say_with(1, &input.text, &input.attachments, &input.artifacts)
        .await
        .unwrap();
    let owner = &chat.messages[0];
    assert_eq!(owner.text, msg);
    let [a] = owner.attachments.as_slice() else {
        panic!("expected exactly one artifact")
    };
    assert_eq!(a.artifact.as_deref(), Some(id.as_str()));
    assert_eq!(a.artifact_version, Some(2));
    assert_eq!(a.artifact_source.as_deref(), Some("production.md"));
    assert_eq!(std::fs::read(&a.path).unwrap(), b"selected");
    let (_, prompt, _) = asked(&f);
    assert!(prompt.contains(msg));
    assert!(prompt.contains(&format!(
        "id: {id}, version: 2, source: production.md, published by #{} eng",
        maker.number
    )));
    assert!(!prompt.contains(&other));
}

#[cfg(unix)]
#[tokio::test]
async fn an_unknown_artifact_is_refused_and_nothing_is_stored() {
    let f = routed_fixture();
    team_on(&f);
    answering(&f, &say("x"));
    let r = f
        .core
        .router_say_with(
            1,
            "look",
            &[],
            &[ttyl_api::api::RouterArtifactIn::Latest("nope".to_owned())],
        )
        .await;
    assert!(matches!(r, Err(CoreError::BadRequest(_))));
    assert!(f.core.router_chat(1).unwrap().messages.is_empty());
}

#[test]
fn the_say_body_takes_attachments_and_text_is_optional() {
    let s: ttyl_api::api::RouterChatSay =
        serde_json::from_str(r#"{"attachments":[{"path":"/tmp/a.md"}]}"#).unwrap();
    assert_eq!(s.text, "");
    assert_eq!(s.attachments[0].path, "/tmp/a.md");
    let s: ttyl_api::api::RouterChatSay = serde_json::from_str(r#"{"text":"hi"}"#).unwrap();
    assert!(s.attachments.is_empty());
    assert!(s.artifacts.is_empty());
    let s: ttyl_api::api::RouterChatSay = serde_json::from_str(r#"{"artifacts":["a_1"]}"#).unwrap();
    assert_eq!(
        s.artifacts,
        [ttyl_api::api::RouterArtifactIn::Latest("a_1".into())]
    );
}

/// The router consults pm, whose call (the second) hangs until it is
/// stopped, keeping its pid in `consult.pid`; the router's calls answer.
#[cfg(unix)]
fn hanging_consult(f: &Fixture) {
    let dir = f.core.config().data_dir.join("quick");
    let answers = [
        r##"{"reply": "", "tasks": [], "consult": [{"mate": "pm", "question": "How long does the phone keep queued writes?"}]}"##,
        "",
        r##"{"reply": "pm didn't answer, so I can't say.", "tasks": []}"##,
    ];
    for (i, a) in answers.iter().enumerate() {
        let line = serde_json::json!({ "text": a }).to_string();
        std::fs::write(dir.join(format!("answer.{}", i + 1)), format!("{line}\n")).unwrap();
    }
    script(
        f,
        "cat > question.$$.json; echo called >> calls; n=$(wc -l < calls | tr -d ' '); \
         cp question.$$.json question.$n.json; rm question.$$.json; \
         if [ $n = 2 ]; then echo $$ > consult.pid; sleep 30; fi; cat answer.$n",
    );
}

/// The router's consult in flight in workspace 1, once it is.
#[cfg(unix)]
async fn live_consult(f: &Fixture) -> ttyl_api::api::LiveTalk {
    for _ in 0..200 {
        let live = {
            let inner = f.core.lock();
            Core::talking(&inner, 1)
                .into_iter()
                .find(|t| t.from_id == "router" && t.ended_at.is_none())
        };
        let pid = f.core.config().data_dir.join("quick/consult.pid");
        if let (Some(t), true) = (live, pid.exists()) {
            return t;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("the router never consulted");
}

#[cfg(unix)]
#[tokio::test]
async fn stopping_a_consult_ends_its_call_and_the_router_goes_on_without_it() {
    let f = routed_fixture();
    team_on(&f);
    let pm = named(&f.core, "pm", None);
    hanging_consult(&f);
    let core = f.core.clone();
    let say = tokio::spawn(async move {
        core.router_say_turn(
            1,
            "how long are writes kept?",
            &[],
            &[],
            Some("desktop-turn"),
        )
        .await
    });
    let talk = live_consult(&f).await;
    assert_eq!(talk.client_turn.as_deref(), Some("desktop-turn"));
    let pid = std::fs::read_to_string(f.core.config().data_dir.join("quick/consult.pid"))
        .unwrap()
        .trim()
        .to_owned();

    let done = f.core.cancel_router_consult(1, &talk.id).unwrap();
    assert!(done.stopped);
    let chat = tokio::time::timeout(std::time::Duration::from_secs(10), say)
        .await
        .expect("the router went on")
        .unwrap()
        .unwrap();

    let reply = chat
        .messages
        .iter()
        .find(|line| Some(&line.id) == chat.reply_id.as_ref());
    assert_eq!(reply.unwrap().text, "pm didn't answer, so I can't say.");

    // The asked mate's call is gone, with the process it ran.
    let alive = || {
        std::process::Command::new("kill")
            .args(["-0", &pid])
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    for _ in 0..100 {
        if !alive() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(!alive(), "the consult's worker still runs");
    // The router's second call heard no answer, and said so.
    let last: serde_json::Value = serde_json::from_slice(
        &std::fs::read(f.core.config().data_dir.join("quick/question.3.json")).unwrap(),
    )
    .unwrap();
    let last = last["prompt"].as_str().unwrap();
    assert!(
        last.contains("no answer (the owner stopped asking)"),
        "{last}"
    );
    assert!(!last.contains("answered (information"), "{last}");
    // Owner, the stop line, the router's reply.
    let texts: Vec<_> = chat.messages.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(
        texts,
        [
            "how long are writes kept?",
            &format!("You stopped asking #{} pm", pm.number),
            "pm didn't answer, so I can't say.",
        ]
    );
    let line = &chat.messages[1];
    assert_eq!(line.kind, ttyl_api::api::RouterMessageKind::Status);
    assert_eq!(line.state.as_deref(), Some("stopped"));
    assert_eq!(
        line.to_label.as_deref(),
        Some(format!("#{} pm", pm.number).as_str())
    );
    // The talk ended, not ok, and nothing is in flight.
    let talks = Core::talking(&f.core.lock(), 1);
    let ended = talks.iter().find(|t| t.id == talk.id).unwrap();
    assert!(ended.ended_at.is_some());
    assert_eq!(ended.ok, Some(false));
    assert!(talks.iter().all(|t| t.ended_at.is_some()));
    assert!(f.core.lock().consult_stops.is_empty());
    // pm got no "Consulted by Router" line: it never answered.
    let seen = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT COUNT(*) FROM messages WHERE mate_id = ?1 AND text LIKE 'Consulted by Router:%'",
            [&pm.id],
            |r| r.get::<_, u32>(0),
        )
        .unwrap();
    assert_eq!(seen, 0);

    // A second stop does nothing.
    assert!(!f.core.cancel_router_consult(1, &talk.id).unwrap().stopped);
    assert_eq!(f.core.router_chat(1).unwrap().messages.len(), 3);
}

#[cfg(unix)]
#[tokio::test]
async fn a_stop_from_another_project_or_for_no_consult_does_nothing() {
    let f = routed_fixture();
    team_on(&f);
    named(&f.core, "pm", None);
    hanging_consult(&f);
    let core = f.core.clone();
    let say = tokio::spawn(async move { core.router_say(1, "how long are writes kept?").await });
    let talk = live_consult(&f).await;

    assert!(!f.core.cancel_router_consult(2, &talk.id).unwrap().stopped);
    assert!(!f.core.cancel_router_consult(1, "lt_nope").unwrap().stopped);
    let open = Core::talking(&f.core.lock(), 1);
    assert!(open.iter().any(|t| t.id == talk.id && t.ended_at.is_none()));

    assert!(f.core.cancel_router_consult(1, &talk.id).unwrap().stopped);
    say.await.unwrap().unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn a_stop_after_the_answer_came_does_nothing() {
    let f = routed_fixture();
    team_on(&f);
    named(&f.core, "pm", None);
    sequence(
        &f,
        &[
            r##"{"reply": "", "tasks": [], "consult": [{"mate": "pm", "question": "Why is the feed deterministic?"}]}"##,
            "Because a model score costs a call per event.",
            r##"{"reply": "pm says: a model call per event.", "tasks": []}"##,
        ],
    );
    let chat = f
        .core
        .router_say(1, "why is the feed deterministic?")
        .await
        .unwrap();
    let talk = Core::talking(&f.core.lock(), 1)
        .into_iter()
        .find(|t| t.from_id == "router")
        .expect("the consult's talk");
    assert_eq!(talk.ok, Some(true));

    assert!(!f.core.cancel_router_consult(1, &talk.id).unwrap().stopped);
    let after = f.core.router_chat(1).unwrap();
    assert_eq!(after.messages, chat.messages);
    let again = Core::talking(&f.core.lock(), 1)
        .into_iter()
        .find(|t| t.id == talk.id)
        .unwrap();
    assert_eq!(again.ok, Some(true));
}

// Reply chips (I5): what a Captain reply points at.

#[test]
fn a_reply_names_up_to_three_attachments_once_each() {
    let a = parse(
        r#"{"reply": "x", "refs": [{"file": "crash.log", "line": 214}, "shot.png", {"file": "crash.log"}, {"file": "a", "line": 0}, {"file": ""}, "b", "c"]}"#,
    );
    assert_eq!(
        a.refs,
        [
            ("crash.log".to_owned(), Some(214)),
            ("shot.png".to_owned(), None),
            ("a".to_owned(), None),
        ]
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_reply_points_at_the_mate_that_took_its_task_and_the_file_it_names() {
    use ttyl_api::api::{RouterRef, StreamEvent};
    let f = routed_fixture();
    team_on(&f);
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("crash.log");
    std::fs::write(&log, "boot\nsocket reopened\n").unwrap();
    let shot = dir.path().join("wake.png");
    std::fs::write(&shot, [0u8; 8]).unwrap();
    let mut rx = f.core.event_sender().subscribe();
    answering(
        &f,
        &serde_json::json!({
            "reply": "The log shows the socket reopening before the keychain unlocks. I gave it to pm.",
            "tasks": [{ "task": "Find why the socket reopens before the keychain unlocks" }],
            // One it was sent, one it wasn't: only the first is a chip.
            "refs": [{ "file": "crash.log", "line": 214 }, { "file": "secrets.txt" }]
        })
        .to_string(),
    );
    let chat = f
        .core
        .router_say_with(
            1,
            "Why does the app crash on wake?",
            &attach(&[&shot, &log]),
            &[],
        )
        .await
        .unwrap();
    let (owner, reply) = (&chat.messages[0], &chat.messages[1]);
    let file = RouterRef::File {
        name: "crash.log".into(),
        path: log.display().to_string(),
        message: owner.id.clone(),
        index: 1,
        line: Some(214),
    };
    // No pm is open yet: the task waits, and the reply names only the file.
    assert_eq!(reply.refs, std::slice::from_ref(&file));
    assert!(chat.messages[2..].iter().all(|m| m.refs.is_empty()));
    // The chip opens the file the say sent, as a message's attachment does.
    let (name, path) = f.core.message_attachment(&owner.id, 1).unwrap();
    assert_eq!((name.as_str(), path), ("crash.log", log.clone()));
    assert!(f.core.message_attachment(&reply.id, 0).is_err());

    // A pm takes it: the reply goes out again, its mate first.
    let pm = named(&f.core, "pm", None);
    f.core.drain_queues();
    f.core.flush_router_chat();
    let mate = RouterRef::Mate {
        id: pm.id.clone(),
        name: "pm".into(),
    };
    let mut again = None;
    while let Ok(ev) = rx.try_recv() {
        if let StreamEvent::RouterChat { message, .. } = ev {
            if message.id == reply.id && message.refs.len() == 2 {
                again = Some(message);
            }
        }
    }
    assert_eq!(
        again.expect("the reply went out again").refs,
        [mate.clone(), file.clone()]
    );
    assert_eq!(
        f.core.router_chat(1).unwrap().messages[1].refs,
        [mate.clone(), file.clone()]
    );

    // The run moving on to another mate keeps the chip on the one it went to.
    let other = named(&f.core, "eng", None);
    let run = reply.tasks[0].run.clone();
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                          lease_until, claimed_at, renewed_at, from_id,
                                          from_label, task, handed_at)
                 VALUES ('c_next', 1, ?1, 'build', 'eng', ?2, 'claimed', 1, ?3, ?3, ?3, ?4,
                         'pm', 'build it', ?3)",
                params![run, other.id, now_ms() + 1_000, pm.id],
            )
            .unwrap();
    }
    assert_eq!(
        f.core.router_chat(1).unwrap().messages[1].refs,
        [mate, file]
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_captain_runs_on_the_picked_model_on_its_first_turn_and_its_follow_up() {
    let f = routed_fixture();
    team_on(&f);
    // The panel sends the agent's own id under its agent.
    f.core
        .set_router(ttyl_api::api::PatchRouter {
            pick: Some(Some(ttyl_api::api::RouterPick {
                agent: "codex".into(),
                model: Some("gpt-6.2-sol".into()),
            })),
            ..Default::default()
        })
        .unwrap();
    answering(&f, &say("first task"));
    f.core.router_say(1, "do the first thing").await.unwrap();
    assert_eq!(asked(&f).2, "codex/gpt-6.2-sol");
    // A follow-up in the same chat runs on it too, and so does a change of pick.
    answering(&f, &say("second task"));
    f.core.router_say(1, "and then this").await.unwrap();
    assert_eq!(asked(&f).2, "codex/gpt-6.2-sol");
    f.core
        .set_router(ttyl_api::api::PatchRouter {
            pick: Some(Some(ttyl_api::api::RouterPick {
                agent: "codex".into(),
                model: Some("codex/gpt-6.2-astra".into()),
            })),
            ..Default::default()
        })
        .unwrap();
    answering(&f, &say("third task"));
    f.core.router_say(1, "one more").await.unwrap();
    assert_eq!(asked(&f).2, "codex/gpt-6.2-astra");
}

#[cfg(unix)]
#[tokio::test]
async fn router_holds_the_owner_message_and_replays_it_once_after_access_changes() {
    use ttyl_api::api::{PatchRouter, RouterPick};

    let f = routed_fixture();
    team_on(&f);
    answering(&f, &say("finish the blocked task"));
    f.core
        .set_router(PatchRouter {
            pick: Some(Some(RouterPick {
                agent: "codex".into(),
                model: Some("test-model".into()),
            })),
            ..Default::default()
        })
        .unwrap();
    let generation = f.core.agents().generation("codex");
    f.core.agents().deny_model(generation, "codex/test-model");
    let held = f.core.router_say(1, "keep my task").await.unwrap();
    assert_eq!(held.messages.len(), 1);
    assert_eq!(held.messages[0].state.as_deref(), Some("model_held"));
    assert_eq!(
        f.core.router().pick.unwrap().model.as_deref(),
        Some("codex/test-model")
    );
    assert!(queued(&f).is_empty());

    f.core.agents().connection_changed("codex", false);
    for _ in 0..100 {
        f.core.resume_router_says();
        if !queued(&f).is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(queued(&f), ["finish the blocked task"]);
    let chat = f.core.router_chat(1).unwrap();
    assert_eq!(chat.messages[0].id, held.messages[0].id);
    assert!(chat.messages[0].state.is_none());
    assert_eq!(
        chat.messages.iter().filter(|m| m.role == "owner").count(),
        1
    );
}

// ---- the Captain's own choice: code it, or hand it on -------------------

/// `routed_fixture` with workspace 1 on the crew, a repository to code in,
/// and a model picked, which is every condition the Captain needs before it
/// is told it has a coding session at all.
#[cfg(unix)]
pub(super) fn coding_fixture(dir: &Path) -> Fixture {
    let repo = super::captain_coding::init_repo(dir, "repo");
    let f = routed_fixture();
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                dirs: Some(vec![repo.to_string_lossy().into_owned()]),
                crew: Some(true),
                worktrees: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    team_on(&f);
    super::captain_coding::pick(&f.core, "claude", "sonnet");
    f
}

#[cfg(unix)]
#[tokio::test]
async fn the_captain_opens_its_own_coding_turn_from_a_chat_answer() {
    let dir = tempfile::tempdir().unwrap();
    let f = coding_fixture(dir.path());
    answering(
        &f,
        r#"{"reply": "Small enough: I'll do it myself.", "code": {"work": "Add a --json flag to `ttyl crew debug`"}}"#,
    );
    let chat = f
        .core
        .router_say(1, "can we get json out of crew debug?")
        .await
        .unwrap();
    // The owner pressed nothing: the Captain was told it has a coding
    // session and chose it over the crew.
    let (rules, _, _) = asked(&f);
    assert!(rules.contains("your own coding session"), "{rules}");
    assert!(
        chat.messages
            .iter()
            .any(|m| m.text == "Small enough: I'll do it myself."),
        "{:?}",
        chat.messages.iter().map(|m| &m.text).collect::<Vec<_>>()
    );
    assert!(queued(&f).is_empty());

    // The reply came back without waiting for the worktree; the card joins
    // the chat once the worker has one.
    let card = coding_card(&f.core, 1).await;
    assert_eq!(card.state.as_deref(), Some("running"));
    let turn = card.coding_turn.unwrap();
    let mate = card.mate_id.unwrap();
    // One owner line, the one they typed. A turn the Captain decided on
    // doesn't repeat its own words back as if the owner had said them.
    let chat = f.core.router_chat(1).unwrap();
    let owners: Vec<&str> = chat
        .messages
        .iter()
        .filter(|m| m.role == "owner")
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(owners, ["can we get json out of crew debug?"]);

    // The work the Captain wrote, not the owner's words, reached the worker.
    let (conn, mut rx) = connect(&f.core, &mate);
    assert!(events(&mut rx)
        .iter()
        .any(|(text, meta)| text.contains("Add a --json flag") && meta.msg_id == turn));
    super::captain_coding::activity(&f.core, &mate, conn, &turn, true);
    super::captain_coding::reply(&f.core, &mate, conn, &turn, "Flag added, tests pass.");
    assert_eq!(
        super::captain_coding::last_turn(&f.core, 1).text,
        "Flag added, tests pass."
    );

    // Asked about it later, the Captain reads its own work and its result.
    answering(&f, r#"{"reply": "Yes: the flag is in."}"#);
    f.core
        .router_say(1, "did we finish everything?")
        .await
        .unwrap();
    let (_, prompt, _) = asked(&f);
    assert!(
        prompt.contains(
            "ago: Add a --json flag to `ttyl crew debug`\n  Result: Flag added, tests pass."
        ),
        "{prompt}"
    );
    assert!(prompt.contains("- done, started"), "{prompt}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_captain_on_any_agent_codes_itself() {
    for (agent, model) in [("codex", "codex/gpt-6.2-sol"), ("gemini", "gemini/auto")] {
        let dir = tempfile::tempdir().unwrap();
        let f = coding_fixture(dir.path());
        super::captain_coding::pick(&f.core, agent, model);
        answering(
            &f,
            r#"{"reply": "Mine.", "code": {"work": "Add a --json flag to `ttyl crew debug`"}}"#,
        );
        f.core.router_say(1, "add a --json flag").await.unwrap();
        let (rules, _, _) = asked(&f);
        assert!(
            rules.contains("your own coding session"),
            "{agent}: {rules}"
        );
        assert!(queued(&f).is_empty());
        let card = coding_card(&f.core, 1).await;
        let mate = f.core.get(&card.mate_id.unwrap()).unwrap();
        assert_eq!(mate.model.as_deref(), Some(model));
    }
}

/// Its own turn can't start after the reply went out: the crew gets the work
/// and the owner is told, not asked.
#[cfg(unix)]
#[tokio::test]
async fn a_coding_turn_that_cannot_start_goes_to_the_crew() {
    let dir = tempfile::tempdir().unwrap();
    let f = coding_fixture(dir.path());
    // Still a folder of the workspace, no longer a repository.
    std::fs::remove_dir_all(dir.path().join("repo/.git")).unwrap();
    let work = "Add a --json flag to `ttyl crew debug`";
    f.core
        .clone()
        .code_from_chat(1, work.into(), Vec::new(), "sonnet".into())
        .await;
    let chat = f.core.router_chat(1).unwrap().messages;
    assert!(chat.iter().all(|m| m.coding_turn.is_none()));
    let said = chat
        .iter()
        .find(|m| m.role == "router" && m.text.starts_with("I couldn't start on that myself"))
        .expect("the reason");
    assert!(
        said.text.ends_with("I queued it for the crew."),
        "{}",
        said.text
    );
    assert_eq!(said.tasks.len(), 1);
    assert_eq!(queued(&f), [work]);
}

#[cfg(unix)]
#[tokio::test]
async fn an_accepted_coding_turn_stays_with_the_captain_after_delivery_fails() {
    let dir = tempfile::tempdir().unwrap();
    let f = coding_fixture(dir.path());
    let work = "Add a --json flag to the debug command";

    // Naming the session happens after the coding card and message have committed,
    // but before the delivery flush.
    f.core
        .lock()
        .db
        .execute_batch(
            "CREATE TEMP TRIGGER fail_coding_delivery BEFORE UPDATE OF title ON sessions
             WHEN EXISTS (SELECT 1 FROM captain_turns WHERE mate_id = NEW.mate_id)
             BEGIN SELECT RAISE(ABORT, 'injected delivery failure'); END;",
        )
        .unwrap();
    f.core
        .clone()
        .code_from_chat(1, work.into(), Vec::new(), "sonnet".into())
        .await;

    let card = super::captain_coding::last_turn(&f.core, 1);
    let mate = card.mate_id.unwrap();
    let turn = card.coding_turn.unwrap();
    {
        let inner = f.core.lock();
        let error = f.core.name_session(&inner, &mate, work).unwrap_err();
        assert!(error.to_string().contains("injected delivery failure"));
        inner
            .db
            .execute_batch("DROP TRIGGER fail_coding_delivery")
            .unwrap();
    }
    assert!(queued(&f).is_empty());
    assert!(f
        .core
        .router_chat(1)
        .unwrap()
        .messages
        .iter()
        .all(|msg| msg.tasks.is_empty()));

    let (conn, mut rx) = connect(&f.core, &mate);
    let delivered: Vec<_> = events(&mut rx)
        .into_iter()
        .filter(|(text, _)| text.contains(work))
        .collect();
    assert_eq!(delivered.len(), 1);
    assert_eq!(delivered[0].1.msg_id, turn);
    f.core.channel_closed(&mate, conn);

    let (_, mut rx) = connect(&f.core, &mate);
    assert!(events(&mut rx).iter().all(|(text, _)| !text.contains(work)));
}

#[cfg(unix)]
#[tokio::test]
async fn a_coding_turn_that_cannot_commit_leaves_only_the_crew_task() {
    let dir = tempfile::tempdir().unwrap();
    let f = coding_fixture(dir.path());
    let work = "Add a --json flag to the debug command";

    f.core
        .lock()
        .db
        .execute_batch(
            "CREATE TEMP TRIGGER fail_coding_card BEFORE INSERT ON captain_turns
             BEGIN SELECT RAISE(ABORT, 'injected card failure'); END;",
        )
        .unwrap();
    f.core
        .clone()
        .code_from_chat(1, work.into(), Vec::new(), "sonnet".into())
        .await;
    assert_eq!(queued(&f), [work]);
    let chat = f.core.router_chat(1).unwrap().messages;
    assert!(chat.iter().all(|msg| msg.coding_turn.is_none()));
    assert!(chat
        .iter()
        .any(|msg| msg.text.contains("injected card failure")));

    let mate: String = f
        .core
        .lock()
        .db
        .query_row("SELECT mate_id FROM captain_coders", [], |row| row.get(0))
        .unwrap();
    let (_, mut rx) = connect(&f.core, &mate);
    assert!(events(&mut rx).iter().all(|(text, _)| !text.contains(work)));
}

/// The Captain's coding card in `workspace`, once its worker has it.
#[cfg(unix)]
pub(super) async fn coding_card(
    core: &Arc<Core>,
    workspace: u32,
) -> ttyl_api::api::RouterChatMessage {
    for _ in 0..200 {
        let card = core
            .router_chat(workspace)
            .unwrap()
            .messages
            .into_iter()
            .rev()
            .find(|line| line.coding_turn.is_some());
        if let Some(card) = card {
            return card;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the Captain never opened its coding turn");
}

#[cfg(unix)]
#[tokio::test]
async fn work_the_captain_cannot_code_goes_to_the_crew_without_asking_the_owner() {
    let f = routed_fixture();
    team_on(&f);
    // No repository here, so there is no coding session to offer.
    answering(
        &f,
        r#"{"reply": "I'll take this one.", "code": {"work": "Add a --json flag to `ttyl crew debug`"}}"#,
    );
    let chat = f
        .core
        .router_say(1, "can we get json out of crew debug?")
        .await
        .unwrap();
    let (rules, _, _) = asked(&f);
    assert!(!rules.contains("your own coding session"), "{rules}");
    let reply = &chat.messages[1];
    assert!(
        reply.text.contains("queued it for the crew"),
        "{}",
        reply.text
    );
    assert_eq!(queued(&f), ["Add a --json flag to `ttyl crew debug`"]);
    assert_eq!(reply.tasks.len(), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn two_mates_that_disagree_get_one_answer_that_names_what_is_still_open() {
    let f = routed_fixture();
    team_on(&f);
    named(&f.core, "pm", None);
    named(&f.core, "eng", None);
    sequence(
        &f,
        &[
            r##"{"reply": "", "consult": [{"mate": "pm", "question": "Does the phone keep queued writes?"}, {"mate": "eng", "question": "Does the phone keep queued writes?"}]}"##,
            "It keeps them for a week; the spec says so.",
            "It drops them on reconnect, as far as I remember.",
            r##"{"reply": "A week, per #2 pm, who points at the spec. #3 eng remembers a drop on reconnect but names nothing; read ios/TtylKit/Sources/TtylKit/Queue.swift to settle it.", "tasks": []}"##,
        ],
    );
    let chat = f
        .core
        .router_say(1, "does the phone keep queued writes?")
        .await
        .unwrap();
    // Both mates were asked the same question, and the owner got one answer.
    assert_eq!(super::router::calls(&f), 4);
    assert_eq!(chat.messages.len(), 2);
    assert!(chat.messages[1].text.starts_with("A week, per #2 pm"));
    // The last call carried both answers and the rules for weighing them.
    let last: serde_json::Value = serde_json::from_slice(
        &std::fs::read(f.core.config().data_dir.join("quick/question.4.json")).unwrap(),
    )
    .unwrap();
    let last = last["prompt"].as_str().unwrap();
    assert!(last.contains("It keeps them for a week"), "{last}");
    assert!(last.contains("drops them on reconnect"), "{last}");
    assert!(
        last.contains("Weigh what came back before you answer"),
        "{last}"
    );
    assert!(last.contains("what would settle it"), "{last}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_second_change_while_the_captain_is_coding_goes_to_the_crew() {
    let dir = tempfile::tempdir().unwrap();
    let f = coding_fixture(dir.path());
    answering(
        &f,
        r#"{"reply": "Mine.", "code": {"work": "Add a --json flag to `ttyl crew debug`"}}"#,
    );
    f.core.router_say(1, "add a --json flag").await.unwrap();
    let card = coding_card(&f.core, 1).await;
    assert_eq!(card.state.as_deref(), Some("running"));
    let mate = card.mate_id.clone().unwrap();
    let (_conn, mut rx) = connect(&f.core, &mate);
    let _ = events(&mut rx);

    // The owner asks for a second change while the first is still running.
    // The Captain has one coding session, so this one is the crew's.
    answering(
        &f,
        r#"{"reply": "Mine too.", "code": {"work": "Add a --yaml flag to `ttyl crew debug`"}}"#,
    );
    let chat = f.core.router_say(1, "and a --yaml flag").await.unwrap();
    let (rules, _, _) = asked(&f);
    assert!(!rules.contains("your own coding session"), "{rules}");
    assert_eq!(queued(&f), ["Add a --yaml flag to `ttyl crew debug`"]);
    let reply = chat
        .messages
        .iter()
        .rev()
        .find(|m| m.role == "router" && m.text.contains("Mine too."))
        .expect("the second reply");
    assert!(reply.text.contains("already coding"), "{}", reply.text);
    assert!(
        reply.text.contains("queued it for the crew"),
        "{}",
        reply.text
    );
    // Still one coding card: the second turn never started.
    assert_eq!(
        f.core
            .router_chat(1)
            .unwrap()
            .messages
            .iter()
            .filter(|m| m.coding_turn.is_some())
            .count(),
        1
    );
}
