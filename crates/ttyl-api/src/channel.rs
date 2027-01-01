//! Frames exchanged between `ttyld` and a `ttyl-channel` over the local
//! WebSocket. JSON, internally tagged by `type`.
//!
//! The channel must send [`ChannelFrame::Hello`] first. `ttyld` answers
//! with [`DaemonFrame::Welcome`] or closes the socket. Frames that carry a
//! `req` number get exactly one [`DaemonFrame::Ack`] with the same number.

use serde::{Deserialize, Serialize};

use crate::ChannelState;

pub const PROTOCOL_VERSION: u32 = 1;

/// A bounded text assignment, optionally for an independent task in the queue.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct CrewAssignment {
    pub task_id: Option<String>,
    pub instructions: String,
}

/// Channel to daemon.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChannelFrame {
    Hello {
        mate_id: String,
        secret: String,
        version: u32,
        /// The process id of the ttyld that started this worker
        /// (`TTYL_DAEMON_PID`): the next ttyld refuses it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        daemon_pid: Option<u32>,
    },
    Reply {
        req: u64,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        msg_id: Option<String>,
        /// Up to three short suggested answers when the reply is a question.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        options: Vec<String>,
        /// What to say out loud when the owner has spoken replies on: plain
        /// sentences, no markdown. The app falls back to a cleaned `text`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        speak: Option<String>,
    },
    SetStatus {
        req: u64,
        state: ChannelState,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        /// One emoji for the dock badge (see [`crate::sanitize_emoji`]).
        /// Each `set_status` replaces it, so omitting it clears the badge.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        emoji: Option<String>,
    },
    Pass {
        req: u64,
        msg_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    SuggestName {
        req: u64,
        name: String,
    },
    SendFile {
        req: u64,
        name: String,
        /// File contents, base64 (standard alphabet, padded).
        data_b64: String,
    },
    /// Publishes a file as the next version of the mate's artifact for its
    /// path (docs/ARTIFACTS.md). Acked with [`ArtifactAck`].
    Artifact {
        req: u64,
        /// The file's absolute, resolved path. It names the artifact, so
        /// publishing the same path again makes its next version.
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// File contents, base64 (standard alphabet, padded).
        data_b64: String,
    },
    /// Renders a page or a diagram off-screen, as the Mac's frame would.
    /// Answered with [`DaemonFrame::Preview`].
    Preview {
        req: u64,
        /// The file's name; its extension picks a page or a diagram.
        name: String,
        /// File contents, base64 (standard alphabet, padded).
        data_b64: String,
        #[serde(default)]
        theme: crate::api::Theme,
    },
    /// Asks for a desktop notification outside a reply. Rate limited by
    /// `ttyld`; the ack says why when one is refused.
    Notify {
        req: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        body: String,
    },
    /// The games in the mate's folders and what is in them, or one of those
    /// things opened in the mate's Studio tab (site/src/docs/content/studio.md). `ttyld`
    /// answers with a [`DaemonFrame::Answer`].
    Studio {
        req: u64,
        /// An item's id or name, or a file's path. Absent, the list.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        open: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    /// Opens a mate's box beside the others without taking the keyboard
    /// (docs/BEHAVIOR.md, "Mates driving the app"). `mate` is a name or
    /// number; absent, the mate's own box.
    ShowBox {
        req: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mate: Option<String>,
    },
    /// Reads the latest messages in another mate's box: its current
    /// session's, or those of `session`, one of its sessions. `ttyld`
    /// answers with an [`DaemonFrame::Answer`] holding the transcript.
    ReadBox {
        req: u64,
        mate: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session: Option<String>,
    },
    /// Reads the workspace's crew map and who works each stage right now
    /// (docs/crew.md). `ttyld` answers with an [`DaemonFrame::Answer`].
    Crew {
        req: u64,
    },
    /// Searches what mates know (docs/PROJECTS-PHASE-3.md, 3.5): memory
    /// and sessions in the mate's project. `ttyld` answers with an
    /// [`DaemonFrame::Answer`] listing the hits.
    Recall {
        req: u64,
        query: String,
        #[serde(default)]
        scope: RecallScope,
    },
    /// Asks another mate in the project a question
    /// (docs/PROJECTS-PHASE-4.md, 4.8). ttyld answers from that mate's
    /// memory, journal and latest messages with one quick call on its
    /// agent, never a turn in its box, in an [`DaemonFrame::Answer`].
    /// `mate` is a name or number.
    Consult {
        req: u64,
        mate: String,
        question: String,
    },
    /// Hands work to another mate (docs/BEHAVIOR.md, "Mates handing off
    /// work"). `to` is a name or number; ttyld starts a mate of that name
    /// in the profile of the same name when none is open.
    Handoff {
        req: u64,
        to: String,
        task: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<String>,
        /// Crew stage handoffs only (#562): ids of earlier tasks that must
        /// complete before this one is ready.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        needs: Vec<String>,
        /// The claim epoch the worker was given (#561); a stale one is refused.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        epoch: Option<i64>,
        /// The worker's working folder, where the `guard:` checks of the
        /// crew map edge run (#563).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        /// The sender keeps its own task, to go on after this one.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        keep: bool,
    },
    /// The task the mate holds waits until `needs` (task ids) all ended, or
    /// for `minutes`, whichever is first. The mate is free meanwhile.
    Wait {
        req: u64,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        needs: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        minutes: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        epoch: Option<i64>,
    },
    /// Asks the owner to merge a pull request. ttyld shows a merge card
    /// and merges it itself, with the profile's GitHub sign-in, only when
    /// the owner says yes.
    RequestMerge {
        req: u64,
        /// `https://github.com/o/r/pull/12` or `o/r#12`.
        pr: String,
        summary: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        epoch: Option<i64>,
    },
    /// Pulls the oldest, highest-priority task waiting in a stage the mate's
    /// role serves, and claims it (#563). A stale `epoch` is refused.
    Next {
        req: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        epoch: Option<i64>,
    },
    /// Assign independent crew work to fast workers for the parent to verify.
    Delegate {
        req: u64,
        #[serde(default)]
        epoch: Option<i64>,
        assignments: Vec<CrewAssignment>,
    },
    /// The mate asks for what its Crew Feed held (#667); `why` adds the
    /// reason each item was held.
    Feed {
        req: u64,
        #[serde(default)]
        why: bool,
    },
    /// The mate is done with the stage it claimed, without handing off
    /// (#561). A stale `epoch` is refused.
    Complete {
        req: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        epoch: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        /// `done` (the default), `failed` or `blocked` (#562): the last two
        /// block the tasks that need this one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        outcome: Option<String>,
    },
    /// The mate ran a web search. Sent when it starts and again, with the
    /// same `id`, when results land; ttyld keeps one message per search.
    Search {
        req: u64,
        /// The tool call's id, unique within the session.
        id: String,
        query: String,
        status: crate::api::SearchStatus,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        sources: Vec<crate::api::SearchSource>,
    },
    /// The SDK worker's queue changed: the owner messages it holds behind
    /// the running turn, in order, and any it dropped because ttyld asked
    /// ([`DaemonFrame::Unqueue`]). Not a sign the session moved on, so it
    /// never resolves an open approval.
    Queue {
        req: u64,
        #[serde(default)]
        waiting: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        dropped: Vec<String>,
    },
    /// The slash commands the session can run (Claude Code's own and its
    /// plugins'), names without the slash, as the SDK listed them when the
    /// session started. The app offers them in the input bar's `/` menu.
    Commands {
        req: u64,
        #[serde(default)]
        names: Vec<String>,
    },
    /// Claude Code's plan usage changed (the Agent SDK's
    /// `rate_limit_event`), passed on as it came: `kind` is its
    /// `rateLimitType`, `status` `allowed`, `allowed_warning` or `rejected`,
    /// `utilization` a fraction or a percent, `resets_at` Unix seconds or ms.
    /// Like a search note, it never resolves an open approval.
    RateLimit {
        req: u64,
        #[serde(default)]
        kind: Option<String>,
        status: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        utilization: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resets_at: Option<f64>,
    },
    /// The permission mode the agent really runs in, in ttyl's terms, once
    /// its session is up and after each switch: `null` when none of its
    /// modes is one of ttyl's. The app's chip shows it beside the mode the
    /// owner chose when the two differ. Like a search note, it never
    /// resolves an open approval.
    ModeApplied {
        req: u64,
        #[serde(default)]
        mode: Option<crate::api::PermissionMode>,
    },
    /// Recheck access just before the worker starts an already queued turn.
    ModelDispatch {
        req: u64,
        msg_id: String,
        waiting: Vec<String>,
    },
    ModelAccessDenied {
        req: u64,
        msg_id: String,
        waiting: Vec<String>,
    },
    /// The turn `msg_id` failed because its agent isn't signed in, in the
    /// agent's own words for it. Its reply still says so; this offers the
    /// owner the sign-in. Like a search note, it never resolves an open
    /// approval.
    SignedOut {
        req: u64,
        msg_id: String,
    },
    /// The model the agent really runs, as its session reported it at init
    /// (`claude-opus-5-5`), once per turn. The app's footer names it when
    /// the owner picked none. Like a search note, it never resolves an open
    /// approval.
    ModelApplied {
        req: u64,
        #[serde(default)]
        model: Option<String>,
    },
    /// The worker made or took up one of its agent's own ids: Claude's
    /// session (at init and after a `/clear`), Codex's thread or an ACP
    /// agent's session. ttyld keeps each in `native_ids`, so an import never
    /// takes ttyl's own sessions for the owner's.
    /// Like a search note, it never resolves an open approval.
    NativeId {
        req: u64,
        /// `claude`, `codex`, or the ACP agent's id.
        agent: String,
        id: String,
    },
    /// One of the mate's subagents started or changed (see
    /// [`crate::api::SubagentUpdate`]). Like a search note, it never resolves
    /// an open approval.
    Subagent {
        req: u64,
        #[serde(flatten)]
        update: Box<crate::api::SubagentUpdate>,
    },
    /// The running turn, live: its first frame has no entries or draft,
    /// `entries` add steps, `updates` change earlier ones by id, `draft`
    /// replaces the text being written (null clears it), `plan` replaces
    /// the turn's plan, `done` ends the turn. Never resolves an approval.
    Activity {
        req: u64,
        turn: String,
        #[serde(default)]
        entries: Vec<crate::api::SubagentEntry>,
        #[serde(default)]
        updates: Vec<crate::api::StepUpdate>,
        /// Absent: unchanged. Null: cleared.
        #[serde(
            default,
            deserialize_with = "crate::channel::some_option",
            skip_serializing_if = "Option::is_none"
        )]
        draft: Option<Option<crate::api::TurnDraft>>,
        /// Absent: unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plan: Option<Vec<crate::api::PlanItem>>,
        #[serde(default)]
        done: bool,
        /// When the change first happened in the worker (Unix ms), so the
        /// app can measure worker-to-screen latency (#474). Same machine,
        /// same clock.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queued_at: Option<i64>,
    },
    /// What a running step (a tool call, by its id) printed since the last
    /// frame. ttyld keeps a tail per step for whoever opens it
    /// (`/v1/mates/{id}/steps/{step}/output`); it is never a stream event.
    StepOutput {
        req: u64,
        id: String,
        chunk: String,
    },
    /// A tool call's input as the model writes it (#839): the text that
    /// `field` gained since the last frame, `path` once the call's file is
    /// known. `field: "path"` carries the path alone. Sent at most every
    /// 120 ms, and `end` once when the call's result came or the turn
    /// stopped before it. Never a stream event by itself: ttyld turns the
    /// ones for artifacts into `ArtifactDraft` and drops the rest.
    StepInput {
        req: u64,
        id: String,
        #[serde(default)]
        tool: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(default)]
        field: String,
        #[serde(default)]
        append: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        end: Option<StepInputEnd>,
    },
    /// A tool call is running: sent every minute while one is open. `tool`
    /// is the oldest open one, `since` when it started (Unix ms), `working`
    /// whether its processes used CPU since the last beat; `tool: None`
    /// once none is open. Not a sign of life by itself: only a working
    /// tool keeps the watchdog from calling the mate stalled.
    Busy {
        req: u64,
        #[serde(default)]
        tool: Option<String>,
        #[serde(default)]
        since: Option<i64>,
        #[serde(default)]
        working: bool,
    },
    /// The background commands the mate's agent left running when a turn
    /// ended, as a whole list that replaces the last one, and the
    /// [`ChannelFrame::BackgroundDone`] events its turns have since taken
    /// up. Sent at the end of a turn, and again after a reconnect while any
    /// runs. Never resolves an approval.
    Background {
        req: u64,
        #[serde(default)]
        running: Vec<BackgroundCommand>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        answered: Vec<String>,
    },
    /// One of those commands ended. `text` (how it ended and the tail of
    /// its output) goes in the box as a system event under `msg_id`, which
    /// the worker made, so sending it again changes nothing. The worker
    /// already holds the event and starts the turn that takes it up.
    BackgroundDone {
        req: u64,
        msg_id: String,
        /// The command's id in [`ChannelFrame::Background`].
        id: String,
        text: String,
    },
    /// What a turn's model requests read and wrote, sent when the turn
    /// ends, so ttyld knows how big the conversation is and how long its
    /// prompt cache lives (ttyld's core/compact.rs). Never resolves an
    /// approval.
    TurnUsage {
        req: u64,
        #[serde(flatten)]
        tokens: TurnTokens,
        /// Tokens the next request reads: the conversation as the turn
        /// left it. Absent when the agent didn't say.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<u64>,
        /// How long the agent's prompt cache keeps what the turn read or
        /// wrote (ms), when the agent said.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cache_ttl_ms: Option<u64>,
        /// The turn was a compaction asked for (ttyld's, or the owner's
        /// `/compact`), not one the agent made mid-turn on its own;
        /// `context` is then what is left of the conversation.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        compaction: Option<CompactionEnd>,
        /// What the turn cost in US dollars, when the agent says (#825). Any
        /// engine may fill it: a gateway's cost tracking (#835) feeds the
        /// same budget.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cost_usd: Option<f64>,
    },
    /// Start a helper: a mate of its own that takes part of this mate's
    /// work. Answered with [`DaemonFrame::Answer`].
    StartHelper {
        req: u64,
        task: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_type: Option<String>,
    },
    /// A slot to run a heavy build (`cargo`, `xcodebuild`): the worker asks
    /// before it runs one and gives the slot back after. Answered with
    /// [`DaemonFrame::Answer`]: `granted:<token>`, or `wait:<running>/<most>`
    /// when the machine is full (core/builds.rs, #825).
    BuildSlot {
        req: u64,
        /// `acquire` or `release`.
        action: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<String>,
        /// The token an `acquire` was granted, to release.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<String>,
    },
    /// Cut one branch in every worktree the mate has (core/set.rs).
    StartBranch {
        req: u64,
        name: String,
    },
    /// Drives the workspace's shared browser (ttyld's browser.rs).
    /// Answered with [`DaemonFrame::Browser`]; a refusal is an [`DaemonFrame::Ack`].
    Browser {
        req: u64,
        call: BrowserCall,
    },
    /// Looks at or marks the call in the mate's workspace (ttyld's
    /// core/call.rs). Answered with [`DaemonFrame::Call`]; a refusal is an
    /// [`DaemonFrame::Ack`].
    Call {
        req: u64,
        call: CallAction,
    },
    /// Tell one of this mate's helpers something.
    MessageHelper {
        req: u64,
        helper: String,
        text: String,
    },
    /// Close one of this mate's helpers.
    CloseHelper {
        req: u64,
        helper: String,
    },
    /// Claude Code asked for permission to run a tool. Every field is
    /// untrusted text and is shown as plain text only.
    PermissionRequest {
        request_id: String,
        tool_name: String,
        description: String,
        input_preview: String,
        /// The workspace directory the tool would run in.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder: Option<String>,
        /// The file the call would write.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        changes: Option<String>,
        /// The path, resolved, when the call reaches past `folder`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reaches: Option<String>,
    },
}

/// Daemon to channel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DaemonFrame {
    Welcome {
        mate_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_generation: Option<u64>,
    },
    /// A message for the session, emitted as `notifications/claude/channel`.
    Event {
        content: String,
        meta: EventMeta,
        /// What the owner attached. `content` already lists their paths,
        /// so an engine that ignores this still sees them; the SDK worker
        /// also hands images to the model as images.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<crate::api::Attachment>,
    },
    PermissionVerdict {
        request_id: String,
        behavior: Behavior,
    },
    /// The mate's effort level and permission mode, sent on welcome and
    /// whenever the owner changes them. Engines that can't change them
    /// mid-session ignore it.
    Settings {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        permission_mode: crate::api::PermissionMode,
    },
    /// End the running turn now. Messages queued behind it still run, in
    /// order. Engines that can't stop a turn ignore it.
    Stop {
        /// Leave the commands the agent left running in the background
        /// running, and their endings still start a turn: the owner sent a
        /// message now, or a wrap-up ran out of time. Without it (the
        /// owner's Stop) the worker stops them.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        keep_background: bool,
    },
    /// Drop a message that is still waiting behind the running turn. The
    /// worker confirms with a [`ChannelFrame::Queue`] that lists it in
    /// `dropped`.
    Unqueue { msg_id: String },
    /// Move a waiting message to the front and stop the running turn, so
    /// it runs next.
    SendNow { msg_id: String },
    /// Hand a message to the running turn instead of waiting behind it.
    /// The worker takes it out of its queue (and reports the queue again);
    /// with no turn running it simply runs next.
    Steer { msg_id: String },
    /// The mate's claim on its work was taken away (lapsed, superseded or the
    /// run canceled): `git push` is blocked at once, until a new claim's
    /// event arrives (#657).
    ClaimLost {
        /// The epoch that was lost; a worker already on a newer one ignores it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        epoch: Option<i64>,
    },
    /// The claim the mate holds now, sent when its worker connects (#910): a
    /// restarted worker may have missed the event that carried the epoch, and
    /// would keep sending an old one. The worker adopts it.
    Claim { epoch: i64 },
    /// Stop one of the mate's subagents. Engines without subagents ignore it.
    StopSubagent { task_id: String },
    /// Compact the conversation now, while its prompt cache is warm: a
    /// turn of its own, behind any running one, with no reply. Answered by
    /// the [`ChannelFrame::TurnUsage`] whose `compaction` says how it
    /// ended. Engines that can't compact ignore it.
    Compact,
    Ack {
        req: u64,
        ok: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        /// What a [`ChannelFrame::Artifact`] published.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        artifact: Option<ArtifactAck>,
    },
    /// What a [`ChannelFrame::Preview`] rendered; a failure is an [`DaemonFrame::Ack`].
    Preview {
        req: u64,
        answer: crate::api::PreviewAnswer,
    },
    /// What a [`ChannelFrame::Browser`] call did, and a PNG when it took one.
    Browser {
        req: u64,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        png_b64: Option<String>,
    },
    /// What a [`ChannelFrame::Call`] did, with each shared feed's latest
    /// frame (JPEG) when it looked.
    Call {
        req: u64,
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        jpegs: Vec<String>,
    },
    /// A successful ack that carries text back to the tool (`read_box`).
    Answer { req: u64, text: String },
}

/// One call on the workspace's shared browser. `tab` is a tab id from
/// `open` or `tabs` (`t1`); left out, it is the caller's latest open tab.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum BrowserCall {
    /// Every tab in the workspace's browser, with its owner and page.
    Tabs,
    /// Opens a new tab owned by the caller.
    Open { url: String },
    Navigate {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
        url: String,
    },
    /// Back, forward or reload.
    Go {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
        to: BrowserGo,
    },
    /// The page's accessibility tree, each element with a ref for `act`.
    Snapshot {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
    },
    Act {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
        kind: BrowserAct,
        /// The element, a ref from the latest snapshot (`e12`).
        #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        /// What to type, the key to press, the option to select, or
        /// `up`/`down` to scroll.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    Screenshot {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
        #[serde(default)]
        full_page: bool,
    },
    /// Console messages and uncaught errors since the last call.
    Console {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
    },
    Evaluate {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
        expression: String,
    },
    /// Waits until the page shows `text`, up to `timeout_ms` (10 s by default).
    WaitFor {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timeout_ms: Option<u64>,
    },
    Close {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
    },
    /// The comments, notes and drawings the person and the mates left on
    /// the tab's page.
    Marks {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
    },
    /// Leaves a comment, note or drawing on the tab's page, on an element
    /// (a snapshot ref) or at page points (CSS pixels of the document).
    Mark {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
        kind: BrowserMark,
        #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        points: Vec<[f64; 2]>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        text: String,
    },
    /// Answers a comment or note thread by its id from `marks`, resolves
    /// it, or both.
    Reply {
        id: u64,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolve: Option<bool>,
    },
}

/// What is left on a page in the shared browser.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowserMark {
    /// A thread on an element.
    Comment,
    /// A sticky note for the mates.
    Note,
    /// A pencil line.
    Stroke,
    Box,
    Circle,
    Arrow,
    /// A label typed on the page.
    Text,
    /// A frame around part of the page, for a mate to work on just that.
    Artboard,
}

impl BrowserMark {
    /// Comments and notes carry a pin number and a thread.
    pub fn threaded(self) -> bool {
        matches!(self, BrowserMark::Comment | BrowserMark::Note)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowserGo {
    Back,
    Forward,
    Reload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowserAct {
    Click,
    Hover,
    /// Replaces the field's text with `text`.
    Type,
    /// A key like `Enter`, `Tab`, `Escape`, `ArrowDown` or one character.
    Press,
    /// Picks the `<select>` option whose value or label is `text`.
    Select,
    /// Scrolls `ref` into view, or the page `up` or `down`.
    Scroll,
}

/// What a mate does to the call it is in. Places are fractions (0 to 1)
/// of the whiteboard or the shared screen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum CallAction {
    /// The whiteboard, who points where, and each shared feed's frame.
    Look,
    Note {
        at: crate::api::CallPt,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
    },
    Arrow {
        from: crate::api::CallPt,
        to: crate::api::CallPt,
    },
    Point {
        on: crate::api::CallSurface,
        at: crate::api::CallPt,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

/// What a [`ChannelFrame::Recall`] searches, in the mate's project. Each
/// takes in the one before it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecallScope {
    /// The mate's own memory, and its own sessions in the project.
    Mine,
    /// And the project's memory.
    Project,
    /// And the memory of the other mates in the project's roster, and
    /// every session in the project.
    #[default]
    Team,
}

/// How a call whose input streamed ended (`ChannelFrame::StepInput`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepInputEnd {
    /// Its result came back without an error.
    Done,
    /// Its result was an error, or the turn stopped before it.
    Failed,
}

/// The artifact version a publish made, or the latest one when the file
/// had not changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactAck {
    pub id: String,
    pub version: u32,
    pub title: String,
}

/// What one turn's model requests read and wrote, in tokens.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnTokens {
    /// Input read fresh: neither from the prompt cache nor written to it.
    #[serde(default)]
    pub input: u64,
    /// Input read from the prompt cache.
    #[serde(default)]
    pub cache_read: u64,
    /// Input written to the prompt cache: fresh too, and Claude bills it
    /// above plain input.
    #[serde(default)]
    pub cache_write: u64,
    #[serde(default)]
    pub output: u64,
}

impl TurnTokens {
    /// Input that didn't come from the cache.
    pub fn fresh(&self) -> u64 {
        self.input + self.cache_write
    }
}

/// How a compaction ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompactionEnd {
    Done,
    Failed,
}

/// A command the mate's agent runs in the background, which outlived the
/// turn that started it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackgroundCommand {
    /// The agent's own id for it: Claude Code's task id, Codex's item id.
    pub id: String,
    /// The command line, as the agent ran it.
    pub command: String,
    /// When it started (Unix ms).
    pub started_at: i64,
}

/// Channel event meta. Claude Code only accepts string values and keys made
/// of letters, digits and underscores.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EventMeta {
    pub mate_id: String,
    pub msg_id: String,
    pub kind: EventKind,
    pub sender: String,
    /// Set when one message went to several mates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// Human-readable list of every recipient, e.g. `#1 research, #2 code`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipients: Option<String>,
    /// For a handoff: the mate that sent it, e.g. `#1 pm`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// The run (one chain of handoffs) the message belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// The epoch of the claim the message hands over (#561), as a string
    /// like every meta value. The worker sends it back with its tool calls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EventKind {
    Chat,
    Routine,
    /// Sent by `ttyld` itself: the stalled nudge or the closing turn.
    System,
    /// Work handed over by another mate.
    Handoff,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Behavior {
    Allow,
    Deny,
    /// Allow, and remember this tool for the mate so future asks skip the card.
    Always,
}

/// Tells an absent field (`None`) from an explicit null (`Some(None)`).
pub(crate) fn some_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    serde::Deserialize::deserialize(d).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn channel_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "set_status", "req": 3, "state": "working", "note": "reading 4 files"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::SetStatus {
                req: 3,
                state: ChannelState::Working,
                note: Some("reading 4 files".into()),
                emoji: None,
            }
        );
        let f: ChannelFrame =
            serde_json::from_value(json!({"type": "reply", "req": 1, "text": "hi"})).unwrap();
        assert!(matches!(
            f,
            ChannelFrame::Reply {
                msg_id: None,
                speak: None,
                ..
            }
        ));
        let f: ChannelFrame =
            serde_json::from_value(json!({"type": "notify", "req": 2, "body": "deploy is live"}))
                .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Notify {
                req: 2,
                title: None,
                body: "deploy is live".into()
            }
        );
        let f: ChannelFrame = serde_json::from_value(json!({ "type": "crew", "req": 4 })).unwrap();
        assert_eq!(f, ChannelFrame::Crew { req: 4 });
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "recall", "req": 5, "query": "stripe refunds"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Recall {
                req: 5,
                query: "stripe refunds".into(),
                scope: RecallScope::Team,
            }
        );
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "recall", "req": 6, "query": "x", "scope": "mine"
        }))
        .unwrap();
        assert!(matches!(
            f,
            ChannelFrame::Recall {
                scope: RecallScope::Mine,
                ..
            }
        ));
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "consult", "req": 7, "mate": "research", "question": "how do refunds reach us?"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Consult {
                req: 7,
                mate: "research".into(),
                question: "how do refunds reach us?".into(),
            }
        );
    }

    #[test]
    fn handoff_and_merge_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "handoff", "req": 4, "to": "eng", "task": "fix LIN-12"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Handoff {
                req: 4,
                to: "eng".into(),
                task: "fix LIN-12".into(),
                context: None,
                needs: vec![],
                epoch: None,
                cwd: None,
                keep: false,
            }
        );
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "next", "req": 6
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Next {
                req: 6,
                epoch: None
            }
        );
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "feed", "req": 7, "why": true
        }))
        .unwrap();
        assert_eq!(f, ChannelFrame::Feed { req: 7, why: true });
        let f: ChannelFrame = serde_json::from_value(json!({ "type": "feed", "req": 8 })).unwrap();
        assert_eq!(f, ChannelFrame::Feed { req: 8, why: false });
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "request_merge", "req": 5, "pr": "o/r#3", "summary": "ok"
        }))
        .unwrap();
        assert!(matches!(f, ChannelFrame::RequestMerge { req: 5, .. }));
        let m = EventMeta {
            mate_id: "c1".into(),
            msg_id: "m1".into(),
            kind: EventKind::Handoff,
            sender: "mate".into(),
            group: None,
            recipients: None,
            from: Some("#1 pm".into()),
            run: Some("r1".into()),
            epoch: None,
        };
        assert_eq!(
            serde_json::to_value(&m).unwrap(),
            json!({"mate_id": "c1", "msg_id": "m1", "kind": "handoff", "sender": "mate",
                   "from": "#1 pm", "run": "r1"})
        );
    }

    #[test]
    fn preview_frames_match_wire_format() {
        use crate::api::{ConsoleKind, ConsoleLevel, PreviewAnswer, Rendered, Theme};
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "preview", "req": 7, "name": "a.html", "data_b64": "PHA+"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Preview {
                req: 7,
                name: "a.html".into(),
                data_b64: "PHA+".into(),
                theme: Theme::Light,
            }
        );
        let answer: PreviewAnswer = serde_json::from_value(json!({
            "png_b64": "iVBO", "width": 800, "height": 300, "content_height": 300,
            "clipped": false, "timed_out": false, "ms": 1200,
            "console": [{"kind": "exception", "level": "error", "message": "boom", "line": 3, "diagnose": true}]
        }))
        .unwrap();
        let PreviewAnswer::Rendered(Rendered { console, .. }) = &answer else {
            panic!("{answer:?}")
        };
        assert_eq!(console[0].kind, ConsoleKind::Exception);
        assert_eq!(console[0].level, ConsoleLevel::Error);
        assert_eq!((console[0].line, console[0].diagnose), (Some(3), true));
        let v = serde_json::to_value(DaemonFrame::Preview { req: 7, answer }).unwrap();
        assert_eq!(v["type"], "preview");
        assert_eq!(v["answer"]["console"][0]["diagnose"], true);
        assert_eq!(
            serde_json::to_value(PreviewAnswer::Unavailable {
                unavailable: "no helper".into()
            })
            .unwrap(),
            json!({"unavailable": "no helper"})
        );
    }

    #[test]
    fn daemon_frames_match_wire_format() {
        let f = DaemonFrame::Event {
            attachments: vec![],
            content: "hello".into(),
            meta: EventMeta {
                mate_id: "c1".into(),
                msg_id: "m1".into(),
                kind: EventKind::Chat,
                sender: "owner".into(),
                group: None,
                recipients: None,
                from: None,
                run: None,
                epoch: None,
            },
        };
        assert_eq!(
            serde_json::to_value(&f).unwrap(),
            json!({
                "type": "event",
                "content": "hello",
                "meta": {"mate_id": "c1", "msg_id": "m1", "kind": "chat", "sender": "owner"}
            })
        );
        let v = DaemonFrame::PermissionVerdict {
            request_id: "abcde".into(),
            behavior: Behavior::Deny,
        };
        assert_eq!(
            serde_json::to_value(&v).unwrap(),
            json!({"type": "permission_verdict", "request_id": "abcde", "behavior": "deny"})
        );
        assert_eq!(
            serde_json::to_value(DaemonFrame::Stop {
                keep_background: false
            })
            .unwrap(),
            json!({"type": "stop"})
        );
        assert_eq!(
            serde_json::to_value(DaemonFrame::Stop {
                keep_background: true
            })
            .unwrap(),
            json!({"type": "stop", "keep_background": true})
        );
        // An older ttyld's stop stops them.
        assert!(matches!(
            serde_json::from_value(json!({"type": "stop"})).unwrap(),
            DaemonFrame::Stop {
                keep_background: false
            }
        ));
        assert_eq!(
            serde_json::to_value(DaemonFrame::SendNow {
                msg_id: "m2".into()
            })
            .unwrap(),
            json!({"type": "send_now", "msg_id": "m2"})
        );
        assert_eq!(
            serde_json::to_value(DaemonFrame::Steer {
                msg_id: "m3".into()
            })
            .unwrap(),
            json!({"type": "steer", "msg_id": "m3"})
        );
        let f: ChannelFrame =
            serde_json::from_value(json!({"type": "queue", "req": 7, "waiting": ["m2", "m3"]}))
                .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Queue {
                req: 7,
                waiting: vec!["m2".into(), "m3".into()],
                dropped: vec![]
            }
        );
    }

    #[test]
    fn artifact_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "artifact", "req": 9, "path": "/w/meal-plan.md", "data_b64": "aGk="
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Artifact {
                req: 9,
                path: "/w/meal-plan.md".into(),
                title: None,
                data_b64: "aGk=".into()
            }
        );
        let published = DaemonFrame::Ack {
            req: 9,
            ok: true,
            error: None,
            artifact: Some(ArtifactAck {
                id: "a1".into(),
                version: 2,
                title: "Meal plan".into(),
            }),
        };
        assert_eq!(
            serde_json::to_value(&published).unwrap(),
            json!({"type": "ack", "req": 9, "ok": true,
                   "artifact": {"id": "a1", "version": 2, "title": "Meal plan"}})
        );
        let plain = DaemonFrame::Ack {
            req: 1,
            ok: false,
            error: Some("no".into()),
            artifact: None,
        };
        assert_eq!(
            serde_json::to_value(&plain).unwrap(),
            json!({"type": "ack", "req": 1, "ok": false, "error": "no"})
        );
    }

    #[test]
    fn activity_frames_tell_a_cleared_draft_from_an_unchanged_one() {
        let parse = |v| serde_json::from_value::<ChannelFrame>(v).unwrap();
        let ChannelFrame::Activity { draft, done, .. } =
            parse(json!({"type": "activity", "req": 1, "turn": "m1"}))
        else {
            panic!("not an activity frame")
        };
        assert_eq!(draft, None);
        assert!(!done);
        let ChannelFrame::Activity { draft, .. } =
            parse(json!({"type": "activity", "req": 2, "turn": "m1", "draft": null}))
        else {
            panic!("not an activity frame")
        };
        assert_eq!(draft, Some(None));
        let ChannelFrame::Activity { draft, entries, .. } = parse(json!({
            "type": "activity", "req": 3, "turn": "m1",
            "entries": [{"kind": "thinking", "text": "hmm", "at": 1}],
            "draft": {"kind": "text", "text": "Hel"}
        })) else {
            panic!("not an activity frame")
        };
        assert_eq!(entries[0].kind, crate::api::SubagentEntryKind::Thinking);
        assert_eq!(draft.unwrap().unwrap().text, "Hel");
    }

    #[test]
    fn activity_frames_carry_a_plan_only_when_it_changed() {
        let parse = |v| serde_json::from_value::<ChannelFrame>(v).unwrap();
        let ChannelFrame::Activity { plan, .. } =
            parse(json!({"type": "activity", "req": 1, "turn": "m1"}))
        else {
            panic!("not an activity frame")
        };
        assert_eq!(plan, None);
        let ChannelFrame::Activity { plan, .. } = parse(json!({
            "type": "activity", "req": 2, "turn": "m1",
            "plan": [{"text": "Fix the parser", "state": "done"}]
        })) else {
            panic!("not an activity frame")
        };
        assert_eq!(
            plan,
            Some(vec![crate::api::PlanItem::new(
                "Fix the parser",
                crate::api::PlanState::Done
            )])
        );
    }

    #[test]
    fn step_output_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "step_output", "req": 7, "id": "toolu_1", "chunk": "ok\n"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::StepOutput {
                req: 7,
                id: "toolu_1".into(),
                chunk: "ok\n".into()
            }
        );
    }

    #[test]
    fn step_input_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "step_input", "req": 3, "id": "toolu_1", "tool": "Write",
            "path": "/a/plan.md", "field": "content", "append": "# Pl"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::StepInput {
                req: 3,
                id: "toolu_1".into(),
                tool: "Write".into(),
                path: Some("/a/plan.md".into()),
                field: "content".into(),
                append: "# Pl".into(),
                end: None,
            }
        );
        // The end of a call carries no text.
        let end: ChannelFrame = serde_json::from_value(json!({
            "type": "step_input", "req": 4, "id": "toolu_1", "tool": "Write",
            "field": "", "append": "", "end": "failed"
        }))
        .unwrap();
        assert!(matches!(
            end,
            ChannelFrame::StepInput {
                end: Some(StepInputEnd::Failed),
                ..
            }
        ));
    }

    #[test]
    fn a_step_status_this_build_doesnt_know_keeps_the_frame() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "activity", "req": 1, "turn": "m1",
            "entries": [{"kind": "tool", "text": "Bash ls", "at": 1, "id": "t1", "status": "cancelled"}],
            "updates": [{"id": "t0", "status": "paused"}],
            "done": true
        }))
        .unwrap();
        let ChannelFrame::Activity {
            entries,
            updates,
            done,
            ..
        } = f
        else {
            panic!("not an activity frame")
        };
        assert_eq!(entries[0].status, Some(crate::api::StepStatus::Unknown));
        assert_eq!(updates[0].status, Some(crate::api::StepStatus::Unknown));
        assert!(done);
    }

    #[test]
    fn model_applied_carries_the_model_id() {
        let f: ChannelFrame = serde_json::from_value(
            json!({ "type": "model_applied", "req": 7, "model": "claude-opus-5-5" }),
        )
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::ModelApplied {
                req: 7,
                model: Some("claude-opus-5-5".into())
            }
        );
    }

    #[test]
    fn mode_applied_names_the_mode_or_none() {
        use crate::api::PermissionMode;
        let f: ChannelFrame = serde_json::from_value(
            json!({ "type": "mode_applied", "req": 5, "mode": "accept_edits" }),
        )
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::ModeApplied {
                req: 5,
                mode: Some(PermissionMode::AcceptEdits)
            }
        );
        let f: ChannelFrame =
            serde_json::from_value(json!({ "type": "mode_applied", "req": 6, "mode": null }))
                .unwrap();
        assert_eq!(f, ChannelFrame::ModeApplied { req: 6, mode: None });
    }

    #[test]
    fn native_id_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "native_id", "req": 4, "agent": "codex", "id": "th_1"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::NativeId {
                req: 4,
                agent: "codex".into(),
                id: "th_1".into()
            }
        );
    }

    #[test]
    fn turn_usage_and_compact_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "turn_usage", "req": 3, "input": 120, "cache_read": 180000,
            "cache_write": 900, "output": 400, "context": 181420,
            "cache_ttl_ms": 3600000, "compaction": "done"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::TurnUsage {
                req: 3,
                tokens: TurnTokens {
                    input: 120,
                    cache_read: 180_000,
                    cache_write: 900,
                    output: 400,
                },
                context: Some(181_420),
                cache_ttl_ms: Some(3_600_000),
                compaction: Some(CompactionEnd::Done),
                cost_usd: None,
            }
        );
        // What an agent doesn't say is left out.
        let f: ChannelFrame =
            serde_json::from_value(json!({"type": "turn_usage", "req": 4, "input": 5})).unwrap();
        let ChannelFrame::TurnUsage {
            tokens,
            context,
            cache_ttl_ms,
            compaction,
            ..
        } = f
        else {
            panic!("not a turn_usage frame")
        };
        assert_eq!((tokens.fresh(), tokens.cache_read), (5, 0));
        assert_eq!((context, cache_ttl_ms, compaction), (None, None, None));
        assert_eq!(
            serde_json::to_value(DaemonFrame::Compact).unwrap(),
            json!({"type": "compact"})
        );
    }

    #[test]
    fn background_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "background", "req": 5,
            "running": [{"id": "b1", "command": "npm test", "started_at": 1000}]
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Background {
                req: 5,
                running: vec![BackgroundCommand {
                    id: "b1".into(),
                    command: "npm test".into(),
                    started_at: 1000
                }],
                answered: vec![]
            }
        );
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "background", "req": 6, "running": [], "answered": ["bg_1"]
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Background {
                req: 6,
                running: vec![],
                answered: vec!["bg_1".into()]
            }
        );
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "background_done", "req": 7, "msg_id": "bg_1", "id": "b1",
            "text": "Background command `npm test` exited with code 0."
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::BackgroundDone {
                req: 7,
                msg_id: "bg_1".into(),
                id: "b1".into(),
                text: "Background command `npm test` exited with code 0.".into()
            }
        );
    }

    #[test]
    fn subagent_frames() {
        use crate::api::{SubagentEntryKind, SubagentStatus};
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "subagent", "req": 3, "id": "t1", "status": "running",
            "description": "Find callers", "tokens": 50,
            "entries": [{"kind": "tool", "text": "Grep x", "at": 9}]
        }))
        .unwrap();
        let ChannelFrame::Subagent { req, update } = f else {
            panic!("not an agent frame")
        };
        assert_eq!(req, 3);
        assert_eq!(update.id, "t1");
        assert_eq!(update.status, Some(SubagentStatus::Running));
        assert_eq!(update.tokens, Some(50));
        assert_eq!(update.entries[0].kind, SubagentEntryKind::Tool);
        assert_eq!(
            serde_json::to_value(DaemonFrame::StopSubagent {
                task_id: "t1".into()
            })
            .unwrap(),
            json!({"type": "stop_subagent", "task_id": "t1"})
        );
    }

    #[test]
    fn browser_frames() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "browser", "req": 4,
            "call": {"action": "act", "tab": "t2", "kind": "type", "ref": "e7", "text": "hi"}
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Browser {
                req: 4,
                call: BrowserCall::Act {
                    tab: Some("t2".into()),
                    kind: BrowserAct::Type,
                    target: Some("e7".into()),
                    text: Some("hi".into()),
                },
            }
        );
        let f: ChannelFrame = serde_json::from_value(
            json!({"type": "browser", "req": 5, "call": {"action": "tabs"}}),
        )
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Browser {
                req: 5,
                call: BrowserCall::Tabs
            }
        );
        assert_eq!(
            serde_json::to_value(DaemonFrame::Browser {
                req: 4,
                text: "ok".into(),
                png_b64: None
            })
            .unwrap(),
            json!({"type": "browser", "req": 4, "text": "ok"})
        );
    }

    #[test]
    fn call_frames() {
        use crate::api::{CallPt, CallSurface};
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "call", "req": 6,
            "call": {"action": "point", "on": "screen", "at": {"x": 0.5, "y": 0.25}, "label": "line 214"}
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Call {
                req: 6,
                call: CallAction::Point {
                    on: CallSurface::Screen,
                    at: CallPt { x: 0.5, y: 0.25 },
                    label: Some("line 214".into()),
                },
            }
        );
        assert_eq!(
            serde_json::to_value(DaemonFrame::Call {
                req: 6,
                text: "ok".into(),
                jpegs: vec![]
            })
            .unwrap(),
            json!({"type": "call", "req": 6, "text": "ok"})
        );
    }
}
