// Mirrors crates/clippy-api/src/api.rs.

export type Status = 'running' | 'waiting' | 'ask' | 'stalled' | 'error'
export type Behavior = 'allow' | 'deny'
export type Role = 'user' | 'clippy' | 'system'

export interface WindowState {
  x: number
  y: number
  width: number
  height: number
  open: boolean
  expanded?: boolean
}

export interface ClippyView {
  id: string
  number: number
  name: string | null
  profile: string
  slot: number
  status: Status
  status_note: string | null
  suggested_name: string | null
  unread: number
  window: WindowState | null
  created_at: number
  status_since: number
}

export interface FileRef {
  id: string
  name: string
  size: number
}

export interface MessageView {
  id: string
  clippy_id: string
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
  /** A clippy's own spoken version of its reply. */
  speak?: string
}

export interface ApprovalView {
  id: string
  clippy_id: string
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
}

export interface SendResult {
  group: string | null
  deliveries: { clippy_id: string; msg_id: string }[]
  created: string[]
}

export interface RoutineView {
  id: string
  /** The clippy it runs in, started in `profile` when it isn't open. */
  clippy: string
  profile: string
  /** Five-field cron in local time, or `@daily` and friends. */
  schedule: string
  prompt: string
  enabled: boolean
  created_at: number
  next_run_at: number | null
  last_run_at: number | null
  last_result: string | null
}

/** How a profile's clippys run: on the owner's plan, or the Agent SDK with a Console key. */
export type ProfileMode = 'subscription' | 'api_key'

export interface ProfileView {
  name: string
  open: number
  routines: number
  path: string
  mode: ProfileMode
  /** API-key mode: where the owner puts ANTHROPIC_API_KEY. */
  key_file?: string
  key_set: boolean
}

export type IntegrationState = 'disconnected' | 'connecting' | 'connected' | 'expired' | 'error'

/** A third-party service a profile's clippys use through its MCP server. */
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
}

export interface ConnectStarted {
  /** Open this to sign in; the result arrives as an `integration` event. */
  auth_url: string
}

export type StreamEvent =
  | { type: 'snapshot'; clippys: ClippyView[]; approvals: ApprovalView[] }
  | { type: 'clippy'; clippy: ClippyView }
  | { type: 'clippy_closed'; id: string }
  | { type: 'message'; message: MessageView }
  | { type: 'approval'; approval: ApprovalView }
  | { type: 'approval_resolved'; id: string; clippy_id: string; behavior: Behavior | null }
  | { type: 'passed'; clippy_id: string; msg_id: string }
  | { type: 'routine'; routine: RoutineView }
  | { type: 'routine_deleted'; id: string }
  | { type: 'notify'; clippy_id: string; title: string | null; body: string }
  | { type: 'integration'; integration: IntegrationView }
