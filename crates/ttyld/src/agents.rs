//! The coding agents a mate can run on, and the models each offers. This
//! table is ttyl's one catalog: the app and the phone read it at
//! `GET /v1/agents`. A mate's model names its agent: `opus` runs on Claude
//! Code, `codex` on Codex's default model, `codex/gpt-5.5` on that Codex
//! model, `gemini` on Gemini CLI. The worker starts each agent through its
//! own protocol (channel/src/agents.ts; keep the ids and commands in step).
//!
//! Model offers and denials are kept for the current CLI connection only.
//! The on-disk cache is used exclusively for executable capabilities.
//! `TTYL_AGENT_MODELS=off` skips the probes and uses the built-in choices.
//!
//! Whether an ACP agent lists its sessions, for the import's scan, is kept
//! with its answer ([`Catalog::listers`]). An ask over ACP learns it from
//! the agent's `initialize`, and so does the scan's helper, which runs
//! with asks off too. `TTYL_SCAN_SKIP` names agents (comma-separated ids)
//! the scan never starts, so a throwaway ttyld leaves the owner's OpenCode
//! alone: OpenCode rotates its logs, deleting older ones, whenever it
//! starts.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, bail, Context as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use ttyl_api::api::{
    AgentCatalogSource as Source, AgentCatalogStatus as Status, AgentCatalogView, AgentView,
    ModelView, StreamEvent,
};

use crate::util::now_ms;

pub struct Agent {
    pub id: &'static str,
    pub label: &'static str,
    pub maker: &'static str,
    pub command: &'static str,
    /// Whether a mate's effort setting reaches it.
    pub effort: bool,
    /// What the picker offers until the agent says, its own default first.
    pub models: &'static [Model],
    /// How to ask it which models it offers.
    pub ask: Ask,
    /// Whether a quick call leaves a session in its own history: every ACP
    /// agent keeps one per call, even one that closes it
    /// (docs/PROJECTS-PHASE-4.md, 4.2). Claude saves none, and Codex's
    /// thread is ephemeral.
    pub keeps_history: bool,
    /// Whether ttyl may use this agent for internal router and classifier
    /// quick calls. Antigravity's ACP server is reserved for interactive mates
    /// rather than tool-denied one-shot classification.
    pub router: bool,
    /// Where the import's scan finds the sessions it ran outside ttyl.
    pub sessions: Sessions,
}

/// How the import's scan finds an agent's sessions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sessions {
    /// In its own session files (core/scan.rs). It is never started to
    /// list them: Gemini CLI registers the folder it starts in in its home,
    /// and offers no list.
    Files,
    /// `session/list` over the Agent Client Protocol, from the scan's
    /// helper (core/scan/acp.rs), unless its `initialize` said it doesn't
    /// list.
    Acp,
}

/// A model as the table has it: `id` is the mate's whole `model`.
pub struct Model {
    pub id: Option<&'static str>,
    pub label: &'static str,
    pub hint: &'static str,
}

/// How ttyld asks an agent for its models. None of these sends a prompt;
/// only [`Ask::Acp`] opens a session (an empty one some agents keep in
/// their history), so it is for agents with no way to list without one.
pub enum Ask {
    /// Claude Code's `initialize` control request, in safe mode: no hooks,
    /// plugins or MCP servers run, and no session is saved.
    Claude,
    /// The Codex app server's `model/list`.
    Codex,
    /// A command that prints the models and exits: each set of arguments in
    /// turn, until this version of the program accepts one.
    Command(&'static [&'static [&'static str]], Format),
    /// The Agent Client Protocol server these arguments start:
    /// `session/new` reports the models.
    Acp(&'static [&'static str]),
}

/// What an [`Ask::Command`] prints.
#[derive(Clone, Copy)]
pub enum Format {
    /// `opencode models`: each `provider/model` line, then its details as
    /// JSON where the version prints them.
    OpenCode,
    /// `agy models`: `id<TAB>name` lines.
    Tabbed,
    /// `gemini models -o json`: `[{modelId, displayName, description}]`.
    GeminiJson,
}

const fn model(id: &'static str, label: &'static str, hint: &'static str) -> Model {
    Model {
        id: Some(id),
        label,
        hint,
    }
}

const DEFAULT: &str = "its default model";
const CONFIGURED: &str = "its configured model";

/// The picker's meters for the models ttyl knows, by a mate's whole model:
/// speed, then intelligence, each 1 to 5. They reach a model whether the
/// table or the agent offered it. An agent's default and the models only
/// an agent knows show none.
const METERS: &[(&str, u8, u8)] = &[
    ("fable", 2, 5),
    ("opus", 3, 4),
    ("sonnet", 4, 3),
    ("haiku", 5, 2),
    ("codex/gpt-5.5", 3, 4),
    ("codex/gpt-5.5-codex-mini", 5, 2),
];

pub const AGENTS: &[Agent] = &[
    Agent {
        id: "claude",
        label: "Claude Code",
        maker: "Anthropic",
        command: "claude",
        effort: true,
        models: &[
            Model {
                id: None,
                label: "Default",
                hint: "the profile's model",
            },
            model("opus", "Opus", "most capable"),
            model("sonnet", "Sonnet", "fast and capable"),
            model("haiku", "Haiku", "fastest"),
        ],
        ask: Ask::Claude,
        keeps_history: false,
        router: true,
        sessions: Sessions::Files,
    },
    Agent {
        id: "codex",
        label: "Codex",
        maker: "OpenAI",
        command: "codex",
        effort: true,
        models: &[model("codex", "Codex", DEFAULT)],
        ask: Ask::Codex,
        keeps_history: false,
        router: true,
        sessions: Sessions::Files,
    },
    Agent {
        id: "antigravity",
        label: "Antigravity",
        maker: "Google",
        command: "agy",
        effort: false,
        models: &[model("antigravity", "Antigravity", DEFAULT)],
        ask: Ask::Command(&[&["models"]], Format::Tabbed),
        keeps_history: true,
        router: false,
        sessions: Sessions::Acp,
    },
    Agent {
        id: "gemini",
        label: "Gemini CLI",
        maker: "Google",
        command: "gemini",
        effort: false,
        models: &[model("gemini", "Gemini", DEFAULT)],
        ask: Ask::Command(&[&["models", "-o", "json"]], Format::GeminiJson),
        keeps_history: true,
        router: true,
        sessions: Sessions::Files,
    },
    Agent {
        id: "opencode",
        label: "OpenCode",
        maker: "SST",
        command: "opencode",
        effort: false,
        models: &[model("opencode", "OpenCode", CONFIGURED)],
        // OpenCode 2 has no `--verbose` and lists ids alone. Without
        // `--standalone` it would leave its background service running.
        ask: Ask::Command(
            &[&["models", "--verbose"], &["models", "--standalone"]],
            Format::OpenCode,
        ),
        keeps_history: true,
        router: true,
        sessions: Sessions::Acp,
    },
    Agent {
        id: "cursor",
        label: "Cursor",
        maker: "Anysphere",
        command: "cursor-agent",
        effort: false,
        models: &[model("cursor", "Cursor", DEFAULT)],
        // `--list-models` names variants its ACP server refuses.
        ask: Ask::Acp(&["acp"]),
        keeps_history: true,
        router: true,
        sessions: Sessions::Acp,
    },
    Agent {
        id: "copilot",
        label: "GitHub Copilot",
        maker: "GitHub",
        command: "copilot",
        effort: false,
        models: &[model("copilot", "Copilot", DEFAULT)],
        ask: Ask::Acp(&["--acp"]),
        keeps_history: true,
        router: true,
        sessions: Sessions::Acp,
    },
    Agent {
        id: "goose",
        label: "Goose",
        maker: "Block",
        command: "goose",
        effort: false,
        models: &[model("goose", "Goose", CONFIGURED)],
        ask: Ask::Acp(&["acp"]),
        keeps_history: true,
        router: true,
        sessions: Sessions::Acp,
    },
    Agent {
        id: "qwen",
        label: "Qwen Code",
        maker: "Alibaba",
        command: "qwen",
        effort: false,
        models: &[model("qwen", "Qwen", DEFAULT)],
        ask: Ask::Acp(&["--acp"]),
        keeps_history: true,
        router: true,
        sessions: Sessions::Acp,
    },
    Agent {
        id: "kimi",
        label: "Kimi Code",
        maker: "Moonshot AI",
        command: "kimi",
        effort: false,
        models: &[model("kimi", "Kimi", DEFAULT)],
        ask: Ask::Acp(&["acp"]),
        keeps_history: true,
        router: true,
        sessions: Sessions::Acp,
    },
];

/// A folder where the Cursor agent keeps sessions. Cursor's own CLI uses
/// `~/.cursor`; Grok Build, a Cursor build whose `grok-build agent` runs
/// the same `cursor-agent`, keeps its agent host's sessions in `~/.grok`.
/// The scan reads every row's home, and every session it finds there is a
/// Cursor session: there is one agent to start, `cursor-agent`.
pub struct FamilySource {
    /// Names the home, not an agent: sessions all go to [`FAMILY_AGENT`].
    pub id: &'static str,
    pub label: &'static str,
    /// An absolute path in this variable replaces the home directory.
    pub home_env: &'static str,
    /// Directory under the user home when `home_env` is unset.
    pub home_dir: &'static str,
    /// When `XDG_CONFIG_HOME` is an absolute path, sessions live in
    /// `$XDG_CONFIG_HOME/<this>` ahead of `home_dir`. Cursor's CLI does
    /// this. Grok Build does not.
    pub xdg_dir: Option<&'static str>,
    /// Directories under the home whose `meta.json` files are sessions.
    /// `acp-sessions/<id>/meta.json` and `chats/<hash>/<id>/meta.json`.
    pub session_roots: &'static [&'static str],
}

/// The catalog agent every [`CURSOR_FAMILY`] session belongs to.
pub const FAMILY_AGENT: &str = "cursor";

/// Cursor's CLI home, then Grok Build's.
pub const CURSOR_FAMILY: &[FamilySource] = &[
    FamilySource {
        id: "cursor",
        label: "Cursor",
        home_env: "CURSOR_CONFIG_DIR",
        home_dir: ".cursor",
        xdg_dir: Some("cursor"),
        session_roots: &["acp-sessions", "chats"],
    },
    FamilySource {
        id: "grok-build",
        label: "Grok Build",
        home_env: "GROK_HOME",
        home_dir: ".grok",
        xdg_dir: None,
        // Grok Build keeps sessions beside its agent host daemon. The
        // Cursor directories stay, for a home that was copied across.
        session_roots: &["agent-host-daemon/sessions", "acp-sessions", "chats"],
    },
];

pub fn family_source(id: &str) -> Option<&'static FamilySource> {
    CURSOR_FAMILY.iter().find(|s| s.id == id)
}

/// Where `source` keeps sessions. `var` reads the environment. An absolute
/// `home_env` wins, then `$XDG_CONFIG_HOME/<xdg_dir>` when that row has
/// one, then `<user_home>/<home_dir>`.
pub fn family_home(
    source: &FamilySource,
    user_home: &Path,
    var: impl Fn(&str) -> Option<std::ffi::OsString>,
) -> PathBuf {
    if let Some(path) = absolute(var(source.home_env)) {
        return path;
    }
    if let Some(dir) = source.xdg_dir {
        if let Some(path) = absolute(var("XDG_CONFIG_HOME")) {
            return path.join(dir);
        }
    }
    user_home.join(source.home_dir)
}

fn absolute(raw: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let path = PathBuf::from(raw?);
    path.is_absolute().then_some(path)
}

/// A session home the scan can read, one per [`CURSOR_FAMILY`] row.
pub struct FamilyHome {
    pub id: &'static str,
    pub root: PathBuf,
}

/// The family's homes for `user_home`, honoring each row's environment.
pub fn family_homes(user_home: &Path) -> Vec<FamilyHome> {
    family_homes_with(user_home, |key| std::env::var_os(key))
}

/// [`family_homes`] with the environment supplied by the caller, so a
/// fixture does not read the machine's homes.
pub fn family_homes_with(
    user_home: &Path,
    var: impl Fn(&str) -> Option<std::ffi::OsString>,
) -> Vec<FamilyHome> {
    CURSOR_FAMILY
        .iter()
        .map(|source| FamilyHome {
            id: source.id,
            root: family_home(source, user_home, &var),
        })
        .collect()
}

pub fn by_id(id: &str) -> Option<&'static Agent> {
    AGENTS.iter().find(|a| a.id == id)
}

/// The agent a mate's model runs on; Claude Code when it names none.
pub fn agent_of(model: Option<&str>) -> &'static Agent {
    let head = model.map(|m| m.split_once('/').map_or(m, |(a, _)| a));
    head.and_then(by_id).unwrap_or(&AGENTS[0])
}

/// Whether a new mate on this agent starts in Auto. Claude Code and Codex
/// have the mode themselves. Antigravity lists `auto`. Cursor has no mode
/// of that name; its working mode stays put and ttyl approves the requests
/// (channel/src/acp.ts `autoAllows`). The other ACP agents have neither, so
/// a mate on one asks as it always has.
pub fn supports_auto(a: &Agent) -> bool {
    matches!(a.id, "claude" | "codex" | "antigravity" | "cursor")
}

/// Whether a mate's model runs on an agent other than Claude Code.
pub fn other_agent(model: Option<&str>) -> bool {
    agent_of(model).id != "claude"
}

/// Checks a model as the owner typed it: a Claude alias or model id, an
/// agent (`codex`), or an agent and its model (`codex/gpt-5.5`,
/// `opencode/anthropic/claude-sonnet-4`, `cursor/gpt-5[effort=high]`).
pub fn check_model(m: &str) -> Result<String, String> {
    let ok = match m.split_once('/') {
        Some((agent, model)) => {
            by_id(agent).is_some_and(|a| a.id != "claude")
                && model.len() <= 100
                && model
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphanumeric())
                && model
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-._[]:/=,@".contains(c))
        }
        None => {
            m.len() <= 64
                && m.chars().next().is_some_and(|c| c.is_ascii_lowercase())
                && m.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "-._[]".contains(c))
        }
    };
    if ok {
        Ok(m.to_owned())
    } else {
        Err(format!(
            "`{m}` isn't a model: use opus, sonnet, haiku, a model id, or an agent such as codex or codex/<model>"
        ))
    }
}

/// The agent ids `TTYL_SCAN_SKIP` names, comma-separated; empty skips none.
pub fn skipped(var: &str) -> Vec<String> {
    var.split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(String::from)
        .collect()
}

/// Folders installers put command-line tools in, beyond PATH.
pub fn search_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for d in [
        ".local/bin",
        ".bun/bin",
        ".npm-global/bin",
        ".opencode/bin",
        ".cargo/bin",
    ] {
        dirs.push(home.join(d));
    }
    dirs.push("/opt/homebrew/bin".into());
    dirs.push("/usr/local/bin".into());
    // Omarchy installs Node, and npm's agents, through mise.
    if cfg!(target_os = "linux") {
        dirs.push(home.join(".local/share/mise/shims"));
    }
    dirs
}

fn find(command: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    dirs.iter().find_map(|d| ttyl_setup::program_in(d, command))
}

// ---- the catalog ----------------------------------------------------------

const REFRESH_MS: i64 = 30 * 60 * 1000;
/// The longest a signed-out agent waits for its next check. Work is held
/// until then, and a sign-in from a terminal tells ttyld nothing.
const SIGNED_OUT_MS: i64 = 60 * 1000;
const ASK_TIMEOUT: Duration = Duration::from_secs(20);
/// How long an agent that was asked may take to end by itself. Claude Code
/// can be renewing the owner's login, which it gives up to 25 s; killed in
/// the middle, the login is lost and every Claude on the machine is signed
/// out. With nothing to renew it ends in under a second (measured
/// 2026-12-29).
const LEAVE: Duration = Duration::from_secs(30);
const MAX_PROBES: usize = 3;

/// A model as an agent named it, in its own terms (`gpt-5.5`, not
/// `codex/gpt-5.5`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Offer {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub hint: String,
}

/// Executable capabilities are independent of the login.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Capabilities {
    stamp: String,
    lists_sessions: Option<bool>,
}

#[derive(Clone, PartialEq, Eq)]
enum Account {
    Unknown,
    Connected(Vec<String>),
    Disconnected,
}

struct Asked {
    models: Vec<Offer>,
    source: Source,
}

#[derive(Default)]
struct Connection {
    stamp: Option<String>,
    generation: u64,
    probing: bool,
    next_at: i64,
    failures: u32,
    account: Option<Account>,
    success: Option<(i64, Asked)>,
    unavailable: BTreeSet<String>,
    /// A turn failed for want of a sign-in. Unlike `Account::Disconnected`
    /// it holds nothing back: the agent's next turn may well work.
    signed_out: bool,
}

impl Connection {
    fn invalidate(&mut self, account: Option<Account>) {
        self.generation += 1;
        self.account = account;
        self.success = None;
        self.unavailable.clear();
        self.signed_out = false;
        self.failures = 0;
        self.next_at = 0;
        // A superseded probe still owns its slot until it exits.
    }

    fn complete(&mut self, generation: u64, now: i64, result: anyhow::Result<Asked>, jitter: i64) {
        self.probing = false;
        if generation != self.generation {
            return;
        }
        let delay = match result {
            Ok(asked) => {
                // An agent that names no account proved its login by opening
                // the session it refused to before.
                if self.account == Some(Account::Disconnected) {
                    self.account = None;
                    // A new connection: a worker's agent from before the
                    // sign-in may still hold the old login.
                    self.generation += 1;
                    self.signed_out = false;
                }
                self.success = Some((now, asked));
                self.failures = 0;
                REFRESH_MS
            }
            Err(error) => {
                self.failures = self.failures.saturating_add(1);
                let longest = if self.account == Some(Account::Disconnected) {
                    SIGNED_OUT_MS
                } else {
                    REFRESH_MS
                };
                let backoff = (30_000_i64 << (self.failures - 1).min(6)).min(longest);
                backoff.max(error.downcast_ref::<RetryAfter>().map_or(0, |e| e.0))
            }
        };
        self.next_at = now.saturating_add(delay).saturating_add(jitter);
    }
}

#[derive(Default)]
struct State {
    capabilities: BTreeMap<String, Capabilities>,
    connections: BTreeMap<String, Connection>,
    checking_installation: i64,
    scanning_installation: bool,
    revision: u64,
}

pub struct Catalog {
    /// `agent-models.json`.
    file: PathBuf,
    /// An empty folder agents are asked in.
    cwd: PathBuf,
    /// Where agents are looked for ([`search_dirs`]), also their PATH.
    dirs: Vec<PathBuf>,
    /// The Claude Code binary ttyld runs (`TTYL_CLAUDE`).
    claude: String,
    /// Whether agents are asked at all; off, each offers the table's models.
    ask: bool,
    /// Agents the scan never starts (`TTYL_SCAN_SKIP`).
    skip: Vec<String>,
    state: Mutex<State>,
    events: std::sync::OnceLock<tokio::sync::broadcast::Sender<StreamEvent>>,
    slots: tokio::sync::Semaphore,
}

impl Catalog {
    pub fn new(
        data_dir: &Path,
        dirs: Vec<PathBuf>,
        claude: String,
        ask: bool,
        skip: Vec<String>,
    ) -> Arc<Self> {
        let file = data_dir.join("agent-models.json");
        let capabilities = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Arc::new(Catalog {
            file,
            cwd: data_dir.join("agents"),
            dirs,
            claude,
            ask,
            skip,
            state: Mutex::new(State {
                capabilities,
                ..Default::default()
            }),
            events: Default::default(),
            slots: tokio::sync::Semaphore::new(MAX_PROBES),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Where each agent is installed, if it is.
    fn installed(&self) -> Vec<(&'static Agent, Option<PathBuf>)> {
        AGENTS
            .iter()
            .map(|a| {
                let path = if a.id == "claude" && self.claude.contains('/') {
                    Path::new(&self.claude)
                        .exists()
                        .then(|| PathBuf::from(&self.claude))
                } else {
                    let command = if a.id == "claude" {
                        &self.claude
                    } else {
                        a.command
                    };
                    find(command, &self.dirs)
                };
                (a, path)
            })
            .collect()
    }

    pub fn publish_to(&self, events: tokio::sync::broadcast::Sender<StreamEvent>) {
        let _ = self.events.set(events);
    }

    fn changed(&self, state: &mut State) {
        state.revision += 1;
        if let Some(events) = self.events.get() {
            let _ = events.send(StreamEvent::AgentCatalog {
                revision: state.revision,
            });
        }
    }

    /// The response keeps the original array shape for older clients.
    pub fn list(&self) -> Vec<AgentView> {
        let installed: Vec<_> = self
            .installed()
            .into_iter()
            .map(|(a, path)| (a, path.as_deref().map(stamp)))
            .collect();
        let state = self.lock();
        installed
            .into_iter()
            .map(|(a, installed_stamp)| {
                let connection = state
                    .connections
                    .get(a.id)
                    .filter(|c| installed_stamp.is_some() && c.stamp == installed_stamp);
                let success = connection.and_then(|c| c.success.as_ref());
                let disconnected =
                    connection.is_some_and(|c| c.account == Some(Account::Disconnected));
                let models = if disconnected {
                    Vec::new()
                } else if let Some((_, answer)) = success {
                    offered(a, Some(&answer.models))
                } else {
                    offered(a, (self.ask && installed_stamp.is_some()).then_some(&[]))
                };
                let unavailable_models: Vec<_> = connection
                    .into_iter()
                    .flat_map(|c| c.unavailable.iter().cloned())
                    .collect();
                AgentView {
                    id: a.id.into(),
                    label: a.label.into(),
                    maker: a.maker.into(),
                    installed: installed_stamp.is_some(),
                    effort: a.effort,
                    models: models
                        .into_iter()
                        .filter(|m| {
                            m.id.as_ref()
                                .is_none_or(|id| !unavailable_models.contains(id))
                        })
                        .collect(),
                    keeps_history: a.keeps_history,
                    router: a.router,
                    catalog: AgentCatalogView {
                        revision: state.revision,
                        status: match (disconnected, success) {
                            (true, _) => Status::Disconnected,
                            (false, Some(_)) if connection.is_some_and(|c| c.failures > 0) => {
                                Status::Stale
                            }
                            (false, Some(_)) => Status::Fresh,
                            _ => Status::Unknown,
                        },
                        source: success.map_or(Source::BuiltIn, |(_, answer)| answer.source),
                        account_known: connection
                            .is_some_and(|c| matches!(c.account, Some(Account::Connected(_)))),
                        last_success_at: success.map(|(at, _)| *at),
                        unavailable_models,
                    },
                }
            })
            .collect()
    }

    /// Called by the desktop when login changes outside the daemon.
    pub fn connection_changed(self: &Arc<Self>, id: &str, disconnected: bool) {
        {
            let mut state = self.lock();
            state
                .connections
                .entry(id.into())
                .or_default()
                .invalidate(disconnected.then_some(Account::Disconnected));
            state.checking_installation = 0;
            self.changed(&mut state);
        }
        if !disconnected {
            self.refresh();
        }
    }

    /// Start due probes. Installation checks are throttled separately from
    /// provider calls, so picker reads and dispatch share the same cadence.
    pub fn refresh(self: &Arc<Self>) {
        if !self.ask {
            return;
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let now = now_ms();
        {
            let mut state = self.lock();
            if state.scanning_installation || state.checking_installation > now {
                return;
            }
            state.checking_installation = now + 5_000;
            state.scanning_installation = true;
        }
        let me = Arc::clone(self);
        runtime.spawn(async move {
            let catalog = Arc::clone(&me);
            let Ok(installed) = tokio::task::spawn_blocking(move || {
                catalog
                    .installed()
                    .into_iter()
                    .map(|(agent, path)| {
                        let stamp = path.as_deref().map(stamp);
                        (agent, path, stamp)
                    })
                    .collect::<Vec<_>>()
            })
            .await
            else {
                me.lock().scanning_installation = false;
                return;
            };
            let _ = std::fs::create_dir_all(&me.cwd);
            let path_var = std::env::join_paths(&me.dirs).ok();
            let work = {
                let mut state = me.lock();
                state.scanning_installation = false;
                let mut changed = false;
                let mut work = Vec::new();
                for (agent, path, stamp) in installed {
                    let c = state.connections.entry(agent.id.into()).or_default();
                    if c.stamp != stamp {
                        c.stamp = stamp;
                        // Initial installation must preserve an explicit
                        // disconnect reported before the first probe.
                        let account = c.account.clone().filter(|a| *a == Account::Disconnected);
                        c.invalidate(account);
                        changed = true;
                    }
                    if let Some(path) = path.filter(|_| !c.probing && now >= c.next_at) {
                        c.probing = true;
                        work.push((agent, path, c.generation));
                    }
                }
                if changed {
                    me.changed(&mut state);
                }
                work
            };
            for (agent, program, generation) in work {
                let catalog = Arc::clone(&me);
                let path_var = path_var.clone();
                tokio::spawn(async move {
                    let Ok(_slot) = catalog.slots.acquire().await else {
                        return;
                    };
                    catalog
                        .probe(agent, &program, generation, path_var.as_deref())
                        .await;
                });
            }
        });
    }

    fn observe(&self, id: &str, generation: u64, account: Account) -> Option<u64> {
        let mut state = self.lock();
        let c = state.connections.get_mut(id)?;
        if c.generation != generation {
            return None;
        }
        if account == Account::Unknown || c.account.as_ref() == Some(&account) {
            return Some(generation);
        }
        c.invalidate(Some(account));
        let generation = c.generation;
        self.changed(&mut state);
        Some(generation)
    }

    async fn probe(
        &self,
        a: &Agent,
        program: &Path,
        generation: u64,
        path_var: Option<&std::ffi::OsStr>,
    ) {
        let mut current = generation;
        let mut lists = None;
        let command = |args: &[&str]| {
            let mut c = probe_command(program, args, &self.cwd, path_var);
            // Even a ttyld that quits leaves Claude Code to end by itself (`LEAVE`).
            c.kill_on_drop(a.id != "claude");
            c
        };
        let result = tokio::time::timeout(ASK_TIMEOUT, async {
            let before = account(a, &command).await;
            current = self
                .observe(a.id, current, before.clone())
                .context("connection changed")?;
            if before == Account::Disconnected {
                bail!("agent signed out");
            }
            let result = ask(a, &self.cwd, &command, &mut lists, |account| {
                if let Some(next) = self.observe(a.id, current, account) {
                    current = next;
                    true
                } else {
                    false
                }
            })
            .await;
            if result
                .as_ref()
                .is_err_and(|e| e.is::<AuthenticationRequired>())
            {
                current = self
                    .observe(a.id, current, Account::Disconnected)
                    .context("connection changed")?;
                return result;
            }
            let after = account(a, &command).await;
            if after != before && after != Account::Unknown {
                self.observe(a.id, current, after);
                bail!("account changed during discovery");
            }
            // Require a second identity read before accepting a new catalog.
            if result.is_ok() && before != Account::Unknown && after == Account::Unknown {
                bail!("account could not be rechecked");
            }
            result
        })
        .await
        .unwrap_or_else(|_| Err(anyhow!("model discovery timed out")));
        let mut state = self.lock();
        let c = state
            .connections
            .get_mut(a.id)
            .expect("a probe has a connection");
        let capability = c
            .stamp
            .clone()
            .zip(lists)
            .filter(|_| c.generation == current);
        let jitter = rand::random_range(0..=30_000);
        // Once per change, not per retry.
        if c.generation == current {
            match &result {
                Ok(asked) if c.success.is_none() || c.failures > 0 => {
                    tracing::info!("{} offers {} models", a.id, asked.models.len());
                }
                Err(e) if c.failures == 0 => {
                    tracing::warn!("couldn't ask {} for its models: {e:#}", a.id);
                }
                _ => {}
            }
        }
        c.complete(current, now_ms(), result, jitter);
        if let Some((stamp, lists)) = capability {
            self.save_lists(&mut state, a.id, &stamp, lists);
        }
        self.changed(&mut state);
    }

    /// Capture the connection that owns a worker's result.
    pub fn generation(&self, agent: &str) -> u64 {
        self.lock()
            .connections
            .get(agent)
            .map_or(0, |c| c.generation)
    }

    /// Whether the owner has to sign in to `agent`: it said so when asked,
    /// or a turn on it failed for that.
    pub fn needs_sign_in(&self, agent: &str) -> bool {
        self.lock()
            .connections
            .get(agent)
            .is_some_and(|c| c.signed_out || c.account == Some(Account::Disconnected))
    }

    /// A turn on connection `generation` failed for want of a sign-in. The
    /// agent is asked at once, so one that can tell holds the next turns.
    pub fn turn_signed_out(self: &Arc<Self>, agent: &str, generation: u64) {
        {
            let mut state = self.lock();
            let c = state.connections.entry(agent.into()).or_default();
            if c.generation != generation {
                return;
            }
            c.signed_out = true;
            c.next_at = 0;
            state.checking_installation = 0;
            self.changed(&mut state);
        }
        self.refresh();
    }

    /// A turn starts on `agent`: it says again if it is still signed out.
    pub fn turn_started(&self, agent: &str) {
        if let Some(c) = self.lock().connections.get_mut(agent) {
            c.signed_out = false;
        }
    }

    /// The owner finished `agent`'s own sign-in. A new connection, so
    /// workers start their agent afresh; one known to be signed out stays
    /// so until it says otherwise, and holds its mates' messages till then.
    pub fn signed_in(self: &Arc<Self>, agent: &str) {
        {
            let mut state = self.lock();
            let c = state.connections.entry(agent.into()).or_default();
            let account = c
                .account
                .clone()
                .filter(|a| self.ask && *a == Account::Disconnected);
            c.invalidate(account);
            state.checking_installation = 0;
            self.changed(&mut state);
        }
        self.refresh();
    }

    /// Where `agent` is installed, and the PATH ttyld starts agents with.
    pub fn program(&self, agent: &str) -> Option<(PathBuf, Option<std::ffi::OsString>)> {
        let (_, path) = self.installed().into_iter().find(|(a, _)| a.id == agent)?;
        Some((path?, std::env::join_paths(&self.dirs).ok()))
    }

    pub fn model_access(&self, model: Option<&str>) -> Option<String> {
        let agent = agent_of(model);
        let state = self.lock();
        let c = state.connections.get(agent.id)?;
        if c.account == Some(Account::Disconnected) {
            return Some(format!(
                "Reconnect {} or choose another provider to send this request.",
                agent.label
            ));
        }
        model.filter(|id| c.unavailable.contains(*id)).map(|id| {
            format!("The current {} connection denied model {id}. Choose another model or the provider default to send this request.", agent.label)
        })
    }

    pub fn deny_model(&self, generation: u64, model: &str) {
        let agent = agent_of(Some(model));
        if model == agent.id || check_model(model).is_err() {
            return;
        }
        let mut state = self.lock();
        let c = state.connections.entry(agent.id.into()).or_default();
        if c.generation == generation && c.unavailable.insert(model.into()) {
            self.changed(&mut state);
        }
    }

    /// The installed agents the import's scan asks for their sessions, each
    /// with its program's stamp: every ACP one, unless that program's
    /// `initialize` said it doesn't list or it is skipped. Never one the
    /// scan reads from files.
    pub fn listers(&self) -> Vec<(&'static Agent, String)> {
        let installed = self.installed();
        let state = self.lock();
        installed
            .into_iter()
            .filter(|(a, _)| a.sessions == Sessions::Acp)
            .filter(|(a, _)| !self.skip.iter().any(|s| s == a.id))
            .filter_map(|(a, path)| {
                let stamp = stamp(&path?);
                let said = state
                    .capabilities
                    .get(a.id)
                    .filter(|x| x.stamp == stamp)
                    .and_then(|x| x.lists_sessions);
                (said != Some(false)).then_some((a, stamp))
            })
            .collect()
    }

    /// Keeps whether program `stamp` of agent `id` lists its sessions, as
    /// the scan's helper found from its `initialize`. An answer from
    /// another version of it starts over, so its models are asked again.
    pub fn learn_lists(&self, id: &str, stamp: &str, lists: bool) {
        self.save_lists(&mut self.lock(), id, stamp, lists);
    }

    fn save_lists(&self, state: &mut State, id: &str, stamp: &str, lists: bool) {
        let cap = state.capabilities.entry(id.into()).or_default();
        if cap.stamp != stamp || cap.lists_sessions != Some(lists) {
            cap.stamp = stamp.into();
            cap.lists_sessions = Some(lists);
            if let Ok(s) = serde_json::to_string_pretty(&state.capabilities) {
                let _ = crate::util::write_private(&self.file, &s);
            }
        }
    }
}

/// The program's real path and when it last changed.
fn stamp(path: &Path) -> String {
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let changed = std::fs::metadata(&real)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    format!("{}@{changed}", real.display())
}

/// What a picker offers for an agent: its own default from the table, then
/// what it said, as mate models; the whole table if it said nothing.
fn offered(a: &Agent, said: Option<&[Offer]>) -> Vec<ModelView> {
    let view = |m: &Model| model_view(m.id.map(str::to_owned), m.label, m.hint);
    let Some(said) = said else {
        return a.models.iter().map(view).collect();
    };
    let mut seen = BTreeSet::new();
    let own: Vec<ModelView> = said
        .iter()
        .filter(|o| !(a.id == "claude" && o.id == "default"))
        .filter_map(|o| {
            let id = if a.id == "claude" {
                o.id.clone()
            } else {
                format!("{}/{}", a.id, o.id)
            };
            check_model(&id)
                .ok()
                .filter(|id| seen.insert(id.clone()))
                .map(|id| model_view(Some(id), &o.label, &o.hint))
        })
        .collect();
    std::iter::once(view(&a.models[0])).chain(own).collect()
}

fn model_view(id: Option<String>, label: &str, hint: &str) -> ModelView {
    let meters = id
        .as_deref()
        .and_then(|id| METERS.iter().find(|(m, ..)| *m == id));
    ModelView {
        id,
        label: label.into(),
        hint: hint.into(),
        speed: meters.map(|&(_, speed, _)| speed),
        intelligence: meters.map(|&(.., intelligence)| intelligence),
    }
}

// ---- asking ----------------------------------------------------------------

#[derive(Debug, thiserror::Error)]
#[error("provider requested a later retry")]
struct RetryAfter(i64);

#[derive(Debug, thiserror::Error)]
#[error("provider requires authentication")]
struct AuthenticationRequired;

fn retry_after(value: &Value) -> Option<i64> {
    let seconds = value.as_u64().or_else(|| value.as_str()?.parse().ok());
    if let Some(seconds) = seconds {
        return Some(i64::try_from(seconds.saturating_mul(1_000)).unwrap_or(i64::MAX));
    }
    let at = chrono::DateTime::parse_from_rfc2822(value.as_str()?).ok()?;
    Some(at.timestamp_millis().saturating_sub(now_ms()).max(0))
}

fn probe_command(
    program: &Path,
    args: &[&str],
    cwd: &Path,
    path_var: Option<&std::ffi::OsStr>,
) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    if let Some(path) = path_var {
        command.env("PATH", path);
    }
    command
}

/// Only provider-reported identity fields. These stay in memory and never
/// enter the catalog response, logs or the capability file.
async fn account(a: &Agent, command: &impl Fn(&[&str]) -> tokio::process::Command) -> Account {
    if a.id != "claude" {
        return Account::Unknown;
    }
    let Ok(mut p) = Lines::start(command(&["auth", "status"])) else {
        return Account::Unknown;
    };
    let Ok(status) = serde_json::from_str::<Value>(&p.rest().await) else {
        return Account::Unknown;
    };
    match status["loggedIn"].as_bool() {
        Some(false) => Account::Disconnected,
        Some(true) => Account::Connected(
            ["authMethod", "apiProvider", "email", "orgId"]
                .into_iter()
                .map(|field| text(&status[field]))
                .collect(),
        ),
        None => Account::Unknown,
    }
}

fn codex_account(status: &Value) -> Account {
    match (
        status.get("account"),
        status["requiresOpenaiAuth"].as_bool(),
    ) {
        (Some(Value::Null), Some(true)) => Account::Disconnected,
        (Some(a), _) if a.is_object() => Account::Connected(
            ["type", "email", "planType"]
                .into_iter()
                .map(|field| text(&a[field]))
                .collect(),
        ),
        _ => Account::Unknown,
    }
}

async fn ask(
    a: &Agent,
    cwd: &Path,
    command: &impl Fn(&[&str]) -> tokio::process::Command,
    lists_sessions: &mut Option<bool>,
    mut observe: impl FnMut(Account) -> bool,
) -> anyhow::Result<Asked> {
    let (models, source) = match a.ask {
        Ask::Command(tries, format) => {
            let mut listing = None;
            for args in tries {
                let out = command(args)
                    .stdin(std::process::Stdio::null())
                    .output()
                    .await?;
                if out.status.success() {
                    listing = Some(out.stdout);
                    break;
                }
            }
            let listing = listing.context("model list command failed")?;
            (parse(format, std::str::from_utf8(&listing)?)?, Source::Cli)
        }
        Ask::Claude => {
            let mut p = Lines::start(command(&[
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--safe-mode",
            ]))?;
            p.send(json!({"type": "control_request", "request_id": "ttyl", "request": {"subtype": "initialize"}}))
                .await?;
            let r = p
                .until(|v| v["type"] == "control_response" && v["response"]["request_id"] == "ttyl")
                .await?;
            (
                claude_models(&r["response"]["response"])?,
                Source::ClaudeInitialize,
            )
        }
        Ask::Codex => {
            let mut p = Lines::start(command(&["app-server"]))?;
            let info =
                json!({"name": "ttyl", "title": "ttyl", "version": env!("CARGO_PKG_VERSION")});
            p.call(1, "initialize", json!({"clientInfo": info})).await?;
            p.send(json!({"method": "initialized"})).await?;
            let before = codex_account(
                &p.call(2, "account/read", json!({}))
                    .await
                    .unwrap_or_default(),
            );
            // That read already reflects every update before it.
            p.account_changed = false;
            if !observe(before.clone()) || before == Account::Disconnected {
                bail!("Codex connection changed or is signed out");
            }
            let mut models = Vec::new();
            let mut cursor = Value::Null;
            let mut cursors = BTreeSet::new();
            loop {
                let page = p.call(3, "model/list", json!({"cursor": cursor})).await?;
                models.extend(codex_models(&page)?);
                cursor = page["nextCursor"].clone();
                if cursor.is_null() {
                    break;
                }
                let next = cursor.as_str().context("invalid Codex catalog cursor")?;
                if next.is_empty() || !cursors.insert(next.to_owned()) || cursors.len() >= 100 {
                    bail!("incomplete Codex catalog");
                }
            }
            let after = codex_account(
                &p.call(4, "account/read", json!({}))
                    .await
                    .unwrap_or_default(),
            );
            if before != after || p.account_changed {
                observe(after);
                bail!("Codex account changed during discovery");
            }
            (models, Source::CodexModelList)
        }
        Ask::Acp(args) => {
            let mut p = Lines::start(command(args))?;
            let init = p.call(1, "initialize", json!({
                "protocolVersion": 1,
                "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
                "clientInfo": {"name": "ttyl", "title": "ttyl", "version": env!("CARGO_PKG_VERSION")},
            })).await?;
            let caps = &init["agentCapabilities"]["sessionCapabilities"];
            *lists_sessions = Some(!caps["list"].is_null());
            if !caps["options"].is_null() {
                match p
                    .call(2, "session/options", json!({"cwd": cwd, "mcpServers": []}))
                    .await
                {
                    Ok(options) => {
                        if let Some(models) = acp_config_models(&options)? {
                            return Ok(Asked {
                                models,
                                source: Source::AcpOptions,
                            });
                        }
                    }
                    Err(e) if e.downcast_ref::<RpcError>().is_some_and(|e| e.0 == -32601) => {}
                    Err(e) => return Err(e),
                }
            }
            let new = p
                .call(3, "session/new", json!({"cwd": cwd, "mcpServers": []}))
                .await?;
            let models =
                acp_config_models(&new).and_then(|m| m.map_or_else(|| acp_models(&new), Ok));
            if !caps["close"].is_null() && new["sessionId"].is_string() {
                let _ = tokio::time::timeout(
                    Duration::from_secs(2),
                    p.call(4, "session/close", json!({"sessionId": new["sessionId"]})),
                )
                .await;
            }
            (models?, Source::AcpSession)
        }
    };
    Ok(Asked { models, source })
}

#[derive(Debug, thiserror::Error)]
#[error("RPC failed with code {0}")]
struct RpcError(i64);

/// A child speaking JSON lines on stdio. Dropped, its stdin closes and it
/// has [`LEAVE`] to end by itself, then is killed.
struct Lines {
    /// Taken only by `drop`.
    io: Option<Io>,
    account_changed: bool,
}

struct Io {
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    out: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
}

impl Drop for Lines {
    fn drop(&mut self) {
        let Some(Io {
            mut child,
            stdin,
            out,
        }) = self.io.take()
        else {
            return;
        };
        drop(stdin);
        // Without a runtime ttyld is quitting.
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        runtime.spawn(async move {
            // Still read: a closed pipe would end it early.
            let mut out = out.into_inner();
            let mut sink = tokio::io::sink();
            let ended = tokio::time::timeout(LEAVE, async {
                tokio::select! {
                    _ = tokio::io::copy(&mut out, &mut sink) => {}
                    _ = child.wait() => return,
                }
                let _ = child.wait().await;
            })
            .await;
            if ended.is_err() {
                let _ = child.kill().await;
            }
        });
    }
}

impl Lines {
    fn start(mut c: tokio::process::Command) -> anyhow::Result<Self> {
        let mut child = c.spawn().context("couldn't start it")?;
        let stdin = child.stdin.take().context("no stdin")?;
        let out = BufReader::new(child.stdout.take().context("no stdout")?).lines();
        Ok(Lines {
            io: Some(Io { child, stdin, out }),
            account_changed: false,
        })
    }

    fn io(&mut self) -> &mut Io {
        self.io.as_mut().expect("only drop takes it")
    }

    /// All it prints until it ends.
    async fn rest(&mut self) -> String {
        let mut all = String::new();
        while let Ok(Some(line)) = self.io().out.next_line().await {
            all.push_str(&line);
            all.push('\n');
        }
        all
    }

    async fn send(&mut self, v: Value) -> anyhow::Result<()> {
        let mut line = serde_json::to_vec(&v)?;
        line.push(b'\n');
        let stdin = &mut self.io().stdin;
        stdin.write_all(&line).await?;
        Ok(stdin.flush().await?)
    }

    /// The next line that is JSON and passes `want`; others are skipped.
    async fn until(&mut self, want: impl Fn(&Value) -> bool) -> anyhow::Result<Value> {
        while let Some(line) = self.io().out.next_line().await? {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                // Codex sends this reason once per start, for the account it
                // already had: its workspace routing is ready.
                if v["method"] == "account/updated"
                    && v["params"]["reason"] != "workspaceRoutingReady"
                {
                    self.account_changed = true;
                }
                if want(&v) {
                    return Ok(v);
                }
            }
        }
        bail!("it exited without answering")
    }

    /// A JSON-RPC 2.0 request and its result.
    async fn call(&mut self, id: u64, method: &str, params: Value) -> anyhow::Result<Value> {
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await?;
        let mut r = self.until(|v| v["id"] == id).await?;
        if let Some(e) = r.get("error") {
            let code = e["code"].as_i64().unwrap_or_default();
            if code == -32000 && method.starts_with("session/") {
                return Err(AuthenticationRequired.into());
            }
            if code == 429 || e["data"]["status"].as_u64() == Some(429) {
                let data = &e["data"];
                if let Some(ms) = retry_after(&data["retryAfter"])
                    .or_else(|| retry_after(&data["headers"]["retry-after"]))
                {
                    return Err(RetryAfter(ms).into());
                }
            }
            return Err(RpcError(code).into());
        }
        Ok(r["result"].take())
    }
}

// ---- reading the answers ----------------------------------------------------

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().trim().to_owned()
}

fn offer(id: String, label: String, hint: String) -> Option<Offer> {
    (!id.is_empty()).then(|| Offer {
        label: if label.is_empty() { id.clone() } else { label },
        id,
        hint,
    })
}

fn row(id: String, label: String, hint: String) -> anyhow::Result<Offer> {
    offer(id, label, hint).context("missing model id")
}

fn parse(format: Format, out: &str) -> anyhow::Result<Vec<Offer>> {
    match format {
        Format::Tabbed => {
            let mut models = Vec::new();
            for line in out.lines().filter(|l| !l.trim().is_empty()) {
                let (id, name) = line.split_once('\t').context("unknown model list format")?;
                if models.is_empty()
                    && id.eq_ignore_ascii_case("id")
                    && name.eq_ignore_ascii_case("name")
                {
                    continue;
                }
                models.push(row(id.trim().into(), name.trim().into(), String::new())?);
            }
            if models.is_empty() {
                bail!("empty tabular output has no catalog marker");
            }
            Ok(models)
        }
        Format::GeminiJson => serde_json::from_str::<Vec<Value>>(out.trim())?
            .iter()
            .map(|m| {
                row(
                    model_id(m, "modelId"),
                    text(&m["displayName"]),
                    text(&m["description"]),
                )
            })
            .collect(),
        Format::OpenCode => {
            let mut models: Vec<Offer> = vec![];
            let mut details = String::new();
            for line in out.lines().filter(|l| !l.trim().is_empty()) {
                if !details.is_empty() || line.starts_with('{') {
                    details.push_str(line);
                    if line == "}" {
                        let name = text(&serde_json::from_str::<Value>(&details)?["name"]);
                        let model = models.last_mut().context("missing OpenCode model id")?;
                        if !name.is_empty() {
                            model.label = name;
                        }
                        details.clear();
                    }
                } else {
                    let id = line.trim();
                    let (provider, _) = id.split_once('/').context("missing OpenCode provider")?;
                    check_model(&format!("opencode/{id}")).map_err(anyhow::Error::msg)?;
                    models.push(row(id.into(), String::new(), provider.into())?);
                }
            }
            if !details.is_empty() || models.is_empty() {
                bail!("incomplete OpenCode listing");
            }
            Ok(models)
        }
    }
}

fn model_id(v: &Value, preferred: &str) -> String {
    let id = text(&v[preferred]);
    if id.is_empty() {
        text(&v["id"])
    } else {
        id
    }
}

fn model_array<'a>(v: &'a Value, field: &str) -> anyhow::Result<&'a [Value]> {
    v[field]
        .as_array()
        .map(Vec::as_slice)
        .with_context(|| format!("missing {field} list"))
}

fn claude_models(r: &Value) -> anyhow::Result<Vec<Offer>> {
    model_array(r, "models")?
        .iter()
        .map(|m| {
            row(
                text(&m["value"]),
                text(&m["displayName"]),
                text(&m["description"]),
            )
        })
        .collect()
}

fn codex_models(r: &Value) -> anyhow::Result<Vec<Offer>> {
    model_array(r, "data")?
        .iter()
        .map(|m| {
            row(
                model_id(m, "model"),
                text(&m["displayName"]),
                text(&m["description"]),
            )
        })
        .collect()
}

fn acp_models(r: &Value) -> anyhow::Result<Vec<Offer>> {
    model_array(&r["models"], "availableModels")?
        .iter()
        .map(|m| {
            row(
                text(&m["modelId"]),
                text(&m["name"]),
                text(&m["description"]),
            )
        })
        .collect()
}

fn acp_config_models(r: &Value) -> anyhow::Result<Option<Vec<Offer>>> {
    if r["configOptions"].is_null() {
        return Ok(None);
    }
    let options = model_array(r, "configOptions")?;
    let Some(model) = options
        .iter()
        .find(|o| o["category"] == "model" && o["type"] == "select")
    else {
        return Ok(None);
    };
    let mut models = Vec::new();
    for option in model_array(model, "options")? {
        let options: &[Value] = if option.get("group").is_some() {
            model_array(option, "options")?
        } else {
            std::slice::from_ref(option)
        };
        for o in options {
            models.push(row(
                text(&o["value"]),
                text(&o["name"]),
                text(&o["description"]),
            )?);
        }
    }
    Ok(Some(models))
}

#[cfg(test)]
mod tests;
