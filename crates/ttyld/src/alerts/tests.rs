use super::*;
use serde_json::json;

fn mate(id: &str, name: &str, status: &str, since: i64) -> MateView {
    serde_json::from_value(json!({
        "id": id, "number": 1, "name": name, "profile": "default", "slot": 0,
        "status": status, "status_note": null, "status_emoji": null,
        "suggested_name": null, "unread": 0, "window": null, "workspace": 1,
        "model": null, "effort": null, "permission_mode": "ask",
        "created_at": 0, "status_since": since, "queued": []
    }))
    .unwrap()
}

fn reply(id: &str, mate_id: &str, text: &str, reply_to: Option<&str>) -> MessageView {
    serde_json::from_value(json!({
        "id": id, "mate_id": mate_id, "role": "mate", "text": text,
        "group": null, "recipients": null, "reply_to": reply_to, "options": [],
        "file": null, "created_at": 0
    }))
    .unwrap()
}

fn prompt(id: &str, mate_id: &str, group: Option<&str>) -> MessageView {
    let mut m = reply(id, mate_id, "hi", None);
    m.role = Role::User;
    m.group = group.map(str::to_owned);
    m
}

fn setup(timing: Timing) -> (Arc<Alerter>, broadcast::Receiver<StreamEvent>) {
    let (tx, rx) = broadcast::channel(64);
    let a = Alerter::new(
        tx,
        vec![
            mate("m1", "Pam", "waiting", 0),
            mate("m2", "Jim", "waiting", 0),
        ],
        vec![],
        timing,
    );
    (a, rx)
}

fn alerts(rx: &mut broadcast::Receiver<StreamEvent>) -> Vec<AlertView> {
    let mut v = vec![];
    while let Ok(ev) = rx.try_recv() {
        if let StreamEvent::Alert { alert } = ev {
            v.push(alert);
        }
    }
    v
}

#[tokio::test]
async fn question_error_and_reply() {
    let (a, mut rx) = setup(Timing::default());
    let mut m = mate("m1", "Pam", "ask", 5);
    m.status_note = Some("Which branch?".into());
    a.on_event(&StreamEvent::Mate { mate: m.clone() });
    // Same status again: no second alert.
    a.on_event(&StreamEvent::Mate { mate: m });
    a.on_event(&StreamEvent::Mate {
        mate: mate("m2", "Jim", "error", 6),
    });
    a.on_event(&StreamEvent::Message {
        message: reply("r1", "m1", "\n  Done, pushed.\nmore", None),
    });
    let got = alerts(&mut rx);
    assert_eq!(got.len(), 3);
    assert_eq!(got[0].kind, AlertKind::Question);
    assert_eq!(got[0].title, "Pam has a question");
    assert_eq!(got[0].body, "Which branch?");
    assert_eq!(got[1].kind, AlertKind::Error);
    assert_eq!(got[1].title, "Jim hit a problem");
    assert_eq!(got[2].kind, AlertKind::Reply);
    assert_eq!(got[2].body, "Done, pushed.");
    assert_eq!(got[2].about.as_deref(), Some("r1"));
    assert_ne!(got[0].id, got[1].id);
}

#[tokio::test]
async fn a_wrap_up_answer_is_no_reply_to_alert() {
    let (a, mut rx) = setup(Timing::default());
    let mut answer = reply("r1", "m1", "Fixed the redirect loop.", Some("w1"));
    answer.wrap_up = true;
    a.on_event(&StreamEvent::Message { message: answer });
    assert!(alerts(&mut rx).is_empty());
}

#[tokio::test]
async fn approval_announces_itself_not_the_ask() {
    let (a, mut rx) = setup(Timing::default());
    let approval: ApprovalView = serde_json::from_value(json!({
        "id": "a1", "mate_id": "m1", "tool_name": "Bash", "description": "",
        "input_preview": "git push\n--force", "created_at": 0
    }))
    .unwrap();
    a.on_event(&StreamEvent::Approval { approval });
    a.on_event(&StreamEvent::Mate {
        mate: mate("m1", "Pam", "ask", 1),
    });
    let got = alerts(&mut rx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].kind, AlertKind::Approval);
    assert_eq!(got[0].title, "Pam needs a yes");
    assert_eq!(got[0].body, "Bash: git push");
    assert_eq!(got[0].about.as_deref(), Some("a1"));
}

#[tokio::test]
async fn reminds_once_if_still_asking() {
    let timing = Timing {
        ask_reminder: Duration::from_millis(20),
        group_summary: Duration::from_millis(20),
    };
    let (a, mut rx) = setup(timing);
    a.on_event(&StreamEvent::Mate {
        mate: mate("m1", "Pam", "ask", 7),
    });
    // Jim asks, then answers before the reminder.
    a.on_event(&StreamEvent::Mate {
        mate: mate("m2", "Jim", "ask", 8),
    });
    a.on_event(&StreamEvent::Mate {
        mate: mate("m2", "Jim", "running", 9),
    });
    tokio::time::sleep(Duration::from_millis(80)).await;
    let got = alerts(&mut rx);
    let reminders: Vec<_> = got
        .iter()
        .filter(|a| a.kind == AlertKind::Reminder)
        .collect();
    assert_eq!(reminders.len(), 1);
    assert_eq!(reminders[0].title, "Pam is still waiting");
}

#[tokio::test]
async fn one_summary_per_group() {
    let timing = Timing {
        ask_reminder: Duration::from_secs(60),
        group_summary: Duration::from_millis(20),
    };
    let (a, mut rx) = setup(timing);
    a.on_event(&StreamEvent::Message {
        message: prompt("p1", "m1", Some("g1")),
    });
    a.on_event(&StreamEvent::Message {
        message: prompt("p2", "m2", Some("g1")),
    });
    a.on_event(&StreamEvent::Message {
        message: reply("r1", "m1", "yo", Some("p1")),
    });
    a.on_event(&StreamEvent::Passed {
        mate_id: "m2".into(),
        msg_id: "p2".into(),
    });
    assert!(alerts(&mut rx).is_empty());
    tokio::time::sleep(Duration::from_millis(80)).await;
    let got = alerts(&mut rx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].kind, AlertKind::Group);
    assert_eq!(got[0].body, "1 replied, 1 passed");
}

#[tokio::test]
async fn routine_reply_reads_ready() {
    let (a, mut rx) = setup(Timing::default());
    let mut p = prompt("p1", "m1", None);
    p.routine = Some("rt1".into());
    a.on_event(&StreamEvent::Message { message: p });
    a.on_event(&StreamEvent::Message {
        message: reply("r1", "m1", "Standup notes", Some("p1")),
    });
    let got = alerts(&mut rx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].kind, AlertKind::Routine);
    assert_eq!(got[0].title, "Pam is ready");
}

#[tokio::test]
async fn a_mate_put_off_keeps_quiet_then_says_it_is_back() {
    let (a, mut rx) = setup(Timing::default());
    let mut m = mate("m1", "Pam", "waiting", 1);
    m.later_until = Some(0);
    a.on_event(&StreamEvent::Mate { mate: m.clone() });
    m.status = Status::Ask;
    a.on_event(&StreamEvent::Mate { mate: m.clone() });
    a.on_event(&StreamEvent::Message {
        message: reply("r1", "m1", "Paddle it is.", None),
    });
    assert!(alerts(&mut rx).is_empty(), "nothing while it's later");

    m.status = Status::Waiting;
    m.later_until = None;
    m.back = true;
    m.last_reply = Some("Paddle it is.".into());
    a.on_event(&StreamEvent::Mate { mate: m.clone() });
    a.on_event(&StreamEvent::Mate { mate: m });
    let got = alerts(&mut rx);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].title, "Pam is back from later");
    assert_eq!(got[0].body, "Paddle it is.");
}
