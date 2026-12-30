//! Where a turn's time goes (`TurnView::marks`): each mark is stamped at
//! the event that makes it true, and goes out on the stream when it does.

use super::*;
use ttyl_api::api::{
    SubagentEntry, SubagentEntryKind, TurnDraft, TurnDraftKind, TurnMarks, TurnView,
};

/// A mate with a connected worker, and the id of the owner message it was
/// just handed, sent at 1000 and delivered at 2000.
fn asked(f: &Fixture) -> (String, u64, String) {
    let a = new(&f.core);
    // Let session startup initialize timing before the fake worker connects.
    f.core
        .wait_started(&a.id, std::time::Duration::from_secs(10));
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "what's 2 + 2?")).unwrap();
    let (_, meta) = events(&mut rx).pop().expect("delivered");
    f.core
        .lock()
        .db
        .execute(
            "UPDATE messages SET created_at = 1000, delivered_at = 2000 WHERE id = ?1",
            [&meta.msg_id],
        )
        .unwrap();
    (a.id, conn, meta.msg_id)
}

fn activity(
    req: u64,
    turn: &str,
    entries: Vec<SubagentEntry>,
    draft: Option<TurnDraft>,
    done: bool,
) -> ChannelFrame {
    ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: turn.into(),
        entries,
        updates: vec![],
        draft: draft.map(Some),
        plan: None,
        done,
    }
}

fn reply(req: u64, msg_id: &str) -> ChannelFrame {
    ChannelFrame::Reply {
        req,
        text: "4".into(),
        msg_id: Some(msg_id.into()),
        options: vec![],
        speak: None,
    }
}

fn step(text: &str) -> SubagentEntry {
    SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: text.into(),
        at: 1,
        id: None,
        status: None,
        exit_code: None,
        ended_at: None,
        tool_kind: None,
        input: None,
        output: None,
        edit: None,
    }
}

fn turn(f: &Fixture, mate: &str) -> TurnView {
    f.core.turns(mate).unwrap().pop().expect("a turn")
}

/// The marks each `turn` event on the stream carried, in order.
fn sent_marks(stream: &mut tokio::sync::broadcast::Receiver<StreamEvent>) -> Vec<TurnMarks> {
    std::iter::from_fn(|| stream.try_recv().ok())
        .filter_map(|ev| match ev {
            StreamEvent::Turn { marks, .. } => Some(marks),
            _ => None,
        })
        .collect()
}

fn pause() {
    std::thread::sleep(std::time::Duration::from_millis(3));
}

#[tokio::test]
async fn a_turn_marks_its_message_its_first_output_and_its_reply() {
    let f = fixture();
    let (mate, conn, msg) = asked(&f);
    let (_, mut stream) = f.core.subscribe();

    f.core
        .channel_frame(&mate, conn, activity(1, &msg, vec![], None, false));
    let begun = turn(&f, &mate);
    assert_eq!(
        begun.marks,
        TurnMarks {
            sent_at: Some(1000),
            delivered_at: Some(2000),
            ..TurnMarks::default()
        },
        "the message's own times, and no output yet"
    );

    pause();
    let thinking = TurnDraft {
        kind: TurnDraftKind::Thinking,
        text: "Two and two".into(),
        rev: 0,
    };
    f.core.channel_frame(
        &mate,
        conn,
        activity(2, &msg, vec![], Some(thinking), false),
    );
    let first = turn(&f, &mate).marks.first_output_at.expect("first output");
    assert!(first > begun.started_at);

    // Later output is not the first.
    pause();
    f.core.channel_frame(
        &mate,
        conn,
        activity(3, &msg, vec![step("Bash ls")], None, false),
    );
    assert_eq!(turn(&f, &mate).marks.first_output_at, Some(first));

    pause();
    f.core.channel_frame(&mate, conn, reply(4, &msg));
    let replied = turn(&f, &mate).marks.replied_at.expect("replied");
    assert!(replied > first);
    // A second reply in the same turn is the one it ends on.
    pause();
    f.core.channel_frame(&mate, conn, reply(5, &msg));
    let again = turn(&f, &mate).marks.replied_at.unwrap();
    assert!(again > replied);

    f.core
        .channel_frame(&mate, conn, activity(6, &msg, vec![], None, true));
    let ended = turn(&f, &mate);
    assert!(ended.ended_at.unwrap() >= again);
    assert_eq!(ended.marks.replied_at, Some(again));

    // Each mark went out with the event that stamped it, and only then.
    let marks = TurnMarks {
        sent_at: Some(1000),
        delivered_at: Some(2000),
        ..TurnMarks::default()
    };
    assert_eq!(
        sent_marks(&mut stream),
        vec![
            marks,
            TurnMarks {
                first_output_at: Some(first),
                ..marks
            },
            TurnMarks::default(),
            TurnMarks {
                first_output_at: Some(first),
                replied_at: Some(replied),
                ..marks
            },
            TurnMarks {
                first_output_at: Some(first),
                replied_at: Some(again),
                ..marks
            },
            TurnMarks::default(),
        ]
    );
}

#[tokio::test]
async fn a_reply_sent_after_the_turn_ended_marks_that_turn_once() {
    // Codex and ACP workers reply once the agent's turn is over.
    let f = fixture();
    let (mate, conn, msg) = asked(&f);
    f.core.channel_frame(
        &mate,
        conn,
        activity(1, &msg, vec![step("Bash ls")], None, false),
    );
    f.core
        .channel_frame(&mate, conn, activity(2, &msg, vec![], None, true));
    assert_eq!(turn(&f, &mate).marks.replied_at, None);

    f.core.channel_frame(&mate, conn, reply(3, &msg));
    let replied = turn(&f, &mate).marks.replied_at.expect("replied");
    pause();
    f.core.channel_frame(&mate, conn, reply(4, &msg));
    assert_eq!(turn(&f, &mate).marks.replied_at, Some(replied));
}

#[tokio::test]
async fn a_turn_for_no_known_message_has_no_message_marks() {
    let f = fixture();
    let (mate, conn, _) = asked(&f);
    f.core.channel_frame(
        &mate,
        conn,
        activity(1, "m_unknown", vec![step("Bash ls")], None, false),
    );
    let t = turn(&f, &mate);
    assert_eq!((t.marks.sent_at, t.marks.delivered_at), (None, None));
    assert!(t.marks.first_output_at.is_some());
}

#[tokio::test]
async fn stats_first_output_waits_for_content_not_the_first_frame() {
    let f = fixture();
    let (mate, conn, msg) = asked(&f);

    // A frame with nothing in it opens the turn but isn't output.
    f.core
        .channel_frame(&mate, conn, activity(1, &msg, vec![], None, false));
    let first = |f: &Fixture| {
        let stats = f.core.stats();
        stats
            .mates
            .iter()
            .find(|m| m.id == mate)
            .unwrap()
            .first_output_ms
    };
    assert_eq!(first(&f), None);

    f.core.channel_frame(
        &mate,
        conn,
        activity(2, &msg, vec![step("Bash ls")], None, false),
    );
    assert!(first(&f).is_some());
}

#[tokio::test]
async fn the_workers_stamp_rides_on_the_turn_event_so_the_app_can_time_it() {
    let f = fixture();
    let (mate, conn, msg) = asked(&f);
    let (_, mut stream) = f.core.subscribe();
    let frame = ChannelFrame::Activity {
        queued_at: Some(1_234),
        req: 1,
        turn: msg,
        entries: vec![],
        updates: vec![],
        draft: Some(Some(TurnDraft {
            kind: TurnDraftKind::Text,
            text: "Hel".into(),
            rev: 0,
        })),
        plan: None,
        done: false,
    };
    f.core.channel_frame(&mate, conn, frame);
    let stamps: Vec<Option<i64>> = std::iter::from_fn(|| stream.try_recv().ok())
        .filter_map(|ev| match ev {
            StreamEvent::Turn { queued_at, .. } => Some(queued_at),
            _ => None,
        })
        .collect();
    assert!(stamps.contains(&Some(1_234)), "{stamps:?}");
}

#[tokio::test]
async fn a_turn_that_replied_under_an_older_message_leaves_the_mate_free() {
    let f = fixture();
    let mate = new(&f.core).id;
    let (conn, mut rx) = connect(&f.core, &mate);
    let mut ask = |text: &str| {
        f.core.send(to(&[&mate], text)).unwrap();
        events(&mut rx).pop().expect("delivered").1.msg_id
    };
    let first = ask("what's 2 + 2?");
    f.core.channel_frame(&mate, conn, reply(1, &first));
    let second = ask("and 3 + 3?");
    f.core
        .channel_frame(&mate, conn, activity(2, &second, vec![], None, false));
    f.core.channel_frame(&mate, conn, reply(3, &first));
    assert_eq!(f.core.get(&mate).unwrap().status, Status::Running);
    f.core
        .channel_frame(&mate, conn, activity(4, &second, vec![], None, true));
    assert_eq!(f.core.get(&mate).unwrap().status, Status::Waiting);
}

#[tokio::test]
async fn a_turn_that_ends_without_a_reply_still_waits_for_it() {
    // Codex and ACP workers may send the reply after the turn's end.
    let f = fixture();
    let (mate, conn, msg) = asked(&f);
    f.core
        .channel_frame(&mate, conn, activity(1, &msg, vec![], None, false));
    f.core
        .channel_frame(&mate, conn, activity(2, &msg, vec![], None, true));
    assert_eq!(f.core.get(&mate).unwrap().status, Status::Running);
    f.core.channel_frame(&mate, conn, reply(3, &msg));
    assert_ne!(f.core.get(&mate).unwrap().status, Status::Running);
}

#[tokio::test]
async fn a_wrap_up_reply_sent_again_later_is_refused() {
    let f = fixture();
    let (mate, conn, msg) = asked(&f);
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, delivered_at, answered_at)
             VALUES ('m_wrap', 0, ?1, 'user', 'wrap_up', 'Wrap up this session', 1, 1, 2)",
            [&mate],
        )
        .unwrap();
    let ack = f.core.channel_frame(&mate, conn, reply(1, "m_wrap"));
    assert!(
        matches!(&ack, Some(DaemonFrame::Ack { error: Some(e), .. }) if e.contains("wrap-up is over")),
        "{ack:?}"
    );
    let said = f.core.messages(&mate, None, 10).unwrap();
    assert!(said.iter().all(|m| m.role != Role::Mate), "{said:?}");
    // The turn still answers its own message.
    f.core.channel_frame(&mate, conn, reply(2, &msg));
    assert_ne!(f.core.get(&mate).unwrap().status, Status::Running);
}
