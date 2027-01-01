//! The app API served by `ttyld` on its Unix socket (`/v1/...`), and the
//! events on `/v1/stream`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::channel::Behavior;
use crate::Status;

/// One open mate as the app sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MateView {
    /// What the mate's process tree weighs and how that sits against its
    /// memory caps (#825). Absent until the first sample.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mem: Option<MemUse>,
    pub id: String,
    /// 1-based number, the lowest free one when it started; `⌘N` reaches
    /// 1 to 9, and higher numbers go by name.
    pub number: u32,
    pub name: Option<String>,
    pub profile: String,
    /// 0-based identity slot: picks the clip glyph and the tint (slot mod 9).
    /// Stays fixed until the mate is archived.
    pub slot: u32,
    pub status: Status,
    /// Latest `set_status` note, or the reason for `error`.
    pub status_note: Option<String>,
    /// The emoji the mate put on its dock badge with `set_status`, while
    /// that status still drives the icon. Never set for `error`.
    #[serde(default)]
    pub status_emoji: Option<String>,
    /// Name the mate proposed with `suggest_name`, until accepted or
    /// dismissed.
    pub suggested_name: Option<String>,
    pub unread: u32,
    pub window: Option<WindowState>,
    /// The workspace the mate belongs to (1-based). The app groups the
    /// mate icons by it beside the input bar.
    #[serde(default = "first_workspace")]
    pub workspace: u32,
    /// A global mate can be invited into any workspace's roster
    /// (`POST /v1/workspaces/{n}/roster`), and works there in a session of
    /// that workspace.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub global: bool,
    /// The workspaces it is invited into, besides its own, in order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub invited: Vec<u32>,
    /// What it covers, in a line or two, for the router to read. The
    /// owner's (`PATCH /v1/mates/{id} {role}`), else a team mate's role
    /// blurb (pm, eng, review), else none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// The Claude model the mate runs on (`opus`, `sonnet`, `haiku` or a
    /// full model id); `None` uses its profile's default.
    #[serde(default)]
    pub model: Option<String>,
    /// Queued messages are waiting for the selected model or login.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub model_access_held: bool,
    /// Its agent is signed out on this machine: the command that signs in
    /// (`claude auth login`), which `POST /v1/mates/{id}/terms` runs with
    /// kind `login`. Never for a mate on its profile's own key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sign_in: Option<String>,
    /// How hard it thinks: `low`, `medium`, `high`, `xhigh` or `max`;
    /// `None` uses the model's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// What it may do without asking (see [`PermissionMode`]).
    #[serde(default)]
    pub permission_mode: PermissionMode,
    /// The mode its agent really runs in, as the worker reported it, when
    /// that is not the chosen one (an agent with no Auto mode stays in
    /// ask). `None` while they agree or the worker has not said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode_applied: Option<PermissionMode>,
    /// Who last set its model, effort or mode, and whether the Captain may
    /// change them (docs/CREW-STEERING.md).
    #[serde(default)]
    pub steer: Steer,
    /// The model id its session reported running (`claude-opus-5-5`), when
    /// it has said. `None` before the first turn or for agents that don't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_running: Option<String>,
    /// Unix milliseconds.
    pub created_at: i64,
    /// Unix milliseconds of the last status change.
    pub status_since: i64,
    /// The tool call its session is running, from its worker's beats: the
    /// first comes a minute into the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub busy: Option<BusyView>,
    /// Unix milliseconds of its last sign of life (a frame from its session,
    /// a delivery, a tool ending) as of this view. A view goes out when
    /// something on it changes, not on every frame, so its running turn's
    /// own times may be newer.
    #[serde(default)]
    pub last_activity_at: i64,
    /// The owner's messages waiting behind the running turn (or for the
    /// session to connect), oldest first. Each can be sent now, edited or
    /// removed.
    #[serde(default)]
    pub queued: Vec<QueuedMessage>,
    /// Slash commands its session can run, without the slash, as its
    /// session reported them. Empty until it does.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<String>,
    /// For a helper: the mate that started it. Helpers show in their
    /// parent's box, not in the workspace row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// It isn't a helper but its `parent`'s second worker: the same mate, on
    /// another task (docs/crew.md, "Several tasks per mate").
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub second_worker: bool,
    /// For a helper: the Claude Code agent it runs as, e.g. a plugin's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_type: Option<String>,
    /// Its group in the inbox (docs/DESIGN.md, "Inbox").
    #[serde(default)]
    pub attention: Attention,
    /// Put off by the owner (⌘L) until this time, Unix ms. `0` means until
    /// it next replies, asks or fails.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later_until: Option<i64>,
    /// Came back from Later and the owner hasn't looked yet.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub back: bool,
    /// The first line of its latest reply, for its inbox row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_reply: Option<String>,
    /// Since when it has been settled (Unix ms). A mate settled for a day
    /// settles its session and sleeps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_since: Option<i64>,
    /// One of its helpers waiting on the owner: `#11 tests: wants to use Bash`.
    /// Its ask shows on this mate's inbox row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub helper_ask: Option<String>,
    /// Idle long enough that its session was stopped to save memory. It
    /// starts again, picking up its conversation, on its next message.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub asleep: bool,
    /// Pull requests it linked in its replies, with their state on GitHub.
    /// When the last one merges, the mate settles.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub prs: Vec<PrLink>,
    /// The branch it last cut across its repositories with `start_branch`
    /// or `/branch` (core/set.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Its current session (`GET /v1/mates/{id}/sessions`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// The peer it runs on (docs/HOSTS.md): a host id from
    /// `GET /v1/hosts`. `None` is this ttyld. A peer's mate ids carry the
    /// host as a prefix, `{host}:{id}`, which clients treat as opaque.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
}

/// Who last steered a mate ([`MateView::steer`]).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Steer {
    /// `owner` or `captain`; empty while nobody has steered the mate.
    #[serde(default)]
    pub by: String,
    /// Unix ms of that steer; 0 while none.
    #[serde(default)]
    pub at: i64,
    /// Set by any owner `PATCH` of model, effort or permission_mode. The
    /// Captain leaves a pinned mate alone.
    #[serde(default)]
    pub pinned: bool,
}

/// The tool call a mate's session is running ([`MateView::busy`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BusyView {
    /// What it runs, as the box shows a tool step (`Bash cargo build`).
    pub tool: String,
    /// Unix milliseconds: when the call started.
    pub since: i64,
    /// The latest beat found its processes using CPU.
    pub active: bool,
}

/// A pull request a mate opened or linked (docs/SPEC.md, "Pull requests").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrLink {
    /// `owner/name`.
    pub repo: String,
    pub number: u64,
    pub url: String,
    pub state: PrState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrState {
    Open,
    Draft,
    Merged,
    Closed,
}

impl PrState {
    pub fn as_str(self) -> &'static str {
        match self {
            PrState::Open => "open",
            PrState::Draft => "draft",
            PrState::Merged => "merged",
            PrState::Closed => "closed",
        }
    }

    pub fn parse(s: &str) -> PrState {
        match s {
            "draft" => PrState::Draft,
            "merged" => PrState::Merged,
            "closed" => PrState::Closed,
            _ => PrState::Open,
        }
    }

    /// Still worth asking GitHub about.
    pub fn is_live(self) -> bool {
        matches!(self, PrState::Open | PrState::Draft)
    }
}

/// Which inbox group a mate is in, like t3code's sidebar: what needs you,
/// what is working, what you put off, and what is done.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Attention {
    /// An approval, question, merge or error; a reply you haven't seen;
    /// back from Later; or stalled for over ten minutes.
    NeedsYou,
    Working,
    /// Put off with ⌘L. Its notifications wait too.
    Later,
    /// Idle, and you've seen its last reply.
    #[default]
    Settled,
}

/// A mate stalled this long moves from Working to Needs you.
pub const STALLED_NEEDS_YOU_MS: i64 = 10 * 60_000;
/// A mate settled this long settles its session (`done`) and sleeps. It
/// stays in the roster with its number.
pub const SETTLE_AFTER_MS: i64 = 24 * 3_600_000;

/// The inbox group for these facts. The app computes the same thing from
/// a [`MateView`] so its rows move the moment a reply is read.
pub fn attention_of(
    status: Status,
    unread: u32,
    later: bool,
    back: bool,
    helper_asks: bool,
    status_since: i64,
    now: i64,
) -> Attention {
    if later {
        return Attention::Later;
    }
    match status {
        Status::Ask | Status::Error => Attention::NeedsYou,
        _ if helper_asks || back => Attention::NeedsYou,
        Status::Stalled if now - status_since >= STALLED_NEEDS_YOU_MS => Attention::NeedsYou,
        Status::Running | Status::Stalled => Attention::Working,
        Status::Waiting if unread > 0 => Attention::NeedsYou,
        Status::Waiting | Status::Unreachable => Attention::Settled,
    }
}

/// `PATCH /v1/mates/:id` `later`: put a mate off, or bring it back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Later {
    /// `{"until": 1764230400000}`: until then (Unix ms).
    Until(i64),
    /// `"changes"`: until it next replies, asks or fails.
    Changes,
    /// `"off"`: back now.
    Off,
}

/// `POST /v1/mates/:id/helpers`: start a helper of that mate.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StartHelper {
    pub task: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// A model or another agent (`codex`, `codex/gpt-5.5`); the parent's when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// A Claude Code agent to run as, e.g. `huddle:huddle-worker`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_type: Option<String>,
}

/// An owner message a mate hasn't started on yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedMessage {
    pub id: String,
    pub text: String,
    /// Unix milliseconds.
    pub created_at: i64,
    /// Held until then (Unix ms): sent with "send when limits reset".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold_until: Option<i64>,
}

fn first_workspace() -> u32 {
    1
}

/// A mate archived in the last 30 days, which can be reopened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArchivedMate {
    pub id: String,
    pub name: Option<String>,
    pub archived_at: i64,
    pub last_message: Option<String>,
}

/// Where a session or a run stands (docs/PROJECTS.md, "Session").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    /// Its mate is working in it.
    Active,
    /// Set aside to come back to.
    Waiting,
    Done,
    Archived,
    /// Imported from another agent, with no mate until one picks it up.
    Backlog,
}

impl SessionState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Waiting => "waiting",
            Self::Done => "done",
            Self::Archived => "archived",
            Self::Backlog => "backlog",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "active" => Self::Active,
            "waiting" => Self::Waiting,
            "archived" => Self::Archived,
            "backlog" => Self::Backlog,
            _ => Self::Done,
        }
    }
}

/// One piece of a mate's work (`GET /v1/mates/{id}/sessions`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionView {
    pub id: String,
    /// The owner's first chat message in it, cut at 60 characters; "New
    /// session" until then.
    pub title: String,
    pub state: SessionState,
    /// The agent it runs on: `claude`, `codex`, or another agent's id.
    pub agent: String,
    /// `None` while it is in the backlog.
    pub mate_id: Option<String>,
    /// The run of handoffs it belongs to.
    pub run_id: Option<String>,
    /// When its last message came, or when it started (Unix ms).
    pub updated_at: i64,
    /// Its newest message the box shows, cut at 120 characters.
    pub last_message: Option<String>,
    /// What it did, in one line: the first line of the mate's answer to its
    /// last wrap-up, or else the mate's last reply then, cut at 120
    /// characters. `None` until it is first wrapped up.
    #[serde(default)]
    pub outcome: Option<String>,
    /// The workspace it belongs to (1-based). Its mate runs there while it
    /// is the mate's current session. Older ttyld builds leave it out.
    #[serde(default = "first_workspace")]
    pub workspace: u32,
    /// Where it came from when an import brought it in from another agent;
    /// `None` for ttyl's own. It stays after a mate picks it up.
    #[serde(default)]
    pub imported: Option<ImportedFrom>,
}

/// An imported session's life outside ttyl.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedFrom {
    /// The agent it ran on: `claude`, `codex`, or another agent's id.
    pub agent: String,
    /// The folder it ran in, where it resumes.
    pub folder: String,
    /// Its last turn there (Unix ms).
    pub last_active: i64,
    /// The folder was missing when imported, so it never resumes natively.
    pub gone: bool,
    /// The import read its history.
    #[serde(default)]
    pub kept: bool,
    /// The session still points to the original agent and conversation.
    #[serde(default)]
    pub untouched: bool,
    /// Based on the import and session records. Pickup checks the mate
    /// and whether the original conversation is still reachable and quiet.
    #[serde(default)]
    pub resume: ResumeOutlook,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ResumeOutlook {
    Native,
    History { why: ResumeHistoryReason },
}

impl Default for ResumeOutlook {
    fn default() -> Self {
        // Older daemons cannot say whether the history was read.
        Self::History {
            why: ResumeHistoryReason::HistoryPending,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResumeHistoryReason {
    FolderGone,
    HistoryPending,
    CarriedOn,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WindowState {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// `false` when minimized to the dock.
    pub open: bool,
    #[serde(default)]
    pub expanded: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateMate {
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    /// The workspace it starts in (1-based); 1 when left out.
    #[serde(default)]
    pub workspace: Option<u32>,
    /// The model it runs on. Left out, the default agent's
    /// (`GET /v1/defaults`); `""` is Claude Code on the profile's model.
    #[serde(default)]
    pub model: Option<String>,
    /// The host it runs on: a peer's id from `GET /v1/hosts`. Left out,
    /// or [`LOCAL_HOST`], it runs here. On a peer, its workspace is the
    /// peer's own copy of the hub's (`POST /v1/workspaces/place`). (`auto` comes with placement, docs/HOSTS.md.)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchMate {
    /// `Some("")` clears the name.
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub window: Option<WindowState>,
    /// Marks every message as read.
    #[serde(default)]
    pub read: bool,
    /// Drops the pending name suggestion.
    #[serde(default)]
    pub dismiss_suggestion: bool,
    /// Moves the mate to another profile. Its session restarts there with
    /// the recent conversation.
    #[serde(default)]
    pub profile: Option<String>,
    /// Moves the mate to another workspace (1-based).
    #[serde(default)]
    pub workspace: Option<u32>,
    /// Switches the model. `Some("")` goes back to the profile's default.
    /// An idle session restarts on it at once; a busy one when its turn ends.
    #[serde(default)]
    pub model: Option<String>,
    /// Sets the effort level (`low` to `max`); `Some("")` goes back to the
    /// model's default. Applies from the next turn, without a restart.
    #[serde(default)]
    pub effort: Option<String>,
    /// Sets what the mate may do without asking, from the next tool call.
    #[serde(default)]
    pub permission_mode: Option<PermissionMode>,
    /// Sending `model`, `effort` or `permission_mode` pins the mate, so the
    /// Captain leaves it alone. `Some(false)` unpins it; `Some(true)` pins it
    /// without changing anything else.
    #[serde(default)]
    pub pinned: Option<bool>,
    /// Puts the mate off (⌘L in the inbox), or brings it back.
    #[serde(default)]
    pub later: Option<Later>,
    /// Makes it a global mate, which can be invited into any workspace.
    /// Turning it off is refused while it is invited anywhere.
    #[serde(default)]
    pub global: Option<bool>,
    /// Sets what it covers, up to 200 characters. `Some("")` goes back to
    /// the default: a team role's blurb, else none.
    #[serde(default)]
    pub role: Option<String>,
}

/// `POST /v1/mates/{id}/clear`. The body is optional.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ClearMate {
    /// The workspace the new session starts in: the mate's own (the
    /// default) or one it is invited into.
    #[serde(default)]
    pub workspace: Option<u32>,
}

/// `POST /v1/workspaces/{n}/roster`: invites a global mate in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InviteMate {
    pub mate_id: String,
}

/// A memory folder on the Mac ttyld runs on: a mate's own
/// (`GET /v1/mates/{id}/memory`) or a workspace's project memory
/// (`GET /v1/workspaces/{n}/memory`), for the app to open.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryFolder {
    /// Its full path. ttyld makes the folder if it isn't there yet.
    pub path: String,
}

/// What a mate may do without asking you. Full access (Claude Code's
/// bypass mode) is left out on purpose: ttyl's asks are the safety net.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    /// Asks before edits and commands, as a mate always has.
    #[default]
    Ask,
    /// File edits go ahead; commands still ask.
    AcceptEdits,
    /// Plans only: reads and researches, changes nothing.
    Plan,
    /// Claude Code's auto mode: a classifier allows safe actions and asks
    /// about the rest.
    Auto,
}

impl PermissionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::AcceptEdits => "accept_edits",
            Self::Plan => "plan",
            Self::Auto => "auto",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "accept_edits" => Self::AcceptEdits,
            "plan" => Self::Plan,
            "auto" => Self::Auto,
            _ => Self::Ask,
        }
    }
}

/// The effort levels a mate can run at.
pub const EFFORT_LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Who a message goes to. The app resolves mentions, leading names and the
/// sticky target; `ttyld` validates what it gets.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Targets {
    #[serde(default)]
    pub all: bool,
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub names: Vec<String>,
}

impl Targets {
    pub fn is_empty(&self) -> bool {
        !self.all && self.ids.is_empty() && self.names.is_empty()
    }

    /// The `via` of a client that names mates, like the CLI: naming none
    /// starts a new mate.
    pub fn via(&self) -> Via {
        if self.is_empty() {
            Via::New
        } else {
            Via::Mention
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SendMessage {
    #[serde(default)]
    pub targets: Targets,
    pub text: String,
    /// With no targets, names the new mate (from `@invoices`).
    #[serde(default)]
    pub new_name: Option<String>,
    /// With no targets, the workspace the new mate starts in (from
    /// `@invoices:2`, or the workspace the owner is in).
    #[serde(default)]
    pub new_workspace: Option<u32>,
    /// With no targets, the model the new mate runs on. With `route` and
    /// no targets, the model for the mate the route starts, if it starts
    /// one; a route that lands on a mate there is keeps its own model.
    #[serde(default)]
    pub new_model: Option<String>,
    /// Files, folders and images to send with the message, by absolute
    /// path on this Mac (a Finder drop, or an upload's `path`).
    #[serde(default)]
    pub attachments: Vec<AttachIn>,
    /// Steer: a mate that is mid-turn takes the message in as it works,
    /// instead of answering it after the turn (⌥⏎ in the input bar).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub steer: bool,
    /// Hold it until the plan's usage limit resets, when a limit is hit
    /// right now ([`UsageView::limited_until`]); otherwise it goes now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub at_reset: bool,
    /// How the client picked the targets. Each mate the message reaches
    /// gets a route with this rule, [`RouteRule::Unknown`] when it's
    /// missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<Via>,
    /// With no targets: route it in project (workspace) `n`, where ttyld
    /// finds its mate (docs/PROJECTS-PHASE-4.md, 4.4). Without it, no
    /// targets start a new mate, as old clients expect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<u32>,
    /// With no targets: put it in project (workspace) `n`'s backlog for
    /// whichever mate picks it up, instead of giving it to a mate now
    /// (core/backlog.rs, "The owner's own"). Wins over `route`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backlog: Option<u32>,
    /// Client-generated key (1..=128 bytes) so retrying a timed-out send
    /// returns the first response instead of delivering a duplicate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    /// The tone of the call it was sent in. Each mate's agent reads it
    /// ahead of the text; the owner's message keeps only what they wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<Tone>,
}

/// A call's tone for the messages sent in it (`@unhinged`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tone {
    /// The mates roast the owner while they answer.
    Unhinged,
}

/// The fixed rule a client ran to address a message
/// (docs/PROJECTS-PHASE-4.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    /// `@eng`, `@all`, `@workspace:2`, or an open mate named mid-sentence.
    Mention,
    /// A leading name: `eng, …`.
    Leading,
    /// The input bar's sticky target.
    Sticky,
    /// From the mate's own box: an answer button, or the phone's mate
    /// screen.
    Box,
    /// No open mate named: the message starts one.
    New,
}

/// How a message found its mate: the client's [`Via`], or a rule ttyld
/// ran.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RouteRule {
    Mention,
    Leading,
    Sticky,
    Box,
    New,
    /// The only open mate in the project.
    OnlyMate,
    /// The router call picked it.
    Router,
    /// The router couldn't decide, and the project had no mate the owner
    /// had messaged, so it went to the project's lead.
    Lead,
    /// The owner reassigned it.
    Owner,
    /// A client that didn't send `via`.
    Unknown,
    /// A mate handed work to a name no mate or profile has: it waits as a
    /// proposal from that mate (docs/PROJECTS-PHASE-4.md, 4.6).
    Handoff,
    /// An import into a project with no mate proposed it, with no message.
    Import,
    /// The router couldn't decide (a timeout, an error, an answer naming no
    /// one), so it went to the project's mate the owner messaged last.
    LastUsed,
}

impl RouteRule {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mention => "mention",
            Self::Leading => "leading",
            Self::Sticky => "sticky",
            Self::Box => "box",
            Self::New => "new",
            Self::OnlyMate => "only_mate",
            Self::Router => "router",
            Self::Lead => "lead",
            Self::Owner => "owner",
            Self::Unknown => "unknown",
            Self::Handoff => "handoff",
            Self::Import => "import",
            Self::LastUsed => "last_used",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "mention" => Self::Mention,
            "leading" => Self::Leading,
            "sticky" => Self::Sticky,
            "box" => Self::Box,
            "new" => Self::New,
            "only_mate" => Self::OnlyMate,
            "router" => Self::Router,
            "lead" => Self::Lead,
            "owner" => Self::Owner,
            "handoff" => Self::Handoff,
            "import" => Self::Import,
            "last_used" => Self::LastUsed,
            _ => Self::Unknown,
        }
    }
}

impl From<Option<Via>> for RouteRule {
    fn from(via: Option<Via>) -> Self {
        match via {
            Some(Via::Mention) => Self::Mention,
            Some(Via::Leading) => Self::Leading,
            Some(Via::Sticky) => Self::Sticky,
            Some(Via::Box) => Self::Box,
            Some(Via::New) => Self::New,
            None => Self::Unknown,
        }
    }
}

/// Where a route sent its message (docs/PROJECTS-PHASE-4.md, "The data
/// shape").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RouteDecision {
    /// The mate's current session.
    Continue { mate_id: String },
    /// One of the mate's earlier sessions: the message waits there and the
    /// mate goes back to it once idle.
    SwitchBack { mate_id: String, session_id: String },
    /// A new session of the mate's, titled `title`: the message waits there
    /// and the mate clears into it once idle.
    Clear {
        mate_id: String,
        #[serde(default)]
        title: Option<String>,
    },
    /// A new mate, which waits for the owner (4.6). `mate_id` is the mate
    /// the owner's accept started.
    Propose {
        name: String,
        role: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mate_id: Option<String>,
    },
    /// A session the mate picks up from the project's backlog. The message
    /// waits there after its history, and the mate moves in once idle.
    PickUp { mate_id: String, session_id: String },
}

impl RouteDecision {
    /// The mate it sends the message to; none for a proposal the owner
    /// hasn't accepted.
    pub fn mate_id(&self) -> Option<&str> {
        match self {
            Self::Continue { mate_id }
            | Self::SwitchBack { mate_id, .. }
            | Self::Clear { mate_id, .. }
            | Self::PickUp { mate_id, .. } => Some(mate_id),
            Self::Propose { mate_id, .. } => mate_id.as_deref(),
        }
    }
}

/// Where a route stands (docs/PROJECTS-PHASE-4.md, "Undo and reassign").
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RouteState {
    /// The router call runs, or the route waits behind one in its project.
    Deciding,
    /// Its message went to the mate.
    #[default]
    Delivered,
    /// It proposed a new mate, and waits for the owner to accept it,
    /// give the message to a mate there is, or put it back (4.6).
    Proposed,
    /// The owner took it back: its text went back to the input bar.
    Undone,
    /// The owner sent it to another mate, on a new route with rule
    /// [`RouteRule::Owner`].
    Reassigned,
    /// The router couldn't decide and the owner asked to pick then
    /// ([`RouterView::ask`]): the message waits for a reassign or an undo.
    Asking,
}

impl RouteState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Deciding => "deciding",
            Self::Delivered => "delivered",
            Self::Proposed => "proposed",
            Self::Undone => "undone",
            Self::Reassigned => "reassigned",
            Self::Asking => "asking",
        }
    }
}

/// How an owner message found its mate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RouteView {
    pub rule: RouteRule,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub state: RouteState,
    /// The project it was routed in.
    #[serde(default)]
    pub workspace: u32,
    /// `None` while deciding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<RouteDecision>,
    /// Why the router couldn't decide, on a [`RouteRule::LastUsed`] or
    /// [`RouteRule::Lead`] route: `timeout`, `no such mate`, ….
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// The title of the session the message went into, after a switch
    /// back, a clear or a pickup.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_title: Option<String>,
    /// On a pickup: the agent its backlog session ran on, outside ttyl
    /// (`codex`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picked_up_from: Option<String>,
    /// On a reassign's route: the mate the owner took the message from,
    /// `None` when the router hadn't picked one yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reassigned_from: Option<String>,
    /// On a reassigned route: the mate the owner sent the message to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reassigned_to: Option<String>,
    /// On a mate's handoff that waits as a proposal: that mate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// On a proposed or an asking route: what the new mate gets, the
    /// owner's message or the handoff's task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// One owner message and where it went, for a project's routing history
/// (`GET /v1/workspaces/{n}/routes`), newest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RouteLogEntry {
    pub route: RouteView,
    /// What the owner sent; empty for an import's offer.
    pub sent: String,
    pub created_at: i64,
    /// When it was delivered, undone, reassigned or accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<i64>,
    /// How long the router's call took, when one ran.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_ms: Option<i64>,
    /// The agent and model whose call decided it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The message it delivered, to jump to in the mate's box.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msg_id: Option<String>,
}

/// `POST /v1/routes/{id}/undo`: the route, now `undone`, and what the owner
/// sent, to put back in the input bar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UndoneRoute {
    pub route: RouteView,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
}

/// `POST /v1/routes/{id}/reassign`: the mate that gets the message instead.
/// The answer is the new route.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReassignRoute {
    pub mate_id: String,
}

/// `POST /v1/routes/{id}/accept`: the owner's answer to a proposed mate
/// (docs/PROJECTS-PHASE-4.md, 4.6). `None` starts it; a mate there is gets
/// the message instead, as a reassign. The answer is the route that
/// delivered it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcceptRoute {
    #[serde(default)]
    pub mate_id: Option<String>,
}

/// `POST /v1/sessions/{id}/reassign`, and `POST /v1/runs/{id}/reassign` for
/// a run's active step: the mate that gets the session and its messages
/// (docs/PROJECTS-PHASE-4.md, 4.7). The answer is the session: still with
/// its mate while that mate wraps it up, then with the new one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReassignSession {
    pub mate_id: String,
}

/// The answer to `POST /v1/runs/{id}/nudge` (#659): the label of each mate
/// that was asked where the run stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunNudged {
    pub nudged: Vec<String>,
}

/// One claim ended by `POST /v1/runs/{id}/release`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunReleasedClaim {
    pub mate: String,
    pub stage: String,
}

/// The answer to `POST /v1/runs/{id}/release` (#659): the claims that ended;
/// the run waits at the front of each stage's queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunReleased {
    pub released: Vec<RunReleasedClaim>,
}

/// `POST /v1/runs/{id}/hold`: the owner pauses (`held`) or resumes a run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunHold {
    pub held: bool,
}

/// The answer to `POST /v1/runs/{id}/hold`: whether the run is held now,
/// and the claims a pause ended (their work waits in the queue).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunHeld {
    pub held: bool,
    #[serde(default)]
    pub released: Vec<RunReleasedClaim>,
}

/// `POST /v1/sessions/{id}/pickup`: the mate that picks a backlog session
/// up. The answer is the session, now that mate's, waiting until the
/// mate moves in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PickUp {
    pub mate_id: String,
}

/// What the router runs on: an agent, and a model as a mate's `model`
/// names it (`haiku`, `gemini/gemini-3.5-flash-lite`), `None` for the
/// agent's default.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterPick {
    pub agent: String,
    #[serde(default)]
    pub model: Option<String>,
}

/// `GET /v1/router`: the owner's pick and what Auto picks now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RouterView {
    /// `None` is Auto.
    pub pick: Option<RouterPick>,
    /// What Auto picks now: Claude's fastest model, else another installed
    /// agent whose quick calls leave no history. `None` when neither is
    /// installed: then each project's lead's agent.
    pub auto: Option<RouterPick>,
    /// Each agent's median quick-call time over its last calls, in ms.
    #[serde(default)]
    pub answer_ms: BTreeMap<String, u64>,
    /// When the router can't decide, the message waits for the owner to
    /// pick its mate ([`RouteState::Asking`]) instead of going to the lead.
    #[serde(default)]
    pub ask: bool,
}

/// `PATCH /v1/router`. Fields left out stay as they are.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchRouter {
    /// A pick, or `null` for Auto.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub pick: Option<Option<RouterPick>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<bool>,
}

/// The owner's Claude plan usage, as Claude Code reports it to the mates'
/// sessions (`rate_limit_event` in the Agent SDK). Nothing here comes from
/// reading a credential or calling Anthropic: ttyld only keeps what the
/// sessions saw. Empty until a session on a plan has run.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UsageView {
    /// One per limit window, e.g. `five_hour`, `seven_day`, `seven_day_opus`.
    #[serde(default)]
    pub windows: Vec<UsageWindow>,
    /// When a limit is hit: when the last one blocking work resets (Unix ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limited_until: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageWindow {
    /// Claude Code's `rateLimitType`: `five_hour`, `seven_day`, ….
    pub kind: String,
    pub status: LimitStatus,
    /// Percent of the window used, 0 to 100, when Claude Code said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used: Option<f64>,
    /// Unix ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
    /// When a session last reported it (Unix ms).
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LimitStatus {
    Allowed,
    /// Getting close.
    Warning,
    /// Hit: sessions are refused until it resets.
    Limited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachIn {
    pub path: String,
}

/// A file, folder or image sent with an owner message. The mate gets its
/// path; an image also reaches the model as an image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attachment {
    /// The file's name; an artifact's title.
    pub name: String,
    pub path: String,
    pub kind: AttachmentKind,
    /// Bytes; 0 for a folder.
    pub size: u64,
    /// The artifact this is, when one was attached by id: `path` is then
    /// the selected version's file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_source: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    Image,
    File,
    Folder,
}

/// `POST /v1/previews`: an image file's bytes, so the app can show a
/// thumbnail of an attached image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreviewIn {
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Preview {
    /// `image/png`, `image/jpeg`, `image/gif` or `image/webp`.
    pub mime: String,
    /// Standard base64, padded.
    pub data_b64: String,
}

/// `POST /v1/uploads`: a pasted image or file, saved by ttyld so it can be
/// attached by path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Upload {
    pub name: String,
    /// Standard base64, padded.
    pub data_b64: String,
    /// Client-generated key (1..=128 bytes) so retrying a timed-out upload
    /// returns the first attachment instead of storing the file twice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SendResult {
    pub group: Option<String>,
    pub deliveries: Vec<Delivery>,
    /// Mates started by this message.
    pub created: Vec<String>,
    /// A routed message waiting for the router: its route, `deciding`. A
    /// [`StreamEvent::Route`] says where it went.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<RouteView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Delivery {
    pub mate_id: String,
    pub msg_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// The owner.
    User,
    Mate,
    /// Notices from ttyld: errors, renames, passes.
    System,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageView {
    pub id: String,
    pub mate_id: String,
    pub role: Role,
    pub text: String,
    pub group: Option<String>,
    /// For group messages, every recipient as `#n name`.
    pub recipients: Option<String>,
    /// For a mate's reply, the owner message it answers.
    pub reply_to: Option<String>,
    /// Suggested answers a mate offered with a question, shown as chips.
    #[serde(default)]
    pub options: Vec<String>,
    pub file: Option<FileRef>,
    pub created_at: i64,
    /// Set on the prompt a routine sent: the routine's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine: Option<String>,
    /// A mate's own spoken version of its reply, for voice output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speak: Option<String>,
    /// Set on work another mate handed over: who sent it, e.g. `#1 pm`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// The run (one chain of handoffs) a handoff belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// A web search the mate ran. The message is sent again, with the
    /// same id, when its results land.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<SearchView>,
    /// Files, folders and images the owner sent with it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    /// The artifact version a mate published with it; the text is then
    /// the artifact's title. `None` once the artifact is deleted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<ArtifactRef>,
    /// The session it was said in. Where it changes, the box draws a
    /// divider.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// Part of a session's wrap-up: ttyld's prompt (a `user` message, shown
    /// as "Wrapping up …" rather than its text) or the mate's answer. Never
    /// an alert, and the answer never counts as unread.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wrap_up: bool,
    /// On ttyld's prompt for a consolidation pass (a `user` message, shown
    /// as the pass rather than its text): the pass as it stands. The
    /// message is sent again, with the same id, when the pass changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_pass: Option<MemoryPassView>,
    /// On an owner chat message: how it found this mate. Boxed, so a
    /// [`StreamEvent::Message`] stays near the size of the other events.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<Box<RouteView>>,
    /// The owner took it back after the mate's turn took it: the turn
    /// stopped, and the box shows it withdrawn.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub withdrawn: bool,
    /// Its place in the mate's box, which shows a mate's work in the order
    /// it did it. A message that landed in a session the mate wasn't in
    /// (a routed message, a handoff, a picked-up session's history) gets a
    /// later one when the mate moves in, and comes again: the box moves it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<i64>,
    /// On a mate's reply: how the owner rated it
    /// (`PUT /v1/messages/{id}/rating`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<Rating>,
}

/// How the owner rated a mate's reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Rating {
    Up,
    Down,
}

/// `PUT /v1/messages/{id}/rating`: `null` clears it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RateMessage {
    pub rating: Option<Rating>,
}

/// Where a consolidation pass of a project's memory stands
/// (docs/PROJECTS-PHASE-3.md, 3.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryPassState {
    /// The project's lead is working on a copy of the memory.
    Running,
    /// Its changes wait for the owner. No memory file has changed.
    Proposed,
    /// The owner accepted: the changes are in the memory folder.
    Accepted,
    /// The owner rejected: nothing changed.
    Rejected,
    /// The turn ended with nothing to propose, or its lead or its prompt
    /// went away first.
    Empty,
    /// Nothing new in the memory since the last pass: no turn.
    Skipped,
}

/// What a pass does to one subject file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryChangeKind {
    Added,
    Changed,
    Dropped,
}

/// One subject file a pass changes, with a unified diff of the change.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryChange {
    /// Its name in the project's `memory/`, like `deploys.md`.
    pub file: String,
    pub kind: MemoryChangeKind,
    /// Its files named `a/memory/<file>` and `b/memory/<file>`.
    pub diff: String,
}

/// One consolidation pass of a project's memory: the project's lead merges
/// subjects that say the same thing and proposes dropping those no
/// `recall` returned in 30 days, and nothing changes until the owner
/// accepts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryPassView {
    pub id: String,
    pub workspace: u32,
    /// The lead that ran it, whose box shows it.
    pub mate_id: String,
    pub state: MemoryPassState,
    /// Empty until the turn ends.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<MemoryChange>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryPassAction {
    Accept,
    Reject,
}

/// The owner's answer to a proposed pass
/// (`POST /v1/memory-passes/{id}`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerMemoryPass {
    pub action: MemoryPassAction,
}

/// One web search by a mate. Every field comes from the web or the model
/// and is shown as plain text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchView {
    pub query: String,
    pub status: SearchStatus,
    #[serde(default)]
    pub sources: Vec<SearchSource>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchStatus {
    Searching,
    Done,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchSource {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileRef {
    pub id: String,
    pub name: String,
    pub size: u64,
}

/// What an artifact holds, from its file's extension (docs/ARTIFACTS.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactKind {
    /// Markdown.
    Doc,
    /// Any other text.
    Code,
    /// CSV or TSV.
    Table,
    /// PNG, JPEG, GIF, WebP or SVG.
    Image,
    /// A single HTML file.
    Page,
    /// A Mermaid source file (`.mmd`, `.mermaid`).
    Diagram,
}

impl ArtifactKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Doc => "doc",
            Self::Code => "code",
            Self::Table => "table",
            Self::Image => "image",
            Self::Page => "page",
            Self::Diagram => "diagram",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "doc" => Self::Doc,
            "table" => Self::Table,
            "image" => Self::Image,
            "page" => Self::Page,
            "diagram" => Self::Diagram,
            _ => Self::Code,
        }
    }
}

/// How a live artifact draft ended (`StreamEvent::ArtifactDraft`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DraftEnd {
    /// The tool completed and its version is the artifact's latest.
    Committed,
    /// The tool failed or the turn was interrupted: no version was made.
    Dropped,
}

/// The artifact version a message announced. Its bytes are
/// `GET /v1/artifacts/{id}/v/{version}/raw`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactRef {
    pub id: String,
    pub title: String,
    pub kind: ArtifactKind,
    pub version: u32,
}

/// A file a mate published to look at again (`GET /v1/artifacts/{id}`).
/// The same mate publishing the same path again adds a version.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactView {
    pub id: String,
    pub mate_id: String,
    pub workspace_id: u32,
    pub title: String,
    pub kind: ArtifactKind,
    /// The name of the file it was published from, e.g. `meal-plan.md`:
    /// what saving a copy calls it, and its extension picks the highlighting.
    pub name: String,
    /// The newest version's number.
    pub latest: u32,
    pub created_at: i64,
    pub updated_at: i64,
    /// The versions kept, oldest first. Old ones are pruned, never the
    /// first, so the numbers can skip.
    pub versions: Vec<ArtifactVersion>,
    /// What its page may do through the frame's bridge, in order. Empty
    /// until the owner allows something.
    #[serde(default)]
    pub grants: Vec<ArtifactGrant>,
}

/// A page on a project's Prototypes board (ttyld core/prototypes.rs): where
/// it lies, the artifact holding its versions, and the runs that drew them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrototypeView {
    pub id: String,
    pub workspace_id: u32,
    pub title: String,
    /// Its place on the board and the size its page is drawn at, in CSS
    /// pixels.
    #[serde(flatten)]
    pub place: Place,
    /// Its versions; absent until the first one is drawn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<ArtifactView>,
    /// Oldest first; the last one may still be going.
    pub runs: Vec<PrototypeRun>,
    /// What the run going now has written so far, for a client that joins
    /// midway. Only in `GET /v1/prototypes`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
}

/// One model drawing or changing a prototype.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrototypeRun {
    pub id: String,
    /// In a mate's terms: `opus`, `codex/gpt-5.5`, `cursor`.
    pub model: String,
    /// What the owner asked for.
    pub prompt: String,
    /// The version it started from; absent when it draws from nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<u32>,
    pub state: PrototypeState,
    /// Why it failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The version it made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrototypeState {
    /// Too much runs already; it starts when there is room.
    Waiting,
    /// The agent has it and hasn't written anything yet.
    Thinking,
    Writing,
    /// ttyld loads the page and reads its console.
    Checking,
    /// The page logged errors, and the model is mending them.
    Fixing,
    Done,
    Failed,
    Stopped,
}

impl PrototypeState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Waiting => "waiting",
            Self::Thinking => "thinking",
            Self::Writing => "writing",
            Self::Checking => "checking",
            Self::Fixing => "fixing",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    /// Anything unknown reads as `Failed`: no run goes on under it.
    pub fn parse(s: &str) -> Self {
        [
            Self::Waiting,
            Self::Thinking,
            Self::Writing,
            Self::Checking,
            Self::Fixing,
            Self::Done,
            Self::Stopped,
        ]
        .into_iter()
        .find(|k| k.as_str() == s)
        .unwrap_or(Self::Failed)
    }
}

/// `POST /v1/prototypes`: draws `prompt` once per model, side by side.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewPrototypes {
    pub workspace: u32,
    pub prompt: String,
    pub models: Vec<String>,
    /// The first one's place; beside what is there when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

/// `POST /v1/prototypes/pin`: puts a page a mate made on the board.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PinPrototype {
    pub workspace: u32,
    pub artifact: String,
}

/// `PATCH /v1/prototypes/:id`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchPrototype {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

/// `POST /v1/prototypes/:id/change`: `model` makes the next version, from
/// `version` or the latest. One nothing was drawn for yet is drawn.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChangePrototype {
    pub prompt: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
}

/// `POST /v1/prototypes/:id/copy`: a copy of `version`, or the latest,
/// beside it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CopyPrototype {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
}

/// What a page may do through the Mac's frame bridge
/// (docs/ARTIFACTS-PHASE-3.md, C8). Both are off until the owner allows
/// them, and either can be taken back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArtifactGrant {
    /// "Message the mate": the page sends its mate a text message.
    Message,
    /// "Remember state": a small key-value store kept for the page.
    State,
}

impl ArtifactGrant {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::State => "state",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "message" => Some(Self::Message),
            "state" => Some(Self::State),
            _ => None,
        }
    }
}

/// The most a page with the "state" grant keeps, as JSON.
pub const MAX_ARTIFACT_STATE_BYTES: usize = 64 * 1024;

/// `GET /v1/artifacts/{id}/state`, and what `PUT` answers: what a page
/// with the "state" grant keeps.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactState {
    pub state: serde_json::Map<String, serde_json::Value>,
}

/// `PUT /v1/artifacts/{id}/state`: sets one key. `null` removes it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SetArtifactState {
    pub key: String,
    pub value: serde_json::Value,
}

/// `POST /v1/artifacts/{id}/message`: the page's text message to its mate,
/// for a page with the "message" grant. Answers the stored [`MessageView`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PageMessage {
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactVersion {
    pub n: u32,
    pub size: u64,
    pub created_at: i64,
    /// Who wrote it: the mate, or the owner with `POST .../edit`.
    #[serde(default)]
    pub author: ArtifactAuthor,
}

/// Who wrote an artifact version or a comment.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactAuthor {
    #[default]
    Mate,
    Owner,
}

impl ArtifactAuthor {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mate => "mate",
            Self::Owner => "owner",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "owner" => Self::Owner,
            _ => Self::Mate,
        }
    }
}

/// `POST /v1/artifacts/{id}/edit`: the owner's text for a doc, as the next
/// version. `base` is the version it was edited from; when it isn't the
/// latest, the answer is 409 and nothing changes. Answers the
/// [`ArtifactView`] after. The mate hears of it in one message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EditArtifact {
    pub base: u32,
    pub text: String,
}

/// `POST /v1/artifacts/{id}/comments`: a comment on line `line` (from 1)
/// of version `version` of a doc. Answers the [`ArtifactComment`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AddComment {
    pub version: u32,
    pub line: u32,
    pub body: String,
}

/// A comment on one line of a doc version (`GET /v1/artifacts/{id}/comments`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactComment {
    pub id: String,
    pub artifact_id: String,
    pub version: u32,
    /// From 1, in `version`'s text.
    pub line: u32,
    pub body: String,
    pub author: ArtifactAuthor,
    pub created_at: i64,
    /// Once the mate was sent it: comments within 30 s of the first go
    /// out together.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_at: Option<i64>,
    /// The mate's version that changed the line, which resolves it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<u32>,
}

/// `POST /v1/artifacts/{id}/restore`: publish version `version`'s bytes as
/// the newest. Answers the [`ArtifactView`] after.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RestoreArtifact {
    pub version: u32,
}

/// `GET /v1/artifacts/{id}/changes?from=&to=`: what changed between two
/// versions of a text artifact.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactChanges {
    pub from: u32,
    pub to: u32,
    /// A unified diff, its files named `a/v<from>` and `b/v<to>`. Empty
    /// when the two are the same.
    pub diff: String,
}

/// `POST /v1/render`, which a mate's `preview` tool also does: render a
/// page or a diagram off-screen exactly as the Mac's frame would
/// (`crate::frame`). The file's extension, as in `name`, says which, as it
/// does on publish. (`/v1/previews` is the unrelated image thumbnail.)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderIn {
    /// The file's name, e.g. `dashboard.html`.
    pub name: String,
    /// File contents, base64 (standard alphabet, padded).
    pub data_b64: String,
    #[serde(default)]
    pub theme: Theme,
}

/// The system appearance a preview renders in; the prelude's `data-theme`
/// follows it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    #[default]
    Light,
    Dark,
}

/// What a preview saw, or why this machine can't render one (not a Mac, or
/// no `ttyl-preview` helper beside ttyld).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PreviewAnswer {
    Rendered(Rendered),
    Unavailable { unavailable: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Rendered {
    /// The frame as a PNG, `width` by `height` pixels, base64.
    pub png_b64: String,
    pub width: u32,
    pub height: u32,
    /// The page's full height in CSS pixels; `clipped` when the PNG stops
    /// short of it.
    pub content_height: u32,
    pub clipped: bool,
    /// The page never settled (loaded, sized, then still for 150 ms) before
    /// the deadline; the PNG is what it showed then.
    pub timed_out: bool,
    /// From asking ttyld to the answer.
    pub ms: u32,
    /// Errors and warnings, in the order they happened.
    pub console: Vec<ConsoleEntry>,
    /// The grants the page's bridge calls need: what the app asks the
    /// person for. The preview gave each one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grants: Vec<ArtifactGrant>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConsoleEntry {
    pub kind: ConsoleKind,
    pub level: ConsoleLevel,
    pub message: String,
    /// In the mate's file, for a page; absent for a diagram or a line in
    /// ttyl's prelude.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    /// For `csp`: the directive that blocked it and what it blocked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directive: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
    /// Learned from a second load with the frame's origin opened up: an
    /// uncaught error in the real frame reads only "Script error.".
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub diagnose: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConsoleKind {
    /// An uncaught error.
    Exception,
    /// `console.error` or `console.warn`.
    Console,
    /// An unhandled promise rejection.
    Rejection,
    /// The CSP blocked a load.
    Csp,
    /// A script, style or image that failed to load.
    Resource,
    /// The page tried to navigate away.
    Navigation,
    /// A bridge call the app would refuse.
    Bridge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConsoleLevel {
    Error,
    Warn,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalView {
    pub id: String,
    pub mate_id: String,
    pub tool_name: String,
    pub description: String,
    pub input_preview: String,
    pub created_at: i64,
    /// The workspace directory the tool would run in (the Folder row).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// The file the call would write (the Changes row).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes: Option<String>,
    /// The path, resolved, when the call reaches past `folder` (the Reaches row).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reaches: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerApproval {
    pub behavior: Behavior,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: String,
}

/// A scheduled prompt for a named mate (docs/SPEC.md, "Routines").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoutineView {
    pub id: String,
    /// The mate it runs in, started in `profile` when it isn't open.
    pub mate: String,
    pub profile: String,
    /// The workspace that mate is in.
    pub workspace: u32,
    /// Five-field cron in local time, or `@daily` and friends.
    pub schedule: String,
    pub prompt: String,
    pub enabled: bool,
    pub created_at: i64,
    pub next_run_at: Option<i64>,
    pub last_run_at: Option<i64>,
    /// What happened last time: `sent`, or why it was skipped.
    pub last_result: Option<String>,
    /// Its name in Settings → Routines; `None` shows the prompt's first line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Who each run goes to: `mate` (the default), `stage` (a run in that
    /// crew stage's queue) or `router` (a line in the workspace's router
    /// chat). `mate` is empty for the last two.
    #[serde(default = "routine_target_mate")]
    pub target: String,
    /// The crew stage of a `stage` target.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
}

fn routine_target_mate() -> String {
    "mate".to_owned()
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateRoutine {
    pub mate: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    pub workspace: u32,
    pub schedule: String,
    pub prompt: String,
    #[serde(default)]
    pub enabled: Option<bool>,
    /// `mate` (default), `stage` or `router`; see [`RoutineView::target`].
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub stage: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchRoutine {
    /// `Some("")` clears it.
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub mate: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub workspace: Option<u32>,
    #[serde(default)]
    pub schedule: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub stage: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProfileView {
    pub name: String,
    /// Open mates running in it.
    pub open: u32,
    pub routines: u32,
    pub path: String,
    #[serde(default)]
    pub mode: ProfileMode,
    /// API-key mode: where the owner can put `ANTHROPIC_API_KEY` by hand.
    /// ttyld only checks that the file exists; it never reads it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_file: Option<String>,
    /// API-key mode: a key is in the Keychain or the file.
    #[serde(default)]
    pub key_set: bool,
    /// API-key mode: the key was saved through ttyl
    /// (`PUT /v1/profiles/{name}/key`) and sits in the Keychain; it wins
    /// over the file.
    #[serde(default)]
    pub key_stored: bool,
}

/// `PUT /v1/profiles/{name}/key`: a Console API key for the profile's
/// mates, kept in the Keychain and never written to the profile folder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PutProfileKey {
    pub key: String,
}

/// How a profile's mates run (docs/SPEC.md, "Engine modes").
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProfileMode {
    /// An interactive Claude Code session per mate, fed through the channel.
    #[default]
    Subscription,
    /// The Agent SDK with a Console API key.
    ApiKey,
    /// Codex on the owner's ChatGPT plan: a new mate starts on the `codex`
    /// agent unless it names a model of its own.
    Codex,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchProfile {
    #[serde(default)]
    pub mode: Option<ProfileMode>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateProfile {
    pub name: String,
    /// The profile to copy persona, skills, connectors and settings from
    /// (not memory). Defaults to `default`.
    #[serde(default)]
    pub from: Option<String>,
}

/// A third-party service a profile's mates can use through its MCP server
/// (docs/SPEC.md, "Integrations").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IntegrationView {
    /// `linear`, `slack`, `gmail`, `drive` or `jira`.
    pub id: String,
    pub name: String,
    /// One line on what mates can do with it.
    pub blurb: String,
    pub profile: String,
    pub state: IntegrationState,
    /// The provider needs an OAuth app the owner registers once (Slack and
    /// Google). `false` when one is saved or the provider registers clients
    /// itself.
    pub needs_app: bool,
    /// Where to register that app, and the redirect URL to give it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_console: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_uri: Option<String>,
    /// Unix milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connected_at: Option<i64>,
    /// Why it is `expired` or `error`, in one line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// The Marketplace group it is listed under: `coding`, `docs`, `work`,
    /// `design`, `research`, `data`, `business` or `automation`.
    #[serde(default)]
    pub category: String,
    /// How it connects: `browser` (a sign-in ttyl registers itself),
    /// `app` (the owner's OAuth app first), `github_app` (the ttyl GitHub
    /// App: a device-code sign-in, nothing to register), `none` (no
    /// sign-in) or `key` (a key the owner pasted, for an app they added).
    #[serde(default = "default_sign_in")]
    pub sign_in: String,
    /// In a profile's list: the connection is the one made for every
    /// profile (or for a list that includes this one), not this profile's own.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shared: bool,
    /// For a connection made for several profiles (`profile` is `*`):
    /// the profiles that get it. `None` means every profile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profiles: Option<Vec<String>>,
    /// The owner added it ("Add custom app"); removing it forgets it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub custom: bool,
    /// For an app the owner added: its server address, or the command
    /// that starts it. Never a key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// For the GitHub App sign-in: where the owner installs ttyl on their
    /// account or organizations and picks its repositories.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_url: Option<String>,
    /// `false` when the owner switched the connection off: it stays signed
    /// in, but mates don't get it until it is switched back on.
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// `PATCH /v1/plugins/{name}` and `PATCH /v1/integrations/{id}`: switch a
/// plugin or a connected app off for every mate, or back on. Nothing is
/// removed: the plugin's files and the app's sign-in stay.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetEnabled {
    pub enabled: bool,
}

/// Adds an MCP server that isn't in the catalog, for every profile or the
/// ones picked: a remote one by `url`, or a local one by `command`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AddCustomApp {
    pub name: String,
    /// A remote server (streamable HTTP). `https`, or `http` on this Mac.
    #[serde(default)]
    pub url: Option<String>,
    /// A local server run over stdio: the program, then `args`.
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    /// For `url`: `browser` or `none`. Left out, ttyl asks the server and
    /// picks; it is `key` whenever `headers` are given.
    #[serde(default)]
    pub sign_in: Option<String>,
    /// For `url`: headers sent with every request (an API key). Kept in
    /// the macOS Keychain.
    #[serde(default)]
    pub headers: std::collections::BTreeMap<String, String>,
    /// For `command`: its environment. Kept in the macOS Keychain; ttyld
    /// starts the server with them.
    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
    /// `None` is every profile.
    #[serde(default)]
    pub profiles: Option<Vec<String>>,
}

/// How `ttyld mcp` starts a local server the owner added.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct McpLaunch {
    pub command: String,
    pub args: Vec<String>,
    pub env: std::collections::BTreeMap<String, String>,
}

fn default_sign_in() -> String {
    "browser".into()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegrationState {
    /// Not connected in this profile.
    Disconnected,
    /// Waiting for the owner to finish signing in in the browser.
    Connecting,
    Connected,
    /// The provider refused the saved sign-in; connect again.
    Expired,
    /// The last sign-in attempt failed.
    Error,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ConnectIntegration {
    /// Defaults to `default`. `*` connects once for several profiles.
    #[serde(default)]
    pub profile: Option<String>,
    /// With `profile: "*"`: the profiles that get it. Left out, every
    /// profile, including ones made later.
    #[serde(default)]
    pub profiles: Option<Vec<String>>,
}

/// Changes which profiles get a connection made with `profile: "*"`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationProfiles {
    /// `None` is every profile.
    #[serde(default)]
    pub profiles: Option<Vec<String>>,
}

/// Open this in the browser to sign in. The result arrives as an
/// `integration` stream event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnectStarted {
    /// Empty when there was nothing to sign in to (`done` is then true).
    pub auth_url: String,
    /// The app needs no sign-in and is connected already.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
    /// A device sign-in (GitHub): the code to type at `auth_url`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_code: Option<String>,
}

/// The OAuth app the owner registered with a provider that has no dynamic
/// client registration. Kept in the macOS Keychain, shared by all profiles.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationApp {
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
}

/// Events on `/v1/stream`.
/// One mate handing work to another.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandoffView {
    pub id: String,
    pub run: String,
    pub from_id: String,
    pub from_label: String,
    pub to_id: String,
    pub to_label: String,
    pub task: String,
    /// The message the handoff became in the receiving mate's box.
    pub msg_id: String,
    pub created_at: i64,
}

/// How one mate reached into another's knowledge (R4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TalkKind {
    /// `consult`: a quick question to another mate.
    Consult,
    /// `read_box`: the latest messages in another mate's box.
    ReadBox,
    /// `recall`: a search of memory and sessions.
    Recall,
}

/// One use of `consult`, `read_box` or `recall`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TalkView {
    pub id: String,
    pub kind: TalkKind,
    /// The asker's workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<u32>,
    pub from_id: String,
    pub from_label: String,
    /// The mate asked or read; `None` for a recall, which searches memory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_label: Option<String>,
    /// The question, the box read or the query, in one short line.
    pub summary: String,
    /// The asker's run, if it was in one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// False when the call failed or was refused.
    pub ok: bool,
    pub at: i64,
}

/// What kind of exchange is happening between two mates (#874, R2/R4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveTalkKind {
    /// `consult`: open from the question until the answer (or failure).
    Consult,
    /// `read_box`: instant, so it starts and ends in the same event.
    ReadBox,
    /// A handoff, from when the sender sent it until the receiver's box got
    /// it (a queued one waits in the stage's queue until then).
    Handoff,
}

/// Who is talking to whom right now (#874): one consult, box read or
/// handoff, with its start and end. Sent as `StreamEvent::Talking` when it
/// starts and again (same `id`, `ended_at` set) when it ends, and listed in
/// `CrewDebug.talking` with the ones that ended in the last few seconds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveTalk {
    pub id: String,
    pub kind: LiveTalkKind,
    pub workspace: u32,
    pub from_id: String,
    pub from_label: String,
    pub to_id: String,
    pub to_label: String,
    /// The question, the box read or the task, in one short line.
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// `run` as a person reads it (see `RouterChatMessage.run_tag`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_tag: Option<String>,
    /// The desktop Captain turn that started this consult.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_turn: Option<String>,
    pub started_at: i64,
    /// When it ended; none while it is in flight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    /// False when it failed, was refused or the owner stopped it; none while
    /// in flight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    /// The stored talk of a consult or box read once it ended (`TalkView.id`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub talk_id: Option<String>,
}

/// `GET /v1/talks`: newest first.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Talks {
    pub talks: Vec<TalkView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeState {
    /// Waiting for the owner. `note` says why an earlier try failed.
    Open,
    Merging,
    Merged,
    Declined,
}

/// A mate asking the owner to merge a pull request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MergeView {
    pub id: String,
    pub mate_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// `owner/name`.
    pub repo: String,
    pub number: u64,
    pub url: String,
    pub summary: String,
    pub state: MergeState,
    /// Why the last merge failed, the owner's decline note, or the merge
    /// commit once merged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<i64>,
    /// When the pull request is one of several the mate opened from the
    /// same branch across its repositories: every one of them, this one
    /// included, in the order they merge. Empty for a lone pull request.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub set: Vec<SetPr>,
    /// The owner chose to wait until every pull request in the set is
    /// green; ttyld merges them all then.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub waiting: bool,
    /// What GitHub says of the pull request (#733). ttyld asks a moment
    /// after the card is filed and on each watch after; every one is
    /// `None` until GitHub has answered, and stays so when it couldn't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Lines added and removed, and files changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub additions: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deletions: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<u64>,
    /// The reviews' verdict: `approved` or `changes_requested`. `None`
    /// without one (no reviews, or comments only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_state: Option<String>,
    /// Its checks on the head commit: `red` when one failed, else
    /// `pending` while one runs, else `green`. `None` without checks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ci_state: Option<String>,
    /// The newest evals grade (`crew_scores`) of the card's run or pull
    /// request in its workspace, as a fraction: the 1 to 5 grade over 5.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<f64>,
    /// Who gave that grade: the score's `scorer`, `evals` by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scorer: Option<String>,
}

/// One pull request of a merge card's set.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SetPr {
    /// `owner/name`.
    pub repo: String,
    pub number: u64,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub state: PrState,
    /// No failing or running checks and no conflicts. `None` until ttyld
    /// has looked at its checks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub green: Option<bool>,
}

/// How GitHub merges a pull request. A merge commit unless the owner picks
/// another on the merge card or the pull request tab.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeMethod {
    #[default]
    Merge,
    Squash,
    Rebase,
}

impl MergeMethod {
    /// GitHub's `merge_method`.
    pub fn as_str(self) -> &'static str {
        match self {
            MergeMethod::Merge => "merge",
            MergeMethod::Squash => "squash",
            MergeMethod::Rebase => "rebase",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "merge" => Some(MergeMethod::Merge),
            "squash" => Some(MergeMethod::Squash),
            "rebase" => Some(MergeMethod::Rebase),
            _ => None,
        }
    }
}

/// Which of a set's pull requests to merge, when not all are green.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeScope {
    /// Every open one, green or not.
    All,
    /// Only the green ones, now; the card stays open for the rest.
    Green,
    /// None yet: merge them all once every one is green.
    Wait,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeAction {
    Merge,
    Decline,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerMerge {
    pub action: MergeAction,
    /// Passed on to the mate when declining.
    #[serde(default)]
    pub note: Option<String>,
    /// For a card with a set. Left out, every open one merges when all
    /// are green, and the answer is refused when only some are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<MergeScope>,
    /// A merge commit when left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<MergeMethod>,
}

/// One chain of handoffs, oldest step first, with its merge requests.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunView {
    pub id: String,
    pub started_at: i64,
    pub updated_at: i64,
    pub steps: Vec<HandoffView>,
    pub merges: Vec<MergeView>,
    /// The session its latest handoff landed in: the step a reassign moves
    /// (docs/PROJECTS-PHASE-4.md, 4.7). Older ttyld builds leave it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<SessionView>,
}

/// The coding team's activity: handoffs and merged pull requests per
/// local day, oldest first, merges per repository, and the runs that
/// reached a merge, the crew's and each mate's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivityView {
    pub days: Vec<ActivityDay>,
    pub repos: Vec<RepoActivity>,
    /// Runs shipped: the runs that reached a merge, each on the local day
    /// of its first merged pull request. Older ttyld builds leave it out.
    #[serde(default)]
    pub shipped: Vec<ActivityDay>,
    /// Each mate's share of `shipped`: the shipped runs it handed off,
    /// took or merged in, on the same days. Older ttyld builds leave it out.
    #[serde(default)]
    pub mate_runs: Vec<MateRuns>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MateRuns {
    /// A mate's id, or `router` for the router.
    pub mate_id: String,
    /// The role it fills in its workspace's crew map (`eng`, `review`),
    /// else its profile; `router` for the router.
    pub role: String,
    /// Days without any are left out.
    pub days: Vec<ActivityDay>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivityDay {
    /// `YYYY-MM-DD`, local time.
    pub date: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RepoActivity {
    /// `owner/name`.
    pub repo: String,
    pub merged: u32,
}

/// A workspace's coding team: whether it is set up there, the
/// repositories it works in (the workspace's own), and what each role
/// still needs before a run can go end to end.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FactoryView {
    /// The workspace's number.
    pub workspace: u32,
    /// Whether the team is set up in this workspace.
    pub on: bool,
    /// The issue tracker the team works from: an id in `issue_sources`.
    #[serde(default)]
    pub issues: String,
    /// The trackers it can work from.
    #[serde(default)]
    pub issue_sources: Vec<IssueSource>,
    /// The workspace's repositories: every team mate gets a worktree of
    /// each one.
    #[serde(default)]
    pub repos: Vec<String>,
    pub roles: Vec<RoleView>,
    /// The pm's weekday triage routine in this workspace, paused until the
    /// owner turns it on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IssueSource {
    /// The integration's id: `linear`, `jira`, `github`…
    pub id: String,
    pub name: String,
}

/// `PATCH /v1/workspaces/{n}/team`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchTeam {
    #[serde(default)]
    pub issues: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoleView {
    /// `pm`, `eng` or `review`: also the profile and the mate's name.
    pub role: String,
    pub blurb: String,
    pub installed: bool,
    /// The open mate with this name in the workspace, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate: Option<String>,
    /// Integrations this role uses that aren't connected in its profile.
    pub missing: Vec<String>,
}

/// A terminal in a mate's session: a shell, a command it runs (a dev
/// server, tests) or an editor. ttyld owns it, so it keeps running when the
/// app closes; clients attach to `/v1/terms/{id}/io`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TermView {
    pub id: String,
    /// The mate it belongs to, or `router.<n>` for the Captain of workspace `n`.
    pub mate_id: String,
    /// `shell`, `run`, `nvim` or `login`.
    pub kind: String,
    /// The tab's label: `Terminal`, the command, or the file in nvim.
    pub title: String,
    /// The program and its arguments.
    pub command: Vec<String>,
    pub cwd: String,
    /// Who opened it: `owner` or the mate's id.
    pub opened_by: String,
    /// Unix milliseconds.
    pub created_at: i64,
    /// The exit code once the program ended (`-1` when killed by a signal).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exited: Option<i32>,
}

/// `POST /v1/mates/{id}/terms`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct OpenTerm {
    /// `shell` (default), `run`, `nvim`, or `login`: the sign-in of the
    /// mate's agent, a command ttyld picks. The owner's alone to open.
    #[serde(default)]
    pub kind: Option<String>,
    /// For `run`: the command line, run by the owner's shell. For `nvim`:
    /// files to open.
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
}

/// `POST /v1/terms/{id}/resize`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ResizeTerm {
    pub cols: u16,
    pub rows: u16,
}

/// `POST /v1/terms/{id}/input`: text typed into the terminal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TermInput {
    pub data: String,
}

/// What one of the desktop app's global keys does. `ttyl app …` posts one
/// (`POST /v1/app/action`) and the app runs it from the stream, so a
/// desktop where the app can't register keys (Wayland) binds the command.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AppAction {
    /// ⌥Space: the window with the input bar ready, or away when it has
    /// the keyboard.
    Toggle,
    /// ⌃⌥Space pressed: push to talk starts recording.
    TalkStart,
    /// ⌃⌥Space let go: recording stops and the words go to the bar.
    TalkStop,
    /// Start, or stop and send: push to talk on a key with no release.
    TalkToggle,
    /// ⌥⌘V: open mic on, or back to push to talk.
    OpenMic,
    /// Both ⇧: a snapshot for the bar (macOS).
    Snapshot,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    /// Reload the shared catalog. Revisions are scoped to this daemon epoch.
    AgentCatalog {
        revision: u64,
    },
    /// Sent once on connect.
    Snapshot {
        mates: Vec<MateView>,
        approvals: Vec<ApprovalView>,
    },
    Mate {
        mate: MateView,
    },
    /// The mate left the roster: archived.
    MateClosed {
        id: String,
    },
    /// A session started, or its title, state, agent or workspace changed.
    /// A new message in it sends only `message`.
    Session {
        session: SessionView,
    },
    Message {
        message: MessageView,
    },
    /// The router decided where a routed message goes; its message follows
    /// as `message`.
    Route {
        route: RouteView,
    },
    /// An artifact got a new version or a new title.
    Artifact {
        artifact: ArtifactView,
    },
    /// The mate is writing an artifact right now (live canvas, #839): the
    /// text of one field of its tool call as it streams, before any version
    /// exists. Never stored: a viewer that misses it sees the version when the
    /// tool completes (the `artifact` event).
    ArtifactDraft {
        mate_id: String,
        /// The tool call writing it (the draft's key); the same for every
        /// event of one draft.
        id: String,
        /// The artifact this will be the next version of, when its path
        /// was published before.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        artifact: Option<String>,
        /// The file's name, which says its kind.
        name: String,
        kind: ArtifactKind,
        /// What `append` is of: `content` (the whole file), or `new_string`
        /// / `patch` (a change to the file). Empty on `end`.
        #[serde(default)]
        field: String,
        /// The text since the last event of this draft.
        #[serde(default)]
        append: String,
        /// Set when the draft is over: the tool's version is in (`artifact`
        /// has it), or the draft was dropped (error, interrupt).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        end: Option<DraftEnd>,
    },
    /// A prototype was added, moved, or one of its runs got further.
    Prototype {
        prototype: PrototypeView,
    },
    /// It left the board, and a page drawn there is gone with it.
    PrototypeRemoved {
        id: String,
        workspace: u32,
    },
    /// More of the page a prototype's run is writing: `append` goes after its
    /// first `at` UTF-16 units, and what was there is dropped. Never stored:
    /// its version comes with `prototype`.
    PrototypeDraft {
        id: String,
        run: String,
        at: usize,
        append: String,
    },
    /// The text of a file edit still streaming, for the step's inline diff
    /// card (#840). Never stored: the step's `edit` replaces it once the
    /// call's input is whole. Capped per call by ttyld.
    StepInput {
        mate_id: String,
        /// The tool call (the step's `id`).
        id: String,
        /// The file it edits.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        /// `old_string`, `new_string` or `content`.
        field: String,
        /// The text since the last event of this call.
        append: String,
    },
    /// A turn ended having changed files (#840): its totals; the files are
    /// `GET /v1/mates/{id}/turns/{turn}/changes`.
    TurnChanges {
        mate_id: String,
        turn: String,
        files: u32,
        additions: u32,
        deletions: u32,
    },
    /// A comment on an artifact was added, sent to the mate or resolved.
    ArtifactComment {
        comment: ArtifactComment,
    },
    Approval {
        approval: ApprovalView,
    },
    ApprovalResolved {
        id: String,
        mate_id: String,
        /// `None` when the approval was answered in the session's terminal.
        behavior: Option<Behavior>,
    },
    /// The plan's usage changed ([`UsageView`]).
    Usage {
        usage: UsageView,
    },
    /// A queued message was removed before the mate started on it.
    MessageDeleted {
        id: String,
        mate_id: String,
    },
    /// The owner rated a mate's reply, or cleared its rating (`None`), from
    /// any device. Clients patch the message they hold; it is no new reply,
    /// so nothing notifies or speaks.
    MessageRated {
        id: String,
        mate_id: String,
        rating: Option<Rating>,
    },
    /// A mate passed on a group message.
    Passed {
        mate_id: String,
        msg_id: String,
    },
    Routine {
        routine: RoutineView,
    },
    RoutineDeleted {
        id: String,
    },
    /// A mate asked for a desktop notification with the `notify` tool.
    /// Not stored as a message.
    Notify {
        mate_id: String,
        title: Option<String>,
        body: String,
    },
    /// A session terminal opened, was renamed or its program ended.
    Term {
        term: TermView,
    },
    /// A session terminal was closed and its program killed.
    TermClosed {
        id: String,
        mate_id: String,
    },
    /// A mate opened something in its Studio tab (`studio`): the app shows it
    /// in that mate's side panel without taking the keyboard.
    StudioOpen {
        mate_id: String,
        /// The file, as `<root>/<rest>` in that mate's folders.
        path: String,
        /// What the mate says about it, one line.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    /// A mate asked to show a box (`show_box`): the app opens it without
    /// taking the keyboard.
    ShowBox {
        mate_id: String,
        by: String,
    },
    /// `ttyl app …`: the desktop app does what that global key does.
    AppAction {
        action: AppAction,
    },
    /// An integration changed state in a profile.
    Integration {
        integration: IntegrationView,
    },
    /// An app the owner added was removed.
    IntegrationRemoved {
        id: String,
    },
    Handoff {
        handoff: HandoffView,
    },
    Merge {
        merge: MergeView,
    },
    /// A router chat message is new, or a task message's state changed (same
    /// `id`: replace it).
    RouterChat {
        workspace: u32,
        message: RouterChatMessage,
    },
    /// A mate consulted another, read its box or searched memory (R4).
    Talk {
        talk: TalkView,
    },
    /// A talk between two mates started or ended (#874): same `id`, replace.
    Talking {
        talk: LiveTalk,
    },
    /// A mate's Crew Feed changed (#667): the feed as `GET /v1/crew/feed`
    /// answers it, without the held items (`held.items` is empty).
    CrewFeed {
        feed: CrewFeed,
    },
    /// A workspace's crew bounds changed: read them at
    /// `GET /v1/workspaces/{n}/crew/bounds`.
    CrewBounds {
        workspace: u32,
    },
    /// A workspace's settings changed.
    Workspace {
        workspace: WorkspaceView,
    },
    /// The shared plugins changed: the whole list, as `GET /v1/plugins`.
    Plugins {
        plugins: Vec<PluginView>,
    },
    /// The added skills changed: the whole list, as `GET /v1/skills`.
    Skills {
        skills: Vec<SkillView>,
    },
    /// A workspace was removed; its mates moved out first.
    WorkspaceRemoved {
        n: u32,
    },
    /// The GitHub sign-in used to pick repositories changed.
    Github {
        github: GithubView,
    },
    /// One of a mate's subagents started or changed: its whole summary,
    /// and only the transcript lines that are new since the last event.
    Subagent {
        mate_id: String,
        subagent: SubagentView,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        entries: Vec<SubagentEntry>,
    },
    /// A mate's turn moved on: `entries` are its new steps, `updates` what
    /// changed about earlier ones, `draft` the text being written now
    /// (absent when it didn't change, null when it cleared), `plan` the
    /// whole plan when it changed, `marks` all of them when one changed,
    /// `ended_at` set when the turn ended.
    Turn {
        mate_id: String,
        turn: String,
        started_at: i64,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        entries: Vec<SubagentEntry>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        updates: Vec<StepUpdate>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        draft: Option<Option<TurnDraft>>,
        /// Words added to the end of the draft, sent instead of `draft`
        /// while it only grows.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        draft_append: Option<DraftAppend>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plan: Option<Vec<PlanItem>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ended_at: Option<i64>,
        #[serde(default, skip_serializing_if = "TurnMarks::is_empty")]
        marks: TurnMarks,
        /// When the worker first had this change (Unix ms): the app takes
        /// `now - queued_at` as the event's worker-to-screen latency.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queued_at: Option<i64>,
    },
    /// The first frame on `/v1/stream`: which protocol this ttyld speaks
    /// and where its event numbering stands. Clients that resume pass
    /// `epoch` and the last `seq` they saw back as `?epoch=&since=`.
    Hello {
        protocol: u32,
        /// Changes whenever ttyld restarts or loses its event history, so
        /// a client knows its `since` no longer means anything.
        epoch: String,
        /// The newest event number so far.
        seq: u64,
        /// Optional features: `resume`, `alerts`, `mate-tasks` (a phone may
        /// `PUT /v1/workspaces/{n}/mate-tasks`).
        caps: Vec<String>,
        /// The Mac's name, for clients that show which host they're on.
        host: String,
        /// What this ttyld's API offers (`ttyl_api::API_LEVEL`). Older Macs
        /// omit it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        api_level: Option<u32>,
        /// The lowest client API level this ttyld still supports
        /// (`ttyl_api::MIN_CLIENT_LEVEL`). Older Macs omit it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min_client_level: Option<u32>,
    },
    /// Something worth a notification, decided once in ttyld so every
    /// client (the Mac, a phone) taps you on the shoulder for the same
    /// things. Each client still applies its own settings and noise rules.
    Alert {
        alert: AlertView,
    },
    /// Phone access changed: turned on or off, a device paired or removed.
    Remote {
        remote: RemoteView,
    },
    /// A hub's peers changed: added, removed, renamed, or one went online
    /// or offline (docs/HOSTS.md). The whole list, as `GET /v1/hosts`.
    Hosts {
        hosts: Vec<PeerView>,
    },
    /// The owner picked another look (`PUT /v1/appearance`), so a phone
    /// that matches the Mac follows it.
    Appearance {
        appearance: Appearance,
    },
    /// An import (`POST /v1/import`) moved on in one project.
    Import {
        progress: ImportProgress,
    },
    /// One more ACP agent answered a streamed scan (`GET
    /// /v1/import/candidates?stream=true`): the whole view again, with that
    /// agent folded in.
    Scan {
        scan: ScanView,
    },
    /// A workspace's call changed: a mark, a pointer, a feed, or where its
    /// transcript is saved. Frames never ride on the stream.
    Call {
        call: CallView,
    },
}

/// A workspace's call (`@call`, views/Call.tsx in the app): its
/// whiteboard, where mates point, what the owner shares, and where its
/// transcript is saved. ttyld keeps it while the call is on; the board
/// stays for the next call until ttyld restarts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CallView {
    pub workspace: u32,
    /// When this call started (Unix ms).
    pub started_at: i64,
    pub marks: Vec<CallMark>,
    pub pointers: Vec<CallPointer>,
    /// What the owner is sharing right now, which the mates can see.
    pub feeds: Vec<CallFeed>,
    /// The transcript's file in the project's folder, once it has a line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved: Option<String>,
}

/// A place on the whiteboard or the shared screen, as fractions (0 to 1)
/// of its width and height.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CallPt {
    pub x: f32,
    pub y: f32,
}

/// One thing on the whiteboard.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CallMark {
    pub id: String,
    /// The mate that put it there; `None` for the owner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    #[serde(flatten)]
    pub shape: CallShape,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CallShape {
    Stroke {
        points: Vec<CallPt>,
    },
    Arrow {
        from: CallPt,
        to: CallPt,
    },
    Note {
        at: CallPt,
        text: String,
        /// What the note is about, like a file; without one the note
        /// carries its writer's name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
    },
}

/// Where a mate is pointing, until it points somewhere else or the call
/// ends.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CallPointer {
    pub mate_id: String,
    pub on: CallSurface,
    pub at: CallPt,
    /// What it points at, like `line 214`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// When it pointed (Unix ms).
    pub since: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CallSurface {
    Board,
    Screen,
}

/// A live picture the owner shares with the call's mates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CallFeed {
    Screen,
    Camera,
}

/// `PUT /v1/workspaces/{n}/call/lines/{id}`: a transcript line, new or
/// grown.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CallLineIn {
    /// The mate that said it; `None` for the owner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate_id: Option<String>,
    pub text: String,
}

/// `PUT /v1/workspaces/{n}/call/feeds/{feed}`: the feed's latest frame,
/// sized down by the app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CallFrameIn {
    pub jpeg_b64: String,
    pub width: u32,
    pub height: u32,
    /// What it shows, like `a window`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// `POST /v1/workspaces/{n}/call/frames`: each feed's latest frame saved
/// as a file, to attach to a message.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CallFrames {
    pub paths: Vec<String>,
}

/// Reaching this Mac's ttyld from a phone over Tailscale
/// (docs/SPEC.md, "Remote access").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RemoteView {
    pub enabled: bool,
    pub port: u16,
    /// This Mac on the tailnet, when Tailscale is running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tailnet: Option<TailnetView>,
    /// Addresses ttyld is listening on right now.
    pub listening: Vec<String>,
    /// Why it isn't listening, in words for the owner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub devices: Vec<DeviceView>,
    /// A pairing code waiting to be scanned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pairing: Option<PairingView>,
    /// A code from `ttyl host pair`, waiting for a hub to send it
    /// (docs/HOSTS.md, "Pairing a host").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_pairing: Option<PairingView>,
}

/// What a paired device is. Each kind has its own route allowlist in
/// `crates/ttyld/src/remote.rs`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceKind {
    #[default]
    Phone,
    /// Another ttyld, the hub, that runs mates here (docs/HOSTS.md).
    Host,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TailnetView {
    /// MagicDNS name, like `lucas-mbp.tail1234.ts.net`.
    pub dns_name: String,
    pub ips: Vec<String>,
    /// The Tailscale account; only devices signed in as it get in.
    pub login: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    /// A phone, or another ttyl host (docs/HOSTS.md, "Pairing a host").
    #[serde(default)]
    pub kind: DeviceKind,
    pub login: String,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairingView {
    pub code: String,
    pub expires_at: i64,
    /// What the QR code holds: `ttyl://pair?host=…&port=…&code=…`.
    pub url: String,
    /// The QR code as an SVG document.
    pub qr_svg: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PutRemote {
    pub enabled: bool,
}

/// `POST /v1/pair` from a phone, with the code from the QR.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairRequest {
    pub code: String,
    /// The phone's name, like "Lucas's iPhone", or the hub's.
    pub name: String,
    /// What the caller expects to pair as. Left out, the code decides; if
    /// given, it must match the kind the code was made for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<DeviceKind>,
}

/// `POST /v1/remote/pair`: which kind of code to show. No body is a
/// phone's.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StartPairing {
    #[serde(default)]
    pub kind: DeviceKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairResponse {
    pub device_id: String,
    /// Sent as `Authorization: Bearer <token>` from now on. Shown once.
    pub token: String,
    /// The Mac's name.
    pub host: String,
    #[serde(default)]
    pub kind: DeviceKind,
}

/// `GET /v1/host`: this ttyld as a host that can run mates
/// (docs/HOSTS.md, "API changes"). A field this OS can't tell is `None`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct HostView {
    /// The machine's name, as clients show it.
    pub name: String,
    /// `macos`, `linux` or `windows`.
    pub os: String,
    /// `aarch64`, `x86_64`, ….
    pub arch: String,
    /// ttyld's version.
    pub version: String,
    pub cpu_cores: u32,
    /// The 1, 5 and 15 minute load averages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_avg: Option<[f64; 3]>,
    /// Memory a new process could use without swapping, in bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mem_free: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mem_total: Option<u64>,
    /// Whether it runs on battery now. `None` with no battery or no way to
    /// tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_battery: Option<bool>,
    /// Seconds since the owner last touched the keyboard or mouse.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_secs: Option<u64>,
    /// The coding agents, installed or not.
    pub agents: Vec<HostAgent>,
    /// Mates open on this host.
    pub mates: u32,
    /// Of those, the ones in a turn now.
    pub mates_working: u32,
    pub max_mates: u32,
    pub mode: HostMode,
    /// Whether this host takes new work now, by its mode.
    pub lending: bool,
}

/// One coding agent on a host.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct HostAgent {
    pub id: String,
    pub label: String,
    pub installed: bool,
    /// From the agent's own status command or sign-in file; `None` when
    /// ttyl can't tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signed_in: Option<bool>,
    /// The plan's state, where the agent reports one (Claude Code).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<LimitStatus>,
    /// When a hit limit resets (Unix ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limited_until: Option<i64>,
}

/// A peer this hub paired with (`GET /v1/hosts`, docs/HOSTS.md). Its
/// token stays in the hub's `hosts.json` and is never shown.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeerView {
    /// The prefix of its mates' ids, `{id}:{mate}`. Never changes.
    pub id: String,
    pub name: String,
    /// Its tailnet name or address.
    pub address: String,
    pub port: u16,
    /// Whether the hub's stream to it is up.
    pub online: bool,
    /// When it was last online (Unix ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<i64>,
    /// Why it's offline, in words for the owner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Its mates, open on it now.
    pub mates: u32,
    /// Messages waiting on the hub for it to come back.
    pub queued: u32,
    /// Its own `GET /v1/host`, as last read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<HostView>,
    pub added_at: i64,
}

/// `POST /v1/hosts`: pair with a peer by the code `ttyl host pair` printed
/// on it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AddHost {
    pub code: String,
    /// Its tailnet name or address, as `ttyl host pair` printed it. A
    /// `:port` on the end overrides `port`.
    pub address: String,
    /// Its tailnet port; ttyld's default when left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    /// What to call it; the peer's own name when left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// `PATCH /v1/hosts/{id}`: rename a peer locally, or set its mode and
/// maximum mates on the peer itself (`PATCH /v1/host` there).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchHost {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<HostMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_mates: Option<u32>,
}

/// `PATCH /v1/host`: this host's mode and maximum mates, from its owner
/// or its hub.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchHostSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<HostMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_mates: Option<u32>,
}

/// One line of the hub's hosts audit (`GET /v1/hosts/audit`, newest
/// first): a host added, renamed, set or removed, or a mate started or moved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostAuditEntry {
    /// Unix ms.
    pub at: i64,
    /// `host_added`, `host_renamed`, `host_settings`, `host_removed`,
    /// `host_mate_start` or `host_mate_move`.
    pub kind: String,
    /// The peer's id, or `"local"` for the hub.
    pub host: String,
    /// The mate it started or moved, as the hub names it (`{host}:{id}`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate_id: Option<String>,
    /// A few words: the new name, the mode and maximum, the mate's name.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

/// `POST /v1/mates/{id}/move`: move a mate to another host (docs/HOSTS.md,
/// "Moving a mate").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MoveMate {
    /// Target host id, or `"local"` for the hub itself.
    pub host: String,
}

/// `POST /v1/mates/{id}/export`: prepare a mate on its current host for a
/// move to another host (wait for active turn, commit & push WIP, bundle
/// transcript or summary).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ExportMate {
    /// Human-readable target host label for the WIP commit message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_host: Option<String>,
}

/// A git repository branch pushed by [`ExportMate`] so the target host can
/// check it out in its worktree.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExportedRepo {
    /// Normalized or raw origin URL (credentials stripped).
    pub origin: String,
    /// Branch name pushed to `origin`.
    pub branch: String,
    /// Whether a WIP commit was created before pushing.
    #[serde(default)]
    pub wip_commit: bool,
}

/// The snapshot of a mate returned by `POST /v1/mates/{id}/export` and
/// accepted by `POST /v1/mates/receive`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExportedMate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub profile: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default)]
    pub permission_mode: PermissionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    pub workspace: u32,
    /// Agent id (`"claude"`, `"codex"`, or ACP id).
    pub agent: String,
    /// Agent's native session id when resumable (Claude Code UUID).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_id: Option<String>,
    /// Raw Claude Code JSONL transcript when available and resumable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript: Option<String>,
    /// Concise conversation summary for agents that cannot resume natively.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// Branches pushed per repository.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub repos: Vec<ExportedRepo>,
    /// Working directory on the source host (used to rewrite `cwd` in Claude JSONL).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_cwd: Option<String>,
}

/// `POST /v1/mates/receive`: create a mate on the target host from an
/// [`ExportedMate`], checking out its branches and restoring its transcript
/// or handoff summary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReceiveMate {
    /// Target host's workspace number.
    pub workspace: u32,
    /// Human-readable name of the host the mate came from.
    pub from_host: String,
    pub exported: ExportedMate,
}

/// When a host takes work (docs/HOSTS.md, "Lending idle machines").
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostMode {
    /// A server: at any time.
    #[default]
    Always,
    /// A personal machine: only after some idle minutes.
    WhenIdle,
    /// Only mates started on it by name.
    Manual,
}

/// The version of the `/v1/stream` protocol (the `hello` frame).
pub const STREAM_PROTOCOL: u32 = 2;

/// One event on `/v1/stream` with its number. Events before `hello` and
/// the snapshot carry no number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StreamFrame {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    /// The peer the event came from, on a hub (docs/HOSTS.md). Absent for
    /// this ttyld's own events.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(flatten)]
    pub event: StreamEvent,
}

/// What a notification is about (docs/DESIGN.md, "Notifications").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlertKind {
    /// A mate replied.
    Reply,
    /// A mate set `blocked` and is waiting on an answer.
    Question,
    /// A tool approval or a merge card is waiting.
    Approval,
    /// A question or approval has waited five minutes.
    Reminder,
    Error,
    /// A routine's reply, or a routine that couldn't run.
    Routine,
    /// One summary for a group message.
    Group,
    /// A mate called the `notify` tool, or an integration changed state.
    Note,
}

/// The language ttyld writes notifications in and gives new mates
/// (`GET`/`PUT /v1/locale`): a tag such as `en` or `pt-BR`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocaleView {
    pub locale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PutLocale {
    pub locale: String,
}

/// What new mates and workspaces start with (`GET`/`PUT /v1/defaults`),
/// set in Settings → General. A mate started on a model of its own keeps
/// it, and a helper starts as its parent runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Defaults {
    /// The agent a new mate runs on, by its id in `GET /v1/agents`
    /// (`claude`, `codex`, `gemini`), on that agent's own default model.
    pub agent: String,
    /// What a new mate may do without asking. Each mate changes its own in
    /// the input bar.
    pub permission_mode: PermissionMode,
    /// Where GitHub repositories are cloned, as `<folder>/<owner>/<name>`.
    /// `None` is `~/ttyl/repos`.
    pub clone_folder: Option<String>,
    /// The profile a new mate starts in when none is named (Settings →
    /// Profiles, "New mates start in").
    pub profile: String,
}

impl Default for Defaults {
    fn default() -> Self {
        Self {
            agent: "claude".into(),
            // Auto where the agent has it (ttyld falls back to Ask where
            // not). A mate's own mode is stored, so existing mates keep it.
            permission_mode: PermissionMode::Auto,
            clone_folder: None,
            profile: "default".into(),
        }
    }
}

/// How the owner's ttyl looks (`GET`/`PUT /v1/appearance`): a theme from
/// app/src/lib/themes.json or from `themes`, the colour scheme, the panel
/// style, the density, an accent that replaces the theme's, and whether
/// the Mac window is translucent. The Mac sets it, so the phone can follow
/// it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Appearance {
    /// The theme the Mac paints now, for a client that knows only one.
    pub theme: String,
    /// Look & feel's two picks: the theme for dark and the one for light.
    /// Empty in a look saved before them, where `theme` stands for both.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub dark_theme: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub light_theme: String,
    pub scheme: ColorScheme,
    pub style: PanelStyle,
    pub density: Density,
    /// `#rrggbb`; `None` keeps the theme's own.
    pub accent: Option<String>,
    /// The Mac window's ground lets the desktop through, faintly. Off
    /// unless the owner turns it on: a new look is flat, and so is a look
    /// saved before this field existed. A saved look keeps its own value.
    pub translucent: bool,
    /// Where the Mac's owner types: inline at the end of each box, with
    /// ⌘K opening a bar for the workspace. Kept on the wire for clients
    /// that still send it.
    pub input: InputMode,
    /// The terminal's 16 colours: the theme's own, or ttyl's for every
    /// theme (Look & feel › Terminal colours).
    pub terminal_colours: TerminalColours,
    /// The themes the owner imported (Look & feel › Import), so the phone
    /// can paint them too.
    pub themes: Vec<ImportedTheme>,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            theme: "default".into(),
            dark_theme: String::new(),
            light_theme: String::new(),
            scheme: ColorScheme::default(),
            style: PanelStyle::default(),
            density: Density::default(),
            accent: None,
            translucent: false,
            input: InputMode::default(),
            terminal_colours: TerminalColours::default(),
            themes: Vec::new(),
        }
    }
}

/// An entry of app/src/lib/themes.json brought in from a file: a palette
/// for dark, light or both.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportedTheme {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light: Option<ThemePalette>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dark: Option<ThemePalette>,
}

/// A scheme's background, text colour and accent, each `#rrggbb`. The
/// engine mixes every other token from them. The cursor, caret and
/// selection slots and the terminal's 16 colours are optional; the app
/// works each one out when it is left out (`tokens` in app/src/lib/theme.ts).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ThemePalette {
    pub bg: String,
    pub fg: String,
    pub accent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection_text: Option<String>,
    /// Normal 0–7, then bright 8–15.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ansi: Option<[String; 16]>,
}

/// `Auto` follows the system's light or dark appearance.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorScheme {
    #[default]
    Auto,
    Light,
    Dark,
}

/// How the Mac tiles its boxes: rounded cards apart, or seamless panes
/// edge to edge. `classic` and `glass`, the styles before these, read as
/// cards.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PanelStyle {
    #[default]
    #[serde(alias = "classic", alias = "glass")]
    Cards,
    Seamless,
}

/// Where the Mac's owner types: a line at the end of each box and a ⌘K
/// bar for the workspace. The docked bar under the boxes is gone (#683);
/// a look saved with `docked` reads as inline.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InputMode {
    #[default]
    #[serde(alias = "docked")]
    Inline,
}

/// Where the terminal's 16 colours come from: the theme, when it sets
/// them, or ttyl's own set for the scheme.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TerminalColours {
    #[default]
    Theme,
    Ttyl,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Density {
    #[default]
    Comfortable,
    Compact,
}

#[cfg(test)]
mod appearance_tests {
    use super::*;

    /// The shape the phone reads (`StreamFrame` and `Appearance` in ios/TtylKit).
    #[test]
    fn a_new_look_goes_out_as_the_phone_reads_it() {
        let ev = StreamEvent::Appearance {
            appearance: Appearance {
                theme: "plum".into(),
                accent: Some("#9b6cf2".into()),
                ..Appearance::default()
            },
        };
        assert_eq!(
            serde_json::to_string(&ev).unwrap(),
            r##"{"type":"appearance","appearance":{"theme":"plum","scheme":"auto","style":"cards","density":"comfortable","accent":"#9b6cf2","translucent":false,"input":"inline","terminal_colours":"theme","themes":[]}}"##
        );
    }

    #[test]
    fn a_look_has_a_theme_for_each_scheme_and_an_old_one_reads_as_one_for_both() {
        let old: Appearance = serde_json::from_str(r#"{"theme":"plum"}"#).unwrap();
        assert_eq!(old.terminal_colours, TerminalColours::Theme);
        assert_eq!(
            (old.dark_theme.as_str(), old.light_theme.as_str()),
            ("", "")
        );
        let a = Appearance {
            theme: "graphite".into(),
            dark_theme: "graphite".into(),
            light_theme: "sky".into(),
            ..Appearance::default()
        };
        let json = serde_json::to_value(&a).unwrap();
        assert_eq!(
            (json["dark_theme"].as_str(), json["light_theme"].as_str()),
            (Some("graphite"), Some("sky"))
        );
        assert_eq!(serde_json::from_value::<Appearance>(json).unwrap(), a);
    }

    #[test]
    fn an_imported_theme_goes_out_with_only_the_schemes_it_has() {
        let a = Appearance {
            theme: "mine".into(),
            themes: vec![ImportedTheme {
                id: "mine".into(),
                name: "Mine".into(),
                light: None,
                dark: Some(ThemePalette {
                    bg: "#101010".into(),
                    fg: "#f0f0f0".into(),
                    accent: "#3d6ef5".into(),
                    ..ThemePalette::default()
                }),
            }],
            ..Appearance::default()
        };
        let json = serde_json::to_value(&a).unwrap();
        assert_eq!(
            json["themes"],
            serde_json::json!([{"id":"mine","name":"Mine","dark":{"bg":"#101010","fg":"#f0f0f0","accent":"#3d6ef5"}}])
        );
        assert_eq!(serde_json::from_value::<Appearance>(json).unwrap(), a);
        for bad in [
            r##"{"id":"x","name":"X","dim":{"bg":"#000000","fg":"#ffffff","accent":"#ffffff"}}"##,
            r##"{"id":"x","name":"X","dark":{"bg":"#000000","fg":"#ffffff"}}"##,
            r##"{"id":"x","name":"X","dark":{"bg":"#000000","fg":"#ffffff","accent":"#ffffff","tuned":{}}}"##,
            r##"{"id":"x","name":"X","dark":{"bg":"#000000","fg":"#ffffff","accent":"#ffffff","ansi":["#000000"]}}"##,
        ] {
            assert!(serde_json::from_str::<ImportedTheme>(bad).is_err(), "{bad}");
        }
        let slots = r##"{"id":"x","name":"X","dark":{"bg":"#000000","fg":"#ffffff","accent":"#ffffff","cursor":"#ffd166","selection_text":"#000000","ansi":["#000000","#111111","#222222","#333333","#444444","#555555","#666666","#777777","#888888","#999999","#aaaaaa","#bbbbbb","#cccccc","#dddddd","#eeeeee","#ffffff"]}}"##;
        let t: ImportedTheme = serde_json::from_str(slots).unwrap();
        assert_eq!(
            serde_json::to_value(&t).unwrap(),
            serde_json::from_str::<serde_json::Value>(slots).unwrap()
        );
    }

    #[test]
    fn the_input_is_inline_and_a_docked_look_reads_as_inline() {
        let old: Appearance = serde_json::from_str(r#"{"theme":"plum","input":"docked"}"#).unwrap();
        assert_eq!(old.input, InputMode::Inline);
        assert_eq!(
            serde_json::to_string(&InputMode::Inline).unwrap(),
            r#""inline""#
        );
    }

    #[test]
    fn the_panel_style_round_trips_and_the_old_styles_read_as_cards() {
        for style in [PanelStyle::Cards, PanelStyle::Seamless] {
            let json = serde_json::to_string(&style).unwrap();
            assert_eq!(serde_json::from_str::<PanelStyle>(&json).unwrap(), style);
        }
        assert_eq!(
            serde_json::to_string(&PanelStyle::Seamless).unwrap(),
            r#""seamless""#
        );
        for old in ["classic", "glass"] {
            let saved: Appearance =
                serde_json::from_str(&format!(r#"{{"theme":"plum","style":"{old}"}}"#)).unwrap();
            assert_eq!(saved.style, PanelStyle::Cards, "{old}");
        }
        assert!(serde_json::from_str::<PanelStyle>(r#""tiles""#).is_err());
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlertView {
    pub id: String,
    pub kind: AlertKind,
    /// The mate it's about; tapping the notification opens it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate_id: Option<String>,
    pub title: String,
    pub body: String,
    /// The message, approval or merge it's about, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    pub at: i64,
}

/// A subagent one of the mate's turns started (Claude Code's Agent tool).
/// Kept in memory only, the last [`crate::MAX_SUBAGENTS`] per mate. Every
/// text field comes from the model and is shown as plain text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubagentView {
    /// The SDK's task id.
    pub id: String,
    pub status: SubagentStatus,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_type: Option<String>,
    /// The name the mate gave it, which its messages reach it by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(default)]
    pub background: bool,
    /// The subagent that started this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default)]
    pub tokens: u64,
    #[serde(default)]
    pub tool_uses: u64,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// Its final report, or why it failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    /// Unix milliseconds.
    pub started_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
}

/// A subagent with its transcript, as `GET /v1/mates/:id/agents` lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubagentDetail {
    #[serde(flatten)]
    pub agent: SubagentView,
    #[serde(default)]
    pub entries: Vec<SubagentEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubagentStatus {
    Running,
    Completed,
    Failed,
    Stopped,
}

/// One line of a subagent's transcript, or one step of a mate's turn.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubagentEntry {
    pub kind: SubagentEntryKind,
    pub text: String,
    /// Unix milliseconds.
    pub at: i64,
    /// A tool step's call id, which later [`StepUpdate`]s and its output name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<StepStatus>,
    /// A command's exit code, once it exited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    /// Unix milliseconds, once the step finished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    /// What a tool step does, when its agent says so (an ACP tool call's
    /// `kind`). Without it the app reads the kind off the step's line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<ToolKind>,
    /// A command step's whole command line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    /// What a command step printed, stdout and stderr as its agent gives
    /// them, once the call ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// An edit step's change, capped: what the inline diff card shows (#840).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit: Option<StepEdit>,
}

/// One replaced piece of a file; `old` is empty for text written whole.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EditPair {
    #[serde(default)]
    pub old: String,
    #[serde(default)]
    pub new: String,
}

/// How a file differs between a turn's start and its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeStatus {
    Added,
    Modified,
    Deleted,
}

/// One file a turn changed (`GET /v1/mates/{id}/turns/{turn}/changes`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileChange {
    /// The folder of the mate's worktree it is in, as the mate's folder names it.
    pub root: String,
    /// The path inside it.
    pub path: String,
    pub status: ChangeStatus,
    pub additions: u32,
    pub deletions: u32,
    /// A binary file has no patch.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub binary: bool,
    /// The unified diff, cut at the cap; empty when `binary` or past the file cap.
    #[serde(default)]
    pub patch: String,
    /// The patch was cut.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
}

/// A project's roots or one folder's children.
/// `GET /v1/mates/{id}/tree` and `GET /v1/workspaces/{n}/tree` take
/// an optional `path=<root>[/<rest>]`. A missing or empty path lists roots.
/// Paths outside the named root and paths into `.git` return 403.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TreeView {
    /// Root names when no path was given. Empty when listing children.
    pub roots: Vec<String>,
    /// The requested path, or an empty string when listing roots.
    pub path: String,
    pub entries: Vec<TreeEntry>,
    /// Children omitted past the 2,000-entry cap.
    pub more: u32,
}

/// A child in a project folder. Links that leave the root have no target
/// metadata (`dir: false`, `size: 0`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TreeEntry {
    pub name: String,
    pub dir: bool,
    pub size: u64,
    pub link: bool,
}

/// A file preview from `GET /v1/mates/{id}/tree/read` or
/// `GET /v1/workspaces/{n}/tree/read`, with `path=<root>/<rest>`.
/// Paths outside the named root and paths into `.git` return 403.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileRead {
    pub path: String,
    pub size: u64,
    /// UTF-8 text up to the 2 MB cap, ending on a character boundary.
    pub text: Option<String>,
    /// The preview bytes are not UTF-8.
    pub binary: bool,
    /// The file extends past the cap.
    pub cut: bool,
    /// Media type inferred from the file extension, when known.
    pub mime: Option<String>,
    /// Base64 image bytes, for a raster image up to 16 MB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    /// Canonical path on this daemon's host, for revealing the file locally.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub abs: Option<String>,
}

/// The games in a mate's or a workspace's folders, each from the
/// `studio.json` at its root. `GET /v1/mates/{id}/studio` and
/// `GET /v1/workspaces/{n}/studio`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StudioView {
    pub games: Vec<StudioGame>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StudioGame {
    /// The game's folder, as `<root>` or `<root>/<folder>`.
    pub path: String,
    /// The same folder on this daemon's host: its commands run there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub abs: Option<String>,
    pub name: String,
    pub items: Vec<StudioItem>,
    pub commands: Vec<StudioCommand>,
    /// Why its `studio.json` can't be read; the lists are empty then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// Something to look at: a character's sheet, a screen, a design doc.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StudioItem {
    pub id: String,
    pub name: String,
    /// The heading it is listed under: `art`, `screen`, `doc`, or the game's own word.
    pub kind: String,
    /// The file, as `<root>/<rest>`: `tree/read` takes it as it is.
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// A command the game is checked or played with. Only the owner runs it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StudioCommand {
    pub name: String,
    /// The command line, run in the game's folder.
    pub run: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// What a turn changed in the mate's worktrees: a git snapshot at its start
/// against one at its end (or now, while it runs). Capped in files and bytes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnChanges {
    pub turn: String,
    pub files: Vec<FileChange>,
    /// Files past the cap, listed in neither `files` nor the totals below.
    #[serde(default)]
    pub more: u32,
    pub additions: u32,
    pub deletions: u32,
    /// The turn is still running: the end is now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub running: bool,
    /// ttyld has no start snapshot for this turn (it began before ttyld did,
    /// or its folders aren't git's).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unknown: bool,
}

/// What an edit step changed, as far as it fits the caps (the worker's
/// `edit-diff.ts` caps it; ttyld caps it again).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepEdit {
    /// The call wrote the whole file: its one pair has no `old`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub write: bool,
    #[serde(default)]
    pub edits: Vec<EditPair>,
    /// Edits left out, or text cut, to fit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
}

/// What a tool step does, in ttyl's words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    Run,
    Read,
    Edit,
    Search,
    Fetch,
    /// One a newer worker sends that this build doesn't know.
    #[serde(other)]
    Unknown,
}

/// Where a tool step stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Running,
    Done,
    Failed,
    /// One a newer worker sends that this build doesn't know: the frame
    /// still parses, so its other steps and draft aren't lost.
    #[serde(other)]
    Unknown,
}

/// What changed about an earlier step of the running turn, found by its
/// `id`. Absent fields stay as they were.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StepUpdate {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<StepStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    /// What a command step printed, sent when its call ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// The step's line, once its call's input is known (it started as the tool's name).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// A command step's whole command, sent with `text`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    /// An edit step's change, sent with `text` once the call's input is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit: Option<StepEdit>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubagentEntryKind {
    Text,
    Tool,
    Error,
    /// The model's thinking, where Claude Code shows it.
    Thinking,
}

/// A mate's turn, live (`GET /v1/mates/{id}/turns`): the steps it took
/// and the text it is writing right now. ttyld keeps the running turn and
/// the last few finished ones in memory, so a box that opens late still
/// shows them and "Worked for" can unfold them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TurnView {
    /// The owner message the turn answers.
    pub turn: String,
    pub started_at: i64,
    #[serde(default)]
    pub entries: Vec<SubagentEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<TurnDraft>,
    /// The plan the agent keeps for the turn, as it last sent it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub plan: Vec<PlanItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    /// Where the turn's time went, between `started_at` and `ended_at`.
    #[serde(default, skip_serializing_if = "TurnMarks::is_empty")]
    pub marks: TurnMarks,
}

/// When each step of a turn happened, Unix milliseconds, as ttyld saw it:
/// sent → delivered → `started_at` → first output → reply → `ended_at`.
/// A mark ttyld has no fact for stays absent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnMarks {
    /// The owner sent the message the turn answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_at: Option<i64>,
    /// ttyld handed that message to the mate's session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_at: Option<i64>,
    /// The model's first output: a draft, a step or a plan.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_output_at: Option<i64>,
    /// ttyld stored the turn's reply; the latest one, if it replied twice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replied_at: Option<i64>,
}

impl TurnMarks {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// One item of an agent's plan: a Claude todo, a Codex plan step, an ACP
/// plan entry. No two items of a plan share a text, so a client keys its
/// rows by text and a replaced plan keeps them stable.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanItem {
    pub text: String,
    pub state: PlanState,
    /// Unix milliseconds: when ttyld saw the item enter its state. Workers
    /// leave it out; ttyld stamps it, so a running item's timer is ttyl's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<i64>,
    /// The helper this mate started while the step ran: the step is its.
    /// ttyld sets it; a worker's value is ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate: Option<String>,
    /// One level of sub-steps: the plan of the helper in `mate`, as it last
    /// sent it. ttyld sets it; a worker's value is ignored.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<PlanItem>,
}

impl PlanItem {
    pub fn new(text: impl Into<String>, state: PlanState) -> Self {
        Self {
            text: text.into(),
            state,
            since: None,
            mate: None,
            steps: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanState {
    Todo,
    Running,
    Done,
}

/// The text or thinking being written right now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TurnDraft {
    pub kind: TurnDraftKind,
    pub text: String,
    /// Counts the draft's changes, so an append lands only on the draft it
    /// extends. A worker leaves it out; ttyld numbers the drafts it keeps.
    #[serde(default)]
    pub rev: u32,
}

/// `text` goes on the end of the draft at `rev - 1`, which makes it `rev`.
/// A client whose draft is at another `rev` skips it: it missed a frame, and
/// the next whole draft puts it right.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DraftAppend {
    pub rev: u32,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnDraftKind {
    Text,
    Thinking,
}

/// What changed about a subagent, as the worker reports it. Absent fields
/// stay as they were.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SubagentUpdate {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<SubagentStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_uses: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub entries: Vec<SubagentEntry>,
}

/// A note from the owner for one of a mate's subagents. The mate passes it
/// on with Claude Code's SendMessage.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubagentNote {
    pub text: String,
}

/// The owner's GitHub sign-in, through the ttyl GitHub App, used to list
/// and clone repositories for a workspace (docs/SPEC.md, "GitHub").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GithubView {
    /// Whether this build knows the GitHub App (its client id).
    pub available: bool,
    pub signed_in: bool,
    pub login: Option<String>,
    pub avatar_url: Option<String>,
    /// Where the owner picks which repositories ttyl can see.
    pub install_url: Option<String>,
    /// A device sign-in waiting for the owner to enter the code.
    pub pending: Option<GithubDevice>,
    /// Why the last sign-in failed, or why the saved one stopped working.
    pub error: Option<String>,
}

/// A device-flow code to type at `verification_uri`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GithubDevice {
    pub user_code: String,
    pub verification_uri: String,
    /// Unix milliseconds.
    pub expires_at: i64,
}

/// A repository the GitHub App can see.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GithubRepo {
    /// `owner/name`.
    pub full_name: String,
    pub private: bool,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub pushed_at: Option<String>,
}

/// `POST /v1/github/clone`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CloneRepo {
    /// `owner/name`.
    pub full_name: String,
    /// The folder to clone into (as `<into>/<name>`). Default
    /// `<clone_folder>/<owner>/<name>` from `GET /v1/defaults`.
    #[serde(default)]
    pub into: Option<String>,
}

/// Where a repository was cloned (or already was).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClonedRepo {
    pub path: String,
    /// `false` when a checkout of it was already there.
    pub cloned: bool,
}

/// A pull request as the side panel shows it (`GET
/// /v1/github/pulls/{owner}/{repo}/{number}`): what it changes, its checks
/// and its conversation, read with the owner's GitHub sign-in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PullDetail {
    /// `owner/name`.
    pub repo: String,
    pub number: u64,
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    /// GitHub's own rendering of `body`, so the panel shows exactly what
    /// github.com does (links, mentions, emoji, signed image URLs). The app
    /// renders `body` itself when it's missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_html: Option<String>,
    pub state: PrState,
    #[serde(default)]
    pub author: Option<String>,
    /// The branch it merges from, and into.
    pub head: String,
    pub base: String,
    #[serde(default)]
    pub head_sha: String,
    /// The commit a merged pull request landed as, when GitHub says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_sha: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    pub commits: u64,
    /// `None` while GitHub is still working it out.
    #[serde(default)]
    pub mergeable: Option<bool>,
    /// GitHub's word for it: `clean`, `blocked`, `behind`, `dirty`
    /// (conflicts), `unstable` (failing checks), `draft`, `unknown`.
    #[serde(default)]
    pub mergeable_state: Option<String>,
    pub checks: Vec<PullCheckRun>,
    pub files: Vec<PullFile>,
    /// Comments, reviews and line comments, oldest first.
    pub timeline: Vec<PullEvent>,
    /// Whether the owner is signed in, so comments, reviews and merging
    /// work (reading a public repository doesn't need it).
    pub can_act: bool,
}

/// One check or commit status on the pull request's head.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PullCheckRun {
    pub name: String,
    /// `queued`, `in_progress` or `completed`.
    pub status: String,
    /// When completed: `success`, `failure`, `neutral`, `cancelled`,
    /// `skipped`, `timed_out`, `action_required`.
    #[serde(default)]
    pub conclusion: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

/// A file the pull request changes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PullFile {
    pub path: String,
    /// The old path of a renamed file.
    #[serde(default)]
    pub previous_path: Option<String>,
    /// `added`, `removed`, `modified`, `renamed`, `copied`, `changed`.
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    /// The unified diff's hunks. GitHub leaves it out for binary and very
    /// large files.
    #[serde(default)]
    pub patch: Option<String>,
}

/// A comment, a review or a comment on a line.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PullEvent {
    /// `comment`, `review` or `line`.
    pub kind: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub body: String,
    /// GitHub's own rendering of `body`, so the panel shows exactly what
    /// github.com does (links, mentions, emoji, signed image URLs). The app
    /// renders `body` itself when it's missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_html: Option<String>,
    /// A review's verdict: `approved`, `changes_requested`, `commented`,
    /// `dismissed`.
    #[serde(default)]
    pub state: Option<String>,
    /// A line comment's file and line.
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub line: Option<u64>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

/// An issue for its side panel tab (`GET
/// /v1/github/issues/{owner}/{repo}/{number}`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IssueDetail {
    /// `owner/name`.
    pub repo: String,
    pub number: u64,
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    /// GitHub's own rendering of `body`, so the panel shows exactly what
    /// github.com does (links, mentions, emoji, signed image URLs). The app
    /// renders `body` itself when it's missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_html: Option<String>,
    /// `open` or `closed`.
    pub state: String,
    /// Why it closed: `completed`, `not_planned`, `duplicate`.
    #[serde(default)]
    pub state_reason: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub assignees: Vec<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    /// Its comments, oldest first (`kind` is always `comment`).
    pub comments: Vec<PullEvent>,
    /// Signed in, so commenting, closing and reopening work.
    pub can_act: bool,
}

/// `POST /v1/github/issues/{owner}/{repo}/{number}/state`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IssueState {
    /// `open` or `closed`.
    pub state: String,
    /// When closing: `completed` (the default) or `not_planned`.
    #[serde(default)]
    pub reason: Option<String>,
}

/// `POST /v1/github/pulls/{owner}/{repo}/{number}/comment`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PullComment {
    pub body: String,
}

/// `POST /v1/github/pulls/{owner}/{repo}/{number}/review`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PullReview {
    /// `approve`, `request_changes` or `comment`.
    pub event: String,
    #[serde(default)]
    pub body: String,
}

/// `POST /v1/github/pulls/{owner}/{repo}/{number}/merge`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PullMerge {
    /// `merge` (the default, a merge commit), `squash` or `rebase`.
    #[serde(default)]
    pub method: Option<String>,
}

/// `GET /v1/agents`: a coding agent a mate can run on, whether this Mac
/// has it, and the models it offers (docs/SPEC.md, "Other agents").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AgentView {
    /// The id a model starts with: `codex`, `codex/gpt-5.5`.
    pub id: String,
    pub label: String,
    pub maker: String,
    pub installed: bool,
    /// Whether a mate's effort setting reaches it.
    #[serde(default)]
    pub effort: bool,
    /// What a picker offers, the agent's own default first: what the agent
    /// said when ttyld last asked it, else ttyl's defaults for it.
    #[serde(default)]
    pub models: Vec<ModelView>,
    /// Whether a quick call (the router's, a consult) leaves a session in
    /// the agent's own history.
    #[serde(default)]
    pub keeps_history: bool,
    /// Whether ttyl may use this agent for internal router and classifier
    /// quick calls.
    #[serde(default = "default_true")]
    pub router: bool,
    #[serde(default)]
    pub catalog: AgentCatalogView,
}

/// Local connection lifecycle signal. The daemon owns the generation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct AgentConnectionChange {
    #[serde(default)]
    pub disconnected: bool,
}

/// Discovery and access evidence for the daemon's current CLI connection.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCatalogView {
    pub revision: u64,
    pub status: AgentCatalogStatus,
    pub source: AgentCatalogSource,
    /// Whether this adapter reported an identity for its current login.
    pub account_known: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_success_at: Option<i64>,
    /// Explicit model denials, using fully qualified mate model IDs.
    pub unavailable_models: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentCatalogStatus {
    #[default]
    Unknown,
    Fresh,
    Stale,
    Disconnected,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentCatalogSource {
    #[default]
    BuiltIn,
    ClaudeInitialize,
    CodexModelList,
    Cli,
    AcpSession,
    AcpOptions,
}

/// One model an agent offers.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelView {
    /// What a mate's `model` is set to: `opus`, `codex`, `codex/gpt-5.5`.
    /// `None` is Claude Code on the profile's own model.
    #[serde(default)]
    pub id: Option<String>,
    pub label: String,
    #[serde(default)]
    pub hint: String,
    /// The picker's meters, 1 to 5, for a model ttyl knows. `None` for one
    /// it doesn't, such as most that an agent reports itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intelligence: Option<u8>,
}

/// A Claude Code plugin added to ttyl once and loaded by every mate in
/// every workspace (docs/SPEC.md, "Plugins").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PluginView {
    /// The plugin's name, also the prefix of its commands (`huddle:unslop`).
    pub name: String,
    pub version: Option<String>,
    pub description: Option<String>,
    /// Where it was added from: a folder, a `.zip` or a git URL.
    pub source: String,
    /// Its copy in ttyl's data folder.
    pub path: String,
    pub installed_at: i64,
    /// Slash commands and skills, each callable as `/<name>`.
    #[serde(default)]
    pub commands: Vec<PluginCommand>,
    /// Subagents it brings, by name.
    #[serde(default)]
    pub agents: Vec<String>,
    /// MCP servers it starts, by name.
    #[serde(default)]
    pub mcp_servers: Vec<String>,
    /// Whether it has hooks, which run commands on the owner's Mac.
    #[serde(default)]
    pub hooks: bool,
    /// `false` when the owner switched it off: mates don't load it.
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginCommandKind {
    Command,
    Skill,
}

/// One slash command or skill from a plugin.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PluginCommand {
    /// Namespaced, without the slash: `huddle:unslop`.
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub kind: PluginCommandKind,
    /// The plugin's own hint for the arguments, if it gives one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub argument_hint: Option<String>,
}

/// `POST /v1/plugins`: add (or update) a plugin.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AddPlugin {
    /// A folder, a `.zip`, a git URL (`https://…`, a GitHub
    /// `…/tree/<ref>/<path>` link) or GitHub `owner/repo`.
    pub source: String,
    /// For a marketplace (a repository listing several plugins): which one.
    #[serde(default)]
    pub plugin: Option<String>,
}

/// A single skill added to ttyl (docs/SPEC.md, "Skills"): a `SKILL.md`
/// folder ttyld copies into the `.claude/skills/` of the profiles picked.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SkillView {
    /// Its folder name, also its slash command (`/change-review`).
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Where it came from: `ttyl:<id>` for a starter skill, else a folder,
    /// a `.zip` or a git URL.
    pub source: String,
    /// The profiles that have it; `None` is every profile, now and later.
    #[serde(default)]
    pub profiles: Option<Vec<String>>,
    pub installed_at: i64,
}

/// A skill ttyl ships, ready to add (`GET /v1/skills/catalog`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SkillListing {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    /// Already added.
    #[serde(default)]
    pub added: bool,
}

/// One `SKILL.md` found at a source, before anything is saved.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SkillFound {
    pub name: String,
    #[serde(default)]
    pub description: String,
}

/// `POST /v1/skills/preview`: what a source holds. A source is either a
/// plugin (added as one, for every profile) or one or more skills.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SkillPreview {
    /// `plugin` or `skills`.
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin: Option<PluginView>,
    #[serde(default)]
    pub skills: Vec<SkillFound>,
}

/// `POST /v1/skills/preview` body.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PreviewSkills {
    pub source: String,
}

/// `POST /v1/skills`: add skills from a source.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AddSkills {
    /// As for plugins, or `ttyl:<id>` for a starter skill.
    pub source: String,
    /// Which of the skills found to add, by name; empty adds them all.
    #[serde(default)]
    pub skills: Vec<String>,
    /// `None` gives them to every profile.
    #[serde(default)]
    pub profiles: Option<Vec<String>>,
}

/// `PUT /v1/skills/{name}/profiles`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SkillProfiles {
    #[serde(default)]
    pub profiles: Option<Vec<String>>,
}

fn one_task() -> u32 {
    1
}

/// A workspace: one of the owner's projects, a numbered group of mates and
/// where they work (docs/SPEC.md, "Workspaces").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceView {
    /// From 1, with no upper limit. ttyld picks it (`POST /v1/workspaces`)
    /// and never reuses one.
    pub n: u32,
    pub name: Option<String>,
    /// The owner's directories the mates work in, in order: sessions start
    /// in the first and get the others beside it.
    #[serde(default)]
    pub dirs: Vec<String>,
    /// Each mate gets its own git worktree of every repository instead of
    /// working in the directories (on for a coding team).
    #[serde(default)]
    pub worktrees: bool,
    /// Crew is on here (#603): the crew map drives the mates' context and
    /// the `crew` tool. On by default (#868).
    #[serde(default)]
    pub crew: bool,
    /// How the owner talks to the workspace (brief #644, R2/R6): a panel per
    /// mate beside the router's, or the router's chat alone. Read while Crew
    /// is on; there is no router without it.
    #[serde(default)]
    pub chat_with: ChatWith,
    /// How many crew tasks each mate works on at once, each in a worker of
    /// its own (docs/crew.md, "Several tasks per mate").
    #[serde(default = "one_task")]
    pub mate_tasks: u32,
    /// The first of `dirs`, for older clients.
    pub dir: Option<String>,
    /// The branch its first repository has checked out, for the Project
    /// home's header. `None` while detached, or with no repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The git checkouts among `dirs`, for older clients.
    #[serde(default)]
    pub repos: Vec<String>,
    /// Folders of repositories, `.code-workspace` files and checkouts with
    /// submodules that the workspace's repositories also come from.
    #[serde(default)]
    pub sources: Vec<WorkspaceSource>,
    /// Every repository in the workspace: the checkouts among `dirs` plus
    /// what the sources hold today, minus the ones unticked.
    #[serde(default)]
    pub resolved: Vec<FoundRepo>,
    /// Folders that aren't in git (from a `.code-workspace`): the mates
    /// get them as they are, shared, with no worktree.
    #[serde(default)]
    pub folders: Vec<String>,
    /// `owner/name` of each GitHub repository it works in (the folder's
    /// and every checkout's remote), so `#12` in a mate's words resolves.
    #[serde(default)]
    pub github: Vec<String>,
    /// Markdown every mate in the workspace reads first.
    #[serde(default)]
    pub context: String,
    /// Names of the extra environment variables. Values never leave ttyld.
    #[serde(default)]
    pub env_keys: Vec<String>,
    /// Open mates in it, by id, in number order.
    #[serde(default)]
    pub mates: Vec<String>,
    /// Whether the coding team (pm, eng, review) is set up here.
    #[serde(default)]
    pub team: bool,
    /// The mate the owner picked to lead it, while that mate is open and
    /// in its roster. `None` leaves it to the default: its first own mate.
    #[serde(default)]
    pub lead: Option<String>,
    /// The lead the router chat stands in for (#578): with Crew on, the
    /// lead (picked or default) whose role works no stage of the crew map.
    /// The router skips it and the app hides it; `None` once Crew is off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retired_lead: Option<String>,
    /// Its place among the tabs, from 1, once the owner has ordered them
    /// (`PUT /v1/workspaces/order`). `None` sorts after every placed one,
    /// by number, so a new workspace lands at the end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pos: Option<u32>,
    /// The hosts its mates can run on (docs/HOSTS.md, "Workspaces on other
    /// hosts"): [`LOCAL_HOST`] for this ttyld, then each peer's id when
    /// every repository in it has an `origin` a peer can find or clone. A
    /// plain folder, or a checkout with no remote, keeps it here.
    #[serde(default)]
    pub hosts: Vec<String>,
}

/// This ttyld in `WorkspaceView.hosts` and `CreateMate.host`. No peer gets
/// this id.
pub const LOCAL_HOST: &str = "local";

/// `POST /v1/workspaces/place`, from a hub to a peer: make or update the
/// peer's own workspace for one of the hub's, before a mate starts in it
/// (docs/HOSTS.md, "Workspaces on other hosts").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PlaceWorkspace {
    /// Names the hub's workspace, `{hub}:{n}`. The same key finds the same
    /// workspace on the peer again.
    pub key: String,
    #[serde(default)]
    pub name: Option<String>,
    /// The `origin` URL of each repository, in order. The peer uses its
    /// own checkout with that origin, or clones it into
    /// `~/ttyl/checkouts/<owner>/<name>`.
    #[serde(default)]
    pub repos: Vec<String>,
    #[serde(default)]
    pub worktrees: bool,
    #[serde(default)]
    pub context: String,
}

/// What `POST /v1/workspaces/place` made.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PlacedWorkspace {
    pub workspace: WorkspaceView,
    /// The checkouts it cloned for this, by path.
    #[serde(default)]
    pub cloned: Vec<String>,
}

/// `PUT /v1/workspaces/order`: the tabs, by number, in the owner's order.
/// Numbers left out keep no place and follow the listed ones.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceOrder {
    pub order: Vec<u32>,
}

/// `PATCH /v1/workspaces/{n}`. Fields left out stay as they are.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchWorkspace {
    /// Picks its lead: a mate in its roster, or `null` for the default.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub lead: Option<Option<String>>,
}

/// A field that is there, `null` included, as `Some`, so `null` differs
/// from left out.
fn present<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(d).map(Some)
}

#[cfg(test)]
mod workspace_tests {
    use super::*;

    #[test]
    fn a_null_lead_differs_from_none_sent() {
        let p = |s| serde_json::from_str::<PatchWorkspace>(s).unwrap().lead;
        assert_eq!(p("{}"), None);
        assert_eq!(p(r#"{"lead":null}"#), Some(None));
        assert_eq!(p(r#"{"lead":"c_1"}"#), Some(Some("c_1".into())));
        let back = PatchWorkspace { lead: Some(None) };
        assert_eq!(serde_json::to_string(&back).unwrap(), r#"{"lead":null}"#);
    }

    #[test]
    fn a_router_patch_changes_only_what_it_names() {
        let p = |s| serde_json::from_str::<PatchRouter>(s).unwrap();
        assert_eq!(p("{}"), PatchRouter::default());
        assert_eq!(p(r#"{"pick":null}"#).pick, Some(None));
        assert_eq!(
            p(r#"{"ask":true}"#),
            PatchRouter {
                pick: None,
                ask: Some(true)
            }
        );
        let old: RouterView = serde_json::from_str(r#"{"pick":null,"auto":null}"#).unwrap();
        assert!(!old.ask);
        assert_eq!(RouteState::Asking.as_str(), "asking");
        assert_eq!(
            serde_json::to_string(&RouteState::Asking).unwrap(),
            r#""asking""#
        );
    }
}

/// One entry of a workspace's Crew event log (#559). `kind` is `handoff`,
/// `claim`, `reply`, `status`, `pr`, `ci`, `merge` or `ask`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CrewEvent {
    pub seq: i64,
    pub at: i64,
    pub kind: String,
    pub mate_id: Option<String>,
    pub run: Option<String>,
    pub detail: String,
}

/// `GET /v1/crew/events`: events after a cursor, oldest first. `cursor` is
/// the seq to read after next time; `more` says the limit cut the page.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewEvents {
    pub workspace: u32,
    pub events: Vec<CrewEvent>,
    pub cursor: i64,
    pub more: bool,
}

/// One file or branch a session touched (#564), from `GET /v1/crew/touches`.
/// `kind` is `file` or `branch`; `count` is how many steps named it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionTouch {
    pub session: String,
    pub mate_id: String,
    pub kind: String,
    pub name: String,
    pub first_at: i64,
    pub last_at: i64,
    pub count: i64,
}

/// `GET /v1/crew/touches`: what sessions touched, most recent first.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionTouches {
    pub workspace: u32,
    pub touches: Vec<SessionTouch>,
}

/// One evals grade (`GET /v1/crew/scores`, `POST /v1/crew/scores`): `score`
/// is 1 to 5, `subject` what was graded (`pr:643`, a run id), `scorer` who
/// graded it (`evals` by default). A repeat of (subject, scorer) replaces.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewScore {
    pub subject: String,
    #[serde(default)]
    pub scorer: String,
    #[serde(default)]
    pub mate_id: Option<String>,
    pub score: u8,
    pub reason: String,
    #[serde(default)]
    pub at: i64,
}

/// `GET /v1/crew/scores`: newest first, plus the mean of what matched.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewScores {
    pub workspace: u32,
    pub scores: Vec<CrewScore>,
    pub mean: Option<f64>,
}

/// One criterion of a scorer rubric (#591): what the judge grades, 0 to 1.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RubricCriterion {
    pub id: String,
    /// The line shown over the bar ("Scope matches the issue").
    pub label: String,
    /// What the judge is asked, when it needs more than the label.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ask: String,
}

/// One scorer rubric: what it grades (a whole `run`, one `stage` or one
/// `mate`), the score that passes, and how often a finished run is scored.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewRubric {
    pub id: String,
    /// `run`, `stage` or `mate`.
    pub target: String,
    /// The stage or the mate (name or role) a `stage` or `mate` rubric
    /// applies to; empty for `run`.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub applies_to: String,
    /// 0 to 1: the mean of the criteria that counts as a pass.
    pub passing: f64,
    /// `every`, `1 in N` or `off`.
    pub sampling: String,
    pub criteria: Vec<RubricCriterion>,
}

/// `GET /v1/crew/rubrics`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewRubrics {
    pub workspace: u32,
    pub rubrics: Vec<CrewRubric>,
    /// Whether the rubrics come from the workspace's file (false: defaults).
    pub stored: bool,
    /// Why the file was not used; the defaults stand in for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// One criterion of a scored run or stage (#592): `score` is 0 to 1 and
/// `hint` the judge's one line about it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RunScoreCriterion {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub hint: String,
    pub score: f64,
}

/// What one rubric gave a run or one of its stages: the mean of its
/// criteria against the score that passes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RunScorePart {
    pub rubric: String,
    /// The stage a stage rubric graded; empty for the run's own.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub stage: String,
    pub score: f64,
    pub passing: f64,
    pub pass: bool,
    pub criteria: Vec<RunScoreCriterion>,
    /// Labels of the criteria the record didn't show enough to judge: they
    /// count neither for nor against the score.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ungraded: Vec<String>,
}

/// `GET /v1/crew/runs/{run}/score` (#592): the 0 to 1 grade of a finished
/// run, by the workspace's rubrics (#591). 404 until the run is scored.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewRunScore {
    pub workspace: u32,
    pub run: String,
    pub scored_at: i64,
    /// How often finished runs are scored (`every`, `1 in N`).
    pub sampling: String,
    /// The `run` rubric's grade; `None` when the workspace has none.
    #[serde(default)]
    pub run_score: Option<RunScorePart>,
    /// One for each stage of the run a stage rubric covers.
    #[serde(default)]
    pub stages: Vec<RunScorePart>,
}

/// One crew event as the Crew Feed scored it for one mate (#667).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeedItem {
    /// The event's `seq` in the crew log.
    pub seq: i64,
    pub at: i64,
    pub kind: String,
    /// The mate the event is about.
    #[serde(default)]
    pub mate_id: Option<String>,
    #[serde(default)]
    pub run: Option<String>,
    pub detail: String,
    /// 0 to 1. Held items keep theirs, 0 when the free filter dropped them.
    pub score: f64,
    /// One line: why it matters ("mentions you, on your run"), or for a
    /// held item why it was held.
    pub reason: String,
    /// What `reason` says as a code (`mention_run`, `file_clash`, `filtered`
    /// …) and its arguments, for an app to translate. Empty on rows scored
    /// before codes existed: show `reason` then.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reason_code: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reason_args: Vec<String>,
    /// The display name of `mate_id`, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate_name: Option<String>,
    /// Reached the mate: an urgent as its next message, a digest item with
    /// its next turn.
    pub delivered: bool,
    /// Held only: `filtered`, `low`, `folded` or `slots`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<String>,
    /// Events folded into this one (a CI run's earlier updates).
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub folded: u32,
}

fn is_zero_u32(n: &u32) -> bool {
    *n == 0
}

/// The digest of a feed: `used` of `of` slots hold something.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeedDigest {
    pub of: u32,
    pub used: u32,
    pub items: Vec<FeedItem>,
}

/// What was held for one reason: `code` is `filtered`, `low`, `folded` or
/// `slots`; `label` is the line the Feed shows ("dropped by the free
/// filter: not your run, stage or files").
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeedHeldCount {
    pub code: String,
    pub count: u32,
    pub label: String,
    /// `label` as arguments for the app's own line: the digest's slots, the
    /// best low item's detail and score, the biggest fold's kind, pull
    /// request and size.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeedHeld {
    pub total: u32,
    pub by_reason: Vec<FeedHeldCount>,
    /// Newest first, empty unless asked for (`held=1`) and on the stream.
    pub items: Vec<FeedItem>,
}

/// `GET /v1/crew/feed`: what the crew's events mean to one mate. `urgent`
/// (0.9 and up) reaches it as its next message, the `digest` goes out with
/// its next turn, everything else is `held` and waits for the `feed` tool.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewFeed {
    pub workspace: u32,
    pub mate_id: String,
    /// The run filter, when one was asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    pub urgent_from: f64,
    pub digest_from: f64,
    pub urgent: Vec<FeedItem>,
    pub digest: FeedDigest,
    pub held: FeedHeld,
    /// What the top item (the first urgent, else the first of the digest)
    /// scored on, one signal each, as the mate's context reads it now. Empty
    /// with nothing on top.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub why_top: Vec<FeedSignal>,
    /// The last crew event seq the feed has read for this mate.
    #[serde(default)]
    pub read_to: i64,
    /// The last crew feed text that reached the mate: an urgent message, or
    /// the digest that rode a turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent: Option<FeedSent>,
}

/// One signal behind a feed score. `factor` groups the codes for a person:
/// `file`, `run`, `mention`, `reference`, `stage`, `words`, or `owner` on
/// the owner's own feed (`@you`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeedSignal {
    pub factor: String,
    /// The reason code it scored with (`file_clash`, `on_run` …).
    pub code: String,
    /// 0 to 1.
    pub weight: f64,
}

/// A crew feed message that reached a mate, as it was sent.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeedSent {
    pub at: i64,
    pub text: String,
}

/// One piece of work waiting in a stage queue (`ttyl crew debug`, #565).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewQueued {
    pub stage: String,
    pub role: String,
    /// `rework`, `needs` or `new`.
    pub kind: String,
    pub run: String,
    /// `run` as a person reads it (#874; see `RouterChatMessage.run_tag`).
    #[serde(default)]
    pub run_tag: String,
    pub from: String,
    pub task: String,
    pub enqueued_at: i64,
    /// The mate offered the work first, and until when.
    pub prefer: Option<String>,
    pub prefer_until: Option<i64>,
}

/// A mate of a stage's role, with what it is on.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewStageMate {
    pub mate_id: String,
    pub label: String,
    pub busy: bool,
    pub run: Option<String>,
}

/// Where a stage's work goes next: a `to` rule of the crew map, `end` for
/// done. `guard` is a check ttyld runs before the handoff goes through.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewStageEdge {
    pub stage: String,
    #[serde(default)]
    pub when: Option<String>,
    #[serde(default)]
    pub guard: Option<String>,
    /// Times a run may come back along this edge before the router posts a
    /// note (#659); none is no limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounces: Option<u32>,
}

/// When a stage's mate splits work off: a crew map stage's `split` rules.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewSplit {
    #[serde(default)]
    pub subagent: Option<String>,
    #[serde(default)]
    pub helper: Option<String>,
    #[serde(default)]
    pub mate: Option<String>,
}

/// One stage of a crew map as written, for the app's editor (#581).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewMapStage {
    pub stage: String,
    pub role: String,
    #[serde(default, rename = "in")]
    pub input: Option<String>,
    #[serde(default, rename = "out")]
    pub output: Option<String>,
    #[serde(default)]
    pub to: Vec<CrewStageEdge>,
    #[serde(default)]
    pub split: CrewSplit,
}

/// A workspace's crew map file (`GET /v1/workspaces/{n}/crew/map`), or a
/// draft of it checked without saving (`POST .../crew/map/check`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewMapFile {
    pub workspace: u32,
    /// The text: the file's, the draft's, or the default map's.
    pub text: String,
    /// Whether the workspace has its own file; without one the default applies.
    pub stored: bool,
    /// The stages `text` parses to; empty when it is invalid.
    #[serde(default)]
    pub stages: Vec<CrewMapStage>,
    /// Why `text` can't be used, with its line where it has one.
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
    /// The roles a stage may use here.
    #[serde(default)]
    pub roles: Vec<String>,
    /// When the router posts a stuck note: `30m`, `1h`, `4h` or `off`.
    #[serde(default)]
    pub stuck_after: String,
    /// When the stored file last changed, in ms since the epoch; none for
    /// the default map or a draft.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited_at: Option<i64>,
}

/// A crew map's text, to check or save.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewMapText {
    pub text: String,
    /// Saving a draft that began as a proposal card's map (its Edit button,
    /// #783): the lines the owner changed are counted against that map, not
    /// against the file, so the scan's own lines are not pinned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_card: Option<String>,
}

/// What a scan does when it finds a better map (#783). Per workspace;
/// `propose` is the default.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MapMode {
    /// Applies a valid scan and posts one undoable line in the router chat.
    Auto,
    /// Posts a diff card: Accept, Edit or Not now.
    #[default]
    Propose,
    /// Never scans on its own; only a Rescan the owner asks for does.
    Manual,
}

/// A line of the map the owner edited by hand. Scans keep it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrewMapPin {
    /// `stage.role`, `stage.in`, `stage.out`, `stage.split.helper`,
    /// `stage.to.<target>.when` (or `guard`, `bounces`) or `stuck_after`.
    pub key: String,
    /// The stage the line is in; empty for `stuck_after`.
    pub stage: String,
    /// The line as written, e.g. `role: eng`.
    pub line: String,
}

/// `GET`/`PUT /v1/workspaces/{n}/crew/map/settings`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewMapSettings {
    pub workspace: u32,
    pub mode: MapMode,
    pub pins: Vec<CrewMapPin>,
    /// When the map was last scanned by a trigger or a Rescan, in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scanned_at: Option<i64>,
    /// The proposal card still open in the router chat, with the map it
    /// holds, so the app can show its diff however far the chat has moved on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<CrewMapProposal>,
    /// Whether `POST .../crew/map/undo` has a change to put back: the last
    /// automatic apply, or the route change in `undo_route`.
    #[serde(default)]
    pub can_undo: bool,
    /// The route change the owner accepted from Captain that undo puts
    /// back, as a line (e.g. "Put `implement` → `qa` back to `review`").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_route: Option<String>,
}

/// A map proposal the owner has not answered.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrewMapProposal {
    /// The router chat card; answer it at `POST .../router/map/{id}`.
    pub card: String,
    /// The map the card proposes.
    pub text: String,
    /// The map it was drafted against, when the card is a route change,
    /// so its diff shows that change and nothing else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
}

/// The body of `PUT .../crew/map/settings`: what is left out stays.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PutCrewMapSettings {
    #[serde(default)]
    pub mode: Option<MapMode>,
    /// Pin keys to let go of, so the next scan may change those lines.
    #[serde(default)]
    pub unpin: Vec<String>,
}

/// One stage's one-line reason for being in a scanned map.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrewMapReason {
    pub stage: String,
    pub reason: String,
}

/// `POST /v1/workspaces/{n}/crew/map/scan`: the draft a scan makes, with the
/// owner's pinned lines kept in it. Reads only.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewMapScan {
    pub workspace: u32,
    pub text: String,
    /// Whether `text` differs from the map in use.
    pub changed: bool,
    /// Whether `text` can be applied; an invalid draft never is.
    pub valid: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub stages: Vec<CrewMapStage>,
    #[serde(default)]
    pub reasons: Vec<CrewMapReason>,
    /// The pinned lines the draft kept.
    #[serde(default)]
    pub pinned: Vec<CrewMapPin>,
    /// Pinned lines that could not fit the draft, each with why, e.g.
    /// "`implement.role`: stage `implement` hands to unknown stage `review`".
    #[serde(default)]
    pub dropped: Vec<String>,
    /// Why the current map was kept, when the scan had too little to go on.
    #[serde(default)]
    pub note: Option<String>,
}

/// The body of `POST .../crew/map/apply`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ApplyCrewMap {
    /// The map to save; left out, a fresh scan's.
    #[serde(default)]
    pub text: Option<String>,
}

/// What a Rescan came to (`POST .../crew/map/rescan`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrewMapRescan {
    /// `applied` (auto), `proposed` (a card), `invalid` (a card naming the
    /// problem) or `unchanged`.
    pub outcome: String,
    /// The router chat card or line it posted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
}

/// The owner's answer to a map proposal card
/// (`POST /v1/workspaces/{n}/router/map/{id}`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MapProposalAnswer {
    Accept,
    /// Opens the proposal in the editor; the card closes as `edited`.
    Edit,
    NotNow,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MapProposalDecision {
    pub answer: MapProposalAnswer,
}

/// What an answered map card came to: the card's new state (`accepted`,
/// `edited` or `declined`) and the map as saved or proposed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MapProposalAnswered {
    pub state: String,
    pub map: CrewMapFile,
}

/// A stage of the crew map and who works it now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewStageView {
    pub stage: String,
    pub role: String,
    pub mates: Vec<CrewStageMate>,
    pub queued: u32,
    /// The stage's `to` rules, first match first (#588's graph).
    #[serde(default)]
    pub to: Vec<CrewStageEdge>,
    /// The owner holds the stage: nothing is handed out of it (#948).
    #[serde(default)]
    pub held: bool,
    /// When it was held (ms), and by whom, while `held`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held_by: Option<String>,
}

/// `POST /v1/crew/stages/{stage}/hold`: hold or release a stage (#948).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrewStageHold {
    pub held: bool,
}

/// A claim a mate holds now (#561), for `ttyl crew debug`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewLease {
    pub stage: String,
    pub run: String,
    /// `run` as a person reads it (#874; see `RouterChatMessage.run_tag`).
    #[serde(default)]
    pub run_tag: String,
    pub mate_id: String,
    pub epoch: i64,
    /// When the lease runs out (ms), if nothing renews it.
    pub lease_until: i64,
    /// The task the mate holds, as handed off.
    #[serde(default)]
    pub task: String,
    /// When the mate took the claim (ms).
    #[serde(default)]
    pub claimed_at: i64,
    /// What the task waits on, when it does. Its mate may work on another
    /// one meanwhile, and the lease doesn't run out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<CrewWait>,
}

/// What a claimed task waits on before its mate goes on with it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewWait {
    /// `owner`, `merge`, `ci`, `tasks` or `time`.
    pub on: String,
    /// The question, the tasks, or why, in a line.
    #[serde(default)]
    pub note: String,
    /// When it started to wait (ms).
    #[serde(default)]
    pub since: i64,
    /// When it goes on whatever happens (ms), for `tasks` and `time`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<i64>,
}

/// A task of a stage handoff (#562), for `ttyl crew debug`: one that waits
/// on others (`needs`) or ended badly, and the dependents it blocks.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewTask {
    pub id: String,
    pub run: String,
    /// `run` as a person reads it (see `RouterChatMessage.run_tag`).
    #[serde(default)]
    pub run_tag: String,
    pub stage: String,
    /// `waiting`, `ready`, `claimed`, `completed`, `failed`, `blocked` or
    /// `canceled`.
    pub state: String,
    /// Ids of the tasks it waits on.
    #[serde(default)]
    pub needs: Vec<String>,
    /// Why it is blocked: `needs_failed` (a task it needs failed or is
    /// blocked) or `blocked` (its worker settled it blocked).
    #[serde(default)]
    pub block_kind: Option<String>,
    #[serde(default)]
    pub block_reason: Option<String>,
    pub task: String,
}

/// How the holder of a live claim is getting on, read off its own tool
/// steps (`GET /v1/crew/runs/{run}/progress`, ttyld's core/crew_progress.rs).
///
/// Everything here is observed: each number counts steps that landed, and
/// `waiting_on` names a row ttyld holds (an open approval, ask, merge card
/// or required CI). Nothing is the mate's own account of its work, and
/// nothing is inferred from how long the claim has been quiet — a reader
/// that shows this beside a "stuck" note must say which is which.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewRunProgress {
    pub run: String,
    pub stage: String,
    pub mate_id: String,
    /// When the claim's first step landed, which is later than the claim
    /// itself: a session has to spin up first.
    pub started_at: i64,
    /// When its last step landed.
    pub last_at: i64,
    pub steps: i64,
    /// Steps that ran a command, edited a file, or ran a subagent.
    pub commands: i64,
    pub edits: i64,
    pub subagents: i64,
    /// Test, lint and build commands that finished, by how they exited.
    pub checks_passed: i64,
    pub checks_failed: i64,
    /// Checks that ran with no result ttyld can read: the line's exit code
    /// belongs to something else on it (a pipeline, a `|| true`), it went
    /// to the background, or the agent reports no exit code. Counted apart
    /// and never as passed — a green test run that was really red is the
    /// one mistake a reader would act on.
    #[serde(default)]
    pub checks_ran: i64,
    /// The last of them, as `` `cargo test --workspace` passed ``.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_check: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_check_at: Option<i64>,
    /// The last tool step's line: what the mate is doing now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_line: Option<String>,
    /// What holds the claim, if anything: the kind of wait ttyld parked it
    /// on (`the owner`, `required CI`, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_on: Option<String>,
    /// The note that came with the wait. Usually the **mate's own words**
    /// — its `set_status blocked` question, or the note its `wait` call
    /// gave — so it is kept apart from `waiting_on` and must be attributed
    /// to the mate wherever it is shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_note: Option<String>,
}

/// What the owner decides for a task blocked by a failed dependency (#562):
/// `retry` the failed slice, `continue` without it, or `cancel` the run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CrewDecision {
    Retry,
    Continue,
    Cancel,
}

/// `POST /v1/crew/tasks/{id}/decide`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CrewDecide {
    pub decision: CrewDecision,
}

/// A task the router put in the first stage of the crew map (#574).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterChatTask {
    pub id: String,
    pub run: String,
    pub stage: String,
    pub task: String,
}

/// What a router chat message is (R3).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RouterMessageKind {
    /// Words: the owner's, or the router's reply.
    #[default]
    Text,
    /// A task the router queued; its `state` follows the crew task.
    Task,
    /// A run the router started moved from one stage to the next.
    Handoff,
    /// Something happened to such a run: a task ended or failed, a guard
    /// bounced it. The line is in `text`. With `state` `stopped`, the owner
    /// stopped the router asking the mate in `to_label` (K2).
    Status,
    /// The router answering with what a mate said: `from_label` is the mate
    /// and `talk_id` the consult it quotes. (Nothing sends these yet: the
    /// router doesn't consult mates.)
    Answer,
    /// A mate of a run the router started asked the owner something with
    /// options (#717): `from_label` and `mate_id` are the mate, `text` the
    /// question, `options` the choices, `state` `open` until the owner
    /// answers (`answered`, with `answer`; see [`RouterAskAnswer`]).
    Ask,
    /// A run was sent back to a stage it had already left (#874, R3): the
    /// guard or reviewer bounced it. `run` is the run, `from_label` who sent
    /// it back, `to_label` the stage it returned to, `text` the router's
    /// line ("… came back to build · 2nd time").
    Bounce,
    /// The router searched the mates' memory for the owner's words (R2): `text`
    /// is the query in one short line, `to_label` the mate the best hit is
    /// from (absent for the project's memory), `state` the number of hits.
    Recall,
    /// The crew's bounds (docs/CREW-STEERING.md) in the `bounds` payload.
    /// A card the router proposes (`state` `proposed`, then `set` or
    /// `declined` once answered at `POST .../router/bounds/{id}`; it carries
    /// `options`), or the line a set posts (`set`, then `undone` when
    /// undone). An undo posts its own line, `undone`, with the bounds it
    /// put back (none when it cleared them).
    Bounds,
    /// One change the Captain made to a mate inside the bounds: `mate_id`,
    /// `from_label` → `to_label` as a person reads them, `text` the why,
    /// `state` `done` or `undone`, the raw values in `steer`, and `run` when
    /// the mate holds one.
    Steer,
    /// A turn the owner gave the Captain to execute directly.
    Coding,
}

/// One line of a workspace's router chat: what the owner said (`owner`) or
/// the router answered (`router`), and what happened in its workspace's
/// runs, including authored replies, progress and publications (`mate`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterChatMessage {
    pub id: String,
    /// The owner message the coding worker received, also its Changes id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coding_turn: Option<String>,
    pub role: String,
    pub text: String,
    #[serde(default)]
    pub tasks: Vec<RouterChatTask>,
    pub created_at: i64,
    /// What the owner attached to a say.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub kind: RouterMessageKind,
    /// The run a `task`, `handoff` or `status` message is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// `run` as a person reads it (#874): `#874` when the run's task names an
    /// issue or pull request, else a short slug of the task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_tag: Option<String>,
    /// A `task`'s state: `ready`, `running`, `done`, `failed`, `blocked` or
    /// `canceled`. Changes arrive as `StreamEvent::RouterChat` with the same
    /// `id`. A mate's authored status line has state `progress`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// The visible author of a mate line, or a `handoff`'s sender.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_label: Option<String>,
    /// The author of a mate line, or the mate that holds or last held a task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate_id: Option<String>,
    /// When a `task`'s `state` last changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<i64>,
    /// The runs a `task` waits on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub needs: Vec<String>,
    /// An `answer`'s consult (`TalkView.id`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub talk_id: Option<String>,
    /// An `ask`'s choices, at most three.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    /// What the owner answered an `ask`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    /// A blocked-fanout card's waits (#719): the runs its blocked task needs
    /// and where each stands, refreshed as they change.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waits: Vec<RouterWait>,
    /// A `bounce` line's facts, for the card that draws it. Its `state` is
    /// absent while the bounce is open, then `held` (paused), `resumed` or
    /// `reassigned` (with `answer` the mate it went to); `mate_id` is the
    /// mate that holds or last held the run in the stage it came back to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounce: Option<RouterBounce>,
    /// A `bounds` card's or line's bounds; absent on a line that cleared them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<Bounds>,
    /// A `steer` line's change, or the one an `ask` for Auto asks to allow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer: Option<RouterSteer>,
    /// References drawn as chips: mates, files and artifacts mentioned by
    /// the Captain, or the exact artifact version published by a mate.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<RouterRef>,
}

/// One reference on a Captain history line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RouterRef {
    /// The mate that took a task the reply queued: the first to claim it.
    Mate { id: String, name: String },
    /// A file the owner attached to the say the reply answers: `message` is
    /// that say's line and `index` its place in the line's `attachments`,
    /// as `GET /v1/messages/{message}/attachments/{index}` serves it.
    File {
        name: String,
        path: String,
        message: String,
        index: u32,
        /// The line the reply is about, when the Captain named one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        line: Option<u32>,
    },
    /// An artifact attached by the owner or published by a mate.
    Artifact {
        id: String,
        title: String,
        /// The exact version for a publication.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<u32>,
        /// Original filename used for display and downloads.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<String>,
    },
}

/// What a `steer` line changed, in raw values as [`MateView`] has them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterSteer {
    /// `model`, `effort` or `permission_mode`; or `open`, a mate the Captain
    /// started (`to` is `open`) or closed (`to` is `closed`).
    pub field: String,
    /// `""` is the default (the profile's model, the model's effort).
    pub from: String,
    pub to: String,
    /// A change the Captain undoes on its own, such as a model it moves back
    /// to when the budget resets. Cleared once it has.
    #[serde(default)]
    pub timer: bool,
    /// When the timer runs out (Unix ms), if it is a time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<i64>,
}

/// `GET`/`PUT /v1/workspaces/{n}/crew/bounds` (docs/CREW-STEERING.md): the
/// range of settings the Captain may move a workspace's mates within.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrewBounds {
    pub workspace: u32,
    /// `None`: no bounds, the Captain changes no mate's settings.
    #[serde(default)]
    pub bounds: Option<Bounds>,
    /// Whether `POST .../crew/bounds/undo` has a change to put back.
    #[serde(default)]
    pub can_undo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bounds {
    /// The highest mode a mate may run in. Never `auto` while
    /// `rules.ask_before_auto` is on.
    pub max_mode: PermissionMode,
    /// Inclusive, from [`EFFORT_LEVELS`]. An agent that takes no effort
    /// ignores them.
    pub effort_min: String,
    pub effort_max: String,
    /// Allowed models as a mate's `model` names them. An agent id alone
    /// (`gemini`, `claude`) allows all of that agent's models.
    pub models: Vec<String>,
    #[serde(default)]
    pub rules: BoundsRules,
    /// When they were set (Unix ms); ttyld stamps it.
    #[serde(default)]
    pub set_at: i64,
}

/// When the Captain may change a mate on its own, inside the bounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct BoundsRules {
    /// A run bounced back: one effort step up for the mate that takes it
    /// again, up to `effort_max`.
    pub raise_on_bounce: bool,
    /// A mate held by its daily budget moves to the closest allowed model of
    /// another agent, and back when the budget resets.
    pub switch_on_cap: bool,
    /// Triage and answer stages start at `effort_min`.
    pub lower_on_easy: bool,
    /// Auto is outside the bounds: a mate that needs it gets an `ask` card
    /// for one run.
    pub ask_before_auto: bool,
}

impl Default for BoundsRules {
    fn default() -> Self {
        BoundsRules {
            raise_on_bounce: true,
            switch_on_cap: true,
            lower_on_easy: false,
            ask_before_auto: true,
        }
    }
}

/// The body of `PUT /v1/workspaces/{n}/crew/bounds`; `None` clears them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PutCrewBounds {
    #[serde(default)]
    pub bounds: Option<Bounds>,
}

/// The owner's answer to a proposed bounds card
/// (`POST /v1/workspaces/{n}/router/bounds/{id}`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BoundsAnswer {
    /// Sets the card's bounds; the card turns `set`.
    Set,
    /// The card turns `declined`; nothing changes.
    NotNow,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BoundsDecision {
    pub answer: BoundsAnswer,
}

/// What a `bounce` line says about the run it sent back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterBounce {
    /// The stage that sent it back, when the run came from one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<String>,
    /// How many times it went `to_label` → `left` → `to_label`, or, with no
    /// `left`, how many times it has been in `to_label`.
    pub rounds: u32,
    /// The crew map's `bounces` limit on that edge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    /// The first line of what the sender said handing it back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// One run a blocked task waits on (#719).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterWait {
    pub run: String,
    /// `run` as a person reads it (see `RouterChatMessage.run_tag`).
    #[serde(default)]
    pub run_tag: String,
    pub task_id: String,
    pub stage: String,
    /// The needed task's state: `waiting`, `ready`, `claimed`, `completed`,
    /// `failed`, `blocked` or `canceled`.
    pub state: String,
    /// The task's first line.
    pub task: String,
}

/// `POST /v1/workspaces/{n}/router/fanouts/{id}` (#577, #719): the owner's
/// decision on a blocked-fanout card, the same three as `POST
/// /v1/crew/tasks/{id}/decide`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterFanoutDecision {
    pub decision: CrewDecision,
}

/// What a decided card came to: its new state (`decided`) and the line
/// `crew decide` answered with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterFanoutDecided {
    pub state: String,
    pub said: String,
}

/// `POST /v1/workspaces/{n}/router/asks/{id}` (#717): the owner's answer to an
/// `ask` line, an option or free text. It goes to the asking mate as a
/// message from the owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterAskAnswer {
    pub text: String,
}

/// What an answered ask came to: its new state (`answered`) and the mate
/// that got the answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterAsked {
    pub state: String,
    pub mate_id: String,
}

/// `POST /v1/workspaces/{n}/router/consults/{id}/cancel` (K2): the owner
/// stops the router asking a mate. `id` is the consult's `LiveTalk.id`. The
/// asked mate's call ends, the router goes on without its answer, and the
/// chat gets a `status` line with `state` `stopped` and the mate in
/// `to_label`. `stopped` is false when there was nothing to stop: the answer
/// had come, or it was stopped already.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterConsultCancelled {
    pub stopped: bool,
}

/// `GET`/`POST /v1/workspaces/{n}/router/chat`: the latest lines, oldest first.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterChat {
    pub workspace: u32,
    pub messages: Vec<RouterChatMessage>,
    /// A POST identifies its own reply in the transcript.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_id: Option<String>,
}

/// `POST /v1/workspaces/{n}/router/proposals/{id}` (#660): the owner's answer
/// to a "no free mate" card of the router chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "answer", rename_all = "snake_case")]
pub enum ProposalAnswer {
    /// Starts another mate of the stage's role. `model` is as in `POST
    /// /v1/mates` (Claude, Codex or an ACP agent; left out, the owner's
    /// default). `profile` must be the role's own, which is the default.
    Start {
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        profile: Option<String>,
    },
    /// Gives the waiting run to another open mate that holds no claim.
    Send { mate_id: String },
    /// Dismisses the card; the router asks again when the wait doubles.
    NotNow,
}

/// What an answered proposal came to: the card's new state (`started`,
/// `sent` or `declined`) and the mate it started or sent the run to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposalAnswered {
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// `POST /v1/workspaces/{n}/router/chat`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterChatSay {
    /// What the owner says; may be empty when `attachments` has something.
    #[serde(default)]
    pub text: String,
    /// Files, folders or images sent with the say, by full path, as for
    /// `POST /v1/messages`. The router lists them and every task it queues
    /// from this say carries them to the mate that takes it.
    #[serde(default)]
    pub attachments: Vec<AttachIn>,
    /// Each artifact goes as its selected version's file, named by its title.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<RouterArtifactIn>,
    /// An opaque desktop turn id, echoed on consults started by this request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_turn: Option<String>,
}

/// ID-only callers use the latest version. A picker pins the version it showed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RouterArtifactIn {
    Pinned { id: String, version: u32 },
    Latest(String),
}

/// `GET /v1/crew/debug`: queues in the order they drain, who works each
/// stage, the claims held with their leases and epochs, the latest claim
/// events (takes, losses, requeues, refusals) and the tail of the event log.
/// Tasks waiting on others, blocked or just ended (#562).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewDebug {
    pub workspace: u32,
    pub crew: bool,
    pub stages: Vec<CrewStageView>,
    pub queue: Vec<CrewQueued>,
    #[serde(default)]
    pub leases: Vec<CrewLease>,
    /// Tasks that wait on others or are blocked, and the ones they wait on.
    #[serde(default)]
    pub tasks: Vec<CrewTask>,
    /// Talks between mates in flight, and those that ended in the last few
    /// seconds (#874).
    #[serde(default)]
    pub talking: Vec<LiveTalk>,
    pub claims: Vec<CrewEvent>,
    pub events: Vec<CrewEvent>,
    /// The newest seq in the log.
    pub last_seq: i64,
    /// Problems with the crew map file, if any.
    pub warnings: Vec<String>,
    /// The cap on running sessions on this Mac now (`TTYL_MAX_RUNNING`, or
    /// what memory allows); the Lanes header reads "MAX_RUNNING n" from it
    /// (#912). Left out when Crew is off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_running: Option<u32>,
    /// What the crew did since `since` (`GET /v1/crew/debug?since=`), for
    /// the graph's Captain and Done nodes. Left out when not asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub today: Option<CrewToday>,
}

/// Counts of a workspace's Crew log since a moment (ms): runs the router
/// routed into the map, results mates returned with `complete`, and pull
/// requests merged.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrewToday {
    pub since: i64,
    pub routed: u32,
    pub returned: u32,
    pub merged: u32,
}

/// One stretch of time of a workspace's team flow, measured from what ttyld
/// already keeps (`ttyl crew baseline`, #603). Seconds are medians and
/// 90th percentiles over the handoffs or runs in the window; `None` when
/// there was nothing to measure.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewWindow {
    /// The window, in ms since the epoch.
    pub from: i64,
    pub to: i64,
    /// Handoffs made by the workspace's mates, and the runs they belong to.
    pub handoffs: u32,
    pub runs: u32,
    pub handoffs_per_run: Option<f64>,
    /// From a handoff to the receiver's first reply after it.
    pub reply_median_s: Option<f64>,
    pub reply_p90_s: Option<f64>,
    /// Handoffs the receiver never answered in the window.
    pub unanswered: u32,
    /// From a handoff to its message reaching the receiver's session: the
    /// time work waited while the mate was busy, asleep or stopped.
    pub wait_median_s: Option<f64>,
    pub wait_p90_s: Option<f64>,
    /// Per day: `session_error`, `stall_restart` and `mate_restart` events
    /// of the workspace's mates, and the stall nudges (counted since #603).
    pub session_errors_per_day: f64,
    pub stall_restarts_per_day: f64,
    pub restarts_per_day: f64,
    pub stall_nudges_per_day: f64,
    /// Runs with a merge card, and how many of those cards were merged.
    pub runs_with_card: u32,
    pub cards_merged: u32,
    /// From a run's first handoff to its first merge card.
    pub to_card_median_s: Option<f64>,
    pub to_merged_median_s: Option<f64>,
}

/// `GET /v1/crew/baseline`: the time before Crew was switched on and, once
/// it has been, the time with it on. Without a switch-on, `before` is the
/// last `days` days.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CrewBaseline {
    pub workspace: u32,
    /// The flag now.
    pub crew: bool,
    pub crew_on_at: Option<i64>,
    pub crew_off_at: Option<i64>,
    pub before: CrewWindow,
    /// The Crew-on period; `None` while the flag never went on.
    pub on: Option<CrewWindow>,
}

/// How the owner talks to a workspace (brief #644, R2/R6/R6b).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatWith {
    /// The router's panel at the left and a panel per mate.
    #[default]
    Mates,
    /// The router's chat is the only chat; the mates sit in a rail.
    Router,
}

impl ChatWith {
    pub fn as_str(self) -> &'static str {
        match self {
            ChatWith::Mates => "mates",
            ChatWith::Router => "router",
        }
    }

    /// The stored form; anything unknown reads as the default.
    pub fn parse(s: &str) -> Self {
        match s {
            "router" => ChatWith::Router,
            _ => ChatWith::Mates,
        }
    }
}

/// `PUT /v1/workspaces/{n}/mate-tasks`: that one setting of
/// [`PutWorkspace`], the only one a phone may change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PutMateTasks {
    pub mate_tasks: u32,
}

/// Changes a workspace's settings. Fields left out stay as they are.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PutWorkspace {
    /// `Some("")` clears it.
    #[serde(default)]
    pub name: Option<String>,
    /// Replaces the directories (folders, by full path or `~/`), in order.
    #[serde(default)]
    pub dirs: Option<Vec<String>>,
    #[serde(default)]
    pub worktrees: Option<bool>,
    /// Turns Crew on or off for the workspace (#603).
    #[serde(default)]
    pub crew: Option<bool>,
    /// Mates and router, or Router only (brief #644, R6).
    #[serde(default)]
    pub chat_with: Option<ChatWith>,
    /// Tasks each mate works on at once, from 1 (the default) to 3.
    #[serde(default)]
    pub mate_tasks: Option<u32>,
    /// Older clients: sets the first directory; `Some("")` drops it.
    #[serde(default)]
    pub dir: Option<String>,
    /// Older clients: replaces the directories after the first.
    #[serde(default)]
    pub repos: Option<Vec<String>>,
    /// Replaces the sources.
    #[serde(default)]
    pub sources: Option<Vec<WorkspaceSource>>,
    #[serde(default)]
    pub context: Option<String>,
    /// Sets (`"KEY": "value"`) or removes (`"KEY": null`) variables.
    #[serde(default)]
    pub env: Option<std::collections::BTreeMap<String, Option<String>>>,
}

/// A mate's set: its own folder and the worktree it has of each
/// repository (`GET /v1/mates/:id/set`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MateSet {
    /// The mate's own folder, where its worktrees are.
    pub root: String,
    /// `ttyl.code-workspace` in it, when the mate has several repositories.
    pub editor_file: Option<String>,
    pub repos: Vec<SetRepo>,
    /// Plain folders every mate shares.
    #[serde(default)]
    pub shared: Vec<String>,
    /// For a mate on another host, as the hub shows it: a link that opens
    /// `root` there in the editor
    /// (`vscode://vscode-remote/ssh-remote+<host>/<path>`). Its paths are
    /// that host's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetRepo {
    /// The worktree's folder name in `root`.
    pub folder: String,
    /// The worktree, once it exists.
    pub path: String,
    /// The checkout it is a worktree of.
    pub source: String,
    /// What the worktree has checked out; `None` while detached or missing.
    pub branch: Option<String>,
    pub default_branch: Option<String>,
}

/// `POST /v1/mates/:id/branch`: one branch across every worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartBranch {
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchResult {
    pub branch: String,
    pub repos: Vec<BranchedRepo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchedRepo {
    pub folder: String,
    /// `created`, `switched` (it was this mate's already) or `kept` (it was
    /// on it).
    pub outcome: String,
    /// What a new branch started from, like `origin/main`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// The fetch failed, so it started from what was there.
    #[serde(default)]
    pub stale: bool,
}

/// Where some of a workspace's repositories come from
/// (docs/SPEC.md, "Workspaces").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceSource {
    pub kind: SourceKind,
    /// The folder, checkout or `.code-workspace` file.
    pub path: String,
    /// Repositories found in it that the owner unticked, by path.
    #[serde(default)]
    pub excluded: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    /// One checkout; its submodules stay pinned inside it.
    Repo,
    /// A folder whose children (two levels deep) are checkouts.
    Folder,
    /// A VS Code `.code-workspace` file: its folders.
    CodeWorkspace,
}

/// A repository a source holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoundRepo {
    pub path: String,
    /// The name it shows under: the `.code-workspace` folder name, or the
    /// folder's own.
    pub label: String,
    /// Submodule paths inside it, from `.gitmodules`.
    #[serde(default)]
    pub submodules: Vec<String>,
}

/// `POST /v1/workspaces/detect {path}`: what a picked folder or file is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DetectSource {
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DetectedSource {
    pub kind: SourceKind,
    /// Canonical path, `~` expanded.
    pub path: String,
    pub repos: Vec<FoundRepo>,
    /// Folders in a `.code-workspace` that aren't in git.
    #[serde(default)]
    pub folders: Vec<String>,
}

/// What a settings change did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceUpdate {
    pub workspace: WorkspaceView,
    /// Idle mates restarted so a new folder, repository or variable applies.
    pub restarted: Vec<String>,
    /// Busy mates that pick the change up when they next restart.
    pub pending: Vec<String>,
}

/// `GET /v1/import/candidates`: the projects the owner works on with other
/// agents, read from their session files.
/// With `?stream=true` it answers with the files' candidates at once, and
/// each ACP agent's list follows as a `scan` event (5.5).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ScanView {
    /// Newest activity first.
    pub candidates: Vec<Candidate>,
    pub agents: Vec<AgentScan>,
    pub took_ms: u64,
    /// A budget ran out or a folder didn't answer: the list may be
    /// incomplete.
    #[serde(default)]
    pub truncated: bool,
    /// This scan, so a client tells its `scan` events from another's.
    /// Empty in an answer that waited for every agent.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    /// ACP agents still listing their sessions. Each one's answer comes as
    /// a `scan` event: this view again, with that agent folded in.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub asking: Vec<String>,
    /// ACP agents that couldn't list their sessions, and why.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unlisted: Vec<Unlisted>,
}

/// An ACP agent that couldn't list its sessions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unlisted {
    pub agent: String,
    pub why: ListFailure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ListFailure {
    /// It wants a sign-in first.
    SignedOut,
    /// No answer within the list's deadline.
    TimedOut,
    /// Anything else; ttyld's log says what.
    Failed,
}

/// A git checkout, or a plain folder, that other agents' sessions ran in.
/// Linked worktrees count toward their main checkout.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Candidate {
    /// `inode:<dev>:<ino>` of the checkout, so symlinked paths are one.
    pub key: String,
    pub path: String,
    pub name: String,
    /// `owner/name` from the `origin` remote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// Most sessions first.
    pub agents: Vec<AgentCount>,
    /// Sessions from a folder since deleted under the checkout included.
    pub sessions: u32,
    /// Of those, active in the last 30 days.
    pub recent: u32,
    /// Unix ms.
    pub last_active: i64,
    /// Linked worktrees its sessions ran in.
    #[serde(default)]
    pub worktrees: u32,
    /// The first project that already covers it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<u32>,
    /// Every project that covers it, sorted by project number.
    #[serde(default)]
    pub workspaces: Vec<u32>,
    /// New and active in the last 30 days.
    #[serde(default)]
    pub ticked: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCount {
    pub agent: String,
    pub sessions: u32,
    pub recent: u32,
}

/// What the scan made of one agent's session files. `sessions` is the sum
/// of `own`, `skipped`, `excluded`, `gone` and `in_project`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentScan {
    pub agent: String,
    pub sessions: u32,
    /// Sessions ttyl's own mates ran.
    pub own: u32,
    /// Subagents, sidechains, ids that can't be resumed, compressed or
    /// empty files, no folder, and folders that didn't answer.
    pub skipped: u32,
    pub excluded: u32,
    /// The folder no longer exists, whether or not a checkout above it
    /// takes the session.
    pub gone: u32,
    pub in_project: u32,
    /// Of `in_project`, active in the last 30 days.
    pub recent: u32,
    /// Of `in_project`, from a linked worktree.
    pub via_worktree: u32,
}

/// `POST /v1/import`: candidates to bring in, in order. Each one's
/// sessions from the last 30 days go to its project's backlog. Progress
/// comes on the stream.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ImportRequest {
    pub projects: Vec<ImportProject>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ImportProject {
    /// The candidate's `key`.
    pub key: String,
    /// The preferred project. If it covers the checkout, import there.
    /// Otherwise, use the lowest-numbered covering project. If none covers
    /// the checkout, add it as a folder to the requested project or create
    /// a new project when this is `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<u32>,
}

/// One project's import as it goes: sent when it starts, every 20
/// sessions, and when it ends.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportProgress {
    /// The candidate's `key`.
    pub key: String,
    /// The project it goes into, once it is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<u32>,
    pub state: ImportState,
    /// Conversations gone through, of at most `of`: forks of one
    /// conversation count once, and chats with no owner message not at all.
    pub done: u32,
    pub of: u32,
    /// New backlog sessions.
    pub added: u32,
    /// Backlog sessions whose transcript changed since the last import.
    pub refreshed: u32,
    /// ACP conversations whose history the agent could not load.
    #[serde(default)]
    pub pending: u32,
    /// Conversations skipped because they had no owner message or could
    /// no longer be read.
    #[serde(default)]
    pub left_out: u32,
    /// Sessions the import already had at the same revision.
    #[serde(default)]
    pub unchanged: u32,
    /// Why it failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The call for a team, after the import of a project with no mate
    /// (5.7); `None` when it makes none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team: Option<TeamCall>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportState {
    Running,
    Done,
    Failed,
}

/// The import's call for a team: one quick
/// call proposes up to 3 mates for a project with none, each a proposal
/// with rule [`RouteRule::Import`] on the stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum TeamCall {
    /// The call runs.
    Asking,
    /// It proposed this many mates, and a crew map for them when `map`
    /// (a card the owner takes or leaves apart from the mates).
    Proposed {
        mates: u32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        map: bool,
    },
    /// It proposed nothing: no JSON in the answer, an error, the deadline.
    Failed { why: String },
}

#[cfg(test)]
mod attention_tests {
    use super::*;

    #[test]
    fn groups_follow_status_unread_and_later() {
        let g = |s, unread, later, back, helper, since| {
            attention_of(
                s,
                unread,
                later,
                back,
                helper,
                since,
                STALLED_NEEDS_YOU_MS + 10,
            )
        };
        assert_eq!(
            g(Status::Ask, 0, false, false, false, 0),
            Attention::NeedsYou
        );
        assert_eq!(
            g(Status::Error, 0, false, false, false, 0),
            Attention::NeedsYou
        );
        assert_eq!(g(Status::Ask, 0, true, false, false, 0), Attention::Later);
        assert_eq!(
            g(Status::Running, 3, false, false, false, 0),
            Attention::Working
        );
        assert_eq!(
            g(Status::Running, 0, false, false, true, 0),
            Attention::NeedsYou
        );
        assert_eq!(
            g(Status::Stalled, 0, false, false, false, 20),
            Attention::Working
        );
        assert_eq!(
            g(Status::Stalled, 0, false, false, false, 0),
            Attention::NeedsYou
        );
        assert_eq!(
            g(Status::Waiting, 1, false, false, false, 0),
            Attention::NeedsYou
        );
        assert_eq!(
            g(Status::Waiting, 0, false, true, false, 0),
            Attention::NeedsYou
        );
        assert_eq!(
            g(Status::Waiting, 0, false, false, false, 0),
            Attention::Settled
        );
    }

    #[test]
    fn later_reads_and_writes_as_json() {
        let p: PatchMate = serde_json::from_str(r#"{"later":{"until":5}}"#).unwrap();
        assert_eq!(p.later, Some(Later::Until(5)));
        let p: PatchMate = serde_json::from_str(r#"{"later":"changes"}"#).unwrap();
        assert_eq!(p.later, Some(Later::Changes));
        let p: PatchMate = serde_json::from_str(r#"{"later":"off"}"#).unwrap();
        assert_eq!(p.later, Some(Later::Off));
    }
}

/// What the cleanup sweep did last (docs/SPEC.md, "Cleanup"): worktrees of
/// closed mates it removed, set branches it deleted, and what it kept
/// because something would be lost.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CleanupView {
    /// Unix ms of the last sweep; `None` before the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run: Option<i64>,
    #[serde(default)]
    pub removed: Vec<String>,
    /// `<repo path>: <branch>`.
    #[serde(default)]
    pub deleted_branches: Vec<String>,
    #[serde(default)]
    pub kept: Vec<KeptWork>,
}

/// A worktree or branch of a closed mate the sweep left alone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeptWork {
    pub mate_id: String,
    /// The workspace the mate was in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<u32>,
    /// The worktree folder, or the repository for a branch.
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Why: "uncommitted changes", "commits on no branch", "unpushed commits".
    pub reason: String,
}

#[cfg(test)]
mod agent_tests {
    use super::*;

    #[test]
    fn an_agent_from_an_older_ttyld_parses() {
        let a: AgentView = serde_json::from_str(
            r#"{"id":"codex","label":"Codex","maker":"OpenAI","installed":true}"#,
        )
        .unwrap();
        assert_eq!(a.id, "codex");
        assert!(!a.effort && a.models.is_empty());
    }

    #[test]
    fn claude_on_the_profile_model_has_no_id() {
        let m: ModelView = serde_json::from_str(r#"{"id":null,"label":"Default"}"#).unwrap();
        assert_eq!((m.id.as_deref(), m.hint.as_str()), (None, ""));
        assert_eq!((m.speed, m.intelligence), (None, None));
        let json = serde_json::to_value(&m).unwrap();
        assert_eq!(json["id"], serde_json::Value::Null);
        assert!(json.get("speed").is_none() && json.get("intelligence").is_none());
    }
}

#[cfg(test)]
mod turn_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_turn_with_a_plan_round_trips() {
        let turn = TurnView {
            turn: "m_1".into(),
            started_at: 1,
            entries: Vec::new(),
            draft: None,
            plan: vec![
                PlanItem {
                    since: Some(5),
                    mate: Some("c_h".into()),
                    steps: vec![PlanItem::new("Read the docs", PlanState::Done)],
                    ..PlanItem::new("Fix the parser", PlanState::Running)
                },
                PlanItem::new("Run the suite", PlanState::Todo),
            ],
            ended_at: None,
            marks: TurnMarks::default(),
        };
        let wire = serde_json::to_value(&turn).unwrap();
        assert_eq!(
            wire["plan"],
            json!([
                {"text": "Fix the parser", "state": "running", "since": 5, "mate": "c_h",
                 "steps": [{"text": "Read the docs", "state": "done"}]},
                {"text": "Run the suite", "state": "todo"}
            ])
        );
        assert_eq!(serde_json::from_value::<TurnView>(wire).unwrap(), turn);
    }

    #[test]
    fn a_turn_without_a_plan_leaves_it_out() {
        let turn: TurnView =
            serde_json::from_value(json!({"turn": "m_1", "started_at": 1})).unwrap();
        assert!(turn.plan.is_empty());
        assert!(serde_json::to_value(&turn).unwrap().get("plan").is_none());
    }

    #[test]
    fn a_turn_carries_only_the_marks_ttyld_has() {
        let marks = json!({"sent_at": 1, "delivered_at": 2, "first_output_at": 4});
        let turn: TurnView =
            serde_json::from_value(json!({"turn": "m_1", "started_at": 3, "marks": marks.clone()}))
                .unwrap();
        assert_eq!(turn.marks.first_output_at, Some(4));
        assert_eq!(turn.marks.replied_at, None);
        assert_eq!(serde_json::to_value(&turn).unwrap()["marks"], marks);
        // An older ttyld sends none, and a turn without any sends none.
        let old: TurnView =
            serde_json::from_value(json!({"turn": "m_1", "started_at": 3})).unwrap();
        assert!(old.marks.is_empty());
        assert!(serde_json::to_value(&old).unwrap().get("marks").is_none());
    }

    #[test]
    fn a_step_keeps_the_kind_its_agent_gave_it() {
        let step = |kind: &str| {
            serde_json::from_value::<SubagentEntry>(
                json!({"kind": "tool", "text": "Reading auth.ts", "at": 1, "tool_kind": kind}),
            )
            .unwrap()
            .tool_kind
        };
        assert_eq!(step("read"), Some(ToolKind::Read));
        assert_eq!(step("teleport"), Some(ToolKind::Unknown));
        let plain: SubagentEntry =
            serde_json::from_value(json!({"kind": "tool", "text": "Bash ls", "at": 1})).unwrap();
        assert_eq!(plain.tool_kind, None);
        assert!(serde_json::to_value(&plain)
            .unwrap()
            .get("tool_kind")
            .is_none());
    }
}

/// A daily spend limit in US dollars (`PUT /v1/budget`, #825): `scope` is
/// `profile` (the default for each mate of that profile, `key` its name),
/// `workspace` (all its mates together, `key` its number) or `mate` (an
/// override, `key` its id). No `budget_usd` removes the row.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BudgetCap {
    pub scope: String,
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_usd: Option<f64>,
}

/// One mate's or workspace's spend today against its budget.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BudgetLine {
    /// `mate` or `workspace`.
    pub scope: String,
    pub key: String,
    pub spent_usd: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_usd: Option<f64>,
    /// New messages are held until the owner resumes it (or tomorrow).
    #[serde(default)]
    pub paused: bool,
}

/// `GET /v1/budget`: the limits set and what each mate and workspace spent
/// today (UTC day).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BudgetView {
    /// Days since 1970-01-01, UTC.
    pub day: i64,
    pub caps: Vec<BudgetCap>,
    pub today: Vec<BudgetLine>,
}

/// Where a footprint stands against its caps (#825).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MemState {
    /// Under both caps, or none set.
    #[default]
    Ok,
    /// Past the soft cap: the idlest mates are put to sleep.
    Soft,
    /// Past the hard cap: no new helpers.
    Hard,
}

/// A mate's memory use against its caps and its workspace's.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemUse {
    /// Bytes: its worker, agent and what they started.
    pub footprint_bytes: u64,
    /// The caps that apply to the mate, in MB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soft_mb: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hard_mb: Option<u64>,
    /// The mate's own state against those.
    pub state: MemState,
    /// Its workspace's state against the workspace caps; `hard` there also
    /// refuses the mate's new helpers.
    pub workspace_state: MemState,
}

/// A memory cap row (`GET/PUT /v1/caps/memory`): `scope` is `profile` (the
/// default for each mate of that profile, `key` its name), `workspace` (the
/// total of its mates, `key` its number) or `mate` (an override, `key` its
/// id). Leaving a value out clears it; a row with neither is removed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemCap {
    pub scope: String,
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soft_mb: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hard_mb: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemCaps {
    pub caps: Vec<MemCap>,
}
