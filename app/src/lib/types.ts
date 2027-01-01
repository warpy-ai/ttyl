// Mirrors crates/ttyl-api/src/api.rs.

import type { RouterChatLine } from './routerChat.ts'

/** `unreachable`: a hub's peer mate whose host is offline (docs/HOSTS.md). */
export type Status = 'running' | 'waiting' | 'ask' | 'stalled' | 'error' | 'unreachable'
export type Behavior = 'allow' | 'deny'
export type Role = 'user' | 'mate' | 'system'

export interface WindowState {
  x: number
  y: number
  width: number
  height: number
  open: boolean
  expanded?: boolean
}

/** `MateView.steer`: `by` is `owner` or `captain`, empty while nobody steered it. */
export interface Steer {
  by: '' | 'owner' | 'captain'
  at: number
  /** Set by any owner change of model, effort or mode; the Captain leaves a pinned mate alone. */
  pinned: boolean
}

export interface MateView {
  id: string
  number: number
  name: string | null
  profile: string
  slot: number
  status: Status
  status_note: string | null
  /** The mate's own badge emoji from `set_status`; never set for `error`. */
  status_emoji?: string | null
  suggested_name: string | null
  unread: number
  window: WindowState | null
  /** The workspace it belongs to, from 1; older ttyld builds leave it out. */
  workspace?: number
  /** `opus`, `sonnet`, `haiku` or a model id; null uses the profile's. */
  model?: string | null
  /**
   * Its queued messages are waiting on this model or this login: the agent
   * turned the model down, or the provider is signed out. The turn in flight
   * finishes; the next one goes once a model it can use is picked or the
   * provider comes back. Older ttyld builds leave it out.
   */
  model_access_held?: boolean
  /** Its agent is signed out: the command that signs in, run by a terminal of kind `login` (components/SignIn.tsx). */
  sign_in?: string
  /** `low` to `max`; null or absent uses the model's default. */
  effort?: string | null
  /** What it may do without asking. Older ttyld builds leave it out (ask). */
  permission_mode?: PermissionMode
  /** Who last set its model, effort or mode, and whether the Captain may change them (docs/CREW-STEERING.md). */
  steer?: Steer
  /** The mode its agent really runs in, when that isn't the chosen one (no Auto of its own, say). Older ttyld builds leave it out. */
  mode_applied?: PermissionMode | null
  /** The model id its session reported running (`claude-opus-5-5`). Older ttyld builds leave it out. */
  model_running?: string | null
  created_at: number
  status_since: number
  /** The tool call its session runs, from its worker's beats (the first comes a minute in). Older ttyld builds leave it out. */
  busy?: BusyView
  /** Its last sign of life (Unix ms) as of this view; its running turn's own times may be newer. Older ttyld builds leave it out. */
  last_activity_at?: number
  /** Your messages it hasn't started on yet, oldest first. Older ttyld builds leave it out. */
  queued?: QueuedMessage[]
  /** Slash commands its session can run, without the slash. */
  commands?: string[]
  /** For a helper: the mate that started it. Helpers live in their
   * parent's box, not in the workspace row. */
  parent?: string
  /** It is its `parent` on another task (Tasks per mate), not a helper it started. */
  second_worker?: boolean
  /** For a helper: the Claude Code agent it runs as, e.g. `huddle:reviewer`. */
  agent_type?: string
  /** Its inbox group (ttyld works it out; lib/inbox.ts mirrors it). */
  attention?: Attention
  /** Put off (Mod+L) until this Unix ms; 0 until it next replies, asks or fails. */
  later_until?: number
  /** Back from Later and not looked at yet. */
  back?: boolean
  /** First line of its latest reply, for its inbox row. */
  last_reply?: string
  /** Since when it has been settled (Unix ms). */
  settled_since?: number
  /** One of its helpers waiting on you, e.g. `#11 tests: wants to use Bash`. */
  helper_ask?: string
  /** Idle long enough that its session was stopped; its next message starts it again. */
  asleep?: boolean
  /** Pull requests it linked, with their state on GitHub. When the last
   * one merges and it's idle, ttyld settles it. */
  prs?: PrLink[]
  /** The branch it last cut across its repositories (`start_branch`, `/branch`). */
  branch?: string
  /** Its current session (`GET /v1/mates/{id}/sessions`). */
  session?: string
  /** The peer it runs on, on a hub (docs/HOSTS.md); absent for this ttyld's own. */
  host?: string
  /** A global mate can be invited into any workspace's roster
   * (`POST /v1/workspaces/{n}/roster`) and works there in that workspace's session. */
  global?: boolean
  /** The workspaces it is invited into, besides its own. */
  invited?: number[]
  /** What it covers, for the router: the owner's line, else a team mate's role blurb. */
  role?: string | null
}

/** The tool call a mate's session runs (`MateView.busy`). */
export interface BusyView {
  /** What it runs, as a tool step's line: `Bash cargo build`. */
  tool: string
  /** Unix ms: when the call started. */
  since: number
  /** The latest beat found its processes using CPU. */
  active: boolean
}

export interface PrLink {
  /** `owner/name`. */
  repo: string
  number: number
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  title?: string
}

/** Inbox groups, like t3code's sidebar. */
export type Attention = 'needs_you' | 'working' | 'later' | 'settled'

/** `PATCH /v1/mates/:id {later}`. */
export type LaterReq = { until: number } | 'changes' | 'off'

/** A message waiting behind a mate's running turn. */
export interface QueuedMessage {
  id: string
  text: string
  created_at: number
  /** Held until then (Unix ms): sent with "send when limits reset". */
  hold_until?: number
}

export interface FileRef {
  id: string
  name: string
  size: number
}

/** What an artifact holds, from its file's extension. */
export type ArtifactKind = 'doc' | 'code' | 'table' | 'image' | 'page' | 'diagram'

/** The artifact version a message announced (`GET /v1/artifacts/{id}/v/{version}/raw`). */
export interface ArtifactRef {
  id: string
  title: string
  kind: ArtifactKind
  version: number
}

/** A file a mate published to look at again (`GET /v1/artifacts/{id}`). */
export interface ArtifactView {
  id: string
  mate_id: string
  workspace_id: number
  title: string
  kind: ArtifactKind
  /** The file it was published from, e.g. `meal-plan.md`. */
  name: string
  /** The newest version's number. */
  latest: number
  created_at: number
  updated_at: number
  /** Versions kept, oldest first; old ones are pruned (never the first), so numbers can skip. */
  versions: { n: number; size: number; created_at: number; author?: ArtifactAuthor }[]
  /** What its page may do through the frame's bridge; empty until the owner allows something. */
  grants: ArtifactGrant[]
}

/** Who wrote an artifact version or a comment: the mate, or you (`POST .../edit`). Absent means the mate. */
export type ArtifactAuthor = 'mate' | 'owner'

/** A comment on one line of a doc version (`GET /v1/artifacts/{id}/comments`, docs/ARTIFACTS-PHASE-3.md, C6). */
export interface ArtifactComment {
  id: string
  artifact_id: string
  version: number
  /** From 1, in `version`'s text. */
  line: number
  body: string
  author: ArtifactAuthor
  created_at: number
  /** Once the mate was told: comments within 30 s of the first go out together. */
  sent_at?: number
  /** The mate's version that changed the line, which resolves it. */
  resolved_by?: number
}

/** What a page may do through its frame's bridge (docs/ARTIFACTS-PHASE-3.md, C8): message its mate, or remember state. */
export type ArtifactGrant = 'message' | 'state'

/** What changed between two versions of a text artifact (`GET /v1/artifacts/{id}/changes?from=&to=`). */
export interface ArtifactChanges {
  from: number
  to: number
  /** A unified diff, its files named `a/v<from>` and `b/v<to>`. Empty when the two are the same. */
  diff: string
}

/** How the owner rated a mate's reply. */
export type Rating = 'up' | 'down'

export interface MessageView {
  /** On a mate's reply: how you rated it, from any of your devices. */
  rating?: Rating
  /** What you attached to it. */
  attachments?: Attachment[]
  id: string
  mate_id: string
  role: Role
  text: string
  group: string | null
  recipients: string | null
  reply_to: string | null
  options?: string[]
  file: FileRef | null
  created_at: number
  /** Set on a prompt a routine sent: the routine's id. */
  routine?: string
  /** A mate's own spoken version of its reply. */
  speak?: string
  /** Work another mate handed over: who sent it, e.g. `#1 pm`. */
  from?: string
  /** The run (chain of handoffs) it belongs to. */
  run?: string
  /** A web search the mate ran; the message updates when results land. */
  search?: SearchView
  /** An artifact version the mate published; the text is its title. Gone once deleted. */
  artifact?: ArtifactRef
  /** The session it was said in: the box draws a divider where this changes. */
  session?: string
  /** Its place in the mate's box. It grows when the mate moves into the
   *  session it waited in, and the box moves it there. */
  seq?: number
  /** Part of a session's wrap-up: ttyld's prompt (a `user` message, shown as "Wrapping up …") or the mate's answer. */
  wrap_up?: boolean
  /** On ttyld's prompt for a consolidation pass: the pass as it stands. The message comes again when it changes. */
  memory_pass?: MemoryPassView
  /** On an owner chat message: how it found this mate. */
  route?: RouteView
  /** You took it back after the mate's turn took it: the turn stopped, and the box shows it withdrawn. */
  withdrawn?: boolean
  /** Not from ttyld: a talk the box draws inline as a note (R4, lib/talks.ts). */
  talk?: TalkView
}

/** Where a consolidation pass of a project's memory stands (docs/PROJECTS-PHASE-3.md, 3.6). */
export type MemoryPassState = 'running' | 'proposed' | 'accepted' | 'rejected' | 'empty' | 'skipped'

/** One subject file a pass changes, with a unified diff of the change. */
export interface MemoryChange {
  /** Its name in the project's `memory/`. */
  file: string
  kind: 'added' | 'changed' | 'dropped'
  diff: string
}

/** A project's lead merges subjects that say the same thing and proposes dropping unused ones; nothing changes until you accept. */
export interface MemoryPassView {
  id: string
  workspace: number
  /** The lead that ran it, whose box shows it. */
  mate_id: string
  state: MemoryPassState
  /** Empty until the turn ends. */
  changes?: MemoryChange[]
  created_at: number
  resolved_at?: number
}

/**
 * Where a session stands: the mate works in its `active` one; `/clear` sets it aside as `waiting`.
 * A `backlog` one came in from another agent and has no mate until one picks it up.
 */
export type SessionState = 'active' | 'waiting' | 'done' | 'archived' | 'backlog'

/** A memory folder on the Mac ttyld runs on (`GET /v1/mates/{id}/memory`, `GET /v1/workspaces/{n}/memory`). */
export interface MemoryFolder {
  path: string
}

/** One piece of a mate's work, saved to come back to (`GET /v1/mates/{id}/sessions`). */
export interface SessionView {
  id: string
  /** The owner's first message in it, cut at 60 characters; "New session" until then. */
  title: string
  state: SessionState
  /** The agent it ran on: `claude`, `codex`, or another agent's id. */
  agent: string
  /** Null while it is in the backlog. */
  mate_id: string | null
  run_id: string | null
  updated_at: number
  last_message: string | null
  /** What it did, in one line, from its last wrap-up; absent until then. */
  outcome?: string | null
  /** The workspace it belongs to, from 1: where its mate runs while it is current. Older ttyld builds leave it out. */
  workspace?: number
  /** Where an import brought it in from; null for ttyl's own. Older ttyld builds leave it out. */
  imported?: ImportedFrom | null
}

/** An imported session's life outside ttyl. */
export interface ImportedFrom {
  /** The agent it ran on. */
  agent: string
  /** The folder it ran in, where it resumes. */
  folder: string
  /** Its last turn there, Unix ms. */
  last_active: number
  /** The folder no longer exists, so it never resumes natively. */
  gone: boolean
  /** Its history was read: there is text to replay. Older ttyld builds leave it out. */
  kept?: boolean
  /** No mate has carried the conversation on yet. Older ttyld builds leave it out. */
  untouched?: boolean
  /**
   * Whether a pickup could carry the agent's own conversation on. An
   * outlook, not a promise: the pickup still decides (#1080). Older ttyld
   * builds leave it out, and then only `gone` is known.
   */
  resume?: ResumeOutlook
}

/** How an imported session would come back: natively, or replayed as history. */
export type ResumeOutlook = { kind: 'native' } | { kind: 'history'; why: ResumeHistoryReason }

export type ResumeHistoryReason = 'folder_gone' | 'history_pending' | 'carried_on'

export interface SearchSource {
  title: string
  url: string
}

/** One web search by a mate. Titles and URLs come from the web: plain text. */
export interface SearchView {
  query: string
  status: 'searching' | 'done'
  sources: SearchSource[]
}

export interface ApprovalView {
  id: string
  mate_id: string
  tool_name: string
  description: string
  input_preview: string
  created_at: number
}

export interface Targets {
  all?: boolean
  ids?: string[]
  names?: string[]
}

export interface SendMessage {
  targets: Targets
  text: string
  new_name?: string | null
  /** The workspace a new mate starts in. */
  new_workspace?: number | null
  /** The model a new mate runs on. */
  new_model?: string | null
  /** Files, folders and images, by full path on this Mac. */
  attachments?: { path: string }[]
  /** A mate mid-turn takes it in as it works, instead of after (⌥⏎). */
  steer?: boolean
  /** With a plan limit hit, hold it until the limit resets. */
  at_reset?: boolean
  /** How the targets were picked; ttyld stores it on each route. */
  via?: Via
  /** With no targets: route it in this project, where ttyld finds its mate. */
  route?: number
  /** With no targets: put it in this project's backlog, for whichever mate picks it up. */
  backlog?: number
  /** The tone of the call it is sent in; each mate's agent reads it, your message keeps only your words. */
  tone?: Tone
}

/** A call's tone for what you send in it (lib/call.ts). */
export type Tone = 'unhinged'

/** The fixed rule that addressed a message (docs/PROJECTS-PHASE-4.md). */
export type Via = 'mention' | 'leading' | 'sticky' | 'box' | 'new'

/**
 * How a message found its mate: a `Via`, or a rule ttyld ran. `last_used` and `lead`: the router couldn't decide, so it
 * went to the mate you messaged last, else the lead.
 */
export type RouteRule = Via | 'only_mate' | 'router' | 'lead' | 'last_used' | 'owner' | 'unknown' | 'handoff' | 'import'

/** Where a route sent its message (docs/PROJECTS-PHASE-4.md, "The data shape"). */
export type RouteDecision =
  | { continue: { mate_id: string } }
  | { switch_back: { mate_id: string; session_id: string } }
  | { clear: { mate_id: string; title: string | null } }
  /** A new mate, waiting for you; `mate_id` once you started it (4.6). */
  | { propose: { name: string; role: string; mate_id?: string } }
  /** A session from the project's backlog the mate picks up; the message waits after its history (5.6). */
  | { pick_up: { mate_id: string; session_id: string } }

/** Where a route stands (docs/PROJECTS-PHASE-4.md, "Undo and reassign"). */
/** `asking`: the router couldn't decide, and the message waits for you to pick its mate. */
export type RouteState = 'deciding' | 'delivered' | 'proposed' | 'undone' | 'reassigned' | 'asking'

export interface RouteView {
  rule: RouteRule
  id?: string
  state?: RouteState
  /** The project it was routed in. */
  workspace?: number
  /** Absent while deciding. */
  decision?: RouteDecision
  /** Why the router couldn't decide, on a `last_used` or `lead` route: `timeout`, `no such mate`, …. */
  why?: string
  /** The session the message went into, after a switch back, a clear or a pickup. */
  session_title?: string
  /** On a pickup: the agent its backlog session ran on, outside ttyl (`codex`). */
  picked_up_from?: string
  /** On a reassign's route: the mate you took it from (absent when the router hadn't picked one). */
  reassigned_from?: string
  /** On a reassigned route: the mate you sent it to. */
  reassigned_to?: string
  /** On a mate's handoff that waits as a proposal: that mate. */
  from?: string
  /** On a proposed route: what the new mate gets, your message or the handoff's task. */
  text?: string
}

/** One message you sent to a project and where it went (`GET /v1/workspaces/{n}/routes`), newest first. */
export interface RouteLogEntry {
  route: RouteView
  /** What you sent; empty for an import's offer. */
  sent: string
  created_at: number
  /** When it was delivered, undone, reassigned or accepted. */
  resolved_at?: number
  /** How long the router's call took, when one ran. */
  call_ms?: number
  /** The agent and model whose call decided it. */
  agent?: string
  model?: string
  /** The message it delivered. */
  msg_id?: string
}

/** `POST /v1/routes/{id}/undo`: the route, now `undone`, and what you sent, for the input bar. */
export interface UndoneRoute {
  route: RouteView
  text: string
  attachments?: Attachment[]
}

/** What the router runs on; `model` as a mate's model names it, `null` for the agent's default. */
export interface RouterPick {
  agent: string
  model: string | null
}

/** Where a prototype lies on the board, and the size its page is drawn at, in CSS pixels. */
export interface Place {
  x: number
  y: number
  w: number
  h: number
}

export type PrototypeState = 'waiting' | 'thinking' | 'writing' | 'checking' | 'fixing' | 'done' | 'failed' | 'stopped'

/** One model drawing or changing a prototype. */
export interface PrototypeRun {
  id: string
  /** In a mate's terms: `opus`, `codex/gpt-5.5`, `cursor`. */
  model: string
  prompt: string
  /** The version it started from; absent when it draws from nothing. */
  base?: number
  state: PrototypeState
  error?: string
  /** The version it made. */
  version?: number
  created_at: number
  ended_at?: number
}

/** A page on a project's Prototypes board (`GET /v1/prototypes`). */
export interface PrototypeView extends Place {
  id: string
  workspace_id: number
  title: string
  /** Its versions; absent until the first is drawn. An empty `mate_id` is a page drawn on the board. */
  artifact?: ArtifactView
  /** Oldest first; the last may still be going. */
  runs: PrototypeRun[]
  /** What the run going now has written, in the list only. */
  draft?: string
  created_at: number
}

/** `GET /v1/router`. */
export interface RouterView {
  /** `null` is Auto. */
  pick: RouterPick | null
  /** What Auto picks now; `null` leaves it to each project's lead's agent. */
  auto: RouterPick | null
  /** Each agent's median quick-call time, in ms. */
  answer_ms: Record<string, number>
  /** "Ask me which mate": an undecided message waits for you instead of going to the lead. */
  ask?: boolean
}

/** Claude plan usage, as Claude Code reported it to the mates' sessions. */
export interface UsageView {
  windows: UsageWindow[]
  /** When a limit is hit: when work can go again (Unix ms). */
  limited_until?: number
}

export interface UsageWindow {
  /** `five_hour`, `seven_day`, `seven_day_opus`, … */
  kind: string
  status: 'allowed' | 'warning' | 'limited'
  /** Percent used, 0 to 100. */
  used?: number
  resets_at?: number
  updated_at: number
}

/** A file, folder or image sent with a message. */
export interface Attachment {
  name: string
  path: string
  kind: 'image' | 'file' | 'folder'
  /** Bytes; 0 for a folder. */
  size: number
}

export interface SendResult {
  group: string | null
  deliveries: { mate_id: string; msg_id: string }[]
  created: string[]
  /** A routed message waiting for the router; a `route` event says where it went. */
  route?: RouteView
}

export interface RoutineView {
  id: string
  /** The mate it runs in, started in `profile` when it isn't open. */
  mate: string
  profile: string
  /** The workspace that mate is in. */
  workspace: number
  /** Five-field cron in local time, or `@daily` and friends. */
  schedule: string
  prompt: string
  enabled: boolean
  created_at: number
  next_run_at: number | null
  last_run_at: number | null
  last_result: string | null
  /** Its name in Settings → Routines; absent shows the prompt's first line. */
  title?: string
  /** Where each run goes; absent is `mate`. A `stage` or `router` routine has no mate. */
  target?: 'mate' | 'stage' | 'router'
  /** The crew stage of a `stage` target. */
  stage?: string
}

/** How a profile's mates run: on the owner's plan, or the Agent SDK with a Console key. */
/** How a profile's mates run: Claude Code on the plan, the Agent SDK on a Console key, or Codex on a ChatGPT plan. */
export type ProfileMode = 'subscription' | 'api_key' | 'codex'

export interface ProfileView {
  name: string
  open: number
  routines: number
  path: string
  mode: ProfileMode
  /** API-key mode: where the owner can put ANTHROPIC_API_KEY by hand. */
  key_file?: string
  /** API-key mode: a key is in the Keychain or the file. */
  key_set: boolean
  /** API-key mode: the key was saved through ttyl (PUT /v1/profiles/{name}/key) and sits in the Keychain. Older ttyld: absent. */
  key_stored?: boolean
}

export type IntegrationState = 'disconnected' | 'connecting' | 'connected' | 'expired' | 'error'

/** A third-party service a profile's mates use through its MCP server. */
export interface IntegrationView {
  /** `linear`, `slack`, `gmail`, `drive` or `jira`. */
  id: string
  name: string
  blurb: string
  profile: string
  state: IntegrationState
  /** Slack and Google need an OAuth app the owner registers once. */
  needs_app: boolean
  app_console?: string
  redirect_uri?: string
  connected_at?: number
  /** Why it is expired or failed. */
  note?: string
  /** Its Marketplace group: coding, docs, work, design, research, data, business, automation. */
  category?: string
  /** `browser` (ttyl registers itself), `app` (the owner's OAuth app first), `github_app` (the ttyl GitHub App: install it, then a device code), `none` (no sign-in) or `key` (a key the owner pasted). */
  sign_in?: 'browser' | 'app' | 'github_app' | 'none' | 'key'
  /** In a profile's list: this is the connection shared by several profiles. */
  shared?: boolean
  /** For profile `*`: the profiles that get it. Missing means every profile. */
  profiles?: string[]
  /** The owner added it ("Add custom app"); removing it forgets it. */
  custom?: boolean
  /** For an app the owner added: its address, or the command that starts it. */
  address?: string
  /** GitHub App sign-in: where to install ttyl on an account or organization. */
  install_url?: string
  /** `false`: switched off; it stays signed in but mates don't get it. Missing means on. */
  enabled?: boolean
}

export interface ConnectStarted {
  /** Open this to sign in; the result arrives as an `integration` event. Empty when `done`. */
  auth_url: string
  /** Nothing to sign in to: it is connected already. */
  done?: boolean
  /** A device sign-in (GitHub): the code to type at `auth_url`. */
  user_code?: string
}

/** One mate handing work to another. */
export interface HandoffView {
  id: string
  run: string
  from_id: string
  from_label: string
  to_id: string
  to_label: string
  task: string
  msg_id: string
  created_at: number
}

/** How one mate reached into another's knowledge (R4): `consult`, `read_box` or `recall`. */
export type TalkKindView = 'consult' | 'read_box' | 'recall'

/** One use of `consult`, `read_box` or `recall`, stored once it ended (`GET /v1/talks`, `talk` events). */
/** One consult, box read or handoff in flight or just ended; `GET /v1/crew/debug` lists them as `talking` (#874). */
export interface LiveTalk {
  id: string
  kind: 'consult' | 'read_box' | 'handoff'
  workspace: number
  from_id: string
  from_label: string
  to_id: string
  to_label: string
  summary: string
  run?: string
  run_tag?: string
  /** The desktop Captain turn that started this consult. */
  client_turn?: string
  started_at: number
  /** Absent while it is in flight. */
  ended_at?: number
  ok?: boolean
  /** The stored talk of a consult or box read once it ended. */
  talk_id?: string
}

export interface TalkView {
  id: string
  kind: TalkKindView
  /** The asker's workspace. */
  workspace?: number
  from_id: string
  from_label: string
  /** The mate asked or read; absent for a recall, which searches memory. */
  to_id?: string
  to_label?: string
  /** The question, the box read or the query, in one short line. */
  summary: string
  /** The asker's run, if it was in one. */
  run?: string
  /** False when the call failed or was refused. */
  ok: boolean
  at: number
}

/** One crew event as the Crew Feed scored it for one mate (C5, `ttyl_api::FeedItem`). */
export interface FeedItem {
  /** The event's seq in the crew log. */
  seq: number
  at: number
  kind: string
  mate_id?: string | null
  run?: string | null
  detail: string
  /** 0 to 1; 0 when the free filter dropped it. */
  score: number
  /** The "why:" line, or for a held item why it was held. */
  reason: string
  /** `reason` as a code (`mention_run`, `file_clash`…) and arguments to translate; absent on rows scored before codes. */
  reason_code?: string
  reason_args?: string[]
  /** The display name of `mate_id`, when it has one. */
  mate_name?: string
  /** Reached the mate: an urgent as its next message, a digest item with its next turn. */
  delivered: boolean
  /** Held items only: `filtered`, `low`, `folded` or `slots`. */
  held?: string
  /** Events folded into this one (a CI run's earlier updates). */
  folded?: number
}

/** What was held for one reason, with the line the Feed shows. */
export interface FeedHeldCount {
  code: string
  count: number
  label: string
  /** What `label` was built from (slots; best low item and score; fold size), for the app's own line. */
  args?: string[]
}

/** `GET /v1/crew/feed` and the `crew_feed` event: what the crew's events mean to one mate. */
export interface CrewFeed {
  workspace: number
  mate_id: string
  run?: string
  urgent_from: number
  digest_from: number
  urgent: FeedItem[]
  digest: { of: number; used: number; items: FeedItem[] }
  /** `items` is empty unless asked for with `held=N`, and always on the stream. */
  held: { total: number; by_reason: FeedHeldCount[]; items: FeedItem[] }
  /** What the top item scored on, strongest first. */
  why_top?: FeedSignal[]
  /** The last crew event seq the feed has read for this mate. */
  read_to?: number
  /** The last crew feed text that reached the mate, as sent. */
  sent?: { at: number; text: string }
}

/** One signal behind a feed score: `factor` is `file`, `run`, `mention`, `reference`, `stage`, `words` or `owner`. */
export interface FeedSignal {
  factor: string
  code: string
  weight: number
}

export type MergeState = 'open' | 'merging' | 'merged' | 'declined'

/** A mate asking the owner to merge a pull request. */
export interface MergeView {
  id: string
  mate_id: string
  run?: string
  /** `owner/name`. */
  repo: string
  number: number
  url: string
  summary: string
  state: MergeState
  /** Why the last merge failed, the decline note, or the merge commit. */
  note?: string
  created_at: number
  resolved_at?: number
  /** Every pull request the mate opened from the same branch across its
   *  repositories, this one included, in merge order. Empty when alone. */
  set?: SetPr[]
  /** The owner chose to wait until every one is green. */
  waiting?: boolean
  /** What GitHub says of the pull request (#733): ttyld fills these in a
   *  moment after the card shows, and keeps them current; absent until then. */
  title?: string
  additions?: number
  deletions?: number
  /** Files changed. */
  files?: number
  /** The reviews' verdict; absent with no reviews or comments only. */
  review_state?: 'approved' | 'changes_requested'
  /** The checks: `red` when one failed, else `pending` while one runs, else `green`. */
  ci_state?: 'green' | 'red' | 'pending'
  /** The newest evals grade of the run or pull request, 0 to 1 (the 1–5 grade over 5). */
  score?: number
  /** Who gave that grade (`evals` unless it said). */
  scorer?: string
}

export interface SetPr {
  repo: string
  number: number
  url: string
  title?: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  /** No failing or running checks and no conflicts; unknown until looked at. */
  green?: boolean
}

/** Which of a set to merge when only some are green. */
export type MergeScope = 'all' | 'green' | 'wait'
/** How GitHub merges (`MergeMethod` in crates/ttyl-api/src/api.rs); a merge commit by default. */
export type MergeMethod = 'merge' | 'squash' | 'rebase'


/** One chain of handoffs, oldest step first. */
export interface RunView {
  id: string
  started_at: number
  updated_at: number
  steps: HandoffView[]
  merges: MergeView[]
  /** The session its latest handoff landed in: the step a reassign moves (docs/PROJECTS-PHASE-4.md, 4.7). */
  active?: SessionView
}

export interface RoleView {
  /** `pm`, `eng` or `review`: also the profile and the mate's name. */
  role: string
  blurb: string
  installed: boolean
  /** The open mate with this name. */
  mate?: string
  /** Integrations the role uses that aren't connected in its profile. */
  missing: string[]
}

/** The coding team's handoffs and merges per local day, merges per repo, and the runs that reached a merge. */
export interface ActivityView {
  days: { date: string; count: number }[]
  repos: { repo: string; merged: number }[]
  /** Runs shipped: the runs that reached a merge, each on the day of its first merge. Older ttyld builds leave it out. */
  shipped?: { date: string; count: number }[]
  /** Each mate's share of `shipped`, the runs it handed off, took or merged, with its role in the crew; `router` is the router. Older ttyld builds leave it out. */
  mate_runs?: { mate_id: string; role: string; days: { date: string; count: number }[] }[]
}

/** A workspace's coding team. */
export interface FactoryView {
  workspace: number
  /** Whether the team is set up in this workspace. */
  on: boolean
  /** The issue tracker the team works from: an id in `issue_sources`. */
  issues: string
  /** The trackers it can work from (`linear`, `jira`, `github`…). */
  issue_sources: { id: string; name: string }[]
  /** The workspace's repositories: each team mate gets a worktree of every one. */
  repos: string[]
  roles: RoleView[]
  routine_id?: string
}

export type StreamEvent =
  | { type: 'snapshot'; mates: MateView[]; approvals: ApprovalView[] }
  /** The daemon read the agents' models again: reload the one shared list (lib/agents.ts). The revision belongs to this epoch. */
  | { type: 'agent_catalog'; revision: number }
  | { type: 'mate'; mate: MateView }
  | { type: 'mate_closed'; id: string }
  | { type: 'message'; message: MessageView }
  | { type: 'route'; route: RouteView }
  | { type: 'session'; session: SessionView }
  /** An artifact got a new version or a new title. */
  | { type: 'artifact'; artifact: ArtifactView }
  /**
   * The mate is writing an artifact now (#839): `append` is more of its
   * tool call's `field` (`content` is the whole file; `new_string` and
   * `patch` change one). `artifact` is set when it makes the next version of
   * one. `end` once: `committed` (its version is the artifact's latest) or
   * `dropped` (the tool failed or the turn stopped).
   */
  | { type: 'artifact_draft'; mate_id: string; id: string; artifact?: string; name: string; kind: ArtifactKind; field: string; append: string; end?: 'committed' | 'dropped' }
  /** A prototype was added, moved, or a run on it got further. */
  | { type: 'prototype'; prototype: PrototypeView }
  /** It left the Prototypes board. */
  | { type: 'prototype_removed'; id: string; workspace: number }
  /** More of the page a run is writing: `append` goes after its first `at` characters. */
  | { type: 'prototype_draft'; id: string; run: string; at: number; append: string }
  /** The text of a file edit still streaming, for its step's diff card (#840). `field` is `old_string`, `new_string` or `content`. */
  | { type: 'step_input'; mate_id: string; id: string; path?: string; field: string; append: string }
  /** A turn ended having changed files: its totals. The files are `GET /v1/mates/{id}/turns/{turn}/changes`. */
  | { type: 'turn_changes'; mate_id: string; turn: string; files: number; additions: number; deletions: number }
  /** A comment on a doc was added, sent to the mate or resolved. */
  | { type: 'artifact_comment'; comment: ArtifactComment }
  | { type: 'message_deleted'; id: string; mate_id: string }
  /** The owner rated a reply, or cleared its rating, from any device. Not a new reply: nothing notifies. */
  | { type: 'message_rated'; id: string; mate_id: string; rating: Rating | null }
  | { type: 'approval'; approval: ApprovalView }
  | { type: 'approval_resolved'; id: string; mate_id: string; behavior: Behavior | null }
  | { type: 'passed'; mate_id: string; msg_id: string }
  | { type: 'routine'; routine: RoutineView }
  | { type: 'routine_deleted'; id: string }
  | { type: 'notify'; mate_id: string; title: string | null; body: string }
  /** A mate's `studio` tool opened a file in its Studio tab (lib/studio.ts). */
  | { type: 'studio_open'; mate_id: string; path: string; note?: string | null }
  /** A mate's show_box: the shell opens that box without taking the keyboard. */
  | { type: 'show_box'; mate_id: string; by: string }
  | { type: 'integration'; integration: IntegrationView }
  | { type: 'integration_removed'; id: string }
  | { type: 'handoff'; handoff: HandoffView }
  | { type: 'merge'; merge: MergeView }
  /** A merge card is gone (the demo replays its story): drop it, do not mark it resolved. */
  | { type: 'merge_removed'; id: string }
  /** A router chat line is new, or a task line's state changed (same `id`: replace it). */
  | { type: 'router_chat'; workspace: number; message: RouterChatLine }
  /** A workspace's crew bounds changed (docs/CREW-STEERING.md): read them again. */
  | { type: 'crew_bounds'; workspace: number }
  /** A mate consulted another, read its box or searched memory (R4). */
  | { type: 'talk'; talk: TalkView }
  /** A consult, box read or handoff between mates started or ended (same `id`: replace it; #874). */
  | { type: 'talking'; talk: LiveTalk }
  /** A mate's Crew Feed changed (C5); `held.items` is empty. */
  | { type: 'crew_feed'; feed: CrewFeed }
  | { type: 'workspace'; workspace: WorkspaceView }
  | { type: 'workspace_removed'; n: number }
  | { type: 'github'; github: GithubView }
  | { type: 'usage'; usage: UsageView }
  | { type: 'plugins'; plugins: PluginView[] }
  | { type: 'skills'; skills: SkillView[] }
  | { type: 'subagent'; mate_id: string; subagent: SubagentView; entries?: SubagentEntry[] }
  /**
   * A mate's turn moved on: new steps, and the draft when it changed (null
   * when it cleared, absent when unchanged).
   */
  | {
      type: 'turn'
      mate_id: string
      turn: string
      started_at: number
      entries?: SubagentEntry[]
      /** What changed about earlier steps. */
      updates?: StepUpdate[]
      draft?: TurnDraft | null
      /** Words added to the end of the draft at `rev - 1`; skipped by a draft at any other rev. */
      draft_append?: { rev: number; text: string }
      /** The whole plan, when it changed. */
      plan?: PlanItem[]
      ended_at?: number | null
      /** All the turn's marks, when one of them changed. */
      marks?: TurnMarks
      /** When the worker first had this change (Unix ms): `now - queued_at` is its worker-to-screen latency. */
      queued_at?: number
    }
  /** First frame on the stream: protocol, and where event numbering stands. */
  | { type: 'hello'; protocol: number; epoch: string; seq: number; caps: string[]; host: string }
  /** Something ttyld decided deserves a notification. */
  | { type: 'alert'; alert: AlertView }
  /** Phone access changed. */
  | { type: 'remote'; remote: RemoteView }
  /** A hub's peers changed: added, removed, renamed, online or offline. The whole list. */
  | { type: 'hosts'; hosts: PeerView[] }
  /** A session terminal opened, or its program exited (`exited` set). */
  | { type: 'term'; term: TermView }
  | { type: 'term_closed'; id: string; mate_id: string }
  /** An import moved on in one project. */
  | { type: 'import'; progress: ImportProgress }
  /** One more ACP agent answered a streamed scan: the whole view again (5.5). */
  | { type: 'scan'; scan: ScanView }
  /** A new look saved from any window, the phone or `ttyl`; `appearance` is ttyld's shape (lib/theme.ts parses it). */
  | { type: 'appearance'; appearance: unknown }
  /** A workspace's call changed: a mark, a pointer, a feed, or where its transcript is saved. */
  | { type: 'call'; call: CallView }

/** A place on a call's whiteboard or shared screen, as fractions (0 to 1) of its width and height. */
export interface CallPt {
  x: number
  y: number
}

export type CallShape =
  | { kind: 'stroke'; points: CallPt[] }
  | { kind: 'arrow'; from: CallPt; to: CallPt }
  /** Without a title the note carries its writer's name. */
  | { kind: 'note'; at: CallPt; text: string; title?: string }

/** One thing on the call's whiteboard; `by` the mate that put it there, absent for you. */
export type CallMark = CallShape & { id: string; by?: string }

/** Where a mate points until it points again: `on` the whiteboard or your shared screen. */
export interface CallPointer {
  mate_id: string
  on: 'board' | 'screen'
  at: CallPt
  label?: string
  since: number
}

export type CallFeed = 'screen' | 'camera'

/** `/v1/workspaces/{n}/call` (ttyld's core/call.rs). */
export interface CallView {
  workspace: number
  started_at: number
  marks: CallMark[]
  pointers: CallPointer[]
  /** What you share right now, which the mates can see. */
  feeds: CallFeed[]
  /** The transcript's file in the project's folder, once it has a line. */
  saved?: string
}

/**
 * `GET /v1/import/candidates`: the projects ttyl found in other agents'
 * sessions. With `?stream=true` the
 * session files' candidates come at once and each ACP agent's list follows
 * as a `scan` event with the same `id`.
 */
export interface ScanView {
  /** Newest activity first. */
  candidates: Candidate[]
  agents: AgentScan[]
  took_ms: number
  /** A budget ran out or a folder didn't answer: the list may be incomplete. */
  truncated: boolean
  /** The scan's id; absent in an answer that waited for every agent. */
  id?: string
  /** ACP agents still listing their sessions. */
  asking?: string[]
  /** ACP agents that couldn't list their sessions, and why. */
  unlisted?: Unlisted[]
}

/** A git checkout, or a plain folder, other agents' sessions ran in. */
export interface Candidate {
  /** `inode:<dev>:<ino>` of the checkout. */
  key: string
  path: string
  name: string
  /** `owner/name` from the `origin` remote. */
  repo?: string | null
  /** Most sessions first. */
  agents: AgentCount[]
  sessions: number
  /** Of those, active in the last 30 days. */
  recent: number
  /** Unix ms. */
  last_active: number
  /** Linked worktrees its sessions ran in. */
  worktrees: number
  /** The project that already covers it: the first of `workspaces`. */
  workspace?: number | null
  /** Every project whose folders resolve to this checkout, lowest first. Older ttyld builds leave it out. */
  workspaces?: number[]
  /** New and active in the last 30 days. */
  ticked: boolean
}

export interface AgentCount {
  agent: string
  sessions: number
  recent: number
}

/** What the scan made of one agent's sessions. */
export interface AgentScan {
  agent: string
  sessions: number
  own: number
  skipped: number
  excluded: number
  gone: number
  in_project: number
  recent: number
  via_worktree: number
}

export interface Unlisted {
  agent: string
  why: 'signed_out' | 'timed_out' | 'failed'
}

/** One project's import as it goes: when it starts, every 20 sessions, and when it ends. */
export interface ImportProgress {
  /** The candidate's key. */
  key: string
  /** The project it goes into, once known. */
  workspace?: number | null
  state: 'running' | 'done' | 'failed'
  /** Conversations gone through, of at most `of`. */
  done: number
  of: number
  /** New backlog sessions. */
  added: number
  /** Backlog sessions whose transcript changed since the last import. */
  refreshed: number
  /** Backlog sessions already here and left alone. Older ttyld builds leave it out. */
  unchanged?: number
  /** Sessions whose history the agent couldn't replay; a later import retries. Older ttyld builds leave it out. */
  pending?: number
  /** Sessions with no owner message, or whose transcript went away. Older ttyld builds leave it out. */
  left_out?: number
  error?: string | null
}

/** A terminal a mate session owns, run by ttyld (`GET /v1/mates/{id}/terms`). */
export interface TermView {
  id: string
  mate_id: string
  kind: 'shell' | 'run' | 'nvim' | 'login'
  /** The tab's label: Terminal, the command, or the file in nvim. */
  title: string
  command: string[]
  cwd: string
  /** `owner`, or the id of the mate that opened it. */
  opened_by: string
  created_at: number
  /** The exit code once the program ended. */
  exited?: number
}

export type AlertKind =
  | 'reply'
  | 'question'
  | 'approval'
  | 'reminder'
  | 'error'
  | 'routine'
  | 'group'
  | 'note'

export interface AlertView {
  id: string
  kind: AlertKind
  mate_id?: string
  title: string
  body: string
  /** The message, approval or merge it's about. */
  about?: string
  at: number
}

/** A single skill ttyl copies into the profiles picked (docs/SPEC.md, "Skills"). */
export interface SkillView {
  /** Its folder name, also its slash command. */
  name: string
  description: string
  /** `ttyl:<id>` for a starter skill, else a folder, a .zip or a git URL. */
  source: string
  /** The profiles that have it; null is every profile. */
  profiles: string[] | null
  installed_at: number
}

/** A skill ttyl ships, ready to add. */
export interface SkillListing {
  id: string
  name: string
  description: string
  category: string
  added: boolean
}

export interface SkillFound {
  name: string
  description: string
}

/** What a source holds, before anything is saved. */
export interface SkillPreview {
  kind: 'plugin' | 'skills'
  plugin?: PluginView
  skills: SkillFound[]
}

/** A Claude Code plugin every mate in every workspace loads. */
export interface PluginView {
  name: string
  version: string | null
  description: string | null
  /** Where it was added from: a folder, a .zip or a git URL. */
  source: string
  path: string
  installed_at: number
  commands: PluginCommand[]
  agents: string[]
  mcp_servers: string[]
  /** Hooks run commands on the owner's Mac. */
  hooks: boolean
  /** `false`: switched off; mates don't load it. Missing means on. */
  enabled?: boolean
}

export interface PluginCommand {
  /** Namespaced, without the slash: `huddle:unslop`. */
  name: string
  description: string
  kind: 'command' | 'skill'
  argument_hint?: string
}

/** How you talk to a workspace (`ttyl_api::ChatWith`): `mates` is Mates and router, `router` is Router only. */
export type ChatWith = 'mates' | 'router'

/** A workspace: a numbered group of mates and where they work. */
export interface WorkspaceView {
  n: number
  name: string | null
  /** The directories its mates work in, in order: sessions start in the first. */
  dirs?: string[]
  /** Each mate gets its own git worktree of every repository instead. */
  worktrees?: boolean
  /** Crew is on: the crew map drives its mates' context and the `crew` tool. */
  crew?: boolean
  /** How you talk to it (brief #644, R2/R6): a panel per mate beside the router's, or the router alone. Read while Crew is on. */
  chat_with?: ChatWith
  /** Tasks each mate works on at once, 1 to 3 (docs/crew.md, "Several tasks per mate"). Older ttyld builds leave it out (1). */
  mate_tasks?: number
  /** The first of `dirs`, for older daemons. */
  dir: string | null
  /** The branch its first repository has checked out; none while detached or with no repository. */
  branch?: string
  /** The git checkouts among `dirs`. */
  repos: string[]
  /** Folders of repositories, `.code-workspace` files, checkouts with submodules. */
  sources?: WorkspaceSource[]
  /** Every repository in it: `repos` plus what the sources hold now. */
  resolved?: FoundRepo[]
  /** Folders from a `.code-workspace` that aren't in git: shared as they are. */
  folders?: string[]
  /** `owner/name` of each GitHub repository it works in, for a mate's `#12`. */
  github?: string[]
  /** Markdown every mate in it reads first. */
  context: string
  /** Variable names only; values never leave ttyld. */
  env_keys: string[]
  /** Open mates in it, by id. */
  mates: string[]
  /** Whether the coding team (pm, eng, review) is set up here. */
  team?: boolean
  /** The mate the owner picked to lead it, while open and in its roster; none means its first mate (lib/roster.ts `leadOf`). */
  lead?: string | null
  /** With Crew on, the lead the router chat stands in for (#578): the lead (picked or first) whose role works no stage of the crew map. The app hides it; none once Crew is off. */
  retired_lead?: string | null
  /** Its place among the tabs, from 1, once the owner ordered them (`PUT /v1/workspaces/order`); none follows every placed one, by number. */
  pos?: number | null
}

/** `PUT /v1/workspaces/order`: the tabs, by number, in the owner's order. */
export interface WorkspaceOrder {
  order: number[]
}

export type SourceKind = 'repo' | 'folder' | 'code_workspace'

/** Where some of a workspace's repositories come from (docs/SPEC.md, "Workspaces"). */
export interface WorkspaceSource {
  kind: SourceKind
  path: string
  /** Repositories found in it that the owner unticked, by path. */
  excluded: string[]
}

export interface FoundRepo {
  path: string
  /** The `.code-workspace` folder name, or the folder's own. */
  label: string
  /** Submodule paths inside it; they stay pinned. */
  submodules: string[]
}

/** `POST /v1/workspaces/detect`: what a picked folder or file holds. */
export interface DetectedSource {
  kind: SourceKind
  path: string
  repos: FoundRepo[]
  /** Folders in a `.code-workspace` that aren't in git. */
  folders: string[]
}

export interface PutWorkspace {
  name?: string | null
  /** Replaces the directories, in order. */
  dirs?: string[]
  worktrees?: boolean
  /** Turns Crew on or off for the workspace. */
  crew?: boolean
  /** Mates and router, or Router only. */
  chat_with?: ChatWith
  /** Tasks each mate works on at once, 1 to 3. */
  mate_tasks?: number
  /** Older form: the first directory. */
  dir?: string | null
  /** Older form: the directories after the first. */
  repos?: string[]
  /** Replaces the sources. */
  sources?: WorkspaceSource[]
  context?: string
  /** A value sets the variable; null removes it. */
  env?: Record<string, string | null>
}

/** The owner's GitHub sign-in, for picking repositories (docs/SPEC.md, "GitHub"). */
/** A pull request for its side panel tab (`GET /v1/github/pulls/:owner/:repo/:n`). */
export interface PullDetail {
  /** `owner/name`. */
  repo: string
  number: number
  url: string
  title: string
  body: string
  /** GitHub's own rendering of `body`; the app renders `body` when it's missing. */
  body_html?: string | null
  state: PrLink['state']
  author?: string | null
  head: string
  base: string
  head_sha: string
  created_at?: string | null
  updated_at?: string | null
  additions: number
  deletions: number
  changed_files: number
  commits: number
  /** `null` while GitHub works it out. */
  mergeable?: boolean | null
  /** `clean`, `blocked`, `behind`, `dirty`, `unstable`, `draft`, `unknown`. */
  mergeable_state?: string | null
  checks: PullCheckRun[]
  files: PullFile[]
  /** Comments, reviews and line comments, oldest first. */
  timeline: PullEvent[]
  /** Signed in to GitHub, so comment, review and merge work. */
  can_act: boolean
}

export interface PullCheckRun {
  name: string
  status: 'queued' | 'in_progress' | 'completed' | string
  conclusion?: string | null
  url?: string | null
}

export interface PullFile {
  path: string
  previous_path?: string | null
  status: string
  additions: number
  deletions: number
  /** Unified diff hunks; absent for binary and very large files. */
  patch?: string | null
}

export interface PullEvent {
  kind: 'comment' | 'review' | 'line'
  author?: string | null
  body: string
  /** GitHub's own rendering of `body`; the app renders `body` when it's missing. */
  body_html?: string | null
  /** A review's verdict. */
  state?: string | null
  path?: string | null
  line?: number | null
  created_at?: string | null
  url?: string | null
}

/** An issue for its side panel tab (`GET /v1/github/issues/:owner/:repo/:n`). */
export interface IssueDetail {
  repo: string
  number: number
  url: string
  title: string
  body: string
  /** GitHub's own rendering of `body`; the app renders `body` when it's missing. */
  body_html?: string | null
  state: 'open' | 'closed'
  /** `completed`, `not_planned`, `duplicate`. */
  state_reason?: string | null
  author?: string | null
  labels: string[]
  assignees: string[]
  created_at?: string | null
  updated_at?: string | null
  comments: PullEvent[]
  can_act: boolean
}

export interface GithubView {
  /** Whether this build knows the ttyl GitHub App. */
  available: boolean
  signed_in: boolean
  login: string | null
  avatar_url: string | null
  /** Where the owner picks which repositories ttyl can see. */
  install_url: string | null
  /** A device sign-in waiting for the code to be typed on GitHub. */
  pending: { user_code: string; verification_uri: string; expires_at: number } | null
  error: string | null
}

export interface GithubRepo {
  /** `owner/name`. */
  full_name: string
  private: boolean
  description?: string | null
  pushed_at?: string | null
}

export interface ClonedRepo {
  path: string
  cloned: boolean
}

export interface WorkspaceUpdate {
  workspace: WorkspaceView
  restarted: string[]
  pending: string[]
}

/** What a mate may do without asking you (ttyld's `PermissionMode`). */
export type PermissionMode = 'ask' | 'accept_edits' | 'plan' | 'auto'

/** What new mates and workspaces start with (GET/PUT /v1/defaults). */
export interface Defaults {
  /** An agent id from GET /v1/agents: `claude`, `codex`, `gemini`. */
  agent: string
  permission_mode: PermissionMode
  /** Where GitHub repositories are cloned, as `<folder>/<owner>/<name>`; `null` is `~/ttyl/repos`. */
  clone_folder: string | null
  /** The profile a new mate starts in when none is named (Settings → Profiles). Older ttyld: absent, `default`. */
  profile?: string
}

/** One of a mate's subagents (Claude Code's Agent tool), as ttyld keeps it.
 * Every text field comes from the model: plain text only. */
export interface SubagentView {
  id: string
  status: SubagentStatus
  description: string
  agent_type?: string
  /** The name the mate gave it, which its notes reach it by. */
  name?: string
  prompt?: string
  background: boolean
  parent?: string
  tokens: number
  tool_uses: number
  duration_ms: number
  last_tool?: string
  /** One-line progress summary. */
  summary?: string
  /** Its final report, or why it failed. */
  result?: string
  started_at: number
  ended_at?: number
}

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'stopped'

export interface SubagentEntry {
  kind: 'text' | 'tool' | 'error' | 'thinking'
  text: string
  at: number
  /** A tool step's call id, which later updates and its output name. */
  id?: string
  status?: StepStatus
  /** A command's exit code, once it exited. */
  exit_code?: number
  /** Unix milliseconds, once the step finished. */
  ended_at?: number
  /** What a tool step does, when its agent says so (an ACP tool call's kind). `unknown` is one this build doesn't know. */
  tool_kind?: ToolKind | 'unknown'
  /** A command step's whole command line (its first 2000 characters, `…` after them when cut). */
  input?: string
  /** What a command step printed, stdout and stderr together (its last 4000 characters, `…` before them when cut), once the call ended. */
  output?: string
  /** An edit step's change, capped: what its inline diff card shows (#840). */
  edit?: StepEdit
}

/** One replaced piece of a file; `old` is empty for text written whole. */
export interface EditPair {
  old: string
  new: string
}

/** What an edit step changed, as far as it fits the caps. */
export interface StepEdit {
  /** The call wrote the whole file: its one pair has no `old`. */
  write?: boolean
  edits: EditPair[]
  /** Edits left out, or text cut, to fit. */
  cut?: boolean
}

/** One file a turn changed (`GET /v1/mates/{id}/turns/{turn}/changes`). */
export interface FileChange {
  /** The mate's folder it is in: the worktree's name, or `.` for the folder itself. */
  root: string
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions: number
  deletions: number
  binary?: boolean
  /** Unified diff from the first hunk, cut at 24 KB. */
  patch: string
  cut?: boolean
}

/** What a turn changed in the mate's worktrees: a git snapshot at its start against its end (or now). */
export interface TurnChanges {
  turn: string
  files: FileChange[]
  /** Files past the cap. */
  more: number
  additions: number
  deletions: number
  /** The turn still runs: the end is now. */
  running?: boolean
  /** ttyld has no snapshot of this turn's start. */
  unknown?: boolean
}

/** What a tool step does, in ttyl's words. */
export type ToolKind = 'run' | 'read' | 'edit' | 'search' | 'fetch'

/** Where a tool step stands. */
export type StepStatus = 'running' | 'done' | 'failed'

/** What changed about an earlier step of the running turn, found by `id`. */
export interface StepUpdate {
  id: string
  status?: StepStatus
  exit_code?: number
  ended_at?: number
  /** What a command step printed, sent when its call ends. */
  output?: string
  /** The step's line, once its call's input is known. */
  text?: string
  /** A command step's whole command, with `text`. */
  input?: string
  /** An edit step's change, with `text`. */
  edit?: StepEdit
}

/** The text or thinking a mate is writing right now. */
export interface TurnDraft {
  kind: 'text' | 'thinking'
  text: string
  /** Counts the draft's changes, so an append lands only on the draft it extends. */
  rev?: number
}

/** One of a mate's turns, live (`GET /v1/mates/{id}/turns`): its steps and draft. */
export interface TurnView {
  /** The owner message it answers. */
  turn: string
  started_at: number
  entries: SubagentEntry[]
  draft?: TurnDraft | null
  /** The plan the agent keeps for the turn, as it last sent it. */
  plan?: PlanItem[]
  /** Set once the turn ended. */
  ended_at?: number | null
  /** Where its time went, between `started_at` and `ended_at`. Older ttyld builds leave it out. */
  marks?: TurnMarks
}

/** When each step of a turn happened (Unix ms): sent → delivered → started → first output → reply → ended. */
export interface TurnMarks {
  /** You sent the message the turn answers. */
  sent_at?: number
  /** ttyld handed it to the mate's session. */
  delivered_at?: number
  /** The model's first output: a draft, a step or a plan. */
  first_output_at?: number
  /** ttyld stored the turn's reply (its latest, if it replied twice). */
  replied_at?: number
}

/**
 * One item of an agent's plan: a Claude todo, a Codex plan step, an ACP plan
 * entry. No two items of a plan share a text, so rows key by text.
 */
export interface PlanItem {
  text: string
  state: 'todo' | 'running' | 'done'
  /** Unix milliseconds: when ttyld saw the item enter its state. */
  since?: number
  /** One level of sub-steps. */
  steps?: PlanItem[]
  /** The id of the mate the step was handed to. */
  mate?: string
}

/** `GET /v1/mates/:id/subagents`: a subagent and its transcript. */
export interface SubagentDetail extends SubagentView {
  entries: SubagentEntry[]
}

/** Reaching this Mac from a paired phone over Tailscale (docs/SPEC.md, "Remote access"). */
export interface RemoteView {
  enabled: boolean
  port: number
  tailnet?: { dns_name: string; ips: string[]; login: string }
  /** Addresses ttyld listens on right now. */
  listening: string[]
  error?: string
  devices: DeviceView[]
  pairing?: PairingView
  /** A code from `ttyl host pair`, for a hub to send (docs/HOSTS.md). */
  host_pairing?: PairingView
}

export interface DeviceView {
  id: string
  name: string
  /** A phone, or another ttyl host (docs/HOSTS.md). Missing on an older ttyld. */
  kind?: 'phone' | 'host'
  login: string
  created_at: number
  last_seen_at?: number
}

export interface PairingView {
  code: string
  expires_at: number
  url: string
  /** The QR code as SVG, drawn by ttyld. */
  qr_svg: string
}

/** When a host takes work (docs/HOSTS.md, "Lending idle machines"). */
export type HostMode = 'always' | 'when_idle' | 'manual'

/** `GET /v1/host`: a ttyld as a host that can run mates. A field its OS can't tell is missing. */
export interface HostView {
  name: string
  os: string
  arch: string
  version: string
  cpu_cores: number
  /** The 1, 5 and 15 minute load averages. */
  load_avg?: [number, number, number]
  mem_free?: number
  mem_total?: number
  on_battery?: boolean
  idle_secs?: number
  agents: { id: string; label: string; installed: boolean; signed_in?: boolean; limited_until?: number }[]
  /** Mates open on it. */
  mates: number
  /** Of those, the ones in a turn now. */
  mates_working: number
  max_mates: number
  mode: HostMode
  /** Whether it takes new work now, by its mode. */
  lending: boolean
}

/** A peer this hub paired with (`GET /v1/hosts`). */
export interface PeerView {
  /** The prefix of its mates' ids, `{id}:{mate}`, and `MateView.host`. Never changes. */
  id: string
  name: string
  address: string
  port: number
  online: boolean
  last_seen_at?: number
  /** Why it's offline, in words for the owner. */
  error?: string
  mates: number
  /** Messages waiting on the hub for it to come back. */
  queued: number
  status?: HostView
  added_at: number
}

export interface PatchHost {
  name?: string
  mode?: HostMode
  max_mates?: number
}

/** One line of `GET /v1/hosts/audit`, newest first. */
export interface HostAuditEntry {
  at: number
  kind: 'host_added' | 'host_renamed' | 'host_settings' | 'host_removed' | 'host_mate_start' | (string & {})
  host: string
  mate_id?: string
  detail?: string
}

/** A mate closed in the last 30 days (`GET /v1/closed`); it can be reopened. */
export interface ArchivedMate {
  id: string
  name: string | null
  archived_at: number
  last_message: string | null
}

/** What the cleanup sweep did last: worktrees and branches closed mates left. */
export interface CleanupView {
  last_run?: number
  removed: string[]
  /** `<repo path>: <branch>`. */
  deleted_branches: string[]
  kept: KeptWork[]
}

export interface KeptWork {
  mate_id: string
  workspace?: number
  /** The worktree folder, or the repository for a branch. */
  path: string
  branch?: string
  reason: string
}
