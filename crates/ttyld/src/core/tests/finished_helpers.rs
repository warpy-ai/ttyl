//! Finished helpers close on their own (core/helpers.rs): after
//! [`CLOSE_FINISHED_AFTER_MS`], through the path `close_helper` takes, unless
//! something still waits on them or the owner wrote to them.

use super::*;
use crate::core::helpers::CLOSE_FINISHED_AFTER_MS;

/// A connected parent whose helper `e2e` took its task and reported back,
/// and which answered that report.
struct Reported {
    parent: MateView,
    pc: u64,
    _prx: mpsc::UnboundedReceiver<DaemonFrame>,
    helper: MateView,
    hc: u64,
    _hrx: mpsc::UnboundedReceiver<DaemonFrame>,
}

fn reported(f: &Fixture) -> Reported {
    let parent = named(&f.core, "pam", None);
    let (pc, _prx) = connect(&f.core, &parent.id);
    helper_frame(
        &f.core,
        &parent.id,
        pc,
        start("Fix the flaky e2e tests", Some("e2e")),
    )
    .unwrap();
    let helper = f
        .core
        .list()
        .into_iter()
        .find(|m| m.name.as_deref() == Some("e2e"))
        .unwrap();
    let (hc, _hrx) = connect(&f.core, &helper.id);
    reply(&f.core, &helper.id, hc, "All green now.");
    reply(&f.core, &parent.id, pc, "The e2e tests are fixed.");
    Reported {
        parent,
        pc,
        _prx,
        helper,
        hc,
        _hrx,
    }
}

/// The watchdog's pass once the grace has gone by.
fn after_the_grace(f: &Fixture) {
    f.core
        .close_finished_helpers(now_ms() + CLOSE_FINISHED_AFTER_MS);
}

fn open(f: &Fixture, id: &str) -> bool {
    f.core.list().iter().any(|m| m.id == id)
}

#[tokio::test]
async fn a_finished_helper_closes_after_the_grace_and_frees_its_slot() {
    let f = fixture();
    let s = reported(&f);
    for i in 0..3 {
        helper_frame(
            &f.core,
            &s.parent.id,
            s.pc,
            start(&format!("task {i}"), None),
        )
        .unwrap();
    }
    let fifth = || helper_frame(&f.core, &s.parent.id, s.pc, start("fifth", None));
    assert!(fifth().unwrap_err().contains("close one first"));

    // Within the grace it stays.
    f.core
        .close_finished_helpers(now_ms() + CLOSE_FINISHED_AFTER_MS - 60_000);
    assert!(open(&f, &s.helper.id));

    after_the_grace(&f);
    assert!(!open(&f, &s.helper.id));
    // The other three haven't reported: they stay.
    let helpers = f
        .core
        .list()
        .into_iter()
        .filter(|m| m.parent.as_deref() == Some(s.parent.id.as_str()))
        .count();
    assert_eq!(helpers, 3);
    // Its slot is free again.
    fifth().unwrap();
    // What it said stays readable, in its own log and in its parent's.
    let said = |id: &str| {
        f.core
            .messages(id, None, 20)
            .unwrap()
            .iter()
            .any(|m| m.text.contains("All green now."))
    };
    assert!(said(&s.helper.id));
    assert!(said(&s.parent.id));
}

#[tokio::test]
async fn the_watchdog_closes_a_helper_finished_for_the_grace() {
    let f = fixture();
    let s = reported(&f);
    f.core.tick();
    assert!(open(&f, &s.helper.id));
    // The grace goes by for its report and for its parent's answer.
    f.core.age(&s.helper.id, CLOSE_FINISHED_AFTER_MS);
    f.core
        .lock()
        .db
        .execute(
            "UPDATE messages SET answered_at = answered_at - ?2 WHERE mate_id = ?1",
            params![s.parent.id, CLOSE_FINISHED_AFTER_MS],
        )
        .unwrap();
    f.core.tick();
    assert!(!open(&f, &s.helper.id));
}

#[tokio::test]
async fn a_helper_with_an_unanswered_message_stays_open() {
    let f = fixture();
    let s = reported(&f);
    helper_frame(
        &f.core,
        &s.parent.id,
        s.pc,
        ChannelFrame::MessageHelper {
            req: 3,
            helper: "e2e".into(),
            text: "also lint".into(),
        },
    )
    .unwrap();
    after_the_grace(&f);
    assert!(open(&f, &s.helper.id));

    // Once it reports on that too and its parent answers, it is finished again.
    reply(&f.core, &s.helper.id, s.hc, "Lint is clean too.");
    reply(&f.core, &s.parent.id, s.pc, "Lint is clean as well.");
    after_the_grace(&f);
    assert!(!open(&f, &s.helper.id));
}

#[tokio::test]
async fn a_helper_waiting_on_an_approval_stays_open() {
    let f = fixture();
    let s = reported(&f);
    f.core.channel_frame(
        &s.helper.id,
        s.hc,
        ChannelFrame::PermissionRequest {
            request_id: "abcde".into(),
            tool_name: "Bash".into(),
            description: "Push the branch".into(),
            input_preview: "git push origin e2e".into(),
            folder: None,
            changes: None,
            reaches: None,
        },
    );
    after_the_grace(&f);
    assert!(open(&f, &s.helper.id));

    let pending = f.core.approvals().unwrap();
    f.core.answer(&pending[0].id, Behavior::Deny).unwrap();
    after_the_grace(&f);
    assert!(!open(&f, &s.helper.id));
}

#[tokio::test]
async fn a_helper_the_owner_wrote_to_stays_until_closed() {
    let f = fixture();
    let s = reported(&f);
    f.core
        .send(to(&[&s.helper.id], "keep the logs around"))
        .unwrap();
    reply(&f.core, &s.helper.id, s.hc, "Kept.");
    after_the_grace(&f);
    assert!(open(&f, &s.helper.id));

    // Its parent can still close it.
    helper_frame(
        &f.core,
        &s.parent.id,
        s.pc,
        ChannelFrame::CloseHelper {
            req: 4,
            helper: "e2e".into(),
        },
    )
    .unwrap();
    assert!(!open(&f, &s.helper.id));
}

#[tokio::test]
async fn a_report_its_parent_has_not_answered_keeps_it_open() {
    let f = fixture();
    let s = reported(&f);
    // It reports again while its parent is busy with something else.
    helper_frame(
        &f.core,
        &s.parent.id,
        s.pc,
        ChannelFrame::MessageHelper {
            req: 4,
            helper: "e2e".into(),
            text: "Also check the retry test.".into(),
        },
    )
    .unwrap();
    reply(&f.core, &s.helper.id, s.hc, "Checked: it passes too.");
    after_the_grace(&f);
    assert!(open(&f, &s.helper.id));

    reply(&f.core, &s.parent.id, s.pc, "Both are fixed.");
    after_the_grace(&f);
    assert!(!open(&f, &s.helper.id));
}

#[tokio::test]
async fn a_late_answer_from_its_parent_starts_the_grace_again() {
    let f = fixture();
    let s = reported(&f);
    helper_frame(
        &f.core,
        &s.parent.id,
        s.pc,
        ChannelFrame::MessageHelper {
            req: 4,
            helper: "e2e".into(),
            text: "Also check the retry test.".into(),
        },
    )
    .unwrap();
    reply(&f.core, &s.helper.id, s.hc, "Checked: it passes too.");
    // Its parent is busy for longer than the grace, then answers.
    f.core.age(&s.helper.id, CLOSE_FINISHED_AFTER_MS + 60_000);
    reply(&f.core, &s.parent.id, s.pc, "Both are fixed.");

    f.core.close_finished_helpers(now_ms());
    assert!(open(&f, &s.helper.id));
    after_the_grace(&f);
    assert!(!open(&f, &s.helper.id));
}
