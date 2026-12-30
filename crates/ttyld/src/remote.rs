//! Remote access: a paired phone reaching this Mac's ttyld over Tailscale
//! (docs/SPEC.md, "Remote access").
//!
//! Off until the owner turns it on. Then ttyld listens on its Tailscale
//! addresses only (never 0.0.0.0) and every request passes four checks:
//!
//! 1. It arrived on a Tailscale address, so it came through WireGuard.
//! 2. Tailscale says the caller is signed in as the Mac's own account and
//!    isn't a tagged server (`tailscale whois`).
//! 3. It carries the bearer token a device got when it scanned the
//!    pairing QR code (only `POST /v1/pair` goes without one).
//! 4. The route is on its device kind's allowlist. A phone's: reading
//!    mates and messages, answering asks, sending and stopping, undoing or
//!    moving where a message went, talking to a project's Captain, how
//!    many tasks its mates work on at once, and which agents and models a
//!    new mate can start on. A host's (another
//!    ttyld, the hub, docs/HOSTS.md) is wider: starting and closing mates,
//!    workspaces, terminals, previews of any attached image, and
//!    `/v1/host`. Setup, secrets, tokens and pairing stay on
//!    the Mac for both.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::{broadcast, watch, Notify};
use ttyl_api::api::{
    DeviceKind, DeviceView, ErrorBody, PairRequest, PairResponse, PairingView, RemoteView,
    StreamEvent, TailnetView,
};

use crate::util::now_ms;

/// The port phones connect to, beside Rex's 37129.
pub const PORT: u16 = 37130;
/// How long a pairing code works.
pub const PAIRING_TTL_MS: i64 = 5 * 60 * 1000;
/// Wrong codes before the code is thrown away.
const PAIRING_TRIES: u32 = 5;
/// How long a `whois` answer is trusted.
const WHOIS_TTL: Duration = Duration::from_secs(60);
const FILE: &str = "remote.json";

// ---- Tailscale ------------------------------------------------------------

/// This Mac on the tailnet.
#[derive(Debug, Clone, PartialEq)]
pub struct SelfNode {
    pub dns_name: String,
    pub ips: Vec<IpAddr>,
    pub user_id: i64,
    pub login: String,
}

/// Who is calling.
#[derive(Debug, Clone, PartialEq)]
pub struct Peer {
    pub user_id: i64,
    pub login: String,
    pub tags: Vec<String>,
}

/// What ttyld needs from Tailscale. The real one runs the CLI; tests use
/// a fake.
pub trait Tailnet: Send + Sync + 'static {
    fn status(&self) -> Result<SelfNode, String>;
    fn whois(&self, ip: IpAddr) -> Result<Peer, String>;
}

/// The `tailscale` command line, wherever this Mac's Tailscale put it.
pub struct TailscaleCli {
    bin: Option<PathBuf>,
}

impl TailscaleCli {
    pub fn find() -> Self {
        // Same search as setup's Phone page, so both find the same
        // Tailscale: the app (Mac App Store or standalone, in /Applications
        // or ~/Applications), else the open-source command line.
        let bin = std::env::var_os("TTYL_TAILSCALE")
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .or_else(|| {
                ttyl_setup::find_tailscale(&ttyl_setup::Env::current()).map(|f| match f {
                    ttyl_setup::TailscaleInstall::App { bin, .. } => bin,
                    ttyl_setup::TailscaleInstall::Cli { bin } => bin,
                })
            });
        Self { bin }
    }

    fn json(&self, args: &[&str]) -> Result<serde_json::Value, String> {
        let bin = self
            .bin
            .as_ref()
            .ok_or("Tailscale isn't installed on this Mac.")?;
        // The Mac app's binary opens Tailscale's GUI instead of answering
        // when it has no terminal (as under launchd), unless told to act as
        // the command line.
        let out = std::process::Command::new(bin)
            .env("TAILSCALE_BE_CLI", "1")
            .args(args)
            .output()
            .map_err(|e| format!("couldn't run tailscale: {e}"))?;
        if !out.status.success() {
            return Err(explain_cli_error(&String::from_utf8_lossy(&out.stderr)));
        }
        // Skip any warning line printed before the JSON.
        let text = String::from_utf8_lossy(&out.stdout);
        let json = text.find('{').map_or(&text[..], |i| &text[i..]);
        serde_json::from_str(json).map_err(|e| format!("unexpected tailscale output: {e}"))
    }
}

impl Tailnet for TailscaleCli {
    fn status(&self) -> Result<SelfNode, String> {
        parse_status(&self.json(&["status", "--json"])?)
    }

    fn whois(&self, ip: IpAddr) -> Result<Peer, String> {
        parse_whois(&self.json(&["whois", "--json", &ip.to_string()])?)
    }
}

/// Turns the command line's own error into something a person can act on.
/// The Phone page offers the matching button (install, open, sign in).
pub fn explain_cli_error(stderr: &str) -> String {
    let first = stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let lower = first.to_ascii_lowercase();
    if lower.contains("failed to connect to local tailscale")
        || lower.contains("tailscaled.sock")
        || lower.contains("connection refused")
        || lower.contains("no such file or directory")
    {
        "Tailscale isn't running on this Mac.".into()
    } else if lower.contains("permission denied") || lower.contains("access denied") {
        "Tailscale is running but won't let ttyl in. Start it once with --operator set to your user.".into()
    } else if first.is_empty() {
        "Tailscale didn't answer.".into()
    } else {
        format!("Tailscale said: {first}")
    }
}

pub fn parse_status(v: &serde_json::Value) -> Result<SelfNode, String> {
    let state = v["BackendState"].as_str().unwrap_or("");
    if state != "Running" {
        return Err(match state {
            "NeedsLogin" => "Tailscale needs you to sign in.".into(),
            "Stopped" => "Tailscale is turned off.".into(),
            "" => "Tailscale isn't running.".into(),
            s => format!("Tailscale is {s}."),
        });
    }
    let me = &v["Self"];
    let user_id = me["UserID"]
        .as_i64()
        .ok_or("Tailscale didn't say who you are.")?;
    let login = v["User"][user_id.to_string()]["LoginName"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    let ips = me["TailscaleIPs"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str()?.parse().ok())
                .collect::<Vec<IpAddr>>()
        })
        .unwrap_or_default();
    if ips.is_empty() {
        return Err("This Mac has no Tailscale address yet.".into());
    }
    Ok(SelfNode {
        dns_name: me["DNSName"]
            .as_str()
            .unwrap_or("")
            .trim_end_matches('.')
            .to_owned(),
        ips,
        user_id,
        login,
    })
}

pub fn parse_whois(v: &serde_json::Value) -> Result<Peer, String> {
    let user = &v["UserProfile"];
    Ok(Peer {
        user_id: user["ID"].as_i64().ok_or("unknown Tailscale peer")?,
        login: user["LoginName"].as_str().unwrap_or("").to_owned(),
        tags: v["Node"]["Tags"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|t| t.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
    })
}

/// Tailscale's own range (100.64.0.0/10) and its IPv6 prefix.
pub fn is_tailnet_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            o[0] == 100 && (64..128).contains(&o[1])
        }
        IpAddr::V6(v6) => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

// ---- what a phone may do -------------------------------------------------

/// The routes a paired device may call. Everything else (profiles,
/// integrations, plugins, GitHub, workspaces' setup, routines) stays on
/// the Mac in v1.
pub fn allowed(method: &Method, path: &str) -> bool {
    let path = path.split('?').next().unwrap_or("");
    let segs: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let m = method.as_str();
    matches!(
        (m, segs.as_slice()),
        ("GET", ["v1", "health"])
            | ("GET", ["v1", "stream"])
            | ("GET", ["v1", "mates"])
            | ("GET", ["v1", "mates", _])
            | ("PATCH", ["v1", "mates", _])
            | ("GET", ["v1", "mates", _, "messages"])
            | ("GET", ["v1", "mates", _, "turns"])
            // A mate's Finished card: the PR it opened, for the diff view.
            | ("GET", ["v1", "github", "pulls", _, _, _])
            | ("GET", ["v1", "approvals"])
            | ("GET", ["v1", "merges"])
            | ("GET", ["v1", "workspaces"])
            | ("GET", ["v1", "usage"])
            | ("GET", ["v1", "agents"])
            // The Mac's look, which the phone follows (docs/DESIGN.md, "On the iPhone").
            | ("GET", ["v1", "appearance"])
            | ("GET", ["v1", "files", _])
            | ("GET", ["v1", "artifacts"])
            | ("GET", ["v1", "artifacts", _])
            | ("GET", ["v1", "artifacts", _, "v", _, "raw"])
            | ("GET", ["v1", "artifacts", _, "changes"])
            | ("POST", ["v1", "artifacts", _, "restore"])
            | ("POST", ["v1", "artifacts", _, "edit"])
            | ("GET", ["v1", "artifacts", _, "comments"])
            | ("POST", ["v1", "artifacts", _, "comments"])
            // A page that talks back (docs/ARTIFACTS-PHASE-3.md, C9).
            | ("PUT" | "DELETE", ["v1", "artifacts", _, "grants", "message" | "state"])
            | ("GET" | "PUT", ["v1", "artifacts", _, "state"])
            | ("POST", ["v1", "artifacts", _, "message"])
            | ("GET", ["v1", "messages", _, "attachments", _])
            | ("PUT", ["v1", "messages", _, "rating"])
            | ("POST", ["v1", "messages"])
            // A photo or file for the next message, saved under ttyld's uploads.
            | ("POST", ["v1", "uploads"])
            | ("POST", ["v1", "approvals", _])
            | ("POST", ["v1", "merges", _])
            | ("POST", ["v1", "mates", _, "stop"])
            | ("POST", ["v1", "mates", _, "restart"])
            | ("POST", ["v1", "mates", _, "queue", _, "now"])
            | ("DELETE", ["v1", "mates", _, "queue", _])
            | ("DELETE", ["v1", "pair"])
            // Where a message with no target went, and the owner's answer
            // to it; who has a session or a run (docs/PROJECTS-PHASE-4.md, 4.9).
            | ("GET", ["v1", "routes", "proposed" | "asking"])
            // "Ask me which mate": whether it is on, read-only; changing
            // it stays on the Mac.
            | ("GET", ["v1", "router"])
            | ("POST", ["v1", "routes", _, "undo" | "reassign" | "accept"])
            | ("GET", ["v1", "mates", _, "sessions"])
            | ("POST", ["v1", "sessions", _, "reassign"])
            | ("GET", ["v1", "runs"])
            | ("POST", ["v1", "runs", _, "reassign"])
            // A project's backlog and sessions, picking one up, clearing
            // and resuming (docs/PROJECTS-PHASE-6.md, 6.5).
            | ("GET", ["v1", "workspaces", _, "sessions"])
            | ("POST", ["v1", "sessions", _, "pickup"])
            | ("POST", ["v1", "mates", _, "clear"])
            | ("POST", ["v1", "mates", _, "sessions", _, "resume"])
            // A project's Captain: its chat, saying something to it (as
            // `POST /v1/messages` takes, attachments and artifacts too),
            // and answering an ask it relayed. Editing the crew's bounds
            // or undoing a steer stays on the Mac.
            | ("GET" | "POST", ["v1", "workspaces", _, "router", "chat"])
            | ("POST", ["v1", "workspaces", _, "router", "asks", _])
            | ("GET", ["v1", "workspaces", _, "crew", "lanes"])
            // How many tasks each of its mates works on at once: the one
            // workspace setting a phone changes. The rest (`PUT
            // /v1/workspaces/{n}`: folders, variables) stays on the Mac.
            | ("PUT", ["v1", "workspaces", _, "mate-tasks"])
            // A photo sent to the Captain, for its tile. A phone gets only
            // what is in ttyld's uploads (`Core::preview_upload`).
            | ("POST", ["v1", "previews"])
    )
}

/// The routes a paired host (the hub, docs/HOSTS.md) may call: a phone's,
/// and what running mates here for the hub takes, including this
/// machine's copy of a hub's workspace (`POST /v1/workspaces/place`, which
/// may clone with this machine's GitHub sign-in). Never other setup
/// (profiles, integrations, plugins, skills, routines, GitHub, the owner's
/// own workspaces), secrets, integration tokens or pairing another device.
pub fn allowed_host(method: &Method, path: &str) -> bool {
    let bare = path.split('?').next().unwrap_or("");
    let segs: Vec<&str> = bare.trim_start_matches('/').split('/').collect();
    let m = method.as_str();
    // The owner's own workspaces: their phone's to set, not a hub's.
    if matches!(segs.as_slice(), ["v1", "workspaces", _, "mate-tasks"]) {
        return false;
    }
    if allowed(method, path) {
        return true;
    }
    matches!(
        (m, segs.as_slice()),
        ("GET" | "PATCH", ["v1", "host"])
            | ("GET", ["v1", "version"])
            // Starting, closing, moving and reopening mates.
            | ("POST", ["v1", "mates"])
            | ("POST", ["v1", "mates", "receive"])
            | ("GET", ["v1", "archived"])
            | (
                "POST",
                ["v1", "mates", _, "archive" | "reopen" | "branch" | "helpers" | "export" | "move" | "wake"]
            )
            | ("GET", ["v1", "mates", _, "set" | "memory" | "subagents" | "attach"])
            | ("POST", ["v1", "mates", _, "queue", _, "steer"])
            | ("POST", ["v1", "mates", _, "subagents", _, "stop" | "note"])
            | ("GET", ["v1", "mates", _, "steps", _, "output"])
            // Terminals.
            | ("GET" | "POST", ["v1", "mates", _, "terms"])
            | ("DELETE", ["v1", "terms", _])
            | ("POST", ["v1", "terms", _, "input" | "resize"])
            | ("GET", ["v1", "terms", _, "io"])
            // Workspaces: the hub's, placed here; the rest read-only, and
            // their browser.
            | ("POST", ["v1", "workspaces", "place"])
            | ("GET", ["v1", "workspaces", _])
            | ("GET", ["v1", "workspaces", _, "routes" | "memory" | "team" | "browser"])
    )
}

/// Whether a device of `kind` may call `method path`.
pub fn allowed_for(kind: DeviceKind, method: &Method, path: &str) -> bool {
    match kind {
        DeviceKind::Phone => allowed(method, path),
        DeviceKind::Host => allowed_host(method, path),
    }
}

// ---- state ----------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Device {
    id: String,
    name: String,
    /// Devices paired before hosts existed are phones.
    #[serde(default)]
    kind: DeviceKind,
    login: String,
    /// SHA-256 of the token, hex. The token itself is never stored.
    token_sha256: String,
    created_at: i64,
    #[serde(default)]
    last_seen_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    devices: Vec<Device>,
}

struct Pairing {
    code: String,
    expires_at: i64,
    tries: u32,
}

struct Listening {
    addrs: Vec<SocketAddr>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

struct State_ {
    saved: Saved,
    node: Option<SelfNode>,
    error: Option<String>,
    pairing: Option<Pairing>,
    /// A code from `ttyl host pair`, apart from the phone's so neither
    /// throws the other away.
    host_pairing: Option<Pairing>,
    listening: Option<Listening>,
    whois: HashMap<IpAddr, (Instant, Result<Peer, String>)>,
    /// Flips to `true` when a device is removed, closing its sockets.
    revoked: HashMap<String, watch::Sender<bool>>,
}

pub struct Remote {
    file: PathBuf,
    host: String,
    tailnet: Arc<dyn Tailnet>,
    state: Mutex<State_>,
    events: broadcast::Sender<StreamEvent>,
    wake: Notify,
}

/// Put on every authenticated request: which device, and a signal that
/// fires if it's removed while a socket is open.
#[derive(Clone)]
pub struct DeviceAuth {
    pub id: String,
    pub kind: DeviceKind,
    pub revoked: watch::Receiver<bool>,
}

fn hash(token: &str) -> String {
    let d = Sha256::digest(token.as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

fn new_token() -> String {
    use base64::Engine;
    use rand::Rng;
    let mut b = [0u8; 32];
    rand::rng().fill_bytes(&mut b);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

fn new_code() -> String {
    use rand::RngExt;
    // No 0/O, 1/l/I: it may be typed by hand.
    const ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    let mut rng = rand::rng();
    (0..8)
        .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
        .collect()
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn qr_svg(data: &str) -> String {
    use qrcode::render::svg;
    match qrcode::QrCode::new(data.as_bytes()) {
        Ok(code) => code
            .render::<svg::Color>()
            .min_dimensions(220, 220)
            .dark_color(svg::Color("#000000"))
            .light_color(svg::Color("#ffffff"))
            .build(),
        Err(_) => String::new(),
    }
}

impl Remote {
    pub fn new(
        data_dir: &std::path::Path,
        host: String,
        tailnet: Arc<dyn Tailnet>,
        events: broadcast::Sender<StreamEvent>,
    ) -> Arc<Self> {
        let file = data_dir.join(FILE);
        let saved: Saved = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Arc::new(Self {
            file,
            host,
            tailnet,
            state: Mutex::new(State_ {
                saved,
                node: None,
                error: None,
                pairing: None,
                host_pairing: None,
                listening: None,
                whois: HashMap::new(),
                revoked: HashMap::new(),
            }),
            events,
            wake: Notify::new(),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State_> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn port(st: &State_) -> u16 {
        st.saved.port.unwrap_or(PORT)
    }

    fn save(&self, st: &State_) {
        let Ok(bytes) = serde_json::to_vec_pretty(&st.saved) else {
            return;
        };
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = self.file.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = crate::util::restrict_to_owner(&tmp, 0o600);
            let _ = std::fs::rename(&tmp, &self.file);
        }
    }

    fn view_of(&self, st: &State_) -> RemoteView {
        let now = now_ms();
        RemoteView {
            enabled: st.saved.enabled,
            port: Self::port(st),
            tailnet: st.node.as_ref().map(|n| TailnetView {
                dns_name: n.dns_name.clone(),
                ips: n.ips.iter().map(|i| i.to_string()).collect(),
                login: n.login.clone(),
            }),
            listening: st
                .listening
                .as_ref()
                .map(|l| l.addrs.iter().map(|a| a.to_string()).collect())
                .unwrap_or_default(),
            error: st.error.clone(),
            devices: st
                .saved
                .devices
                .iter()
                .map(|d| DeviceView {
                    id: d.id.clone(),
                    name: d.name.clone(),
                    kind: d.kind,
                    login: d.login.clone(),
                    created_at: d.created_at,
                    last_seen_at: d.last_seen_at,
                })
                .collect(),
            pairing: self.pairing_view(st, DeviceKind::Phone, now),
            host_pairing: self.pairing_view(st, DeviceKind::Host, now),
        }
    }

    fn pairing_view(&self, st: &State_, kind: DeviceKind, now: i64) -> Option<PairingView> {
        let p = slot(st, kind).as_ref().filter(|p| p.expires_at > now)?;
        let node = st.node.as_ref()?;
        let mut url = self.pair_url(node, Self::port(st), &p.code);
        let qr_svg = match kind {
            DeviceKind::Phone => qr_svg(&url),
            // Typed into the hub, never scanned.
            DeviceKind::Host => {
                url.push_str("&kind=host");
                String::new()
            }
        };
        Some(PairingView {
            code: p.code.clone(),
            expires_at: p.expires_at,
            qr_svg,
            url,
        })
    }

    fn pair_url(&self, node: &SelfNode, port: u16, code: &str) -> String {
        let ip = node
            .ips
            .iter()
            .find(|i| i.is_ipv4())
            .or(node.ips.first())
            .map(|i| i.to_string())
            .unwrap_or_default();
        format!(
            "ttyl://pair?host={}&ip={}&port={port}&code={code}&name={}",
            enc(&node.dns_name),
            enc(&ip),
            enc(&self.host)
        )
    }

    pub fn view(&self) -> RemoteView {
        let st = self.lock();
        self.view_of(&st)
    }

    fn publish(&self, st: &State_) {
        let _ = self.events.send(StreamEvent::Remote {
            remote: self.view_of(st),
        });
    }

    /// Turns phone access on or off.
    pub fn set_enabled(&self, enabled: bool) -> RemoteView {
        let view = {
            let mut st = self.lock();
            st.saved.enabled = enabled;
            if !enabled {
                st.pairing = None;
                st.host_pairing = None;
            }
            self.save(&st);
            self.view_of(&st)
        };
        self.wake.notify_one();
        view
    }

    /// Starts a pairing for a phone or a host: a fresh code, good for five
    /// minutes.
    pub fn start_pairing(&self, kind: DeviceKind) -> Result<RemoteView, String> {
        let mut st = self.lock();
        if !st.saved.enabled {
            return Err(match kind {
                DeviceKind::Phone => "Turn on phone access first.",
                DeviceKind::Host => "Turn on tailnet access first.",
            }
            .into());
        }
        if st.node.is_none() {
            return Err(st
                .error
                .clone()
                .unwrap_or_else(|| "Tailscale isn't ready yet.".into()));
        }
        *slot_mut(&mut st, kind) = Some(Pairing {
            code: new_code(),
            expires_at: now_ms() + PAIRING_TTL_MS,
            tries: 0,
        });
        let view = self.view_of(&st);
        self.publish(&st);
        Ok(view)
    }

    pub fn cancel_pairing(&self, kind: DeviceKind) -> RemoteView {
        let mut st = self.lock();
        *slot_mut(&mut st, kind) = None;
        self.publish(&st);
        self.view_of(&st)
    }

    /// Removes a device; its open sockets close at once.
    pub fn remove_device(&self, id: &str) -> Result<RemoteView, String> {
        let mut st = self.lock();
        let before = st.saved.devices.len();
        st.saved.devices.retain(|d| d.id != id);
        if st.saved.devices.len() == before {
            return Err(format!("no device {id}"));
        }
        if let Some(tx) = st.revoked.remove(id) {
            let _ = tx.send(true);
        }
        self.save(&st);
        self.publish(&st);
        Ok(self.view_of(&st))
    }

    /// Stands in for a running Tailscale, so tests can open codes.
    #[cfg(test)]
    pub(crate) fn set_node(&self, node: SelfNode) {
        self.lock().node = Some(node);
    }

    /// A phone's or a hub's `POST /v1/pair`. The code says which kind of
    /// device it pairs.
    pub fn pair(
        &self,
        req: &PairRequest,
        login: &str,
    ) -> Result<PairResponse, (StatusCode, String)> {
        let mut st = self.lock();
        let now = now_ms();
        let open: Vec<DeviceKind> = [DeviceKind::Phone, DeviceKind::Host]
            .into_iter()
            .filter(|k| slot(&st, *k).as_ref().is_some_and(|p| p.expires_at > now))
            .collect();
        if open.is_empty() {
            return Err((
                StatusCode::GONE,
                match req.kind {
                    Some(DeviceKind::Host) => {
                        "No host pairing code is open. Run `ttyl host pair` on that machine."
                    }
                    _ => "No pairing code is open. Show a new one in ttyl's Settings on your Mac.",
                }
                .into(),
            ));
        }
        let code = req.code.trim().to_ascii_uppercase().replace(['-', ' '], "");
        let hit = open
            .iter()
            .copied()
            .find(|k| slot(&st, *k).as_ref().is_some_and(|p| p.code == code))
            // A code for the other kind counts as a wrong one.
            .filter(|k| req.kind.is_none_or(|want| want == *k));
        let Some(kind) = hit else {
            for k in open {
                let s = slot_mut(&mut st, k);
                if let Some(p) = s.as_mut() {
                    p.tries += 1;
                    if p.tries >= PAIRING_TRIES {
                        *s = None;
                    }
                }
            }
            self.publish(&st);
            return Err((StatusCode::FORBIDDEN, "That code doesn't match.".into()));
        };
        *slot_mut(&mut st, kind) = None;
        let name: String = req.name.trim().chars().take(60).collect();
        let token = new_token();
        let device = Device {
            id: crate::util::new_id("dev"),
            name: match (name.is_empty(), kind) {
                (false, _) => name,
                (true, DeviceKind::Phone) => "Phone".into(),
                (true, DeviceKind::Host) => "Host".into(),
            },
            kind,
            login: login.to_owned(),
            token_sha256: hash(&token),
            created_at: now,
            last_seen_at: Some(now),
        };
        let device_id = device.id.clone();
        tracing::info!(device = %device_id, name = %device.name, ?kind, "device paired");
        st.saved.devices.push(device);
        self.save(&st);
        self.publish(&st);
        Ok(PairResponse {
            device_id,
            token,
            host: self.host.clone(),
            kind,
        })
    }

    /// The device holding `token`, marking it seen.
    fn authenticate(&self, token: &str) -> Option<DeviceAuth> {
        let h = hash(token);
        let mut st = self.lock();
        let now = now_ms();
        let d = st.saved.devices.iter_mut().find(|d| d.token_sha256 == h)?;
        let id = d.id.clone();
        let kind = d.kind;
        // Saved at most once a minute.
        let stale = d.last_seen_at.is_none_or(|t| now - t > 60_000);
        d.last_seen_at = Some(now);
        if stale {
            self.save(&st);
        }
        let rx = st
            .revoked
            .entry(id.clone())
            .or_insert_with(|| watch::channel(false).0)
            .subscribe();
        Some(DeviceAuth {
            id,
            kind,
            revoked: rx,
        })
    }

    /// Whether `ip` is a device signed in to the Mac owner's Tailscale
    /// account. Returns the caller's login.
    async fn owner(self: &Arc<Self>, ip: IpAddr) -> Result<String, String> {
        if !is_tailnet_ip(ip) {
            return Err("not a Tailscale address".into());
        }
        let me = {
            let st = self.lock();
            let Some(node) = st.node.clone() else {
                return Err("Tailscale isn't ready".into());
            };
            if let Some((at, r)) = st.whois.get(&ip) {
                if at.elapsed() < WHOIS_TTL {
                    return check(&node, r);
                }
            }
            node
        };
        let tn = Arc::clone(&self.tailnet);
        let r = tokio::task::spawn_blocking(move || tn.whois(ip))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        let out = check(&me, &r);
        let mut st = self.lock();
        if st.whois.len() > 256 {
            st.whois.clear();
        }
        st.whois.insert(ip, (Instant::now(), r));
        out
    }

    /// Keeps the listeners in line with the setting and the tailnet,
    /// checking every 15 seconds and whenever the setting changes.
    pub fn start(self: &Arc<Self>, app: Router) {
        let me = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                me.reconcile(&app).await;
                tokio::select! {
                    _ = me.wake.notified() => {}
                    _ = tokio::time::sleep(Duration::from_secs(15)) => {}
                }
            }
        });
    }

    async fn reconcile(self: &Arc<Self>, app: &Router) {
        let enabled = self.lock().saved.enabled;
        let status = if enabled {
            let tn = Arc::clone(&self.tailnet);
            Some(
                tokio::task::spawn_blocking(move || tn.status())
                    .await
                    .unwrap_or_else(|e| Err(e.to_string())),
            )
        } else {
            None
        };
        let mut st = self.lock();
        let before = self.view_of(&st);
        let port = Self::port(&st);
        match status {
            None => {
                stop(&mut st);
                st.error = None;
            }
            Some(Err(e)) => {
                stop(&mut st);
                st.node = None;
                st.error = Some(e);
            }
            Some(Ok(node)) => {
                let want: Vec<SocketAddr> = node
                    .ips
                    .iter()
                    .map(|ip| SocketAddr::new(*ip, port))
                    .collect();
                if node.user_id != st.node.as_ref().map(|n| n.user_id).unwrap_or(node.user_id) {
                    st.whois.clear();
                }
                st.node = Some(node);
                let same = st.listening.as_ref().is_some_and(|l| {
                    let mut a = l.addrs.clone();
                    let mut b = want.clone();
                    a.sort();
                    b.sort();
                    a == b
                });
                if !same {
                    stop(&mut st);
                    let mut addrs = vec![];
                    let mut tasks = vec![];
                    let mut errors = vec![];
                    for addr in want {
                        match std::net::TcpListener::bind(addr).and_then(|l| {
                            l.set_nonblocking(true)?;
                            tokio::net::TcpListener::from_std(l)
                        }) {
                            Ok(listener) => {
                                let svc = self.router(app.clone());
                                tasks.push(tokio::spawn(async move {
                                    let _ = axum::serve(
                                        listener,
                                        svc.into_make_service_with_connect_info::<SocketAddr>(),
                                    )
                                    .await;
                                }));
                                tracing::info!("phone access on http://{addr}");
                                addrs.push(addr);
                            }
                            Err(e) => errors.push(format!("{addr}: {e}")),
                        }
                    }
                    st.error = (addrs.is_empty() && !errors.is_empty())
                        .then(|| format!("Couldn't listen on {}", errors.join(", ")));
                    if !addrs.is_empty() {
                        st.listening = Some(Listening { addrs, tasks });
                    }
                }
            }
        }
        if self.view_of(&st) != before {
            self.publish(&st);
        }
    }

    /// The router phones talk to: `/v1/pair`, then the app API behind
    /// the checks.
    pub fn router(self: &Arc<Self>, app: Router) -> Router {
        Router::new()
            .route("/v1/pair", post(pair).delete(unpair))
            .with_state(Arc::clone(self))
            .merge(app)
            .layer(axum::middleware::from_fn_with_state(
                Arc::clone(self),
                guard,
            ))
    }
}

fn slot(st: &State_, kind: DeviceKind) -> &Option<Pairing> {
    match kind {
        DeviceKind::Phone => &st.pairing,
        DeviceKind::Host => &st.host_pairing,
    }
}

fn slot_mut(st: &mut State_, kind: DeviceKind) -> &mut Option<Pairing> {
    match kind {
        DeviceKind::Phone => &mut st.pairing,
        DeviceKind::Host => &mut st.host_pairing,
    }
}

fn stop(st: &mut State_) {
    if let Some(l) = st.listening.take() {
        for t in l.tasks {
            t.abort();
        }
        // Open sockets end with their tasks' connections; close streams too.
        for tx in st.revoked.values() {
            let _ = tx.send(true);
        }
        st.revoked.clear();
    }
}

fn check(me: &SelfNode, r: &Result<Peer, String>) -> Result<String, String> {
    match r {
        Ok(p) if p.user_id == me.user_id && p.tags.is_empty() => Ok(p.login.clone()),
        Ok(p) if !p.tags.is_empty() => Err("tagged devices can't use ttyl".into()),
        Ok(p) => Err(format!("{} isn't this Mac's Tailscale account", p.login)),
        Err(e) => Err(e.clone()),
    }
}

fn deny(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(ErrorBody { error: msg.into() })).into_response()
}

/// The Tailscale login a request was checked against.
#[derive(Clone)]
struct Login(String);

async fn guard(
    State(remote): State<Arc<Remote>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut req: Request<Body>,
    next: Next,
) -> Response {
    let login = match remote.owner(peer.ip()).await {
        Ok(l) => l,
        Err(e) => {
            tracing::warn!(%peer, "refused: {e}");
            return deny(
                StatusCode::FORBIDDEN,
                "This device isn't allowed to reach ttyl.",
            );
        }
    };
    let path = req.uri().path().to_owned();
    if req.method() == Method::POST && path == "/v1/pair" {
        req.extensions_mut().insert(Login(login));
        return next.run(req).await;
    }
    let token = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_owned);
    let Some(auth) = token.and_then(|t| remote.authenticate(&t)) else {
        return deny(
            StatusCode::UNAUTHORIZED,
            "Pair this device first: Settings › Phone on your Mac.",
        );
    };
    if !allowed_for(auth.kind, req.method(), &path) {
        return deny(StatusCode::FORBIDDEN, "That's only available on the Mac.");
    }
    req.extensions_mut().insert(auth);
    next.run(req).await
}

async fn pair(
    State(remote): State<Arc<Remote>>,
    axum::Extension(Login(login)): axum::Extension<Login>,
    Json(body): Json<PairRequest>,
) -> Response {
    match remote.pair(&body, &login) {
        Ok(r) => Json(r).into_response(),
        Err((status, msg)) => deny(status, msg),
    }
}

/// A phone's `DELETE /v1/pair`: it unpairs itself.
async fn unpair(
    State(remote): State<Arc<Remote>>,
    axum::Extension(auth): axum::Extension<DeviceAuth>,
) -> Response {
    match remote.remove_device(&auth.id) {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => deny(StatusCode::NOT_FOUND, e),
    }
}

#[cfg(test)]
mod tests;
