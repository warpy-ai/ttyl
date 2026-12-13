//! The router chat (#574), with a stub quick call.
#![cfg_attr(not(unix), allow(dead_code, unused_imports))]

use super::crew_queue::{queued, taken_by, team_on};
use super::router::{answering, routed_fixture};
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
        }
    );
    // Prose around the object is fine; no object at all is the reply.
    assert_eq!(parse("sure {\"reply\": \"hi\"} ok").reply, "hi");
    let plain = parse("It is on review.");
    assert_eq!(plain.reply, "It is on review.");
    assert_eq!(plain.dropped, 0);
    assert!(plain.tasks.is_empty());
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
    assert!(q["system"].as_str().unwrap().contains("never edit code"));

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
        prompt.contains("Router: On it."),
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
    for (crew, shown) in [("claimed", "running"), ("completed", "done")] {
        set(crew);
        f.core.flush_router_chat();
        match rx.try_recv() {
            Ok(StreamEvent::RouterChat { message, .. }) => {
                assert_eq!(message.id, task.id);
                assert_eq!(message.state.as_deref(), Some(shown));
            }
            other => panic!("{other:?}"),
        }
        assert!(rx.try_recv().is_err());
    }

    // A crew event on its run becomes a status or handoff note; one on
    // another run does not.
    let run = task.run.clone().unwrap();
    {
        let inner = f.core.lock();
        crate::core::crew_events::record(
            &inner.db,
            1,
            "task_ended",
            None,
            Some(&run),
            "task t1 (review) failed: nope",
        );
        crate::core::crew_events::record(
            &inner.db,
            1,
            "task_ended",
            None,
            Some("r_other"),
            "task t2 failed",
        );
    }
    f.core.flush_router_chat();
    match rx.try_recv() {
        Ok(StreamEvent::RouterChat { message, .. }) => {
            assert_eq!(message.kind, Status);
            assert_eq!(message.run.as_deref(), Some(run.as_str()));
            assert!(message.text.contains("failed: nope"));
        }
        other => panic!("{other:?}"),
    }
    assert!(rx.try_recv().is_err());
    assert_eq!(f.core.router_chat(1).unwrap().messages.len(), 4);
}
