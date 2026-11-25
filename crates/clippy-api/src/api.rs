//! The app API served by `clippyd` on its Unix socket (`/v1/...`), and the
//! events on `/v1/stream`.

use serde::{Deserialize, Serialize};

use crate::channel::Behavior;
use crate::Status;

/// One open clippy as the app sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClippyView {
    pub id: String,
    /// 1-based number; `⌘N` reaches the first nine.
    pub number: u32,
    pub name: Option<String>,
    pub profile: String,
    /// 0-based identity slot: picks the clip glyph and the tint. Stays fixed
    /// until the clippy closes.
    pub slot: u32,
    pub status: Status,
    /// Latest `set_status` note, or the reason for `error`.
    pub status_note: Option<String>,
    /// Name the clippy proposed with `suggest_name`, until accepted or
    /// dismissed.
    pub suggested_name: Option<String>,
    pub unread: u32,
    pub window: Option<WindowState>,
    /// Unix milliseconds.
    pub created_at: i64,
    /// Unix milliseconds of the last status change.
    pub status_since: i64,
}

/// A clippy closed in the last 30 days, which can be reopened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClosedClippy {
    pub id: String,
    pub name: Option<String>,
    pub closed_at: i64,
    pub last_message: Option<String>,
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
pub struct CreateClippy {
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchClippy {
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
    /// Moves the clippy to another profile. Its session restarts there with
    /// the recent conversation.
    #[serde(default)]
    pub profile: Option<String>,
}

/// Who a message goes to. The app resolves mentions, leading names and the
/// sticky target; `clippyd` validates what it gets.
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
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SendMessage {
    #[serde(default)]
    pub targets: Targets,
    pub text: String,
    /// With no targets, names the new clippy (from `@invoices`).
    #[serde(default)]
    pub new_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SendResult {
    pub group: Option<String>,
    pub deliveries: Vec<Delivery>,
    /// Clippys started by this message.
    pub created: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Delivery {
    pub clippy_id: String,
    pub msg_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// The owner.
    User,
    Clippy,
    /// Notices from clippyd: errors, renames, passes.
    System,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageView {
    pub id: String,
    pub clippy_id: String,
    pub role: Role,
    pub text: String,
    pub group: Option<String>,
    /// For group messages, every recipient as `#n name`.
    pub recipients: Option<String>,
    /// For a clippy's reply, the owner message it answers.
    pub reply_to: Option<String>,
    /// Suggested answers a clippy offered with a question, shown as chips.
    #[serde(default)]
    pub options: Vec<String>,
    pub file: Option<FileRef>,
    pub created_at: i64,
    /// Set on the prompt a routine sent: the routine's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine: Option<String>,
    /// A clippy's own spoken version of its reply, for voice output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speak: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileRef {
    pub id: String,
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalView {
    pub id: String,
    pub clippy_id: String,
    pub tool_name: String,
    pub description: String,
    pub input_preview: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerApproval {
    pub behavior: Behavior,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: String,
}

/// A scheduled prompt for a named clippy (docs/SPEC.md, "Routines").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoutineView {
    pub id: String,
    /// The clippy it runs in, started in `profile` when it isn't open.
    pub clippy: String,
    pub profile: String,
    /// Five-field cron in local time, or `@daily` and friends.
    pub schedule: String,
    pub prompt: String,
    pub enabled: bool,
    pub created_at: i64,
    pub next_run_at: Option<i64>,
    pub last_run_at: Option<i64>,
    /// What happened last time: `sent`, or why it was skipped.
    pub last_result: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateRoutine {
    pub clippy: String,
    #[serde(default)]
    pub profile: Option<String>,
    pub schedule: String,
    pub prompt: String,
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PatchRoutine {
    #[serde(default)]
    pub clippy: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub schedule: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProfileView {
    pub name: String,
    /// Open clippys running in it.
    pub open: u32,
    pub routines: u32,
    pub path: String,
    #[serde(default)]
    pub mode: ProfileMode,
    /// API-key mode: where the owner puts `ANTHROPIC_API_KEY`. clippyd only
    /// checks that the file exists; it never reads the key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_file: Option<String>,
    #[serde(default)]
    pub key_set: bool,
}

/// How a profile's clippys run (docs/SPEC.md, "Engine modes").
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProfileMode {
    /// An interactive Claude Code session per clippy, fed through the channel.
    #[default]
    Subscription,
    /// The Agent SDK with a Console API key.
    ApiKey,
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

/// Events on `/v1/stream`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    /// Sent once on connect.
    Snapshot {
        clippys: Vec<ClippyView>,
        approvals: Vec<ApprovalView>,
    },
    Clippy {
        clippy: ClippyView,
    },
    ClippyClosed {
        id: String,
    },
    Message {
        message: MessageView,
    },
    Approval {
        approval: ApprovalView,
    },
    ApprovalResolved {
        id: String,
        clippy_id: String,
        /// `None` when the approval was answered in the session's terminal.
        behavior: Option<Behavior>,
    },
    /// A clippy passed on a group message.
    Passed {
        clippy_id: String,
        msg_id: String,
    },
    Routine {
        routine: RoutineView,
    },
    RoutineDeleted {
        id: String,
    },
    /// A clippy asked for a desktop notification with the `notify` tool.
    /// Not stored as a message.
    Notify {
        clippy_id: String,
        title: Option<String>,
        body: String,
    },
}
