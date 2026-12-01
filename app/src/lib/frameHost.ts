// The parent side of the MCP Apps bridge for an artifact tab's frame
// (docs/ARTIFACTS-PHASE-3.md, C8, and "The spike", Mac). A page speaks
// JSON-RPC 2.0 over postMessage. The host answers only a frame it attached,
// found by the message's source window, looks each method up in one table,
// and lets a call through only with the grant it needs. Every answer is
// built here: nothing from IPC but the page's own state reaches a frame.

import type { ArtifactGrant } from './types.ts'

/** The MCP Apps protocol version the host speaks. */
export const PROTOCOL_VERSION = '2026-01-26'
/** A call bigger than this, as JSON, answers "too large". */
export const MAX_CALL_BYTES = 64 * 1024
/** The most a page keeps with "remember state" (ttyld's `MAX_ARTIFACT_STATE_BYTES`). */
export const MAX_STATE_BYTES = 64 * 1024

/** What the host does for one frame's page: its artifact's grants, and the calls that reach ttyld. */
export interface FramePort {
  /** Whether the artifact holds `grant` now. */
  granted(grant: ArtifactGrant): boolean
  /** Asks the owner for `grant`; true once it's allowed. */
  ask(grant: ArtifactGrant): Promise<boolean>
  message(text: string): Promise<void>
  state(): Promise<Record<string, unknown>>
  setState(key: string, value: unknown): Promise<void>
}

export interface FrameHost {
  /** Answers the frame whose window `window` returns, until the returned function is called. */
  attach(window: () => unknown, port: FramePort): () => void
  /** One message the app's window got: answered when it's a call from an attached frame, else dropped. */
  receive(e: { source: unknown; data: unknown }): Promise<void>
}

/** JSON-RPC error codes the host answers with. */
export const ERROR = {
  tooLarge: -32600,
  notFound: -32601,
  badParams: -32602,
  failed: -32000,
  notGranted: -32001,
  notInitialized: -32002,
} as const

/** One attached frame, for one load of its URL. */
interface Frame {
  window(): unknown
  port: FramePort
  initialized: boolean
  /** The owner's say on each grant this load needed: asked at most once, and a revoke stays a no. */
  decided: Map<ArtifactGrant, Promise<boolean>>
}

type Params = Record<string, unknown>

interface Method {
  /** The grant a call needs, if any. */
  grant: ArtifactGrant | null
  run(params: Params, frame: Frame): unknown
}

class BadParams extends Error {}

const INITIALIZE = 'ui/initialize'

/** Every method a page may call. Anything else, `__proto__` included, is "method not found". */
const METHODS: ReadonlyMap<string, Method> = new Map<string, Method>([
  [
    INITIALIZE,
    {
      grant: null,
      run: (_, frame) => {
        frame.initialized = true
        return {
          protocolVersion: PROTOCOL_VERSION,
          hostInfo: { name: 'ttyl', version: '1' },
          // What a page may ask for. Each still needs the owner's yes.
          hostCapabilities: { message: {}, experimental: { 'ttyl/state': { maxBytes: MAX_STATE_BYTES } } },
          hostContext: { displayMode: 'inline' },
        }
      },
    },
  ],
  [
    'ui/message',
    {
      grant: 'message',
      run: async (p, frame) => {
        await frame.port.message(messageText(p))
        return {}
      },
    },
  ],
  ['ttyl/state/get', { grant: 'state', run: async (_, frame) => ({ state: await frame.port.state() }) }],
  [
    'ttyl/state/set',
    {
      grant: 'state',
      run: async (p, frame) => {
        if (typeof p.key !== 'string' || !p.key) throw new BadParams('key must be a non-empty string')
        if (p.value === undefined) throw new BadParams('value is missing; null removes the key')
        await frame.port.setState(p.key, p.value)
        return {}
      },
    },
  ],
])

/** The methods a page may call, in the order the table lists them. */
export const METHOD_NAMES: readonly string[] = [...METHODS.keys()]

/** The text of a `ui/message`: its text blocks, one after another. */
function messageText(p: Params): string {
  if (p.role !== undefined && p.role !== 'user') throw new BadParams('role must be user')
  const blocks: unknown[] = Array.isArray(p.content) ? p.content : [p.content]
  const texts = blocks.map((b) => {
    const block = b as { type?: unknown; text?: unknown } | null
    if (typeof block !== 'object' || block === null || block.type !== 'text' || typeof block.text !== 'string') {
      throw new BadParams('content must be text')
    }
    return block.text
  })
  const text = texts.join('\n\n').trim()
  if (!text) throw new BadParams('the message is empty')
  return text
}

/** A call's size as UTF-8 JSON; one that isn't JSON counts as too large. */
function size(d: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(d)).length
  } catch {
    return Infinity
  }
}

type Call = { jsonrpc: '2.0'; method: string; id?: string | number; params?: unknown }

function isCall(d: unknown): d is Call {
  if (typeof d !== 'object' || d === null) return false
  const c = d as Record<string, unknown>
  return c.jsonrpc === '2.0' && typeof c.method === 'string' && (c.id === undefined || typeof c.id === 'string' || typeof c.id === 'number')
}

/** Whether the frame may use `grant`, asking the owner the first time this load needs it. */
async function allowed(frame: Frame, grant: ArtifactGrant): Promise<boolean> {
  if (frame.port.granted(grant)) {
    if (!frame.decided.has(grant)) frame.decided.set(grant, Promise.resolve(true))
    return true
  }
  let decided = frame.decided.get(grant)
  if (!decided) {
    decided = frame.port.ask(grant).catch(() => false)
    frame.decided.set(grant, decided)
  }
  return (await decided) && frame.port.granted(grant)
}

/** The reply to one message from an attached frame, or null when it gets none. */
async function answer(frame: Frame, d: unknown): Promise<object | null> {
  if (!isCall(d)) return null
  const { id } = d
  const fail = (code: number, message: string) => (id === undefined ? null : { jsonrpc: '2.0', id, error: { code, message } })
  if (size(d) > MAX_CALL_BYTES) return fail(ERROR.tooLarge, 'too large')
  // Notifications (`ui/notifications/initialized` and the rest) need nothing back.
  if (id === undefined) return null
  const method = METHODS.get(d.method)
  if (!method) return fail(ERROR.notFound, 'method not found')
  if (d.method !== INITIALIZE && !frame.initialized) return fail(ERROR.notInitialized, 'not initialized')
  const params = d.params ?? {}
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return fail(ERROR.badParams, 'params must be an object')
  if (method.grant && !(await allowed(frame, method.grant))) return fail(ERROR.notGranted, `not granted: ${method.grant}`)
  try {
    return { jsonrpc: '2.0', id, result: await method.run(params as Params, frame) }
  } catch (e) {
    // Why ttyld said no stays in the app.
    return e instanceof BadParams ? fail(ERROR.badParams, e.message) : fail(ERROR.failed, 'the call failed')
  }
}

export function createFrameHost(): FrameHost {
  const frames = new Set<Frame>()
  return {
    attach(window, port) {
      const frame: Frame = { window, port, initialized: false, decided: new Map() }
      frames.add(frame)
      return () => void frames.delete(frame)
    },
    async receive(e) {
      const source = e.source
      if (source == null) return
      const frame = [...frames].find((f) => f.window() === source)
      if (!frame) return
      const reply = await answer(frame, e.data)
      // Only to the same frame, still attached: a reply never outlives its load.
      if (reply && frames.has(frame) && frame.window() === source) {
        ;(source as { postMessage(m: unknown, origin: string): void }).postMessage(reply, '*')
      }
    },
  }
}

let shared: FrameHost | null = null

/** The app's host, listening to the window's messages from the first call on. */
export function frameHost(): FrameHost {
  if (!shared) {
    const host = createFrameHost()
    window.addEventListener('message', (e) => void host.receive(e))
    shared = host
  }
  return shared
}
