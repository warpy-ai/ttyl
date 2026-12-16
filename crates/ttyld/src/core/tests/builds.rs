//! The machine-wide build limit over a worker's channel (#825).

use super::*;
use ttyl_api::channel::{ChannelFrame, DaemonFrame};

fn slot(f: &Fixture, id: &str, conn: u64, action: &str, token: Option<&str>) -> String {
    match f.core.channel_frame(
        id,
        conn,
        ChannelFrame::BuildSlot {
            req: 1,
            action: action.into(),
            command: Some("cargo test".into()),
            token: token.map(Into::into),
        },
    ) {
        Some(DaemonFrame::Answer { text, .. }) => text,
        Some(DaemonFrame::Ack { error, .. }) => format!("error: {}", error.unwrap_or_default()),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn the_third_build_waits_until_one_gives_its_slot_back() {
    std::env::remove_var("TTYL_MAX_BUILDS");
    let f = fixture();
    let ids: Vec<_> = (0..3)
        .map(|_| {
            let m = new(&f.core);
            f.core
                .wait_started(&m.id, std::time::Duration::from_secs(10));
            let (conn, rx) = connect(&f.core, &m.id);
            (m.id, conn, rx)
        })
        .collect();
    let token = |t: String| t.strip_prefix("granted:").unwrap().to_owned();
    let first = token(slot(&f, &ids[0].0, ids[0].1, "acquire", None));
    token(slot(&f, &ids[1].0, ids[1].1, "acquire", None));
    assert_eq!(slot(&f, &ids[2].0, ids[2].1, "acquire", None), "wait:2/2");
    // Another mate can't give the first one's slot back.
    slot(&f, &ids[2].0, ids[2].1, "release", Some(&first));
    assert_eq!(slot(&f, &ids[2].0, ids[2].1, "acquire", None), "wait:2/2");
    slot(&f, &ids[0].0, ids[0].1, "release", Some(&first));
    assert!(slot(&f, &ids[2].0, ids[2].1, "acquire", None).starts_with("granted:"));
    assert!(slot(&f, &ids[0].0, ids[0].1, "nope", None).starts_with("error:"));
    // A worker whose session was replaced is refused.
    assert!(slot(&f, &ids[0].0, 999, "acquire", None).starts_with("error:"));
}

#[tokio::test]
async fn a_worker_that_restarted_no_longer_holds_its_old_slot() {
    std::env::remove_var("TTYL_MAX_BUILDS");
    let f = fixture();
    let ids: Vec<_> = (0..3)
        .map(|_| {
            let m = new(&f.core);
            f.core
                .wait_started(&m.id, std::time::Duration::from_secs(10));
            let (conn, rx) = connect(&f.core, &m.id);
            (m.id, conn, rx)
        })
        .collect();
    slot(&f, &ids[0].0, ids[0].1, "acquire", None);
    slot(&f, &ids[1].0, ids[1].1, "acquire", None);
    assert_eq!(slot(&f, &ids[2].0, ids[2].1, "acquire", None), "wait:2/2");
    // The first mate's worker restarts: a new connection, the old slot is lost.
    let (_conn2, _rx2) = connect(&f.core, &ids[0].0);
    assert!(slot(&f, &ids[2].0, ids[2].1, "acquire", None).starts_with("granted:"));
}
