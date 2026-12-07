//! The tool call a mate runs, on its view (`MateView::busy`), as its
//! worker's beats report it.

use super::*;

/// The tool and whether it works, from each mate view that went out on
/// the stream, in order.
fn sent(stream: &mut tokio::sync::broadcast::Receiver<StreamEvent>) -> Vec<Option<(String, bool)>> {
    std::iter::from_fn(|| stream.try_recv().ok())
        .filter_map(|ev| match ev {
            StreamEvent::Mate { mate } => Some(mate.busy.map(|b| (b.tool, b.active))),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn the_view_shows_the_tool_a_mate_runs_and_whether_it_works() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "build it")).unwrap();
    events(&mut rx);
    assert_eq!(f.core.get(&a.id).unwrap().busy, None);
    let (_, mut stream) = f.core.subscribe();
    let build = |active| Some(("Bash cargo build".to_owned(), active));

    // Beats a minute apart, as the worker sends them.
    busy(&f.core, &a.id, conn, Some("Bash cargo build"), true);
    let first = f.core.get(&a.id).unwrap().busy.expect("the tool");
    f.core.age(&a.id, 60_000);
    // The same again changes nothing on the view, so nothing goes out.
    busy(&f.core, &a.id, conn, Some("Bash cargo build"), true);
    f.core.age(&a.id, 60_000);
    // Its processes go quiet: the status stays, the view still goes out.
    busy(&f.core, &a.id, conn, Some("Bash cargo build"), false);
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.status, Status::Running);
    assert_eq!(v.busy.as_ref().unwrap().since, first.since - 120_000);
    assert_eq!(sent(&mut stream), vec![build(true), build(false)]);

    // The tool ends: gone from the view, which says when it last heard.
    let before = v.last_activity_at;
    busy(&f.core, &a.id, conn, None, false);
    let v = f.core.get(&a.id).unwrap();
    assert_eq!(v.busy, None);
    assert!(v.last_activity_at > before);
    assert_eq!(sent(&mut stream), vec![None]);
}
