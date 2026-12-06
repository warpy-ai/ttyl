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
    assert!(saved.contains("/projects/1/calls/"), "{saved}");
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
