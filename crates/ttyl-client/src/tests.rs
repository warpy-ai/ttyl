use super::*;

fn frame(json: &str) -> StreamFrame {
    parse_frame(json).unwrap()
}

fn hello(epoch: &str, seq: u64) -> StreamFrame {
    frame(&format!(
        r#"{{"type":"hello","protocol":1,"epoch":"{epoch}","seq":{seq},"caps":["resume"],"host":"mac"}}"#
    ))
}

fn snapshot() -> StreamFrame {
    frame(r#"{"type":"snapshot","mates":[],"approvals":[]}"#)
}

fn closed(seq: u64) -> StreamFrame {
    frame(&format!(
        r#"{{"seq":{seq},"type":"mate_closed","id":"c_1"}}"#
    ))
}

#[test]
fn hello_parses_with_its_own_seq() {
    let h = hello("e1", 4);
    assert_eq!(h.seq, None);
    assert!(matches!(h.event, StreamEvent::Hello { seq: 4, .. }));
    assert_eq!(closed(5).seq, Some(5));
}

#[test]
fn a_cursor_resumes_from_the_last_event_it_saw() {
    let mut c = StreamCursor::default();
    assert_eq!(c.query(), "");
    c.see(&hello("e1", 4));
    // Nothing to resume until the snapshot lands.
    assert_eq!(c.query(), "");
    c.see(&snapshot());
    assert_eq!(c.query(), "?epoch=e1&since=4");
    c.see(&closed(5));
    c.see(&closed(6));
    assert_eq!(c.query(), "?epoch=e1&since=6");

    // Reconnected in the same epoch: the hello is newer than the replay
    // that follows, so it must not move the cursor past what arrived.
    c.see(&hello("e1", 9));
    assert_eq!(c.query(), "?epoch=e1&since=6");
    c.see(&closed(7));
    assert_eq!(c.query(), "?epoch=e1&since=7");

    // Too old for the ring: a snapshot instead, which covers the hello.
    c.see(&hello("e1", 20));
    c.see(&snapshot());
    assert_eq!(c.query(), "?epoch=e1&since=20");
}

#[test]
fn a_new_epoch_drops_the_cursor_until_its_snapshot() {
    let mut c = StreamCursor::default();
    c.see(&hello("e1", 3));
    c.see(&snapshot());
    c.see(&closed(4));
    c.see(&hello("e2", 1));
    assert_eq!(c.query(), "", "e1's seq means nothing in e2");
    c.see(&closed(2));
    assert_eq!(c.query(), "");
    c.see(&snapshot());
    assert_eq!(c.query(), "?epoch=e2&since=1");
}

#[cfg(unix)]
#[tokio::test]
// The handshake callback's error type is tungstenite's, not ours.
#[allow(clippy::result_large_err)]
async fn a_malformed_frame_is_skipped_not_fatal() {
    use futures_util::SinkExt;
    let dir = std::env::temp_dir().join(format!("ttyl-client-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let sock = dir.join("s.sock");
    let _ = std::fs::remove_file(&sock);
    let listener = tokio::net::UnixListener::bind(&sock).unwrap();
    let (query_tx, query_rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut query = None;
        let mut ws = tokio_tungstenite::accept_hdr_async(
            stream,
            |req: &tokio_tungstenite::tungstenite::handshake::server::Request, res| {
                query = req.uri().query().map(str::to_owned);
                Ok(res)
            },
        )
        .await
        .unwrap();
        let _ = query_tx.send(query);
        for text in [
            r#"{"seq":7,"type":"mate_closed","id":"c_1"}"#,
            r#"{"seq":8,"type":"from_the_future","x":1}"#,
            "not json",
            r#"{"seq":9,"type":"mate_closed","id":"c_2"}"#,
        ] {
            ws.send(WsMessage::Text(text.into())).await.unwrap();
        }
        ws.close(None).await.unwrap();
        // Wait for the client's side of the close handshake.
        while ws.next().await.is_some() {}
    });

    let mut cursor = StreamCursor::default();
    cursor.see(&hello("e1", 6));
    cursor.see(&snapshot());
    let client = Client::new(&sock);
    let mut frames = client.stream_from(&cursor).await.unwrap();
    assert_eq!(query_rx.await.unwrap().as_deref(), Some("epoch=e1&since=6"));
    let mut seqs = vec![];
    let mut malformed = 0;
    while let Some(item) = frames.next().await {
        match item {
            Ok(f) => {
                cursor.see(&f);
                seqs.push(f.seq.unwrap());
            }
            Err(StreamError::Malformed { .. }) => malformed += 1,
            Err(StreamError::Socket(e)) => panic!("socket: {e}"),
        }
    }
    assert_eq!(seqs, vec![7, 9]);
    assert_eq!(malformed, 2);
    assert_eq!(cursor.query(), "?epoch=e1&since=9");
    let _ = std::fs::remove_dir_all(&dir);
}
