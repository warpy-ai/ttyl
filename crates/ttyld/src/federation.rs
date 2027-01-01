//! Hosts on the hub (docs/HOSTS.md, phase 3): the peers this ttyld paired
//! with, their mates beside its own, and requests for those mates passed
//! on to the peer that runs them.
//!
//! - The peers live in `data_dir/hosts.json`, with the token each gave at
//!   pairing (the file is the owner's alone).
//! - For each peer the hub keeps one `/v1/stream` open, resuming with
//!   `?epoch=&since=` after a drop. The peer's mate events go out on the
//!   hub's own stream with every id prefixed `{host}:`, so ids from two
//!   machines never clash, and through the hub's alert rules.
//! - A request whose path names a prefixed id goes to that peer, with the
//!   prefix taken off and the hub's token on; the answer comes back with
//!   the prefix put on. WebSockets (terminals) are bridged.
//! - A peer that drops shows its mates as `unreachable`. Messages sent to
//!   them wait in `hosts.json` and go out once it is back.
//! - A mate started on a peer runs in the peer's own copy of the hub's
//!   workspace (core/placed.rs). The hub remembers which of the peer's
//!   workspace numbers stands for which of its own, and swaps every
//!   `workspace` number on the way through. `?host={id}` forwards only
//!   explicitly allowlisted host-targeted routes (image previews and
//!   read-only workspace views).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{Message as AxMsg, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::broadcast;
use ttyl_api::api::{
    AddHost, ApprovalView, CreateMate, Delivery, DeviceKind, ErrorBody, ExportMate, ExportedMate,
    HostView, MateSet, MateView, MoveMate, PairRequest, PairResponse, PatchHost, PatchHostSettings,
    PeerView, PlacedWorkspace, QueuedMessage, ReceiveMate, SendMessage, SendResult, StreamEvent,
    LOCAL_HOST,
};
use ttyl_api::Status;
use ttyl_client::{Bytes, Client, StreamCursor, StreamError, WsMessage};

use crate::core::{Core, CoreError};
use crate::util::now_ms;

/// The peers, in ttyld's data folder.
pub const FILE: &str = "hosts.json";
/// Between a peer's id and its own id for a mate, message, term….
pub const SEP: char = ':';
/// The longest a proxied body may be.
const MAX_BODY: usize = 64 * 1024 * 1024;
/// How long a peer may take to place a workspace: it may clone.
const PLACE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// How long an export or receive step may take during a mate move (waiting
/// for an active turn, pushing WIP, or fetching branches).
const MOVE_TIMEOUT: Duration = Duration::from_secs(6 * 60);

/// How often the hub reads a peer's `GET /v1/host`, which also tells it
/// the peer is still there; and the longest it waits between tries to
/// reconnect.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub status_every: Duration,
    pub retry_first: Duration,
    pub retry_max: Duration,
    /// How long one request to a peer may take before it counts as down.
    pub request_timeout: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            status_every: Duration::from_secs(30),
            retry_first: Duration::from_secs(1),
            retry_max: Duration::from_secs(30),
            request_timeout: Duration::from_secs(30),
        }
    }
}

// ---- saved ----------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SavedPeer {
    id: String,
    name: String,
    address: String,
    port: u16,
    /// From the peer's `POST /v1/pair`; sent as `Authorization: Bearer`.
    token: String,
    added_at: i64,
    /// Messages for its mates, held while it is offline. Their mate ids
    /// are the peer's own, unprefixed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    queue: Vec<Held>,
    /// The peer's workspace for each of the hub's it placed, by the
    /// peer's number: `{peer n: hub n}`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    workspaces: BTreeMap<u32, u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Held {
    /// The hub's id for it, shown in the mate's `queued` until it goes.
    id: String,
    /// The peer's id for the mate.
    mate: String,
    at: i64,
    req: SendMessage,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    peers: Vec<SavedPeer>,
}

// ---- live -----------------------------------------------------------------

#[derive(Default)]
struct Live {
    online: bool,
    /// When it last went offline, for the mates' `status_since`.
    offline_since: Option<i64>,
    last_seen_at: Option<i64>,
    error: Option<String>,
    /// Its mates, by prefixed id, as it last told the hub.
    mates: BTreeMap<String, MateView>,
    /// Its pending approvals, by prefixed id.
    approvals: BTreeMap<String, ApprovalView>,
    status: Option<HostView>,
    task: Option<tokio::task::JoinHandle<()>>,
}

struct St {
    saved: Saved,
    live: HashMap<String, Live>,
}

pub struct Hosts {
    file: PathBuf,
    /// What the hub calls itself when it pairs.
    me: String,
    events: broadcast::Sender<StreamEvent>,
    timing: Timing,
    state: Mutex<St>,
    /// One delivery of held messages at a time.
    flushing: tokio::sync::Mutex<()>,
}

/// Why a request to a peer failed.
#[derive(Debug)]
enum Fail {
    /// Couldn't reach it, or it broke off.
    Down(String),
    /// It answered with an error.
    Http(u16, String),
}

impl Hosts {
    pub fn new(
        data_dir: &Path,
        me: String,
        events: broadcast::Sender<StreamEvent>,
        timing: Timing,
    ) -> Arc<Self> {
        let file = data_dir.join(FILE);
        let saved: Saved = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let live = saved
            .peers
            .iter()
            .map(|p| (p.id.clone(), Live::default()))
            .collect();
        Arc::new(Self {
            file,
            me,
            events,
            timing,
            state: Mutex::new(St { saved, live }),
            flushing: tokio::sync::Mutex::new(()),
        })
    }

    /// Connects to every saved peer, and keeps reconnecting.
    pub fn start(self: &Arc<Self>) {
        let ids: Vec<String> = self
            .lock()
            .saved
            .peers
            .iter()
            .map(|p| p.id.clone())
            .collect();
        for id in ids {
            self.spawn(&id);
        }
    }

    fn spawn(self: &Arc<Self>, id: &str) {
        let me = Arc::clone(self);
        let task = tokio::spawn(me.run(id.to_owned()));
        if let Some(l) = self.lock().live.get_mut(id) {
            if let Some(old) = l.task.replace(task) {
                old.abort();
            }
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, St> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn emit(&self, ev: StreamEvent) {
        let _ = self.events.send(ev);
    }

    fn save(&self, st: &St) {
        let Ok(bytes) = serde_json::to_vec_pretty(&st.saved) else {
            return;
        };
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        // It holds the peers' tokens: the owner's eyes only.
        let tmp = self.file.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = crate::util::restrict_to_owner(&tmp, 0o600);
            let _ = std::fs::rename(&tmp, &self.file);
        }
    }

    fn client_of(&self, id: &str) -> Option<Client> {
        let st = self.lock();
        st.saved
            .peers
            .iter()
            .find(|p| p.id == id)
            .map(|p| Client::tcp(addr(&p.address, p.port), p.token.clone()))
    }

    // ---- views --------------------------------------------------------

    fn peer_view(st: &St, p: &SavedPeer) -> PeerView {
        let l = st.live.get(&p.id);
        PeerView {
            id: p.id.clone(),
            name: p.name.clone(),
            address: p.address.clone(),
            port: p.port,
            online: l.is_some_and(|l| l.online),
            last_seen_at: l.and_then(|l| l.last_seen_at),
            error: l.and_then(|l| l.error.clone()),
            mates: l.map_or(0, |l| l.mates.len() as u32),
            queued: p.queue.len() as u32,
            status: l.and_then(|l| l.status.clone()),
            added_at: p.added_at,
        }
    }

    /// `GET /v1/hosts`.
    pub fn list(&self) -> Vec<PeerView> {
        let st = self.lock();
        st.saved
            .peers
            .iter()
            .map(|p| Self::peer_view(&st, p))
            .collect()
    }

    fn publish(&self, st: &St) {
        let hosts = st
            .saved
            .peers
            .iter()
            .map(|p| Self::peer_view(st, p))
            .collect();
        self.emit(StreamEvent::Hosts { hosts });
    }

    /// A peer's mate as clients see it: `unreachable` while its host is
    /// offline, with the messages the hub holds for it as queued.
    fn mate_view(st: &St, host: &str, m: &MateView) -> MateView {
        let mut v = m.clone();
        let Some(l) = st.live.get(host) else {
            return v;
        };
        if !l.online {
            let name = st
                .saved
                .peers
                .iter()
                .find(|p| p.id == host)
                .map_or(host, |p| p.name.as_str());
            v.status = Status::Unreachable;
            v.status_note = Some(format!("{name} is offline"));
            v.status_emoji = None;
            v.status_since = l.offline_since.unwrap_or(v.status_since);
            v.attention = ttyl_api::api::Attention::Settled;
        }
        if let Some(p) = st.saved.peers.iter().find(|p| p.id == host) {
            let own = unprefix_id(&v.id, host).unwrap_or(&v.id).to_owned();
            v.queued.extend(
                p.queue
                    .iter()
                    .filter(|h| h.mate == own)
                    .map(|h| QueuedMessage {
                        id: h.id.clone(),
                        text: h.req.text.clone(),
                        created_at: h.at,
                        hold_until: None,
                    }),
            );
        }
        v
    }

    /// Every peer's mates, for `GET /v1/mates` and a stream snapshot.
    pub fn mates(&self) -> Vec<MateView> {
        let st = self.lock();
        let mut out = vec![];
        for p in &st.saved.peers {
            if let Some(l) = st.live.get(&p.id) {
                out.extend(l.mates.values().map(|m| Self::mate_view(&st, &p.id, m)));
            }
        }
        out
    }

    /// Every peer's pending approvals.
    pub fn approvals(&self) -> Vec<ApprovalView> {
        let st = self.lock();
        st.live
            .values()
            .flat_map(|l| l.approvals.values().cloned())
            .collect()
    }

    fn mate(&self, id: &str) -> Option<MateView> {
        let (host, _) = id.split_once(SEP)?;
        let st = self.lock();
        let m = st.live.get(host)?.mates.get(id)?;
        Some(Self::mate_view(&st, host, m))
    }

    /// Every peer's id, in the order they were added.
    pub fn ids(&self) -> Vec<String> {
        self.lock()
            .saved
            .peers
            .iter()
            .map(|p| p.id.clone())
            .collect()
    }

    /// A peer's workspaces as the hub numbers them: `{peer n: hub n}`.
    fn ws_map(&self, host: &str) -> BTreeMap<u32, u32> {
        self.lock()
            .saved
            .peers
            .iter()
            .find(|p| p.id == host)
            .map(|p| p.workspaces.clone())
            .unwrap_or_default()
    }

    /// The peer an id or path segment belongs to, if it is a peer's.
    pub fn peer_of(&self, id: &str) -> Option<String> {
        let (host, _) = id.split_once(SEP)?;
        let st = self.lock();
        st.saved
            .peers
            .iter()
            .any(|p| p.id == host)
            .then(|| host.to_owned())
    }

    // ---- the connection -----------------------------------------------

    async fn run(self: Arc<Self>, id: String) {
        let mut cursor = StreamCursor::default();
        let mut wait = self.timing.retry_first;
        loop {
            let Some(client) = self.client_of(&id) else {
                return;
            };
            let why = match client.stream_from(&cursor).await {
                Err(e) => format!("{e:#}"),
                Ok(mut frames) => {
                    let mut poll = tokio::time::interval(self.timing.status_every);
                    poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    loop {
                        tokio::select! {
                            f = frames.next() => match f {
                                Some(Ok(frame)) => {
                                    cursor.see(&frame);
                                    if matches!(frame.event, StreamEvent::Hello { .. }) {
                                        wait = self.timing.retry_first;
                                        self.went_online(&id);
                                    }
                                    self.on_event(&id, frame.event);
                                }
                                Some(Err(StreamError::Malformed { error, frame })) => {
                                    tracing::warn!(host = %id, "skipped a peer frame ({error}): {frame}");
                                }
                                Some(Err(StreamError::Socket(e))) => break e.to_string(),
                                None => break "the connection closed".to_owned(),
                            },
                            _ = poll.tick() => {
                                match self.read_status(&client).await {
                                    Ok(s) => self.set_status(&id, s),
                                    Err(e) => break e,
                                }
                            }
                        }
                    }
                }
            };
            self.went_offline(&id, why);
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(self.timing.retry_max);
        }
    }

    async fn read_status(&self, client: &Client) -> Result<HostView, String> {
        match self.call(client, Method::GET, "/v1/host", None).await {
            Ok(v) => serde_json::from_value(v).map_err(|e| e.to_string()),
            Err(Fail::Down(e)) => Err(e),
            // An older peer, or one that refuses: still there.
            Err(Fail::Http(code, e)) => Err(format!("GET /v1/host: {code} {e}")),
        }
    }

    fn set_status(&self, id: &str, s: HostView) {
        let mut st = self.lock();
        let Some(l) = st.live.get_mut(id) else {
            return;
        };
        l.last_seen_at = Some(now_ms());
        if l.status.as_ref() != Some(&s) {
            l.status = Some(s);
            self.publish(&st);
        }
    }

    fn went_online(self: &Arc<Self>, id: &str) {
        {
            let mut st = self.lock();
            let Some(l) = st.live.get_mut(id) else {
                return;
            };
            let was = l.online;
            l.online = true;
            l.offline_since = None;
            l.error = None;
            l.last_seen_at = Some(now_ms());
            if !was {
                // Back: its mates as they were, until its own events say
                // what changed.
                let views: Vec<MateView> = l.mates.values().cloned().collect();
                for m in views {
                    let v = Self::mate_view(&st, id, &m);
                    self.emit(StreamEvent::Mate { mate: v });
                }
                tracing::info!(host = %id, "peer online");
            }
            self.publish(&st);
        }
        let me = Arc::clone(self);
        let id = id.to_owned();
        tokio::spawn(async move {
            me.flush(&id).await;
            if let Some(client) = me.client_of(&id) {
                if let Ok(s) = me.read_status(&client).await {
                    me.set_status(&id, s);
                }
            }
        });
    }

    fn went_offline(&self, id: &str, why: String) {
        let mut st = self.lock();
        let Some(l) = st.live.get_mut(id) else {
            return;
        };
        let was = l.online;
        let changed = was || l.error.as_deref() != Some(why.as_str());
        l.online = false;
        l.error = Some(why);
        if was {
            l.offline_since = Some(now_ms());
            tracing::info!(host = %id, error = ?l.error, "peer offline");
            let views: Vec<MateView> = l.mates.values().cloned().collect();
            for m in views {
                let v = Self::mate_view(&st, id, &m);
                self.emit(StreamEvent::Mate { mate: v });
            }
        }
        if changed {
            self.publish(&st);
        }
    }

    /// One event from a peer's stream.
    fn on_event(&self, host: &str, ev: StreamEvent) {
        let map = self.ws_map(host);
        let ours = |w: u32| map.get(&w).copied();
        match ev {
            StreamEvent::Snapshot { mates, approvals } => {
                let mates: Vec<MateView> = mates
                    .into_iter()
                    .filter(|m| m.host.is_none())
                    .filter_map(|m| rewrite(&m, host))
                    .map(|m| {
                        if map.is_empty() {
                            m
                        } else {
                            renumber(m, &ours)
                        }
                    })
                    .collect();
                let approvals: Vec<ApprovalView> = approvals
                    .into_iter()
                    .filter_map(|a| rewrite(&a, host))
                    .collect();
                let mut st = self.lock();
                let Some(l) = st.live.get_mut(host) else {
                    return;
                };
                let mut out = vec![];
                let new_ids: std::collections::HashSet<&String> =
                    mates.iter().map(|m| &m.id).collect();
                for gone in l.mates.keys().filter(|k| !new_ids.contains(k)) {
                    out.push(StreamEvent::MateClosed { id: gone.clone() });
                }
                let new_appr: std::collections::HashSet<&String> =
                    approvals.iter().map(|a| &a.id).collect();
                for (id, a) in l.approvals.iter().filter(|(k, _)| !new_appr.contains(k)) {
                    out.push(StreamEvent::ApprovalResolved {
                        id: id.clone(),
                        mate_id: a.mate_id.clone(),
                        behavior: None,
                    });
                }
                let fresh: Vec<ApprovalView> = approvals
                    .iter()
                    .filter(|a| !l.approvals.contains_key(&a.id))
                    .cloned()
                    .collect();
                l.mates = mates.into_iter().map(|m| (m.id.clone(), m)).collect();
                l.approvals = approvals.into_iter().map(|a| (a.id.clone(), a)).collect();
                let views: Vec<MateView> = l.mates.values().cloned().collect();
                for m in views {
                    out.push(StreamEvent::Mate {
                        mate: Self::mate_view(&st, host, &m),
                    });
                }
                out.extend(
                    fresh
                        .into_iter()
                        .map(|approval| StreamEvent::Approval { approval }),
                );
                self.publish(&st);
                drop(st);
                for ev in out {
                    self.emit(ev);
                }
            }
            ev => {
                let Some(ev) = rewrite_event(ev, host) else {
                    return;
                };
                let ev = if map.is_empty() {
                    ev
                } else {
                    renumber(ev, &ours)
                };
                let mut st = self.lock();
                let Some(l) = st.live.get_mut(host) else {
                    return;
                };
                let ev = match ev {
                    StreamEvent::Mate { mate } => {
                        let count = l.mates.len();
                        l.mates.insert(mate.id.clone(), mate.clone());
                        let grew = l.mates.len() != count;
                        let mate = Self::mate_view(&st, host, &mate);
                        if grew {
                            self.publish(&st);
                        }
                        StreamEvent::Mate { mate }
                    }
                    StreamEvent::MateClosed { id } => {
                        if l.mates.remove(&id).is_some() {
                            self.publish(&st);
                        }
                        StreamEvent::MateClosed { id }
                    }
                    StreamEvent::Approval { approval } => {
                        l.approvals.insert(approval.id.clone(), approval.clone());
                        StreamEvent::Approval { approval }
                    }
                    StreamEvent::ApprovalResolved {
                        id,
                        mate_id,
                        behavior,
                    } => {
                        l.approvals.remove(&id);
                        StreamEvent::ApprovalResolved {
                            id,
                            mate_id,
                            behavior,
                        }
                    }
                    ev => ev,
                };
                drop(st);
                self.emit(ev);
            }
        }
    }

    // ---- requests to a peer -------------------------------------------

    async fn call(
        &self,
        client: &Client,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, Fail> {
        self.call_within(self.timing.request_timeout, client, method, path, body)
            .await
    }

    async fn call_within(
        &self,
        limit: Duration,
        client: &Client,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, Fail> {
        let (ct, bytes) = match body {
            Some(b) => (
                Some("application/json"),
                Bytes::from(serde_json::to_vec(b).unwrap_or_default()),
            ),
            None => (None, Bytes::new()),
        };
        let res = tokio::time::timeout(limit, client.call(method, path, ct, bytes))
            .await
            .map_err(|_| Fail::Down("it didn't answer in time".into()))?
            .map_err(|e| Fail::Down(format!("{e:#}")))?;
        if !(200..300).contains(&res.status) {
            return Err(Fail::Http(res.status, res.error()));
        }
        if res.body.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&res.body).map_err(|e| Fail::Http(502, e.to_string()))
    }

    fn name_of(&self, id: &str) -> String {
        self.lock()
            .saved
            .peers
            .iter()
            .find(|p| p.id == id)
            .map_or_else(|| id.to_owned(), |p| p.name.clone())
    }

    fn fail(&self, host: &str, f: Fail) -> CoreError {
        match f {
            Fail::Down(e) => CoreError::Conflict(format!("{} is offline: {e}", self.name_of(host))),
            Fail::Http(404, e) => CoreError::NotFound(e),
            Fail::Http(409, e) => CoreError::Conflict(e),
            Fail::Http(400..=499, e) => CoreError::BadRequest(e),
            Fail::Http(code, e) => CoreError::Internal(anyhow::anyhow!(
                "{} answered {code}: {e}",
                self.name_of(host)
            )),
        }
    }

    // ---- the hosts API ------------------------------------------------

    /// `POST /v1/hosts`: pairs with a peer by its `ttyl host pair` code.
    pub async fn add(self: &Arc<Self>, req: AddHost) -> Result<PeerView, CoreError> {
        let (address, port) = split_port(req.address.trim(), req.port);
        if address.is_empty() {
            return Err(CoreError::BadRequest(
                "which host? give its tailnet name".into(),
            ));
        }
        let pairing = Client::tcp(addr(&address, port), "");
        let body = serde_json::to_value(PairRequest {
            code: req.code.clone(),
            name: self.me.clone(),
            kind: Some(DeviceKind::Host),
        })
        .map_err(|e| CoreError::Internal(e.into()))?;
        let res = self
            .call(&pairing, Method::POST, "/v1/pair", Some(&body))
            .await
            .map_err(|f| match f {
                Fail::Down(e) => CoreError::Conflict(format!("can't reach {address}: {e}")),
                Fail::Http(_, e) => CoreError::BadRequest(e),
            })?;
        let paired: PairResponse =
            serde_json::from_value(res).map_err(|e| CoreError::Internal(e.into()))?;
        if paired.kind != DeviceKind::Host {
            return Err(CoreError::BadRequest(
                "that's a phone's code; run `ttyl host pair` on the host".into(),
            ));
        }
        let name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or(&paired.host)
            .chars()
            .take(60)
            .collect::<String>();
        let view = {
            let mut st = self.lock();
            let id = unique_id(&slug(&name), |c| {
                c == LOCAL_HOST || st.saved.peers.iter().any(|p| p.id == c)
            });
            let peer = SavedPeer {
                id: id.clone(),
                name,
                address,
                port,
                token: paired.token,
                added_at: now_ms(),
                queue: vec![],
                workspaces: BTreeMap::new(),
            };
            st.saved.peers.push(peer.clone());
            st.live.insert(id.clone(), Live::default());
            self.save(&st);
            self.publish(&st);
            tracing::info!(host = %id, "paired with a peer");
            Self::peer_view(&st, &peer)
        };
        self.spawn(&view.id);
        Ok(view)
    }

    /// `PATCH /v1/hosts/{id}`.
    pub async fn patch(&self, id: &str, req: PatchHost) -> Result<PeerView, CoreError> {
        if !self.lock().saved.peers.iter().any(|p| p.id == id) {
            return Err(CoreError::NotFound(format!("no host {id}")));
        }
        // Refused before anything changes on the peer.
        if req.name.as_deref().is_some_and(|n| n.trim().is_empty()) {
            return Err(CoreError::BadRequest("a host needs a name".into()));
        }
        if req.mode.is_some() || req.max_mates.is_some() {
            if req.max_mates == Some(0) {
                return Err(CoreError::BadRequest("max_mates must be at least 1".into()));
            }
            let client = self
                .client_of(id)
                .ok_or_else(|| CoreError::NotFound(format!("no host {id}")))?;
            let body = serde_json::to_value(PatchHostSettings {
                mode: req.mode,
                max_mates: req.max_mates,
            })
            .map_err(|e| CoreError::Internal(e.into()))?;
            let v = self
                .call(&client, Method::PATCH, "/v1/host", Some(&body))
                .await
                .map_err(|f| self.fail(id, f))?;
            if let Ok(s) = serde_json::from_value::<HostView>(v) {
                self.set_status(id, s);
            }
        }
        let mut st = self.lock();
        if let Some(name) = req.name.as_deref().map(str::trim) {
            let name: String = name.chars().take(60).collect();
            if let Some(p) = st.saved.peers.iter_mut().find(|p| p.id == id) {
                p.name = name;
            }
            self.save(&st);
        }
        self.publish(&st);
        let p = st
            .saved
            .peers
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or_else(|| CoreError::NotFound(format!("no host {id}")))?;
        Ok(Self::peer_view(&st, &p))
    }

    /// `DELETE /v1/hosts/{id}`: forgets the peer and its mates here. The
    /// peer is asked to forget the hub too, when it can be reached.
    pub async fn remove(&self, id: &str) -> Result<(), CoreError> {
        let client = self.client_of(id);
        let (closed, task) = {
            let mut st = self.lock();
            let before = st.saved.peers.len();
            st.saved.peers.retain(|p| p.id != id);
            if st.saved.peers.len() == before {
                return Err(CoreError::NotFound(format!("no host {id}")));
            }
            let live = st.live.remove(id).unwrap_or_default();
            self.save(&st);
            self.publish(&st);
            let mut out: Vec<StreamEvent> = live
                .approvals
                .into_values()
                .map(|a| StreamEvent::ApprovalResolved {
                    id: a.id,
                    mate_id: a.mate_id,
                    behavior: None,
                })
                .collect();
            out.extend(
                live.mates
                    .into_keys()
                    .map(|id| StreamEvent::MateClosed { id }),
            );
            (out, live.task)
        };
        if let Some(t) = task {
            t.abort();
        }
        for ev in closed {
            self.emit(ev);
        }
        if let Some(client) = client {
            let _ = self.call(&client, Method::DELETE, "/v1/pair", None).await;
        }
        Ok(())
    }

    /// `POST /v1/mates` with `host`: starts the mate on that peer, in the
    /// peer's copy of the workspace (`POST /v1/workspaces/place` there
    /// first, which may clone).
    pub async fn create(&self, core: &Core, mut req: CreateMate) -> Result<MateView, CoreError> {
        let host = req.host.take().unwrap_or_default();
        if host == "auto" {
            return Err(CoreError::BadRequest(
                "automatic placement isn't here yet; name a host".into(),
            ));
        }
        let client = self
            .client_of(&host)
            .ok_or_else(|| CoreError::NotFound(format!("no host {host}")))?;
        if !self.lock().live.get(&host).is_some_and(|l| l.online) {
            return Err(CoreError::Conflict(format!(
                "{} is offline",
                self.name_of(&host)
            )));
        }
        let n = req.workspace.unwrap_or(1);
        let place = core.placement(&self.me, n)?;
        let body = serde_json::to_value(&place).map_err(|e| CoreError::Internal(e.into()))?;
        let placed = self
            .call_within(
                PLACE_TIMEOUT,
                &client,
                Method::POST,
                "/v1/workspaces/place",
                Some(&body),
            )
            .await
            .map_err(|f| self.fail(&host, f))?;
        let placed: PlacedWorkspace =
            serde_json::from_value(placed).map_err(|e| CoreError::Internal(e.into()))?;
        let theirs = placed.workspace.n;
        {
            let mut st = self.lock();
            if let Some(p) = st.saved.peers.iter_mut().find(|p| p.id == host) {
                p.workspaces.retain(|_, hub| *hub != n);
                p.workspaces.insert(theirs, n);
            }
            self.save(&st);
        }
        req.workspace = Some(theirs);
        let body = serde_json::to_value(&req).map_err(|e| CoreError::Internal(e.into()))?;
        let mut v = self
            .call(&client, Method::POST, "/v1/mates", Some(&body))
            .await
            .map_err(|f| self.fail(&host, f))?;
        prefix_json(&mut v, &host);
        let map = self.ws_map(&host);
        map_workspaces(&mut v, &|w| map.get(&w).copied());
        let mate: MateView =
            serde_json::from_value(v).map_err(|e| CoreError::Internal(e.into()))?;
        let view = {
            let mut st = self.lock();
            if let Some(l) = st.live.get_mut(&host) {
                l.mates.insert(mate.id.clone(), mate.clone());
            }
            self.publish(&st);
            Self::mate_view(&st, &host, &mate)
        };
        self.emit(StreamEvent::Mate { mate: view.clone() });
        Ok(view)
    }

    /// `POST /v1/mates/{id}/move`: moves a mate from its current host (hub or
    /// peer) to another host (`local` or a peer id).
    pub async fn move_mate(
        &self,
        core: &Arc<Core>,
        id: &str,
        req: MoveMate,
    ) -> Result<MateView, CoreError> {
        let (src_host, raw_id) = match self.peer_of(id) {
            Some(h) => (
                Some(h.clone()),
                unprefix_id(id, &h).unwrap_or(id).to_owned(),
            ),
            None => (None, id.to_owned()),
        };
        let raw_target = req.host.trim();
        let dst_host: Option<String> = if raw_target.is_empty() || raw_target == LOCAL_HOST {
            None
        } else {
            Some(raw_target.to_owned())
        };
        if src_host == dst_host {
            return Err(CoreError::BadRequest("mate is already on that host".into()));
        }

        // Check peer existence and online status before touching anything.
        let src_client = match src_host.as_deref() {
            Some(h) => {
                let c = self
                    .client_of(h)
                    .ok_or_else(|| CoreError::NotFound(format!("no host {h}")))?;
                if !self.lock().live.get(h).is_some_and(|l| l.online) {
                    return Err(CoreError::Conflict(format!(
                        "{} is offline",
                        self.name_of(h)
                    )));
                }
                Some(c)
            }
            None => None,
        };
        let dst_client = match dst_host.as_deref() {
            Some(h) => {
                let c = self
                    .client_of(h)
                    .ok_or_else(|| CoreError::NotFound(format!("no host {h}")))?;
                if !self.lock().live.get(h).is_some_and(|l| l.online) {
                    return Err(CoreError::Conflict(format!(
                        "{} is offline",
                        self.name_of(h)
                    )));
                }
                Some(c)
            }
            None => None,
        };

        let src_label = src_host
            .as_deref()
            .map(|h| self.name_of(h))
            .unwrap_or_else(|| self.me.clone());
        let dst_label = dst_host
            .as_deref()
            .map(|h| self.name_of(h))
            .unwrap_or_else(|| self.me.clone());

        // Resolve the hub's workspace number for the mate.
        let hub_ws = match src_host.as_deref() {
            None => core.get(&raw_id)?.workspace,
            Some(_) => {
                self.mate(id)
                    .ok_or_else(|| CoreError::NotFound(format!("no open mate {id}")))?
                    .workspace
            }
        };

        // Place the workspace on the destination peer first (fail-fast before
        // exporting or mutating git state on the source).
        let target_ws = match (dst_host.as_deref(), dst_client.as_ref()) {
            (Some(dst), Some(client)) => {
                let place = core.placement(&self.me, hub_ws)?;
                let body =
                    serde_json::to_value(&place).map_err(|e| CoreError::Internal(e.into()))?;
                let placed = self
                    .call_within(
                        PLACE_TIMEOUT,
                        client,
                        Method::POST,
                        "/v1/workspaces/place",
                        Some(&body),
                    )
                    .await
                    .map_err(|f| self.fail(dst, f))?;
                let placed: PlacedWorkspace =
                    serde_json::from_value(placed).map_err(|e| CoreError::Internal(e.into()))?;
                let theirs = placed.workspace.n;
                {
                    let mut st = self.lock();
                    if let Some(p) = st.saved.peers.iter_mut().find(|p| p.id == dst) {
                        p.workspaces.retain(|_, hub| *hub != hub_ws);
                        p.workspaces.insert(theirs, hub_ws);
                    }
                    self.save(&st);
                }
                theirs
            }
            _ => hub_ws,
        };

        // 1 & 2. Wait for turn, push WIP, and export transcript/summary from source.
        let export_req = ExportMate {
            target_host: Some(dst_label.clone()),
        };
        let exported: ExportedMate = match (src_host.as_deref(), src_client.as_ref()) {
            (None, _) => core.export_mate(&raw_id, export_req).await?,
            (Some(src), Some(client)) => {
                let body =
                    serde_json::to_value(&export_req).map_err(|e| CoreError::Internal(e.into()))?;
                let v = self
                    .call_within(
                        MOVE_TIMEOUT,
                        client,
                        Method::POST,
                        &format!("/v1/mates/{raw_id}/export"),
                        Some(&body),
                    )
                    .await
                    .map_err(|f| self.fail(src, f))?;
                serde_json::from_value(v).map_err(|e| CoreError::Internal(e.into()))?
            }
            _ => unreachable!(),
        };

        // 3 & 4. Create the mate on the destination, check out branch, resume or summarize.
        let receive_req = ReceiveMate {
            workspace: target_ws,
            from_host: src_label.clone(),
            exported,
        };
        let new_mate: MateView = match (dst_host.as_deref(), dst_client.as_ref()) {
            (None, _) => core.receive_mate(receive_req).await?,
            (Some(dst), Some(client)) => {
                let body = serde_json::to_value(&receive_req)
                    .map_err(|e| CoreError::Internal(e.into()))?;
                let mut v = self
                    .call_within(
                        MOVE_TIMEOUT,
                        client,
                        Method::POST,
                        "/v1/mates/receive",
                        Some(&body),
                    )
                    .await
                    .map_err(|f| self.fail(dst, f))?;
                prefix_json(&mut v, dst);
                let map = self.ws_map(dst);
                map_workspaces(&mut v, &|w| map.get(&w).copied());
                let mate: MateView =
                    serde_json::from_value(v).map_err(|e| CoreError::Internal(e.into()))?;
                let view = {
                    let mut st = self.lock();
                    if let Some(l) = st.live.get_mut(dst) {
                        l.mates.insert(mate.id.clone(), mate.clone());
                    }
                    self.publish(&st);
                    Self::mate_view(&st, dst, &mate)
                };
                self.emit(StreamEvent::Mate { mate: view.clone() });
                view
            }
            _ => unreachable!(),
        };

        // 5. Close the old mate on the source host (without a wrap-up turn).
        match (src_host.as_deref(), src_client.as_ref()) {
            (None, _) => {
                if let Err(e) = core.close_moved(&raw_id) {
                    tracing::warn!(mate = %raw_id, "couldn't close moved local mate: {e}");
                }
            }
            (Some(src), Some(client)) => {
                if let Err(e) = self
                    .call(
                        client,
                        Method::POST,
                        &format!("/v1/mates/{raw_id}/archive?quiet=true"),
                        None,
                    )
                    .await
                {
                    tracing::warn!(host = %src, mate = %raw_id, "couldn't close moved peer mate: {e:?}");
                }
            }
            _ => {}
        }

        // Record the move in the hub's hosts audit log.
        let mate_label = new_mate
            .name
            .clone()
            .unwrap_or_else(|| format!("#{}", new_mate.number));
        let audit_host = dst_host.as_deref().unwrap_or(LOCAL_HOST);
        core.host_audit(
            "host_mate_move",
            audit_host,
            Some(&new_mate.id),
            &format!("{mate_label} ({src_label} → {dst_label})"),
        );

        Ok(new_mate)
    }

    /// Whether a send names any peer's mate.
    pub fn names_peers(&self, req: &SendMessage) -> bool {
        req.targets.ids.iter().any(|id| self.peer_of(id).is_some())
    }

    /// `POST /v1/messages` naming peers' mates: each peer gets its part,
    /// or holds it here while it's offline; the rest goes to `local`.
    pub async fn send(
        &self,
        req: SendMessage,
        local: impl FnOnce(SendMessage) -> Result<SendResult, CoreError>,
    ) -> Result<SendResult, CoreError> {
        let mut by_host: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut mine = vec![];
        for id in &req.targets.ids {
            match self.peer_of(id) {
                Some(h) => by_host
                    .entry(h.clone())
                    .or_default()
                    .push(unprefix_id(id, &h).unwrap_or(id).to_owned()),
                None => mine.push(id.clone()),
            }
        }
        let mut out = SendResult {
            group: None,
            deliveries: vec![],
            created: vec![],
            route: None,
        };
        if !mine.is_empty() || !req.targets.names.is_empty() || req.targets.all {
            let mut r = req.clone();
            r.targets.ids = mine;
            out = local(r)?;
        }
        for (host, ids) in by_host {
            let mut r = req.clone();
            r.targets.ids = ids.clone();
            r.targets.names = vec![];
            r.targets.all = false;
            r.new_name = None;
            r.new_workspace = None;
            r.new_model = None;
            r.route = None;
            let mut body = serde_json::to_value(&r).map_err(|e| CoreError::Internal(e.into()))?;
            unprefix_json(&mut body, &host);
            // Behind messages still held for it (it just came back and is
            // flushing), this one waits its turn too.
            let online = {
                let st = self.lock();
                st.live.get(&host).is_some_and(|l| l.online)
                    && st
                        .saved
                        .peers
                        .iter()
                        .find(|p| p.id == host)
                        .is_some_and(|p| p.queue.is_empty())
            };
            let sent = match (online, self.client_of(&host)) {
                (true, Some(client)) => {
                    match self
                        .call(&client, Method::POST, "/v1/messages", Some(&body))
                        .await
                    {
                        Ok(mut v) => {
                            prefix_json(&mut v, &host);
                            Some(Ok(v))
                        }
                        Err(Fail::Down(_)) => None,
                        Err(f) => Some(Err(self.fail(&host, f))),
                    }
                }
                _ => None,
            };
            match sent {
                Some(Ok(v)) => {
                    let res: SendResult =
                        serde_json::from_value(v).map_err(|e| CoreError::Internal(e.into()))?;
                    out.group = out.group.or(res.group);
                    out.deliveries.extend(res.deliveries);
                    out.created.extend(res.created);
                }
                Some(Err(e)) => return Err(e),
                None => {
                    let r: SendMessage =
                        serde_json::from_value(body).map_err(|e| CoreError::Internal(e.into()))?;
                    out.deliveries.extend(self.hold(&host, &ids, r));
                }
            }
        }
        Ok(out)
    }

    /// Keeps a message for a peer that is offline, one per mate.
    fn hold(&self, host: &str, ids: &[String], req: SendMessage) -> Vec<Delivery> {
        let mut st = self.lock();
        let mut out = vec![];
        let Some(p) = st.saved.peers.iter_mut().find(|p| p.id == host) else {
            return out;
        };
        for mate in ids {
            let id = crate::util::new_id("held");
            let mut r = req.clone();
            r.targets.ids = vec![mate.clone()];
            // One key per held message: the peer would take a shared one
            // for a retry and drop every mate after the first; and a
            // flush that broke after the peer took it can safely resend.
            r.idempotency_key = Some(id.clone());
            let held = Held {
                id,
                mate: mate.clone(),
                at: now_ms(),
                req: r,
            };
            out.push(Delivery {
                mate_id: format!("{host}{SEP}{mate}"),
                msg_id: held.id.clone(),
            });
            p.queue.push(held);
        }
        self.save(&st);
        let ids: Vec<String> = out.iter().map(|d| d.mate_id.clone()).collect();
        self.republish_mates(&st, host, &ids);
        self.publish(&st);
        out
    }

    fn republish_mates(&self, st: &St, host: &str, ids: &[String]) {
        let Some(l) = st.live.get(host) else {
            return;
        };
        for id in ids {
            if let Some(m) = l.mates.get(id) {
                self.emit(StreamEvent::Mate {
                    mate: Self::mate_view(st, host, m),
                });
            }
        }
    }

    /// Drops a held message (the owner removed it from the mate's queue).
    fn unhold(&self, host: &str, msg: &str) -> bool {
        let mut st = self.lock();
        let Some(p) = st.saved.peers.iter_mut().find(|p| p.id == host) else {
            return false;
        };
        let Some(i) = p.queue.iter().position(|h| h.id == msg) else {
            return false;
        };
        let h = p.queue.remove(i);
        self.save(&st);
        self.republish_mates(&st, host, &[format!("{host}{SEP}{}", h.mate)]);
        self.publish(&st);
        true
    }

    /// Sends the messages held for a peer that is back, oldest first.
    async fn flush(&self, host: &str) {
        let _one = self.flushing.lock().await;
        loop {
            let next = {
                let st = self.lock();
                st.saved
                    .peers
                    .iter()
                    .find(|p| p.id == host)
                    .and_then(|p| p.queue.first().cloned())
            };
            let (Some(h), Some(client)) = (next, self.client_of(host)) else {
                return;
            };
            let body = serde_json::to_value(&h.req).unwrap_or(Value::Null);
            match self
                .call(&client, Method::POST, "/v1/messages", Some(&body))
                .await
            {
                Ok(_) => {}
                Err(Fail::Down(e)) => {
                    tracing::info!(host, "held messages wait: {e}");
                    return;
                }
                Err(Fail::Http(code, e)) => {
                    tracing::warn!(host, mate = %h.mate, "dropped a held message: {code} {e}");
                }
            }
            self.unhold(host, &h.id);
        }
    }

    /// A peer's mate's set, with the link that opens its folder there in
    /// the editor over SSH (docs/HOSTS.md: its paths aren't the hub's).
    fn link_set(&self, host: &str, v: &mut Value) {
        let Ok(mut set) = serde_json::from_value::<MateSet>(v.clone()) else {
            return;
        };
        let address = {
            let st = self.lock();
            let Some(p) = st.saved.peers.iter().find(|p| p.id == host) else {
                return;
            };
            p.address.clone()
        };
        set.remote = Some(remote_link(&address, &set.root));
        if let Ok(out) = serde_json::to_value(&set) {
            *v = out;
        }
    }

    /// Where `?host=` sends a request: the peer, with the parameter off
    /// and a workspace in the path renumbered as the peer has it.
    fn retarget(&self, host: &str, uri: &axum::http::Uri) -> Result<String, (StatusCode, String)> {
        let query: Vec<&str> = uri
            .query()
            .unwrap_or("")
            .split('&')
            .filter(|kv| !kv.is_empty() && kv.split('=').next() != Some("host"))
            .collect();
        let mut segs: Vec<String> = uri.path().split('/').map(str::to_owned).collect();
        // ["", "v1", "workspaces", n, …]
        if segs.len() > 3 && segs[1] == "v1" && segs[2] == "workspaces" {
            if let Ok(n) = segs[3].parse::<u32>() {
                let theirs = self
                    .ws_map(host)
                    .into_iter()
                    .find(|(_, hub)| *hub == n)
                    .map(|(peer, _)| peer);
                let Some(theirs) = theirs else {
                    return Err((
                        StatusCode::NOT_FOUND,
                        format!("workspace {n} has no mates on {}", self.name_of(host)),
                    ));
                };
                segs[3] = theirs.to_string();
            }
        }
        let mut out = segs.join("/");
        if !query.is_empty() {
            out.push('?');
            out.push_str(&query.join("&"));
        }
        Ok(out)
    }

    // ---- the proxy ----------------------------------------------------

    /// Passes a request for a peer's mate (or its term, approval…) on.
    async fn forward(self: &Arc<Self>, host: String, req: Request) -> Response {
        let method = req.method().clone();
        let path_q = req
            .uri()
            .path_and_query()
            .map(|p| p.as_str().to_owned())
            .unwrap_or_default();
        let target = strip_path(&path_q, &host);
        let segs: Vec<String> = segments(req.uri().path());
        let segs: Vec<&str> = segs.iter().map(String::as_str).collect();

        // The hub's own: a held message, and a mate whose host is away.
        if let (&Method::DELETE, ["v1", "mates", _, "queue", msg]) = (&method, segs.as_slice()) {
            if self.unhold(&host, msg) {
                return StatusCode::NO_CONTENT.into_response();
            }
        }
        let online = self.lock().live.get(&host).is_some_and(|l| l.online);
        if let (false, &Method::GET, ["v1", "mates", id]) = (online, &method, segs.as_slice()) {
            if let Some(m) = self.mate(id) {
                return Json(m).into_response();
            }
        }
        let Some(client) = self.client_of(&host) else {
            return error(StatusCode::NOT_FOUND, format!("no host {host}"));
        };
        let down = |e: String| {
            error(
                StatusCode::BAD_GATEWAY,
                format!("{} is offline: {e}", self.name_of(&host)),
            )
        };

        let upgrade = req
            .headers()
            .get(header::UPGRADE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
        if upgrade {
            let (mut parts, _) = req.into_parts();
            let ws = match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
                Ok(ws) => ws,
                Err(e) => return e.into_response(),
            };
            let upstream = match client.ws(&target).await {
                Ok(s) => s,
                Err(e) => return down(format!("{e:#}")),
            };
            return ws
                .max_message_size(40 * 1024 * 1024)
                .on_upgrade(move |socket| bridge(socket, upstream));
        }

        let ct = req
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let body = match axum::body::to_bytes(req.into_body(), MAX_BODY).await {
            Ok(b) => b,
            Err(e) => return error(StatusCode::PAYLOAD_TOO_LARGE, e.to_string()),
        };
        let raw = opaque(&segs);
        let map = self.ws_map(&host);
        let body = match (is_json(ct.as_deref()) && !raw, body.is_empty()) {
            (true, false) => match serde_json::from_slice::<Value>(&body) {
                Ok(mut v) => {
                    unprefix_json(&mut v, &host);
                    map_workspaces(&mut v, &|hub| {
                        map.iter().find(|(_, h)| **h == hub).map(|(peer, _)| *peer)
                    });
                    Bytes::from(serde_json::to_vec(&v).unwrap_or_default())
                }
                Err(_) => body,
            },
            _ => body,
        };
        let res = match tokio::time::timeout(
            self.timing.request_timeout,
            client.call(method.clone(), &target, ct.as_deref(), body),
        )
        .await
        {
            Ok(Ok(r)) => r,
            Ok(Err(e)) => return down(format!("{e:#}")),
            Err(_) => return down("it didn't answer in time".into()),
        };
        let status = StatusCode::from_u16(res.status).unwrap_or(StatusCode::BAD_GATEWAY);
        let body = if is_json(res.content_type.as_deref()) && !raw && !res.body.is_empty() {
            match serde_json::from_slice::<Value>(&res.body) {
                Ok(mut v) if status.is_success() => {
                    prefix_json(&mut v, &host);
                    map_workspaces(&mut v, &|peer| map.get(&peer).copied());
                    if let (&Method::GET, ["v1", "mates", _, "set"]) = (&method, segs.as_slice()) {
                        self.link_set(&host, &mut v);
                    }
                    Bytes::from(serde_json::to_vec(&v).unwrap_or_default())
                }
                _ => res.body,
            }
        } else {
            res.body
        };
        let mut out = Response::new(Body::from(body));
        *out.status_mut() = status;
        if let Some(ct) = res
            .content_type
            .and_then(|c| HeaderValue::from_str(&c).ok())
        {
            out.headers_mut().insert(header::CONTENT_TYPE, ct);
        }
        out
    }
}

/// The app API's middleware: a request naming a peer's id goes to that
/// peer; everything else to the hub's own handlers.
pub async fn proxy(State(core): State<Arc<Core>>, mut req: Request, next: Next) -> Response {
    let Some(hosts) = core.hosts() else {
        return next.run(req).await;
    };
    // `?host={id}`: a request that names no peer's id but is for one (an
    // image on it, a workspace's browser there).
    let named = req
        .uri()
        .query()
        .unwrap_or("")
        .split('&')
        .find_map(|kv| kv.strip_prefix("host="))
        .map(str::to_owned);
    if let Some(h) = named.filter(|h| h != LOCAL_HOST) {
        if !allows_host_query(req.method(), req.uri().path()) {
            return error(
                StatusCode::BAD_REQUEST,
                format!("{} {} doesn't take ?host=", req.method(), req.uri().path()),
            );
        }
        if !hosts.ids().contains(&h) {
            return error(StatusCode::NOT_FOUND, format!("no host {h}"));
        }
        let target = match hosts.retarget(&h, req.uri()) {
            Ok(t) => t,
            Err((status, msg)) => return error(status, msg),
        };
        match target.parse() {
            Ok(uri) => *req.uri_mut() = uri,
            Err(_) => return error(StatusCode::BAD_REQUEST, "bad path".into()),
        }
        return Arc::clone(hosts).forward(h, req).await;
    }
    let segs = segments(req.uri().path());
    // `POST /v1/mates/{id}/move` is orchestrated by the hub even when `{id}`
    // names a peer's mate (`{host}:{id}`).
    if req.method() == Method::POST
        && segs.len() == 4
        && segs[0] == "v1"
        && segs[1] == "mates"
        && segs[3] == "move"
    {
        return next.run(req).await;
    }
    let host = segs.iter().find_map(|s| hosts.peer_of(s));
    match host {
        Some(h) => Arc::clone(hosts).forward(h, req).await,
        None => next.run(req).await,
    }
}

/// Routes that accept `?host={id}` to target a peer directly. Everything
/// else routes by a prefixed id in the path or stays on the hub, so a
/// phone or peer can never bounce `/v1/pair`, `/v1/mates`, or
/// `/v1/workspaces/place` through the hub's host token.
fn allows_host_query(method: &Method, path: &str) -> bool {
    let segs: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    match (method.as_str(), segs.as_slice()) {
        ("POST", ["v1", "previews"]) => true,
        ("GET", ["v1", "workspaces", n])
        | ("GET", ["v1", "workspaces", n, "browser" | "routes" | "memory" | "team"]) => {
            n.parse::<u32>().is_ok()
        }
        _ => false,
    }
}

/// Copies frames both ways until either side closes.
async fn bridge(
    socket: WebSocket,
    upstream: tokio_tungstenite::WebSocketStream<ttyl_client::Conn>,
) {
    let (mut down_tx, mut down_rx) = socket.split();
    let (mut up_tx, mut up_rx) = upstream.split();
    let to_peer = async {
        while let Some(Ok(m)) = down_rx.next().await {
            let m = match m {
                AxMsg::Text(t) => WsMessage::Text(t.as_str().to_owned().into()),
                AxMsg::Binary(b) => WsMessage::Binary(b),
                AxMsg::Ping(b) => WsMessage::Ping(b),
                AxMsg::Pong(b) => WsMessage::Pong(b),
                AxMsg::Close(_) => break,
            };
            if up_tx.send(m).await.is_err() {
                break;
            }
        }
        let _ = up_tx.close().await;
    };
    let to_client = async {
        while let Some(Ok(m)) = up_rx.next().await {
            let m = match m {
                WsMessage::Text(t) => AxMsg::Text(t.as_str().to_owned().into()),
                WsMessage::Binary(b) => AxMsg::Binary(b),
                WsMessage::Ping(b) => AxMsg::Ping(b),
                WsMessage::Pong(b) => AxMsg::Pong(b),
                WsMessage::Close(_) => break,
                WsMessage::Frame(_) => continue,
            };
            if down_tx.send(m).await.is_err() {
                break;
            }
        }
        let _ = down_tx.close().await;
    };
    tokio::select! {
        _ = to_peer => {}
        _ = to_client => {}
    }
}

fn error(status: StatusCode, msg: String) -> Response {
    (status, Json(ErrorBody { error: msg })).into_response()
}

fn is_json(ct: Option<&str>) -> bool {
    ct.is_some_and(|c| c.starts_with("application/json"))
}

// ---- ids --------------------------------------------------------------------

/// `host:port`, bracketing an IPv6 address.
fn addr(address: &str, port: u16) -> String {
    if address.contains(':') && !address.starts_with('[') {
        format!("[{address}]:{port}")
    } else {
        format!("{address}:{port}")
    }
}

/// `linux-box:37130` or `linux-box` and a port.
fn split_port(address: &str, port: Option<u16>) -> (String, u16) {
    let default = port.unwrap_or(crate::remote::PORT);
    // `[v6]:port`, `name:port`; a bare v6 address has more than one colon.
    if let Some(rest) = address.strip_prefix('[') {
        if let Some((a, p)) = rest.split_once("]:") {
            return (a.to_owned(), p.parse().unwrap_or(default));
        }
        return (rest.trim_end_matches(']').to_owned(), default);
    }
    match address.rsplit_once(':') {
        Some((a, p)) if !a.contains(':') => match p.parse() {
            Ok(p) => (a.to_owned(), p),
            Err(_) => (address.to_owned(), default),
        },
        _ => (address.to_owned(), default),
    }
}

/// A host id from its name: lowercase letters, digits and dashes.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 32 {
            break;
        }
    }
    let out = out.trim_end_matches('-').to_owned();
    if out.is_empty() {
        "host".into()
    } else {
        out
    }
}

fn unique_id(base: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(base) {
        return base.to_owned();
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|c| !taken(c))
        .expect("some number is free")
}

fn unprefix_id<'a>(id: &'a str, host: &str) -> Option<&'a str> {
    id.strip_prefix(host)?.strip_prefix(SEP)
}

/// A path's segments, with `%3A` read as `:`.
fn segments(path: &str) -> Vec<String> {
    path.trim_start_matches('/')
        .split('/')
        .map(|s| s.replace("%3A", ":").replace("%3a", ":"))
        .collect()
}

/// The path (and query) as the peer knows it: `host:` taken off every
/// segment and query value that has it.
fn strip_path(path_q: &str, host: &str) -> String {
    let p = format!("{host}{SEP}");
    let enc = format!("{host}%3A");
    let enc_lower = format!("{host}%3a");
    let mut out = String::with_capacity(path_q.len());
    for part in path_q.split_inclusive(['/', '?', '&', '=']) {
        let stripped = part
            .strip_prefix(&p)
            .or_else(|| part.strip_prefix(&enc))
            .or_else(|| part.strip_prefix(&enc_lower))
            .unwrap_or(part);
        out.push_str(stripped);
    }
    out
}

/// Keys whose string values are ids the hub must tell apart by host.
fn is_id_key(k: &str) -> bool {
    matches!(
        k,
        "id" | "parent" | "reply_to" | "session" | "run" | "group" | "turn"
    ) || k.ends_with("_id")
}

/// Puts `host:` on every id in a peer's JSON, and `host` on every mate.
pub fn prefix_json(v: &mut Value, host: &str) {
    match v {
        Value::Object(map) => {
            let mate = ["number", "slot", "profile", "status"]
                .iter()
                .all(|k| map.contains_key(*k));
            for (k, val) in map.iter_mut() {
                if is_id_key(k) {
                    if let Value::String(s) = val {
                        if !s.is_empty() {
                            *s = format!("{host}{SEP}{s}");
                        }
                        continue;
                    }
                }
                prefix_json(val, host);
            }
            if mate {
                map.insert("host".into(), Value::String(host.into()));
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| prefix_json(x, host)),
        _ => {}
    }
}

/// Takes `host:` off the ids in a request bound for that peer: strings
/// (or lists of them) under id keys and `ids`. Text the owner wrote, which
/// may well start with `box:`, stays as it is.
pub fn unprefix_json(v: &mut Value, host: &str) {
    let strip = |s: &mut String| {
        if let Some(rest) = unprefix_id(s, host) {
            *s = rest.to_owned();
        }
    };
    match v {
        Value::Object(map) => {
            for (k, val) in map.iter_mut() {
                if is_id_key(k) || k == "ids" {
                    match val {
                        Value::String(s) => {
                            strip(s);
                            continue;
                        }
                        Value::Array(a) if a.iter().all(Value::is_string) => {
                            for x in a.iter_mut() {
                                if let Value::String(s) = x {
                                    strip(s);
                                }
                            }
                            continue;
                        }
                        _ => {}
                    }
                }
                unprefix_json(val, host);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| unprefix_json(x, host)),
        _ => {}
    }
}

/// Bodies that are the owner's or a page's own JSON, passed as they are:
/// an artifact page's state, whose keys (`id`, `session`) are the page's.
fn opaque(segs: &[&str]) -> bool {
    matches!(segs, ["v1", "artifacts", _, "state", ..])
}

/// `vscode://vscode-remote/ssh-remote+<address><path>`: opens a folder on
/// another machine in VS Code (or Cursor) over SSH.
pub fn remote_link(address: &str, path: &str) -> String {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let path = if path.starts_with('/') {
        path.to_owned()
    } else {
        format!("/{}", path.replace('\\', "/"))
    };
    let enc = |s: &str| -> String {
        s.chars()
            .map(|c| match c {
                ' ' => "%20".to_owned(),
                '#' => "%23".to_owned(),
                '?' => "%3F".to_owned(),
                '%' => "%25".to_owned(),
                c => c.to_string(),
            })
            .collect()
    };
    format!(
        "vscode://vscode-remote/ssh-remote+{}{}",
        enc(address),
        enc(&path)
    )
}

/// Swaps each `workspace` number in `v` that `to` knows; leaves the rest.
pub fn map_workspaces(v: &mut Value, to: &dyn Fn(u32) -> Option<u32>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m.iter_mut() {
                match x {
                    Value::Number(num) if k == "workspace" => {
                        let swapped = num
                            .as_u64()
                            .and_then(|w| u32::try_from(w).ok())
                            .and_then(to);
                        if let Some(w) = swapped {
                            *x = Value::from(w);
                        }
                    }
                    _ => map_workspaces(x, to),
                }
            }
        }
        Value::Array(a) => {
            for x in a {
                map_workspaces(x, to);
            }
        }
        _ => {}
    }
}

/// `t` with its `workspace` numbers swapped by `to`.
fn renumber<T: Serialize + serde::de::DeserializeOwned>(
    t: T,
    to: &dyn Fn(u32) -> Option<u32>,
) -> T {
    let Ok(mut v) = serde_json::to_value(&t) else {
        return t;
    };
    map_workspaces(&mut v, to);
    serde_json::from_value(v).unwrap_or(t)
}

fn rewrite<T: Serialize + serde::de::DeserializeOwned>(t: &T, host: &str) -> Option<T> {
    let mut v = serde_json::to_value(t).ok()?;
    prefix_json(&mut v, host);
    serde_json::from_value(v).ok()
}

/// Whether a peer's event goes on to the hub's clients.
fn forwarded(ev: &StreamEvent) -> bool {
    use StreamEvent::*;
    match ev {
        Mate { .. }
        | MateClosed { .. }
        | Session { .. }
        | Message { .. }
        | Artifact { .. }
        | ArtifactComment { .. }
        | Approval { .. }
        | ApprovalResolved { .. }
        | MessageDeleted { .. }
        | MessageRated { .. }
        | Passed { .. }
        | Notify { .. }
        | Term { .. }
        | TermClosed { .. }
        | StudioOpen { .. }
        | ShowBox { .. }
        | Handoff { .. }
        | Merge { .. }
        | Subagent { .. }
        | Turn { .. } => true,
        // Read apart: the connection and the peer's whole roster.
        Hello { .. } | Snapshot { .. } => false,
        // The hub decides alerts with its own rules, from the events.
        Alert { .. } => false,
        // The peer's own setup and settings, and its workspaces, which
        // are numbered its own way.
        Route { .. }
        | Usage { .. }
        | Routine { .. }
        | RoutineDeleted { .. }
        | AppAction { .. }
        | Integration { .. }
        | IntegrationRemoved { .. }
        | Workspace { .. }
        | RouterChat { .. }
        | Talk { .. }
        | Talking { .. }
        | CrewFeed { .. }
        | CrewBounds { .. }
        | Plugins { .. }
        | Skills { .. }
        | WorkspaceRemoved { .. }
        | Github { .. }
        | Remote { .. }
        | Hosts { .. }
        | ArtifactDraft { .. }
        | Prototype { .. }
        | PrototypeRemoved { .. }
        | PrototypeDraft { .. }
        | StepInput { .. }
        | TurnChanges { .. }
        | Appearance { .. }
        | Import { .. }
        | Scan { .. }
        | Call { .. }
        | AgentCatalog { .. } => false,
    }
}

/// A peer's event as the hub's clients get it, or `None` for one that
/// stays with the peer.
pub fn rewrite_event(ev: StreamEvent, host: &str) -> Option<StreamEvent> {
    // A peer that is a hub itself passes its own peers' events on; those
    // aren't this hub's to show.
    if !forwarded(&ev) || event_host(&ev).is_some() {
        return None;
    }
    rewrite(&ev, host)
}

/// The peer an event on the hub's stream came from (`StreamFrame.host`).
pub fn event_host(ev: &StreamEvent) -> Option<String> {
    use StreamEvent::*;
    let id: &str = match ev {
        Mate { mate } => return mate.host.clone(),
        MateClosed { id } => id,
        Session { session } => &session.id,
        ArtifactComment { comment } => &comment.id,
        Message { message } => &message.mate_id,
        Artifact { artifact } => &artifact.mate_id,
        Approval { approval } => &approval.mate_id,
        Term { term } => &term.mate_id,
        Handoff { handoff } => &handoff.to_id,
        Merge { merge } => &merge.mate_id,
        Alert { alert } => alert.mate_id.as_deref()?,
        ApprovalResolved { mate_id, .. }
        | MessageDeleted { mate_id, .. }
        | MessageRated { mate_id, .. }
        | Passed { mate_id, .. }
        | Notify { mate_id, .. }
        | TermClosed { mate_id, .. }
        | StudioOpen { mate_id, .. }
        | ShowBox { mate_id, .. }
        | Subagent { mate_id, .. }
        | Turn { mate_id, .. } => mate_id,
        _ => return None,
    };
    id.split_once(SEP).map(|(h, _)| h.to_owned())
}

#[cfg(test)]
mod tests;
