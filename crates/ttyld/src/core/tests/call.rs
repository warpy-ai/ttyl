//! The call's room (core/call.rs): what the owner and the mates put on it,
//! and the transcript it saves in the project's folder.

use super::*;
use ttyl_api::api::{CallFeed, CallFrameIn, CallLineIn, CallPt, CallShape, CallSurface};
use ttyl_api::channel::CallAction;

fn act(f: &Fixture, id: &str, conn: u64, action: CallAction) -> DaemonFrame {
    f.core.on_call(id, conn, 1, action).expect("its channel")
}

#[tokio::test]
async fn mates_draw_and_point_on_the_call_and_see_its_frames() {
    let f = fixture();
    let eng = new(&f.core);
    let (conn, _rx) = connect(&f.core, &eng.id);
    let refused = act(&f, &eng.id, conn, CallAction::Look);
    assert!(matches!(refused, DaemonFrame::Ack { ok: false, .. }));

    f.core.start_call(1).unwrap();
    let at = CallPt { x: 0.4, y: 0.2 };
    let note = CallAction::Note {
        at,
        text: "mates, PRs".into(),
        title: Some("lib/linkables.ts".into()),
    };
    assert!(matches!(
        act(&f, &eng.id, conn, note),
        DaemonFrame::Call { .. }
    ));
    let screen = CallAction::Point {
        on: CallSurface::Screen,
        at,
        label: Some("line 214".into()),
    };
    assert!(matches!(
        act(&f, &eng.id, conn, screen.clone()),
        DaemonFrame::Ack { ok: false, .. }
    ));

    let jpeg = base64::engine::general_purpose::STANDARD.encode([0xFF, 0xD8, 0xFF, 0xD9]);
    let frame = CallFrameIn {
        jpeg_b64: jpeg.clone(),
        width: 1280,
        height: 800,
        label: Some("a window".into()),
    };
    let view = f.core.put_call_feed(1, CallFeed::Screen, frame).unwrap();
    assert_eq!(view.feeds, vec![CallFeed::Screen]);
    assert!(matches!(
        act(&f, &eng.id, conn, screen),
        DaemonFrame::Call { .. }
    ));

    let DaemonFrame::Call { text, jpegs, .. } = act(&f, &eng.id, conn, CallAction::Look) else {
        panic!("look answers")
    };
    assert_eq!(jpegs, vec![jpeg]);
    assert!(
        text.contains("note at (40%, 20%): **lib/linkables.ts** mates, PRs"),
        "{text}"
    );
    assert!(
        text.contains("points at (40%, 20%) on the shared screen, at line 214"),
        "{text}"
    );
    assert!(
        text.contains("the owner's screen (a window), 1280x800"),
        "{text}"
    );

    let view = f.core.get_call(1).unwrap();
    assert_eq!(view.marks[0].by.as_deref(), Some(eng.id.as_str()));
    assert_eq!(view.pointers[0].label.as_deref(), Some("line 214"));
    let paths = f.core.call_frames(1).unwrap().paths;
    assert_eq!(
        std::fs::read(&paths[0]).unwrap(),
        vec![0xFF, 0xD8, 0xFF, 0xD9]
    );

    let view = f.core.delete_call_feed(1, CallFeed::Screen).unwrap();
    assert!(view.feeds.is_empty() && view.pointers.is_empty());
}

#[tokio::test]
async fn frames_older_than_a_day_go_when_a_new_one_is_written() {
    let f = fixture();
    let root = f.core.cfg.data_dir.join("calls");
    let now = crate::util::now_ms();
    let old = super::super::call::FRAME_KEEP_MS + 60_000;
    let stale = [
        root.join("1").join(format!("{}-screen.jpg", now - old)),
        root.join("2").join(format!("{}-camera.jpg", now - old)),
    ];
    let fresh = root.join("2").join(format!("{}-screen.jpg", now - 60_000));
    for p in stale.iter().chain([&fresh]) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, [0xFF, 0xD8]).unwrap();
    }

    f.core.start_call(1).unwrap();
    let frame = CallFrameIn {
        jpeg_b64: base64::engine::general_purpose::STANDARD.encode([0xFF, 0xD8, 0xFF, 0xD9]),
        width: 640,
        height: 480,
        label: None,
    };
    f.core.put_call_feed(1, CallFeed::Camera, frame).unwrap();
    let paths = f.core.call_frames(1).unwrap().paths;

    assert!(stale.iter().all(|p| !p.exists()), "old frames stay");
    assert!(fresh.exists(), "a frame a message may still need went");
    assert!(std::path::Path::new(&paths[0]).exists());
}

#[tokio::test]
async fn the_transcript_is_saved_with_the_board_and_the_board_outlives_the_call() {
    let f = fixture();
    let eng = new(&f.core);
    let view = f.core.start_call(1).unwrap();
    assert!(view.saved.is_none());
    let note = CallShape::Note {
        at: CallPt { x: 0.7, y: 0.6 },
        text: "Ship PR 1".into(),
        title: None,
    };
    f.core.put_call_mark(1, "n1", note).unwrap();
    let line = |who: Option<&str>, text: &str| CallLineIn {
        mate_id: who.map(Into::into),
        text: text.into(),
    };
    f.core
        .put_call_line(1, "you:0", line(None, "eng, look at the bar"))
        .unwrap();
    f.core
        .put_call_line(1, "m1", line(Some(&eng.id), "On"))
        .unwrap();
    let view = f
        .core
        .put_call_line(1, "m1", line(Some(&eng.id), "On it."))
        .unwrap();
    let saved = view.saved.expect("saved once it has a line");
    assert!(
        saved.replace('\\', "/").contains("/projects/1/calls/"),
        "{saved}"
    );
    let md = std::fs::read_to_string(&saved).unwrap();
    assert!(md.contains("**You:** eng, look at the bar"), "{md}");
    assert!(md.contains(":** On it."), "{md}");
    assert!(md.contains("- your note at (70%, 60%): Ship PR 1"), "{md}");

    f.core.end_call(1).unwrap();
    assert!(f.core.get_call(1).is_err());
    assert!(f.core.put_call_line(1, "x", line(None, "late")).is_err());
    let again = f.core.start_call(1).unwrap();
    assert_eq!(again.marks.len(), 1);
    assert!(again.saved.is_none());
}

#[tokio::test]
async fn marks_a_mate_draws_at_once_keep_their_own_ids() {
    let f = fixture();
    let eng = new(&f.core);
    let (conn, _rx) = connect(&f.core, &eng.id);
    f.core.start_call(1).unwrap();
    for _ in 0..20 {
        let note = CallAction::Note {
            at: CallPt { x: 0.5, y: 0.5 },
            text: "same ms".into(),
            title: None,
        };
        act(&f, &eng.id, conn, note);
    }
    let ids: std::collections::HashSet<_> = f
        .core
        .get_call(1)
        .unwrap()
        .marks
        .into_iter()
        .map(|m| m.id)
        .collect();
    assert_eq!(ids.len(), 20);
}

#[tokio::test]
async fn frames_past_their_day_go_with_no_new_frame_written() {
    let f = fixture();
    let dir = f.core.cfg.data_dir.join("calls").join("1");
    let now = crate::util::now_ms();
    let stale = dir.join(format!(
        "{}-screen.jpg",
        now - super::super::call::FRAME_KEEP_MS - 60_000
    ));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(&stale, [0xFF, 0xD8]).unwrap();

    f.core.prune_call_frames();

    assert!(!stale.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_saved_frame_is_readable_only_by_the_owner() {
    use std::os::unix::fs::PermissionsExt;
    let f = fixture();
    f.core.start_call(1).unwrap();
    let frame = CallFrameIn {
        jpeg_b64: base64::engine::general_purpose::STANDARD.encode([0xFF, 0xD8, 0xFF, 0xD9]),
        width: 640,
        height: 480,
        label: None,
    };
    f.core.put_call_feed(1, CallFeed::Camera, frame).unwrap();
    let paths = f.core.call_frames(1).unwrap().paths;
    let mode = std::fs::metadata(&paths[0]).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[tokio::test]
async fn an_unhinged_message_carries_its_tone_to_the_agent_and_not_into_the_log() {
    let f = fixture();
    let eng = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &eng.id);
    f.core
        .send(SendMessage {
            tone: Some(ttyl_api::api::Tone::Unhinged),
            ..to(&[&eng.id], "where is PR 2?")
        })
        .unwrap();
    f.core.send(to(&[&eng.id], "and PR 3?")).unwrap();

    let got: Vec<String> = events(&mut rx).into_iter().map(|(c, _)| c).collect();
    assert!(got[0].starts_with("(Call tone: @unhinged."), "{}", got[0]);
    assert!(got[0].ends_with("\n\nwhere is PR 2?"), "{}", got[0]);
    assert_eq!(got[1], "and PR 3?");
    let log = f.core.messages(&eng.id, None, 50).unwrap();
    let said: Vec<&str> = log.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(said, ["where is PR 2?", "and PR 3?"]);
}
