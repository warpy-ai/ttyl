//! The coding agents a mate can run on, and the models each offers. This
//! table is ttyl's one catalog: the app and the phone read it at
//! `GET /v1/agents`. A mate's model names its agent: `opus` runs on Claude
//! Code, `codex` on Codex's default model, `codex/gpt-5.5` on that Codex
//! model, `gemini` on Gemini CLI. The worker starts each agent through its
//! own protocol (channel/src/agents.ts; keep the ids and commands in step).
//!
//! An installed agent that can say which models it offers is asked (see
//! [`Ask`]), in the background, when it has no answer on file, when its
//! program changed, or once a day. The answers live in memory and in
//! `agent-models.json` in ttyld's data folder. An agent that can't answer
//! offers the table's models. `TTYL_AGENT_MODELS=off` asks none: each
//! ask starts the real agent, which registers the folder it ran in
//! within its own home, so tests and throwaway ttylds turn it off.
//!
//! Whether an ACP agent lists its sessions, for the import's scan, is kept
//! with its answer ([`Catalog::listers`]). An ask over ACP learns it from
//! the agent's `initialize`, and so does the scan's helper, which runs
//! with asks off too. `TTYL_SCAN_SKIP` names agents (comma-separated ids)
//! the scan never starts, so a throwaway ttyld leaves the owner's OpenCode
//! alone: OpenCode rotates its logs, deleting older ones, whenever it
//! starts.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, bail, Context as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use ttyl_api::api::{AgentView, ModelView};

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

/// How the import's scan finds an agent's sessions
/// (docs/PROJECTS-PHASE-5.md, 5.1 and 5.2).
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
    /// A command that prints the models and exits.
    Command(&'static [&'static str], Format),
    /// The Agent Client Protocol server these arguments start:
    /// `session/new` reports the models.
    Acp(&'static [&'static str]),
}

/// What an [`Ask::Command`] prints.
#[derive(Clone, Copy)]
pub enum Format {
    /// `opencode models --verbose`: each `provider/model` line, then its
    /// details as JSON.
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
        ask: Ask::Command(&["models"], Format::Tabbed),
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
        ask: Ask::Command(&["models", "-o", "json"], Format::GeminiJson),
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
        ask: Ask::Command(&["models", "--verbose"], Format::OpenCode),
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

/// How long an answer stands before the agent is asked again.
const FRESH_MS: i64 = 24 * 60 * 60 * 1000;
/// How long one agent may take to answer.
const ASK_TIMEOUT: Duration = Duration::from_secs(20);

/// A model as an agent named it, in its own terms (`gpt-5.5`, not
/// `codex/gpt-5.5`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Offer {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub hint: String,
}

/// What an agent said when last asked.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Answer {
    /// The program asked and when it last changed: another means ask again.
    stamp: String,
    /// When (Unix ms).
    at: i64,
    /// Empty when it couldn't answer.
    #[serde(default)]
    models: Vec<Offer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    /// Whether this program's ACP `initialize` offers `session/list`: from
    /// an ask over ACP, or from the scan's helper, which also answers when
    /// asks are off. `None` until one of them starts it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lists_sessions: Option<bool>,
}

/// What an ask got: the models, and whether the agent lists its sessions
/// when the ask ran its ACP `initialize`.
struct Asked {
    models: Vec<Offer>,
    lists_sessions: Option<bool>,
}

#[derive(Default)]
struct State {
    answers: BTreeMap<String, Answer>,
    asking: bool,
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
        let answers = std::fs::read(&file)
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
                answers,
                asking: false,
            }),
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
                    find(a.command, &self.dirs)
                };
                (a, path)
            })
            .collect()
    }

    /// Every agent, whether this Mac has it, and the models it offers.
    pub fn list(&self) -> Vec<AgentView> {
        let installed = self.installed();
        let state = self.lock();
        installed
            .into_iter()
            .map(|(a, path)| {
                let said = path
                    .is_some()
                    .then(|| state.answers.get(a.id))
                    .flatten()
                    .map_or(&[][..], |x| &x.models[..]);
                AgentView {
                    id: a.id.into(),
                    label: a.label.into(),
                    maker: a.maker.into(),
                    installed: path.is_some(),
                    effort: a.effort,
                    models: offered(a, said),
                    keeps_history: a.keeps_history,
                    router: a.router,
                }
            })
            .collect()
    }

    /// Asks, in the background, each installed agent whose answer is
    /// missing, a day old, or from another version of it. One round at a
    /// time; a call during one does nothing.
    pub fn refresh(self: &Arc<Self>) {
        if !self.ask {
            return;
        }
        let now = now_ms();
        let stale: Vec<(&'static Agent, PathBuf, String)> = {
            let mut state = self.lock();
            if state.asking {
                return;
            }
            let stale: Vec<_> = self
                .installed()
                .into_iter()
                .filter_map(|(a, path)| {
                    let path = path?;
                    let stamp = stamp(&path);
                    let fresh = state
                        .answers
                        .get(a.id)
                        .is_some_and(|x| x.stamp == stamp && now - x.at < FRESH_MS);
                    (!fresh).then_some((a, path, stamp))
                })
                .collect();
            if stale.is_empty() {
                return;
            }
            state.asking = true;
            stale
        };
        let me = Arc::clone(self);
        tokio::spawn(async move {
            let _ = std::fs::create_dir_all(&me.cwd);
            let path_var = std::env::join_paths(&me.dirs).ok();
            let asks = stale.iter().map(|(a, program, _)| {
                let (cwd, path_var) = (&me.cwd, path_var.as_deref());
                async move {
                    match tokio::time::timeout(ASK_TIMEOUT, ask(a, program, cwd, path_var)).await {
                        Ok(r) => r,
                        Err(_) => Err(anyhow!("no answer in {}s", ASK_TIMEOUT.as_secs())),
                    }
                }
            });
            let results = futures_util::future::join_all(asks).await;
            let mut state = me.lock();
            for ((a, _, stamp), result) in stale.iter().zip(results) {
                let at = now_ms();
                let before = state.answers.remove(a.id).unwrap_or_default();
                // What the same version said before stands where this ask
                // says nothing.
                let same = before.stamp == *stamp;
                let (models, lists_sessions, error) = match result {
                    Ok(asked) if !asked.models.is_empty() => {
                        tracing::info!("{} offers {} models", a.id, asked.models.len());
                        (asked.models, asked.lists_sessions, None)
                    }
                    other => {
                        let (lists, e) = match other {
                            Ok(asked) => (asked.lists_sessions, "no models".into()),
                            Err(e) => (None, format!("{e:#}")),
                        };
                        tracing::info!("couldn't ask {} for its models: {e}", a.id);
                        let models = if same { before.models } else { vec![] };
                        (models, lists, Some(e))
                    }
                };
                let answer = Answer {
                    stamp: stamp.clone(),
                    at,
                    models,
                    error,
                    lists_sessions: lists_sessions.or(before.lists_sessions.filter(|_| same)),
                };
                state.answers.insert(a.id.into(), answer);
            }
            state.asking = false;
            save(&me.file, &state.answers);
        });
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
                    .answers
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
        let mut state = self.lock();
        let answer = state.answers.entry(id.into()).or_default();
        if answer.stamp != stamp {
            *answer = Answer {
                stamp: stamp.into(),
                ..Default::default()
            };
        }
        if answer.lists_sessions != Some(lists) {
            answer.lists_sessions = Some(lists);
            save(&self.file, &state.answers);
        }
    }
}

/// Writes the answers to `agent-models.json`.
fn save(file: &Path, answers: &BTreeMap<String, Answer>) {
    if let Ok(s) = serde_json::to_string_pretty(answers) {
        let _ = crate::util::write_private(file, &s);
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
fn offered(a: &Agent, said: &[Offer]) -> Vec<ModelView> {
    let view = |m: &Model| model_view(m.id.map(str::to_owned), m.label, m.hint);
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
                .map(|id| model_view(Some(id), &o.label, &o.hint))
        })
        .collect();
    if own.is_empty() {
        return a.models.iter().map(view).collect();
    }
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

async fn ask(
    a: &Agent,
    program: &Path,
    cwd: &Path,
    path_var: Option<&std::ffi::OsStr>,
) -> anyhow::Result<Asked> {
    let command = |args: &[&str]| {
        let mut c = tokio::process::Command::new(program);
        c.args(args)
            .current_dir(cwd)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        if let Some(p) = path_var {
            c.env("PATH", p);
        }
        c
    };
    let (models, lists_sessions) = match a.ask {
        Ask::Command(args, format) => {
            let mut c = command(args);
            c.stdin(std::process::Stdio::null());
            let out = c.output().await.context("couldn't run it")?;
            if !out.status.success() {
                bail!("it exited with {}", out.status);
            }
            (parse(format, &String::from_utf8_lossy(&out.stdout)), None)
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
            let r = p.until(|v| v["type"] == "control_response").await?;
            (claude_models(&r["response"]["response"]), None)
        }
        Ask::Codex => {
            let mut p = Lines::start(command(&["app-server"]))?;
            let info =
                json!({"name": "ttyl", "title": "ttyl", "version": env!("CARGO_PKG_VERSION")});
            p.send(json!({"id": 1, "method": "initialize", "params": {"clientInfo": info}}))
                .await?;
            p.until(|v| v["id"] == 1).await?;
            p.send(json!({"method": "initialized"})).await?;
            p.send(json!({"id": 2, "method": "model/list", "params": {}}))
                .await?;
            let r = p.until(|v| v["id"] == 2).await?;
            (codex_models(&r["result"]), None)
        }
        Ask::Acp(args) => {
            let mut p = Lines::start(command(args))?;
            let init = p
                .call(1, "initialize", json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
                    "clientInfo": {"name": "ttyl", "title": "ttyl", "version": env!("CARGO_PKG_VERSION")},
                }))
                .await?;
            let new = p
                .call(2, "session/new", json!({"cwd": cwd, "mcpServers": []}))
                .await?;
            let caps = &init["agentCapabilities"]["sessionCapabilities"];
            // Agents that can close a session drop the one just opened.
            if !caps["close"].is_null() {
                let id = new["sessionId"].clone();
                let _ = p.call(3, "session/close", json!({"sessionId": id})).await;
            }
            (acp_models(&new), Some(!caps["list"].is_null()))
        }
    };
    Ok(Asked {
        models,
        lists_sessions,
    })
}

/// A child speaking JSON lines on stdio; killed when dropped.
struct Lines {
    _child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    out: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
}

impl Lines {
    fn start(mut c: tokio::process::Command) -> anyhow::Result<Self> {
        let mut child = c.spawn().context("couldn't start it")?;
        let stdin = child.stdin.take().context("no stdin")?;
        let out = BufReader::new(child.stdout.take().context("no stdout")?).lines();
        Ok(Lines {
            _child: child,
            stdin,
            out,
        })
    }

    async fn send(&mut self, v: Value) -> anyhow::Result<()> {
        let mut line = serde_json::to_vec(&v)?;
        line.push(b'\n');
        self.stdin.write_all(&line).await?;
        Ok(self.stdin.flush().await?)
    }

    /// The next line that is JSON and passes `want`; others are skipped.
    async fn until(&mut self, want: impl Fn(&Value) -> bool) -> anyhow::Result<Value> {
        while let Some(line) = self.out.next_line().await? {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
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
            bail!("{method}: {}", e["message"].as_str().unwrap_or("failed"));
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

fn parse(format: Format, out: &str) -> Vec<Offer> {
    match format {
        Format::Tabbed => out
            .lines()
            .filter_map(|l| l.split_once('\t'))
            .filter_map(|(id, name)| offer(id.trim().into(), name.trim().into(), String::new()))
            .collect(),
        Format::GeminiJson => serde_json::from_str::<Vec<Value>>(out.trim())
            .unwrap_or_default()
            .iter()
            .filter_map(|m| {
                let id = text(&m["modelId"]);
                let id = if id.is_empty() { text(&m["id"]) } else { id };
                offer(id, text(&m["displayName"]), text(&m["description"]))
            })
            .collect(),
        Format::OpenCode => {
            // Each id on a line of its own, then its details as indented JSON.
            let mut models: Vec<Offer> = vec![];
            let mut json = String::new();
            for line in out.lines() {
                if !json.is_empty() || line.starts_with('{') {
                    json.push_str(line);
                    if line == "}" {
                        let name = serde_json::from_str::<Value>(&json)
                            .map(|v| text(&v["name"]))
                            .unwrap_or_default();
                        if let Some(m) = models.last_mut().filter(|_| !name.is_empty()) {
                            m.label = name;
                        }
                        json.clear();
                    }
                } else if !line.trim().is_empty() && !line.starts_with(char::is_whitespace) {
                    let id = line.trim();
                    let provider = id.split_once('/').map_or("", |(p, _)| p);
                    models.extend(offer(id.into(), String::new(), provider.into()));
                }
            }
            models
        }
    }
}

/// `initialize`'s `models`: `[{value, displayName, description}]`.
fn claude_models(r: &Value) -> Vec<Offer> {
    r["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            offer(
                text(&m["value"]),
                text(&m["displayName"]),
                text(&m["description"]),
            )
        })
        .collect()
}

/// `model/list`: `{data: [{model, displayName, description}]}`.
fn codex_models(r: &Value) -> Vec<Offer> {
    r["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let id = text(&m["model"]);
            let id = if id.is_empty() { text(&m["id"]) } else { id };
            offer(id, text(&m["displayName"]), text(&m["description"]))
        })
        .collect()
}

/// `session/new`'s `models.availableModels`: `[{modelId, name, description}]`.
fn acp_models(r: &Value) -> Vec<Offer> {
    r["models"]["availableModels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            offer(
                text(&m["modelId"]),
                text(&m["name"]),
                text(&m["description"]),
            )
        })
        .collect()
}

#[cfg(test)]
mod tests;
