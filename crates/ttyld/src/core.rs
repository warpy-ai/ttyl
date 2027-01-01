//! The heart of ttyld: the mate registry, message store, routing,
//! approvals and status. Everything goes through [`Core`], which owns the
//! database and the live state behind one mutex and publishes changes on a
//! broadcast channel for `/v1/stream`.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine as _;
use rusqlite::{params, Connection, OptionalExtension};
use tokio::sync::{broadcast, mpsc};
use ttyl_api::api::{
    ApprovalView, ArchivedMate, ArtifactKind, ArtifactRef, AttachIn, Attachment, AttachmentKind,
    CreateMate, Delivery, FileRef, MateView, MessageView, PatchMate, PermissionMode, QueuedMessage,
    Rating, Role, RouteDecision, RouteRule, RouteView, SearchSource, SearchStatus, SearchView,
    SendMessage, SendResult, SessionState, Steer, StreamEvent, TalkKind, Tone, WindowState,
    EFFORT_LEVELS,
};
use ttyl_api::channel::{Behavior, ChannelFrame, DaemonFrame, EventKind, EventMeta};
use ttyl_api::{sanitize_emoji, validate_name, ChannelState, Status};

use crate::engine::{Engine, LaunchSpec};
use crate::status::{self, Derived, Facts};
use crate::util::{new_id, new_secret, now_ms, secrets_match, write_private};

/// A freed number stays reserved this long so `⌘3` doesn't land on a stranger.
pub const NUMBER_RESERVE_MS: i64 = 10 * 60_000;
/// Archived mates can be reopened for this long.
pub const REOPEN_WINDOW_MS: i64 = 30 * 24 * 3_600_000;
/// Largest file a mate may send.
pub const MAX_FILE_BYTES: usize = 25 * 1024 * 1024;
/// The longest spoken version of a reply a mate can attach.
pub const MAX_SPEAK_CHARS: usize = 600;
/// Sources kept per web search.
pub const MAX_SEARCH_SOURCES: usize = 12;
/// `notify` from one mate: at least this far apart, and at most this many
/// in an hour.
pub const NOTIFY_MIN_GAP_MS: i64 = 2 * 60_000;
pub const NOTIFY_PER_HOUR: usize = 6;

const DEFAULT_PERSONA: &str = include_str!("../../../profiles/default/CLAUDE.md");
const CODE_PERSONA: &str = include_str!("../../../profiles/code/CLAUDE.md");
const CODE_SETTINGS: &str = include_str!("../../../profiles/code/.claude/settings.json");

pub const NUDGE_TEXT: &str = "You've been quiet for 10 minutes. If you're stuck, say so; \
if you're working, update your status.";

/// How long a stalled mate gets after its nudge before ttyld restarts its
/// session (once), or, if it stalled again after that, marks it `error`.
pub const STALL_RECOVER_AFTER_MS: i64 = 2 * 60_000;

/// Why a mate is dead when its worker exited on its own (see `tick`).
pub const SESSION_ENDED: &str = "session ended unexpectedly";

/// Why a mate that stalled again after its automatic restart is in `error`.
pub const STALLED_AGAIN: &str = "stalled again after an automatic restart";

#[derive(Debug, Clone)]
pub struct Config {
    /// ttyld's own files: database, env files, sent files.
    pub data_dir: PathBuf,
    /// Where profile folders live (`~/ttyl/profiles`).
    pub profiles_dir: PathBuf,
    /// Project and mate memory (`~/ttyl/memory`, core/memory.rs).
    pub memory_dir: PathBuf,
    /// The command and arguments that start `ttyl-channel`.
    pub channel_command: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    BadRequest(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    ModelAccess(String),
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl From<rusqlite::Error> for CoreError {
    fn from(e: rusqlite::Error) -> Self {
        CoreError::Internal(e.into())
    }
}

impl From<std::io::Error> for CoreError {
    fn from(e: std::io::Error) -> Self {
        CoreError::Internal(e.into())
    }
}

pub type Result<T, E = CoreError> = std::result::Result<T, E>;

#[derive(Debug, Clone)]
struct Record {
    id: String,
    number: u32,
    name: Option<String>,
    profile: String,
    slot: u32,
    secret: String,
    window: Option<WindowState>,
    suggested_name: Option<String>,
    suggested_once: bool,
    created_at: i64,
    workspace: u32,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: PermissionMode,
    /// For a helper: the mate that started it.
    parent: Option<String>,
    /// Its `parent` is the mate it works beside (core/second.rs), not one it
    /// helps.
    second: bool,
    /// For a helper: the Claude Code agent it runs as (a plugin's agent).
    agent_type: Option<String>,
    /// It can be invited into any workspace (core/roster.rs).
    global: bool,
    /// The workspaces it is invited into, besides its own.
    invited: BTreeSet<u32>,
    /// What it covers, as the owner put it; `None` for its default
    /// (core/roster.rs).
    role: Option<String>,
    /// Who last set its model, effort or mode (core/steer.rs).
    steer: Steer,
}

struct Live {
    rec: Record,
    /// Held for a daily budget (core/budget.rs): new messages wait until the
    /// owner resumes it or the day ends: the day it was held, and the card
    /// that says so. Then the day the owner said to carry on.
    budget_paused: Option<(i64, Option<String>)>,
    budget_resumed_day: Option<i64>,
    started_at: i64,
    session_dead: Option<String>,
    ever_connected: bool,
    disconnected_since: Option<i64>,
    api_error: Option<String>,
    reported: Option<(ChannelState, i64)>,
    reported_note: Option<String>,
    reported_emoji: Option<String>,
    last_user_msg_at: Option<i64>,
    last_activity_at: i64,
    channel: Option<(u64, mpsc::UnboundedSender<DaemonFrame>)>,
    derived: Derived,
    status_since: i64,
    /// When the watchdog nudged it for being stalled; any sign of life
    /// clears it.
    nudged_at: Option<i64>,
    /// Automatic restarts for stalling since it last answered; carried
    /// over the restart, so a mate that stalls again goes to `error`.
    stall_recoveries: u8,
    /// The tool call its worker says it's running (`busy` beats).
    busy: Option<status::Busy>,
    closing: bool,
    /// When this mate's recent `notify` calls were accepted (Unix ms).
    notified: Vec<i64>,
    /// The workspace context this session has been sent.
    sent_context: Option<String>,
    /// Web searches this session ran: the tool call's id to its message.
    searches: HashMap<String, String>,
    /// Owner messages the SDK worker holds behind its running turn, in
    /// order, from its last `queue` frame.
    waiting: Vec<String>,
    /// Slash commands the session reported it can run.
    commands: Vec<String>,
    /// The mode the agent reported it runs in (`ModeApplied`).
    reported_mode: Option<ttyl_api::api::PermissionMode>,
    /// The model id its session reported at init (`ModelApplied`).
    reported_model: Option<String>,
    /// Subagents its turns started, oldest first (core/agents.rs).
    subagents: Vec<ttyl_api::api::SubagentDetail>,
    /// Commands its agent left running in the background when a turn
    /// ended, from the worker (core/background.rs).
    background: Vec<ttyl_api::channel::BackgroundCommand>,
    /// The ids of the commands the box last said it waits on. Kept across
    /// a reconnect, so the list the worker sends again adds no line.
    background_shown: Vec<String>,
    /// Its running turn and the last few finished ones (core/activity.rs).
    turns: Vec<ttyl_api::api::TurnView>,
    /// A turn ended since its artifacts folder was last published
    /// (core/artifacts.rs).
    turn_ended: Option<artifacts::EndedTurn>,
    /// Bytes of the draft clients last got whole (core/activity.rs).
    draft_whole: usize,
    /// Steps of its claim not yet written down, and when the last write
    /// was (core/crew_progress.rs): a streaming turn sends a frame every
    /// 120 ms, and the rollup is for a reader minutes later.
    progress: crew_progress::Pending,
    /// Inbox state (core/attention.rs).
    inbox: attention::Inbox,
    /// Since when its session has been stopped for being idle (core/sleep.rs).
    asleep: Option<i64>,
    /// Asleep with a message due and no room to wake (core/cap.rs): since
    /// when, and why.
    held: Option<(i64, String)>,
    /// Its current session's wrap-up, while it waits for the mate's answer
    /// (core/wrap_up.rs).
    wrap_up: Option<wrap_up::WrapUp>,
    /// Its session is being started (worktrees, then the engine), so the
    /// watchdog doesn't take the engine's silence for a dead session.
    starting: bool,
    /// How long its last session took to come up (core/stats.rs).
    timing: stats::Timing,
    /// Its prompt cache's clock and compactions (core/compact.rs).
    cache: compact::Cache,
    /// The Captain gave it a new model (core/bounds.rs): the agent its
    /// session still runs on. What waits for it is held until the tick
    /// restarts it there, once it isn't mid-turn.
    model_access_held: bool,
    /// Its agent needs the owner to sign in (`Core::settle_sign_ins`).
    signed_out: bool,
    dispatched_model: Option<(String, u64)>,
    model_due: Option<&'static crate::agents::Agent>,
}

impl Live {
    fn new(rec: Record, now: i64) -> Self {
        Live {
            budget_paused: None,
            budget_resumed_day: None,
            rec,
            started_at: now,
            session_dead: None,
            ever_connected: false,
            disconnected_since: None,
            api_error: None,
            reported: None,
            reported_note: None,
            reported_emoji: None,
            last_user_msg_at: None,
            last_activity_at: now,
            channel: None,
            derived: Derived {
                status: Status::Running,
                note: Some("starting".into()),
                emoji: None,
            },
            status_since: now,
            nudged_at: None,
            stall_recoveries: 0,
            busy: None,
            searches: HashMap::new(),
            waiting: Vec::new(),
            commands: Vec::new(),
            reported_mode: None,
            reported_model: None,
            subagents: Vec::new(),
            background: Vec::new(),
            background_shown: Vec::new(),
            turns: Vec::new(),
            turn_ended: None,
            draft_whole: 0,
            progress: crew_progress::Pending::default(),
            inbox: attention::Inbox::default(),
            asleep: None,
            held: None,
            wrap_up: None,
            starting: false,
            timing: stats::Timing::default(),
            cache: compact::Cache::default(),
            model_access_held: false,
            signed_out: false,
            dispatched_model: None,
            model_due: None,
            closing: false,
            notified: Vec::new(),
            sent_context: None,
        }
    }

    fn label(&self) -> String {
        match &self.rec.name {
            Some(n) => format!("#{} {}", self.rec.number, n),
            None => format!("#{}", self.rec.number),
        }
    }

    /// Tells the worker its claim is gone so it stops `git push` at once.
    fn claim_lost(&self, epoch: Option<i64>) {
        self.send(DaemonFrame::ClaimLost { epoch });
    }

    fn send(&self, frame: DaemonFrame) -> bool {
        match &self.channel {
            Some((_, tx)) => tx.send(frame).is_ok(),
            None => false,
        }
    }
}

struct Inner {
    db: Connection,
    /// Each open mate's footprint in bytes at the last sample, and when that
    /// was (core/mem_caps.rs).
    footprints: HashMap<String, u64>,
    sampled_at: i64,
    live: HashMap<String, Live>,
    next_conn: u64,
    seq: i64,
    /// Workspaces currently held for exceeding their daily budget:
    /// `workspace -> (utc_day, router_card_id)` (core/budget.rs).
    budget_ws_paused: HashMap<u32, (i64, Option<String>)>,
    /// Workspaces whose owner said to carry on past their daily budget, by
    /// the day (core/budget.rs).
    budget_resumed: HashMap<u32, i64>,
    /// Projects whose deciding routes are being decided (core/router.rs).
    routing: HashSet<u32>,
    router_model_resuming: HashSet<u32>,
    /// Workspaces whose feed batch is with the model (core/crew_feed_model.rs).
    feed_scoring: HashSet<u32>,
    delegating: HashMap<String, crew_delegate::Batch>,
    /// Workspaces whose finished run is with the judge (core/crew_run_scores.rs).
    run_scoring: HashSet<u32>,
    /// Workspaces the Captain looks at by itself right now (core/captain.rs).
    captain_out: HashSet<u32>,
    /// Grouped merge cards still being processed by this daemon.
    active_set_merges: HashSet<String>,
    /// The heavy builds running now, machine-wide (core/builds.rs).
    builds: builds::Builds,
    /// ttyld's data dir, where crew maps live (core/crew.rs).
    data_dir: PathBuf,
    /// Talks between mates in flight and just ended (core/live_talks.rs).
    talking: Vec<ttyl_api::api::LiveTalk>,
    /// The router's consults in flight, by talk id, each with what stops it
    /// (core/router_chat.rs, K2).
    consult_stops: HashMap<String, router_chat::ConsultStop>,
}

pub struct Core {
    inner: Mutex<Inner>,
    /// Signalled with `inner` when a session start finishes.
    started: std::sync::Condvar,
    events: broadcast::Sender<StreamEvent>,
    engine: Arc<dyn Engine>,
    cfg: Config,
    hub_url: Mutex<String>,
    integrations: std::sync::OnceLock<Arc<crate::integrations::Integrations>>,
    github: std::sync::OnceLock<Arc<crate::github::Github>>,
    secrets: std::sync::OnceLock<Arc<dyn crate::secrets::SecretStore>>,
    journal: std::sync::OnceLock<Arc<crate::stream::Journal>>,
    remote: std::sync::OnceLock<Arc<crate::remote::Remote>>,
    /// The peers, when this ttyld is a hub (federation.rs).
    hosts: std::sync::OnceLock<Arc<crate::federation::Hosts>>,
    /// Itself, for work that needs an `Arc` (closing a mate) from `&self`.
    me: std::sync::OnceLock<std::sync::Weak<Core>>,
    /// Plan usage as the sessions last reported it (core/usage.rs).
    usage: Mutex<HashMap<String, ttyl_api::api::UsageWindow>>,
    /// How long recent sessions took to be ready (core/stats.rs).
    wakes: Mutex<std::collections::VecDeque<stats::Wake>>,
    /// The agents' sign-in checks for `GET /v1/host`, and when they ran
    /// (core/host.rs).
    host_agents: Mutex<Option<(std::time::Instant, Vec<ttyl_setup::AgentCheck>)>>,
    review_ci_polling: std::sync::atomic::AtomicBool,
    /// Session terminals (shells, runs, nvim) by id.
    pub terms: crate::terms::Terms,
    /// What mates' running commands print (step_output.rs).
    pub step_outputs: crate::step_output::StepOutputs,
    /// Each artifacts-folder file's size and mtime when last looked at
    /// (core/artifacts.rs).
    artifact_files: Mutex<HashMap<PathBuf, (u64, std::time::SystemTime)>>,
    /// Tool calls that may be writing an artifact, by mate and call id
    /// (core/artifact_drafts.rs).
    artifact_drafts: Mutex<HashMap<(String, String), artifact_drafts::Draft>>,
    /// Git snapshots at each turn's start and end (core/turn_changes.rs, #840).
    turn_changes: turn_changes::Shared,
    captain_coding_start: Mutex<HashMap<u32, Arc<Mutex<()>>>>,
    /// The coding agents and their models (agents.rs).
    agents: Arc<crate::agents::Catalog>,
    /// Free places for quick calls (core/quick.rs).
    quick_slots: tokio::sync::Semaphore,
    /// The run going on each prototype (core/prototypes.rs), by its id.
    drawings: prototypes::Drawings,
    /// Quick-call workers started ahead for the router (core/quick.rs).
    warm: quick::Warm,
    /// How long the router waits for its answer (core/router.rs), in ms.
    router_deadline_ms: std::sync::atomic::AtomicU64,
    /// Held by the import that is running (core/import.rs): one at a time.
    importing: tokio::sync::Mutex<()>,
    /// Held while placing a hub workspace (core/placed.rs): one at a time.
    placing: tokio::sync::Mutex<()>,
    /// Optional test override for Claude Code's config directory (`~/.claude`).
    claude_home_override: Mutex<Option<PathBuf>>,
    /// The ACP agents' lists that scans share while they come in
    /// (core/scan.rs).
    scan_round: Mutex<Option<scan::Round>>,
    /// Each workspace's shared browser (browser.rs).
    browsers: crate::browser::Browsers,
    /// Recent idempotent send/upload responses, keyed by caller scope + kind + key.
    idempotency: Mutex<Idempotency>,
    /// Each workspace's call (core/call.rs).
    calls: call::Calls,
    /// The memory reading a test put in place of the machine's (core/cap.rs).
    #[cfg(test)]
    simulated_memory: Mutex<Option<crate::host::Memory>>,
}

const MAX_IDEMPOTENCY_KEY_BYTES: usize = 128;
const IDEMPOTENCY_TTL: Duration = Duration::from_secs(10 * 60);
const IDEMPOTENCY_CAP: usize = 1024;

#[derive(Clone)]
enum IdemValue {
    Send(Box<SendResult>),
    Upload(Attachment),
}

#[derive(Default)]
struct Idempotency {
    entries: HashMap<(String, &'static str, String), (Instant, IdemValue)>,
}

impl Idempotency {
    fn validate(key: &str) -> Result<&str> {
        if key.is_empty() || key.len() > MAX_IDEMPOTENCY_KEY_BYTES {
            return Err(CoreError::BadRequest(format!(
                "idempotency_key must be 1..={MAX_IDEMPOTENCY_KEY_BYTES} bytes"
            )));
        }
        Ok(key)
    }

    fn prune(&mut self, now: Instant) {
        self.entries
            .retain(|_, (at, _)| now.saturating_duration_since(*at) < IDEMPOTENCY_TTL);
    }

    fn get(
        &mut self,
        scope: &str,
        kind: &'static str,
        key: &str,
        now: Instant,
    ) -> Option<IdemValue> {
        self.prune(now);
        self.entries
            .get(&(scope.to_owned(), kind, key.to_owned()))
            .map(|(_, v)| v.clone())
    }

    fn put(&mut self, scope: &str, kind: &'static str, key: &str, value: IdemValue, now: Instant) {
        self.prune(now);
        if self.entries.len() >= IDEMPOTENCY_CAP {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.entries
            .insert((scope.to_owned(), kind, key.to_owned()), (now, value));
    }
}

impl Core {
    pub fn new(cfg: Config, engine: Arc<dyn Engine>, db: Connection) -> Result<Arc<Self>> {
        // A test never asks the agents installed on this machine: they are
        // the owner's, and finding one is a new connection midway through.
        // Those about asking bring their own (`new_with_agents`).
        let ask = !cfg!(test) && std::env::var_os("TTYL_AGENT_MODELS").is_none_or(|v| v != "off");
        let agents = crate::agents::Catalog::new(
            &cfg.data_dir,
            crate::agents::search_dirs(&crate::paths::home()),
            std::env::var("TTYL_CLAUDE").unwrap_or_else(|_| "claude".into()),
            ask,
            crate::agents::skipped(&std::env::var("TTYL_SCAN_SKIP").unwrap_or_default()),
        );
        Self::new_with_catalog(cfg, engine, db, agents)
    }

    #[cfg(all(test, unix))]
    pub(crate) fn new_with_agents(
        cfg: Config,
        engine: Arc<dyn Engine>,
        db: Connection,
        agents: Arc<crate::agents::Catalog>,
    ) -> Result<Arc<Self>> {
        Self::new_with_catalog(cfg, engine, db, agents)
    }

    fn new_with_catalog(
        cfg: Config,
        engine: Arc<dyn Engine>,
        db: Connection,
        agents: Arc<crate::agents::Catalog>,
    ) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&cfg.data_dir)?;
        let seq: i64 = db.query_row("SELECT COALESCE(MAX(seq), 0) FROM messages", [], |r| {
            r.get(0)
        })?;
        let now = now_ms();
        factory::migrate_global_team(&db, &cfg.profiles_dir);
        let mut live = HashMap::new();
        {
            let mut stmt = db.prepare(&format!(
                "SELECT {MATE_COLUMNS} FROM mates WHERE closed_at IS NULL"
            ))?;
            let rows = stmt.query_map([], row_to_record)?;
            for rec in rows {
                let rec = rec?;
                live.insert(rec.id.clone(), Live::new(rec, now));
            }
        }
        roster::load_invites(&db, &mut live)?;
        sleep_past_cap(&db, &mut live, now, cap::at_start().n)?;
        // A wrap-up doesn't outlive ttyld: one cut short is over.
        db.execute(
            "UPDATE messages SET answered_at = ?1
             WHERE kind = 'wrap_up' AND role = 'user' AND answered_at IS NULL",
            [now],
        )?;
        consolidate::end_at_start(&db, &cfg.memory_dir, now)?;
        captain_coding::interrupt_at_start(&db, now)?;
        prototypes::interrupt_at_start(&db, now)?;
        let (events, _) = broadcast::channel(1024);
        agents.publish_to(events.clone());
        let browsers = crate::browser::Browsers::new(&cfg.data_dir);
        let core = Arc::new(Core {
            inner: Mutex::new(Inner {
                footprints: HashMap::new(),
                sampled_at: 0,
                db,
                live,
                next_conn: 1,
                seq,
                budget_ws_paused: HashMap::new(),
                budget_resumed: HashMap::new(),
                routing: HashSet::new(),
                router_model_resuming: HashSet::new(),
                feed_scoring: HashSet::new(),
                delegating: HashMap::new(),
                run_scoring: HashSet::new(),
                captain_out: HashSet::new(),
                active_set_merges: HashSet::new(),
                builds: Default::default(),
                data_dir: cfg.data_dir.clone(),
                talking: Vec::new(),
                consult_stops: HashMap::new(),
            }),
            started: std::sync::Condvar::new(),
            events,
            engine,
            cfg,
            hub_url: Mutex::new(String::new()),
            integrations: std::sync::OnceLock::new(),
            github: std::sync::OnceLock::new(),
            secrets: std::sync::OnceLock::new(),
            journal: std::sync::OnceLock::new(),
            remote: std::sync::OnceLock::new(),
            hosts: std::sync::OnceLock::new(),
            me: std::sync::OnceLock::new(),
            usage: Mutex::new(HashMap::new()),
            wakes: Mutex::new(std::collections::VecDeque::new()),
            host_agents: Mutex::new(None),
            review_ci_polling: std::sync::atomic::AtomicBool::new(false),
            terms: crate::terms::Terms::default(),
            step_outputs: crate::step_output::StepOutputs::default(),
            artifact_files: Mutex::new(HashMap::new()),
            artifact_drafts: Mutex::new(HashMap::new()),
            turn_changes: Default::default(),
            captain_coding_start: Default::default(),
            agents,
            quick_slots: tokio::sync::Semaphore::new(quick::SLOTS),
            drawings: Mutex::new(HashMap::new()),
            warm: quick::Warm::default(),
            router_deadline_ms: router::deadline_from_env().into(),
            importing: tokio::sync::Mutex::new(()),
            placing: tokio::sync::Mutex::new(()),
            claude_home_override: Mutex::new(None),
            scan_round: Mutex::new(None),
            browsers,
            idempotency: Mutex::new(Idempotency::default()),
            calls: call::Calls::default(),
            #[cfg(test)]
            simulated_memory: Mutex::new(None),
        });
        let _ = core.me.set(Arc::downgrade(&core));
        let me = Arc::downgrade(&core);
        core.browsers
            .on_tell(Arc::new(move |to: &[String], text: &str| {
                if let Some(core) = me.upgrade() {
                    core.tell_from_browser(to, text);
                }
            }));
        core.load_later();
        // Every mate starts from its real status: the watchdog never
        // refreshes one asleep from here, so its placeholder would stay.
        {
            let mut inner = core.lock();
            let ids: Vec<String> = inner.live.keys().cloned().collect();
            for id in ids {
                core.refresh(&mut inner, &id, false);
            }
        }
        core.load_locale();
        core.ensure_default_profile()?;
        Ok(core)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn emit(&self, ev: StreamEvent) {
        let _ = self.events.send(ev);
    }

    pub fn config(&self) -> &Config {
        &self.cfg
    }

    /// The sender behind `/v1/stream`, for parts of ttyld that publish
    /// their own events.
    pub fn event_sender(&self) -> broadcast::Sender<StreamEvent> {
        self.events.clone()
    }

    /// Hooks up third-party integrations (once, at startup).
    pub fn set_integrations(&self, integrations: Arc<crate::integrations::Integrations>) {
        let _ = self.integrations.set(integrations);
    }

    /// Hooks up the owner's GitHub sign-in (once, at startup).
    pub fn set_github(&self, github: Arc<crate::github::Github>) {
        let _ = self.github.set(github);
    }

    /// Hooks up the Keychain (once, at startup): profiles' API keys.
    pub fn set_secrets(&self, store: Arc<dyn crate::secrets::SecretStore>) {
        let _ = self.secrets.set(store);
    }

    pub(crate) fn secrets(&self) -> Option<&Arc<dyn crate::secrets::SecretStore>> {
        self.secrets.get()
    }

    pub fn github(&self) -> Result<&Arc<crate::github::Github>> {
        self.github
            .get()
            .ok_or_else(|| CoreError::NotFound("GitHub sign-in is off in this ttyld".into()))
    }

    pub fn integrations(&self) -> Result<&Arc<crate::integrations::Integrations>> {
        self.integrations
            .get()
            .ok_or_else(|| CoreError::NotFound("integrations are off in this ttyld".into()))
    }

    /// Called once the channel hub has bound its port. Rewrites every open
    /// mate's env file so reconnecting channels find the new address, and
    /// starts sessions that are not running.
    pub fn set_hub_url(&self, url: String) -> Result<()> {
        *self.hub_url.lock().unwrap() = url;
        let specs: Vec<(String, LaunchSpec)> = {
            let inner = self.lock();
            let mut out = Vec::new();
            for l in inner.live.values().filter(|l| l.asleep.is_none()) {
                out.push((l.rec.id.clone(), self.prepare_launch(&inner, &l.rec)?));
            }
            out
        };
        // Each on its own thread (git and the spawn included): ttyld
        // accepts the app as soon as this returns, so one slow mate must
        // not hold up the roster or the mates after it (#476).
        for (id, spec) in specs {
            if self.engine.alive(&id) == Some(false) {
                let mut inner = self.lock();
                // Its worker went with the last ttyld, and what it had in hand
                // with it: the mate would show as running on it, doing nothing,
                // until it counted as stalled.
                requeue_unanswered(&inner, &id)?;
                if let Some(l) = inner.live.get_mut(&id) {
                    l.starting = true;
                }
                drop(inner);
                self.start_later(spec, "could not restart");
            }
        }
        Ok(())
    }

    // ---- profiles -------------------------------------------------------

    fn ensure_default_profile(&self) -> Result<()> {
        let fresh = !self.cfg.profiles_dir.join("default").exists();
        self.install_profile("default", DEFAULT_PERSONA, None)?;
        // The two starting profiles from docs/SPEC.md, on first run only so a
        // deleted `code` profile stays deleted.
        if fresh {
            self.install_profile("code", CODE_PERSONA, Some(CODE_SETTINGS))?;
        }
        if let Err(e) = self.sync_skills() {
            tracing::warn!("couldn't sync skills into profiles: {e}");
        }
        Ok(())
    }

    pub fn profiles(&self) -> Result<Vec<String>> {
        let mut out = Vec::new();
        for entry in std::fs::read_dir(&self.cfg.profiles_dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() && entry.path().join("CLAUDE.md").exists() {
                out.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        out.sort();
        Ok(out)
    }

    fn profile_dir(&self, profile: &str) -> Result<PathBuf> {
        let ok = !profile.is_empty()
            && profile
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        let dir = self.cfg.profiles_dir.join(profile);
        if !ok || !dir.join("CLAUDE.md").exists() {
            return Err(CoreError::NotFound(format!("no profile named `{profile}`")));
        }
        Ok(dir)
    }

    // ---- views ----------------------------------------------------------

    fn view(inner: &Inner, l: &Live) -> MateView {
        let (unread, session): (u32, Option<String>) = inner
            .db
            .query_row(
                "SELECT (SELECT COUNT(*) FROM messages
                         WHERE mate_id = ?1 AND role = 'mate' AND read = 0),
                        session_id
                 FROM mates WHERE id = ?1",
                [&l.rec.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_default();
        MateView {
            mem: Self::mem_use_of(inner, l),
            id: l.rec.id.clone(),
            number: l.rec.number,
            name: l.rec.name.clone(),
            profile: l.rec.profile.clone(),
            slot: l.rec.slot,
            status: l.derived.status,
            status_note: l.derived.note.clone(),
            status_emoji: l.derived.emoji.clone(),
            suggested_name: l.rec.suggested_name.clone(),
            unread,
            window: l.rec.window,
            workspace: l.rec.workspace,
            global: l.rec.global,
            invited: l.rec.invited.iter().copied().collect(),
            role: l.rec.role(),
            model: l.rec.model.clone(),
            model_access_held: l.model_access_held,
            sign_in: l.signed_out.then(|| {
                set::sign_in_command(crate::agents::agent_of(l.rec.model.as_deref())).to_owned()
            }),
            effort: l.rec.effort.clone(),
            permission_mode: l.rec.permission_mode,
            created_at: l.rec.created_at,
            status_since: l.status_since,
            busy: l
                .busy
                .as_ref()
                .filter(|b| now_ms() - b.heard_at <= status::BUSY_FRESH_MS)
                .map(busy_view),
            last_activity_at: l.last_activity_at,
            queued: Self::queued_of(inner, l),
            commands: l.commands.clone(),
            mode_applied: l.reported_mode.filter(|m| *m != l.rec.permission_mode),
            steer: l.rec.steer.clone(),
            model_running: l.reported_model.clone(),
            parent: l.rec.parent.clone(),
            second_worker: l.rec.second,
            agent_type: l.rec.agent_type.clone(),
            attention: l.inbox.attention,
            later_until: l.inbox.later_until,
            back: l.inbox.back,
            last_reply: Self::last_reply_of(inner, &l.rec.id),
            settled_since: l.inbox.settled_since,
            helper_ask: Self::helper_ask_of(inner, &l.rec.id),
            asleep: l.asleep.is_some(),
            prs: Self::prs_of(inner, &l.rec.id),
            branch: set::branch_of(inner, &l.rec.id),
            session,
            host: None,
        }
    }

    /// The owner's chat messages the mate hasn't started on: those still
    /// waiting for the session to connect, and those the worker holds
    /// behind its running turn.
    fn queued_of(inner: &Inner, l: &Live) -> Vec<QueuedMessage> {
        let Ok(mut stmt) = inner.db.prepare_cached(
            "SELECT id, text, created_at, delivered_at, hold_until FROM messages
             WHERE mate_id = ?1 AND role = 'user' AND kind = 'chat' AND answered_at IS NULL
             ORDER BY seq",
        ) else {
            return Vec::new();
        };
        let rows = stmt.query_map([&l.rec.id], |r| {
            Ok((
                QueuedMessage {
                    id: r.get(0)?,
                    text: r.get(1)?,
                    created_at: r.get(2)?,
                    hold_until: r.get(4)?,
                },
                r.get::<_, Option<i64>>(3)?.is_some(),
            ))
        });
        let Ok(rows) = rows else { return Vec::new() };
        rows.filter_map(|r| r.ok())
            .filter(|(m, delivered)| !delivered || l.waiting.contains(&m.id))
            .map(|(m, _)| m)
            .collect()
    }

    pub fn list(&self) -> Vec<MateView> {
        let inner = self.lock();
        let mut out: Vec<_> = inner
            .live
            .values()
            .filter(|l| !l.closing)
            .map(|l| Self::view(&inner, l))
            .collect();
        out.sort_by_key(|v| v.number);
        out
    }

    pub fn get(&self, id: &str) -> Result<MateView> {
        let inner = self.lock();
        let l = open_live(&inner, id)?;
        Ok(Self::view(&inner, l))
    }

    /// Hooks up phone access over Tailscale (once, at startup).
    /// The coding agents and their models (agents.rs).
    pub fn agents(&self) -> &Arc<crate::agents::Catalog> {
        &self.agents
    }

    pub fn set_remote(&self, remote: Arc<crate::remote::Remote>) {
        let _ = self.remote.set(remote);
    }

    pub fn remote(&self) -> Result<&Arc<crate::remote::Remote>> {
        self.remote
            .get()
            .ok_or_else(|| CoreError::NotFound("phone access isn't set up in this ttyld".into()))
    }

    /// Hooks up the hub's peers (once, at startup).
    pub fn set_hosts(&self, hosts: Arc<crate::federation::Hosts>) {
        let _ = self.hosts.set(hosts);
    }

    /// The hub's peers (docs/HOSTS.md), once set up.
    pub fn hosts(&self) -> Option<&Arc<crate::federation::Hosts>> {
        self.hosts.get()
    }

    /// Records a change to the hub's hosts for Settings › Hosts. `kind` is
    /// one of `HostAuditEntry::kind`'s; host and detail go in `detail`.
    pub fn host_audit(&self, kind: &str, host: &str, mate_id: Option<&str>, detail: &str) {
        let inner = self.lock();
        let detail = serde_json::json!({ "host": host, "detail": detail }).to_string();
        Self::audit(&inner, kind, mate_id, &detail);
    }

    /// The hosts audit, newest first (`GET /v1/hosts/audit`).
    pub fn host_audit_log(&self, limit: u32) -> Vec<ttyl_api::api::HostAuditEntry> {
        let inner = self.lock();
        let Ok(mut q) = inner.db.prepare(
            "SELECT at, kind, mate_id, detail FROM audit_log WHERE kind LIKE 'host\\_%' ESCAPE '\\'
             ORDER BY id DESC LIMIT ?1",
        ) else {
            return vec![];
        };
        let rows = q.query_map(params![limit], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
            ))
        });
        let Ok(rows) = rows else { return vec![] };
        rows.flatten()
            .map(|(at, kind, mate_id, raw)| {
                let v: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
                let field = |k: &str| {
                    v.get(k)
                        .and_then(|x| x.as_str())
                        .unwrap_or_default()
                        .to_string()
                };
                ttyl_api::api::HostAuditEntry {
                    at,
                    kind,
                    host: field("host"),
                    mate_id,
                    detail: field("detail"),
                }
            })
            .collect()
    }

    /// Open mates here and on every peer (`GET /v1/mates`).
    pub fn list_all(&self) -> Vec<MateView> {
        let mut out = self.list();
        if let Some(h) = self.hosts() {
            out.extend(h.mates());
        }
        out
    }

    /// Pending approvals here and on every peer.
    pub fn approvals_all(&self) -> Result<Vec<ApprovalView>> {
        let mut out = self.approvals()?;
        if let Some(h) = self.hosts() {
            out.extend(h.approvals());
        }
        Ok(out)
    }

    /// The numbered journal behind `/v1/stream`. Starts it, with the
    /// alerts and keep-awake watchers, the first time it's asked for;
    /// `ttyld` does that at startup so nothing is missed.
    pub fn journal(&self) -> &Arc<crate::stream::Journal> {
        self.journal.get_or_init(|| {
            let journal = crate::stream::Journal::start(crate::util::host_name(), &self.events);
            let mates = self.list();
            crate::alerts::Alerter::new(
                self.events.clone(),
                mates.clone(),
                self.approvals().unwrap_or_default(),
                crate::alerts::Timing::default(),
            )
            .start();
            crate::awake::start(&self.events, &mates);
            journal
        })
    }

    /// What a stream client starts from: open mates and pending approvals.
    pub fn snapshot(&self) -> StreamEvent {
        StreamEvent::Snapshot {
            mates: self.list_all(),
            approvals: self.approvals_all().unwrap_or_default(),
        }
    }

    pub fn subscribe(&self) -> (StreamEvent, broadcast::Receiver<StreamEvent>) {
        // Subscribe before the snapshot so nothing falls in between.
        let rx = self.events.subscribe();
        let snapshot = StreamEvent::Snapshot {
            mates: self.list(),
            approvals: self.approvals().unwrap_or_default(),
        };
        (snapshot, rx)
    }

    /// Recomputes a mate's status and publishes it if anything changed.
    fn refresh(&self, inner: &mut Inner, id: &str, force: bool) {
        let now = now_ms();
        let Some(l) = inner.live.get(id) else { return };
        let pending: usize = inner
            .db
            .query_row(
                "SELECT COUNT(*) FROM approvals WHERE mate_id = ?1 AND resolved_at IS NULL",
                [id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let pending_merges = Self::open_merges_of(inner, id);
        let paused = inner.is_mate_budget_paused(l);
        let unanswered: usize = inner
            .db
            .query_row(
                if paused {
                    "SELECT COUNT(*) FROM messages
                     WHERE mate_id = ?1 AND role = 'user'
                       AND delivered_at IS NOT NULL AND answered_at IS NULL
                       AND (hold_until IS NULL OR hold_until <= ?2)"
                } else {
                    "SELECT COUNT(*) FROM messages
                     WHERE mate_id = ?1 AND role = 'user' AND answered_at IS NULL
                       AND (hold_until IS NULL OR hold_until <= ?2)"
                },
                params![id, now],
                |r| r.get(0),
            )
            .unwrap_or(0);
        // Its place among the mates waiting for room, first written to
        // first. With none running, none will finish: it waits for memory
        // alone (core/cap.rs).
        let held = l.held.as_ref().map(|(since, why)| {
            let running = inner
                .live
                .values()
                .any(|o| !o.rec.is_helper() && !o.closing && o.asleep.is_none());
            if !running {
                return why.clone();
            }
            let k = 1 + inner
                .live
                .values()
                .filter(|o| {
                    o.held
                        .as_ref()
                        .is_some_and(|(s, _)| (*s, o.rec.number) < (*since, l.rec.number))
                })
                .count();
            let mates = if k == 1 { "mate" } else { "mates" };
            format!("{why}; {k} {mates} finishing first")
        });
        let facts = Facts {
            now,
            started_at: l.started_at,
            held,
            session_dead: l.session_dead.clone(),
            ever_connected: l.ever_connected,
            in_terminal: self.engine.attach_command(id).is_some(),
            disconnected_since: l.disconnected_since,
            api_error: l.api_error.clone(),
            pending_permissions: pending,
            pending_merges,
            reported: l.reported,
            reported_note: l.reported_note.clone(),
            reported_emoji: l.reported_emoji.clone(),
            last_user_msg_at: l.last_user_msg_at,
            unanswered,
            last_activity_at: l.last_activity_at,
            busy: l.busy.clone(),
        };
        let derived = status::derive(&facts);
        let l = inner.live.get_mut(id).unwrap();
        let mut changed = derived != l.derived;
        if derived.status != l.derived.status {
            l.status_since = now;
        }
        l.derived = derived;
        changed |= Self::sync_attention(inner, id, now);
        let l = inner.live.get(id).unwrap();
        let parent = l.rec.parent.clone();
        if (changed || force) && !l.closing {
            let view = Self::view(inner, inner.live.get(id).unwrap());
            self.emit(StreamEvent::Mate { mate: view });
            // A helper's ask shows on its parent's inbox row.
            if let Some(p) = parent.filter(|p| inner.live.contains_key(p)) {
                Self::sync_attention(inner, &p, now);
                let view = Self::view(inner, inner.live.get(&p).unwrap());
                self.emit(StreamEvent::Mate { mate: view });
            }
        }
    }

    fn audit(inner: &Inner, kind: &str, mate_id: Option<&str>, detail: &str) {
        let _ = inner.db.execute(
            "INSERT INTO audit_log (at, kind, mate_id, detail) VALUES (?1, ?2, ?3, ?4)",
            params![now_ms(), kind, mate_id, detail],
        );
        if let (Some(k), Some(m)) = (crew_events::kind_of_audit(kind), mate_id) {
            crew_events::record_for(&inner.db, m, k, None, &format!("{kind}: {detail}"));
        }
    }

    // ---- mate lifecycle -----------------------------------------------

    pub fn create(&self, req: CreateMate) -> Result<MateView> {
        self.create_with(req, None, None)
    }

    /// Starts a mate, or with `helper` a helper of another mate
    /// (core/helpers.rs) or its second worker (core/second.rs). A mate past
    /// nine running sessions settles the oldest idle one; a helper doesn't
    /// count, a second worker does. A mate starts on the
    /// owner's defaults (core/defaults.rs); a helper as its parent runs.
    fn create_with(
        &self,
        req: CreateMate,
        helper: Option<helpers::HelperSpec>,
        captain_repos: Option<&[PathBuf]>,
    ) -> Result<MateView> {
        let profile = match req.profile {
            Some(p) => p,
            None if helper.is_some() => "default".into(),
            None => self.defaults().profile,
        };
        let codex = profiles::profile_mode(&self.profile_dir(&profile)?)
            == ttyl_api::api::ProfileMode::Codex;
        let (rec, spec, settled) = {
            let mut inner = self.lock();
            let workspace = match req.workspace {
                Some(n) => {
                    workspaces::check_n(n)?;
                    n
                }
                None => 1,
            };
            let name = match req.name.as_deref().filter(|n| !n.trim().is_empty()) {
                Some(n) => Some(self.check_name_in(&inner, n, None, [workspace])?),
                None => None,
            };
            let defaults = defaults::read(&inner.db);
            let model = match req.model.as_deref().map(str::trim) {
                Some("") => None,
                Some(m) => Some(check_model(m)?),
                None if helper.is_some() => None,
                None if codex => Some("codex".into()),
                None => (defaults.agent != "claude").then(|| defaults.agent.clone()),
            };
            let now = now_ms();
            let number = match &helper {
                Some(_) => helpers::pick_helper_number(&inner),
                None => pick_number(&inner, now)?,
            };
            let used_slots: HashSet<u32> = inner
                .live
                .values()
                .filter(|l| l.rec.parent.is_none())
                .map(|l| l.rec.slot)
                .collect();
            let slot = match &helper {
                // A helper wears its parent's tint.
                Some(h) => h.slot,
                None => (0..).find(|s| !used_slots.contains(s)).unwrap(),
            };
            let permission_mode = helper.as_ref().map_or_else(
                || start_mode(defaults.permission_mode, model.as_deref()),
                |h| h.permission_mode,
            );
            let rec = Record {
                id: new_id("c"),
                number,
                name,
                profile,
                slot,
                secret: new_secret(),
                window: None,
                suggested_name: None,
                suggested_once: false,
                created_at: now,
                workspace,
                model,
                effort: helper.as_ref().and_then(|h| h.effort.clone()),
                permission_mode,
                parent: helper.as_ref().map(|h| h.parent.clone()),
                second: helper.as_ref().is_some_and(|h| h.second),
                agent_type: helper.as_ref().and_then(|h| h.agent_type.clone()),
                global: false,
                invited: BTreeSet::new(),
                role: None,
                steer: Steer::default(),
            };
            // A number nobody has used yet (`new_workspace`, `@pam:12`)
            // makes that workspace. Workspace 1 needs no row: it always
            // exists.
            if rec.workspace != 1 {
                workspaces::ensure(&inner.db, rec.workspace)?;
            }
            // With every running mate busy, it starts asleep: open mates
            // aren't capped, and its first message waits for room.
            let (settled, asleep) = match &helper {
                // Nothing starts for a second worker with no room: its task
                // waits in the queue instead.
                Some(h) if h.second => {
                    let mate = open_live(&inner, &h.parent)?;
                    if let Some(why) = second::cant_start(&inner, mate) {
                        return Err(CoreError::Conflict(why));
                    }
                    (self.make_room(&mut inner, Some(&h.parent))?, false)
                }
                Some(_) => (None, false),
                None => match self.make_room(&mut inner, None) {
                    Ok(settled) => (settled, false),
                    Err(_) => (None, true),
                },
            };
            let session = sessions::start(
                &inner.db,
                &rec,
                rec.workspace,
                rec.created_at,
                sessions::Start::Current,
            )?;
            inner.db.execute(
                "INSERT INTO mates (id, number, name, profile, slot, secret, created_at,
                                    workspace, model, effort, permission_mode, parent_id,
                                    agent_type, session_id, second)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    rec.id,
                    rec.number,
                    rec.name,
                    rec.profile,
                    rec.slot,
                    rec.secret,
                    rec.created_at,
                    rec.workspace,
                    rec.model,
                    rec.effort,
                    rec.permission_mode.as_str(),
                    rec.parent,
                    rec.agent_type,
                    session,
                    rec.second
                ],
            )?;
            if let Some(repos) = captain_repos {
                captain_coding::bind(&inner.db, &rec, &session, repos)?;
            }
            self.publish_session(&inner, &rec.id)?;
            Self::audit(&inner, "mate_start", Some(&rec.id), &rec.profile);
            let mut live = Live::new(rec.clone(), now);
            let spec = if asleep {
                live.asleep = Some(now);
                None
            } else {
                live.starting = true;
                Some(self.prepare_launch(&inner, &rec)?)
            };
            inner.live.insert(rec.id.clone(), live);
            (rec, spec, settled)
        };
        if let Some(id) = settled {
            self.engine.stop(&id);
        }
        // The mate shows and takes messages now; they wait for its channel.
        if let Some(spec) = spec {
            self.start_later(spec, "could not start the session");
        }
        let mut inner = self.lock();
        self.refresh(&mut inner, &rec.id, true);
        let l = open_live(&inner, &rec.id)?;
        Ok(Self::view(&inner, l))
    }

    /// A valid name for mate `id` that no other mate has in a roster it
    /// is in: its workspace's, and each one it is invited into.
    fn check_name(&self, inner: &Inner, raw: &str, id: &str) -> Result<String> {
        let rec = &open_live(inner, id)?.rec;
        self.check_name_in(inner, raw, Some(id), rec.rosters())
    }

    /// Names are unique within a workspace's roster, so each workspace can
    /// have its own coding team (pm, eng, review).
    fn check_name_in(
        &self,
        inner: &Inner,
        raw: &str,
        except: Option<&str>,
        workspaces: impl IntoIterator<Item = u32>,
    ) -> Result<String> {
        let name = validate_name(raw).map_err(|e| CoreError::BadRequest(e.to_string()))?;
        for n in workspaces {
            if name_taken(inner, &name, n, except) {
                return Err(CoreError::Conflict(format!(
                    "a mate named `{name}` is open in workspace {n}"
                )));
            }
        }
        Ok(name)
    }

    /// Writes the env file and MCP config for a mate's session, in the
    /// workspace of its current session (`sessions::runs_in`).
    fn prepare_launch(&self, inner: &Inner, rec: &Record) -> Result<LaunchSpec> {
        let session = wrap_up::current_session(&inner.db, &rec.id)?;
        self.launch_in(
            inner,
            rec,
            sessions::runs_in(&inner.db, rec),
            session.as_deref(),
        )
    }

    /// [`Core::prepare_launch`] for `session` in workspace `n`, which a
    /// switch reads before the session is the mate's current one.
    fn launch_in(
        &self,
        inner: &Inner,
        rec: &Record,
        n: u32,
        session: Option<&str>,
    ) -> Result<LaunchSpec> {
        let ws = workspaces::load(&inner.db, n);
        let ws_env = workspaces::load_env(&self.cfg.data_dir, n);
        let profile_dir = self.cfg.profiles_dir.join(&rec.profile);
        let workspace = profile_dir.join("workspaces").join(&rec.id);
        std::fs::create_dir_all(&workspace)?;
        let dir = self.cfg.data_dir.join("mates").join(&rec.id);
        let env_file = dir.join("env");
        let hub = self.hub_url.lock().unwrap().clone();
        write_private(
            &env_file,
            &format!(
                "TTYL_ID={}\nTTYL_SECRET={}\nTTYL_HUB_URL={}\nTTYL_LOCALE={}\n",
                rec.id,
                rec.secret,
                hub,
                ttyl_api::i18n::locale().tag()
            ),
        )?;
        let (command, args) = self
            .cfg
            .channel_command
            .split_first()
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("no channel command set")))?;
        // The profile's own connectors, then its connected integrations,
        // then the channel. `--mcp-config` loads them without the project
        // approval prompt `.mcp.json` would need.
        let mut servers = serde_json::Map::new();
        for file in [
            profile_dir.join(".mcp.json"),
            crate::integrations::Integrations::fragment_path(&self.cfg.data_dir, &rec.profile),
        ] {
            let Ok(text) = std::fs::read_to_string(&file) else {
                continue;
            };
            match serde_json::from_str::<serde_json::Value>(&text) {
                Ok(serde_json::Value::Object(mut v)) => {
                    if let Some(serde_json::Value::Object(m)) = v.remove("mcpServers") {
                        servers.extend(m);
                    }
                }
                _ => tracing::warn!("ignoring {}: not an MCP config", file.display()),
            }
        }
        servers.insert(
            "ttyl".into(),
            serde_json::json!({
                "command": command,
                "args": args,
                "env": { "TTYL_ENV_FILE": env_file.display().to_string() }
            }),
        );
        let mcp = serde_json::json!({ "mcpServers": servers });
        let mcp_config = dir.join("mcp.json");
        write_private(&mcp_config, &serde_json::to_string_pretty(&mcp).unwrap())?;
        // In the owner's directories, or in a worktree each
        // (core/workspaces.rs `layout`); an imported session in its own
        // folder (core/backlog.rs, 5.4).
        let captain = captain_coding::layout(&inner.db, &rec.id, n, session, &workspace)?;
        let mut layout =
            captain.unwrap_or_else(|| ws.layout(factory::profile_repos(&profile_dir), &workspace));
        let imported = match session {
            Some(s) => backlog::imported(&inner.db, s)?,
            None => None,
        };
        if let Some(folder) = imported.and_then(|i| i.launch_folder(&layout, ws.worktrees)) {
            layout.run_in(folder);
        }
        let artifacts = self.artifact_folder(&rec.id, n)?;
        let memory = self.memory_of(inner, rec, n)?;
        // Read only, so not in `add_dirs` (docs/PROJECTS-PHASE-3.md,
        // "Memory needs no approval").
        let team_memory = recall::teammates(inner, rec, n)
            .into_iter()
            .map(|id| self.cfg.memory_dir.join("mates").join(id))
            .collect();
        let mode = profiles::profile_mode(&profile_dir);
        let key = match mode {
            ttyl_api::api::ProfileMode::ApiKey => self.stored_key(&rec.profile),
            _ => None,
        };
        Ok(LaunchSpec {
            mate_id: rec.id.clone(),
            mode,
            add_dirs: layout
                .add_dirs
                .into_iter()
                .chain([artifacts.clone(), memory.project.clone()])
                .chain(memory.mate.clone())
                .collect(),
            artifacts,
            project_memory: memory.project,
            mate_memory: memory.mate,
            team_memory,
            repos: layout.repos,
            shared: layout.shared,
            owner_dir: layout.owner_dir,
            cwd: layout.cwd,
            env: ws_env
                .into_iter()
                // A helper that runs as one of Claude Code's agents.
                .chain(
                    rec.agent_type
                        .clone()
                        .map(|t| ("TTYL_AGENT_TYPE".to_owned(), t)),
                )
                .chain(key.map(|k| (profiles::KEY_VAR.to_owned(), k)))
                .collect(),
            model: rec.model.clone(),
            profile_dir,
            workspace,
            env_file,
            mcp_config,
            sdk_home: dir.join("sdk"),
            plugins: plugins::load(&self.cfg.data_dir)
                .into_iter()
                .filter(|e| e.enabled)
                .map(|e| e.path)
                .collect(),
            plugins_file: plugins::list_path(&self.cfg.data_dir),
        })
    }

    /// Gives the mate its worktrees, then starts its session. Never call
    /// with the core locked: git can take a moment.
    fn start_session(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        factory::ensure_worktrees(spec);
        if captain_coding::is_coder(&self.lock().db, &spec.mate_id) {
            captain_coding::check_worktrees(&spec.workspace, &spec.repos)?;
        }
        // A worktree git couldn't make: start in the mate's own folder.
        let fallback;
        let spec = if spec.cwd.is_dir() {
            spec
        } else {
            tracing::warn!(
                "{} is missing; starting in the mate's folder",
                spec.cwd.display()
            );
            let mut s = spec.clone();
            s.add_dirs.retain(|d| *d != s.workspace);
            s.cwd = s.workspace.clone();
            fallback = s;
            &fallback
        };
        if spec.repos.len() > 1 {
            set::write_files(
                &spec.workspace,
                &spec.repos,
                &spec.shared,
                spec.owner_dir.as_deref(),
            );
        }
        {
            let mut inner = self.lock();
            let session = wrap_up::current_session(&inner.db, &spec.mate_id)
                .ok()
                .flatten();
            if let Some(l) = inner.live.get_mut(&spec.mate_id) {
                l.timing.begin();
                l.cache.started(session.as_deref());
            }
        }
        let started = self.engine.start(spec);
        let spare = started.is_ok() && self.engine.used_spare(&spec.mate_id);
        if let Some(l) = self.lock().live.get_mut(&spec.mate_id) {
            l.starting = false;
            l.timing.spare = spare;
        }
        // The next Claude mate to wake finds a new spare waiting.
        self.engine.tend_spare(self.spare_wanted());
        self.started.notify_all();
        started
    }

    /// [`Core::start_session`] on its own thread, for a mate already marked
    /// `starting`: the caller answers without waiting for git.
    fn start_later(&self, spec: LaunchSpec, failed: &'static str) {
        let Some(me) = self.me.get().and_then(|w| w.upgrade()) else {
            return;
        };
        std::thread::spawn(move || {
            if let Err(e) = me.start_session(&spec) {
                // A start that fails for want of file descriptors says so
                // only vaguely; the counts show whether that was it.
                tracing::warn!("{failed}: {e:#} ({})", crate::limits::describe());
                me.mark_dead(&spec.mate_id, format!("{failed}: {e:#}"));
            }
        });
    }

    /// Waits (up to `limit`) while mate `id`'s session is still starting,
    /// so what needs its worktrees finds them.
    pub(crate) fn wait_started(&self, id: &str, limit: std::time::Duration) {
        let inner = self.lock();
        let _ = self.started.wait_timeout_while(inner, limit, |inner| {
            inner.live.get(id).is_some_and(|l| l.starting)
        });
    }

    /// A message for a mate whose worker went away on its own starts the
    /// session again, resuming its conversation, instead of waiting for an
    /// owner's restart (#468). The message stays queued and goes out when
    /// the new channel connects. Only for that kind of ending: a mate that
    /// failed to start or stalled again keeps saying so.
    fn revive(&self, inner: &mut Inner, id: &str) -> bool {
        let Some(l) = inner.live.get_mut(id) else {
            return false;
        };
        if l.session_dead.as_deref() != Some(SESSION_ENDED)
            || l.starting
            || l.closing
            || l.asleep.is_some()
            || l.channel.is_some()
        {
            return false;
        }
        let rec = l.rec.clone();
        let Ok(spec) = self.prepare_launch(inner, &rec) else {
            return false;
        };
        let now = now_ms();
        let l = inner.live.get_mut(id).unwrap();
        l.session_dead = None;
        l.starting = true;
        l.started_at = now;
        l.ever_connected = false;
        l.disconnected_since = None;
        l.last_activity_at = now;
        Self::audit(inner, "mate_revive", Some(id), "");
        self.start_later(spec, "could not restart");
        true
    }

    fn mark_dead(&self, id: &str, why: String) {
        let mut inner = self.lock();
        if let Err(e) = captain_coding::interrupt_mate(&inner.db, id, now_ms()) {
            tracing::warn!("could not interrupt Captain coding turn: {e}");
        }
        if let Some(l) = inner.live.get_mut(id) {
            l.session_dead = Some(why.clone());
            l.starting = false;
            self.started.notify_all();
            Self::audit(&inner, "session_error", Some(id), &why);
            self.refresh(&mut inner, id, false);
        }
    }

    pub fn patch(&self, id: &str, req: PatchMate) -> Result<MateView> {
        let mut inner = self.lock();
        open_live(&inner, id)?;
        // Checked before anything is written.
        let settings = steer::Settings::of_patch(&req)?;
        if captain_coding::is_coder(&inner.db, id)
            && (req.workspace.is_some()
                || req.global.is_some()
                || req.role.is_some()
                || req.profile.is_some()
                || req.pinned.is_some()
                || settings.model.is_some())
        {
            return Err(CoreError::Conflict(
                "Captain coding is bound to this workspace and its model picker".into(),
            ));
        }
        if let Some(raw) = req.name {
            let name = if raw.trim().is_empty() {
                None
            } else {
                Some(self.check_name(&inner, &raw, id)?)
            };
            self.apply_rename(&mut inner, id, name);
        }
        if let Some(w) = req.window {
            inner.db.execute(
                "UPDATE mates SET window = ?2 WHERE id = ?1",
                params![id, serde_json::to_string(&w).unwrap()],
            )?;
            inner.live.get_mut(id).unwrap().rec.window = Some(w);
        }
        if req.read {
            inner.db.execute(
                "UPDATE messages SET read = 1 WHERE mate_id = ?1 AND read = 0",
                [id],
            )?;
            inner.live.get_mut(id).unwrap().inbox.back = false;
        }
        if let Some(later) = req.later {
            self.set_later(&mut inner, id, later)?;
        }
        if let Some(global) = req.global {
            self.set_global(&mut inner, id, global)?;
        }
        if let Some(role) = req.role.as_deref() {
            Self::set_role(&mut inner, id, role)?;
        }
        if let Some(profile) = req.profile.as_deref() {
            let current = &inner.live.get(id).unwrap().rec.profile;
            if profile != current {
                self.profile_dir(profile)?;
                inner.db.execute(
                    "UPDATE mates SET profile = ?2 WHERE id = ?1",
                    params![id, profile],
                )?;
                inner.live.get_mut(id).unwrap().rec.profile = profile.to_owned();
                Self::audit(&inner, "mate_profile", Some(id), profile);
                drop(inner);
                self.restart(id)?;
                inner = self.lock();
            }
        }
        if let Some(ws) = req.workspace {
            workspaces::check_n(ws)?;
            let rec = &inner.live.get(id).unwrap().rec;
            let home = rec.workspace;
            // It runs where its current session is, and the session moves
            // with it, unless it is a global mate's in a workspace it is
            // invited into: that work stays there.
            let from = sessions::runs_in(&inner.db, rec);
            let stays = rec.invited.contains(&from);
            if ws != home {
                if let Some(n) = inner.live.get(id).unwrap().rec.name.clone() {
                    if name_taken(&inner, &n, ws, Some(id)) {
                        return Err(CoreError::Conflict(format!(
                            "workspace {ws} already has a mate named `{n}`; rename one first"
                        )));
                    }
                }
                // Moving into a number nobody has used yet makes that
                // workspace, as the phone's "drop here for a new one" does.
                workspaces::ensure(&inner.db, ws)?;
                inner.db.execute(
                    "UPDATE mates SET workspace = ?2 WHERE id = ?1",
                    params![id, ws],
                )?;
                inner.live.get_mut(id).unwrap().rec.workspace = ws;
                if let Some(n) = inner.live.get(id).unwrap().rec.name.clone() {
                    self.routines_follow_move(&inner, &n, home, ws);
                }
                // Its own workspace's roster needs no invite.
                Self::drop_invite(&mut inner, id, ws)?;
                Self::audit(&inner, "mate_workspace", Some(id), &ws.to_string());
                if !stays {
                    self.follow(&inner, id, sessions::Follow::Workspace(ws))?;
                    // Another folder, repository or variables: the session
                    // restarts there with the recent conversation, like a
                    // profile change. Otherwise it only gets the new context.
                    if self.relaunches(&inner.db, from, ws) {
                        drop(inner);
                        self.restart(id)?;
                        inner = self.lock();
                    } else {
                        workspaces::push_context(&mut inner, id);
                    }
                }
            }
        }
        if !settings.is_empty() {
            let pin = Steer {
                by: steer::OWNER.into(),
                at: now_ms(),
                pinned: true,
            };
            let moved = self.write_settings(&mut inner, id, &settings, pin)?;
            // An idle session moves to the new model now, with the recent
            // conversation; a busy one on its next restart.
            let idle = inner.live[id].derived.status == Status::Waiting;
            if let Some(m) = moved.filter(|_| idle) {
                drop(inner);
                if m.from.id != m.to.id {
                    // Another agent: it gets what was done, not only said.
                    self.switch_agent(id, m.from.label, m.to.label)?;
                } else {
                    self.restart(id)?;
                }
                inner = self.lock();
            }
        }
        if let Some(pinned) = req.pinned {
            let mut s = inner.live[id].rec.steer.clone();
            s.pinned = pinned;
            steer::set_steer(&mut inner, id, s)?;
        }
        if req.dismiss_suggestion {
            inner
                .db
                .execute("UPDATE mates SET suggested_name = NULL WHERE id = ?1", [id])?;
            inner.live.get_mut(id).unwrap().rec.suggested_name = None;
        }
        Self::sync_attention(&mut inner, id, now_ms());
        let view = Self::view(&inner, inner.live.get(id).unwrap());
        self.emit(StreamEvent::Mate { mate: view.clone() });
        Ok(view)
    }

    fn apply_rename(&self, inner: &mut Inner, id: &str, name: Option<String>) {
        let (old, ws) = {
            let rec = &inner.live.get(id).unwrap().rec;
            (rec.name.clone(), rec.workspace)
        };
        if let (Some(old), Some(new)) = (&old, &name) {
            if old != new {
                self.routines_follow_rename(inner, old, new, ws);
            }
        }
        let _ = inner.db.execute(
            "UPDATE mates SET name = ?2, suggested_name = NULL WHERE id = ?1",
            params![id, name],
        );
        let l = inner.live.get_mut(id).unwrap();
        l.rec.name = name.clone();
        l.rec.suggested_name = None;
        if let Some(n) = &name {
            l.send(DaemonFrame::Event {
                attachments: Vec::new(),
                content: format!("The owner named you `{n}`. Answer to that name from now on."),
                meta: EventMeta {
                    mate_id: id.into(),
                    msg_id: new_id("s"),
                    kind: EventKind::System,
                    sender: "ttyld".into(),
                    group: None,
                    recipients: None,
                    from: None,
                    run: None,
                    epoch: None,
                },
            });
        }
        Self::audit(inner, "rename", Some(id), name.as_deref().unwrap_or(""));
    }

    /// A running step's output for its row to show, while the mate is open.
    pub fn step_output(
        &self,
        mate_id: &str,
        step: &str,
    ) -> Result<Arc<crate::step_output::StepOutput>> {
        open_live(&self.lock(), mate_id)?;
        self.step_outputs
            .open(mate_id, step)
            .map_err(CoreError::BadRequest)
    }

    /// Archives a mate: it leaves the roster at once, wraps up its session
    /// (core/wrap_up.rs), then its worker stops. Its sessions are kept,
    /// archived, and it can be reopened for 30 days.
    pub fn archive(&self, id: &str) -> Result<()> {
        self.begin_archive(&mut self.lock(), id)?;
        self.finish_archive(id)
    }

    /// The part of [`Self::archive`] under the lock: the mate leaves the
    /// roster. A caller that decides under the same lock whether to archive
    /// calls this, then [`Self::finish_archive`] once it lets go.
    fn begin_archive(&self, inner: &mut Inner, id: &str) -> Result<()> {
        open_live(inner, id)?;
        let now = now_ms();
        captain_coding::interrupt_mate(&inner.db, id, now)?;
        inner.db.execute(
            "UPDATE mates SET closed_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        inner.db.execute(
            "UPDATE sessions SET state = ?2 WHERE mate_id = ?1",
            params![id, SessionState::Archived.as_str()],
        )?;
        self.publish_session(inner, id)?;
        inner.db.execute(
            "UPDATE approvals SET resolved_at = ?2, behavior = 'deny'
             WHERE mate_id = ?1 AND resolved_at IS NULL",
            params![id, now],
        )?;
        Self::audit(inner, "mate_archive", Some(id), "");
        Self::drop_invites(inner, id)?;
        inner.live.get_mut(id).unwrap().closing = true;
        Ok(())
    }

    /// The rest of [`Self::archive`]: its terminals close, its helpers go
    /// with it, and its session wraps up.
    fn finish_archive(&self, id: &str) -> Result<()> {
        self.terms.close_mate(id, &self.events);
        self.emit(StreamEvent::MateClosed { id: id.into() });
        // Its helpers go with it.
        let helpers = Self::helpers_of(&self.lock(), id);
        for h in helpers {
            let _ = self.archive(&h);
        }
        self.wrap_up(id, wrap_up::After::Archive)
    }

    fn finish_close(&self, id: &str) {
        let removed = {
            let mut inner = self.lock();
            match inner.live.get(id) {
                Some(l) if l.closing => inner.live.remove(id).map(|l| {
                    let settled_card = if let Some((_, Some(card))) = l.budget_paused {
                        router_chat::set_map_card(&inner.db, &card, "budget_ended");
                        true
                    } else {
                        false
                    };
                    let ws = workspaces::load(&inner.db, sessions::runs_in(&inner.db, &l.rec));
                    let coding_repos = captain_coding::repos_of(&inner.db, id).ok().flatten();
                    (l.rec.profile, ws, settled_card, coding_repos)
                }),
                _ => None,
            }
        };
        if let Some((profile, ws, settled_card, coding_repos)) = removed {
            if settled_card {
                self.flush_router_chat();
            }
            // Only now: the wrap-up turn may still have printed after the
            // mate left the roster.
            self.step_outputs.forget(id);
            self.engine.stop(id);
            let profile_dir = self.cfg.profiles_dir.join(profile);
            let repos = coding_repos.unwrap_or_else(|| {
                let mut repos = factory::profile_repos(&profile_dir);
                for r in ws.all_repos() {
                    if !repos.contains(&r) {
                        repos.push(r);
                    }
                }
                repos
            });
            if !repos.is_empty() {
                let workspace = profile_dir.join("workspaces").join(id);
                std::thread::spawn(move || factory::remove_worktrees(&workspace, &repos));
            }
        }
    }

    /// Starts a new session in the same workspace for a mate in `error`,
    /// replaying the last 20 messages as context.
    pub fn restart(&self, id: &str) -> Result<MateView> {
        {
            // A stalled session holds what it was given; the new one gets it.
            let inner = self.lock();
            let l = open_live(&inner, id)?;
            if l.derived.status == Status::Stalled
                || l.session_dead.as_deref() == Some(STALLED_AGAIN)
            {
                requeue_unanswered(&inner, id)?;
            }
        }
        self.restart_with(id, |_, _| Ok(Context::Replay { brief: None }))
    }

    /// The watchdog's answer to a mate still stalled after its nudge.
    fn recover_stalled(&self, id: &str) -> Result<()> {
        let quiet = {
            let inner = self.lock();
            let l = open_live(&inner, id)?;
            if l.derived.status != Status::Stalled {
                return Ok(());
            }
            now_ms() - l.last_activity_at
        };
        self.restart_stalled(id, quiet).map(|_| ())
    }

    /// A stalled mate, quiet for `quiet_ms`, gets a new session once, which
    /// picks up what the old one was given; one that stalls again after
    /// that is in `error` for the owner. `true` when it was restarted.
    fn restart_stalled(&self, id: &str, quiet_ms: i64) -> Result<bool> {
        let prev = {
            let mut inner = self.lock();
            let prev = open_live(&inner, id)?.stall_recoveries;
            if prev >= 1 {
                drop(inner);
                self.mark_dead(id, STALLED_AGAIN.into());
                return Ok(false);
            }
            let msg = insert_message(
                &mut inner,
                id,
                Role::System,
                EventKind::Chat,
                &format!(
                    "Quiet for {} minutes: restarting its session",
                    quiet_ms / 60_000
                ),
                None,
                None,
                None,
            )?;
            self.emit(StreamEvent::Message { message: msg });
            requeue_unanswered(&inner, id)?;
            Self::audit(&inner, "stall_restart", Some(id), "");
            prev
        };
        let restarted = self.restart_with(id, |_, _| Ok(Context::Replay { brief: None }));
        // `restart_with` starts a fresh `Live`; the count carries over.
        if let Some(l) = self.lock().live.get_mut(id) {
            l.stall_recoveries = prev + 1;
        }
        restarted.map(|_| true)
    }

    /// A handoff to mate `to`, stalled for `quiet_ms`, doesn't wait behind
    /// its wedged turn (the handoff itself would restart the stall clock):
    /// it is restarted now, or put in `error`, and the sender hears which.
    fn handoff_to_stalled(&self, to: &str, label: &str, quiet_ms: i64) -> String {
        match self.restart_stalled(to, quiet_ms) {
            Ok(true) => format!(
                "Handed to {label}. It was stalled, so ttyl restarted its session; \
                 the task waits for it there."
            ),
            Ok(false) => format!(
                "Handed to {label}, but it stalled again after an automatic restart, \
                 so the task waits until the owner restarts it. Tell the owner."
            ),
            Err(e) => {
                self.mark_dead(to, format!("could not restart the stalled session: {e:#}"));
                format!(
                    "Handed to {label}, but it was stalled and couldn't be restarted, \
                     so the task waits until the owner restarts it. Tell the owner."
                )
            }
        }
    }

    /// [`Core::restart`]. `between` runs once the old worker has stopped
    /// and what it left in its artifacts folders is published, and before
    /// the new one starts, so it can change the worker's files and the
    /// launch (a switch to a session in another workspace), and says what
    /// the new worker gets to pick the conversation up.
    fn restart_with(
        &self,
        id: &str,
        between: impl FnOnce(&mut Inner, &mut crate::engine::LaunchSpec) -> Result<Context>,
    ) -> Result<MateView> {
        // A restart ends a wrap-up in flight: it gets its fallback outcome,
        // and what was to follow runs first.
        open_live(&self.lock(), id)?;
        self.end_wrap_up(id, now_ms(), true);
        let (mut spec, settled, ended_turn) = {
            let mut inner = self.lock();
            let l = open_live(&inner, id)?;
            captain_coding::interrupt_mate(&inner.db, id, now_ms())?;
            let rec = l.rec.clone();
            // A sleeping mate starts again, so it needs room.
            let settled = match l.asleep {
                Some(_) => self.make_room(&mut inner, Some(id))?,
                None => None,
            };
            let spec = self.prepare_launch(&inner, &rec)?;
            let now = now_ms();
            let l = inner.live.get_mut(id).unwrap();
            // The worker's own word for its turn would come on the channel
            // dropped here.
            self.end_turn(l, id, now);
            let ended_turn = l.turn_ended.take();
            let channel = l.channel.take();
            let budget_paused = l.budget_paused.take();
            let budget_resumed_day = l.budget_resumed_day;
            *l = Live::new(rec, now);
            l.budget_paused = budget_paused;
            l.budget_resumed_day = budget_resumed_day;
            l.starting = true;
            drop(channel);
            Self::audit(&inner, "mate_restart", Some(id), "");
            (spec, settled, ended_turn)
        };
        if let Some(s) = settled {
            self.engine.stop(&s);
        }
        self.engine.stop(id);
        self.publish_folders(id, ended_turn.as_ref());
        let context = {
            let mut inner = self.lock();
            between(&mut inner, &mut spec).and_then(|c| {
                if let Context::Replay { brief } = &c {
                    let before = inner.seq;
                    let history = recent_transcript(&inner.db, id, 20)?;
                    queue_history(&mut inner, id, &history, "Your previous session ended.")?;
                    if let Some(b) = brief {
                        queue_note(&mut inner, id, b)?;
                    }
                    behind_context(&mut inner, id, before)?;
                }
                Ok(c)
            })
        };
        // Started even when `between` failed, so the mate isn't left down.
        if let Err(e) = self.start_session(&spec) {
            self.mark_dead(id, format!("could not start the session: {e:#}"));
        }
        context?;
        let mut inner = self.lock();
        self.refresh(&mut inner, id, true);
        Ok(Self::view(&inner, open_live(&inner, id)?))
    }

    /// Mates archived in the last 30 days, newest first, for reopening.
    pub fn archived(&self) -> Result<Vec<ArchivedMate>> {
        let inner = self.lock();
        let mut stmt = inner.db.prepare(
            "SELECT c.id, c.name, c.closed_at,
                    (SELECT text FROM messages m WHERE m.mate_id = c.id AND m.kind = 'chat'
                     ORDER BY seq DESC LIMIT 1)
             FROM mates c WHERE c.closed_at IS NOT NULL AND c.closed_at > ?1
               AND NOT EXISTS (SELECT 1 FROM captain_coders WHERE mate_id = c.id)
             ORDER BY c.closed_at DESC LIMIT 20",
        )?;
        let rows = stmt.query_map([now_ms() - REOPEN_WINDOW_MS], |r| {
            Ok(ArchivedMate {
                id: r.get(0)?,
                name: r.get(1)?,
                archived_at: r.get(2)?,
                last_message: r.get::<_, Option<String>>(3)?.map(|t| truncate(&t, 120)),
            })
        })?;
        let out: Vec<ArchivedMate> = rows.collect::<rusqlite::Result<_>>()?;
        Ok(out
            .into_iter()
            .filter(|c| !inner.live.contains_key(&c.id))
            .collect())
    }

    /// Reopens an archived mate: same history, a new worker with the last
    /// 20 messages as context, and the lowest free number.
    pub fn reopen(&self, id: &str) -> Result<MateView> {
        let (spec, settled) = {
            let mut inner = self.lock();
            if inner.live.contains_key(id) {
                return Err(CoreError::Conflict("that mate is still open".into()));
            }
            if captain_coding::is_coder(&inner.db, id) {
                return Err(CoreError::Conflict(
                    "start a new turn from the Captain panel".into(),
                ));
            }
            let row: Option<(Record, i64)> = inner
                .db
                .query_row(
                    &format!(
                        "SELECT {MATE_COLUMNS}, closed_at FROM mates
                         WHERE id = ?1 AND closed_at IS NOT NULL"
                    ),
                    [id],
                    |r| Ok((row_to_record(r)?, r.get("closed_at")?)),
                )
                .optional()?;
            let now = now_ms();
            let (mut rec, closed_at) = row
                .filter(|(_, at)| now - at < REOPEN_WINDOW_MS)
                .ok_or_else(|| {
                    CoreError::NotFound("no recently archived mate with that id".into())
                })?;
            let _ = closed_at;
            let settled = self.make_room(&mut inner, None)?;
            // Its old name may have been taken in the meantime.
            if let Some(n) = rec.name.clone() {
                if self
                    .check_name_in(&inner, &n, Some(id), [rec.workspace])
                    .is_err()
                {
                    rec.name = None;
                }
            }
            // Its own number is free again, so skip the reservation for it.
            inner
                .db
                .execute("UPDATE mates SET closed_at = NULL WHERE id = ?1", [id])?;
            self.follow(&inner, id, sessions::Follow::State(SessionState::Active))?;
            rec.number = pick_number(&inner, now)?;
            let used: HashSet<u32> = inner.live.values().map(|l| l.rec.slot).collect();
            if used.contains(&rec.slot) {
                rec.slot = (0..).find(|s| !used.contains(s)).unwrap();
            }
            rec.window = rec.window.map(|w| WindowState { open: false, ..w });
            inner.db.execute(
                "UPDATE mates SET number = ?2, slot = ?3, name = ?4, window = ?5 WHERE id = ?1",
                params![
                    id,
                    rec.number,
                    rec.slot,
                    rec.name,
                    rec.window.map(|w| serde_json::to_string(&w).unwrap())
                ],
            )?;
            // Anything left unanswered at close is part of the history now,
            // not a fresh request.
            inner.db.execute(
                "UPDATE messages SET delivered_at = COALESCE(delivered_at, ?2), answered_at = ?2
                 WHERE mate_id = ?1 AND answered_at IS NULL",
                params![id, now],
            )?;
            let history = recent_transcript(&inner.db, id, 20)?;
            let spec = self.prepare_launch(&inner, &rec)?;
            let mut live = Live::new(rec, now);
            live.starting = true;
            inner.live.insert(id.to_owned(), live);
            Self::audit(&inner, "mate_reopen", Some(id), "");
            queue_history(
                &mut inner,
                id,
                &history,
                "You were archived and have been reopened.",
            )?;
            (spec, settled)
        };
        if let Some(s) = settled {
            self.engine.stop(&s);
        }
        if let Err(e) = self.start_session(&spec) {
            self.mark_dead(id, format!("could not start the session: {e:#}"));
        }
        let mut inner = self.lock();
        self.refresh(&mut inner, id, true);
        Ok(Self::view(&inner, open_live(&inner, id)?))
    }

    pub fn attach_command(&self, id: &str) -> Result<Option<String>> {
        open_live(&self.lock(), id)?;
        Ok(self.engine.attach_command(id))
    }

    // ---- messages -------------------------------------------------------

    /// Sends a message, deduplicating retries by `req.idempotency_key` within
    /// `scope` (paired device id, or `""` for local Mac calls).
    pub fn send_idempotent(&self, scope: &str, req: SendMessage) -> Result<SendResult> {
        let Some(key) = req.idempotency_key.clone() else {
            return self.send(req);
        };
        Idempotency::validate(&key)?;
        let now = Instant::now();
        {
            let mut cache = self.idempotency.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(IdemValue::Send(cached)) = cache.get(scope, "send", &key, now) {
                return Ok(*cached);
            }
        }
        let out = self.send(req)?;
        let mut cache = self.idempotency.lock().unwrap_or_else(|e| e.into_inner());
        cache.put(
            scope,
            "send",
            &key,
            IdemValue::Send(Box::new(out.clone())),
            Instant::now(),
        );
        Ok(out)
    }

    pub fn send(&self, req: SendMessage) -> Result<SendResult> {
        let text = req.text.trim().to_owned();
        let attachments = check_attachments(&req.attachments)?;
        if text.is_empty() && attachments.is_empty() {
            return Err(CoreError::BadRequest("the message is empty".into()));
        }
        let named = req.targets.all || !req.targets.ids.is_empty() || !req.targets.names.is_empty();
        // For the project's backlog: no mate gets it until one picks it up.
        if let Some(n) = req.backlog.filter(|_| !named) {
            self.put_owners(n, &text, &attachments)?;
            return Ok(SendResult {
                group: None,
                deliveries: Vec::new(),
                created: Vec::new(),
                route: None,
            });
        }
        // Checked once, up front: a route that can't place it now still
        // keeps it (`routes.requested_model`) for a mate it starts later,
        // so a bad model must be refused before that row exists, not when
        // a later drain tick's `land_new` fails to create the mate.
        let model = match req.new_model.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(m) => Some(check_model(m)?),
        };
        // A routed message the fixed rules can't place waits for the router.
        let routed = req.route.filter(|_| !named);
        let (rule, mut targets, new_workspace) = match routed {
            Some(n) => match self.route_now(n, &text, &attachments, model.as_deref())? {
                router::Routed::To(rule, id) => (rule, vec![id], None),
                router::Routed::NoMate => (RouteRule::New, Vec::new(), Some(n)),
                router::Routed::Deciding(route) => {
                    return Ok(SendResult {
                        group: None,
                        deliveries: Vec::new(),
                        created: Vec::new(),
                        route: Some(*route),
                    })
                }
            },
            None => (
                RouteRule::from(req.via),
                self.resolve_targets(&req)?,
                req.new_workspace,
            ),
        };
        let mut created = Vec::new();
        if targets.is_empty() {
            // `@pm …` with no pm open starts the pm mate in its own profile.
            let profile = req
                .new_name
                .as_deref()
                .map(|n| n.trim().to_ascii_lowercase())
                .filter(|n| factory::is_role_profile(&self.cfg.profiles_dir, n));
            let view = self.create(CreateMate {
                profile,
                name: req.new_name.clone(),
                workspace: new_workspace,
                model: model.clone(),
                host: None,
            })?;
            created.push(view.id.clone());
            targets.push(view.id);
        }
        // `/clear` from any surface saves the session, for every agent,
        // instead of reaching the agent as its own command.
        if text == "/clear" && attachments.is_empty() {
            for id in &targets {
                self.switch_session(id, None)?;
            }
            return Ok(SendResult {
                group: None,
                deliveries: Vec::new(),
                created,
                route: None,
            });
        }

        let mut inner = self.lock();
        // Talking to a mate takes it out of Later and clears "back".
        for id in &targets {
            Self::engage(&mut inner, id);
        }
        // "your name is X" as the whole message renames directly.
        if targets.len() == 1 && attachments.is_empty() {
            if let Some(raw) = parse_rename(&text) {
                let id = targets[0].clone();
                let name = self.check_name(&inner, &raw, &id)?;
                let mut msg = insert_message(
                    &mut inner,
                    &id,
                    Role::User,
                    EventKind::Chat,
                    &text,
                    None,
                    None,
                    None,
                )?;
                inner.db.execute(
                    "UPDATE messages SET delivered_at = ?2, answered_at = ?2 WHERE id = ?1",
                    params![msg.id, now_ms()],
                )?;
                msg.route = Some(Box::new(routes::record(&inner, rule, routed, &msg)?));
                self.emit(StreamEvent::Message {
                    message: msg.clone(),
                });
                self.name_session(&inner, &id, &text)?;
                self.apply_rename(&mut inner, &id, Some(name));
                let view = Self::view(&inner, inner.live.get(&id).unwrap());
                self.emit(StreamEvent::Mate { mate: view });
                return Ok(SendResult {
                    group: None,
                    deliveries: vec![Delivery {
                        mate_id: id,
                        msg_id: msg.id,
                    }],
                    created,
                    route: None,
                });
            }
        }

        let group = (targets.len() > 1).then(|| new_id("g"));
        let recipients = group.as_ref().map(|_| {
            let mut labels: Vec<(u32, String)> = targets
                .iter()
                .filter_map(|t| inner.live.get(t))
                .map(|l| (l.rec.number, l.label()))
                .collect();
            labels.sort();
            labels
                .into_iter()
                .map(|(_, s)| s)
                .collect::<Vec<_>>()
                .join(", ")
        });
        let mut deliveries = Vec::new();
        let now = now_ms();
        let hold_until = if req.at_reset {
            self.usage()
                .limited_until
                .map(|t| t + usage::RESET_MARGIN_MS)
        } else {
            None
        };
        for id in &targets {
            let msg = self.deliver(
                &mut inner,
                id,
                EventKind::Chat,
                &text,
                &attachments,
                group.as_deref(),
                recipients.as_deref(),
                Some(About::Fixed(rule, routed, req.tone)),
                IntoSession::Current,
                hold_until,
                now,
            )?;
            if req.steer && hold_until.is_none() {
                // Right behind the event: a busy worker takes it into the
                // running turn, an idle one ignores it.
                if let Some(l) = inner.live.get(id) {
                    l.send(DaemonFrame::Steer {
                        msg_id: msg.id.clone(),
                    });
                }
            }
            deliveries.push(Delivery {
                mate_id: id.clone(),
                msg_id: msg.id,
            });
        }
        Self::audit(
            &inner,
            "message_in",
            None,
            &format!("to {} ({} chars)", targets.join(","), text.len()),
        );
        Ok(SendResult {
            group,
            deliveries,
            created,
            route: None,
        })
    }

    /// Stores an owner message for one mate in session `into`, publishes it
    /// and sends it to the session if its channel is connected.
    /// A message for a session that isn't
    /// the mate's current one waits there; the caller runs
    /// [`Core::switch_due`] once the lock is free.
    #[allow(clippy::too_many_arguments)]
    fn deliver(
        &self,
        inner: &mut Inner,
        id: &str,
        kind: EventKind,
        text: &str,
        attachments: &[Attachment],
        group: Option<&str>,
        recipients: Option<&str>,
        about: Option<About>,
        into: IntoSession,
        hold_until: Option<i64>,
        now: i64,
    ) -> Result<MessageView> {
        if captain_coding::is_coder(&inner.db, id) {
            return Err(CoreError::Conflict(
                "send coding work from the Captain panel".into(),
            ));
        }
        let mut msg = insert_message(inner, id, Role::User, kind, text, group, recipients, None)?;
        if let Some(l) = inner.live.get_mut(id) {
            l.timing.asked();
        }
        let elsewhere = match &into {
            IntoSession::Current => None,
            // A session the owner has since given another mate
            // (core/sessions.rs, `reassign_session`) holds nothing for this
            // one: its current session does.
            IntoSession::Session(s) => {
                let mine: bool = inner.db.query_row(
                    "SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ?1 AND mate_id = ?2)",
                    params![s, id],
                    |r| r.get(0),
                )?;
                mine.then(|| s.clone())
            }
            IntoSession::New { workspace, title } => {
                let rec = &inner.live[id].rec;
                let n = rec.starts_in(*workspace);
                let s = sessions::start(&inner.db, rec, n, now, sessions::Start::Waiting(title))?;
                self.publish_session_id(inner, &s)?;
                Some(s)
            }
        };
        if let Some(s) = elsewhere {
            inner.db.execute(
                "UPDATE messages SET session_id = ?2 WHERE id = ?1",
                params![msg.id, s],
            )?;
            inner.db.execute(
                "UPDATE sessions SET updated_at = ?2 WHERE id = ?1",
                params![s, msg.created_at],
            )?;
            msg.session = Some(s);
        }
        if let Some(t) = hold_until {
            inner.db.execute(
                "UPDATE messages SET hold_until = ?2 WHERE id = ?1",
                params![msg.id, t],
            )?;
        }
        store_attachments(&inner.db, &mut msg, attachments)?;
        match about {
            Some(About::Routine(r)) => {
                inner.db.execute(
                    "UPDATE messages SET routine_id = ?2 WHERE id = ?1",
                    params![msg.id, r],
                )?;
                msg.routine = Some(r);
            }
            Some(About::Artifact(a)) => {
                inner.db.execute(
                    "UPDATE messages SET artifact_id = ?2, artifact_version = ?3 WHERE id = ?1",
                    params![msg.id, a.id, a.version],
                )?;
                msg.artifact = Some(a);
            }
            Some(About::MemoryPass(p)) => {
                inner.db.execute(
                    "UPDATE messages SET kind = 'memory_pass' WHERE id = ?1",
                    [&msg.id],
                )?;
                inner.db.execute(
                    "UPDATE memory_passes SET msg_id = ?2 WHERE id = ?1",
                    params![p, msg.id],
                )?;
                msg.memory_pass = Some(consolidate::view(&inner.db, &p)?);
            }
            Some(About::Fixed(rule, routed, tone)) => {
                if let Some(tone) = tone {
                    inner.db.execute(
                        "UPDATE messages SET tone = ?2 WHERE id = ?1",
                        params![msg.id, call::tone_word(tone)],
                    )?;
                }
                msg.route = Some(Box::new(routes::record(inner, rule, routed, &msg)?))
            }
            Some(About::Route(route)) => {
                msg.route = Some(Box::new(routes::link(&inner.db, &route, &msg)?))
            }
            Some(About::Reassign(old, n, decision)) => {
                msg.route = Some(Box::new(routes::replace(inner, &old, n, &msg, decision)?))
            }
            None => {}
        }
        // Artifacts and messages for other sessions leave the current title alone.
        let name_session =
            kind == EventKind::Chat && msg.artifact.is_none() && into == IntoSession::Current;
        self.publish_delivery(inner, &msg, kind, name_session, hold_until, now)?;
        Ok(msg)
    }

    /// Publishes an already stored message and tries to flush it to the worker.
    fn publish_delivery(
        &self,
        inner: &mut Inner,
        msg: &MessageView,
        kind: EventKind,
        name_session: bool,
        hold_until: Option<i64>,
        now: i64,
    ) -> rusqlite::Result<()> {
        let id = &msg.mate_id;
        let text = &msg.text;
        if kind == EventKind::Chat && !text.trim_start().starts_with('/') {
            crew_waits::answered(&inner.db, id, msg.session.as_deref(), text);
        }
        let l = inner.live.get_mut(id).unwrap();
        l.last_user_msg_at = Some(now);
        l.last_activity_at = now;
        l.nudged_at = None;
        self.emit(StreamEvent::Message {
            message: msg.clone(),
        });
        if name_session {
            self.name_session(inner, id, text)?;
        }
        self.unsettle(inner, id)?;
        let paused = inner
            .live
            .get(id)
            .is_some_and(|l| inner.is_mate_budget_paused(l));
        if hold_until.is_none() && !paused {
            self.wake(inner, id);
            self.revive(inner, id);
        }
        self.flush(inner, id)?;
        self.refresh(inner, id, false);
        Ok(())
    }

    fn resolve_targets(&self, req: &SendMessage) -> Result<Vec<String>> {
        let inner = self.lock();
        let open = || inner.live.values().filter(|l| !l.closing);
        let mut out: Vec<String> = Vec::new();
        let mut push = |id: &str| {
            if !out.iter().any(|x| x == id) {
                out.push(id.to_owned());
            }
        };
        if req.targets.all {
            // `@all` is the mates, not their helpers.
            let mut all: Vec<&Live> = open()
                .filter(|l| {
                    l.rec.parent.is_none() && !captain_coding::is_coder(&inner.db, &l.rec.id)
                })
                .collect();
            all.sort_by_key(|l| l.rec.number);
            for l in all {
                push(&l.rec.id);
            }
        }
        for id in &req.targets.ids {
            open_live(&inner, id)?;
            push(id);
        }
        for name in &req.targets.names {
            let lower = name.trim().to_ascii_lowercase();
            let l = open()
                .find(|l| l.rec.name.as_deref() == Some(&lower))
                .ok_or_else(|| CoreError::NotFound(format!("no open mate named `{lower}`")))?;
            push(&l.rec.id);
        }
        Ok(out)
    }

    pub fn messages(&self, id: &str, before: Option<i64>, limit: u32) -> Result<Vec<MessageView>> {
        let inner = self.lock();
        let exists: Option<String> = inner
            .db
            .query_row("SELECT id FROM mates WHERE id = ?1", [id], |r| r.get(0))
            .optional()?;
        if exists.is_none() {
            return Err(CoreError::NotFound(format!("no mate `{id}`")));
        }
        let mut stmt = inner.db.prepare(&format!(
            "{SELECT_MESSAGES} WHERE m.mate_id = ?1 AND m.kind != 'system' AND m.seq < ?2
               AND NOT ({WAITS_TO_SHOW})
             ORDER BY m.seq DESC LIMIT ?3"
        ))?;
        let rows = stmt.query_map(
            params![id, before.unwrap_or(i64::MAX), limit.min(500)],
            row_to_message,
        )?;
        let mut out: Vec<MessageView> = rows.collect::<rusqlite::Result<_>>()?;
        out.reverse();
        Ok(out)
    }

    // ---- approvals ------------------------------------------------------

    pub fn approvals(&self) -> Result<Vec<ApprovalView>> {
        let inner = self.lock();
        let mut stmt = inner.db.prepare(
            "SELECT a.id, a.mate_id, a.tool_name, a.description, a.input_preview, a.created_at,
                    a.folder, a.changes, a.reaches
             FROM approvals a JOIN mates c ON c.id = a.mate_id
             WHERE a.resolved_at IS NULL AND c.closed_at IS NULL ORDER BY a.created_at",
        )?;
        let rows = stmt.query_map([], row_to_approval)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The folder an "always allow" rule for this ask would key on, or
    /// `None` when the ask isn't eligible for one: it reached past its
    /// folder, it has no folder, or its tool name is too coarse to scope a
    /// rule by (issue #608 review). Only Claude Code's own file-editing
    /// tools pass; Codex and ACP map their edit calls onto `Edit`, the one
    /// name they share with it. `Bash`, ACP's bare `tool`/`other` kinds and
    /// MCP tool calls never do: "always" on one of those would allow the
    /// wrong amount for how little the name says.
    fn always_allow_folder(
        tool_name: &str,
        folder: &Option<String>,
        reaches: &Option<String>,
    ) -> Option<String> {
        const ALWAYS_ALLOW_TOOLS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];
        if reaches.is_some() || !ALWAYS_ALLOW_TOOLS.contains(&tool_name) {
            return None;
        }
        match folder {
            Some(f) if !f.is_empty() => Some(f.clone()),
            _ => None,
        }
    }

    pub fn answer(&self, approval_id: &str, behavior: Behavior) -> Result<()> {
        struct PendingApproval {
            mate_id: String,
            request_id: String,
            tool_name: String,
            folder: Option<String>,
            reaches: Option<String>,
        }
        let mut inner = self.lock();
        let row: Option<PendingApproval> = inner
            .db
            .query_row(
                "SELECT mate_id, request_id, tool_name, folder, reaches
                 FROM approvals WHERE id = ?1 AND resolved_at IS NULL",
                [approval_id],
                |r| {
                    Ok(PendingApproval {
                        mate_id: r.get(0)?,
                        request_id: r.get(1)?,
                        tool_name: r.get(2)?,
                        folder: r.get(3)?,
                        reaches: r.get(4)?,
                    })
                },
            )
            .optional()?;
        let PendingApproval {
            mate_id,
            request_id,
            tool_name,
            folder,
            reaches,
        } = row.ok_or_else(|| CoreError::NotFound("that approval is no longer pending".into()))?;
        let l = open_live(&inner, &mate_id)?;
        if !l.send(DaemonFrame::PermissionVerdict {
            request_id,
            behavior,
        }) {
            return Err(CoreError::Conflict(
                "the mate's channel is offline; answer in its terminal".into(),
            ));
        }
        let b = match behavior {
            Behavior::Allow => "allow",
            Behavior::Deny => "deny",
            Behavior::Always => "always",
        };
        if behavior == Behavior::Always {
            if let Some(rule_folder) = Self::always_allow_folder(&tool_name, &folder, &reaches) {
                inner.db.execute(
                    "INSERT OR REPLACE INTO permission_rules (mate_id, tool_name, folder, created_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![mate_id, tool_name, rule_folder, now_ms()],
                )?;
            }
        }
        inner.db.execute(
            "UPDATE approvals SET resolved_at = ?2, behavior = ?3 WHERE id = ?1",
            params![approval_id, now_ms(), b],
        )?;
        Self::audit(&inner, "approval", Some(&mate_id), b);
        self.emit(StreamEvent::ApprovalResolved {
            id: approval_id.into(),
            mate_id: mate_id.clone(),
            behavior: Some(behavior),
        });
        inner.live.get_mut(&mate_id).unwrap().last_activity_at = now_ms();
        self.refresh(&mut inner, &mate_id, false);
        Ok(())
    }

    // ---- files ----------------------------------------------------------

    /// A file `mate_id` sent, as `send_file` keeps it, for tests.
    #[cfg(test)]
    pub(crate) fn seed_file(&self, mate_id: &str, name: &str, path: &Path) -> String {
        let id = crate::util::new_id("f");
        let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) as i64;
        self.lock()
            .db
            .execute(
                "INSERT INTO files (id, mate_id, name, size, path, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    id,
                    mate_id,
                    name,
                    size,
                    path.display().to_string(),
                    now_ms()
                ],
            )
            .unwrap();
        id
    }

    pub fn file(&self, file_id: &str) -> Result<(String, PathBuf)> {
        let inner = self.lock();
        inner
            .db
            .query_row(
                "SELECT name, path FROM files WHERE id = ?1",
                [file_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        PathBuf::from(r.get::<_, String>(1)?),
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound("no such file".into()))
    }

    /// A sent file as an image preview, like an attachment's. Its bytes sit
    /// at `files/<id>` with no extension, so its name decides the mime.
    pub fn file_preview(&self, file_id: &str) -> Result<ttyl_api::api::Preview> {
        let (name, path) = self.file(file_id)?;
        let mime = image_mime(Path::new(&name))
            .ok_or_else(|| CoreError::BadRequest("previews are for images only".into()))?;
        let meta = std::fs::metadata(&path)
            .map_err(|_| CoreError::NotFound(format!("can't find {}", path.display())))?;
        if !meta.is_file() || meta.len() > MAX_IMAGE_BYTES {
            return Err(CoreError::BadRequest(
                "that image is too big to preview".into(),
            ));
        }
        Ok(ttyl_api::api::Preview {
            mime: mime.into(),
            data_b64: base64::engine::general_purpose::STANDARD.encode(std::fs::read(&path)?),
        })
    }

    /// Rates a mate's reply, or clears its rating, and tells every client.
    /// The stream gets `MessageRated`, not the message again: a repeated
    /// `Message` would read as a new reply and notify or speak.
    pub fn rate_message(&self, msg_id: &str, rating: Option<Rating>) -> Result<MessageView> {
        let inner = self.lock();
        let role: String = inner
            .db
            .query_row("SELECT role FROM messages WHERE id = ?1", [msg_id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("no message {msg_id}")))?;
        if role != "mate" {
            return Err(CoreError::BadRequest(
                "only a mate's reply takes a rating".into(),
            ));
        }
        let value = rating.map(|r| match r {
            Rating::Up => "up",
            Rating::Down => "down",
        });
        inner.db.execute(
            "UPDATE messages SET rating = ?2 WHERE id = ?1",
            params![msg_id, value],
        )?;
        let message = inner.db.query_row(
            &format!("{SELECT_MESSAGES} WHERE m.id = ?1"),
            [msg_id],
            row_to_message,
        )?;
        self.emit(StreamEvent::MessageRated {
            id: message.id.clone(),
            mate_id: message.mate_id.clone(),
            rating: message.rating,
        });
        Ok(message)
    }

    /// The file behind one of a message's attachments, by its place in the
    /// list, for the phone to show. Only paths the owner attached to that
    /// message, or to their line of a Captain chat (a reply's file chip),
    /// and never a folder.
    pub fn message_attachment(&self, msg_id: &str, index: usize) -> Result<(String, PathBuf)> {
        let raw: Option<String> = {
            let inner = self.lock();
            let mut found = inner
                .db
                .query_row(
                    "SELECT attachments FROM messages WHERE id = ?1",
                    [msg_id],
                    |r| r.get(0),
                )
                .optional()?;
            if found.is_none() {
                found = inner
                    .db
                    .query_row(
                        "SELECT attachments FROM router_chat WHERE id = ?1 AND role = 'owner'",
                        [msg_id],
                        |r| r.get(0),
                    )
                    .optional()?;
            }
            found.ok_or_else(|| CoreError::NotFound("no such message".into()))?
        };
        let list: Vec<Attachment> = raw
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let a = list
            .into_iter()
            .nth(index)
            .ok_or_else(|| CoreError::NotFound("no such attachment".into()))?;
        if a.kind == AttachmentKind::Folder {
            return Err(CoreError::BadRequest("folders can't be opened here".into()));
        }
        let path = PathBuf::from(&a.path);
        let meta = std::fs::metadata(&path)
            .map_err(|_| CoreError::NotFound(format!("{} is gone", a.name)))?;
        if !meta.is_file() {
            return Err(CoreError::BadRequest("folders can't be opened here".into()));
        }
        if meta.len() > MAX_SHOWN_BYTES {
            return Err(CoreError::BadRequest(format!(
                "{} is too big to open on the phone",
                a.name
            )));
        }
        Ok((a.name, path))
    }

    /// An attached image's bytes, for the app's thumbnail. Only image files
    /// up to the model's limit; anything else is refused.
    pub fn preview(&self, path: &str) -> Result<ttyl_api::api::Preview> {
        let path = Path::new(path.trim());
        let mime = image_mime(path)
            .filter(|_| path.is_absolute())
            .ok_or_else(|| CoreError::BadRequest("previews are for attached images only".into()))?;
        let meta = std::fs::metadata(path)
            .map_err(|_| CoreError::NotFound(format!("can't find {}", path.display())))?;
        if !meta.is_file() || meta.len() > MAX_IMAGE_BYTES {
            return Err(CoreError::BadRequest(
                "that image is too big to preview".into(),
            ));
        }
        let data = std::fs::read(path)?;
        Ok(ttyl_api::api::Preview {
            mime: mime.into(),
            data_b64: base64::engine::general_purpose::STANDARD.encode(data),
        })
    }

    /// A phone's preview: only an image under ttyld's uploads, which is
    /// where everything a phone sends lands. Other files on the Mac stay
    /// out of its reach.
    pub fn preview_upload(&self, path: &str) -> Result<ttyl_api::api::Preview> {
        let uploads = self.cfg.data_dir.join("uploads").canonicalize().ok();
        let real = Path::new(path.trim())
            .canonicalize()
            .ok()
            .filter(|p| uploads.as_ref().is_some_and(|u| p.starts_with(u)))
            .ok_or_else(|| {
                CoreError::BadRequest("a phone previews only what was uploaded".into())
            })?;
        self.preview(&real.to_string_lossy())
    }

    /// Saves a pasted image or file, deduplicating retries by `req.idempotency_key`
    /// within `scope` (paired device id, or `""` for local Mac calls).
    pub fn upload_idempotent(
        &self,
        scope: &str,
        req: &ttyl_api::api::Upload,
    ) -> Result<Attachment> {
        let Some(key) = req.idempotency_key.as_deref() else {
            return self.upload(&req.name, &req.data_b64);
        };
        Idempotency::validate(key)?;
        let now = Instant::now();
        {
            let mut cache = self.idempotency.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(IdemValue::Upload(cached)) = cache.get(scope, "upload", key, now) {
                return Ok(cached);
            }
        }
        let out = self.upload(&req.name, &req.data_b64)?;
        let mut cache = self.idempotency.lock().unwrap_or_else(|e| e.into_inner());
        cache.put(
            scope,
            "upload",
            key,
            IdemValue::Upload(out.clone()),
            Instant::now(),
        );
        Ok(out)
    }

    /// Saves a pasted image or file so it can be attached by path. Kept
    /// owner-only in ttyld's data folder.
    pub fn upload(&self, name: &str, data_b64: &str) -> Result<Attachment> {
        let data = base64::engine::general_purpose::STANDARD
            .decode(data_b64.trim())
            .map_err(|_| CoreError::BadRequest("the upload isn't valid base64".into()))?;
        if data.len() > MAX_UPLOAD_BYTES {
            return Err(CoreError::BadRequest(format!(
                "uploads are limited to {} MB",
                MAX_UPLOAD_BYTES / (1024 * 1024)
            )));
        }
        let name = Path::new(name)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.is_empty() && n != "." && n != "..")
            .unwrap_or_else(|| "pasted.png".into());
        // Its own folder keeps the name readable and unique.
        let dir = self.cfg.data_dir.join("uploads").join(new_id("u"));
        std::fs::create_dir_all(&dir).map_err(anyhow::Error::from)?;
        let path = dir.join(&name);
        {
            use std::io::Write;
            let mut f = crate::util::private_file()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(anyhow::Error::from)?;
            f.write_all(&data).map_err(anyhow::Error::from)?;
        }
        let mut out = check_attachments(&[AttachIn {
            path: path.display().to_string(),
        }])?;
        Ok(out.remove(0))
    }

    // ---- channel side ---------------------------------------------------

    /// Whether a worker that says the ttyld with process id `daemon` started
    /// it may be this mate's (see [`crate::engine::Engine::owns`]).
    pub fn owns_worker(&self, mate_id: &str, daemon: Option<u32>) -> bool {
        self.engine.owns(mate_id, daemon)
    }

    /// Authenticates a channel. Returns a connection number used to tell a
    /// stale socket from the current one.
    pub fn channel_hello(
        &self,
        mate_id: &str,
        secret: &str,
        tx: mpsc::UnboundedSender<DaemonFrame>,
    ) -> Option<u64> {
        let mut inner = self.lock();
        let conn = inner.next_conn;
        let l = inner.live.get_mut(mate_id)?;
        if !secrets_match(&l.rec.secret, secret) {
            return None;
        }
        let _ = tx.send(DaemonFrame::Welcome {
            mate_id: mate_id.into(),
            model_generation: Some(
                self.agents
                    .generation(crate::agents::agent_of(l.rec.model.as_deref()).id),
            ),
        });
        let _ = tx.send(settings_frame(&l.rec));
        l.channel = Some((conn, tx));
        l.ever_connected = true;
        // A session that started for any reason is awake.
        l.asleep = None;
        // A new session starts with an empty queue of its own.
        l.waiting.clear();
        l.disconnected_since = None;
        l.session_dead = None;
        l.last_activity_at = now_ms();
        inner.next_conn += 1;
        Self::audit(&inner, "channel_connect", Some(mate_id), "");
        self.mark_step(&mut inner, mate_id, stats::Step::Connected);
        // A restarted worker may have missed the event that carried its claim's
        // epoch; tell it the current one so its fenced calls aren't refused (#910).
        if let Some((epoch, _, _)) = crew_claims::held(&inner.db, mate_id) {
            if let Some(l) = inner.live.get(mate_id) {
                l.send(DaemonFrame::Claim { epoch });
            }
        }
        // The workspace's context goes first, before any queued message.
        workspaces::push_context(&mut inner, mate_id);
        let _ = self.flush(&mut inner, mate_id);
        self.refresh(&mut inner, mate_id, false);
        Some(conn)
    }

    pub fn channel_closed(&self, mate_id: &str, conn: u64) {
        let mut inner = self.lock();
        let Some(l) = inner.live.get_mut(mate_id) else {
            return;
        };
        if l.channel.as_ref().map(|c| c.0) != Some(conn) {
            return;
        }
        l.channel = None;
        l.disconnected_since = Some(now_ms());
        // The worker says again what still runs once it is back
        // (core/background.rs); a new one has nothing running.
        l.background.clear();
        // Its worker's tool call went with it; a beat after a reconnect
        // brings it back. Clients show it, so its end goes out.
        let had_busy = l.busy.take().is_some();
        self.end_turn(l, mate_id, now_ms());
        self.subagents_lost(&mut inner, mate_id);
        if captain_coding::is_coder(&inner.db, mate_id) {
            self.resolve_in_terminal(&mut inner, mate_id);
            if let Err(e) = captain_coding::interrupt_mate(&inner.db, mate_id, now_ms()) {
                tracing::warn!("could not interrupt Captain coding turn: {e}");
            }
        }
        // Undelivered-but-sent messages go out again on reconnect; a
        // wrap-up's prompt doesn't, since the wrap-up ends here.
        let _ = inner.db.execute(
            "UPDATE messages SET delivered_at = NULL
             WHERE mate_id = ?1 AND role = 'user' AND answered_at IS NULL AND kind != 'wrap_up'",
            [mate_id],
        );
        self.refresh(&mut inner, mate_id, had_busy);
        drop(inner);
        self.publish_artifact_folder(mate_id);
        self.settle_wrap_up(mate_id, now_ms());
    }

    /// Handles one frame from an authenticated channel. Returns the ack to
    /// send back, if the frame asked for one.
    pub fn channel_frame(
        self: &Arc<Self>,
        mate_id: &str,
        conn: u64,
        frame: ChannelFrame,
    ) -> Option<DaemonFrame> {
        if let ChannelFrame::ModelDispatch {
            req,
            msg_id,
            waiting,
        } = &frame
        {
            let mut inner = self.lock();
            let l = inner.live.get(mate_id)?;
            if l.channel.as_ref().map(|c| c.0) != Some(conn) {
                return None;
            }
            return Some(
                match self.on_model_dispatch(&mut inner, mate_id, msg_id, waiting) {
                    Ok(generation) => DaemonFrame::Answer {
                        req: *req,
                        text: generation.map_or_else(|| "held".into(), |g| g.to_string()),
                    },
                    Err(e) => DaemonFrame::Ack {
                        req: *req,
                        ok: false,
                        error: Some(e.to_string()),
                        artifact: None,
                    },
                },
            );
        }
        // The hub runs this one off the async threads (it fetches); tests
        // come through here.
        if let ChannelFrame::StartBranch { req, name } = frame {
            return Some(self.on_start_branch(mate_id, conn, req, &name));
        }
        if let ChannelFrame::BuildSlot {
            req,
            action,
            command,
            token,
        } = frame
        {
            return Some(self.on_build_slot(
                mate_id,
                conn,
                req,
                &action,
                command.as_deref(),
                token.as_deref(),
            ));
        }
        // Command output comes often: it takes the lock only to check the
        // worker, and skips the refresh a state change needs.
        if let ChannelFrame::StepOutput { req, id, chunk } = frame {
            {
                let mut inner = self.lock();
                let l = inner.live.get_mut(mate_id)?;
                if l.channel.as_ref().map(|c| c.0) != Some(conn) {
                    return None;
                }
                l.last_activity_at = now_ms();
                l.nudged_at = None;
            }
            let result = self.step_outputs.append(mate_id, &id, &chunk);
            return Some(DaemonFrame::Ack {
                req,
                ok: result.is_ok(),
                error: result.err(),
                artifact: None,
            });
        }
        // A call's input as the model writes it: the live canvas draws it.
        if let ChannelFrame::StepInput {
            req,
            id,
            tool,
            path,
            field,
            append,
            end,
        } = frame
        {
            let input = artifact_drafts::StepInput {
                id,
                tool,
                path,
                field,
                append,
                end,
            };
            return self.on_step_input(mate_id, conn, req, input);
        }
        // Helpers (core/helpers.rs) start and close mates, so they run
        // without the lock held.
        if matches!(
            frame,
            ChannelFrame::StartHelper { .. }
                | ChannelFrame::MessageHelper { .. }
                | ChannelFrame::CloseHelper { .. }
        ) {
            {
                let mut inner = self.lock();
                let current = inner
                    .live
                    .get(mate_id)
                    .and_then(|l| l.channel.as_ref())
                    .map(|c| c.0);
                if current != Some(conn) {
                    return None;
                }
                let l = inner.live.get_mut(mate_id).unwrap();
                l.last_activity_at = now_ms();
                l.nudged_at = None;
            }
            let (req, result) = match frame {
                ChannelFrame::StartHelper {
                    req,
                    task,
                    name,
                    model,
                    agent_type,
                } => (
                    req,
                    self.on_start_helper(
                        mate_id,
                        ttyl_api::api::StartHelper {
                            task,
                            name,
                            model,
                            agent_type,
                        },
                    ),
                ),
                ChannelFrame::MessageHelper { req, helper, text } => {
                    (req, self.on_message_helper(mate_id, &helper, &text))
                }
                ChannelFrame::CloseHelper { req, helper } => {
                    (req, self.on_close_helper(mate_id, &helper))
                }
                _ => unreachable!(),
            };
            return Some(match result {
                Ok(text) => DaemonFrame::Answer { req, text },
                Err(e) => DaemonFrame::Ack {
                    req,
                    ok: false,
                    error: Some(e),
                    artifact: None,
                },
            });
        }
        if let ChannelFrame::Handoff {
            req,
            to,
            task,
            context,
            needs,
            epoch,
            cwd,
            keep,
        } = frame
        {
            {
                let mut inner = self.lock();
                if inner
                    .live
                    .get(mate_id)
                    .and_then(|l| l.channel.as_ref())
                    .map(|c| c.0)
                    == Some(conn)
                {
                    let l = inner.live.get_mut(mate_id).unwrap();
                    l.last_activity_at = now_ms();
                    l.nudged_at = None;
                    self.resolve_in_terminal(&mut inner, mate_id);
                }
            }
            let result = self.on_handoff(
                mate_id,
                conn,
                &to,
                &task,
                context.as_deref(),
                &needs,
                epoch,
                cwd.as_deref(),
                keep,
            )?;
            return Some(match result {
                // A proposal's answer: the task waits for the owner.
                Ok(Some(text)) => DaemonFrame::Answer { req, text },
                Ok(None) => DaemonFrame::Ack {
                    req,
                    ok: true,
                    error: None,
                    artifact: None,
                },
                Err(e) => DaemonFrame::Ack {
                    req,
                    ok: false,
                    error: Some(e),
                    artifact: None,
                },
            });
        }
        // Pulling from a stage queue answers with what it took (#563).
        if let ChannelFrame::Next { req, epoch } = frame {
            {
                let inner = self.lock();
                let current = inner
                    .live
                    .get(mate_id)
                    .and_then(|l| l.channel.as_ref())
                    .map(|c| c.0);
                if current != Some(conn) {
                    return None;
                }
            }
            return Some(match self.on_next(mate_id, epoch) {
                Ok(text) => DaemonFrame::Answer { req, text },
                Err(e) => DaemonFrame::Ack {
                    req,
                    ok: false,
                    error: Some(e),
                    artifact: None,
                },
            });
        }
        if let ChannelFrame::Delegate {
            req,
            epoch,
            assignments,
        } = frame
        {
            tokio::spawn(Arc::clone(self).on_delegate(
                mate_id.to_owned(),
                conn,
                req,
                epoch,
                assignments,
            ));
            return None;
        }
        // What the Crew Feed held, from the log: a read, no waiting (#667).
        if let ChannelFrame::Feed { req, why } = frame {
            let current = self
                .lock()
                .live
                .get(mate_id)
                .and_then(|l| l.channel.as_ref())
                .map(|c| c.0);
            if current != Some(conn) {
                return None;
            }
            return Some(match self.feed_text(mate_id, why) {
                Ok(text) => DaemonFrame::Answer { req, text },
                Err(e) => DaemonFrame::Ack {
                    req,
                    ok: false,
                    error: Some(e),
                    artifact: None,
                },
            });
        }
        // Publishing takes the lock itself.
        if let ChannelFrame::Artifact {
            req,
            path,
            title,
            data_b64,
        } = frame
        {
            return self.on_artifact(mate_id, conn, req, &path, title.as_deref(), &data_b64);
        }
        // A consult waits seconds for a quick call: off the reader. Its
        // answer goes back on this connection (core/consult.rs).
        if let ChannelFrame::Consult {
            req,
            mate,
            question,
        } = frame
        {
            tokio::spawn(Arc::clone(self).on_consult(
                mate_id.to_owned(),
                conn,
                req,
                mate,
                question,
            ));
            return None;
        }
        if let ChannelFrame::Busy {
            req,
            tool,
            since,
            working,
        } = frame
        {
            // A beat is no sign of life: it comes while the agent itself may
            // be stuck, so only its tool's work holds the stall off. The
            // tool ending is one: the worker saw its result reach the
            // agent. Without it, a build longer than STALL_AFTER_MS would
            // read as stalled the moment it ends, before the model streams
            // again.
            let mut inner = self.lock();
            let l = inner.live.get_mut(mate_id)?;
            if l.channel.as_ref().map(|c| c.0) != Some(conn) {
                return None;
            }
            let now = now_ms();
            if tool.is_none() {
                l.last_activity_at = now;
                l.nudged_at = None;
            }
            let shown = l.busy.as_ref().map(busy_view);
            l.busy = tool.map(|tool| {
                let since = since.unwrap_or(now);
                let before = l.busy.take().filter(|b| b.since == since && b.tool == tool);
                status::Busy {
                    tool: truncate(&tool, 200),
                    since,
                    heard_at: now,
                    worked_at: if working {
                        Some(now)
                    } else {
                        before.and_then(|b| b.worked_at)
                    },
                }
            });
            if working {
                l.nudged_at = None;
            }
            // Clients show the tool, so a change to it goes out.
            let changed = l.busy.as_ref().map(busy_view) != shown;
            self.refresh(&mut inner, mate_id, changed);
            return Some(DaemonFrame::Ack {
                req,
                ok: true,
                error: None,
                artifact: None,
            });
        }
        if let ChannelFrame::Crew { req } = frame {
            let inner = self.lock();
            let current = inner
                .live
                .get(mate_id)
                .and_then(|l| l.channel.as_ref())
                .map(|c| c.0);
            if current != Some(conn) {
                return None;
            }
            return Some(match factory::crew_status(&inner, mate_id) {
                Ok(text) => DaemonFrame::Answer { req, text },
                Err(e) => DaemonFrame::Ack {
                    req,
                    ok: false,
                    error: Some(e),
                    artifact: None,
                },
            });
        }
        if let ChannelFrame::Recall { req, query, scope } = frame {
            let inner = self.lock();
            let current = inner
                .live
                .get(mate_id)
                .and_then(|l| l.channel.as_ref())
                .map(|c| c.0);
            if current != Some(conn) {
                return None;
            }
            let found = self.recall(&inner, mate_id, &query, scope);
            self.note_talk(
                &inner,
                TalkKind::Recall,
                mate_id,
                None,
                &query,
                found.is_ok(),
            );
            return Some(match found {
                Ok(text) => DaemonFrame::Answer { req, text },
                Err(e) => DaemonFrame::Ack {
                    req,
                    ok: false,
                    error: Some(e),
                    artifact: None,
                },
            });
        }
        // Reads the mate's folders, so not under the lock.
        if let ChannelFrame::Studio { req, open, note } = frame {
            let current = self
                .lock()
                .live
                .get(mate_id)
                .and_then(|l| l.channel.as_ref())
                .map(|c| c.0);
            if current != Some(conn) {
                return None;
            }
            return Some(
                match self.on_studio(mate_id, open.as_deref(), note.as_deref()) {
                    Ok(text) => DaemonFrame::Answer { req, text },
                    Err(e) => DaemonFrame::Ack {
                        req,
                        ok: false,
                        error: Some(e),
                        artifact: None,
                    },
                },
            );
        }
        if let ChannelFrame::ReadBox {
            req,
            mate,
            limit,
            session,
        } = frame
        {
            let mut inner = self.lock();
            let current = inner
                .live
                .get(mate_id)
                .and_then(|l| l.channel.as_ref())
                .map(|c| c.0);
            if current != Some(conn) {
                return None;
            }
            let read = read_box(&inner, mate_id, &mate, limit, session.as_deref());
            let to = open_mate(&inner, mate_id, &mate).ok();
            let shown = limit.unwrap_or(READ_BOX_DEFAULT).clamp(1, READ_BOX_MAX);
            let summary = match session.as_deref() {
                Some(s) => format!("latest {shown} messages of session {}", s.trim()),
                None => format!("latest {shown} messages"),
            };
            let stored = self.note_talk(
                &inner,
                TalkKind::ReadBox,
                mate_id,
                to.as_deref(),
                &summary,
                read.is_ok(),
            );
            if let Some(to) = to.as_deref() {
                self.instant_read_box(&mut inner, mate_id, to, &summary, read.is_ok(), stored);
            }
            return Some(match read {
                Ok(text) => DaemonFrame::Answer { req, text },
                Err(e) => DaemonFrame::Ack {
                    req,
                    ok: false,
                    error: Some(e),
                    artifact: None,
                },
            });
        }
        let ((req, result), flush_router) = {
            let mut inner = self.lock();
            let current = inner
                .live
                .get(mate_id)
                .and_then(|l| l.channel.as_ref())
                .map(|c| c.0);
            if current != Some(conn) {
                return None;
            }
            let now = now_ms();
            {
                let l = inner.live.get_mut(mate_id).unwrap();
                l.last_activity_at = now;
                l.nudged_at = None;
            }
            let stale_coding_reply = match &frame {
                ChannelFrame::Reply { msg_id, .. }
                    if captain_coding::is_coder(&inner.db, mate_id) =>
                {
                    !msg_id.as_deref().is_some_and(|id| {
                        captain_coding::reply_is_current(&inner.db, mate_id, id).unwrap_or(false)
                    })
                }
                _ => false,
            };
            if !stale_coding_reply
                && !matches!(
                    frame,
                    ChannelFrame::PermissionRequest { .. }
                        | ChannelFrame::Search { .. }
                        | ChannelFrame::Subagent { .. }
                        | ChannelFrame::Activity { .. }
                        | ChannelFrame::Queue { .. }
                        | ChannelFrame::Commands { .. }
                        | ChannelFrame::RateLimit { .. }
                        | ChannelFrame::TurnUsage { .. }
                        | ChannelFrame::NativeId { .. }
                        | ChannelFrame::ModeApplied { .. }
                        | ChannelFrame::ModelApplied { .. }
                        | ChannelFrame::ModelAccessDenied { .. }
                        | ChannelFrame::SignedOut { .. }
                        | ChannelFrame::ModelDispatch { .. }
                        | ChannelFrame::Background { .. }
                        | ChannelFrame::BackgroundDone { .. }
                )
            {
                // The session moved on, so any prompt it raised was answered
                // in the terminal. (A search note can arrive while the
                // search itself waits for approval.)
                self.resolve_in_terminal(&mut inner, mate_id);
            }
            let mut flush_router = matches!(
                &frame,
                ChannelFrame::TurnUsage {
                    cost_usd: Some(_),
                    ..
                }
            );
            let out = match frame {
                ChannelFrame::Hello { .. }
                | ChannelFrame::Busy { .. }
                | ChannelFrame::Artifact { .. }
                | ChannelFrame::Preview { .. }
                | ChannelFrame::Browser { .. }
                | ChannelFrame::Call { .. }
                | ChannelFrame::Handoff { .. }
                | ChannelFrame::ReadBox { .. }
                | ChannelFrame::Studio { .. }
                | ChannelFrame::Recall { .. }
                | ChannelFrame::Crew { .. }
                | ChannelFrame::Next { .. }
                | ChannelFrame::Delegate { .. }
                | ChannelFrame::Feed { .. }
                | ChannelFrame::Consult { .. }
                | ChannelFrame::StartHelper { .. }
                | ChannelFrame::StartBranch { .. }
                | ChannelFrame::BuildSlot { .. }
                | ChannelFrame::StepOutput { .. }
                | ChannelFrame::StepInput { .. }
                | ChannelFrame::ModelDispatch { .. }
                | ChannelFrame::MessageHelper { .. }
                | ChannelFrame::CloseHelper { .. } => return None,
                ChannelFrame::ShowBox { req, mate } => {
                    let found = match mate.as_deref() {
                        Some(m) => open_mate(&inner, mate_id, m),
                        None => Ok(mate_id.to_owned()),
                    };
                    let out = found.map(|id| {
                        Self::audit(&inner, "show_box", Some(mate_id), &id);
                        self.emit(StreamEvent::ShowBox {
                            mate_id: id,
                            by: mate_id.into(),
                        });
                    });
                    (req, out)
                }
                ChannelFrame::RequestMerge {
                    req,
                    pr,
                    summary,
                    epoch,
                } => (req, {
                    let run = factory::current_run(&inner, mate_id);
                    crew_claims::fence(&inner.db, mate_id, run.as_deref(), epoch, "request_merge")
                        .and_then(|()| self.on_request_merge(&mut inner, mate_id, &pr, &summary))
                }),
                ChannelFrame::Wait {
                    req,
                    needs,
                    minutes,
                    note,
                    epoch,
                } => {
                    let waits =
                        Self::on_wait(&inner, mate_id, &needs, minutes, note.as_deref(), epoch);
                    match waits {
                        Ok(text) => return Some(DaemonFrame::Answer { req, text }),
                        Err(e) => (req, Err(e)),
                    }
                }
                ChannelFrame::Complete {
                    req,
                    epoch,
                    note,
                    outcome,
                } => {
                    let run = factory::current_run(&inner, mate_id);
                    let ended = Self::on_complete(
                        &inner.db,
                        mate_id,
                        run.as_deref(),
                        epoch,
                        note.as_deref(),
                        outcome.as_deref(),
                    );
                    match ended {
                        Ok(Some(text)) => return Some(DaemonFrame::Answer { req, text }),
                        ended => (req, ended.map(|_| ())),
                    }
                }
                ChannelFrame::Reply {
                    req,
                    text,
                    msg_id,
                    options,
                    speak,
                } => {
                    flush_router |= captain_coding::is_coder(&inner.db, mate_id);
                    let result = self
                        .on_reply(&mut inner, mate_id, text, msg_id, options, speak)
                        .map(|posted| flush_router |= posted);
                    (req, result)
                }
                ChannelFrame::Notify { req, title, body } => {
                    (req, self.on_notify(&mut inner, mate_id, title, body, now))
                }
                ChannelFrame::SetStatus {
                    req,
                    state,
                    note,
                    emoji,
                } => {
                    let l = inner.live.get_mut(mate_id).unwrap();
                    l.reported = Some((state, now));
                    l.reported_note = note.map(|n| truncate(&n, 80));
                    // Anything but a single emoji is dropped; the channel
                    // already told the mate why.
                    l.reported_emoji = emoji.as_deref().and_then(sanitize_emoji);
                    let note = l.reported_note.clone().unwrap_or_default();
                    let said = format!("{state:?}: {note}");
                    crew_events::record_for(&inner.db, mate_id, "status", None, &said);
                    crew_waits::on_status(&inner, mate_id, state, &note);
                    match router_chat::post_progress(
                        &inner.db,
                        mate_id,
                        &inner.live[mate_id],
                        said.trim_end(),
                        now,
                    ) {
                        Ok(posted) => flush_router |= posted,
                        Err(e) => tracing::warn!("couldn't record Capitain progress: {e}"),
                    }
                    (req, Ok(()))
                }
                ChannelFrame::Pass {
                    req,
                    msg_id,
                    reason,
                } => (req, self.on_pass(&mut inner, mate_id, msg_id, reason)),
                ChannelFrame::Search {
                    req,
                    id,
                    query,
                    status,
                    sources,
                } => (
                    req,
                    self.on_search(&mut inner, mate_id, id, query, status, sources),
                ),
                ChannelFrame::Subagent { req, update } => {
                    (req, self.on_subagent(&mut inner, mate_id, *update))
                }
                ChannelFrame::Activity {
                    req,
                    turn,
                    entries,
                    updates,
                    draft,
                    plan,
                    done,
                    queued_at,
                } => (
                    req,
                    self.on_activity(
                        &mut inner, mate_id, turn, entries, updates, draft, plan, done, queued_at,
                    ),
                ),
                ChannelFrame::SuggestName { req, name } => {
                    (req, self.on_suggest_name(&mut inner, mate_id, name))
                }
                ChannelFrame::Queue {
                    req,
                    waiting,
                    dropped,
                } => (req, self.on_queue(&mut inner, mate_id, waiting, dropped)),
                ChannelFrame::RateLimit {
                    req,
                    kind,
                    status,
                    utilization,
                    resets_at,
                } => {
                    self.on_rate_limit(kind, &status, utilization, resets_at);
                    (req, Ok(()))
                }
                ChannelFrame::ModeApplied { req, mode } => {
                    inner.live.get_mut(mate_id).unwrap().reported_mode = mode;
                    self.refresh(&mut inner, mate_id, true);
                    (req, Ok(()))
                }
                ChannelFrame::ModelAccessDenied {
                    req,
                    msg_id,
                    waiting,
                } => (
                    req,
                    self.on_model_denied(&mut inner, mate_id, &msg_id, &waiting)
                        .map_err(|e| e.to_string()),
                ),
                ChannelFrame::SignedOut { req, msg_id } => (
                    req,
                    self.on_signed_out(&mut inner, mate_id, &msg_id)
                        .map_err(|e| e.to_string()),
                ),
                ChannelFrame::ModelApplied { req, model } => {
                    let l = inner.live.get_mut(mate_id).unwrap();
                    if l.reported_model != model {
                        l.reported_model = model;
                        self.refresh(&mut inner, mate_id, true);
                    }
                    (req, Ok(()))
                }
                ChannelFrame::NativeId { req, agent, id } => {
                    (req, backlog::note_native_id(&inner.db, &agent, &id))
                }
                ChannelFrame::TurnUsage {
                    req,
                    tokens,
                    context,
                    cache_ttl_ms,
                    compaction,
                    cost_usd,
                } => {
                    if let Some(usd) = cost_usd {
                        self.record_spend(&mut inner, mate_id, usd, now);
                    }
                    let u = compact::Usage {
                        tokens,
                        context,
                        cache_ttl_ms,
                        compaction,
                    };
                    self.on_turn_usage(&mut inner, mate_id, now, u);
                    (req, Ok(()))
                }
                ChannelFrame::Background {
                    req,
                    running,
                    answered,
                } => (
                    req,
                    self.on_background(&mut inner, mate_id, running, answered),
                ),
                ChannelFrame::BackgroundDone {
                    req,
                    msg_id,
                    id,
                    text,
                } => (
                    req,
                    self.on_background_done(&mut inner, mate_id, msg_id, id, text),
                ),
                ChannelFrame::Commands { req, names } => {
                    // Names only: letters, digits and `-_.:`, short, at most 200.
                    let mut names: Vec<String> = names
                        .into_iter()
                        .filter(|n| {
                            !n.is_empty()
                                && n.len() <= 64
                                && n.chars()
                                    .all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c))
                        })
                        .take(200)
                        .collect();
                    names.sort();
                    names.dedup();
                    inner.live.get_mut(mate_id).unwrap().commands = names;
                    // The session lists its commands once it is up.
                    self.mark_step(&mut inner, mate_id, stats::Step::Ready);
                    self.refresh(&mut inner, mate_id, true);
                    (req, Ok(()))
                }
                ChannelFrame::SendFile {
                    req,
                    name,
                    data_b64,
                } => (req, self.on_send_file(&mut inner, mate_id, name, data_b64)),
                ChannelFrame::PermissionRequest {
                    request_id,
                    tool_name,
                    description,
                    input_preview,
                    folder,
                    changes,
                    reaches,
                } => {
                    // An earlier "Always allow" for this mate, tool and
                    // folder: skip the card and resolve the ask as allow
                    // right away, the same for every backend since ttyld
                    // decides here, not any one SDK (issue #608). A call
                    // ineligible for a rule — it reached past its folder,
                    // has none, or its tool is too coarse — always asks,
                    // even with a rule on file for the same mate and tool.
                    let has_rule = Self::always_allow_folder(&tool_name, &folder, &reaches)
                        .is_some_and(|rule_folder| {
                            inner
                                .db
                                .query_row(
                                    "SELECT 1 FROM permission_rules
                                     WHERE mate_id = ?1 AND tool_name = ?2 AND folder = ?3",
                                    params![mate_id, tool_name, rule_folder],
                                    |_| Ok(()),
                                )
                                .optional()
                                .ok()
                                .flatten()
                                .is_some()
                        });
                    if has_rule {
                        if let Ok(l) = open_live(&inner, mate_id) {
                            l.send(DaemonFrame::PermissionVerdict {
                                request_id,
                                behavior: Behavior::Allow,
                            });
                        }
                        Self::audit(&inner, "approval_auto_allow", Some(mate_id), &tool_name);
                        self.refresh(&mut inner, mate_id, false);
                        return None;
                    }
                    let a = ApprovalView {
                        id: new_id("a"),
                        mate_id: mate_id.into(),
                        tool_name,
                        description,
                        input_preview,
                        created_at: now,
                        folder,
                        changes,
                        reaches,
                    };
                    let _ = inner.db.execute(
                        "INSERT INTO approvals (id, mate_id, request_id, tool_name, description,
                                                input_preview, created_at, folder, changes, reaches)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            a.id,
                            a.mate_id,
                            request_id,
                            a.tool_name,
                            a.description,
                            a.input_preview,
                            a.created_at,
                            a.folder,
                            a.changes,
                            a.reaches
                        ],
                    );
                    Self::audit(&inner, "approval_request", Some(mate_id), &a.tool_name);
                    self.emit(StreamEvent::Approval { approval: a });
                    self.refresh(&mut inner, mate_id, false);
                    return None;
                }
            };
            self.refresh(&mut inner, mate_id, false);
            (out, flush_router)
        };
        if flush_router {
            self.flush_router_chat();
        }
        self.publish_artifact_folder(mate_id);
        self.settle_wrap_up(mate_id, now_ms());
        Some(DaemonFrame::Ack {
            req,
            ok: result.is_ok(),
            error: result.err(),
            artifact: None,
        })
    }

    fn on_queue(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        waiting: Vec<String>,
        dropped: Vec<String>,
    ) -> Result<(), String> {
        for id in &dropped {
            captain_coding::finish(
                &inner.db,
                mate_id,
                id,
                "interrupted",
                "The worker dropped this coding turn.",
                now_ms(),
            )
            .map_err(|e| e.to_string())?;
            let n = inner
                .db
                .execute(
                    "DELETE FROM messages WHERE id = ?1 AND mate_id = ?2 AND role = 'user'
                     AND answered_at IS NULL",
                    params![id, mate_id],
                )
                .unwrap_or(0);
            if n > 0 {
                self.emit(StreamEvent::MessageDeleted {
                    id: id.clone(),
                    mate_id: mate_id.into(),
                });
            }
        }
        inner.live.get_mut(mate_id).unwrap().waiting = waiting;
        self.refresh(inner, mate_id, true);
        Ok(())
    }

    /// Stops the mate's running turn. Messages queued behind it still run.
    pub fn stop(&self, id: &str) -> Result<MateView> {
        let view = {
            let mut inner = self.lock();
            open_live(&inner, id)?;
            if !self.stop_turn(&mut inner, id, "Stopped", false)? {
                return Err(CoreError::Conflict("it isn't working on anything".into()));
            }
            Self::view(&inner, inner.live.get(id).unwrap())
        };
        // A stopped wrap-up is over.
        self.settle_wrap_up(id, now_ms());
        self.flush_router_chat();
        Ok(view)
    }

    /// Tells the session to end its turn and settles the books: the turn's
    /// messages count as answered and the mate's own `working` is over.
    /// Unless `keep_background`, which only the owner's Stop leaves out, the
    /// worker stops any command its agent left running in the background
    /// too. `false` when nothing was running.
    fn stop_turn(
        &self,
        inner: &mut Inner,
        id: &str,
        note: &str,
        keep_background: bool,
    ) -> Result<bool> {
        let l = inner.live.get(id).unwrap();
        let working = matches!(l.reported, Some((ChannelState::Working, _)))
            || (!keep_background && !l.background.is_empty());
        let waiting = l.waiting.clone();
        let current: Vec<String> = {
            let mut stmt = inner.db.prepare(
                "SELECT id FROM messages WHERE mate_id = ?1 AND role = 'user'
                 AND answered_at IS NULL AND delivered_at IS NOT NULL",
            )?;
            let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
            rows.filter_map(|r| r.ok())
                .filter(|m| !waiting.contains(m))
                .collect()
        };
        if current.is_empty() && !working {
            return Ok(false);
        }
        let now = now_ms();
        l.send(DaemonFrame::Stop { keep_background });
        // The worker denies any prompt the turn had open; clear its cards.
        self.resolve_in_terminal(inner, id);
        for m in &current {
            captain_coding::finish(&inner.db, id, m, "canceled", "Coding stopped.", now)?;
            inner.db.execute(
                "UPDATE messages SET answered_at = ?2 WHERE id = ?1",
                params![m, now],
            )?;
        }
        // Shown in the box like a time stamp; never sent to the session.
        let msg = insert_message(
            inner,
            id,
            Role::System,
            EventKind::Chat,
            note,
            None,
            None,
            None,
        )?;
        self.emit(StreamEvent::Message { message: msg });
        let l = inner.live.get_mut(id).unwrap();
        l.reported = Some((ChannelState::Done, now));
        l.reported_note = None;
        l.reported_emoji = None;
        l.last_activity_at = now;
        if !keep_background {
            // Its next `background` frame confirms it.
            l.background.clear();
        }
        Self::audit(inner, "stop", Some(id), note);
        self.refresh(inner, id, true);
        Ok(true)
    }

    /// Takes a message back before the mate starts on it, and returns it
    /// so the app can put it in the input bar to edit.
    pub fn unqueue(&self, id: &str, msg_id: &str) -> Result<QueuedMessage> {
        let mut inner = self.lock();
        let l = open_live(&inner, id)?;
        let queued = Self::queued_of(&inner, l)
            .into_iter()
            .find(|m| m.id == msg_id)
            .ok_or_else(|| CoreError::Conflict("the mate already started on it".into()))?;
        self.take_back(&mut inner, id, msg_id)?;
        Ok(queued)
    }

    /// Takes queued message `msg_id` back from open mate `id`: its worker
    /// drops it when it holds it, else it goes now.
    fn take_back(&self, inner: &mut Inner, id: &str, msg_id: &str) -> rusqlite::Result<()> {
        let l = inner.live.get_mut(id).unwrap();
        if l.waiting.iter().any(|m| m == msg_id) {
            // The worker drops it and confirms with a `queue` frame, which
            // deletes it here.
            l.send(DaemonFrame::Unqueue {
                msg_id: msg_id.into(),
            });
            l.waiting.retain(|m| m != msg_id);
        } else {
            // Never delivered: the session hasn't connected yet, or the
            // message waits in another session.
            inner
                .db
                .execute("DELETE FROM messages WHERE id = ?1", [msg_id])?;
            self.emit(StreamEvent::MessageDeleted {
                id: msg_id.into(),
                mate_id: id.into(),
            });
        }
        self.refresh(inner, id, true);
        Ok(())
    }

    /// Stops the running turn so this queued message goes next.
    pub fn send_now(&self, id: &str, msg_id: &str) -> Result<MateView> {
        let mut inner = self.lock();
        open_live(&inner, id)?;
        if self.release_held(&mut inner, id, Some(msg_id), now_ms())? {
            self.wake(&mut inner, id);
            self.refresh(&mut inner, id, true);
            return Ok(Self::view(&inner, inner.live.get(id).unwrap()));
        }
        let l = open_live(&inner, id)?;
        if !l.waiting.iter().any(|m| m == msg_id) {
            return self.send_now_unsent(inner, id, msg_id);
        }
        l.send(DaemonFrame::SendNow {
            msg_id: msg_id.into(),
        });
        let l = inner.live.get_mut(id).unwrap();
        // The worker moves it to the front and starts it once the stopped
        // turn ends; until its next `queue` frame, treat it as started.
        l.waiting.retain(|m| m != msg_id);
        let waiting_rest = l.waiting.clone();
        // `stop_turn` would count the promoted message as the current turn
        // too; keep it unanswered by marking it waiting for the moment.
        inner.live.get_mut(id).unwrap().waiting.push(msg_id.into());
        let stopped = self.stop_turn(&mut inner, id, "Stopped to take your next message", true)?;
        inner.live.get_mut(id).unwrap().waiting = waiting_rest;
        if !stopped {
            self.refresh(&mut inner, id, true);
        }
        Ok(Self::view(&inner, inner.live.get(id).unwrap()))
    }

    /// [`Core::send_now`] for a message the worker doesn't have yet. One
    /// that waits in another session (a router's clear or switch back) gets
    /// there now: the running turn stops and the mate moves once it ends.
    /// One that waits for the session to connect goes when it does.
    fn send_now_unsent<'a>(
        &'a self,
        mut inner: MutexGuard<'a, Inner>,
        id: &str,
        msg_id: &str,
    ) -> Result<MateView> {
        let waits_in: Option<Option<String>> = inner
            .db
            .query_row(
                "SELECT session_id FROM messages WHERE id = ?1 AND mate_id = ?2 AND role = 'user'
                   AND delivered_at IS NULL AND answered_at IS NULL",
                params![msg_id, id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(waits_in) = waits_in else {
            return Err(CoreError::Conflict("it isn't queued anymore".into()));
        };
        let current: Option<String> =
            inner
                .db
                .query_row("SELECT session_id FROM mates WHERE id = ?1", [id], |r| {
                    r.get(0)
                })?;
        if waits_in.is_some() && waits_in != current {
            if sessions::mid_turn(&inner, open_live(&inner, id)?) {
                self.stop_turn(&mut inner, id, "Stopped to take your next message", true)?;
            }
            drop(inner);
            self.switch_due(Some(id));
            inner = self.lock();
        }
        Ok(Self::view(&inner, open_live(&inner, id)?))
    }

    /// Hands a queued message to the running turn, without stopping it.
    pub fn steer(&self, id: &str, msg_id: &str) -> Result<MateView> {
        let mut inner = self.lock();
        let l = open_live(&inner, id)?;
        if !l.waiting.iter().any(|m| m == msg_id) {
            return Err(CoreError::Conflict(
                "it isn't waiting behind a running turn".into(),
            ));
        }
        l.send(DaemonFrame::Steer {
            msg_id: msg_id.into(),
        });
        // The worker's next `queue` frame confirms it; show it taken now.
        inner
            .live
            .get_mut(id)
            .unwrap()
            .waiting
            .retain(|m| m != msg_id);
        Self::audit(&inner, "steer", Some(id), msg_id);
        self.refresh(&mut inner, id, true);
        Ok(Self::view(&inner, inner.live.get(id).unwrap()))
    }

    fn resolve_in_terminal(&self, inner: &mut Inner, mate_id: &str) {
        let pending: Vec<String> = {
            let mut stmt = match inner
                .db
                .prepare("SELECT id FROM approvals WHERE mate_id = ?1 AND resolved_at IS NULL")
            {
                Ok(s) => s,
                Err(_) => return,
            };
            stmt.query_map([mate_id], |r| r.get(0))
                .map(|rows| rows.filter_map(Result::ok).collect())
                .unwrap_or_default()
        };
        for id in pending {
            let _ = inner.db.execute(
                "UPDATE approvals SET resolved_at = ?2, behavior = 'terminal' WHERE id = ?1",
                params![id, now_ms()],
            );
            self.emit(StreamEvent::ApprovalResolved {
                id,
                mate_id: mate_id.into(),
                behavior: None,
            });
        }
    }

    fn on_reply(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        text: String,
        msg_id: Option<String>,
        options: Vec<String>,
        speak: Option<String>,
    ) -> Result<bool, String> {
        if text.trim().is_empty() {
            return Err("reply text is empty".into());
        }
        let now = now_ms();
        if captain_coding::is_coder(&inner.db, mate_id) {
            let Some(turn) = msg_id.as_deref() else {
                return Err("include the coding turn’s message id when replying".into());
            };
            if !captain_coding::reply_is_current(&inner.db, mate_id, turn)
                .map_err(|e| e.to_string())?
            {
                return Ok(false);
            }
        }
        // Leaving a session stops its worker as the wrap-up's answer lands, so
        // the mate never sees it arrive, and sends it again when it is back
        // there. Refused, its turn still answers the message it is for.
        if let Some(m) = msg_id.as_deref() {
            if wrap_up::over(&inner.db, mate_id, m).map_err(|e| e.to_string())? {
                return Err(
                    "that wrap-up is over and needs no reply; answer the message you got last"
                        .into(),
                );
            }
        }
        let live = &inner.live[mate_id];
        let active = live.turns.last().filter(|t| t.ended_at.is_none());
        let turn = router_chat::mate_turn(
            &inner.db,
            mate_id,
            msg_id
                .as_deref()
                .or_else(|| active.map(|t| t.turn.as_str())),
            None,
        )
        .map_err(|e| e.to_string())?;
        let label = live.label();
        let closing = live.closing;
        let options: Vec<String> = options
            .into_iter()
            .map(|o| truncate(o.trim(), 40))
            .filter(|o| !o.is_empty())
            .take(3)
            .collect();
        let speak = speak
            .map(|s| truncate(s.trim(), MAX_SPEAK_CHARS))
            .filter(|s| !s.is_empty());

        // A crash cannot acknowledge the input or save the box reply without
        // also saving its Capitain history entry.
        inner
            .db
            .execute_batch("SAVEPOINT mate_reply")
            .map_err(|e| e.to_string())?;
        let saved = (|| -> rusqlite::Result<_> {
            let answered = mark_answered(inner, mate_id, msg_id.as_deref(), now)?;
            let mut msg = insert_message(
                inner,
                mate_id,
                Role::Mate,
                EventKind::Chat,
                &text,
                None,
                None,
                answered.as_deref(),
            )?;
            // The answer to a wrap-up shows in the box, but needs no reading.
            msg.wrap_up = Self::answers_wrap_up(inner, mate_id);
            if msg.wrap_up {
                inner.db.execute(
                    "UPDATE messages SET kind = 'wrap_up', read = 1 WHERE id = ?1",
                    [&msg.id],
                )?;
            }
            if !options.is_empty() || speak.is_some() {
                let choices =
                    (!options.is_empty()).then(|| serde_json::to_string(&options).unwrap());
                inner.db.execute(
                    "UPDATE messages SET options = ?2, speak = ?3 WHERE id = ?1",
                    params![msg.id, choices, speak],
                )?;
            }
            // A mate that is blocked asks with its reply, options or not.
            let asked = !closing
                && !msg.wrap_up
                && (!options.is_empty() || crew_waits::wants_card(&inner.db, mate_id))
                && router_chat::post_ask(&inner.db, &msg, &label, &options);
            if asked {
                crew_waits::asked(&inner.db, mate_id, &text);
            }
            let mut posted = false;
            if let Some(turn) = turn.filter(|_| !asked && !closing && !msg.wrap_up) {
                router_chat::post_mate_message(&inner.db, &turn, &msg, &label, &[])?;
                posted = true;
            }
            if let Some(turn) = answered.as_deref() {
                captain_coding::finish(&inner.db, mate_id, turn, "done", &text, now)?;
            }
            inner.db.execute_batch("RELEASE mate_reply")?;
            Ok((
                MessageView {
                    options,
                    speak,
                    ..msg
                },
                answered,
                posted,
            ))
        })();
        let (msg, answered, posted) = match saved {
            Ok(saved) => saved,
            Err(e) => {
                let _ = inner
                    .db
                    .execute_batch("ROLLBACK TO mate_reply; RELEASE mate_reply");
                return Err(e.to_string());
            }
        };
        self.turn_replied(inner, mate_id, answered.as_deref(), now);
        let l = inner.live.get_mut(mate_id).unwrap();
        if matches!(l.reported, Some((ChannelState::Working, _))) {
            l.reported = Some((ChannelState::Done, now));
            l.reported_note = None;
            l.reported_emoji = None;
        }
        Self::link_prs(inner, mate_id, &prs::pr_urls(&text));
        if !closing {
            let text_out = msg.text.clone();
            self.emit(StreamEvent::Message { message: msg });
            self.report_to_parent(inner, mate_id, &text_out);
        }
        Ok(posted)
    }

    /// A web search the mate ran, shown in its box as one message that
    /// fills in when results land. Text is trimmed and only http(s)
    /// sources are kept, at most [`MAX_SEARCH_SOURCES`].
    fn on_search(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        id: String,
        query: String,
        status: SearchStatus,
        sources: Vec<SearchSource>,
    ) -> Result<(), String> {
        let query = truncate(query.trim(), 200);
        if query.is_empty() {
            return Err("search query is empty".into());
        }
        let sources: Vec<SearchSource> = sources
            .into_iter()
            .map(|s| SearchSource {
                title: truncate(s.title.trim(), 160),
                url: s.url.trim().to_owned(),
            })
            // A cut URL would point somewhere else, so long ones are dropped.
            .filter(|s| {
                (s.url.starts_with("https://") || s.url.starts_with("http://"))
                    && s.url.len() <= 2000
                    && !s.url.chars().any(char::is_whitespace)
            })
            .take(MAX_SEARCH_SOURCES)
            .collect();
        let search = SearchView {
            query: query.clone(),
            status,
            sources,
        };
        let json = serde_json::to_string(&search).unwrap();
        let known = inner
            .live
            .get(mate_id)
            .and_then(|l| l.searches.get(&id).cloned());
        let msg = match known {
            Some(msg_id) => {
                inner
                    .db
                    .execute(
                        "UPDATE messages SET search = ?2 WHERE id = ?1",
                        params![msg_id, json],
                    )
                    .map_err(|e| e.to_string())?;
                let mut stmt = inner
                    .db
                    .prepare(&format!("{SELECT_MESSAGES} WHERE m.id = ?1"))
                    .map_err(|e| e.to_string())?;
                stmt.query_row([&msg_id], row_to_message)
                    .map_err(|e| e.to_string())?
            }
            None => {
                let msg = insert_message(
                    inner,
                    mate_id,
                    Role::System,
                    EventKind::Chat,
                    &format!("Searched the web for {query}"),
                    None,
                    None,
                    None,
                )
                .map_err(|e| e.to_string())?;
                inner
                    .db
                    .execute(
                        "UPDATE messages SET search = ?2 WHERE id = ?1",
                        params![msg.id, json],
                    )
                    .map_err(|e| e.to_string())?;
                let l = inner.live.get_mut(mate_id).unwrap();
                // A long session forgets its oldest searches; those stay done.
                if l.searches.len() >= 64 {
                    l.searches.clear();
                }
                l.searches.insert(id, msg.id.clone());
                MessageView {
                    search: Some(search.clone()),
                    ..msg
                }
            }
        };
        if !inner.live.get(mate_id).is_some_and(|l| l.closing) {
            self.emit(StreamEvent::Message { message: msg });
        }
        Ok(())
    }

    /// The `notify` tool. Keeps mates from buzzing the owner: one every
    /// two minutes and six an hour per mate, and never while closing.
    fn on_notify(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        title: Option<String>,
        body: String,
        now: i64,
    ) -> Result<(), String> {
        let body = truncate(body.trim(), 200);
        if body.is_empty() {
            return Err("notify needs a body".into());
        }
        let title = title
            .map(|t| truncate(t.trim(), 60))
            .filter(|t| !t.is_empty());
        let l = inner.live.get_mut(mate_id).unwrap();
        if l.closing {
            return Err("this mate is closing".into());
        }
        l.notified.retain(|t| now - t < 3_600_000);
        if let Some(last) = l.notified.last() {
            if now - last < NOTIFY_MIN_GAP_MS {
                let wait = (NOTIFY_MIN_GAP_MS - (now - last) + 999) / 1000;
                return Err(format!(
                    "not sent: you notified less than two minutes ago; try again in {wait}s, or put it in your reply"
                ));
            }
        }
        if l.notified.len() >= NOTIFY_PER_HOUR {
            return Err(
                "not sent: six notifications in the last hour is the limit; put it in your reply"
                    .into(),
            );
        }
        l.notified.push(now);
        Self::audit(inner, "notify", Some(mate_id), &body);
        self.emit(StreamEvent::Notify {
            mate_id: mate_id.into(),
            title,
            body,
        });
        Ok(())
    }

    fn on_pass(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        msg_id: String,
        reason: Option<String>,
    ) -> Result<(), String> {
        let grp: Option<Option<String>> = inner
            .db
            .query_row(
                "SELECT grp FROM messages WHERE id = ?1 AND mate_id = ?2",
                params![msg_id, mate_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match grp {
            None => return Err(format!("no message `{msg_id}` for this mate")),
            Some(None) => return Err("pass is only for group messages; reply to this one".into()),
            Some(Some(_)) => {}
        }
        mark_answered(inner, mate_id, Some(&msg_id), now_ms()).map_err(|e| e.to_string())?;
        Self::audit(
            inner,
            "pass",
            Some(mate_id),
            reason.as_deref().unwrap_or(""),
        );
        self.emit(StreamEvent::Passed {
            mate_id: mate_id.into(),
            msg_id,
        });
        Ok(())
    }

    fn on_suggest_name(&self, inner: &mut Inner, mate_id: &str, raw: String) -> Result<(), String> {
        let l = inner.live.get(mate_id).unwrap();
        if l.rec.name.is_some() {
            return Err("you already have a name".into());
        }
        if l.rec.suggested_once {
            return Err("you already suggested a name; a mate suggests only once".into());
        }
        let name = self
            .check_name(inner, &raw, mate_id)
            .map_err(|e| e.to_string())?;
        inner
            .db
            .execute(
                "UPDATE mates SET suggested_name = ?2, suggested_once = 1 WHERE id = ?1",
                params![mate_id, name],
            )
            .map_err(|e| e.to_string())?;
        let l = inner.live.get_mut(mate_id).unwrap();
        l.rec.suggested_name = Some(name);
        l.rec.suggested_once = true;
        let view = Self::view(inner, inner.live.get(mate_id).unwrap());
        self.emit(StreamEvent::Mate { mate: view });
        Ok(())
    }

    fn on_send_file(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        name: String,
        data_b64: String,
    ) -> Result<(), String> {
        let data = base64::engine::general_purpose::STANDARD
            .decode(data_b64.as_bytes())
            .map_err(|_| "file data is not valid base64".to_string())?;
        if data.len() > MAX_FILE_BYTES {
            return Err("files are limited to 25 MB".into());
        }
        let name = Path::new(&name)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.is_empty() && n != "." && n != "..")
            .ok_or_else(|| "the file needs a name".to_string())?;
        let id = new_id("f");
        let dir = self.cfg.data_dir.join("files");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(&id);
        std::fs::write(&path, &data).map_err(|e| e.to_string())?;
        inner
            .db
            .execute(
                "INSERT INTO files (id, mate_id, name, size, path, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    id,
                    mate_id,
                    name,
                    data.len() as i64,
                    path.display().to_string(),
                    now_ms()
                ],
            )
            .map_err(|e| e.to_string())?;
        let msg = insert_message(
            inner,
            mate_id,
            Role::Mate,
            EventKind::Chat,
            &name,
            None,
            None,
            None,
        )
        .map_err(|e| e.to_string())?;
        inner
            .db
            .execute(
                "UPDATE messages SET file_id = ?2 WHERE id = ?1",
                params![msg.id, id],
            )
            .map_err(|e| e.to_string())?;
        let msg = MessageView {
            file: Some(FileRef {
                id,
                name,
                size: data.len() as u64,
            }),
            ..msg
        };
        self.emit(StreamEvent::Message { message: msg });
        Ok(())
    }

    // ---- watchdog -------------------------------------------------------

    /// Runs every few seconds: notices dead sessions, dropped channels and
    /// silence. A stalled mate is nudged once, restarted once
    /// [`STALL_RECOVER_AFTER_MS`] later if it is still stalled, and put in
    /// `error` if it stalls again after that.
    pub fn tick(&self) {
        let now = now_ms();
        self.settle_wrap_ups(now);
        self.settle_memory_passes(now);
        self.tick_routines(now);
        self.release_due(now);
        self.send_due_comments(now);
        if self
            .lock()
            .live
            .values()
            .any(|l| !l.closing && l.asleep.is_none())
        {
            self.agents.refresh();
        }
        self.settle_sign_ins();
        self.resume_model_dispatch();
        self.resume_router_says();
        self.route_orphans();
        // Before waking: a sleeping mate with a handoff for another session
        // starts there, not in the session it slept in. A reassigned
        // session moves first, so its new mate goes there in this tick.
        self.reassign_due();
        self.tick_claims(now);
        self.tick_review_ci(now);
        self.tick_waits(now);
        self.propose_mates(now);
        self.tick_crew_maps(now);
        self.tick_crew_drift(now);
        self.tick_budget(now);
        self.tick_steer_timers(now);
        self.tick_mem_caps(now);
        self.feed_tick();
        self.drain_queues();
        // After the queues: what a free mate just took needs no look.
        self.tick_captain(now);
        self.flush_router_chat();
        self.switch_due(None);
        self.restart_due();
        self.wake_due();
        // Before sleeping: a finished helper closes rather than sleeps.
        self.close_finished_helpers(now);
        self.hibernate_idle(now);
        // After sleeping: a mate it woke for a compaction goes back.
        self.compact_due(now);
        self.engine.tend_spare(self.spare_wanted());
        self.tend_warm();
        self.settle_long_idle(now);
        self.snapshot_profiles_if_due(now);
        let ids: Vec<String> = {
            let inner = self.lock();
            inner
                .live
                .values()
                .filter(|l| !l.closing && l.asleep.is_none())
                .map(|l| l.rec.id.clone())
                .collect()
        };
        // Not started yet, not dead.
        let unnoticed = |inner: &Inner, id: &str| {
            inner
                .live
                .get(id)
                .is_some_and(|l| l.session_dead.is_none() && !l.starting)
        };
        for id in &ids {
            if self.engine.alive(id) != Some(false) || !unnoticed(&self.lock(), id) {
                continue;
            }
            // Waits for the worker's last stderr lines, so not under the lock.
            let how = self
                .engine
                .exit(id)
                .map_or_else(|| "exited".into(), |e| e.to_string());
            let mut inner = self.lock();
            if !unnoticed(&inner, id) {
                continue;
            }
            if let Some(l) = inner.live.get_mut(id) {
                l.session_dead = Some(SESSION_ENDED.into());
            }
            if let Err(e) = captain_coding::interrupt_mate(&inner.db, id, now) {
                tracing::warn!("could not interrupt Captain coding turn: {e}");
            }
            Self::audit(&inner, "session_error", Some(id), &how);
        }
        let mut recover = Vec::new();
        let mut inner = self.lock();
        for id in &ids {
            // A tool call no beat kept fresh is off the view, which clients
            // hear even when the mate's own note holds its status.
            let stale = inner.live.get_mut(id).is_some_and(|l| {
                l.busy
                    .take_if(|b| now - b.heard_at > status::BUSY_FRESH_MS)
                    .is_some()
            });
            self.refresh(&mut inner, id, stale);
            let Some(l) = inner.live.get_mut(id) else {
                continue;
            };
            if !matches!(
                l.derived.status,
                Status::Running | Status::Stalled | Status::Error
            ) {
                // It answered (or is waiting on the owner): real progress.
                l.stall_recoveries = 0;
            }
            if l.derived.status != Status::Stalled {
                continue;
            }
            if let Some(at) = l.nudged_at {
                if now - at >= STALL_RECOVER_AFTER_MS {
                    recover.push(id.clone());
                }
                continue;
            }
            l.nudged_at = Some(now);
            l.send(DaemonFrame::Event {
                attachments: Vec::new(),
                content: NUDGE_TEXT.into(),
                meta: EventMeta {
                    mate_id: id.clone(),
                    msg_id: new_id("s"),
                    kind: EventKind::System,
                    sender: "ttyld".into(),
                    group: None,
                    recipients: None,
                    from: None,
                    run: None,
                    epoch: None,
                },
            });
            Self::audit(&inner, "stall_nudge", Some(id), "");
        }
        drop(inner);
        for id in recover {
            if let Err(e) = self.recover_stalled(&id) {
                self.mark_dead(&id, format!("could not restart the stalled session: {e:#}"));
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn age(&self, id: &str, by_ms: i64) {
        let mut inner = self.lock();
        let l = inner.live.get_mut(id).unwrap();
        l.started_at -= by_ms;
        l.last_activity_at -= by_ms;
        l.status_since -= by_ms;
        if let Some(n) = l.nudged_at.as_mut() {
            *n -= by_ms;
        }
        if let Some(b) = l.busy.as_mut() {
            b.since -= by_ms;
            b.heard_at -= by_ms;
            if let Some(w) = b.worked_at.as_mut() {
                *w -= by_ms;
            }
        }
        if let Some(d) = l.disconnected_since.as_mut() {
            *d -= by_ms;
        }
        if let Some(c) = l.cache.clock.as_mut() {
            c.last_turn_end -= by_ms;
        }
    }
}

/// What a session that stalled, or ended with the last ttyld, was given and
/// never answered goes out again, to the one that replaces it, as it does
/// when a channel drops.
fn requeue_unanswered(inner: &Inner, id: &str) -> rusqlite::Result<()> {
    inner.db.execute(
        "UPDATE messages SET delivered_at = NULL
         WHERE mate_id = ?1 AND role = 'user' AND answered_at IS NULL AND kind != 'wrap_up'",
        [id],
    )?;
    Ok(())
}

/// What a restarted worker gets to pick its conversation up.
enum Context {
    /// The session's last 20 messages, then the brief, when there is one.
    Replay { brief: Option<String> },
    /// Nothing: the agent resumes its own conversation from its resume file.
    Native,
}

/// Queues the recent transcript for a fresh session as a system message, so
/// it reaches the session first once its channel connects.
fn queue_history(inner: &mut Inner, id: &str, history: &str, intro: &str) -> rusqlite::Result<()> {
    if history.is_empty() {
        return Ok(());
    }
    let msg = insert_message(
        inner,
        id,
        Role::User,
        EventKind::System,
        &format!(
            "{intro} Here are the last messages of this conversation, for context. \
             Don't reply to this.\n\n{history}"
        ),
        None,
        None,
        None,
    )?;
    inner.db.execute(
        "UPDATE messages SET answered_at = ?2 WHERE id = ?1",
        params![msg.id, now_ms()],
    )?;
    Ok(())
}

/// What waited for the mate's session before its worker restarted, owner
/// messages and ttyld's notes with a seq up to `before`, goes after the
/// context just queued, so the new worker reads the conversation before it
/// acts on them.
fn behind_context(inner: &mut Inner, id: &str, before: i64) -> rusqlite::Result<()> {
    let waiting: Vec<String> = inner
        .db
        .prepare(
            "SELECT id FROM messages
             WHERE mate_id = ?1 AND role = 'user' AND delivered_at IS NULL
               AND answered_at IS NULL AND seq <= ?2
               AND (session_id IS NULL OR session_id = (SELECT session_id FROM mates WHERE id = ?1))
             ORDER BY seq",
        )?
        .query_map(params![id, before], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for m in waiting {
        inner.seq += 1;
        inner.db.execute(
            "UPDATE messages SET seq = ?2 WHERE id = ?1",
            params![m, inner.seq],
        )?;
    }
    Ok(())
}

/// A note for a fresh session that reaches it before anything else, and
/// needs no answer.
fn queue_note(inner: &mut Inner, id: &str, text: &str) -> rusqlite::Result<()> {
    let msg = insert_message(
        inner,
        id,
        Role::User,
        EventKind::System,
        text,
        None,
        None,
        None,
    )?;
    inner.db.execute(
        "UPDATE messages SET answered_at = ?2 WHERE id = ?1",
        params![msg.id, now_ms()],
    )?;
    Ok(())
}

fn open_live<'a>(inner: &'a Inner, id: &str) -> Result<&'a Live> {
    inner
        .live
        .get(id)
        .filter(|l| !l.closing)
        .ok_or_else(|| CoreError::NotFound(format!("no open mate `{id}`")))
}

/// At startup, mates whose session settled stay asleep, and so does every
/// mate past the `cap` whose sessions changed last. Their next message
/// wakes them.
fn sleep_past_cap(
    db: &Connection,
    live: &mut HashMap<String, Live>,
    now: i64,
    cap: u32,
) -> Result<()> {
    let mut stmt = db.prepare(
        "SELECT m.id FROM mates m JOIN sessions s ON s.id = m.session_id
         WHERE m.closed_at IS NULL AND (m.parent_id IS NULL OR m.second = 1) AND s.state != ?1
         ORDER BY s.updated_at DESC
         LIMIT ?2",
    )?;
    let awake: HashSet<String> = stmt
        .query_map(params![SessionState::Done.as_str(), cap], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for l in live.values_mut() {
        if !l.rec.is_helper() && !awake.contains(&l.rec.id) {
            l.asleep = Some(now);
        }
    }
    Ok(())
}

/// The lowest number not in use and not reserved, which can be past nine.
fn pick_number(inner: &Inner, now: i64) -> Result<u32> {
    let in_use: HashSet<u32> = inner.live.values().map(|l| l.rec.number).collect();
    let mut stmt = inner
        .db
        .prepare("SELECT number FROM mates WHERE closed_at IS NOT NULL AND closed_at > ?1")?;
    let reserved: HashSet<u32> = stmt
        .query_map([now - NUMBER_RESERVE_MS], |r| r.get(0))?
        .filter_map(Result::ok)
        .collect();
    Ok((1..)
        .find(|n| !in_use.contains(n) && !reserved.contains(n))
        .unwrap())
}

/// What an owner message is about, besides its text.
enum About {
    /// The routine that sent it.
    Routine(String),
    /// The artifact, at the version it is about.
    Artifact(ArtifactRef),
    /// The consolidation pass whose prompt it is (core/consolidate.rs).
    MemoryPass(String),
    /// An owner chat message a fixed rule addressed, the project it was
    /// routed in, if it was (core/routes.rs), and the tone of the call it
    /// was sent in (core/call.rs).
    Fixed(RouteRule, Option<u32>, Option<Tone>),
    /// A routed message, and its deciding route (core/router.rs).
    Route(String),
    /// An owner's reassign: the route it replaces, that route's project,
    /// and where the new route sends the message (core/routes.rs).
    Reassign(String, u32, RouteDecision),
}

/// The session of the mate's an owner message goes into
/// ([`Core::deliver`]). One that isn't current holds the message until the
/// mate, once idle, moves to it ([`Core::switch_due`]), wrapping up the
/// session it leaves.
#[derive(Debug, Clone, PartialEq, Eq)]
enum IntoSession {
    Current,
    /// One of its sessions: an artifact's (docs/PROJECTS-PHASE-3.md, "The
    /// data shape"), or an earlier one the router sent it back to.
    Session(String),
    /// A new one in project `workspace`, titled `title` (the router's clear).
    New {
        workspace: u32,
        title: String,
    },
}

#[allow(clippy::too_many_arguments)]
fn insert_message(
    inner: &mut Inner,
    mate_id: &str,
    role: Role,
    kind: EventKind,
    text: &str,
    group: Option<&str>,
    recipients: Option<&str>,
    reply_to: Option<&str>,
) -> rusqlite::Result<MessageView> {
    inner.seq += 1;
    store_message(
        &inner.db, inner.seq, mate_id, role, kind, text, group, recipients, reply_to,
    )
}

#[allow(clippy::too_many_arguments)]
fn store_message(
    db: &Connection,
    seq: i64,
    mate_id: &str,
    role: Role,
    kind: EventKind,
    text: &str,
    group: Option<&str>,
    recipients: Option<&str>,
    reply_to: Option<&str>,
) -> rusqlite::Result<MessageView> {
    let session: Option<String> = db
        .query_row(
            "SELECT session_id FROM mates WHERE id = ?1",
            [mate_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let msg = MessageView {
        id: new_id("m"),
        mate_id: mate_id.into(),
        role,
        text: text.into(),
        group: group.map(Into::into),
        recipients: recipients.map(Into::into),
        reply_to: reply_to.map(Into::into),
        options: Vec::new(),
        file: None,
        created_at: now_ms(),
        routine: None,
        speak: None,
        from: None,
        run: None,
        search: None,
        attachments: Vec::new(),
        artifact: None,
        session,
        wrap_up: false,
        memory_pass: None,
        route: None,
        withdrawn: false,
        seq: Some(seq),
        rating: None,
    };
    let role_s = match role {
        Role::User => "user",
        Role::Mate => "mate",
        Role::System => "system",
    };
    let kind_s = match kind {
        EventKind::Chat => "chat",
        EventKind::Routine => "routine",
        EventKind::System => "system",
        EventKind::Handoff => "handoff",
    };
    db.execute(
        "INSERT INTO messages (id, seq, mate_id, role, kind, text, grp, recipients, reply_to,
                               created_at, session_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            msg.id,
            seq,
            mate_id,
            role_s,
            kind_s,
            msg.text,
            msg.group,
            msg.recipients,
            msg.reply_to,
            msg.created_at,
            msg.session
        ],
    )?;
    sessions::touch(db, mate_id, msg.created_at)?;
    if role == Role::Mate {
        crew_events::record_for(db, mate_id, "reply", None, &msg.text);
    }
    Ok(msg)
}

fn store_attachments(
    db: &Connection,
    msg: &mut MessageView,
    attachments: &[Attachment],
) -> rusqlite::Result<()> {
    if !attachments.is_empty() {
        db.execute(
            "UPDATE messages SET attachments = ?2 WHERE id = ?1",
            params![
                msg.id,
                serde_json::to_string(attachments).unwrap_or_default()
            ],
        )?;
        msg.attachments = attachments.to_vec();
    }
    Ok(())
}

impl Core {
    fn on_model_dispatch(
        &self,
        inner: &mut Inner,
        id: &str,
        msg_id: &str,
        waiting: &[String],
    ) -> Result<Option<u64>> {
        let l = open_live(inner, id)?;
        if l.model_due.is_some()
            || self
                .model_access(&l.rec.profile, l.rec.model.as_deref())
                .is_some()
        {
            self.defer_model_messages(
                inner,
                id,
                std::iter::once(msg_id).chain(waiting.iter().map(String::as_str)),
            )?;
            return Ok(None);
        }
        let generation = self
            .agents
            .generation(crate::agents::agent_of(l.rec.model.as_deref()).id);
        self.agents
            .turn_started(crate::agents::agent_of(l.rec.model.as_deref()).id);
        let model = l.rec.model.clone().map(|model| (model, generation));
        inner.live.get_mut(id).unwrap().dispatched_model = model;
        Ok(Some(generation))
    }

    /// A turn failed because its agent isn't signed in: the chat offers the
    /// sign-in. A profile's own key is fixed in its settings instead.
    fn on_signed_out(&self, inner: &mut Inner, id: &str, msg_id: &str) -> Result<()> {
        let l = open_live(inner, id)?;
        let (model, generation) = match &l.dispatched_model {
            Some((model, generation)) => (Some(model.clone()), Some(*generation)),
            None => (l.rec.model.clone(), None),
        };
        if self.on_own_key(&l.rec.profile, model.as_deref()) {
            return Ok(());
        }
        let agent = crate::agents::agent_of(model.as_deref());
        tracing::info!("mate {id}: {} is signed out (turn {msg_id})", agent.id);
        let generation = generation.unwrap_or_else(|| self.agents.generation(agent.id));
        self.agents.turn_signed_out(agent.id, generation);
        let needs = self
            .agents
            .needs_sign_in(crate::agents::agent_of(l.rec.model.as_deref()).id);
        if needs != l.signed_out {
            inner.live.get_mut(id).unwrap().signed_out = needs;
            self.refresh(inner, id, true);
        }
        Ok(())
    }

    fn on_model_denied(
        &self,
        inner: &mut Inner,
        id: &str,
        msg_id: &str,
        waiting: &[String],
    ) -> Result<()> {
        let l = open_live(inner, id)?;
        let Some((model, generation)) = l.dispatched_model.as_ref() else {
            return Err(CoreError::Conflict(
                "there is no explicit model on that turn".into(),
            ));
        };
        let model = model.as_str();
        let dispatched: bool = inner.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE id = ?1 AND mate_id = ?2
                AND delivered_at IS NOT NULL AND answered_at IS NULL
                AND (session_id IS NULL OR session_id = (SELECT session_id FROM mates WHERE id = ?2)))",
            params![msg_id, id], |r| r.get(0),
        )?;
        if !dispatched
            || self
                .agents
                .generation(crate::agents::agent_of(Some(model)).id)
                != *generation
        {
            return Err(CoreError::Conflict(
                "that connection no longer owns the turn".into(),
            ));
        }
        self.agents.deny_model(*generation, model);
        if self.model_access(&l.rec.profile, Some(model)).is_none() {
            return Err(CoreError::Conflict(
                "the worker did not report a specific model".into(),
            ));
        }
        self.defer_model_messages(
            inner,
            id,
            waiting
                .iter()
                .map(String::as_str)
                .filter(|msg| *msg != msg_id),
        )
    }

    fn defer_model_messages<'a>(
        &self,
        inner: &mut Inner,
        id: &str,
        waiting: impl Iterator<Item = &'a str>,
    ) -> Result<()> {
        let tx = inner.db.unchecked_transaction()?;
        let mut held = HashSet::new();
        for msg in waiting {
            if tx.execute(
                "UPDATE messages SET delivered_at = NULL WHERE id = ?1 AND mate_id = ?2
                    AND role = 'user' AND delivered_at IS NOT NULL AND answered_at IS NULL
                    AND withdrawn_at IS NULL
                    AND (session_id IS NULL OR session_id = (SELECT session_id FROM mates WHERE id = ?2))",
                params![msg, id],
            )? > 0 {
                held.insert(msg);
            }
        }
        tx.commit()?;
        if !held.is_empty() {
            let l = inner.live.get_mut(id).unwrap();
            l.waiting.retain(|msg| !held.contains(msg.as_str()));
            l.model_access_held = true;
            self.refresh(inner, id, true);
        }
        Ok(())
    }

    /// Revisit only the mates held by the catalog. flush leaves the queued
    /// rows untouched until the selection can run again.
    fn resume_model_dispatch(&self) {
        let mut inner = self.lock();
        let held: Vec<_> = inner
            .live
            .iter()
            .filter(|(_, l)| l.model_access_held)
            .map(|(id, _)| id.clone())
            .collect();
        for id in held {
            let _ = self.flush(&mut inner, &id);
        }
    }

    /// Whether `model` runs on the profile's Console key, not the owner's login.
    fn on_own_key(&self, profile: &str, model: Option<&str>) -> bool {
        crate::agents::agent_of(model).id == "claude"
            && profiles::profile_mode(&self.cfg.profiles_dir.join(profile))
                == ttyl_api::api::ProfileMode::ApiKey
    }

    fn model_access(&self, profile: &str, model: Option<&str>) -> Option<String> {
        if self.on_own_key(profile, model) {
            return None;
        }
        self.agents.model_access(model)
    }

    /// Sends every undelivered owner message to the channel, oldest first.
    /// A message for another of the mate's sessions waits until the mate
    /// switches to it (`Core::switch_due`), and all of them wait while the
    /// mate wraps up a session. When they start its next turn, the Captain
    /// first moves it inside the crew's bounds (core/bounds.rs).
    fn flush(&self, inner: &mut Inner, mate_id: &str) -> rusqlite::Result<()> {
        let Some(l) = inner.live.get(mate_id) else {
            return Ok(());
        };
        // A wrap-up holds the rest until it ends (core/wrap_up.rs), and a new
        // model from the Captain until the session restarts on it.
        if l.channel.is_none()
            || l.wrap_up.is_some()
            || l.model_due.is_some()
            || inner.is_mate_budget_paused(l)
        {
            return Ok(());
        }
        type Pending = (
            String,
            String,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        );
        let pending: Vec<Pending> = {
            let mut stmt = inner.db.prepare(
                "SELECT id, kind, text, grp, recipients, from_label, run, attachments, tone FROM messages
                 WHERE mate_id = ?1 AND role = 'user' AND delivered_at IS NULL
                   AND (hold_until IS NULL OR hold_until <= ?2)
                   AND (session_id IS NULL OR session_id = (SELECT session_id FROM mates WHERE id = ?1))
                 ORDER BY seq",
            )?;
            let rows = stmt.query_map(params![mate_id, now_ms()], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            })?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let unavailable = self.model_access(&l.rec.profile, l.rec.model.as_deref());
        let held = !pending.is_empty() && unavailable.is_some();
        if held != l.model_access_held {
            inner.live.get_mut(mate_id).unwrap().model_access_held = held;
            self.refresh(inner, mate_id, true);
        }
        if held {
            return Ok(());
        }
        let l = &inner.live[mate_id];
        // They start its next turn: the Captain steers it first.
        if !pending.is_empty() && !captain_coding::check_pending(inner, mate_id)? {
            return Ok(());
        }
        let starts = !pending.is_empty() && !sessions::mid_turn(inner, l);
        if starts && self.steer_at_turn(inner, mate_id) {
            return Ok(());
        }
        if starts {
            let l = inner.live.get_mut(mate_id).unwrap();
            l.dispatched_model = l.rec.model.clone().map(|model| {
                let generation = self
                    .agents
                    .generation(crate::agents::agent_of(Some(&model)).id);
                (model, generation)
            });
        }
        let l = &inner.live[mate_id];
        let now = now_ms();
        let mut withdrawn = untold_withdrawals(&inner.db, mate_id)?;
        // The Crew Feed's digest rides with one turn, once (#667).
        let mut fed = false;
        for (id, kind, text, group, recipients, from, run, attached, tone) in pending {
            let attachments: Vec<Attachment> = attached
                .and_then(|a| serde_json::from_str(&a).ok())
                .unwrap_or_default();
            let kind = match kind.as_str() {
                "routine" => EventKind::Routine,
                "system" | "memory_pass" => EventKind::System,
                "handoff" => EventKind::Handoff,
                _ => EventKind::Chat,
            };
            let sender = match kind {
                EventKind::Handoff => "mate",
                EventKind::System => "ttyld",
                _ => "owner",
            };
            // The owner's slash command must reach Claude Code as typed, so a
            // withdrawal note waits for the message after it.
            let command = kind == EventKind::Chat && text.trim_start().starts_with('/');
            let told = if command { &[][..] } else { &withdrawn[..] };
            let mut content = with_attachment_list(&text, &attachments);
            if let Some(note) = tone.as_deref().and_then(call::tone_note) {
                content = format!("{note}\n\n{content}");
            }
            let mut content = with_withdrawals(told, content);
            // After the message, so what precedes it stays as the cache has it.
            let mut digest = None;
            if !fed && !command && matches!(kind, EventKind::Chat | EventKind::Handoff) {
                digest = crew_feed::digest_for(&inner.db, mate_id);
                if let Some((text, _, _)) = &digest {
                    content.push_str(text);
                }
            }
            if let Some(note) = run
                .as_deref()
                .filter(|_| kind == EventKind::Handoff)
                .and_then(|r| crew_claims::closing_note(&inner.db, mate_id, r))
            {
                content.push_str(&note);
                if let Some(delegation) = crew_delegate::note(inner, mate_id) {
                    content.push_str(&delegation);
                }
            }
            let epoch = run
                .as_deref()
                .and_then(|r| crew_claims::epoch_for(&inner.db, mate_id, r))
                .map(|e| e.to_string());
            let sent = l.send(DaemonFrame::Event {
                attachments,
                content,
                meta: EventMeta {
                    mate_id: mate_id.into(),
                    msg_id: id.clone(),
                    kind,
                    sender: sender.into(),
                    group,
                    recipients,
                    from,
                    run,
                    epoch,
                },
            });
            if !sent {
                break;
            }
            inner.db.execute(
                "UPDATE messages SET delivered_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            if let Some((text, n, seqs)) = digest {
                crew_feed::delivered(&inner.db, n, mate_id, &seqs, &text);
                fed = true;
            }
            if !told.is_empty() {
                mark_told(&inner.db, told, now)?;
                withdrawn.clear();
            }
        }
        Ok(())
    }
}

/// Messages the owner took back after mate `mate_id`'s turn took them
/// (core/routes.rs, `Effect::Withdraw`), in the mate's current session,
/// that its agent hasn't been told of: id and text. The session still
/// holds them, so the next message it gets carries a note.
fn untold_withdrawals(db: &Connection, mate_id: &str) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt = db.prepare(
        "SELECT id, text FROM messages
         WHERE mate_id = ?1 AND withdrawn_at IS NOT NULL AND withdrawn_told_at IS NULL
           AND (session_id IS NULL OR session_id = (SELECT session_id FROM mates WHERE id = ?1))
         ORDER BY seq",
    )?;
    let rows = stmt.query_map([mate_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.collect()
}

/// `content` with a note ahead of it for each of the `withdrawn` messages.
fn with_withdrawals(withdrawn: &[(String, String)], content: String) -> String {
    if withdrawn.is_empty() {
        return content;
    }
    let mut out = String::new();
    for (_, text) in withdrawn {
        out.push_str(&format!(
            "The owner withdrew their message \"{}\". Don't act on it.\n",
            truncate(text, 120)
        ));
    }
    out.push('\n');
    out.push_str(&content);
    out
}

/// The agent has read the note on each of the `withdrawn` messages.
fn mark_told(db: &Connection, withdrawn: &[(String, String)], now: i64) -> rusqlite::Result<()> {
    for (id, _) in withdrawn {
        db.execute(
            "UPDATE messages SET withdrawn_told_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
    }
    Ok(())
}

/// The tool call a mate runs, as clients see it.
fn busy_view(b: &status::Busy) -> ttyl_api::api::BusyView {
    ttyl_api::api::BusyView {
        tool: b.tool.clone(),
        since: b.since,
        active: b.worked_at == Some(b.heard_at),
    }
}

/// Marks owner messages answered: the given one and everything before it,
/// or every delivered message when no id is given. Returns the id answered.
fn mark_answered(
    inner: &mut Inner,
    mate_id: &str,
    msg_id: Option<&str>,
    now: i64,
) -> rusqlite::Result<Option<String>> {
    let target: Option<(String, i64)> = match msg_id {
        Some(m) => inner
            .db
            .query_row(
                "SELECT id, seq FROM messages WHERE id = ?1 AND mate_id = ?2 AND role = 'user'",
                params![m, mate_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?,
        None => None,
    };
    let (answered, upto) = match target {
        Some((id, seq)) => (Some(id), seq),
        None => {
            let last: Option<String> = inner
                .db
                .query_row(
                    "SELECT id FROM messages WHERE mate_id = ?1 AND role = 'user'
                     AND kind = 'chat' AND delivered_at IS NOT NULL ORDER BY seq DESC LIMIT 1",
                    [mate_id],
                    |r| r.get(0),
                )
                .optional()?;
            (last, i64::MAX)
        }
    };
    inner.db.execute(
        "UPDATE messages SET answered_at = ?3
         WHERE mate_id = ?1 AND role = 'user' AND answered_at IS NULL
           AND delivered_at IS NOT NULL AND seq <= ?2",
        params![mate_id, upto, now],
    )?;
    Ok(answered)
}

/// Whether a mate other than `except` in `workspace`'s roster has `name`.
fn name_taken(inner: &Inner, name: &str, workspace: u32, except: Option<&str>) -> bool {
    roster::roster(inner, workspace)
        .any(|l| Some(l.rec.id.as_str()) != except && l.rec.name.as_deref() == Some(name))
}

/// The open mate called `name` in `workspace`'s roster (names repeat
/// across workspaces, like each workspace's `pm`), or with no workspace
/// the lowest-numbered one anywhere.
fn by_name<'a>(inner: &'a Inner, name: &str, workspace: Option<u32>) -> Option<&'a Live> {
    inner
        .live
        .values()
        .filter(|l| {
            !l.closing
                && l.rec.name.as_deref() == Some(name)
                && workspace.is_none_or(|n| l.rec.in_roster(n))
        })
        .min_by_key(|l| l.rec.number)
}

/// An open mate by name or number, for the tools that point at another
/// mate (`show_box`, `read_box`). Unlike a handoff, nothing is started.
fn open_mate(inner: &Inner, from: &str, want: &str) -> Result<String, String> {
    let want = want
        .trim()
        .trim_start_matches(['@', '#'])
        .to_ascii_lowercase();
    if want.is_empty() {
        return Err("say which mate: a name or a number".into());
    }
    let open = || inner.live.values().filter(|l| !l.closing);
    let by_number = want.parse::<u32>().ok();
    let found = match by_number {
        Some(n) => open().find(|l| l.rec.number == n),
        None => by_name(
            inner,
            &want,
            inner
                .live
                .get(from)
                .map(|l| sessions::runs_in(&inner.db, &l.rec)),
        ),
    };
    found.map(|l| l.rec.id.clone()).ok_or_else(|| {
        let mut others: Vec<(u32, String)> = open()
            .filter(|l| l.rec.id != from)
            .map(|l| (l.rec.number, l.label()))
            .collect();
        others.sort();
        let names: Vec<String> = others.into_iter().map(|(_, s)| s).collect();
        format!(
            "no open mate is `{want}`. Open mates: {}",
            if names.is_empty() {
                "none".into()
            } else {
                names.join(", ")
            }
        )
    })
}

/// Messages `read_box` returns by default, and at most.
pub const READ_BOX_DEFAULT: u32 = 20;
pub const READ_BOX_MAX: u32 = 50;
/// Longest single message `read_box` passes on.
const READ_BOX_MSG_CHARS: usize = 2_000;

/// role, kind, text and handoff sender of one message in a box.
type BoxLine = (String, String, String, Option<String>);

/// The latest messages in a mate's box, oldest first, one per paragraph:
/// those of its current session, or of `session`, one of its sessions.
fn read_box(
    inner: &Inner,
    from: &str,
    want: &str,
    limit: Option<u32>,
    session: Option<&str>,
) -> Result<String, String> {
    let id = open_mate(inner, from, want)?;
    let l = inner.live.get(&id).ok_or("that mate just closed")?;
    let who = l.label();
    let limit = limit.unwrap_or(READ_BOX_DEFAULT).clamp(1, READ_BOX_MAX);
    let read = (|| -> rusqlite::Result<Option<(String, String, Vec<BoxLine>)>> {
        let found: Option<(String, String)> = inner
            .db
            .query_row(
                "SELECT id, title FROM sessions
                 WHERE mate_id = ?1 AND id = COALESCE(?2, (SELECT session_id FROM mates WHERE id = ?1))",
                params![id, session.map(str::trim)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((sid, title)) = found else {
            return Ok(None);
        };
        let mut stmt = inner.db.prepare(
            "SELECT role, kind, text, from_label FROM messages
             WHERE session_id = ?1 AND NOT (role = 'user' AND kind IN ('system', 'wrap_up', 'memory_pass'))
             ORDER BY seq DESC LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![sid, limit], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Some((sid, title, rows)))
    })()
    .map_err(|e| format!("couldn't read that box: {e}"))?;
    let Some((sid, title, rows)) = read else {
        return Err(match session {
            Some(s) => format!("{who} has no session `{}`", s.trim()),
            None => format!("{who} has no session yet"),
        });
    };
    let status = format!("{:?}", l.derived.status).to_ascii_lowercase();
    let mut out = format!(
        "{who}'s box ({status}), session {sid} \"{title}\", latest {} messages:\n",
        rows.len()
    );
    for (role, kind, text, from_label) in rows.into_iter().rev() {
        let speaker = match (role.as_str(), kind.as_str()) {
            ("user", "handoff") => {
                format!("handoff from {}", from_label.as_deref().unwrap_or("a mate"))
            }
            ("user", "routine") => "routine".to_owned(),
            ("user", _) => "owner".to_owned(),
            ("mate", _) => who.clone(),
            _ => "ttyl".to_owned(),
        };
        out.push_str(&format!(
            "\n{speaker}: {}\n",
            truncate(text.trim(), READ_BOX_MSG_CHARS)
        ));
    }
    Ok(out)
}

/// The most files, folders and images one message can carry.
pub const MAX_ATTACHMENTS: usize = 20;
/// Largest image sent to the model as an image; bigger ones go by path.
pub const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
/// Largest attached file the phone may download to show it.
pub const MAX_SHOWN_BYTES: u64 = 50 * 1024 * 1024;
/// Largest paste or upload ttyld keeps for an attachment.
pub const MAX_UPLOAD_BYTES: usize = 25 * 1024 * 1024;

/// A file's media type, by extension, for clients that can preview it.
pub(crate) fn known_content_type(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    Some(match ext.as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("heic") => "image/heic",
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        Some("md" | "markdown") => "text/markdown; charset=utf-8",
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("json") => "application/json",
        Some("csv") => "text/csv; charset=utf-8",
        Some("tsv") => "text/tab-separated-values; charset=utf-8",
        Some(
            "txt" | "log" | "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "swift" | "go" | "rb"
            | "sh" | "toml" | "yaml" | "yml" | "css" | "sql" | "c" | "h" | "cpp" | "java" | "kt",
        ) => "text/plain; charset=utf-8",
        _ => return None,
    })
}

/// An image's media type, by extension.
fn image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => return None,
    })
}

/// What counts as an image the model can look at, by extension.
fn image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .is_some_and(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp"))
}

/// Checks attached paths and says what each one is. Paths must be absolute
/// and exist; the mate reads them itself, under its usual approvals.
fn check_attachments(list: &[AttachIn]) -> Result<Vec<Attachment>> {
    if list.len() > MAX_ATTACHMENTS {
        return Err(CoreError::BadRequest(format!(
            "at most {MAX_ATTACHMENTS} attachments per message"
        )));
    }
    let mut out: Vec<Attachment> = Vec::new();
    for a in list {
        let path = Path::new(a.path.trim());
        if !path.is_absolute() {
            return Err(CoreError::BadRequest(format!(
                "attach files by their full path, not `{}`",
                a.path
            )));
        }
        let meta = std::fs::metadata(path)
            .map_err(|_| CoreError::BadRequest(format!("can't find {}", path.display())))?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.display().to_string());
        let (kind, size) = if meta.is_dir() {
            (AttachmentKind::Folder, 0)
        } else if image_ext(path) && meta.len() <= MAX_IMAGE_BYTES {
            (AttachmentKind::Image, meta.len())
        } else {
            (AttachmentKind::File, meta.len())
        };
        let path = path.display().to_string();
        if out.iter().any(|x| x.path == path) {
            continue;
        }
        out.push(Attachment {
            name,
            path,
            kind,
            size,
            artifact: None,
            artifact_version: None,
            artifact_source: None,
        });
    }
    Ok(out)
}

/// What an attachment is, as a session or the router reads it: `image`,
/// `file`, `folder`, or `artifact “Launch plan”`.
fn attachment_kind(a: &Attachment) -> String {
    if a.artifact.is_some() {
        return format!("artifact “{}”", a.name);
    }
    match a.kind {
        AttachmentKind::Image => "image",
        AttachmentKind::File => "file",
        AttachmentKind::Folder => "folder",
    }
    .to_owned()
}

/// The message as a session reads it: the text, then one line per
/// attachment with its full path.
fn with_attachment_list(text: &str, attachments: &[Attachment]) -> String {
    if attachments.is_empty() {
        return text.to_owned();
    }
    let mut out = text.to_owned();
    out.push_str(if text.is_empty() {
        "Attached:"
    } else {
        "\n\nAttached:"
    });
    for a in attachments {
        out.push_str(&format!("\n- {} ({})", a.path, attachment_kind(a)));
    }
    out
}

/// The last `n` messages of the mate's current session.
fn recent_transcript(db: &Connection, mate_id: &str, n: u32) -> rusqlite::Result<String> {
    let mut stmt = db.prepare(
        "SELECT role, text FROM messages
         WHERE session_id = (SELECT session_id FROM mates WHERE id = ?1)
           AND kind IN ('chat', 'handoff')
           AND NOT (role = 'user' AND delivered_at IS NULL)
         ORDER BY seq DESC LIMIT ?2",
    )?;
    let mut lines: Vec<String> = stmt
        .query_map(params![mate_id, n], |r| {
            let role: String = r.get(0)?;
            let text: String = r.get(1)?;
            // ttyld's own lines in the box (a stop, a consult, a reassign)
            // were never the mate's words.
            let who = match role.as_str() {
                "user" => "Owner",
                "system" => "ttyl",
                _ => "You",
            };
            Ok(format!("{who}: {text}"))
        })?
        .collect::<rusqlite::Result<_>>()?;
    lines.reverse();
    Ok(lines.join("\n\n"))
}

/// `your name is X`, `call yourself X` or `/rename X` as the whole message,
/// and the same in Portuguese (`seu nome é X`, `se chama X`).
pub fn parse_rename(text: &str) -> Option<String> {
    let t = text.trim().trim_end_matches(['.', '!']);
    let lower = t.to_lowercase();
    for prefix in [
        "/rename ",
        "your name is ",
        "call yourself ",
        "your name's ",
        "seu nome é ",
        "teu nome é ",
        "seu nome agora é ",
        "se chama ",
        "se chame ",
        "te chama ",
        "pode se chamar ",
    ] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let rest = rest.trim().trim_matches(['`', '"', '\'']);
            if !rest.is_empty() && !rest.contains(char::is_whitespace) {
                return Some(rest.to_owned());
            }
        }
    }
    None
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_owned()
    } else {
        let mut out: String = s.chars().take(max - 1).collect();
        out.push('…');
        out
    }
}

/// The mode a new mate starts in: the owner's default, except that Auto
/// becomes Ask on an agent that has no Auto, so the chip never claims it.
fn start_mode(want: PermissionMode, model: Option<&str>) -> PermissionMode {
    if want == PermissionMode::Auto && !crate::agents::supports_auto(crate::agents::agent_of(model))
    {
        PermissionMode::Ask
    } else {
        want
    }
}

/// A model alias, a Claude model id, or another agent and its model
/// (crate::agents).
fn check_model(m: &str) -> Result<String> {
    crate::agents::check_model(m).map_err(CoreError::BadRequest)
}

fn settings_frame(rec: &Record) -> DaemonFrame {
    DaemonFrame::Settings {
        effort: rec.effort.clone(),
        permission_mode: rec.permission_mode,
    }
}

/// The columns [`row_to_record`] reads, in its order.
const MATE_COLUMNS: &str = "id, number, name, profile, slot, secret, window, suggested_name,
     suggested_once, created_at, workspace, model, effort, permission_mode, parent_id,
     agent_type, global, role, steer_by, steer_at, steer_pinned, second";

/// A mate's row. Its invites are another table's: none until loaded.
fn row_to_record(r: &rusqlite::Row<'_>) -> rusqlite::Result<Record> {
    let window: Option<String> = r.get(6)?;
    Ok(Record {
        id: r.get(0)?,
        number: r.get(1)?,
        name: r.get(2)?,
        profile: r.get(3)?,
        slot: r.get(4)?,
        secret: r.get(5)?,
        window: window.and_then(|w| serde_json::from_str(&w).ok()),
        suggested_name: r.get(7)?,
        suggested_once: r.get::<_, i64>(8)? != 0,
        created_at: r.get(9)?,
        workspace: r.get::<_, Option<u32>>(10)?.unwrap_or(1).max(1),
        model: r.get(11)?,
        effort: r.get(12)?,
        permission_mode: PermissionMode::parse(
            r.get::<_, Option<String>>(13)?.as_deref().unwrap_or(""),
        ),
        parent: r.get(14)?,
        agent_type: r.get(15)?,
        global: r.get::<_, i64>(16)? != 0,
        invited: BTreeSet::new(),
        role: r.get(17)?,
        steer: Steer {
            by: r.get::<_, Option<String>>(18)?.unwrap_or_default(),
            at: r.get::<_, Option<i64>>(19)?.unwrap_or(0),
            pinned: r.get::<_, i64>(20)? != 0,
        },
        second: r.get::<_, i64>(21)? != 0,
    })
}

/// A route as JSON in [`RouteView`]'s shape, from `routes r`
/// (core/routes.rs): the title is the session its message went into after
/// a switch back or a clear, and a reassign's two routes name each other's
/// mate.
macro_rules! route_json {
    () => {
        "json_object(
            'id', r.id, 'rule', r.rule, 'state', r.state, 'workspace', r.workspace,
            'decision', json(r.decision), 'why', r.why,
            'session_title', CASE WHEN json_type(r.decision, '$.switch_back') IS NOT NULL
                                    OR json_type(r.decision, '$.clear') IS NOT NULL
                             THEN (SELECT s.title FROM messages x
                                   JOIN sessions s ON s.id = x.session_id
                                   WHERE x.id = r.msg_id)
                             WHEN json_type(r.decision, '$.pick_up') IS NOT NULL
                             THEN (SELECT s.title FROM sessions s
                                   WHERE s.id = json_extract(r.decision, '$.pick_up.session_id')) END,
            'picked_up_from', CASE WHEN json_type(r.decision, '$.pick_up') IS NOT NULL
                              THEN (SELECT i.agent FROM imports i
                                    WHERE i.session_id = json_extract(r.decision, '$.pick_up.session_id')) END,
            'reassigned_from', CASE WHEN r.rule = 'owner'
                               THEN (SELECT COALESCE(json_extract(o.decision, '$.continue.mate_id'),
                                                     json_extract(o.decision, '$.switch_back.mate_id'),
                                                     json_extract(o.decision, '$.clear.mate_id'),
                                                     json_extract(o.decision, '$.propose.mate_id'),
                                                     json_extract(o.decision, '$.pick_up.mate_id'))
                                     FROM routes o WHERE o.replaced_by = r.id) END,
            'reassigned_to', CASE WHEN r.replaced_by IS NOT NULL
                             THEN (SELECT COALESCE(json_extract(n.decision, '$.continue.mate_id'),
                                                   json_extract(n.decision, '$.pick_up.mate_id'))
                                   FROM routes n WHERE n.id = r.replaced_by) END,
            'from', r.from_id,
            'text', CASE WHEN r.state IN ('proposed', 'asking') THEN NULLIF(r.text, '') END)"
    };
}

/// A message in a session its mate hasn't moved into since the message
/// landed there (core/sessions.rs, `arrive`): its box shows it once the
/// mate moves in, after what it does until then. What the owner or a
/// handoff sent and the mate hasn't got yet shows at once, waiting at the
/// end of the box.
const WAITS_TO_SHOW: &str =
    "m.session_id IS NOT (SELECT c.session_id FROM mates c WHERE c.id = m.mate_id)
     AND m.seq > COALESCE((SELECT s.left_seq FROM sessions s WHERE s.id = m.session_id),
                          9223372036854775807)
     AND NOT (m.role = 'user' AND m.delivered_at IS NULL AND m.kind IN ('chat', 'handoff'))";

/// The columns [`row_to_message`] reads, in its order.
const SELECT_MESSAGES: &str = concat!(
    "SELECT m.id, m.mate_id, m.role, m.text, m.grp, m.recipients, m.reply_to,
            m.file_id, f.name, f.size, m.created_at, m.options, m.routine_id, m.speak,
            m.from_label, m.run, m.search, m.attachments,
            a.id, a.title, a.kind, m.artifact_version, m.session_id, m.kind = 'wrap_up',
            CASE WHEN p.id IS NOT NULL THEN json_object(
                'id', p.id, 'workspace', p.workspace, 'mate_id', p.mate_id, 'state', p.state,
                'changes', json(COALESCE(p.changes, '[]')), 'created_at', p.created_at,
                'resolved_at', p.resolved_at) END,
            CASE WHEN r.id IS NOT NULL THEN ",
    route_json!(),
    " END, m.withdrawn_at IS NOT NULL, m.seq, m.rating
     FROM messages m
     LEFT JOIN files f ON f.id = m.file_id
     LEFT JOIN artifacts a ON a.id = m.artifact_id
     LEFT JOIN memory_passes p ON p.msg_id = m.id
     LEFT JOIN routes r ON r.id = m.route_id"
);

fn row_to_message(r: &rusqlite::Row<'_>) -> rusqlite::Result<MessageView> {
    let role: String = r.get(2)?;
    let file_id: Option<String> = r.get(7)?;
    let file = match file_id {
        Some(id) => Some(FileRef {
            id,
            name: r.get(8)?,
            size: r.get::<_, i64>(9)? as u64,
        }),
        None => None,
    };
    Ok(MessageView {
        id: r.get(0)?,
        mate_id: r.get(1)?,
        role: match role.as_str() {
            "user" => Role::User,
            "mate" => Role::Mate,
            _ => Role::System,
        },
        text: r.get(3)?,
        group: r.get(4)?,
        recipients: r.get(5)?,
        reply_to: r.get(6)?,
        options: r
            .get::<_, Option<String>>(11)?
            .and_then(|o| serde_json::from_str(&o).ok())
            .unwrap_or_default(),
        file,
        created_at: r.get(10)?,
        routine: r.get(12)?,
        speak: r.get(13)?,
        from: r.get(14)?,
        run: r.get(15)?,
        search: r
            .get::<_, Option<String>>(16)?
            .and_then(|o| serde_json::from_str(&o).ok()),
        attachments: r
            .get::<_, Option<String>>(17)?
            .and_then(|o| serde_json::from_str(&o).ok())
            .unwrap_or_default(),
        artifact: match r.get::<_, Option<String>>(18)? {
            Some(id) => Some(ArtifactRef {
                id,
                title: r.get(19)?,
                kind: ArtifactKind::parse(&r.get::<_, String>(20)?),
                version: r.get(21)?,
            }),
            None => None,
        },
        session: r.get(22)?,
        wrap_up: r.get(23)?,
        memory_pass: r
            .get::<_, Option<String>>(24)?
            .and_then(|o| serde_json::from_str(&o).ok()),
        route: r
            .get::<_, Option<String>>(25)?
            .and_then(|o| routes::parse_view(&o).ok())
            .map(Box::new),
        withdrawn: r.get(26)?,
        seq: r.get(27)?,
        rating: match r.get::<_, Option<String>>(28)?.as_deref() {
            Some("up") => Some(Rating::Up),
            Some("down") => Some(Rating::Down),
            _ => None,
        },
    })
}

fn row_to_approval(r: &rusqlite::Row<'_>) -> rusqlite::Result<ApprovalView> {
    Ok(ApprovalView {
        id: r.get(0)?,
        mate_id: r.get(1)?,
        tool_name: r.get(2)?,
        description: r.get(3)?,
        input_preview: r.get(4)?,
        created_at: r.get(5)?,
        folder: r.get(6)?,
        changes: r.get(7)?,
        reaches: r.get(8)?,
    })
}

mod activity;
mod appearance;
mod artifact_drafts;
mod artifact_edits;
mod artifacts;
mod attention;
mod background;
pub mod backlog;
mod bounds;
mod browse;
mod budget;
mod builds;
mod call;
mod cap;
mod captain;
mod captain_coding;
mod captain_crew;
mod captain_sense;
mod cleanup;
mod compact;
mod consolidate;
mod consult;
pub mod crew;
mod crew_baseline;
mod crew_claims;
mod crew_delegate;
mod crew_drift;
mod crew_events;
mod crew_feed;
mod crew_feed_model;
mod crew_guard;
mod crew_map_apply;
mod crew_map_edit;
mod crew_map_pins;
mod crew_map_route;
mod crew_progress;
mod crew_proposals;
mod crew_queue;
mod crew_review_ci;
mod crew_rubrics;
mod crew_run_scores;
pub mod crew_scan;
mod crew_scan_collect;
mod crew_scores;
mod crew_tasks;
pub mod crew_touches;
mod crew_waits;
mod defaults;
mod factory;
mod gh_routines;
mod grants;
mod helpers;
mod host;
mod import;
mod live_talks;
mod locale;
mod mem_caps;
mod memory;
mod merge_facts;
mod move_mate;
mod placed;
mod plugins;
mod pr_sets;
mod profiles;
mod prototypes;
mod prs;
pub mod quick;
mod recall;
mod roster;
mod router;
mod router_asks;
mod router_chat;
mod routes;
mod routines;
pub(crate) mod scan;
mod second;
pub(crate) mod sessions;
mod set;
mod skills;
mod sleep;
mod sources;
mod stats;
mod steer;
mod steer_rules;
mod studio;
mod subagents;
mod switch;
mod talks;
mod team;
#[cfg(test)]
mod tests;
mod tree;
mod turn_changes;
mod usage;
mod workspaces;
mod wrap_up;
