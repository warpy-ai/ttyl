// Frames exchanged with clippyd over the hub WebSocket. Mirrors
// crates/clippy-api/src/channel.rs; keep the two in step.

export const PROTOCOL_VERSION = 1

export type ChannelState = 'working' | 'blocked' | 'done'
export type Behavior = 'allow' | 'deny'
export type EventKind = 'chat' | 'routine' | 'system'

export type ChannelFrame =
  | { type: 'hello'; clippy_id: string; secret: string; version: number }
  | { type: 'reply'; req: number; text: string; msg_id?: string; options?: string[]; speak?: string }
  | { type: 'set_status'; req: number; state: ChannelState; note?: string }
  | { type: 'pass'; req: number; msg_id: string; reason?: string }
  | { type: 'suggest_name'; req: number; name: string }
  | { type: 'send_file'; req: number; name: string; data_b64: string }
  | { type: 'notify'; req: number; title?: string; body: string }
  | {
      type: 'permission_request'
      request_id: string
      tool_name: string
      description: string
      input_preview: string
    }

export interface EventMeta {
  clippy_id: string
  msg_id: string
  kind: EventKind
  sender: string
  group?: string
  recipients?: string
}

export type DaemonFrame =
  | { type: 'welcome'; clippy_id: string }
  | { type: 'event'; content: string; meta: EventMeta }
  | { type: 'permission_verdict'; request_id: string; behavior: Behavior }
  | { type: 'ack'; req: number; ok: boolean; error?: string }

/** Frames that get an ack, without the `req` the hub client adds. */
export type Request =
  | { type: 'reply'; text: string; msg_id?: string; options?: string[]; speak?: string }
  | { type: 'set_status'; state: ChannelState; note?: string }
  | { type: 'pass'; msg_id: string; reason?: string }
  | { type: 'suggest_name'; name: string }
  | { type: 'send_file'; name: string; data_b64: string }
  | { type: 'notify'; title?: string; body: string }

/** Senders the channel accepts events from. Anything else is dropped. */
export const TRUSTED_SENDERS = new Set(['owner', 'clippyd'])
