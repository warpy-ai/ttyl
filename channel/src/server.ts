// The MCP side of the channel: what Claude Code sees. Declares the channel
// and permission-relay capabilities, exposes the reply tools, and forwards
// events from ttyld as `notifications/claude/channel`.
// Contract: https://code.claude.com/docs/en/channels-reference

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { TRUSTED_SENDERS, type Behavior, type EventMeta } from './protocol.ts'
import { INSTRUCTIONS, TOOLS, callTool, memoryRules, toolContent, type Hub, type ToolAnswer } from './tools.ts'

export { INSTRUCTIONS, MAX_FILE_BYTES, workspaceFile, type Hub } from './tools.ts'

const PermissionRequestSchema = z.object({
  method: z.literal('notifications/claude/channel/permission_request'),
  params: z.object({
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
    folder: z.string().optional(),
    changes: z.string().optional(),
    reaches: z.string().optional(),
  }),
})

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

export interface ChannelServer {
  server: Server
  /** Forwards an event from ttyld to the session. */
  deliver(content: string, meta: EventMeta): Promise<void>
  /** Forwards an approval verdict from the app to the session. */
  verdict(requestId: string, behavior: Behavior): Promise<void>
}

/** Runs one mate tool and returns its answer; throws to report an error. */
export type CallTool = (name: string, args: unknown) => Promise<ToolAnswer>

/** Lists the mate tools on an MCP server and answers their calls with `call`. */
export function addTools(server: Server, call: CallTool): void {
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...TOOLS] }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      return { content: toolContent(await call(req.params.name, req.params.arguments ?? {})) }
    } catch (e) {
      return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
    }
  })
}

export function createChannelServer(hub: Hub, opts: { workspace?: string } = {}): ChannelServer {
  const workspace = opts.workspace ?? process.cwd()
  const server = new Server(
    { name: 'ttyl', version: '0.1.0' },
    {
      capabilities: {
        experimental: { 'claude/channel': {}, 'claude/channel/permission': {} },
        tools: {},
      },
      // The tmux engine gives Claude Code the memory folders, and Claude
      // Code gives its MCP servers its environment.
      instructions: [INSTRUCTIONS, ...memoryRules(process.env)].join(' '),
    },
  )

  addTools(server, (name, args) => callTool(hub, workspace, name, args))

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
