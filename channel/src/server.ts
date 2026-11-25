// The MCP side of the channel: what Claude Code sees. Declares the channel
// and permission-relay capabilities, exposes the reply tools, and forwards
// events from clippyd as `notifications/claude/channel`.
// Contract: https://code.claude.com/docs/en/channels-reference

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { TRUSTED_SENDERS, type Behavior, type EventMeta } from './protocol.ts'
import { INSTRUCTIONS, TOOLS, callTool, type Hub } from './tools.ts'

export { INSTRUCTIONS, MAX_FILE_BYTES, workspaceFile, type Hub } from './tools.ts'


const PermissionRequestSchema = z.object({
  method: z.literal('notifications/claude/channel/permission_request'),
  params: z.object({
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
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
      const text = await callTool(hub, workspace, name, args)
      return { content: [{ type: 'text', text }] }
    } catch (e) {
      return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
    }
  })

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
