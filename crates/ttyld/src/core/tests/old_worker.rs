//! ttyld restarts so fast that its last run's workers are still up: they
//! find the new address in their env file and connect again (hub.rs).

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;

use super::*;
use crate::engine::{CommandEngine, ModeEngine, TmuxEngine};

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// A worker saying hello over the hub's real socket, as started by the ttyld
/// with the process id `daemon`; `None` is a worker from before they said so.
async fn worker(core: &Core, url: &str, id: &str, daemon: Option<u32>) -> Ws {
    let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    let mut hello = serde_json::json!({
        "type": "hello",
        "mate_id": id,
        "secret": secret(core, id),
        "version": ttyl_api::channel::PROTOCOL_VERSION,
    });
    if let Some(pid) = daemon {
        hello["daemon_pid"] = pid.into();
    }
    ws.send(Message::Text(hello.to_string().into()))
        .await
        .unwrap();
    ws
}

/// The next frame, or `None` once ttyld has closed the socket.
async fn next(ws: &mut Ws) -> Option<serde_json::Value> {
    let got = tokio::time::timeout(Duration::from_secs(10), ws.next());
    match got.await.expect("a frame or a close") {
        Some(Ok(Message::Text(t))) => Some(serde_json::from_str(&t).unwrap()),
        _ => None,
    }
}

async fn until_event(ws: &mut Ws, text: &str) {
    while let Some(f) = next(ws).await {
        if f["type"] == "event" && f["content"].as_str().is_some_and(|c| c.contains(text)) {
            return;
        }
    }
    panic!("closed before {text:?} came");
}

fn asleep() -> Box<dyn Engine> {
    let args = vec!["-c".into(), "sleep 30".into()];
    Box::new(CommandEngine::new("/bin/sh".into(), args))
}

async fn serving(engine: Arc<dyn Engine>) -> (Fixture, String) {
    let f = fixture_with_engine(engine);
    let url = crate::hub::serve(Arc::clone(&f.core), 0).await.unwrap();
    (f, url)
}

#[tokio::test]
async fn a_worker_of_the_last_ttyld_cant_take_its_mates_place() {
    let (f, url) = serving(Arc::new(ModeEngine::new(asleep(), asleep()))).await;
    let me = std::process::id();
    for model in [None, Some("codex"), Some("gemini/gemini-3.5-flash-lite")] {
        let made = f.core.create(CreateMate {
            model: model.map(Into::into),
            ..Default::default()
        });
        let id = made.unwrap().id;
        f.core.wait_started(&id, Duration::from_secs(10));
        let mut mine = worker(&f.core, &url, &id, Some(me)).await;
        assert_eq!(next(&mut mine).await.unwrap()["type"], "welcome");

        for old in [Some(me + 1), None] {
            let mut old = worker(&f.core, &url, &id, old).await;
            assert_eq!(next(&mut old).await, None, "{model:?} let it in");
        }
        f.core.send(to(&[&id], "still there?")).unwrap();
        until_event(&mut mine, "still there?").await;
        f.core.archive(&id).unwrap();
    }
}

/// Before the new worker is up nobody holds the mate's place, and an old one
/// let in would be sent the message that waits, and take it along.
#[tokio::test]
async fn a_worker_of_the_last_ttyld_isnt_let_in_before_the_new_one_either() {
    let (f, url) = serving(Arc::new(ModeEngine::new(asleep(), asleep()))).await;
    let id = new(&f.core).id;
    f.core.wait_started(&id, Duration::from_secs(10));
    f.core.send(to(&[&id], "run the tests")).unwrap();
    let mut old = worker(&f.core, &url, &id, None).await;
    assert_eq!(next(&mut old).await, None);
    let mut mine = worker(&f.core, &url, &id, Some(std::process::id())).await;
    until_event(&mut mine, "run the tests").await;
}

/// A tmux session outlives the ttyld that started it, and one run by hand
/// was started by none.
#[tokio::test]
async fn a_session_that_outlives_ttyld_connects_to_the_next_one() {
    let tmux = TmuxEngine {
        claude: "claude".into(),
        extra_args: vec![],
    };
    let engines = ModeEngine::new(Box::new(tmux), asleep());
    assert!(engines.owns("c_old", None));
    assert!(engines.owns("c_old", Some(std::process::id() + 1)));

    let (f, url) = serving(Arc::new(ManualEngine)).await;
    let id = new(&f.core).id;
    let mut by_hand = worker(&f.core, &url, &id, None).await;
    assert_eq!(next(&mut by_hand).await.unwrap()["type"], "welcome");
}
