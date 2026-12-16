//! Claude Code inside ttyld, with no Bun worker (spike #827).
//!
//! Today every Claude mate is a `ttyl-worker` (Bun) that drives the Agent
//! SDK, which spawns `claude`. Here ttyld spawns `claude` itself, speaks
//! its stream-json and control protocol, and serves the ttyl tools as an
//! MCP server over HTTP (`direct/mcp.rs`). It is a port of
//! `channel/src/sdk.ts` and `activity.ts`, kept to what the spike needed to
//! measure; `docs/SPIKE-827.md` lists what is not ported.
//!
//! It stays behind a per-profile flag, `"claude_in_ttyld": true` in the
//! profile's `ttyl.json`, and only for Claude mates on a plan login. Every
//! other mate, and every API-key profile, still runs the worker.
//!
//! Each driver is one tokio task per mate. It talks to ttyld's own hub
//! over a loopback WebSocket, exactly as the worker does, so `Core` never
//! learns the difference: the same `hello`, `event`, `permission_request`
//! and `activity` frames. Skipping the socket for direct calls is an easy
//! later saving, and not needed to answer the spike's question.

mod mcp;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Context};
use futures_util::{SinkExt, StreamExt};
use rand::RngExt;
use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot, Notify};
use tokio_tungstenite::tungstenite::Message;
use ttyl_api::api::ProfileMode;

use crate::engine::{Engine, LaunchSpec, WorkerExit};
use mcp::{ToolCall, ToolHub};

/// What the worker tells `claude` besides the tool rules (`INSTRUCTIONS`,
/// generated from `channel/src/tools.ts`).
const INSTRUCTIONS: &str = include_str!("direct/instructions.txt");

/// A running turn's draft goes out at most this often (`THROTTLE_MS`).
const THROTTLE: Duration = Duration::from_millis(120);
/// How long an interrupt gets before the session is killed (`STOP_GRACE_MS`).
const STOP_GRACE: Duration = Duration::from_secs(10);
/// Characters of a step's text, command and output that go to ttyld.
const MAX_TEXT: usize = 4000;
const MAX_INPUT: usize = 2000;
/// What `claude` says when the session it was asked to resume is gone.
const GONE: &str = "No conversation found with session ID";

/// Variables `claude` may see. Everything else, plan tokens included, stays
/// out (`PASS_ENV` in sdk.ts).
const PASS_ENV: &[&str] = &[
    "PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "SHELL", "TERM",
];

/// Whether a profile asked for Claude to run inside ttyld.
pub fn flag_on(profile_dir: &Path) -> bool {
    std::fs::read_to_string(profile_dir.join("ttyl.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .is_some_and(|v| v["claude_in_ttyld"] == json!(true))
}

/// Whether this mate runs in ttyld: the profile asked, it is a Claude mate
/// and the profile is on a plan login (API-key profiles keep the worker,
/// which knows how to read the key).
fn wants(spec: &LaunchSpec) -> bool {
    flag_on(&spec.profile_dir)
        && spec.mode == ProfileMode::Subscription
        && !crate::agents::other_agent(spec.model.as_deref())
}

/// What a driver shares with the engine.
struct Live {
    alive: AtomicBool,
    /// `claude`'s process id while it runs, for `GET /v1/stats`.
    pid: AtomicU32,
    stop: Notify,
}

/// Runs flagged Claude mates in this process, and every other mate through
/// `inner`.
pub struct DirectEngine {
    inner: Arc<dyn Engine>,
    claude: String,
    rt: tokio::runtime::Handle,
    tools: Arc<ToolHub>,
    live: Mutex<HashMap<String, Arc<Live>>>,
    /// A Claude mate has started on the worker. The warm spare worker is
    /// only for those: while every Claude mate runs here, it is a Bun
    /// process (about 35 MB) nobody takes.
    worker_used: AtomicBool,
}

impl DirectEngine {
    /// Must be built inside the runtime ttyld runs on.
    pub fn new(inner: Arc<dyn Engine>, claude: String) -> Self {
        Self {
            inner,
            claude,
            rt: tokio::runtime::Handle::current(),
            tools: ToolHub::new(),
            live: Mutex::new(HashMap::new()),
            worker_used: AtomicBool::new(false),
        }
    }

    fn direct(&self, key: &str) -> Option<Arc<Live>> {
        self.live.lock().unwrap().get(key).cloned()
    }
}

impl Engine for DirectEngine {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        let key = spec.key();
        if let Some(old) = self.live.lock().unwrap().remove(&key) {
            old.stop.notify_one();
        }
        if !wants(spec) {
            if !crate::agents::other_agent(spec.model.as_deref()) {
                self.worker_used.store(true, Ordering::SeqCst);
            }
            return self.inner.start(spec);
        }
        let addr = self
            .tools
            .ensure(&self.rt)
            .context("the mate tools server")?;
        let live = Arc::new(Live {
            alive: AtomicBool::new(true),
            pid: AtomicU32::new(0),
            stop: Notify::new(),
        });
        self.live
            .lock()
            .unwrap()
            .insert(key.clone(), Arc::clone(&live));
        let ctx = Ctx {
            spec: spec.clone(),
            claude: self.claude.clone(),
            tools: Arc::clone(&self.tools),
            tools_addr: addr,
            live: Arc::clone(&live),
        };
        self.rt.spawn(async move {
            let name = ctx.spec.key();
            if let Err(e) = drive(ctx).await {
                tracing::warn!("{name}: the in-process Claude engine ended: {e:#}");
            }
            live.alive.store(false, Ordering::SeqCst);
            live.pid.store(0, Ordering::SeqCst);
        });
        Ok(())
    }

    fn stop(&self, mate_id: &str) {
        match self.live.lock().unwrap().remove(mate_id) {
            Some(live) => live.stop.notify_one(),
            None => self.inner.stop(mate_id),
        }
    }

    fn alive(&self, mate_id: &str) -> Option<bool> {
        match self.direct(mate_id) {
            Some(l) => Some(l.alive.load(Ordering::SeqCst)),
            None => self.inner.alive(mate_id),
        }
    }

    fn exit(&self, mate_id: &str) -> Option<WorkerExit> {
        match self.direct(mate_id) {
            Some(_) => None,
            None => self.inner.exit(mate_id),
        }
    }

    fn attach_command(&self, mate_id: &str) -> Option<String> {
        self.inner.attach_command(mate_id)
    }

    fn quick_command(&self) -> Option<std::process::Command> {
        self.inner.quick_command()
    }

    fn pid(&self, mate_id: &str) -> Option<u32> {
        match self.direct(mate_id) {
            Some(l) => Some(l.pid.load(Ordering::SeqCst)).filter(|p| *p != 0),
            None => self.inner.pid(mate_id),
        }
    }

    fn used_spare(&self, mate_id: &str) -> bool {
        self.direct(mate_id).is_none() && self.inner.used_spare(mate_id)
    }

    fn tend_spare(&self, want: bool) {
        let idle = self.live.lock().unwrap().is_empty() || self.worker_used.load(Ordering::SeqCst);
        self.inner.tend_spare(want && idle);
    }

    fn spare_pid(&self) -> Option<u32> {
        self.inner.spare_pid()
    }
}

struct Ctx {
    spec: LaunchSpec,
    claude: String,
    tools: Arc<ToolHub>,
    tools_addr: std::net::SocketAddr,
    live: Arc<Live>,
}

/// What a driver's single loop reacts to.
enum Ev {
    /// A frame from ttyld.
    Hub(Value),
    HubClosed,
    /// A line from the running `claude` (by its generation).
    Claude(u64, Value),
    ClaudeExit(u64, String),
    Stderr(u64, String),
    /// `claude` called one of the ttyl tools.
    Tool(ToolCall),
    /// The draft is due.
    Flush,
    /// An interrupt got no answer in time.
    HardStop(String),
    /// A tool call has been open for a while: tell ttyld's watchdog.
    Beat,
    Stop,
}

/// An owner message, waiting or running.
struct Turn {
    msg_id: String,
    content: String,
    meta: Value,
    replied: bool,
    stopped: bool,
    /// The user messages `claude` has yet to answer: this turn's and the
    /// ones steered into it.
    pending: HashSet<String>,
    held: Option<Option<String>>,
    steered: Vec<String>,
    delivered_at: Instant,
    fed_at: Option<Instant>,
    first_event_at: Option<Instant>,
}

/// What a frame we sent is waiting for.
enum Waiting {
    /// A tool call: the text to answer with when ttyld says nothing.
    Tool(oneshot::Sender<Result<String, String>>, String),
    /// `claude` is waiting on a hook that starts a helper.
    HelperHook(String),
}

/// A permission card ttyld has, and the `claude` request it answers.
struct Approval {
    control_id: String,
    tool_use_id: Value,
    input: Value,
}

/// A tool call the model has made and `claude` hasn't answered yet.
struct OpenTool {
    name: String,
    line: String,
    /// Unix milliseconds.
    since: i64,
}

/// How often a running tool is reported (`BUSY_EVERY_MS`): ttyld takes a
/// mate silent for ten minutes as stalled, and a build can run longer.
const BEAT: Duration = Duration::from_secs(60);

/// A content block being streamed.
#[derive(Default)]
struct Block {
    name: String,
    buf: String,
}

struct Driver {
    ctx: Ctx,
    locale: String,
    token: String,
    sink: futures_util::stream::SplitSink<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        Message,
    >,
    ev: mpsc::UnboundedSender<Ev>,
    next_req: u64,
    waiting: HashMap<u64, Waiting>,
    /// Frames sent after any open approval is answered, and the ones that
    /// can't wait: ttyld takes any other frame as a sign the card was
    /// answered elsewhere.
    held: Vec<String>,
    urgent: Vec<String>,
    approvals: HashMap<String, Approval>,
    // The session.
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    gen: u64,
    resuming: bool,
    gone: bool,
    commands_reported: bool,
    reported_ids: HashSet<String>,
    // The mate.
    effort: Option<String>,
    mode: String,
    epoch: Option<i64>,
    claim_lost: bool,
    inbox: VecDeque<Turn>,
    current: Option<Turn>,
    reported_queue: String,
    // The live turn.
    blocks: HashMap<u64, Block>,
    draft: Option<(String, String)>,
    sent_draft: String,
    flush_due: bool,
    open_tools: HashMap<String, OpenTool>,
    /// A `Beat` is scheduled, and ttyld has been told a tool is running.
    beating: bool,
    beaten: bool,
    context: Option<u64>,
    started: Instant,
    mem_write: Vec<PathBuf>,
    mem_read: Vec<PathBuf>,
    outside: Value,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn uuid() -> String {
    let mut b: [u8; 16] = rand::rng().random();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

fn token() -> String {
    let b: [u8; 24] = rand::rng().random();
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    let mut out: String = s.chars().take(n.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn tail(s: &str, n: usize) -> String {
    let count = s.chars().count();
    if count <= n {
        return s.to_string();
    }
    let rest: String = s.chars().skip(count - n + 1).collect();
    format!("…{rest}")
}

/// ttyl's permission modes in Claude Code's words (`sdkMode`).
fn sdk_mode(m: &str) -> &'static str {
    match m {
        "accept_edits" => "acceptEdits",
        "plan" => "plan",
        "auto" => "auto",
        _ => "default",
    }
}

/// Newer models need the adaptive setting to stream their thinking (`thinkingFor`).
fn modern_model(model: Option<&str>) -> bool {
    let m = model.unwrap_or("").to_lowercase();
    // claude-3, and opus/sonnet/haiku 4 up to 4-5, with an optional date or suffix.
    let legacy = m.contains("claude-3")
        || ["opus", "sonnet", "haiku"].iter().any(|f| {
            ["-4", "-4-0", "-4-1", "-4-2", "-4-3", "-4-4", "-4-5"]
                .iter()
                .any(|v| {
                    let stem = format!("{f}{v}");
                    match m.find(&stem) {
                        None => false,
                        Some(i) => {
                            let rest = &m[i + stem.len()..];
                            rest.is_empty()
                                || rest.starts_with(['@', ':', '['])
                                || rest.starts_with("-v")
                                || (rest.starts_with('-')
                                    && rest.len() == 9
                                    && rest[1..].chars().all(|c| c.is_ascii_digit()))
                        }
                    }
                })
        });
    !legacy
}

/// A Claude Code message on the main thread (not a subagent's).
fn main_thread(m: &Value) -> bool {
    m["parent_tool_use_id"].is_null()
}

/// The envelope the worker puts around an event (`channelTag`): the
/// attributes in the order ttyld wrote them, `sender` left out.
fn channel_tag(content: &str, meta: &Value) -> String {
    let mut attrs = String::new();
    for k in [
        "mate_id",
        "msg_id",
        "kind",
        "sender",
        "group",
        "recipients",
        "from",
        "run",
        "epoch",
    ] {
        if k == "sender" {
            continue;
        }
        let v = match &meta[k] {
            Value::Null => continue,
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let v = v
            .replace('&', "&amp;")
            .replace('"', "&quot;")
            .replace('<', "&lt;");
        attrs.push_str(&format!(" {k}=\"{v}\""));
    }
    format!("<channel source=\"ttyl\"{attrs}>\n{content}\n</channel>")
}

/// The value of a top-level string field in JSON that is still being
/// written, as far as it goes (`partialJsonString`, nested keys included).
fn partial_json_string(json: &str, key: &str) -> Option<String> {
    let pat = format!("\"{key}\"");
    let start = json.find(&pat)?;
    // Only a top-level key: it must follow `{` or `,`.
    let before = json[..start].trim_end();
    if !(before.ends_with('{') || before.ends_with(',')) {
        return None;
    }
    let rest = json[start + pat.len()..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let rest = rest.strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = rest.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => break,
            '\\' => match chars.next() {
                None => break,
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    if hex.len() < 4 {
                        break;
                    }
                    if let Some(ch) = u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                        out.push(ch);
                    }
                }
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('b') => out.push('\u{8}'),
                Some('f') => out.push('\u{c}'),
                Some(other) => out.push(other),
            },
            c => out.push(c),
        }
    }
    Some(out)
}

/// One line for a tool call, the way the box shows tools (`toolLine`).
fn tool_line(name: &str, input: &Value) -> String {
    let arg = [
        "description",
        "command",
        "file_path",
        "path",
        "pattern",
        "query",
        "url",
        "prompt",
    ]
    .iter()
    .find_map(|k| input[*k].as_str().filter(|s| !s.trim().is_empty()))
    .unwrap_or("");
    let short = match name.strip_prefix("mcp__") {
        Some(rest) => rest.split("__").collect::<Vec<_>>().join(" "),
        None => name.to_string(),
    };
    let arg = arg.split_whitespace().collect::<Vec<_>>().join(" ");
    clip(
        &if arg.is_empty() {
            short
        } else {
            format!("{short} {arg}")
        },
        200,
    )
}

fn tool_kind(name: &str) -> Option<&'static str> {
    match name {
        "Bash" => Some("run"),
        "Read" => Some("read"),
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => Some("edit"),
        "Glob" | "Grep" | "WebSearch" => Some("search"),
        "WebFetch" => Some("fetch"),
        _ => None,
    }
}

/// ttyl's own tools: the reply lands as a message, the rest are bookkeeping.
fn quiet_tool(name: &str) -> bool {
    matches!(
        name,
        "mcp__ttyl__reply"
            | "mcp__ttyl__pass"
            | "mcp__ttyl__set_status"
            | "mcp__ttyl__suggest_name"
    )
}

/// Whether a shell command runs `git push` (`isGitPush`).
fn is_git_push(cmd: &str) -> bool {
    let words: Vec<&str> = cmd.split([';', '&', '|', '\n']).collect();
    words.iter().any(|seg| {
        let toks: Vec<&str> = seg.split_whitespace().collect();
        toks.iter()
            .position(|t| *t == "git")
            .is_some_and(|i| toks[i + 1..].contains(&"push"))
    })
}

/// What a Claude Code file tool does to which path, for the memory rule.
fn file_call(tool: &str, input: &Value) -> Option<(bool, String)> {
    let (write, field) = match tool {
        "Read" => (false, "file_path"),
        "Glob" | "Grep" => (false, "path"),
        "Write" | "Edit" | "MultiEdit" => (true, "file_path"),
        "NotebookEdit" => (true, "notebook_path"),
        _ => return None,
    };
    let path = input[field].as_str().filter(|p| !p.is_empty())?;
    if tool == "Glob" {
        let pat = input["pattern"].as_str()?;
        if pat.starts_with('/') || pat.split('/').any(|p| p == "..") {
            return None;
        }
    }
    Some((write, path.to_string()))
}

/// `path` with every symlink resolved; a path that doesn't exist yet is its
/// folder's real path plus its name. `None` when that can't be told.
fn real_path(path: &Path) -> Option<PathBuf> {
    match std::fs::canonicalize(path) {
        Ok(p) => return Some(p),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return None,
        Err(_) => {}
    }
    if std::fs::symlink_metadata(path).is_ok() {
        return None;
    }
    let parent = path.parent()?;
    if parent == path {
        return None;
    }
    Some(real_path(parent)?.join(path.file_name()?))
}

/// Whether the memory rule lets this file call run with no card.
fn in_memory(
    roots_w: &[PathBuf],
    roots_r: &[PathBuf],
    tool: &str,
    input: &Value,
    cwd: &Path,
) -> bool {
    let Some((write, path)) = file_call(tool, input) else {
        return false;
    };
    if path.split('/').any(|p| p == "..") {
        return false;
    }
    let p = Path::new(&path);
    let full = if p.is_absolute() {
        p.to_path_buf()
    } else {
        cwd.join(p)
    };
    let roots = if write { roots_w } else { roots_r };
    real_path(&full).is_some_and(|r| roots.iter().any(|root| r.starts_with(root)))
}

fn resolved(dirs: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    dirs.into_iter().filter_map(|d| real_path(&d)).collect()
}

/// The profile's own connectors and integrations, as the worker passes them
/// on (`loadMcpServers`): `ttyl` left out, each headers helper run.
fn outside_servers(path: &Path) -> Value {
    let Ok(text) = std::fs::read_to_string(path) else {
        return json!({});
    };
    let Ok(raw) = serde_json::from_str::<Value>(&text) else {
        return json!({});
    };
    let mut out = Map::new();
    for (name, s) in raw["mcpServers"].as_object().into_iter().flatten() {
        if name == "ttyl" || !s.is_object() {
            continue;
        }
        match s["type"].as_str() {
            Some(t @ ("http" | "sse")) => {
                let Some(url) = s["url"].as_str() else {
                    continue;
                };
                let mut headers: Map<String, Value> =
                    s["headers"].as_object().cloned().unwrap_or_default();
                if let Some(helper) = s["headersHelper"].as_str() {
                    let run = std::process::Command::new("/bin/sh")
                        .args(["-c", helper])
                        .output();
                    match run
                        .ok()
                        .filter(|o| o.status.success())
                        .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
                    {
                        Some(Value::Object(h)) => headers.extend(h),
                        _ => {
                            tracing::warn!("leaving out {name}: its headers helper failed");
                            continue;
                        }
                    }
                }
                let mut e = json!({ "type": t, "url": url });
                if !headers.is_empty() {
                    e["headers"] = Value::Object(headers);
                }
                out.insert(name.clone(), e);
            }
            _ if s["command"].is_string() => {
                let mut e = json!({ "type": "stdio", "command": s["command"] });
                for k in ["args", "env"] {
                    if !s[k].is_null() {
                        e[k] = s[k].clone();
                    }
                }
                out.insert(name.clone(), e);
            }
            _ => {}
        }
    }
    Value::Object(out)
}

/// The rules the worker appends to Claude Code's own prompt.
fn append_prompt(locale: &str, spec: &LaunchSpec) -> String {
    let lang = if locale == "pt-BR" {
        Some("Brazilian Portuguese")
    } else {
        None
    };
    let language = [
        "Reply in the language the person writes to you in.".to_string(),
        match lang {
            Some(name) => format!("The person's ttyl is set to {name}: when a message gives you nothing to go by (a routine, a handoff, a system message), reply in {name}, phrased the way a native speaker would say it, not translated word for word. Keep code, commands, paths and identifiers as they are."),
            None => "When a message gives you nothing to go by (a routine, a handoff, a system message), reply in English.".to_string(),
        },
    ]
    .join(" ");
    let mut parts = vec![format!("{} {language}", INSTRUCTIONS.trim())];
    let artifacts = spec.artifacts.display();
    parts.push(format!("To make something the person will open again (a doc, table, diagram or page, as the artifact tool says), you can write it into the folder in $TTYL_ARTIFACTS ({artifacts}) instead of calling artifact; each file there is published as an artifact when your turn ends, and writing the same file again makes the next version."));
    let project = spec.project_memory.display();
    let folder = |var: &str, dir: &Path| format!("${var}/memory/ ({}/memory/)", dir.display());
    let saving = if spec.mate_memory.is_some() {
        "$TTYL_PROJECT_MEMORY or $TTYL_MATE_MEMORY"
    } else {
        "$TTYL_PROJECT_MEMORY"
    };
    let mut memory = vec![
        "Save each lasting fact in the memory layer it belongs to.".to_string(),
        format!(
            "About the person: your profile's memory/ ({}/memory/).",
            spec.profile_dir.display()
        ),
        format!(
            "About this project, for every mate on it: {}.",
            folder("TTYL_PROJECT_MEMORY", &spec.project_memory)
        ),
    ];
    let _ = project;
    if let Some(m) = &spec.mate_memory {
        memory.push(format!(
            "About your own role, for you alone: {}.",
            folder("TTYL_MATE_MEMORY", m)
        ));
    }
    memory.extend([
        "One file per subject, its first line a summary; update a file before adding another."
            .to_string(),
        "ttyl writes the CLAUDE.md and JOURNAL.md in those folders: never edit them.".to_string(),
        format!("Saving to {saving} needs no approval in any mode, plan mode too."),
        "Before asking the person something a mate may know, call recall.".to_string(),
    ]);
    parts.push(memory.join(" "));
    parts.join(" ")
}

/// A tool call as the hub frame it becomes, and the text a bare ack answers
/// with (`callTool`). `Err` for what this engine doesn't run yet.
struct ToolFrame {
    frame: Value,
    ok: String,
    /// Carries the claim's epoch (and, for a handoff, the folder).
    fenced: bool,
}

fn s<'a>(a: &'a Value, k: &str) -> Option<&'a str> {
    a[k].as_str()
}

fn tool_frame(name: &str, a: &Value) -> Result<ToolFrame, String> {
    let need = |k: &str| -> Result<String, String> {
        s(a, k)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .ok_or_else(|| format!("{name} needs {k}"))
    };
    let tf = |frame: Value, ok: &str, fenced: bool| {
        Ok(ToolFrame {
            frame,
            ok: ok.to_string(),
            fenced,
        })
    };
    match name {
        "reply" => {
            let mut f = json!({ "type": "reply", "text": need("text")? });
            if let Some(v) = s(a, "msg_id") {
                f["msg_id"] = json!(v);
            }
            if let Some(o) = a["options"].as_array().filter(|o| !o.is_empty()) {
                f["options"] = json!(o);
            }
            if let Some(v) = s(a, "speak").map(str::trim).filter(|v| !v.is_empty()) {
                f["speak"] = json!(v);
            }
            tf(f, "sent", false)
        }
        "set_status" => {
            let mut f = json!({ "type": "set_status", "state": need("state")? });
            if let Some(v) = s(a, "note") {
                f["note"] = json!(v);
            }
            if let Some(v) = s(a, "emoji").map(str::trim).filter(|v| !v.is_empty()) {
                f["emoji"] = json!(v);
            }
            tf(f, "ok", false)
        }
        "pass" => {
            let mut f = json!({ "type": "pass", "msg_id": need("msg_id")? });
            if let Some(v) = s(a, "reason") {
                f["reason"] = json!(v);
            }
            tf(f, "passed", false)
        }
        "suggest_name" => tf(
            json!({ "type": "suggest_name", "name": need("name")? }),
            "suggested; the person can accept it from your box",
            false,
        ),
        "notify" => {
            let mut f = json!({ "type": "notify", "body": need("body")? });
            if let Some(v) = s(a, "title").filter(|v| !v.is_empty()) {
                f["title"] = json!(v);
            }
            tf(f, "notified (the app skips it if your box is already on screen)", false)
        }
        "show_box" => {
            let mate = s(a, "mate").map(str::trim).filter(|v| !v.is_empty());
            let mut f = json!({ "type": "show_box" });
            let ok = match mate {
                Some(m) => {
                    f["mate"] = json!(m);
                    format!("{m}'s box is on screen")
                }
                None => "your box is on screen".to_string(),
            };
            tf(f, &ok, false)
        }
        "read_box" => {
            let mut f = json!({ "type": "read_box", "mate": need("mate")? });
            if let Some(v) = a["limit"].as_u64() {
                f["limit"] = json!(v);
            }
            if let Some(v) = s(a, "session") {
                f["session"] = json!(v);
            }
            tf(f, "that box is empty", false)
        }
        "crew" => tf(json!({ "type": "crew" }), "no crew map for this workspace", false),
        "recall" => {
            let mut f = json!({ "type": "recall", "query": need("query")? });
            if let Some(v) = s(a, "scope") {
                f["scope"] = json!(v);
            }
            tf(f, "nothing found", false)
        }
        "consult" => tf(
            json!({ "type": "consult", "mate": need("mate")?, "question": need("question")? }),
            "no answer came back",
            false,
        ),
        "handoff" => {
            let to = need("to")?;
            let mut f = json!({ "type": "handoff", "to": to, "task": need("task")? });
            if let Some(v) = s(a, "context").filter(|v| !v.trim().is_empty()) {
                f["context"] = json!(v);
            }
            if let Some(n) = a["needs"].as_array().filter(|n| !n.is_empty()) {
                f["needs"] = json!(n);
            }
            tf(f, &format!("handed to {to}; now reply to the person with one line"), true)
        }
        "request_merge" => tf(
            json!({ "type": "request_merge", "pr": need("pr")?, "summary": need("summary")? }),
            "the person has a merge card; ttyl merges it if they say yes and tells you",
            true,
        ),
        "next" => tf(json!({ "type": "next" }), "nothing is waiting", true),
        "feed" => {
            let mut f = json!({ "type": "feed" });
            if let Some(w) = a["why"].as_bool() {
                f["why"] = json!(w);
            }
            tf(f, "the feed is empty", false)
        }
        "complete" => {
            let mut f = json!({ "type": "complete" });
            if let Some(v) = s(a, "note").map(str::trim).filter(|v| !v.is_empty()) {
                f["note"] = json!(v);
            }
            if let Some(v) = s(a, "outcome") {
                f["outcome"] = json!(v);
            }
            tf(f, "claim released", true)
        }
        "start_branch" => tf(
            json!({ "type": "start_branch", "name": need("name")?.trim() }),
            "done",
            false,
        ),
        "start_helper" => {
            let mut f = json!({ "type": "start_helper", "task": need("task")? });
            for k in ["name", "model", "agent_type"] {
                if let Some(v) = s(a, k).map(str::trim).filter(|v| !v.is_empty()) {
                    f[k] = json!(v);
                }
            }
            tf(f, "started", false)
        }
        "message_helper" => tf(
            json!({ "type": "message_helper", "helper": need("helper")?, "text": need("text")? }),
            "sent",
            false,
        ),
        "close_helper" => tf(json!({ "type": "close_helper", "helper": need("helper")? }), "closed", false),
        "send_file" | "artifact" | "preview" => Err(format!(
            "{name} isn't available yet when ttyl runs Claude inside its daemon (#827 spike). Write the file into $TTYL_ARTIFACTS instead; ttyl publishes it when the turn ends."
        )),
        n if n.starts_with("browser_") || n.starts_with("call_") => Err(format!(
            "{name} isn't available yet when ttyl runs Claude inside its daemon (#827 spike)."
        )),
        other => Err(format!("unknown tool {other}")),
    }
}

async fn drive(ctx: Ctx) -> anyhow::Result<()> {
    let env_text = std::fs::read_to_string(&ctx.spec.env_file).context("the mate's env file")?;
    let mut vars: HashMap<String, String> = HashMap::new();
    for line in env_text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            vars.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    let get = |k: &str| {
        vars.get(k)
            .cloned()
            .ok_or_else(|| anyhow!("{k} is missing from the env file"))
    };
    let (mate_id, secret, hub_url) = (get("TTYL_ID")?, get("TTYL_SECRET")?, get("TTYL_HUB_URL")?);
    let locale = vars.get("TTYL_LOCALE").cloned().unwrap_or_default();

    let (ws, _) = tokio_tungstenite::connect_async(&hub_url)
        .await
        .map_err(|e| anyhow!("could not reach the hub: {e}"))?;
    let (mut sink, mut stream) = ws.split();
    let mut hello = json!({ "type": "hello", "mate_id": mate_id, "secret": secret, "version": 1 });
    if let Some(lane) = &ctx.spec.lane {
        hello["session"] = json!(lane);
    }
    sink.send(Message::Text(hello.to_string().into())).await?;

    let (ev, mut rx) = mpsc::unbounded_channel::<Ev>();
    {
        let ev = ev.clone();
        tokio::spawn(async move {
            while let Some(Ok(m)) = stream.next().await {
                match m {
                    Message::Text(t) => {
                        if let Ok(v) = serde_json::from_str::<Value>(t.as_str()) {
                            let _ = ev.send(Ev::Hub(v));
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            let _ = ev.send(Ev::HubClosed);
        });
    }
    let (tool_tx, mut tool_rx) = mpsc::unbounded_channel::<ToolCall>();
    let token = token();
    ctx.tools.register(token.clone(), tool_tx);
    {
        let ev = ev.clone();
        tokio::spawn(async move {
            while let Some(c) = tool_rx.recv().await {
                if ev.send(Ev::Tool(c)).is_err() {
                    break;
                }
            }
        });
    }
    {
        let (ev, live) = (ev.clone(), Arc::clone(&ctx.live));
        tokio::spawn(async move {
            live.stop.notified().await;
            let _ = ev.send(Ev::Stop);
        });
    }

    let spec = &ctx.spec;
    let mut d = Driver {
        locale,
        token: token.clone(),
        sink,
        ev,
        next_req: 1,
        waiting: HashMap::new(),
        held: Vec::new(),
        urgent: Vec::new(),
        approvals: HashMap::new(),
        child: None,
        stdin: None,
        gen: 0,
        resuming: false,
        gone: false,
        commands_reported: false,
        reported_ids: HashSet::new(),
        effort: None,
        mode: "ask".into(),
        epoch: None,
        claim_lost: false,
        inbox: VecDeque::new(),
        current: None,
        reported_queue: "[]".into(),
        blocks: HashMap::new(),
        draft: None,
        sent_draft: String::new(),
        flush_due: false,
        open_tools: HashMap::new(),
        beating: false,
        beaten: false,
        context: None,
        started: Instant::now(),
        mem_write: resolved(
            spec.mate_memory
                .iter()
                .cloned()
                .chain([spec.project_memory.clone()]),
        ),
        mem_read: resolved(
            spec.mate_memory
                .iter()
                .cloned()
                .chain([spec.project_memory.clone()])
                .chain(spec.team_memory.iter().cloned()),
        ),
        outside: outside_servers(&spec.mcp_config),
        ctx,
    };
    let result = d.run(&mut rx).await;
    d.shutdown().await;
    d.ctx.tools.unregister(&d.token);
    result
}

impl Driver {
    fn log(&self, msg: &str) {
        tracing::info!(
            "ttyl-direct {} +{}ms: {msg}",
            self.ctx.spec.key(),
            self.started.elapsed().as_millis()
        );
    }

    async fn run(&mut self, rx: &mut mpsc::UnboundedReceiver<Ev>) -> anyhow::Result<()> {
        while let Some(ev) = rx.recv().await {
            match ev {
                Ev::HubClosed => return Err(anyhow!("the hub closed the connection")),
                Ev::Stop => return Ok(()),
                other => self.on(other).await,
            }
            self.flush().await?;
        }
        Ok(())
    }

    async fn shutdown(&mut self) {
        self.stdin = None;
        if let Some(mut c) = self.child.take() {
            let _ = c.start_kill();
            let _ = c.wait().await;
        }
        self.ctx.live.pid.store(0, Ordering::SeqCst);
        let _ = self.sink.close().await;
    }

    // ---- hub ----

    /// Queues a frame; it goes out once no approval is open.
    fn hub(&mut self, v: Value) {
        self.held.push(v.to_string());
    }

    /// A frame with a `req`, whose ack is not awaited.
    fn hub_req(&mut self, mut v: Value) -> u64 {
        let n = self.next_req;
        self.next_req += 1;
        v["req"] = json!(n);
        self.hub(v);
        n
    }

    async fn flush(&mut self) -> anyhow::Result<()> {
        let mut out: Vec<String> = std::mem::take(&mut self.urgent);
        if self.approvals.is_empty() {
            out.append(&mut self.held);
        }
        for t in out {
            self.sink
                .send(Message::Text(t.into()))
                .await
                .map_err(|e| anyhow!("the hub connection failed: {e}"))?;
        }
        Ok(())
    }

    async fn on(&mut self, ev: Ev) {
        match ev {
            Ev::Hub(f) => self.on_hub(f).await,
            Ev::Claude(g, m) if g == self.gen => self.on_claude(m).await,
            Ev::Stderr(g, line) if g == self.gen => {
                if line.contains(GONE) {
                    self.gone = true;
                }
                self.log(line.trim_end());
            }
            Ev::ClaudeExit(g, why) if g == self.gen => self.on_exit(why).await,
            Ev::Tool(c) => self.on_tool(c),
            Ev::Beat => self.beat(),
            Ev::Flush => {
                self.flush_due = false;
                self.flush_activity(vec![], vec![]);
            }
            Ev::HardStop(msg_id)
                if self
                    .current
                    .as_ref()
                    .is_some_and(|t| t.msg_id == msg_id && t.stopped) =>
            {
                self.log("the interrupt got no answer; ending the session");
                self.kill_claude().await;
                self.finish_turn(None, None).await;
            }
            _ => {}
        }
    }

    async fn on_hub(&mut self, f: Value) {
        match f["type"].as_str().unwrap_or("") {
            "welcome" => {}
            "settings" => {
                let effort = f["effort"].as_str().map(str::to_string);
                let mode = f["permission_mode"].as_str().unwrap_or("ask").to_string();
                let (effort_changed, mode_changed) = (effort != self.effort, mode != self.mode);
                self.effort = effort;
                self.mode = mode;
                if self.stdin.is_some() {
                    if mode_changed {
                        let m = sdk_mode(&self.mode);
                        self.control(json!({ "subtype": "set_permission_mode", "mode": m }))
                            .await;
                    }
                    if effort_changed {
                        self.control(json!({ "subtype": "apply_flag_settings", "settings": { "effortLevel": self.effort } })).await;
                    }
                } else if let Err(e) = self.ensure_claude().await {
                    // The first message says what went wrong.
                    self.log(&format!("warm start failed: {e:#}"));
                }
            }
            "event" => self.on_event(f).await,
            "permission_verdict" => self.on_verdict(&f).await,
            "stop" => {
                self.on_stop(f["keep_background"].as_bool().unwrap_or(false))
                    .await
            }
            "unqueue" => {
                if let Some(id) = f["msg_id"].as_str() {
                    self.inbox.retain(|t| t.msg_id != id);
                    self.report_queue(&[id.to_string()]);
                }
            }
            "send_now" => {
                if let Some(id) = f["msg_id"].as_str() {
                    if let Some(i) = self.inbox.iter().position(|t| t.msg_id == id) {
                        let t = self.inbox.remove(i).unwrap();
                        self.inbox.push_front(t);
                    }
                    self.on_stop(true).await;
                }
            }
            "steer" => {
                let Some(id) = f["msg_id"].as_str().map(str::to_string) else {
                    return;
                };
                let Some(i) = self.inbox.iter().position(|t| t.msg_id == id) else {
                    return;
                };
                if self.current.is_none() {
                    return;
                }
                let t = self.inbox.remove(i).unwrap();
                let text = channel_tag(&t.content, &t.meta);
                let u = uuid();
                if let Some(cur) = self.current.as_mut() {
                    cur.pending.insert(u.clone());
                    cur.steered.push(t.msg_id.clone());
                }
                self.claude_user(&text, &u, Some("next")).await;
                self.report_queue(&[]);
            }
            "claim_lost" => {
                let e = f["epoch"].as_i64();
                if e.is_none() || self.epoch.is_none() || e >= self.epoch {
                    self.claim_lost = true;
                }
            }
            "ack" | "answer" => self.on_answer(&f).await,
            // compact, stop_subagent, preview, browser, call: not run here.
            _ => {}
        }
    }

    async fn on_answer(&mut self, f: &Value) {
        let Some(req) = f["req"].as_u64() else { return };
        let Some(w) = self.waiting.remove(&req) else {
            return;
        };
        let ok = f["type"] == "answer" || f["ok"].as_bool().unwrap_or(false);
        let text = f["text"].as_str().unwrap_or("").to_string();
        let err = f["error"]
            .as_str()
            .unwrap_or("ttyld refused it")
            .to_string();
        match w {
            Waiting::Tool(reply, default) => {
                let _ = reply.send(if ok {
                    Ok(if text.is_empty() { default } else { text })
                } else {
                    Err(err)
                });
            }
            Waiting::HelperHook(control_id) => {
                let out = if ok {
                    let said = if text.is_empty() {
                        "It started.".to_string()
                    } else {
                        text
                    };
                    json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason":
                        format!("ttyl ran this as a helper instead of a background subagent, so the person can watch and steer it. {said} Treat its replies as this agent's result: they arrive as messages from it. Do not start it again.") } })
                } else {
                    // No room for another helper: run it as an ordinary subagent.
                    json!({})
                };
                self.respond(&control_id, out).await;
            }
        }
    }

    // ---- events from the owner ----

    async fn on_event(&mut self, f: Value) {
        let meta = f["meta"].clone();
        if !matches!(meta["sender"].as_str(), Some("owner" | "ttyld" | "mate")) {
            return;
        }
        // A new claim's event brings its epoch, and lifts the push block.
        if let Some(e) = meta["epoch"].as_str().and_then(|e| e.parse::<i64>().ok()) {
            self.epoch = Some(e);
            self.claim_lost = false;
        }
        let turn = Turn {
            msg_id: meta["msg_id"].as_str().unwrap_or("").to_string(),
            content: f["content"].as_str().unwrap_or("").to_string(),
            meta,
            replied: false,
            stopped: false,
            pending: HashSet::new(),
            held: None,
            steered: Vec::new(),
            delivered_at: Instant::now(),
            fed_at: None,
            first_event_at: None,
        };
        self.inbox.push_back(turn);
        if self.current.is_some() {
            self.report_queue(&[]);
        }
        self.try_start().await;
    }

    fn report_queue(&mut self, dropped: &[String]) {
        let waiting: Vec<&str> = self.inbox.iter().map(|t| t.msg_id.as_str()).collect();
        let json = serde_json::to_string(&waiting).unwrap_or_default();
        if json == self.reported_queue && dropped.is_empty() {
            return;
        }
        self.reported_queue = json;
        let mut f = json!({ "type": "queue", "waiting": waiting });
        if !dropped.is_empty() {
            f["dropped"] = json!(dropped);
        }
        self.hub_req(f);
    }

    /// Feeds the next waiting message to `claude`, starting it if need be.
    async fn try_start(&mut self) {
        if self.current.is_some() || self.inbox.is_empty() {
            return;
        }
        if let Err(e) = self.ensure_claude().await {
            let turns: Vec<Turn> = self.inbox.drain(..).collect();
            for t in turns {
                self.hub_req(json!({ "type": "reply", "msg_id": t.msg_id, "text": format!("Something went wrong: {e:#}") }));
            }
            self.report_queue(&[]);
            return;
        }
        let Some(mut turn) = self.inbox.pop_front() else {
            return;
        };
        let u = uuid();
        turn.pending.insert(u.clone());
        turn.fed_at = Some(Instant::now());
        let text = channel_tag(&turn.content, &turn.meta);
        let id = turn.msg_id.clone();
        self.current = Some(turn);
        self.draft = None;
        self.sent_draft.clear();
        self.hub_req(json!({ "type": "activity", "turn": id }));
        self.report_queue(&[]);
        self.claude_user(&text, &u, None).await;
    }

    async fn on_stop(&mut self, _keep_background: bool) {
        let Some(turn) = self.current.as_mut() else {
            return;
        };
        if turn.stopped {
            return;
        }
        turn.stopped = true;
        let id = turn.msg_id.clone();
        self.log("stopped by the owner");
        // Open approvals end as denied; ttyld clears its cards itself.
        let open: Vec<(String, Approval)> = self.approvals.drain().collect();
        for (_, a) in open {
            self.allow_or_deny(&a, false).await;
        }
        self.control(json!({ "subtype": "interrupt" })).await;
        let ev = self.ev.clone();
        tokio::spawn(async move {
            tokio::time::sleep(STOP_GRACE).await;
            let _ = ev.send(Ev::HardStop(id));
        });
    }

    // ---- the claude session ----

    fn claude_args(&self) -> Vec<String> {
        let spec = &self.ctx.spec;
        let cfg: Value = std::fs::read_to_string(spec.profile_dir.join("ttyl.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or(Value::Null);
        let model = spec
            .model
            .clone()
            .filter(|m| !m.is_empty())
            .or_else(|| cfg["model"].as_str().map(str::to_string));
        let mut a: Vec<String> = [
            "--output-format",
            "stream-json",
            "--verbose",
            "--input-format",
            "stream-json",
        ]
        .map(String::from)
        .into();
        let mut push = |k: &str, v: Option<String>| {
            a.push(k.to_string());
            if let Some(v) = v {
                a.push(v);
            }
        };
        if modern_model(model.as_deref()) {
            push("--thinking=adaptive", None);
            push("--thinking-display", Some("summarized".into()));
        }
        if let Some(e) = &self.effort {
            push("--effort", Some(e.clone()));
        }
        if let Some(m) = &model {
            push("--model", Some(m.clone()));
        }
        push("--permission-prompt-tool=stdio", None);
        // Questions go through reply with options, so the person sees them.
        push("--allowedTools", Some("mcp__ttyl,TodoWrite".into()));
        push("--disallowedTools", Some("AskUserQuestion".into()));
        let mut servers = self.outside.as_object().cloned().unwrap_or_default();
        servers.insert(
            "ttyl".into(),
            json!({
                "type": "http",
                "url": format!("http://{}/mcp", self.ctx.tools_addr),
                "headers": { "Authorization": format!("Bearer {}", self.token) },
                // Always in the prompt: every turn answers with reply.
                "alwaysLoad": true,
            }),
        );
        push(
            "--mcp-config",
            Some(json!({ "mcpServers": servers }).to_string()),
        );
        push("--setting-sources", Some("project".into()));
        push("--permission-mode", Some(sdk_mode(&self.mode).into()));
        push("--include-partial-messages", None);
        push("--add-dir", Some(spec.profile_dir.display().to_string()));
        for d in &spec.add_dirs {
            push("--add-dir", Some(d.display().to_string()));
        }
        let settings = spec.profile_dir.join(".claude/settings.json");
        if settings.exists() {
            push("--settings", Some(settings.display().to_string()));
        }
        for p in self.plugins() {
            push("--plugin-dir", Some(p.display().to_string()));
        }
        if let Some(id) = self.saved_session() {
            push("--resume", Some(id));
        }
        a
    }

    /// The plugins switched on (`readPlugins`).
    fn plugins(&self) -> Vec<PathBuf> {
        let Ok(text) = std::fs::read_to_string(&self.ctx.spec.plugins_file) else {
            return vec![];
        };
        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        v["plugins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["enabled"] != json!(false) && p["name"].is_string())
            .filter_map(|p| p["path"].as_str().map(PathBuf::from))
            .filter(|p| p.exists())
            .collect()
    }

    fn session_file(&self) -> PathBuf {
        self.ctx.spec.sdk_home.join("session")
    }

    fn saved_session(&self) -> Option<String> {
        std::fs::read_to_string(self.session_file())
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    fn save_session(&mut self, id: &str) {
        let _ = std::fs::create_dir_all(&self.ctx.spec.sdk_home);
        let path = self.session_file();
        if std::fs::write(&path, id).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
            }
        }
        if self.reported_ids.insert(id.to_string()) {
            self.hub_req(json!({ "type": "native_id", "agent": "claude", "id": id }));
        }
    }

    fn claude_env(&self) -> Vec<(String, String)> {
        let spec = &self.ctx.spec;
        let mut env: Vec<(String, String)> = PASS_ENV
            .iter()
            .filter_map(|k| std::env::var(k).ok().map(|v| (k.to_string(), v)))
            .collect();
        env.push((
            "TTYL_ARTIFACTS".into(),
            spec.artifacts.display().to_string(),
        ));
        env.push((
            "TTYL_PROJECT_MEMORY".into(),
            spec.project_memory.display().to_string(),
        ));
        if let Some(m) = &spec.mate_memory {
            env.push(("TTYL_MATE_MEMORY".into(), m.display().to_string()));
        }
        // Without it Claude Code reads no additional directory's CLAUDE.md.
        env.push((
            "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD".into(),
            "1".into(),
        ));
        env.push(("CLAUDE_CODE_ENABLE_TASKS".into(), "false".into()));
        env
    }

    async fn ensure_claude(&mut self) -> anyhow::Result<()> {
        if self.child.is_some() {
            return Ok(());
        }
        self.gen += 1;
        let gen = self.gen;
        let args = self.claude_args();
        self.resuming = args.iter().any(|a| a == "--resume");
        self.gone = false;
        let mut child = Command::new(&self.ctx.claude)
            .args(&args)
            .current_dir(&self.ctx.spec.cwd)
            .env_clear()
            .envs(self.claude_env())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("could not start {}", self.ctx.claude))?;
        let stdout = child.stdout.take().context("no stdout")?;
        let stderr = child.stderr.take().context("no stderr")?;
        self.stdin = child.stdin.take();
        self.ctx
            .live
            .pid
            .store(child.id().unwrap_or(0), Ordering::SeqCst);
        let ev = self.ev.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if ev.send(Ev::Claude(gen, v)).is_err() {
                        return;
                    }
                }
            }
            let _ = ev.send(Ev::ClaudeExit(gen, "its output closed".into()));
        });
        let ev = self.ev.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = ev.send(Ev::Stderr(gen, line));
            }
        });
        self.child = Some(child);
        self.log(&format!(
            "claude started (pid {})",
            self.ctx.live.pid.load(Ordering::SeqCst)
        ));
        let hooks = json!({ "PreToolUse": [
            // Its memory needs no card, ahead of the mode and auto mode's classifier.
            { "matcher": "Read|Glob|Grep|Write|Edit|MultiEdit|NotebookEdit", "hookCallbackIds": ["memory"] },
            // Best effort (#561): only a worker told its claim is lost is stopped here.
            { "matcher": "Bash", "hookCallbackIds": ["push_guard"] },
            { "matcher": "Agent|Task", "hookCallbackIds": ["agent_helper"] },
        ] });
        let init = json!({ "type": "control_request", "request_id": "init", "request": {
            "subtype": "initialize",
            "hooks": hooks,
            "appendSystemPrompt": append_prompt(&self.locale, &self.ctx.spec),
            "agentProgressSummaries": true,
            "forwardSubagentText": true,
        } });
        self.claude_write(&init.to_string()).await;
        Ok(())
    }

    async fn claude_write(&mut self, line: &str) {
        let Some(stdin) = self.stdin.as_mut() else {
            return;
        };
        let ok = stdin.write_all(line.as_bytes()).await.is_ok()
            && stdin.write_all(b"\n").await.is_ok()
            && stdin.flush().await.is_ok();
        if !ok {
            self.log("couldn't write to claude");
            self.stdin = None;
        }
    }

    async fn claude_user(&mut self, text: &str, uuid: &str, priority: Option<&str>) {
        let mut m = json!({
            "type": "user",
            "message": { "role": "user", "content": text },
            "parent_tool_use_id": null,
            "uuid": uuid,
        });
        if let Some(p) = priority {
            m["priority"] = json!(p);
        }
        self.claude_write(&m.to_string()).await;
    }

    async fn control(&mut self, request: Value) {
        let m = json!({ "type": "control_request", "request_id": uuid(), "request": request });
        self.claude_write(&m.to_string()).await;
    }

    async fn respond(&mut self, control_id: &str, response: Value) {
        let m = json!({ "type": "control_response", "response": { "subtype": "success", "request_id": control_id, "response": response } });
        self.claude_write(&m.to_string()).await;
    }

    async fn kill_claude(&mut self) {
        self.stdin = None;
        self.gen += 1;
        if let Some(mut c) = self.child.take() {
            let _ = c.start_kill();
            let _ = c.wait().await;
        }
        self.ctx.live.pid.store(0, Ordering::SeqCst);
        self.approvals.clear();
    }

    async fn on_exit(&mut self, why: String) {
        self.log(&format!("claude ended: {why}"));
        self.stdin = None;
        self.child = None;
        self.ctx.live.pid.store(0, Ordering::SeqCst);
        self.approvals.clear();
        if self.current.is_some() {
            self.finish_turn(
                None,
                Some(format!("Claude Code ended unexpectedly ({why})")),
            )
            .await;
        } else {
            self.try_start().await;
        }
    }

    // ---- what claude says ----

    async fn on_claude(&mut self, m: Value) {
        let ty = m["type"].as_str().unwrap_or("");
        if let Some(t) = self.current.as_mut() {
            if t.first_event_at.is_none()
                && matches!(ty, "stream_event" | "assistant")
                && main_thread(&m)
            {
                t.first_event_at = Some(Instant::now());
            }
        }
        match ty {
            "system" => {
                if m["subtype"] == "init" {
                    self.on_init(&m);
                }
            }
            "stream_event" if main_thread(&m) => self.on_stream(&m),
            "assistant" if main_thread(&m) => self.on_assistant(&m),
            "user" if main_thread(&m) => self.on_user(&m),
            "rate_limit_event" => {
                let i = &m["rate_limit_info"];
                if let Some(status) = i["status"].as_str() {
                    let mut f = json!({ "type": "rate_limit", "status": status });
                    if let Some(k) = i["rateLimitType"].as_str() {
                        f["kind"] = json!(k);
                    }
                    if let Some(u) = i["utilization"].as_f64() {
                        f["utilization"] = json!(u);
                    }
                    if let Some(r) = i["resetsAt"].as_f64() {
                        f["resets_at"] = json!(r);
                    }
                    self.hub_req(f);
                }
            }
            "control_request" => self.on_control_request(&m).await,
            "control_cancel_request" => {
                if let Some(id) = m["request_id"].as_str() {
                    self.approvals.retain(|_, a| a.control_id != id);
                }
            }
            "result" => self.on_result(&m).await,
            _ => {}
        }
    }

    fn on_init(&mut self, m: &Value) {
        if let Some(t) = self.current.as_ref().and_then(|t| t.fed_at) {
            self.log(&format!(
                "session init {} ms after the first message",
                t.elapsed().as_millis()
            ));
        }
        self.resuming = false;
        if let Some(id) = m["session_id"].as_str() {
            self.save_session(id);
        }
        if let Some(model) = m["model"].as_str().filter(|s| !s.is_empty()) {
            self.hub_req(json!({ "type": "model_applied", "model": model }));
        }
        if !self.commands_reported {
            self.commands_reported = true;
            let names: Vec<&str> = m["slash_commands"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            self.hub_req(json!({ "type": "commands", "names": names }));
        }
    }

    fn on_stream(&mut self, m: &Value) {
        let e = &m["event"];
        let idx = e["index"].as_u64().unwrap_or(0);
        match e["type"].as_str().unwrap_or("") {
            "message_start" => self.blocks.clear(),
            "content_block_start" => {
                let cb = &e["content_block"];
                self.blocks.insert(
                    idx,
                    Block {
                        name: cb["name"].as_str().unwrap_or("").to_string(),
                        buf: String::new(),
                    },
                );
            }
            "content_block_delta" => {
                let d = &e["delta"];
                let Some(b) = self.blocks.get_mut(&idx) else {
                    return;
                };
                match d["type"].as_str().unwrap_or("") {
                    "text_delta" => {
                        b.buf.push_str(d["text"].as_str().unwrap_or(""));
                        self.draft = Some(("text".into(), b.buf.clone()));
                    }
                    "thinking_delta" => {
                        b.buf.push_str(d["thinking"].as_str().unwrap_or(""));
                        self.draft = Some(("thinking".into(), b.buf.clone()));
                    }
                    "input_json_delta" => {
                        b.buf.push_str(d["partial_json"].as_str().unwrap_or(""));
                        // The reply is written as that tool's input: show it word by word.
                        if b.name == "mcp__ttyl__reply" {
                            if let Some(t) = partial_json_string(&b.buf, "text") {
                                self.draft = Some(("text".into(), t));
                            }
                        }
                    }
                    _ => return,
                }
                self.schedule_flush();
            }
            _ => {}
        }
    }

    fn schedule_flush(&mut self) {
        if self.flush_due || self.current.is_none() {
            return;
        }
        self.flush_due = true;
        let ev = self.ev.clone();
        tokio::spawn(async move {
            tokio::time::sleep(THROTTLE).await;
            let _ = ev.send(Ev::Flush);
        });
    }

    /// Sends the steps and the draft as ttyld last saw them.
    fn flush_activity(&mut self, entries: Vec<Value>, updates: Vec<Value>) {
        let Some(turn) = self.current.as_ref().map(|t| t.msg_id.clone()) else {
            return;
        };
        let key = match &self.draft {
            Some((k, t)) if !t.trim().is_empty() => format!("{k}:{t}"),
            _ => String::new(),
        };
        let changed = key != self.sent_draft;
        if entries.is_empty() && updates.is_empty() && !changed {
            return;
        }
        let mut f = json!({ "type": "activity", "turn": turn, "queued_at": now_ms() });
        if !entries.is_empty() {
            f["entries"] = json!(entries);
        }
        if !updates.is_empty() {
            f["updates"] = json!(updates);
        }
        if changed {
            f["draft"] = match &self.draft {
                Some((k, t)) if !key.is_empty() => json!({ "kind": k, "text": t }),
                _ => Value::Null,
            };
            self.sent_draft = key;
        }
        self.hub_req(f);
    }

    fn on_assistant(&mut self, m: &Value) {
        if let Some(u) = m["message"]["usage"].as_object() {
            if u.get("input_tokens").is_some_and(Value::is_number) {
                let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
                self.context = Some(
                    n("input_tokens")
                        + n("cache_read_input_tokens")
                        + n("cache_creation_input_tokens")
                        + n("output_tokens"),
                );
            }
        }
        if self.current.is_none() {
            return;
        }
        let at = now_ms();
        let mut entries = Vec::new();
        for b in m["message"]["content"].as_array().into_iter().flatten() {
            match b["type"].as_str().unwrap_or("") {
                "text" => {
                    let t = b["text"].as_str().unwrap_or("").trim();
                    if !t.is_empty() {
                        entries
                            .push(json!({ "kind": "text", "text": clip(t, MAX_TEXT), "at": at }));
                    }
                }
                "thinking" => {
                    let t = b["thinking"].as_str().unwrap_or("").trim();
                    if !t.is_empty() {
                        entries.push(
                            json!({ "kind": "thinking", "text": clip(t, MAX_TEXT), "at": at }),
                        );
                    }
                }
                "tool_use" => {
                    let name = b["name"].as_str().unwrap_or("");
                    let input = &b["input"];
                    if quiet_tool(name) || name == "ToolSearch" {
                        continue;
                    }
                    let Some(id) = b["id"].as_str() else { continue };
                    let mut e = json!({ "kind": "tool", "text": tool_line(name, input), "at": at, "id": id, "status": "running" });
                    if let Some(k) = tool_kind(name) {
                        e["tool_kind"] = json!(k);
                    }
                    let target = match name {
                        "Bash" => input["command"].as_str(),
                        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
                            ["file_path", "path", "notebook_path"]
                                .iter()
                                .find_map(|k| input[*k].as_str())
                        }
                        _ => None,
                    };
                    if let Some(t) = target.filter(|t| !t.trim().is_empty()) {
                        e["input"] = json!(clip(t, MAX_INPUT));
                    }
                    self.open_tools.insert(
                        id.to_string(),
                        OpenTool {
                            name: name.to_string(),
                            line: tool_line(name, input),
                            since: at,
                        },
                    );
                    self.start_beat();
                    entries.push(e);
                }
                _ => {}
            }
        }
        // What was streaming has landed as a step.
        self.draft = None;
        self.flush_activity(entries, vec![]);
    }

    fn on_user(&mut self, m: &Value) {
        let at = now_ms();
        let mut updates = Vec::new();
        for b in m["message"]["content"].as_array().into_iter().flatten() {
            if b["type"] != "tool_result" {
                continue;
            }
            let Some(id) = b["tool_use_id"].as_str() else {
                continue;
            };
            let Some(OpenTool { name, .. }) = self.open_tools.remove(id) else {
                continue;
            };
            let failed = b["is_error"].as_bool().unwrap_or(false);
            let mut u = json!({ "id": id, "status": if failed { "failed" } else { "done" }, "ended_at": at });
            if name == "Bash" {
                let out = match &b["content"] {
                    Value::String(s) => s.clone(),
                    Value::Array(a) => a
                        .iter()
                        .filter_map(|c| c["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n"),
                    _ => String::new(),
                };
                if !out.trim().is_empty() {
                    u["output"] = json!(tail(&out, MAX_TEXT));
                }
            }
            updates.push(u);
        }
        if !updates.is_empty() {
            self.flush_activity(vec![], updates);
        }
    }

    async fn on_result(&mut self, m: &Value) {
        let subtype = m["subtype"].as_str().unwrap_or("");
        let errors = m["errors"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("; ")
            })
            .unwrap_or_default();
        if self.resuming && (self.gone || (subtype != "success" && errors.contains(GONE))) {
            self.start_over(if subtype == "success" { "" } else { &errors })
                .await;
            return;
        }
        if let Some(id) = m["session_id"].as_str() {
            self.save_session(id);
        }
        // The end of a turn Claude Code started itself, inside ours.
        if m["origin"]["kind"] == "task-notification" && self.current.is_some() {
            return;
        }
        let usage = &m["usage"];
        if usage.is_object() {
            let n = |v: &Value| {
                v.as_f64()
                    .filter(|x| x.is_finite() && *x > 0.0)
                    .map(|x| x.round() as u64)
                    .unwrap_or(0)
            };
            let w = &usage["cache_creation"];
            let ttl: Option<u64> = if n(&w["ephemeral_1h_input_tokens"]) > 0 {
                Some(3_600_000)
            } else if n(&w["ephemeral_5m_input_tokens"]) > 0 {
                Some(300_000)
            } else {
                None
            };
            let mut f = json!({ "type": "turn_usage",
                "input": n(&usage["input_tokens"]), "cache_read": n(&usage["cache_read_input_tokens"]),
                "cache_write": n(&usage["cache_creation_input_tokens"]), "output": n(&usage["output_tokens"]) });
            if let Some(c) = self.context {
                f["context"] = json!(c);
            }
            if let Some(t) = ttl {
                f["cache_ttl_ms"] = json!(t);
            }
            self.hub_req(f);
        }
        self.context = None;
        let answered: Vec<String> = match (&m["user_message_uuids"], &m["user_message_uuid"]) {
            (Value::Array(a), _) => a
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
            (_, Value::String(s)) => vec![s.clone()],
            _ => vec![],
        };
        let (text, error) = if subtype == "success" {
            let r = m["result"].as_str().unwrap_or("").to_string();
            if m["is_error"].as_bool().unwrap_or(false) {
                (None, Some(r))
            } else {
                (Some(r), None)
            }
        } else {
            (
                None,
                Some(if errors.is_empty() {
                    subtype.replace('_', " ")
                } else {
                    errors
                }),
            )
        };
        // With steered messages `claude` ran as turns of their own, the turn
        // ends at the result that answers the last of them.
        if let Some(turn) = self.current.as_mut() {
            let known: Vec<&String> = answered
                .iter()
                .filter(|u| turn.pending.contains(*u))
                .collect();
            if !known.is_empty() {
                let known: Vec<String> = known.into_iter().cloned().collect();
                for u in known {
                    turn.pending.remove(&u);
                }
                if !turn.pending.is_empty() {
                    turn.held = Some(error);
                    return;
                }
            }
        }
        let held_error = self.current.as_mut().and_then(|t| t.held.take()).flatten();
        self.finish_turn(text, error.or(held_error)).await;
    }

    /// The saved session is gone: forget it and run the turn again in a new one.
    async fn start_over(&mut self, why: &str) {
        self.log(&format!("couldn't resume, starting fresh: {why}"));
        let _ = std::fs::remove_file(self.session_file());
        self.resuming = false;
        self.kill_claude().await;
        if let Some(mut t) = self.current.take() {
            t.pending.clear();
            self.hub_req(json!({ "type": "activity", "turn": t.msg_id, "done": true }));
            self.inbox.push_front(t);
        }
        self.try_start().await;
    }

    async fn finish_turn(&mut self, text: Option<String>, error: Option<String>) {
        let Some(turn) = self.current.take() else {
            return;
        };
        if let Some(fed) = turn.fed_at {
            let first = turn
                .first_event_at
                .map(|t| t.duration_since(turn.delivered_at).as_millis());
            self.log(&format!(
                "turn {}: queue={}ms first_event={}ms total={}ms",
                turn.msg_id,
                fed.duration_since(turn.delivered_at).as_millis(),
                first.map(|f| f.to_string()).unwrap_or_else(|| "-".into()),
                turn.delivered_at.elapsed().as_millis()
            ));
        }
        let msg_id = turn
            .steered
            .last()
            .cloned()
            .unwrap_or_else(|| turn.msg_id.clone());
        let shown = self
            .draft
            .as_ref()
            .is_some_and(|(k, t)| k == "text" && Some(t.trim()) == text.as_deref().map(str::trim));
        let can_answer = !turn.replied && !turn.stopped && !turn.msg_id.is_empty();
        // An answer the draft shows stays up until the reply is stored in its place.
        if can_answer && error.is_none() && shown {
            self.hub_req(json!({ "type": "reply", "text": text.as_deref().unwrap_or("").trim(), "msg_id": msg_id }));
            self.end_activity(&turn.msg_id);
        } else {
            // The steps fold away before the reply lands, so its text isn't shown twice.
            self.end_activity(&turn.msg_id);
            if can_answer {
                let body = match &error {
                    Some(e) => format!("Something went wrong: {e}"),
                    None => text.as_deref().unwrap_or("").trim().to_string(),
                };
                if !body.is_empty() {
                    self.hub_req(json!({ "type": "reply", "text": body, "msg_id": msg_id }));
                }
            }
        }
        self.try_start().await;
    }

    fn start_beat(&mut self) {
        if self.beating {
            return;
        }
        self.beating = true;
        let ev = self.ev.clone();
        tokio::spawn(async move {
            tokio::time::sleep(BEAT).await;
            let _ = ev.send(Ev::Beat);
        });
    }

    /// Tells ttyld which tool has run longest, while one runs. `working` is
    /// always true here: the worker samples the tools' CPU (`busy.ts`), which
    /// this spike doesn't, so ttyld's own cap on a busy beat is what ends it.
    fn beat(&mut self) {
        self.beating = false;
        let oldest = self.open_tools.values().min_by_key(|t| t.since);
        match oldest {
            Some(t) => {
                let f =
                    json!({ "type": "busy", "tool": t.line, "since": t.since, "working": true });
                self.beaten = true;
                self.hub_req(f);
                self.start_beat();
            }
            None => self.tools_done(),
        }
    }

    fn tools_done(&mut self) {
        if self.beaten {
            self.beaten = false;
            self.hub_req(json!({ "type": "busy", "tool": null, "since": null, "working": false }));
        }
    }

    fn end_activity(&mut self, turn: &str) {
        // A stop before a call's result: its step must not stay running.
        let at = now_ms();
        let open: Vec<Value> = self
            .open_tools
            .drain()
            .map(|(id, _)| json!({ "id": id, "status": "failed", "ended_at": at }))
            .collect();
        if !open.is_empty() {
            self.hub_req(json!({ "type": "activity", "turn": turn, "updates": open }));
        }
        self.tools_done();
        self.draft = None;
        self.sent_draft.clear();
        self.hub_req(json!({ "type": "activity", "turn": turn, "done": true }));
    }

    // ---- claude asks ----

    async fn on_control_request(&mut self, m: &Value) {
        let Some(control_id) = m["request_id"].as_str().map(str::to_string) else {
            return;
        };
        let req = &m["request"];
        match req["subtype"].as_str().unwrap_or("") {
            "can_use_tool" => {
                let tool = req["tool_name"].as_str().unwrap_or("").to_string();
                let input = req["input"].clone();
                let cwd = self.ctx.spec.cwd.clone();
                let a = Approval {
                    control_id: control_id.clone(),
                    tool_use_id: req["tool_use_id"].clone(),
                    input: input.clone(),
                };
                if tool.starts_with("mcp__ttyl__")
                    || in_memory(&self.mem_write, &self.mem_read, &tool, &input, &cwd)
                {
                    return self.allow_or_deny(&a, true).await;
                }
                let id = request_id();
                let call = file_call(&tool, &input);
                let mut f = json!({
                    "type": "permission_request", "request_id": id, "tool_name": tool,
                    "description": describe_tool(&tool, &input, req["title"].as_str()),
                    "input_preview": preview(&input), "folder": cwd.display().to_string(),
                });
                if let Some((true, p)) = &call {
                    f["changes"] = json!(p);
                }
                if let Some((_, p)) = &call {
                    if let Some(r) = reaches(p, &cwd) {
                        f["reaches"] = json!(r);
                    }
                }
                self.approvals.insert(id, a);
                self.urgent.push(f.to_string());
            }
            "hook_callback" => {
                let input = &req["input"];
                let tool = input["tool_name"].as_str().unwrap_or("");
                let tool_input = &input["tool_input"];
                let allow = |reason: &str| json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "allow", "permissionDecisionReason": reason } });
                let deny = |reason: &str| json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason } });
                let cwd = self.ctx.spec.cwd.clone();
                let out = match req["callback_id"].as_str().unwrap_or("") {
                    "memory" if input["hook_event_name"] == "PreToolUse" && in_memory(&self.mem_write, &self.mem_read, tool, tool_input, &cwd) => {
                        allow("A mate reads and writes its memory without approval in ttyl.")
                    }
                    "push_guard" if self.claim_lost && tool_input["command"].as_str().is_some_and(is_git_push) => {
                        deny("Your claim on this work is lost: someone else holds it now. Do not push; tell the person.")
                    }
                    "agent_helper" if matches!(tool, "Agent" | "Task") && input["agent_id"].is_null() => {
                        if let Some(task) = agent_helper_task(tool_input) {
                            let n = self.hub_req(task);
                            self.waiting.insert(n, Waiting::HelperHook(control_id));
                            return;
                        }
                        json!({})
                    }
                    _ => json!({}),
                };
                self.respond(&control_id, out).await;
            }
            other => {
                let m = json!({ "type": "control_response", "response": { "subtype": "error", "request_id": control_id, "error": format!("{other} is not handled by ttyl") } });
                self.claude_write(&m.to_string()).await;
            }
        }
    }

    async fn on_verdict(&mut self, f: &Value) {
        let Some(id) = f["request_id"].as_str() else {
            return;
        };
        let Some(a) = self.approvals.remove(id) else {
            return;
        };
        // Never ask `claude` to remember "always" itself: its own rule would
        // skip the `reaches` check ttyld's rule makes. Allow or deny only.
        self.allow_or_deny(&a, f["behavior"] != "deny").await;
    }

    async fn allow_or_deny(&mut self, a: &Approval, allow: bool) {
        let out = if allow {
            json!({ "behavior": "allow", "updatedInput": a.input, "toolUseID": a.tool_use_id })
        } else {
            json!({ "behavior": "deny", "message": "The person declined this in the ttyl app.", "toolUseID": a.tool_use_id })
        };
        self.respond(&a.control_id.clone(), out).await;
    }

    fn on_tool(&mut self, call: ToolCall) {
        match tool_frame(&call.name, &call.args) {
            Err(e) => {
                let _ = call.reply.send(Err(e));
            }
            Ok(tf) => {
                let mut frame = tf.frame;
                if tf.fenced {
                    if let Some(e) = self.epoch {
                        frame["epoch"] = json!(e);
                    }
                    if frame["type"] == "handoff" {
                        frame["cwd"] = json!(self.ctx.spec.cwd.display().to_string());
                    }
                }
                if matches!(call.name.as_str(), "reply" | "pass") {
                    if let Some(t) = self.current.as_mut() {
                        t.replied = true;
                    }
                }
                let n = self.hub_req(frame);
                self.waiting.insert(n, Waiting::Tool(call.reply, tf.ok));
            }
        }
    }
}

/// Letters that are easy to tell apart, like the channel's request ids.
fn request_id() -> String {
    const LETTERS: &[u8] = b"abcdefghijkmnopqrstuvwxyz";
    let mut rng = rand::rng();
    (0..5)
        .map(|_| LETTERS[rng.random_range(0..LETTERS.len())] as char)
        .collect()
}

/// Text for the app's approval card (`describeTool`).
fn describe_tool(tool: &str, input: &Value, title: Option<&str>) -> String {
    if let Some(t) = title.filter(|t| !t.is_empty()) {
        return t.to_string();
    }
    let f = |k: &str| input[k].as_str().unwrap_or("").to_string();
    match tool {
        "Bash" => Some(f("description"))
            .filter(|d| !d.is_empty())
            .unwrap_or_else(|| "Run a command".into()),
        "Write" => format!("Write {}", f("file_path")),
        "Edit" | "MultiEdit" => format!("Edit {}", f("file_path")),
        "WebFetch" => format!("Fetch {}", f("url")),
        other => format!("Use {other}"),
    }
}

/// The approval card's text: the command, or the input as JSON.
fn preview(input: &Value) -> String {
    const MAX: usize = 20_000;
    let text = input["command"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| input.to_string());
    let n = text.chars().count();
    if n <= MAX {
        return text;
    }
    let head: String = text.chars().take(MAX).collect();
    format!("{head}\n… {} more characters not shown", n - MAX)
}

/// The path, resolved, when it reaches past `folder` (the ask's Reaches row).
fn reaches(path: &str, folder: &Path) -> Option<String> {
    let p = Path::new(path);
    let full = if p.is_absolute() {
        p.to_path_buf()
    } else {
        folder.join(p)
    };
    let mut parts: Vec<std::ffi::OsString> = Vec::new();
    for c in full.components() {
        match c {
            std::path::Component::ParentDir => {
                parts.pop();
            }
            std::path::Component::CurDir => {}
            other => parts.push(other.as_os_str().to_os_string()),
        }
    }
    let norm: PathBuf = parts.iter().collect();
    (!norm.starts_with(folder)).then(|| norm.display().to_string())
}

/// A background subagent as the `start_helper` frame it becomes (`agentToHelper`).
fn agent_helper_task(input: &Value) -> Option<Value> {
    if input["run_in_background"] != json!(true) {
        return None;
    }
    let st = |k: &str| input[k].as_str().map(str::trim).filter(|v| !v.is_empty());
    let prompt = st("prompt")?;
    let task = match st("description") {
        Some(d) => format!("{d}\n\n{prompt}"),
        None => prompt.to_string(),
    };
    let mut f = json!({ "type": "start_helper", "task": task });
    if let Some(n) = st("name") {
        let name: String = n
            .to_lowercase()
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '-'
                }
            })
            .take(16)
            .collect();
        f["name"] = json!(name);
    }
    if let Some(m) = st("model") {
        f["model"] = json!(m);
    }
    if let Some(t) = st("subagent_type") {
        if !["general-purpose", "generalPurpose", "fork"].contains(&t) {
            f["agent_type"] = json!(t);
        }
    }
    Some(f)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_event_envelope_matches_the_workers() {
        let meta = json!({ "mate_id": "c_1", "msg_id": "m_2", "kind": "chat", "sender": "owner", "epoch": "3" });
        assert_eq!(
            channel_tag("hi <b>", &meta),
            "<channel source=\"ttyl\" mate_id=\"c_1\" msg_id=\"m_2\" kind=\"chat\" epoch=\"3\">\nhi <b>\n</channel>"
        );
    }

    #[test]
    fn a_reply_streams_word_by_word_from_its_partial_json() {
        assert_eq!(
            partial_json_string(r#"{"text":"Hel"#, "text").as_deref(),
            Some("Hel")
        );
        assert_eq!(
            partial_json_string(r#"{"msg_id":"m","text":"a\nb \"q\" é"}"#, "text").as_deref(),
            Some("a\nb \"q\" é")
        );
        assert_eq!(partial_json_string(r#"{"te"#, "text"), None);
        // A cut escape waits until it is whole.
        assert_eq!(
            partial_json_string(r#"{"text":"ok\u00"#, "text").as_deref(),
            Some("ok")
        );
    }

    #[test]
    fn git_push_is_found_in_a_pipeline_but_not_in_other_git_commands() {
        assert!(is_git_push("git push origin main"));
        assert!(is_git_push("cd x && git -C y push --force"));
        assert!(!is_git_push("git status"));
        assert!(!is_git_push("echo push; git log"));
    }

    #[test]
    fn modern_models_get_adaptive_thinking_and_legacy_ones_do_not() {
        assert!(modern_model(None));
        assert!(modern_model(Some("opus")));
        assert!(modern_model(Some("claude-opus-5-5")));
        assert!(!modern_model(Some("claude-sonnet-4-5")));
        assert!(!modern_model(Some("claude-opus-4-1-20250805")));
        assert!(!modern_model(Some("claude-3-5-haiku")));
    }

    #[test]
    fn tools_become_the_frames_the_worker_sends() {
        let f = tool_frame("handoff", &json!({ "to": "eng", "task": "x", "needs": [] })).unwrap();
        assert!(f.fenced);
        assert_eq!(
            f.frame,
            json!({ "type": "handoff", "to": "eng", "task": "x" })
        );
        let f = tool_frame(
            "reply",
            &json!({ "text": "hi", "speak": "  ", "options": [] }),
        )
        .unwrap();
        assert_eq!(f.frame, json!({ "type": "reply", "text": "hi" }));
        assert!(tool_frame("reply", &json!({})).is_err());
        assert!(tool_frame("browser_open", &json!({ "url": "x" })).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn memory_files_need_no_card_and_a_path_with_dotdot_never_counts() {
        let dir = std::env::temp_dir().join(format!("ttyl-direct-{}", uuid()));
        let mem = dir.join("mem");
        std::fs::create_dir_all(&mem).unwrap();
        let roots = resolved([mem.clone()]);
        let cwd = dir.join("ws");
        let ok = |tool: &str, input: Value| in_memory(&roots, &roots, tool, &input, &cwd);
        assert!(ok(
            "Write",
            json!({ "file_path": mem.join("new.md").display().to_string() })
        ));
        assert!(ok(
            "Read",
            json!({ "file_path": mem.display().to_string() })
        ));
        assert!(!ok(
            "Write",
            json!({ "file_path": dir.join("other").display().to_string() })
        ));
        assert!(!ok(
            "Write",
            json!({ "file_path": format!("{}/../x", mem.display()) })
        ));
        assert!(!ok("Bash", json!({ "command": "ls" })));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_path_outside_the_folder_is_flagged_as_reaching() {
        let f = Path::new("/w/ws");
        assert_eq!(reaches("src/a.rs", f), None);
        assert_eq!(reaches("../x/a.rs", f).as_deref(), Some("/w/x/a.rs"));
        assert_eq!(reaches("/etc/hosts", f).as_deref(), Some("/etc/hosts"));
    }

    #[test]
    fn only_a_background_agent_call_becomes_a_helper() {
        assert!(agent_helper_task(&json!({ "prompt": "p" })).is_none());
        let t = agent_helper_task(&json!({ "prompt": "p", "run_in_background": true, "description": "d", "name": "Fix Tests!", "subagent_type": "general-purpose" })).unwrap();
        assert_eq!(
            t,
            json!({ "type": "start_helper", "task": "d\n\np", "name": "fix-tests-" })
        );
    }

    #[test]
    fn the_flag_is_per_profile_and_off_by_default() {
        let dir = std::env::temp_dir().join(format!("ttyl-direct-flag-{}", uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!flag_on(&dir));
        std::fs::write(dir.join("ttyl.json"), r#"{"mode":"subscription"}"#).unwrap();
        assert!(!flag_on(&dir));
        std::fs::write(dir.join("ttyl.json"), r#"{"claude_in_ttyld":true}"#).unwrap();
        assert!(flag_on(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
