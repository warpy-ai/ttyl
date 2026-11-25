// The clippy tools, shared by both engines: the MCP channel (subscription
// mode) lists them over stdio, the Agent SDK worker (API-key mode) serves
// them in process. Either way each call becomes one acked hub frame.

import { realpathSync, readFileSync, statSync } from 'node:fs'
import { basename, resolve, sep } from 'node:path'
import { z } from 'zod'
import type { ChannelFrame, Request } from './protocol.ts'

export const INSTRUCTIONS = [
  'Messages from the Clippy app arrive as <channel source="clippy" clippy_id="..." msg_id="..." kind="...">.',
  'Answer with the reply tool, passing msg_id. The person reads replies in a small box, so keep them short.',
  'kind="routine" is a scheduled task: do it, then reply with the result. kind="system" comes from Clippy itself.',
  'If group is set, the same message went to every clippy listed in recipients: answer only your part,',
  'or call pass with the msg_id when you have nothing to add.',
  'For work longer than a few seconds call set_status working with a short note; never reply just to report progress.',
  'If you cannot continue without the person, call set_status blocked with the question, then reply with it.',
].join(' ')

export const MAX_FILE_BYTES = 25 * 1024 * 1024

/** The part of the hub client the server needs; a fake in tests. */
export interface Hub {
  request(req: Request): Promise<void>
  send(frame: ChannelFrame): void
}

export const TOOLS = [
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

export const ArgsSchemas = {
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

/** Resolves a path and checks it stays inside the workspace. */
export function workspaceFile(path: string, workspace: string): string {
  const root = realpathSync(workspace)
  const full = realpathSync(resolve(root, path))
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error('send_file only sends files inside your workspace')
  }
  return full
}

export async function callTool(
hub: Hub,
workspace: string,
name: string,
args: unknown,
): Promise<string> {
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
