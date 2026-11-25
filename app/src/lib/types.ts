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

export type StreamEvent =
  | { type: 'snapshot'; clippys: ClippyView[]; approvals: ApprovalView[] }
  | { type: 'clippy'; clippy: ClippyView }
  | { type: 'clippy_closed'; id: string }
  | { type: 'message'; message: MessageView }
  | { type: 'approval'; approval: ApprovalView }
  | { type: 'approval_resolved'; id: string; clippy_id: string; behavior: Behavior | null }
  | { type: 'passed'; clippy_id: string; msg_id: string }
