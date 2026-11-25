// The MCP side of the channel: what Claude Code sees. Declares the channel
// and permission-relay capabilities, exposes the reply tools, and forwards
// events from clippyd as `notifications/claude/channel`.
// Contract: https://code.claude.com/docs/en/channels-reference

import { realpathSync, readFileSync, statSync } from 'node:fs'
import { basename, resolve, sep } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import {
  TRUSTED_SENDERS,
  type Behavior,
  type ChannelFrame,
  type EventMeta,
  type Request,
} from './protocol.ts'

export const MAX_FILE_BYTES = 25 * 1024 * 1024

export const INSTRUCTIONS = [
  'Messages from the Clippy app arrive as <channel source="clippy" clippy_id="..." msg_id="..." kind="...">.',
  'Answer with the reply tool, passing msg_id. The person reads replies in a small box, so keep them short.',
  'kind="routine" is a scheduled task: do it, then reply with the result. kind="system" comes from Clippy itself.',
  'If group is set, the same message went to every clippy listed in recipients: answer only your part,',
  'or call pass with the msg_id when you have nothing to add.',
  'For work longer than a few seconds call set_status working with a short note; never reply just to report progress.',
  'If you cannot continue without the person, call set_status blocked with the question, then reply with it.',
].join(' ')

/** The part of the hub client the server needs; a fake in tests. */
export interface Hub {
  request(req: Request): Promise<void>
  send(frame: ChannelFrame): void
}

const PermissionRequestSchema = z.object({
  method: z.literal('notifications/claude/channel/permission_request'),
  params: z.object({
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
  }),
})

const TOOLS = [
  {
    name: 'reply',
    description:
      "Send a message to this clippy's box in the Clippy app. Use it for results, questions and problems, not progress.",
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The message. Plain text or light markdown.' },
        msg_id: { type: 'string', description: 'The msg_id of the message you are answering.' },
        options: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 3,
          description: 'When the reply asks a question: up to three short suggested answers, shown as buttons.',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'set_status',
    description:
      'Set the status shown on your dock icon: working (with a 3-6 word lowercase note), blocked (you need the person), or done.',
    inputSchema: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['working', 'blocked', 'done'] },
        note: { type: 'string', description: 'Short lowercase note, like "reading 14 files".' },
      },
      required: ['state'],
    },
  },
  {
    name: 'pass',
    description:
      'For a group message (one with group set): record that you saw it and have nothing to add. Shows no message.',
    inputSchema: {
      type: 'object',
      properties: {
        msg_id: { type: 'string' },
        reason: { type: 'string', description: 'Why, for the audit log only.' },
      },
      required: ['msg_id'],
    },
  },
  {
    name: 'suggest_name',
    description:
      'After your first reply, suggest a short name for this conversation, once. 1-16 characters: a letter, then letters, digits or dashes.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'send_file',
    description: 'Send a file from your workspace to the Clippy app (25 MB at most). Summarise it in a reply too.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path inside your workspace.' } },
      required: ['path'],
    },
  },
] as const

const ArgsSchemas = {
  reply: z.object({
    text: z.string().min(1),
    msg_id: z.string().optional(),
    options: z.array(z.string()).max(3).optional(),
  }),
  set_status: z.object({
    state: z.enum(['working', 'blocked', 'done']),
    note: z.string().optional(),
  }),
  pass: z.object({ msg_id: z.string(), reason: z.string().optional() }),
  suggest_name: z.object({ name: z.string() }),
  send_file: z.object({ path: z.string() }),
}

/** Claude Code drops meta keys that aren't letters, digits or underscores. */
export function cleanMeta(meta: EventMeta): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === null) continue
    if (!/^[A-Za-z0-9_]+$/.test(k)) continue
    out[k] = String(v)
  }
  return out
}

/** Resolves a path and checks it stays inside the workspace. */
export function workspaceFile(path: string, workspace: string): string {
  const root = realpathSync(workspace)
  const full = realpathSync(resolve(root, path))
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error('send_file only sends files inside your workspace')
  }
  return full
}

export interface ChannelServer {
  server: Server
  /** Forwards an event from clippyd to the session. */
  deliver(content: string, meta: EventMeta): Promise<void>
  /** Forwards an approval verdict from the app to the session. */
  verdict(requestId: string, behavior: Behavior): Promise<void>
}

export function createChannelServer(hub: Hub, opts: { workspace?: string } = {}): ChannelServer {
  const workspace = opts.workspace ?? process.cwd()
  const server = new Server(
    { name: 'clippy', version: '0.1.0' },
    {
      capabilities: {
        experimental: { 'claude/channel': {}, 'claude/channel/permission': {} },
        tools: {},
      },
      instructions: INSTRUCTIONS,
    },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...TOOLS] }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name
    const args = req.params.arguments ?? {}
    try {
      const text = await callTool(name, args)
      return { content: [{ type: 'text', text }] }
    } catch (e) {
      return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
    }
  })

  async function callTool(name: string, args: unknown): Promise<string> {
    switch (name) {
      case 'reply': {
        const a = ArgsSchemas.reply.parse(args)
        await hub.request({
          type: 'reply',
          text: a.text,
          msg_id: a.msg_id,
          ...(a.options?.length ? { options: a.options } : {}),
        })
        return 'sent'
      }
      case 'set_status': {
        const a = ArgsSchemas.set_status.parse(args)
        await hub.request({ type: 'set_status', state: a.state, note: a.note })
        return 'ok'
      }
      case 'pass': {
        const a = ArgsSchemas.pass.parse(args)
        await hub.request({ type: 'pass', msg_id: a.msg_id, reason: a.reason })
        return 'passed'
      }
      case 'suggest_name': {
        const a = ArgsSchemas.suggest_name.parse(args)
        await hub.request({ type: 'suggest_name', name: a.name })
        return 'suggested; the person can accept it from your box'
      }
      case 'send_file': {
        const a = ArgsSchemas.send_file.parse(args)
        const full = workspaceFile(a.path, workspace)
        const st = statSync(full)
        if (!st.isFile()) throw new Error('that is not a file')
        if (st.size > MAX_FILE_BYTES) throw new Error('files are limited to 25 MB')
        const data_b64 = readFileSync(full).toString('base64')
        await hub.request({ type: 'send_file', name: basename(full), data_b64 })
        return 'sent'
      }
      default:
        throw new Error(`unknown tool ${name}`)
    }
  }

  server.setNotificationHandler(PermissionRequestSchema, async ({ params }) => {
    hub.send({ type: 'permission_request', ...params })
  })

  return {
    server,
    async deliver(content, meta) {
      if (!TRUSTED_SENDERS.has(meta.sender)) return
      await server.notification({
        method: 'notifications/claude/channel',
        params: { content, meta: cleanMeta(meta) },
      })
    },
    async verdict(requestId, behavior) {
      await server.notification({
        method: 'notifications/claude/channel/permission',
        params: { request_id: requestId, behavior },
      })
    },
  }
}
