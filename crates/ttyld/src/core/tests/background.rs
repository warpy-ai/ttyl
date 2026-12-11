//! Background commands that outlive their turn (core/background.rs).

use super::*;
use ttyl_api::channel::BackgroundCommand;

fn left_running(
    core: &Arc<Core>,
    id: &str,
    conn: u64,
    running: &[(&str, &str)],
    answered: &[&str],
) {
    let ack = core.channel_frame(
        id,
        conn,
        ChannelFrame::Background {
            req: 9,
            running: running
                .iter()
                .map(|(id, command)| BackgroundCommand {
                    id: (*id).into(),
                    command: (*command).into(),
                    started_at: 1,
                })
                .collect(),
            answered: answered.iter().map(|a| (*a).into()).collect(),
        },
    );
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
}

fn ended(
    core: &Arc<Core>,
    id: &str,
    conn: u64,
    msg_id: &str,
    cmd: &str,
    text: &str,
) -> Option<DaemonFrame> {
    core.channel_frame(
        id,
        conn,
        ChannelFrame::BackgroundDone {
            req: 9,
            msg_id: msg_id.into(),
            id: cmd.into(),
            text: text.into(),
        },
    )
}

/// ttyld's own lines in the box.
fn lines(f: &Fixture, id: &str) -> Vec<String> {
    f.core
        .messages(id, None, 50)
        .unwrap()
        .into_iter()
        .filter(|m| m.role == Role::System)
        .map(|m| m.text)
        .collect()
}

fn running(f: &Fixture, id: &str) -> Vec<String> {
    f.core.lock().live[id]
        .background
        .iter()
        .map(|c| c.id.clone())
        .collect()
}

fn answered_at(f: &Fixture, msg_id: &str) -> Option<i64> {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT answered_at FROM messages WHERE id = ?1",
            [msg_id],
            |r| r.get(0),
        )
        .unwrap()
}

const DONE: &str =
    "Background command `npm test` exited with code 1.\nLast output:\n```\n1 failing\n```";

#[tokio::test]
async fn a_command_left_running_shows_and_keeps_the_mate_from_sleeping() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "run the tests")).unwrap();
    events(&mut rx);
    reply(&f.core, &a.id, conn, "Started them in the background.");

    left_running(&f.core, &a.id, conn, &[("b1", "npm test")], &[]);
    assert_eq!(
        lines(&f, &a.id),
        vec!["Waiting on 1 background command: `npm test`"]
    );
    // The same list again, as after a reconnect, adds no line.
    left_running(&f.core, &a.id, conn, &[("b1", "npm test")], &[]);
    assert_eq!(lines(&f, &a.id).len(), 1);

    // Idle for long, but a command runs: no wrap-up, no sleep.
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    assert!(events(&mut rx).is_empty(), "no wrap-up while it runs");
    assert!(!f.core.get(&a.id).unwrap().asleep);

    // It ends: a line in the box, and an event the worker already holds,
    // so nothing goes out to it.
    let ack = ended(&f.core, &a.id, conn, "bg_1", "b1", DONE);
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
    assert!(running(&f, &a.id).is_empty());
    assert_eq!(
        lines(&f, &a.id).last().unwrap(),
        "Background command `npm test` exited with code 1."
    );
    assert!(events(&mut rx).is_empty());
    let (text, kind, delivered): (String, String, Option<i64>) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT text, kind, delivered_at FROM messages WHERE id = 'bg_1' AND mate_id = ?1",
            [&a.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!((text.as_str(), kind.as_str()), (DONE, "system"));
    assert!(delivered.is_some());

    // Sent again: nothing changes.
    let ack = ended(&f.core, &a.id, conn, "bg_1", "b1", DONE);
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
    assert_eq!(lines(&f, &a.id).len(), 2);

    // Unanswered, it still keeps the mate up; the turn that took it up
    // answers it, and then the mate may sleep.
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    assert!(events(&mut rx).is_empty());
    assert!(answered_at(&f, "bg_1").is_none());
    left_running(&f.core, &a.id, conn, &[], &["bg_1"]);
    assert!(answered_at(&f, "bg_1").is_some());
    f.core.age(&a.id, 3_600_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Ran the tests.");
    assert!(f.core.get(&a.id).unwrap().asleep);
}

#[tokio::test]
async fn an_ending_under_an_id_that_is_not_the_workers_is_refused() {
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (conn_b, _rx_b) = connect(&f.core, &b.id);
    // ttyld's own ids are out of reach.
    let ack = ended(&f.core, &a.id, conn, "m_abc", "b1", DONE);
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: false, .. })),
        "{ack:?}"
    );
    // So is another mate's event.
    let ack = ended(&f.core, &b.id, conn_b, "bg_b", "b1", DONE);
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
    let ack = ended(&f.core, &a.id, conn, "bg_b", "b1", DONE);
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: false, .. })),
        "{ack:?}"
    );
    assert!(lines(&f, &a.id).is_empty());
    // An answer names only the mate's own events.
    left_running(&f.core, &a.id, conn, &[], &["bg_b"]);
    assert!(answered_at(&f, "bg_b").is_none());
}

#[tokio::test]
async fn the_owners_stop_reaches_a_mate_with_only_background_commands() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    // Nothing runs: nothing to stop.
    assert!(f.core.stop(&a.id).is_err());
    left_running(&f.core, &a.id, conn, &[("b1", "npm run dev")], &[]);
    f.core.stop(&a.id).unwrap();
    assert_eq!(stops(&mut rx), vec![false]);
    assert!(running(&f, &a.id).is_empty());
}

/// The `keep_background` of each stop the worker got.
fn stops(rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) -> Vec<bool> {
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|fr| match fr {
            DaemonFrame::Stop { keep_background } => Some(keep_background),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn send_now_leaves_background_commands_running() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    left_running(&f.core, &a.id, conn, &[("b1", "npm run dev")], &[]);
    f.core.send(to(&[&a.id], "fix the header")).unwrap();
    let next = f
        .core
        .send(to(&[&a.id], "then the footer"))
        .unwrap()
        .deliveries[0]
        .msg_id
        .clone();
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Queue {
            req: 1,
            waiting: vec![next.clone()],
            dropped: vec![],
        },
    );
    events(&mut rx);
    f.core.send_now(&a.id, &next).unwrap();
    assert_eq!(stops(&mut rx), vec![true]);
    assert_eq!(running(&f, &a.id), vec!["b1".to_string()]);
    // Its end still comes in as work to pick up.
    let ack = ended(&f.core, &a.id, conn, "bg_1", "b1", DONE);
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
    assert!(answered_at(&f, "bg_1").is_none());
}

#[tokio::test]
async fn a_wrap_up_out_of_time_leaves_background_commands_running() {
    let f = fixture();
    let (a, conn, mut rx) = worked(&f, "start the dev server", "Started it.");
    left_running(&f.core, &a.id, conn, &[("b1", "npm run dev")], &[]);
    f.core.switch_session(&a.id, None).unwrap();
    assert_eq!(events(&mut rx).len(), 1);
    // The switch that follows restarts the worker, which ends them then.
    f.core.settle_wrap_ups(now_ms() + wrap_up::WRAP_UP_MS);
    assert_eq!(stops(&mut rx), vec![true]);
}

#[tokio::test]
async fn a_reconnect_forgets_the_list_and_sends_an_unanswered_ending_again() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    left_running(
        &f.core,
        &a.id,
        conn,
        &[("b1", "npm test"), ("b2", "npm run build")],
        &[],
    );
    assert_eq!(
        lines(&f, &a.id),
        vec!["Waiting on 2 background commands: `npm test`, `npm run build`"]
    );
    ended(&f.core, &a.id, conn, "bg_1", "b1", DONE);
    assert_eq!(running(&f, &a.id), vec!["b2".to_string()]);
    events(&mut rx);

    // A new worker has nothing running; the old one says so again itself.
    f.core.channel_closed(&a.id, conn);
    assert!(running(&f, &a.id).is_empty());
    // The ending nobody answered goes to the new connection; the worker
    // that made it knows it by its id and drops it.
    let (conn, mut rx) = connect(&f.core, &a.id);
    let got = events(&mut rx);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].1.msg_id, "bg_1");
    assert_eq!(got[0].1.kind, EventKind::System);
    assert_eq!(got[0].0, DONE);

    // The old worker says again what still runs: the box already said so.
    let shown = lines(&f, &a.id);
    left_running(&f.core, &a.id, conn, &[("b2", "npm run build")], &[]);
    assert_eq!(running(&f, &a.id), vec!["b2".to_string()]);
    assert_eq!(lines(&f, &a.id), shown);
    // A command it starts later still gets a line.
    left_running(
        &f.core,
        &a.id,
        conn,
        &[("b2", "npm run build"), ("b3", "npm run dev")],
        &[],
    );
    assert_eq!(
        lines(&f, &a.id).last().unwrap(),
        "Waiting on 2 background commands: `npm run build`, `npm run dev`"
    );
}
