use super::*;
use std::net::SocketAddr;
use std::time::Instant;

use axum::routing::post;
use axum::Router;
use ttyl_api::api::{AlertKind, HostMode, MessageView, PatchMate, Role, StreamFrame, Targets};
use ttyl_client::WsMessage;

use crate::core::Config;
use crate::engine::ManualEngine;

// ---- ids and rewriting --------------------------------------------------------

#[test]
fn slugs_ports_and_addresses() {
    assert_eq!(slug("Linux Box"), "linux-box");
    assert_eq!(slug("lucas's mac mini!"), "lucas-s-mac-mini");
    assert_eq!(slug("::"), "host");
    assert!(!slug("a:b").contains(SEP));
    assert_eq!(unique_id("box", |c| c == "box" || c == "box-2"), "box-3");
    assert_eq!(
        split_port("box.tail.ts.net", None),
        ("box.tail.ts.net".into(), crate::remote::PORT)
    );
    assert_eq!(split_port("box:4000", Some(1)), ("box".into(), 4000));
    assert_eq!(split_port("[fd7a::1]:4000", None), ("fd7a::1".into(), 4000));
    assert_eq!(split_port("fd7a::1", Some(9)), ("fd7a::1".into(), 9));
    assert_eq!(addr("fd7a::1", 9), "[fd7a::1]:9");
    assert_eq!(addr("box", 9), "box:9");
}

#[test]
fn ids_get_the_host_and_lose_it_on_the_way_back() {
    let mut v = serde_json::json!({
        "id": "c_1", "number": 2, "slot": 0, "profile": "default", "status": "waiting",
        "parent": "c_0", "session": "s1", "workspace": 3,
        "queued": [{"id": "m_1", "text": "hi"}],
        "nested": {"mate_id": "c_1", "workspace_id": 4, "name": "keep"},
    });
    prefix_json(&mut v, "box");
    assert_eq!(v["id"], "box:c_1");
    assert_eq!(v["host"], "box");
    assert_eq!(v["parent"], "box:c_0");
    assert_eq!(v["session"], "box:s1");
    assert_eq!(v["workspace"], 3, "numbers stay");
    assert_eq!(v["queued"][0]["id"], "box:m_1");
    assert_eq!(v["nested"]["mate_id"], "box:c_1");
    assert_eq!(v["nested"]["workspace_id"], 4);
    assert_eq!(v["nested"]["name"], "keep");
    assert!(v["nested"].get("host").is_none(), "only mates get a host");

    let mut req = serde_json::json!({
        "targets": {"ids": ["box:c_1", "other:c_2"]},
        "text": "box: check the build",
        "name": "box:builder",
        "mate_id": "box:c_3",
    });
    unprefix_json(&mut req, "box");
    assert_eq!(req["targets"]["ids"][0], "c_1");
    assert_eq!(req["targets"]["ids"][1], "other:c_2");
    assert_eq!(req["mate_id"], "c_3");
    // What the owner wrote stays as written.
    assert_eq!(req["text"], "box: check the build");
    assert_eq!(req["name"], "box:builder");

    // A turn is named by the owner's message, as replies' `reply_to` are.
    let mut turn = serde_json::json!({"type": "turn", "mate_id": "c_1", "turn": "m_1"});
    prefix_json(&mut turn, "box");
    assert_eq!(turn["turn"], "box:m_1");

    // A page's own state passes untouched.
    assert!(opaque(&["v1", "artifacts", "box:a_1", "state"]));
    assert!(opaque(&["v1", "artifacts", "box:a_1", "state", "k"]));
    assert!(!opaque(&["v1", "artifacts", "box:a_1"]));
}

#[test]
fn paths_lose_the_host_in_every_segment() {
    assert_eq!(
        strip_path("/v1/mates/box:c_1/queue/box:m_2", "box"),
        "/v1/mates/c_1/queue/m_2"
    );
    assert_eq!(
        strip_path("/v1/mates/box%3Ac_1/messages?before=box:m_9&n=5", "box"),
        "/v1/mates/c_1/messages?before=m_9&n=5"
    );
    assert_eq!(strip_path("/v1/terms/t_1/io", "box"), "/v1/terms/t_1/io");
    assert_eq!(segments("/v1/mates/box%3Ac_1")[2], "box:c_1");
}

#[test]
fn only_a_peers_mate_events_go_on() {
    let note = StreamEvent::Notify {
        mate_id: "c_1".into(),
        title: None,
        body: "hi".into(),
    };
    let out = rewrite_event(note, "box").expect("forwarded");
    assert_eq!(event_host(&out).as_deref(), Some("box"));
    assert!(matches!(&out, StreamEvent::Notify { mate_id, .. } if mate_id == "box:c_1"));
    // The hub decides alerts; the peer's settings stay with it.
    let alert = StreamEvent::Alert {
        alert: ttyl_api::api::AlertView {
            id: "al1".into(),
            kind: AlertKind::Note,
            mate_id: Some("c_1".into()),
            title: "t".into(),
            body: "b".into(),
            about: None,
            at: 0,
        },
    };
    assert!(rewrite_event(alert, "box").is_none());
    assert!(rewrite_event(
        StreamEvent::Usage {
            usage: Default::default()
        },
        "box"
    )
    .is_none());
    // A peer that is a hub itself: its peers' mates aren't ours to show.
    assert!(rewrite_event(
        StreamEvent::MateClosed {
            id: "far:c_1".into()
        },
        "box"
    )
    .is_none());
    // Comments and backlog sessions (no mate) are tagged too.
    let comment = StreamEvent::ArtifactComment {
        comment: serde_json::from_value(serde_json::json!({
            "id": "box:cm_1", "artifact_id": "box:a_1", "version": 1, "line": 1,
            "body": "b", "author": "owner", "created_at": 0,
        }))
        .unwrap_or_else(|e| panic!("comment shape: {e}")),
    };
    assert_eq!(event_host(&comment).as_deref(), Some("box"));
    // This ttyld's own events carry no host.
    assert_eq!(
        event_host(&StreamEvent::MateClosed { id: "c_1".into() }),
        None
    );
}

#[test]
fn the_journal_tags_a_peers_events_with_its_host() {
    let j = crate::stream::Journal::new("mac".into());
    j.push(StreamEvent::MateClosed {
        id: "box:c_1".into(),
    });
    j.push(StreamEvent::MateClosed { id: "c_2".into() });
    let (_, start, _) = j.attach(Some((&epoch(&j), 0)));
    let crate::stream::Start::Resume(evs) = start else {
        panic!("expected a resume")
    };
    let f: StreamFrame = serde_json::from_str(&evs[0].json).unwrap();
    assert_eq!(f.host.as_deref(), Some("box"));
    let f: StreamFrame = serde_json::from_str(&evs[1].json).unwrap();
    assert_eq!(f.host, None);
    assert!(!evs[1].json.contains("\"host\""));
}

fn epoch(j: &crate::stream::Journal) -> String {
    match j.hello() {
        StreamEvent::Hello { epoch, .. } => epoch,
        _ => unreachable!(),
    }
}

// ---- a hub and a peer ---------------------------------------------------------

struct NoTailnet;

impl crate::remote::Tailnet for NoTailnet {
    fn status(&self) -> Result<crate::remote::SelfNode, String> {
        Err("no tailnet in tests".into())
    }
    fn whois(&self, _: std::net::IpAddr) -> Result<crate::remote::Peer, String> {
        Err("no tailnet in tests".into())
    }
}

fn new_core(dir: &Path) -> Arc<Core> {
    let core = Core::new(
        Config {
            data_dir: dir.join("data"),
            profiles_dir: dir.join("profiles"),
            memory_dir: dir.join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ManualEngine),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    core.set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
    core.journal();
    // `GET /v1/host` would run the agents' own status commands.
    core.seed_host_agents(vec![]);
    core
}

/// A peer ttyld on 127.0.0.1. Over the tailnet `remote.rs` checks the
/// caller's Tailscale login and token; here a stand-in checks the token
/// the hub got at pairing.
struct Peer {
    core: Arc<Core>,
    remote: Arc<crate::remote::Remote>,
    /// Where the hub connects: a switch in front of the peer that the
    /// test can pull, as if the machine went to sleep.
    port: u16,
    upstream: SocketAddr,
    switch: Option<tokio::task::JoinHandle<()>>,
    _dir: tempfile::TempDir,
}

#[derive(Clone)]
struct PeerAuth {
    remote: Arc<crate::remote::Remote>,
    token: Arc<Mutex<Option<String>>>,
}

async fn pair_route(State(a): State<PeerAuth>, Json(req): Json<PairRequest>) -> Response {
    match a.remote.pair(&req, "owner@example.com") {
        Ok(r) => {
            *a.token.lock().unwrap() = Some(r.token.clone());
            Json(r).into_response()
        }
        Err((s, m)) => error(s, m),
    }
}

async fn check_token(State(a): State<PeerAuth>, req: Request, next: Next) -> Response {
    if req.uri().path() == "/v1/pair" && req.method() == Method::POST {
        return next.run(req).await;
    }
    let want = a.token.lock().unwrap().clone();
    let got = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_owned);
    if want.is_none() || got != want {
        return error(StatusCode::UNAUTHORIZED, "pair first".into());
    }
    if req.method() == Method::DELETE && req.uri().path() == "/v1/pair" {
        let id = a.remote.view().devices.first().map(|d| d.id.clone());
        if let Some(id) = id {
            let _ = a.remote.remove_device(&id);
        }
        *a.token.lock().unwrap() = None;
        return StatusCode::NO_CONTENT.into_response();
    }
    next.run(req).await
}

impl Peer {
    async fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = new_core(dir.path());
        let remote = crate::remote::Remote::new(
            &dir.path().join("data"),
            "Linux Box".into(),
            Arc::new(NoTailnet),
            core.event_sender(),
        );
        remote.set_enabled(true);
        remote.set_node(crate::remote::SelfNode {
            dns_name: "linux-box.tail1.ts.net".into(),
            ips: vec![],
            user_id: 7,
            login: "owner@example.com".into(),
        });
        let auth = PeerAuth {
            remote: Arc::clone(&remote),
            token: Arc::new(Mutex::new(None)),
        };
        let app = Router::new()
            .route("/v1/pair", post(pair_route))
            .with_state(auth.clone())
            .merge(crate::api::router(Arc::clone(&core)))
            .layer(axum::middleware::from_fn_with_state(auth, check_token));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let switch = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = switch.local_addr().unwrap().port();
        let mut p = Peer {
            core,
            remote,
            port,
            upstream,
            switch: None,
            _dir: dir,
        };
        p.switch = Some(tokio::spawn(relay(switch, upstream)));
        p
    }

    fn code(&self) -> String {
        let v = self.remote.start_pairing(DeviceKind::Host).unwrap();
        v.host_pairing.unwrap().code
    }

    /// Pulls the plug: every connection through the switch drops.
    fn unplug(&mut self) {
        if let Some(s) = self.switch.take() {
            s.abort();
        }
    }

    async fn plug_in(&mut self) {
        let mut tries = 0;
        let switch = loop {
            match tokio::net::TcpListener::bind(("127.0.0.1", self.port)).await {
                Ok(l) => break l,
                Err(e) if tries < 50 => {
                    tries += 1;
                    let _ = e;
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                Err(e) => panic!("can't listen again on {}: {e}", self.port),
            }
        };
        self.switch = Some(tokio::spawn(relay(switch, self.upstream)));
    }
}

/// Copies every connection to `to`; aborting it drops them all.
async fn relay(listener: tokio::net::TcpListener, to: SocketAddr) {
    let mut conns = tokio::task::JoinSet::new();
    loop {
        let Ok((mut down, _)) = listener.accept().await else {
            return;
        };
        conns.spawn(async move {
            if let Ok(mut up) = tokio::net::TcpStream::connect(to).await {
                let _ = tokio::io::copy_bidirectional(&mut down, &mut up).await;
            }
        });
    }
}

struct Hub {
    core: Arc<Core>,
    hosts: Arc<Hosts>,
    client: Client,
    dir: tempfile::TempDir,
}

fn fast() -> Timing {
    Timing {
        status_every: Duration::from_millis(150),
        retry_first: Duration::from_millis(50),
        retry_max: Duration::from_millis(200),
        request_timeout: Duration::from_secs(5),
    }
}

impl Hub {
    async fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = new_core(dir.path());
        let hosts = Hosts::new(
            &dir.path().join("data"),
            "Mac".into(),
            core.event_sender(),
            fast(),
        );
        core.set_hosts(Arc::clone(&hosts));
        hosts.start();
        let socket = dir.path().join("hub.sock");
        let (c, s) = (Arc::clone(&core), socket.clone());
        tokio::spawn(async move { crate::serve_socket(c, &s).await });
        for _ in 0..100 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        Hub {
            core,
            hosts,
            client: Client::new(&socket),
            dir,
        }
    }

    async fn add(&self, peer: &Peer) -> PeerView {
        let h: PeerView = self
            .client
            .post(
                "/v1/hosts",
                &AddHost {
                    code: peer.code(),
                    address: format!("127.0.0.1:{}", peer.port),
                    port: None,
                    name: None,
                },
            )
            .await
            .unwrap();
        until("the peer is online", || self.hosts.list()[0].online).await;
        h
    }
}

async fn until(what: &str, mut ok: impl FnMut() -> bool) {
    let start = Instant::now();
    while !ok() {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "waited for {what}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn send_to(id: &str, text: &str) -> SendMessage {
    SendMessage {
        targets: Targets {
            ids: vec![id.into()],
            ..Default::default()
        },
        text: text.into(),
        new_name: None,
        new_workspace: None,
        new_model: None,
        attachments: vec![],
        steer: false,
        at_reset: false,
        via: None,
        route: None,
        backlog: None,
        idempotency_key: None,
        tone: None,
    }
}

fn texts(msgs: &[MessageView]) -> Vec<&str> {
    msgs.iter()
        .filter(|m| m.role == Role::User)
        .map(|m| m.text.as_str())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn pairs_lists_patches_and_removes_a_host() {
    let peer = Peer::start().await;
    let hub = Hub::start().await;
    // A wrong code is refused and pairs nothing.
    peer.code();
    let bad = hub
        .client
        .post::<PeerView>(
            "/v1/hosts",
            &AddHost {
                code: "WRONG000".into(),
                address: format!("127.0.0.1:{}", peer.port),
                port: None,
                name: None,
            },
        )
        .await;
    assert!(bad.unwrap_err().to_string().contains("doesn't match"));
    assert!(hub.hosts.list().is_empty());

    let h = hub.add(&peer).await;
    assert_eq!(h.id, "linux-box");
    assert_eq!(h.name, "Linux Box");
    assert_eq!(h.port, peer.port);
    // The peer knows the hub as a host device.
    let devices = peer.remote.view().devices;
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].kind, DeviceKind::Host);
    assert_eq!(devices[0].name, "Mac");
    // The token is kept on the hub, owner-only, and never shown.
    let saved = std::fs::read_to_string(hub.dir.path().join("data").join(FILE)).unwrap();
    assert!(saved.contains("\"token\""));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(hub.dir.path().join("data").join(FILE))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    let listed = hub
        .client
        .raw(Method::GET, "/v1/hosts", None::<&()>)
        .await
        .unwrap();
    assert!(!String::from_utf8_lossy(&listed).contains("token"));
    until("the host's status", || hub.hosts.list()[0].status.is_some()).await;

    // A blank name is refused before the peer's settings change.
    let blank = hub
        .client
        .request::<PeerView>(
            Method::PATCH,
            "/v1/hosts/linux-box",
            Some(&PatchHost {
                name: Some("  ".into()),
                max_mates: Some(5),
                ..Default::default()
            }),
        )
        .await;
    assert!(blank.is_err());
    assert_ne!(
        crate::host::Settings::load(&peer.core.config().data_dir).max_mates,
        5
    );

    // Renamed here; mode and maximum set on the peer itself.
    let patched: PeerView = hub
        .client
        .request(
            Method::PATCH,
            "/v1/hosts/linux-box",
            Some(&PatchHost {
                name: Some("closet".into()),
                mode: Some(HostMode::Manual),
                max_mates: Some(3),
            }),
        )
        .await
        .unwrap();
    assert_eq!(patched.name, "closet");
    assert_eq!(patched.id, "linux-box", "the id never changes");
    let s = crate::host::Settings::load(&peer.core.config().data_dir);
    assert_eq!((s.mode, s.max_mates), (HostMode::Manual, 3));
    assert_eq!(patched.status.unwrap().max_mates, 3);

    // A hub that restarts finds it again.
    let again = Hosts::new(
        &hub.dir.path().join("data"),
        "Mac".into(),
        hub.core.event_sender(),
        fast(),
    );
    assert_eq!(again.list()[0].name, "closet");

    hub.client
        .raw(Method::DELETE, "/v1/hosts/linux-box", None::<&()>)
        .await
        .unwrap();
    assert!(hub.hosts.list().is_empty());
    assert!(
        peer.remote.view().devices.is_empty(),
        "the peer forgot the hub"
    );
    let gone = hub
        .client
        .raw(Method::DELETE, "/v1/hosts/linux-box", None::<&()>)
        .await;
    assert!(gone.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_peers_mates_show_on_the_hub_and_their_requests_go_to_it() {
    let peer = Peer::start().await;
    let there = peer.core.create(CreateMate::default()).unwrap();
    let hub = Hub::start().await;
    let here = hub.core.create(CreateMate::default()).unwrap();
    hub.add(&peer).await;
    let pid = format!("linux-box:{}", there.id);
    until("the peer's mates", || hub.hosts.mates().len() == 1).await;

    // One list, ids apart.
    let all: Vec<MateView> = hub.client.get("/v1/mates").await.unwrap();
    let ids: Vec<&str> = all.iter().map(|m| m.id.as_str()).collect();
    assert!(ids.contains(&here.id.as_str()));
    assert!(ids.contains(&pid.as_str()));
    let theirs = all.iter().find(|m| m.id == pid).unwrap();
    assert_eq!(theirs.host.as_deref(), Some("linux-box"));
    assert_eq!(all.iter().find(|m| m.id == here.id).unwrap().host, None);

    // Read and changed through the hub, on the peer.
    let one: MateView = hub.client.get(&format!("/v1/mates/{pid}")).await.unwrap();
    assert_eq!(one.id, pid);
    let renamed: MateView = hub
        .client
        .request(
            Method::PATCH,
            &format!("/v1/mates/{pid}"),
            Some(&PatchMate {
                name: Some("builder".into()),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    assert_eq!(renamed.id, pid);
    assert_eq!(
        peer.core.get(&there.id).unwrap().name.as_deref(),
        Some("builder")
    );

    // A message naming both: each gets its own.
    let res: SendResult = hub
        .client
        .post(
            "/v1/messages",
            &SendMessage {
                targets: Targets {
                    ids: vec![here.id.clone(), pid.clone()],
                    ..Default::default()
                },
                ..send_to("", "build it")
            },
        )
        .await
        .unwrap();
    let to: Vec<&str> = res.deliveries.iter().map(|d| d.mate_id.as_str()).collect();
    assert!(to.contains(&here.id.as_str()) && to.contains(&pid.as_str()));
    let msgs: Vec<MessageView> = hub
        .client
        .get(&format!("/v1/mates/{pid}/messages"))
        .await
        .unwrap();
    assert_eq!(texts(&msgs), ["build it"]);
    assert!(msgs
        .iter()
        .all(|m| m.mate_id == pid && m.id.starts_with("linux-box:")));
    assert_eq!(
        texts(&peer.core.messages(&there.id, None, 50).unwrap()),
        ["build it"]
    );

    // Started on the peer by name.
    let made: MateView = hub
        .client
        .post(
            "/v1/mates",
            &CreateMate {
                name: Some("far".into()),
                host: Some("linux-box".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(made.id.starts_with("linux-box:"));
    assert_eq!(made.host.as_deref(), Some("linux-box"));
    assert_eq!(peer.core.list().len(), 2);
    for (host, want) in [("auto", "placement"), ("nowhere", "no host")] {
        let err = hub
            .client
            .post::<MateView>(
                "/v1/mates",
                &CreateMate {
                    host: Some(host.into()),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        assert!(err.to_string().contains(want), "{host}: {err}");
    }

    // A socket (a step's output) is bridged both ways.
    peer.core
        .step_outputs
        .append(&there.id, "toolu_1", "compiling\n")
        .unwrap();
    let mut ws = hub
        .client
        .ws(&format!("/v1/mates/{pid}/steps/toolu_1/output"))
        .await
        .unwrap();
    assert_eq!(next_bin(&mut ws).await, "compiling\n");
    peer.core
        .step_outputs
        .append(&there.id, "toolu_1", "3 passed\n")
        .unwrap();
    assert_eq!(next_bin(&mut ws).await, "3 passed\n");

    // Archived on the peer: gone from the hub too.
    let made_id = made.id.clone();
    hub.client
        .raw(
            Method::POST,
            &format!("/v1/mates/{made_id}/archive"),
            None::<&()>,
        )
        .await
        .unwrap();
    until("the archived mate leaves", || {
        !hub.hosts.mates().iter().any(|m| m.id == made_id)
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_offline_peer_is_unreachable_holds_messages_and_resumes() {
    let mut peer = Peer::start().await;
    let there = peer.core.create(CreateMate::default()).unwrap();
    let hub = Hub::start().await;
    let mut frames = hub
        .client
        .stream_from(&StreamCursor::default())
        .await
        .unwrap();
    hub.add(&peer).await;
    let pid = format!("linux-box:{}", there.id);

    // Its events reach the hub's clients tagged with the host.
    peer.core
        .patch(
            &there.id,
            PatchMate {
                name: Some("early".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let frame = next_matching(
        &mut frames,
        |f| matches!(&f.event, StreamEvent::Mate { mate } if mate.name.as_deref() == Some("early")),
    )
    .await;
    assert_eq!(frame.host.as_deref(), Some("linux-box"));
    let StreamEvent::Mate { mate } = frame.event else {
        unreachable!()
    };
    assert_eq!(mate.id, pid);

    // The machine sleeps.
    peer.unplug();
    let frame = next_matching(
        &mut frames,
        |f| matches!(&f.event, StreamEvent::Mate { mate } if mate.status == Status::Unreachable),
    )
    .await;
    let StreamEvent::Mate { mate } = frame.event else {
        unreachable!()
    };
    assert_eq!(mate.id, pid);
    assert_eq!(mate.status_note.as_deref(), Some("Linux Box is offline"));
    assert!(!hub.hosts.list()[0].online);
    let one: MateView = hub.client.get(&format!("/v1/mates/{pid}")).await.unwrap();
    assert_eq!(one.status, Status::Unreachable);

    // A message to it waits on the hub, in its queue.
    let res: SendResult = hub
        .client
        .post("/v1/messages", &send_to(&pid, "while you slept"))
        .await
        .unwrap();
    assert_eq!(res.deliveries[0].mate_id, pid);
    let held = res.deliveries[0].msg_id.clone();
    assert_eq!(hub.hosts.list()[0].queued, 1);
    let one: MateView = hub.client.get(&format!("/v1/mates/{pid}")).await.unwrap();
    assert_eq!(one.queued.len(), 1);
    assert_eq!(one.queued[0].id, held);
    assert!(texts(&peer.core.messages(&there.id, None, 50).unwrap()).is_empty());
    // One it can take back before it goes.
    let res: SendResult = hub
        .client
        .post("/v1/messages", &send_to(&pid, "never mind"))
        .await
        .unwrap();
    hub.client
        .raw(
            Method::DELETE,
            &format!("/v1/mates/{pid}/queue/{}", res.deliveries[0].msg_id),
            None::<&()>,
        )
        .await
        .unwrap();
    assert_eq!(hub.hosts.list()[0].queued, 1);
    // Kept across a hub restart.
    let saved = std::fs::read_to_string(hub.dir.path().join("data").join(FILE)).unwrap();
    assert!(saved.contains("while you slept") && !saved.contains("never mind"));

    // Meanwhile, on the peer: a rename, and a note that only its journal
    // keeps (a snapshot has none).
    peer.core
        .patch(
            &there.id,
            PatchMate {
                name: Some("late".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let _ = peer.core.event_sender().send(StreamEvent::Notify {
        mate_id: there.id.clone(),
        title: None,
        body: "done while away".into(),
    });

    // Back: what it missed comes from the peer's journal, and the held
    // message goes out.
    peer.plug_in().await;
    let frame = next_matching(
        &mut frames,
        |f| matches!(&f.event, StreamEvent::Mate { mate } if mate.name.as_deref() == Some("late")),
    )
    .await;
    assert_eq!(frame.host.as_deref(), Some("linux-box"));
    let frame = next_matching(
        &mut frames,
        |f| matches!(&f.event, StreamEvent::Notify { body, .. } if body == "done while away"),
    )
    .await;
    assert!(matches!(&frame.event, StreamEvent::Notify { mate_id, .. } if *mate_id == pid));
    until("the held message goes", || hub.hosts.list()[0].queued == 0).await;
    assert_eq!(
        texts(&peer.core.messages(&there.id, None, 50).unwrap()),
        ["while you slept"]
    );
    until("the mate is reachable", || {
        !hub.hosts.mates().is_empty()
            && hub.hosts.mates().iter().all(|m| {
                // What's queued now is the peer's own: its session never
                // connects in tests.
                m.status != Status::Unreachable
                    && m.queued.iter().all(|q| !q.id.starts_with("held_"))
            })
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_peers_asks_and_errors_go_through_the_hubs_alerts() {
    let peer = Peer::start().await;
    let there = peer.core.create(CreateMate::default()).unwrap();
    let hub = Hub::start().await;
    let mut frames = hub
        .client
        .stream_from(&StreamCursor::default())
        .await
        .unwrap();
    hub.add(&peer).await;
    let pid = format!("linux-box:{}", there.id);
    until("the peer's mates", || hub.hosts.mates().len() == 1).await;

    let send = peer.core.event_sender();
    let _ = send.send(StreamEvent::Notify {
        mate_id: there.id.clone(),
        title: Some("tests".into()),
        body: "3 failed".into(),
    });
    let mut errored = peer.core.get(&there.id).unwrap();
    errored.status = Status::Error;
    errored.status_note = Some("the session crashed".into());
    let _ = send.send(StreamEvent::Mate { mate: errored });
    let _ = send.send(StreamEvent::Approval {
        approval: ApprovalView {
            id: "ap_1".into(),
            mate_id: there.id.clone(),
            tool_name: "Bash".into(),
            description: "run".into(),
            input_preview: "rm -rf build".into(),
            created_at: 0,
            folder: None,
            changes: None,
            reaches: None,
        },
    });

    // Exactly one alert each, from the hub, about the hub's id.
    let mut alerts = vec![];
    let deadline = Instant::now() + Duration::from_secs(5);
    while alerts.len() < 3 && Instant::now() < deadline {
        if let Ok(Some(Ok(f))) =
            tokio::time::timeout(Duration::from_millis(500), frames.next()).await
        {
            if let StreamEvent::Alert { alert } = f.event {
                alerts.push(alert);
            }
        }
    }
    // Nothing more trails in (the peer's own alerts stay there). Other
    // events (the host's load) keep coming, so this looks for a while.
    let quiet = Instant::now() + Duration::from_millis(800);
    while let Ok(Some(Ok(f))) = tokio::time::timeout_at(quiet.into(), frames.next()).await {
        if let StreamEvent::Alert { alert } = f.event {
            alerts.push(alert);
        }
    }
    let kinds: Vec<AlertKind> = alerts.iter().map(|a| a.kind).collect();
    assert_eq!(
        kinds,
        [AlertKind::Note, AlertKind::Error, AlertKind::Approval],
        "{alerts:?}"
    );
    assert!(alerts
        .iter()
        .all(|a| a.mate_id.as_deref() == Some(pid.as_str())));
    assert!(alerts.iter().all(|a| a.id.starts_with("al")));
    assert_eq!(alerts[2].about.as_deref(), Some("linux-box:ap_1"));
    let pending: Vec<ApprovalView> = hub.client.get("/v1/approvals").await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].mate_id, pid);

    // Forgetting the host leaves no ghost approval behind.
    hub.client
        .raw(Method::DELETE, "/v1/hosts/linux-box", None::<&()>)
        .await
        .unwrap();
    let frame = next_matching(
        &mut frames,
        |f| matches!(&f.event, StreamEvent::ApprovalResolved { id, .. } if id == "linux-box:ap_1"),
    )
    .await;
    assert!(
        matches!(&frame.event, StreamEvent::ApprovalResolved { mate_id, .. } if *mate_id == pid)
    );
    next_matching(
        &mut frames,
        |f| matches!(&f.event, StreamEvent::MateClosed { id } if *id == pid),
    )
    .await;
    let pending: Vec<ApprovalView> = hub.client.get("/v1/approvals").await.unwrap();
    assert!(pending.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_held_for_several_mates_reaches_each() {
    let mut peer = Peer::start().await;
    let a = peer.core.create(CreateMate::default()).unwrap();
    let b = peer.core.create(CreateMate::default()).unwrap();
    let hub = Hub::start().await;
    hub.add(&peer).await;
    until("the peer's mates", || hub.hosts.mates().len() == 2).await;
    peer.unplug();
    until("the peer is offline", || !hub.hosts.list()[0].online).await;

    let ids = [format!("linux-box:{}", a.id), format!("linux-box:{}", b.id)];
    let res: SendResult = hub
        .client
        .post(
            "/v1/messages",
            &SendMessage {
                targets: Targets {
                    ids: ids.to_vec(),
                    ..Default::default()
                },
                backlog: None,
                idempotency_key: Some("k1".into()),
                ..send_to("", "both of you")
            },
        )
        .await
        .unwrap();
    assert_eq!(res.deliveries.len(), 2);
    assert_eq!(hub.hosts.list()[0].queued, 2);

    peer.plug_in().await;
    until("both held messages go", || hub.hosts.list()[0].queued == 0).await;
    for m in [&a, &b] {
        assert_eq!(
            texts(&peer.core.messages(&m.id, None, 50).unwrap()),
            ["both of you"],
            "{}",
            m.id
        );
    }
}

async fn next_matching<S>(frames: &mut S, mut want: impl FnMut(&StreamFrame) -> bool) -> StreamFrame
where
    S: futures_util::Stream<Item = Result<StreamFrame, StreamError>> + Unpin,
{
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, frames.next()).await {
            Ok(Some(Ok(f))) if want(&f) => return f,
            Ok(Some(Ok(_))) => {}
            other => panic!("no such frame: {other:?}"),
        }
    }
}

async fn next_bin<S, E>(ws: &mut S) -> String
where
    S: futures_util::Stream<Item = Result<WsMessage, E>> + Unpin,
    E: std::fmt::Debug,
{
    match tokio::time::timeout(Duration::from_secs(5), ws.next()).await {
        Ok(Some(Ok(WsMessage::Binary(b)))) => String::from_utf8_lossy(&b).into_owned(),
        other => panic!("no output: {other:?}"),
    }
}

// ---- workspaces on peers (docs/HOSTS.md, phase 5) -----------------------------

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {out:?}");
}

/// Canonical path without Windows' `\\?\` verbatim prefix, which `git`
/// rejects in local clone URLs and `git worktree add` targets.
fn real(p: &Path) -> PathBuf {
    let p = p.canonicalize().unwrap();
    #[cfg(windows)]
    if let Some(s) = p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        return PathBuf::from(s);
    }
    p
}

fn checkout(dir: &Path, origin: &str) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q"]);
    git(dir, &["commit", "-q", "--allow-empty", "-m", "first"]);
    git(dir, &["remote", "add", "origin", origin]);
    real(dir)
}

fn dirs(core: &Arc<Core>, n: u32, dirs: &[&Path], worktrees: bool) {
    core.put_workspace(
        n,
        ttyl_api::api::PutWorkspace {
            dirs: Some(dirs.iter().map(|d| d.display().to_string()).collect()),
            worktrees: Some(worktrees),
            ..Default::default()
        },
    )
    .unwrap();
}

#[test]
fn workspace_numbers_swap_and_links_open_over_ssh() {
    let mut v = serde_json::json!({
        "workspace": 2, "n": 2,
        "mates": [{"id": "c_1", "workspace": 3}, {"id": "c_2", "workspace": 9}],
        "session": {"workspace": "2"},
    });
    map_workspaces(&mut v, &|w| (w == 2).then_some(5).or((w == 3).then_some(6)));
    assert_eq!(v["workspace"], 5);
    assert_eq!(v["n"], 2, "only `workspace` keys");
    assert_eq!(v["mates"][0]["workspace"], 6);
    assert_eq!(v["mates"][1]["workspace"], 9, "unknown numbers stay");
    assert_eq!(v["session"]["workspace"], "2");

    assert_eq!(
        remote_link("box.tail.ts.net", "/home/me/ttyl/mates/c_1"),
        "vscode://vscode-remote/ssh-remote+box.tail.ts.net/home/me/ttyl/mates/c_1"
    );
    assert_eq!(
        remote_link("box", "/home/me/My Code/#1"),
        "vscode://vscode-remote/ssh-remote+box/home/me/My%20Code/%231"
    );
    assert_eq!(
        remote_link("win", "C:\\Users\\me\\code"),
        "vscode://vscode-remote/ssh-remote+win/C:/Users/me/code"
    );
    assert_eq!(
        remote_link("win", r"\\?\C:\Users\me\code"),
        "vscode://vscode-remote/ssh-remote+win/C:/Users/me/code"
    );
}

#[test]
fn host_query_allowlist_only_permits_explicit_routes() {
    for (method, path) in [
        (Method::POST, "/v1/previews"),
        (Method::GET, "/v1/workspaces/1"),
        (Method::GET, "/v1/workspaces/5/browser"),
        (Method::GET, "/v1/workspaces/5/routes"),
        (Method::GET, "/v1/workspaces/5/memory"),
        (Method::GET, "/v1/workspaces/5/team"),
    ] {
        assert!(allows_host_query(&method, path), "{method} {path}");
    }
    for (method, path) in [
        (Method::DELETE, "/v1/pair"),
        (Method::POST, "/v1/pair"),
        (Method::POST, "/v1/mates"),
        (Method::GET, "/v1/mates"),
        (Method::POST, "/v1/workspaces/place"),
        (Method::GET, "/v1/workspaces/place"),
        (Method::PUT, "/v1/workspaces/5"),
        (Method::DELETE, "/v1/workspaces/5"),
        (Method::GET, "/v1/hosts"),
        (Method::DELETE, "/v1/hosts/linux-box"),
        (Method::GET, "/v1/previews"),
    ] {
        assert!(!allows_host_query(&method, path), "{method} {path}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_mate_on_a_peer_works_in_its_copy_of_the_hubs_workspace() {
    let peer = Peer::start().await;
    let hub = Hub::start().await;
    let tmp = tempfile::tempdir().unwrap();
    let root = real(tmp.path());
    // The same repository on both machines, at different paths and by
    // different spellings of its remote.
    let mine = checkout(&root.join("mac/app"), "git@github.com:acme/app.git");
    let theirs = checkout(&root.join("box/app"), "https://github.com/acme/app");
    dirs(&peer.core, 1, &[&theirs], false);
    dirs(&hub.core, 5, &[&mine], true);
    // And a plain folder, which only the Mac has.
    let notes = root.join("mac/notes");
    std::fs::create_dir_all(&notes).unwrap();
    dirs(&hub.core, 6, &[&notes], false);

    let hosts = |n: u32| hub.core.workspace(n).unwrap().hosts;
    assert_eq!(hosts(5), [LOCAL_HOST], "no peers yet");
    hub.add(&peer).await;
    assert_eq!(hosts(5), [LOCAL_HOST, "linux-box"]);
    assert_eq!(hosts(6), [LOCAL_HOST], "a plain folder stays on its host");
    let listed: Vec<ttyl_api::api::WorkspaceView> = hub.client.get("/v1/workspaces").await.unwrap();
    let five = listed.iter().find(|w| w.n == 5).unwrap();
    assert_eq!(five.hosts, [LOCAL_HOST, "linux-box"]);

    // Starting a mate there places the workspace on the peer first: the
    // peer's checkout, the hub's worktree choice, a number of its own.
    let made: MateView = hub
        .client
        .post(
            "/v1/mates",
            &CreateMate {
                workspace: Some(5),
                host: Some("linux-box".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(made.workspace, 5, "the hub's number");
    let own = made.id.strip_prefix("linux-box:").unwrap().to_owned();
    let there = peer.core.get(&own).unwrap();
    assert_ne!(there.workspace, 5);
    let ws = peer.core.workspace(there.workspace).unwrap();
    let theirs_canon = theirs.canonicalize().unwrap();
    assert_eq!(ws.dirs, [theirs_canon.display().to_string()]);
    assert!(ws.worktrees);
    // On the hub's list and stream, and when read, it's in workspace 5.
    until("the peer's mate shows", || {
        hub.hosts
            .mates()
            .iter()
            .any(|m| m.id == made.id && m.workspace == 5)
    })
    .await;
    let one: MateView = hub
        .client
        .get(&format!("/v1/mates/{}", made.id))
        .await
        .unwrap();
    assert_eq!(one.workspace, 5);
    // A second mate reuses the peer's workspace.
    let second: MateView = hub
        .client
        .post(
            "/v1/mates",
            &CreateMate {
                workspace: Some(5),
                host: Some("linux-box".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let own2 = second.id.strip_prefix("linux-box:").unwrap();
    assert_eq!(peer.core.get(own2).unwrap().workspace, there.workspace);
    // The hub remembers the numbers across restarts.
    let saved = std::fs::read_to_string(hub.dir.path().join("data").join(FILE)).unwrap();
    assert!(saved.contains("\"workspaces\""), "{saved}");

    // Its set: a worktree of the peer's checkout, and a link that opens it
    // there over SSH.
    let set: MateSet = hub
        .client
        .get(&format!("/v1/mates/{}/set", made.id))
        .await
        .unwrap();
    assert_eq!(set.repos[0].source, theirs_canon.display().to_string());
    assert_eq!(
        set.remote.as_deref(),
        Some(remote_link("127.0.0.1", &set.root).as_str())
    );

    // The plain folder's workspace can't go; `local` is the hub itself.
    let err = hub
        .client
        .post::<MateView>(
            "/v1/mates",
            &CreateMate {
                workspace: Some(6),
                host: Some("linux-box".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert!(
        err.to_string().contains("runs only on this machine"),
        "{err}"
    );
    let here: MateView = hub
        .client
        .post(
            "/v1/mates",
            &CreateMate {
                host: Some(LOCAL_HOST.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(here.host, None);

    // `?host=`: a workspace, read on the peer by the hub's number (as its
    // browser is), an image there, and nowhere else.
    let far: ttyl_api::api::WorkspaceView = hub
        .client
        .get("/v1/workspaces/5?host=linux-box")
        .await
        .unwrap();
    assert_eq!(far.dirs, [theirs_canon.display().to_string()]);
    for (path, want) in [
        ("/v1/workspaces/6?host=linux-box", "no mates on Linux Box"),
        ("/v1/workspaces/5?host=nowhere", "no host nowhere"),
    ] {
        let err = hub
            .client
            .get::<ttyl_api::api::WorkspaceView>(path)
            .await
            .unwrap_err();
        assert!(err.to_string().contains(want), "{path}: {err}");
    }
    let shot = theirs.join("shot.png");
    std::fs::write(&shot, b"\x89PNG\r\n\x1a\n").unwrap();
    let pv: ttyl_api::api::Preview = hub
        .client
        .post(
            "/v1/previews?host=linux-box",
            &ttyl_api::api::PreviewIn {
                path: shot.display().to_string(),
            },
        )
        .await
        .unwrap();
    assert_eq!(pv.mime, "image/png");

    // Non-allowlisted routes reject `?host=` without forwarding to the peer.
    let err = hub
        .client
        .raw(Method::DELETE, "/v1/pair?host=linux-box", None::<&()>)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("doesn't take ?host="), "{err}");
    assert_eq!(peer.remote.view().devices.len(), 1, "peer must stay paired");
    let mates_before = peer.core.list().len();
    let err = hub
        .client
        .post::<MateView>("/v1/mates?host=linux-box", &CreateMate::default())
        .await
        .unwrap_err();
    assert!(err.to_string().contains("doesn't take ?host="), "{err}");
    assert_eq!(peer.core.list().len(), mates_before);
    let err = hub
        .client
        .raw(
            Method::POST,
            "/v1/workspaces/place?host=linux-box",
            Some(&serde_json::json!({
                "key": "evil:1", "repos": [], "worktrees": false, "context": ""
            })),
        )
        .await
        .unwrap_err();
    assert!(err.to_string().contains("doesn't take ?host="), "{err}");

    // A file the mate sent, and an artifact's changes: by their ids.
    let fid = peer.core.seed_file(&own, "shot.png", &shot);
    let bytes = hub
        .client
        .raw(
            Method::GET,
            &format!("/v1/files/linux-box:{fid}"),
            None::<&()>,
        )
        .await
        .unwrap();
    assert_eq!(&bytes[..], b"\x89PNG\r\n\x1a\n");
    let page = theirs.join("plan.md");
    let (aid, _) = peer
        .core
        .publish_artifact(&own, &page, b"one\n", None)
        .unwrap();
    peer.core
        .publish_artifact(&own, &page, b"two\n", None)
        .unwrap();
    let changes: ttyl_api::api::ArtifactChanges = hub
        .client
        .get(&format!(
            "/v1/artifacts/linux-box:{aid}/changes?from=1&to=2"
        ))
        .await
        .unwrap();
    assert!(changes.diff.contains("-one") && changes.diff.contains("+two"));
}

/// Sets up a bare git remote and two checkouts (hub and peer) whose `origin`
/// URL is `https://github.com/acme/app` rewritten via `url.<bare>.insteadOf`
/// so `git push` and `git fetch` work completely offline.
fn paired_git_repos(root: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let git = |dir: &Path, args: &[&str]| {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} in {}: {}",
            args,
            dir.display(),
            String::from_utf8_lossy(&out.stderr)
        );
    };
    let bare = root.join("remote.git");
    std::fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-b", "main"]);
    let bare_url = format!("file://{}", bare.display().to_string().replace('\\', "/"));
    let fake_origin = "https://github.com/acme/app";

    let mine = root.join("mac/app");
    std::fs::create_dir_all(&mine).unwrap();
    git(&mine, &["init", "-b", "main"]);
    git(&mine, &["config", "user.name", "test"]);
    git(&mine, &["config", "user.email", "test@local"]);
    git(&mine, &["config", "core.autocrlf", "false"]);
    git(&mine, &["remote", "add", "origin", fake_origin]);
    git(
        &mine,
        &["config", &format!("url.{bare_url}.insteadOf"), fake_origin],
    );
    std::fs::write(mine.join("README.md"), "hello\n").unwrap();
    git(&mine, &["add", "README.md"]);
    git(&mine, &["commit", "-m", "init"]);
    git(&mine, &["push", "-u", "origin", "main"]);

    let theirs = root.join("box/app");
    std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
    git(root, &["clone", &bare_url, &theirs.display().to_string()]);
    git(&theirs, &["config", "user.name", "test"]);
    git(&theirs, &["config", "user.email", "test@local"]);
    git(&theirs, &["config", "core.autocrlf", "false"]);
    git(&theirs, &["remote", "set-url", "origin", fake_origin]);
    git(
        &theirs,
        &["config", &format!("url.{bare_url}.insteadOf"), fake_origin],
    );
    git(&theirs, &["fetch", "origin"]);

    (bare, mine, theirs)
}

fn send_one(id: &str, text: &str) -> SendMessage {
    SendMessage {
        targets: Targets {
            ids: vec![id.to_owned()],
            names: vec![],
            all: false,
        },
        text: text.to_owned(),
        new_name: None,
        new_workspace: None,
        new_model: None,
        attachments: vec![],
        steer: false,
        at_reset: false,
        via: None,
        route: None,
        backlog: None,
        idempotency_key: None,
        tone: None,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_a_claude_mate_pushes_wip_copies_transcript_resumes_and_audits() {
    let peer = Peer::start().await;
    let hub = Hub::start().await;
    let tmp = tempfile::tempdir().unwrap();
    let root = real(tmp.path());

    let hub_claude = root.join("claude-hub");
    let peer_claude = root.join("claude-peer");
    hub.core.set_claude_home(hub_claude.clone());
    peer.core.set_claude_home(peer_claude.clone());

    let (_bare, mine, theirs) = paired_git_repos(&root);
    dirs(&peer.core, 1, &[&theirs], false);
    dirs(&hub.core, 5, &[&mine], true);
    hub.add(&peer).await;

    // Create a Claude mate on the hub in workspace 5.
    let orig: MateView = hub
        .client
        .post(
            "/v1/mates",
            &CreateMate {
                name: Some("worker".into()),
                workspace: Some(5),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(orig.host, None);
    hub.core.wait_started(&orig.id, Duration::from_secs(10));

    // Write an uncommitted WIP file in the mate's worktree.
    let orig_cwd = hub.core.mate_cwd(&orig.id).unwrap();
    std::fs::write(orig_cwd.join("wip.txt"), "work in progress\n").unwrap();

    // Seed a Claude Code session UUID + JSONL transcript under hub's claude_home.
    let uuid = "11111111-2222-3333-4444-555555555555";
    let sdk_dir = hub.dir.path().join("data/mates").join(&orig.id).join("sdk");
    std::fs::create_dir_all(&sdk_dir).unwrap();
    std::fs::write(sdk_dir.join("session"), uuid).unwrap();
    let slug = crate::core::scan::claude::slug(&orig_cwd);
    let proj_dir = hub_claude.join("projects").join(&slug);
    std::fs::create_dir_all(&proj_dir).unwrap();
    let jsonl = format!(
        "{}\n",
        serde_json::json!({"type": "user", "cwd": orig_cwd.display().to_string(), "sessionId": uuid, "message": {"content": "fix it"}})
    );
    std::fs::write(proj_dir.join(format!("{uuid}.jsonl")), &jsonl).unwrap();

    // Move the mate from hub -> linux-box.
    let moved: MateView = hub
        .client
        .post(
            &format!("/v1/mates/{}/move", orig.id),
            &MoveMate {
                host: "linux-box".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(moved.host.as_deref(), Some("linux-box"));
    assert_eq!(moved.workspace, 5);
    assert_eq!(moved.name.as_deref(), Some("worker"));

    let peer_id = moved.id.strip_prefix("linux-box:").unwrap().to_owned();
    peer.core.wait_started(&peer_id, Duration::from_secs(10));

    // 1. Old mate on hub is closed.
    assert!(
        hub.core.list().iter().all(|m| m.id != orig.id),
        "old mate should be closed on hub"
    );

    // 2. WIP file was committed, pushed, and checked out on peer's worktree.
    let peer_cwd = peer.core.mate_cwd(&peer_id).unwrap();
    assert_eq!(
        std::fs::read_to_string(peer_cwd.join("wip.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "work in progress\n"
    );

    // 3. Claude JSONL transcript was copied with rewritten cwd and sdk/session is set for --resume.
    let peer_slug = crate::core::scan::claude::slug(&peer_cwd);
    let peer_jsonl_path = peer_claude
        .join("projects")
        .join(&peer_slug)
        .join(format!("{uuid}.jsonl"));
    let peer_jsonl = std::fs::read_to_string(&peer_jsonl_path).expect("peer transcript copied");
    assert!(
        peer_jsonl.contains(&peer_cwd.display().to_string().replace('\\', "\\\\")),
        "cwd should be rewritten to peer worktree: {peer_jsonl}"
    );
    let peer_resume = peer
        ._dir
        .path()
        .join("data/mates")
        .join(&peer_id)
        .join("sdk/session");
    assert_eq!(std::fs::read_to_string(&peer_resume).unwrap(), uuid);

    // 4. Audit log recorded the move.
    let audit: Vec<ttyl_api::api::HostAuditEntry> =
        hub.client.get("/v1/hosts/audit").await.unwrap();
    assert!(
        audit
            .iter()
            .any(|e| e.kind == "host_mate_move" && e.host == "linux-box"),
        "expected host_mate_move in audit: {audit:?}"
    );

    // 5. Move the mate BACK from linux-box -> local (hub).
    std::fs::write(peer_cwd.join("peer-edit.txt"), "edited on peer\n").unwrap();
    let back: MateView = hub
        .client
        .post(
            &format!("/v1/mates/{}/move", moved.id),
            &MoveMate {
                host: LOCAL_HOST.into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(back.host, None);
    assert_eq!(back.workspace, 5);
    hub.core.wait_started(&back.id, Duration::from_secs(10));
    let back_cwd = hub.core.mate_cwd(&back.id).unwrap();
    assert_eq!(
        std::fs::read_to_string(back_cwd.join("peer-edit.txt")).unwrap(),
        "edited on peer\n"
    );
    assert!(
        peer.core.list().iter().all(|m| m.id != peer_id),
        "peer mate should be closed after moving back to hub"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_non_resumable_agent_starts_fresh_with_handoff_summary() {
    let peer = Peer::start().await;
    let hub = Hub::start().await;
    let tmp = tempfile::tempdir().unwrap();
    let root = real(tmp.path());

    let (_bare, mine, theirs) = paired_git_repos(&root);
    dirs(&peer.core, 1, &[&theirs], false);
    dirs(&hub.core, 5, &[&mine], true);
    hub.add(&peer).await;

    // Create a Codex mate (cannot resume via Claude JSONL).
    let orig: MateView = hub
        .client
        .post(
            "/v1/mates",
            &CreateMate {
                name: Some("codex-dev".into()),
                model: Some("codex".into()),
                workspace: Some(5),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    hub.core.wait_started(&orig.id, Duration::from_secs(10));

    // Seed a user + mate exchange in the hub DB so summary has content.
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = hub
        .core
        .channel_hello(&orig.id, &hub.core.test_secret(&orig.id), tx)
        .unwrap();
    let sent = hub
        .core
        .send(send_one(&orig.id, "refactor the parser"))
        .unwrap();
    let msg_id = sent.deliveries[0].msg_id.clone();
    hub.core.channel_frame(
        &orig.id,
        conn,
        ttyl_api::channel::ChannelFrame::Reply {
            req: 1,
            text: "Started splitting the lexer and AST.".into(),
            msg_id: Some(msg_id),
            options: vec![],
            speak: None,
        },
    );

    let moved: MateView = hub
        .client
        .post(
            &format!("/v1/mates/{}/move", orig.id),
            &MoveMate {
                host: "linux-box".into(),
            },
        )
        .await
        .unwrap();
    let peer_id = moved.id.strip_prefix("linux-box:").unwrap().to_owned();
    peer.core.wait_started(&peer_id, Duration::from_secs(10));

    // No codex resume file written on target.
    let peer_resume = peer
        ._dir
        .path()
        .join("data/mates")
        .join(&peer_id)
        .join("sdk/codex-thread");
    assert!(!peer_resume.exists(), "codex should start fresh");

    // Target mate delivers the queued handoff summary when its worker connects.
    let (ptx, mut prx) = tokio::sync::mpsc::unbounded_channel();
    let _pconn = peer
        .core
        .channel_hello(&peer_id, &peer.core.test_secret(&peer_id), ptx)
        .unwrap();
    let mut delivered = Vec::new();
    while let Ok(frame) = prx.try_recv() {
        if let ttyl_api::channel::DaemonFrame::Event { content, .. } = frame {
            delivered.push(content);
        }
    }
    assert!(
        delivered
            .iter()
            .any(|text| text.contains("refactor the parser")
                && text.contains("could not be resumed natively")),
        "expected handoff summary delivered to target worker: {delivered:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_mate_rejects_same_host_and_unknown_host() {
    let peer = Peer::start().await;
    let hub = Hub::start().await;
    hub.add(&peer).await;

    let local: MateView = hub
        .client
        .post("/v1/mates", &CreateMate::default())
        .await
        .unwrap();

    // Moving local mate to local is rejected.
    let err = hub
        .client
        .post::<MateView>(
            &format!("/v1/mates/{}/move", local.id),
            &MoveMate {
                host: LOCAL_HOST.into(),
            },
        )
        .await
        .unwrap_err();
    assert!(err.to_string().contains("already on that host"), "{err}");

    // Moving to unknown host is rejected.
    let err = hub
        .client
        .post::<MateView>(
            &format!("/v1/mates/{}/move", local.id),
            &MoveMate {
                host: "nonexistent".into(),
            },
        )
        .await
        .unwrap_err();
    assert!(err.to_string().contains("no host nonexistent"), "{err}");
}

#[tokio::test(flavor = "multi_thread")]
async fn export_waits_for_active_turn_to_finish() {
    let hub = Hub::start().await;
    let mate: MateView = hub
        .client
        .post("/v1/mates", &CreateMate::default())
        .await
        .unwrap();
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = hub
        .core
        .channel_hello(&mate.id, &hub.core.test_secret(&mate.id), tx)
        .unwrap();
    let sent = hub.core.send(send_one(&mate.id, "do work")).unwrap();
    let msg_id = sent.deliveries[0].msg_id.clone();
    assert_eq!(hub.core.get(&mate.id).unwrap().status, Status::Running);

    // Export times out if the turn stays active past the wait limit.
    let err = hub
        .core
        .export_mate_with_timeout(&mate.id, ExportMate::default(), Duration::from_millis(150))
        .await
        .unwrap_err();
    assert!(err.to_string().contains("still in a turn"), "{err}");

    // Export succeeds once the active turn finishes.
    let core = Arc::clone(&hub.core);
    let mid = mate.id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(120)).await;
        core.channel_frame(
            &mid,
            conn,
            ttyl_api::channel::ChannelFrame::Reply {
                req: 1,
                text: "done".into(),
                msg_id: Some(msg_id),
                options: vec![],
                speak: None,
            },
        );
    });
    let exported = hub
        .core
        .export_mate_with_timeout(&mate.id, ExportMate::default(), Duration::from_secs(5))
        .await
        .unwrap();
    assert!(exported
        .summary
        .as_deref()
        .is_some_and(|s| s.contains("do work") && s.contains("done")));
}
