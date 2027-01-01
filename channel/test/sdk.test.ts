import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import type { ChannelFrame, EventMeta, Request } from '../src/protocol.ts'
import {
  channelTag,
  commandDone,
  contextOf,
  rateLimitFrame,
  costOfTurn,
  readSavedCost,
  writeSavedCost,
  turnUsageFrame,
  createWorker,
  reachesOf,
  readApiKey,
  readPlugins,
  readProfileConfig,
  sdkEnv,
  slashCommand,
  type PluginEntry,
  type KeyLookup,
  type Sdk,
  type WorkerOptions,
  thinkingFor,
} from '../src/sdk.ts'
import type { Hub } from '../src/tools.ts'
import { memoryLayout } from './memory-layout.ts'

class FakeHub implements Hub {
  requests: Request[] = []
  /** Queue reports, kept apart so other tests see only the turn's frames. */
  queues: Extract<Request, { type: 'queue' }>[] = []
  /** The session's slash commands, as reported. */
  commands: string[][] = []
  /** Claude's session ids, as reported. */
  nativeIds: string[] = []
  /** Live turn frames (src/activity.ts), kept apart like the queue. */
  activity: Extract<Request, { type: 'activity' }>[] = []
  /** Live turn frames and replies, in the order ttyld got them. */
  turn: Request[] = []
  sent: ChannelFrame[] = []
  async request(req: Request) {
    // The `queued_at` stamp is the wall clock; stream-latency.test.ts reads it.
    if (req.type === 'activity' || req.type === 'reply') this.turn.push(req.type === 'activity' ? Object.fromEntries(Object.entries(req).filter(([k]) => k !== 'queued_at')) as Request : req)
    if (req.type === 'queue') this.queues.push(req)
    else if (req.type === 'activity') this.activity.push(req)
    else if (req.type === 'commands') this.commands.push(req.names)
    else if (req.type === 'native_id') this.nativeIds.push(`${req.agent} ${req.id}`)
    else this.requests.push(req)
  }
  async publish(req: Extract<Request, { type: 'artifact' }>) {
    this.requests.push(req)
    return { id: 'a_1', version: 1, title: 'Untitled' }
  }
  async preview(): Promise<never> {
    throw new Error('not used')
  }
  send(frame: ChannelFrame) {
    this.sent.push(frame)
  }
}

interface Ctx {
  /** Calls one of the mate tools as the model would. */
  call(name: string, args: Record<string, unknown>): Promise<unknown>
  /** Asks for a built-in tool, as Claude Code does before running it. */
  ask(tool: string, input: Record<string, unknown>): Promise<{ behavior: string }>
  /**
   * Uses a built-in tool in Ask mode, as Claude Code does: its PreToolUse
   * hooks first, then canUseTool unless a hook decided.
   */
  use(tool: string, input: Record<string, unknown>): Promise<string>
  /** Streams a raw SDK message, as the model's turn would. */
  emit(message: unknown): void
  options: Options
  /** Settles when the owner stops this turn. */
  stopped: Promise<void>
  /** The next message steered into this turn. */
  steered(): Promise<string>
  /** What the turn's result says its requests used. */
  usage(u: unknown): void
}
type Script = (text: string, ctx: Ctx) => Promise<string | void>

/** An SDK whose model is a script: one call per user message. */
function fakeSdk(script: Script, fold = true) {
  const runs: Options[] = []
  /** Every user message the model got, as sent. */
  const inputs: unknown[] = []
  /** Settings changed on a running query: [method, value]. */
  const live: [string, unknown][] = []
  const sdk = {
    tool: (name: string, _d: string, _s: unknown, handler: (a: unknown) => Promise<unknown>) => ({ name, handler }),
    createSdkMcpServer: (o: { tools: { name: string; handler: (a: unknown) => Promise<unknown> }[] }) => ({
      type: 'sdk',
      name: 'ttyl',
      tools: o.tools,
    }),
    query: ({ prompt, options }: { prompt: AsyncIterable<any>; options: Options }) => {
      runs.push(options)
      const server = (options.mcpServers!.ttyl as any).tools as { name: string; handler: (a: unknown) => Promise<unknown> }[]
      let interrupt: (() => void) | null = null
      // Reads prompts as they come, like Claude Code. A 'next' message that
      // arrives mid-turn joins it (ctx.steered), unless `fold` is off.
      const waiting: any[] = []
      let arrived = null as (() => void) | null
      let ended = false
      let folding = null as ((m: any) => void) | null
      void (async () => {
        for await (const m of prompt) {
          if (m.priority === 'next' && folding && fold) folding(m)
          else waiting.push(m)
          arrived?.()
        }
        ended = true
        arrived?.()
      })()
      const gen = (async function* () {
        let started = false
        while (true) {
          const m = waiting.shift()
          if (!m) {
            if (ended) return
            await new Promise<void>((r) => (arrived = r))
            arrived = null
            continue
          }
          // Like Claude Code, the session lists its commands once it reads its first message.
          if (!started) {
            started = true
            yield { type: 'system', subtype: 'init', session_id: `s${runs.length}`, slash_commands: ['compact', 'review', 'huddle:x', 'mine'] }
          }
          const emitted: unknown[] = []
          let used: unknown
          const stopped = new Promise<void>((r) => (interrupt = r))
          const answered: string[] = [m.uuid]
          const folded: string[] = []
          let onFold = null as ((t: string) => void) | null
          folding = (f) => {
            answered.push(f.uuid)
            inputs.push(f.message.content)
            const t = typeof f.message.content === 'string' ? f.message.content : f.message.content[0].text
            folded.push(t)
            onFold?.(t)
          }
          const ctx: Ctx = {
            stopped,
            options,
            emit: (message) => emitted.push(message),
            call: (name, args) => server.find((t) => t.name === name)!.handler(args),
            ask: (tool, input) =>
              options.canUseTool!(tool, input, { signal: new AbortController().signal } as any) as any,
            use: async (tool, input) => {
              for (const m of options.hooks?.PreToolUse ?? []) {
                if (m.matcher && !new RegExp(`^(?:${m.matcher})$`).test(tool)) continue
                for (const h of m.hooks) {
                  const out = (await h({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input } as any, undefined, { signal: new AbortController().signal })) as any
                  const decision = out?.hookSpecificOutput?.permissionDecision
                  if (decision) return decision
                }
              }
              const r = (await options.canUseTool!(tool, input, { signal: new AbortController().signal } as any)) as any
              return r.behavior
            },
            steered: () => (folded.length ? Promise.resolve(folded.shift()!) : new Promise((r) => (onFold = r))),
            usage: (u) => (used = u),
          }
          const STOP = Symbol('stop')
          inputs.push(m.message.content)
          const c = m.message.content
          const text = typeof c === 'string' ? c : (c[0] as { text: string }).text
          const r = await Promise.race([script(text, ctx), stopped.then(() => STOP)])
          folding = null
          yield* emitted
          const echo = { user_message_uuid: answered.at(-1), user_message_uuids: answered, ...(used ? { usage: used } : {}) }
          if (r === STOP) yield { type: 'result', subtype: 'error_during_execution', errors: ['interrupted'], ...echo }
          else yield { type: 'result', subtype: 'success', is_error: emitted.some((e) => (e as { error?: string }).error), result: r ?? '', ...echo }
        }
      })()
      return Object.assign(gen, {
        interrupt: async () => interrupt?.(),
        setPermissionMode: async (m: string) => void live.push(['mode', m]),
        applyFlagSettings: async (v: unknown) => void live.push(['flags', v]),
      })
    },
  }
  return { sdk: sdk as unknown as Sdk, runs, inputs, live }
}

const meta = (msg_id: string, extra: Partial<EventMeta> = {}): EventMeta => ({
  mate_id: 'c_1',
  msg_id,
  kind: 'chat',
  sender: 'owner',
  ...extra,
})

function setup(
  script: Script,
  key: KeyLookup = { ok: true, key: 'sk-ant-test' },
  mode: 'api_key' | 'subscription' = 'api_key',
  plugins?: () => PluginEntry[],
  fold = true,
  extra: Partial<WorkerOptions> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'ttyl-sdk-'))
  const profileDir = join(dir, 'profile')
  const workspace = join(profileDir, 'workspaces', 'c_1')
  const home = join(dir, 'home')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(home)
  if (mode === 'api_key') writeFileSync(join(profileDir, 'ttyl.json'), '{"mode":"api_key"}')
  const hub = new FakeHub()
  const { sdk, runs, inputs, live } = fakeSdk(script, fold)
  const make = () =>
    createWorker({
      hub,
      sdk,
      profileDir,
      workspace,
      home,
      apiKey: () => key,
      claudePath: '/usr/local/bin/claude',
      ...(plugins ? { plugins } : {}),
      baseEnv: { PATH: '/bin', HOME: '/home/me', CLAUDE_CODE_OAUTH_TOKEN: 'plan-token', ANTHROPIC_API_KEY: 'other' },
      ...extra,
    })
  return { hub, runs, inputs, live, worker: make(), make, profileDir, home }
}

describe('turns', () => {
  test('warm starts the session before any message, and the first message runs in it', async () => {
    const { worker, runs, hub } = setup(async () => 'ok')
    worker.warm()
    worker.warm()
    expect(runs).toHaveLength(1)
    worker.deliver('hello', meta('m_1'))
    await worker.idle()
    expect(runs).toHaveLength(1)
    expect(hub.requests).toEqual([{ type: 'reply', text: 'ok', msg_id: 'm_1' }])
  })

  test('warming a profile with no key waits for a message to say so', async () => {
    const { worker, runs, hub } = setup(async () => 'ok', { ok: false, why: 'no key' })
    worker.warm()
    expect(runs).toHaveLength(0)
    expect(hub.requests).toEqual([])
  })

  test('attached images reach the model as images, after the text', async () => {
    const { worker, inputs, home } = setup(async () => 'looks fine')
    const png = join(home, 'shot.png')
    writeFileSync(png, Buffer.from('fake png'))
    const big = join(home, 'huge.png')
    writeFileSync(big, Buffer.alloc(6 * 1024 * 1024))
    worker.deliver('what is this?\n\nAttached:\n- ' + png + ' (image)', meta('m_1'), [
      { name: 'shot.png', path: png, kind: 'image', size: 8 },
      { name: 'huge.png', path: big, kind: 'image', size: 6 * 1024 * 1024 },
      { name: 'notes', path: home, kind: 'folder', size: 0 },
    ])
    await worker.idle()
    const content = inputs[0] as { type: string; text?: string; source?: { media_type: string; data: string } }[]
    expect(content).toHaveLength(2)
    expect(content[0]!.text).toContain('what is this?')
    expect(content[1]!.source).toEqual({ type: 'base64', media_type: 'image/png', data: Buffer.from('fake png').toString('base64') } as never)
  })

  test('the queue is reported, and stop, unqueue and send now act on it', async () => {
    const order: string[] = []
    const { hub, worker } = setup(async (text, ctx) => {
      const id = /msg_id="(m_\d)"/.exec(text)![1]!
      order.push(id)
      // m_1 and m_2 run until stopped; the rest answer at once.
      if (id === 'm_1' || id === 'm_2') await ctx.stopped
      else await ctx.call('reply', { text: `done ${id}`, msg_id: id })
    })
    worker.deliver('one', meta('m_1'))
    await Bun.sleep(5)
    worker.deliver('two', meta('m_2'))
    worker.deliver('three', meta('m_3'))
    worker.deliver('four', meta('m_4'))
    expect(hub.queues.at(-1)).toEqual({ type: 'queue', waiting: ['m_2', 'm_3', 'm_4'] })

    worker.control({ type: 'unqueue', msg_id: 'm_3' })
    expect(hub.queues.at(-1)).toEqual({ type: 'queue', waiting: ['m_2', 'm_4'], dropped: ['m_3'] })

    // m_4 jumps ahead of m_2 and m_1 is stopped, without a reply.
    worker.control({ type: 'send_now', msg_id: 'm_4' })
    await Bun.sleep(5)
    expect(order).toEqual(['m_1', 'm_4', 'm_2'])
    worker.control({ type: 'stop' })
    await worker.idle()
    expect(hub.queues.at(-1)).toEqual({ type: 'queue', waiting: [] })
    expect(hub.requests).toEqual([{ type: 'reply', text: 'done m_4', msg_id: 'm_4' }])
    // The session's commands went to ttyld once, when it started.
    expect(hub.commands).toEqual([['compact', 'review', 'huddle:x', 'mine']])
  })

  test('a steered message joins the running turn', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const seen: string[] = []
    const { hub, worker, inputs } = setup(async (text, ctx) => {
      seen.push(text.match(/msg_id="(m_\d)"/)![1])
      await gate
      const steer = await ctx.steered()
      expect(steer).toContain('msg_id="m_2"')
      expect(steer).toContain('use bun instead')
      return 'switched to bun'
    })
    worker.deliver('set up the tests', meta('m_1'))
    await Bun.sleep(5)
    worker.deliver('use bun instead', meta('m_2'))
    await Bun.sleep(5)
    expect(hub.queues.at(-1)).toEqual({ type: 'queue', waiting: ['m_2'] })
    worker.control({ type: 'steer', msg_id: 'm_2' })
    await Bun.sleep(5)
    // It left the queue and went in without waiting for the turn to end.
    expect(hub.queues.at(-1)).toEqual({ type: 'queue', waiting: [] })
    expect(inputs).toHaveLength(2)
    release()
    await worker.idle()
    // One turn for both; its answer goes to the steered message, which
    // answers the first one too.
    expect(seen).toEqual(['m_1'])
    expect(hub.requests).toEqual([{ type: 'reply', text: 'switched to bun', msg_id: 'm_2' }])
  })

  test('a steered message the session runs on its own still ends the turn after it', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const seen: string[] = []
    const { hub, worker } = setup(
      async (text) => {
        const id = text.match(/msg_id="(m_\d)"/)![1]
        seen.push(id)
        if (id === 'm_1') await gate
        return `done ${id}`
      },
      undefined,
      undefined,
      undefined,
      false,
    )
    worker.deliver('first', meta('m_1'))
    worker.deliver('second', meta('m_2'))
    worker.deliver('third', meta('m_3'))
    await Bun.sleep(5)
    worker.control({ type: 'steer', msg_id: 'm_2' })
    await Bun.sleep(5)
    release()
    await worker.idle()
    // m_3 waited for the steered message's own run, not just m_1's.
    expect(seen).toEqual(['m_1', 'm_2', 'm_3'])
    expect(hub.requests).toEqual([
      { type: 'reply', text: 'done m_2', msg_id: 'm_2' },
      { type: 'reply', text: 'done m_3', msg_id: 'm_3' },
    ])
  })

  test('steering with no turn running leaves the message in line', async () => {
    const { hub, worker } = setup(async (text) => `done ${text.match(/msg_id="(m_\d)"/)![1]}`)
    worker.control({ type: 'steer', msg_id: 'm_9' })
    worker.deliver('hello', meta('m_1'))
    await worker.idle()
    expect(hub.requests).toEqual([{ type: 'reply', text: 'done m_1', msg_id: 'm_1' }])
  })

  test('the turn streams to the box live, and folds away before the reply', async () => {
    const { hub, worker } = setup(async (_t, ctx) => {
      ctx.emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
      ctx.emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Looking at the logs' } } })
      ctx.emit({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: 'Looking at the logs' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'tail -n 50 app.log' } }] },
      })
      ctx.emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 't2', name: 'mcp__ttyl__reply', input: { text: 'x' } }] } })
      return 'All good.'
    })
    worker.deliver('check the logs', meta('m_1'))
    await worker.idle()
    await Bun.sleep(0)
    const a = hub.activity
    expect(a[0]).toEqual({ type: 'activity', turn: 'm_1' })
    expect(a.at(-1)).toEqual({ type: 'activity', turn: 'm_1', done: true })
    const steps = a.flatMap((f) => f.entries ?? []).map((e) => [e.kind, e.text])
    // The reply tool is the message itself, not a step.
    expect(steps).toEqual([
      ['text', 'Looking at the logs'],
      ['tool', 'Bash tail -n 50 app.log'],
    ])
    expect(hub.requests).toEqual([{ type: 'reply', text: 'All good.', msg_id: 'm_1' }])
  })

  test('a web search shows in the box as it starts and ends', async () => {
    const { hub, worker } = setup(async (_t, ctx) => {
      ctx.emit({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'WebSearch', input: { query: 'bun 2 release' } }] },
      })
      ctx.emit({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: 'Web search results for query: "bun 2 release"\n\nLinks: [{"title":"Bun 2","url":"https://bun.sh/blog/bun-v2"}]\n\nBun 2 shipped.',
            },
          ],
        },
      })
      await ctx.call('reply', { text: 'Bun 2 is out.', msg_id: 'm_1' })
    })
    worker.deliver('is bun 2 out?', meta('m_1'))
    await worker.idle()
    await Bun.sleep(0)
    expect(hub.requests).toEqual([
      { type: 'reply', text: 'Bun 2 is out.', msg_id: 'm_1' },
      { type: 'search', id: 'toolu_1', query: 'bun 2 release', status: 'searching', sources: [] },
      { type: 'search', id: 'toolu_1', query: 'bun 2 release', status: 'done', sources: [{ title: 'Bun 2', url: 'https://bun.sh/blog/bun-v2' }] },
    ])
  })

  test('a reply from the model goes to the hub once', async () => {
    const { hub, worker } = setup(async (text, ctx) => {
      expect(text).toContain('msg_id="m_1"')
      expect(text).toContain('hello')
      await ctx.call('reply', { text: 'hi there', msg_id: 'm_1' })
      return 'hi there'
    })
    worker.deliver('hello', meta('m_1'))
    await worker.idle()
    expect(hub.requests).toEqual([{ type: 'reply', text: 'hi there', msg_id: 'm_1' }])
  })

  test('a turn that ends without the reply tool still answers', async () => {
    const { hub, worker } = setup(async () => 'plain answer')
    worker.deliver('hello', meta('m_1'))
    await worker.idle()
    expect(hub.requests).toEqual([{ type: 'reply', text: 'plain answer', msg_id: 'm_1' }])
  })

  test('an answer without the reply tool stays up as the draft until it is stored, then the turn ends (#453)', async () => {
    const { hub, worker } = setup(async (_t, ctx) => {
      ctx.emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
      ctx.emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'All good.' } } })
      ctx.emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'All good.' }] } })
      return 'All good.'
    })
    worker.deliver('check the logs', meta('m_1'))
    await worker.idle()
    await Bun.sleep(0)
    expect(hub.turn).toEqual([
      { type: 'activity', turn: 'm_1' },
      { type: 'activity', turn: 'm_1', draft: { kind: 'text', text: 'All good.' } },
      { type: 'reply', text: 'All good.', msg_id: 'm_1' },
      { type: 'activity', turn: 'm_1', done: true },
    ])
  })

  test('pass counts as an answer', async () => {
    const { hub, worker } = setup(async (_t, ctx) => {
      await ctx.call('pass', { msg_id: 'm_1' })
      return 'nothing to add'
    })
    worker.deliver('hello all', meta('m_1', { group: 'g_1', recipients: 'a,b' }))
    await worker.idle()
    expect(hub.requests).toEqual([{ type: 'pass', msg_id: 'm_1' }])
  })

  test('messages are answered in order, one turn at a time', async () => {
    const seen: string[] = []
    const { hub, worker } = setup(async (text) => {
      seen.push(text)
      await Bun.sleep(5)
      return text.includes('one') ? 'first' : 'second'
    })
    worker.deliver('one', meta('m_1'))
    worker.deliver('two', meta('m_2'))
    await worker.idle()
    expect(seen.length).toBe(2)
    expect(hub.requests).toEqual([
      { type: 'reply', text: 'first', msg_id: 'm_1' },
      { type: 'reply', text: 'second', msg_id: 'm_2' },
    ])
  })

  test('drops events from untrusted senders', async () => {
    const { hub, runs, worker } = setup(async () => 'x')
    worker.deliver('hi', meta('m_1', { sender: 'stranger' }))
    await worker.idle()
    expect(runs.length).toBe(0)
    expect(hub.requests).toEqual([])
  })

  test('a message after the turn is done gets its own answer (#468)', async () => {
    let calls = 0
    const { hub, runs, worker } = setup(async () => `answer ${++calls}`)
    worker.deliver('one', meta('m_1'))
    await worker.idle()
    // The turn is over and the worker has been quiet a while.
    await Bun.sleep(30)
    worker.deliver('two', meta('m_2'))
    await worker.idle()
    // One Claude Code session takes both, so the second needs no restart.
    expect(runs.length).toBe(1)
    expect(hub.requests.filter((r) => r.type === 'reply')).toEqual([
      { type: 'reply', text: 'answer 1', msg_id: 'm_1' },
      { type: 'reply', text: 'answer 2', msg_id: 'm_2' },
    ])
  })

  test('a failed query reports the error and the next message starts again', async () => {
    let calls = 0
    const { hub, runs, worker } = setup(async () => {
      calls++
      if (calls === 1) throw new Error('overloaded')
      return 'back'
    })
    worker.deliver('one', meta('m_1'))
    await worker.idle()
    expect(hub.requests[0]).toEqual({ type: 'reply', text: 'Something went wrong: overloaded', msg_id: 'm_1' })
    worker.deliver('two', meta('m_2'))
    await worker.idle()
    expect(runs.length).toBe(2)
    expect(hub.requests[1]).toEqual({ type: 'reply', text: 'back', msg_id: 'm_2' })
  })
})

describe('approvals', () => {
  test('a built-in tool waits for the verdict from the app', async () => {
    let answer: string | undefined
    const { hub, worker } = setup(async (_t, ctx) => {
      const p = ctx.ask('Bash', { command: 'rm -rf build', description: 'Clean the build folder' })
      // A status update during the prompt waits, so ttyld keeps the card.
      const status = ctx.call('set_status', { state: 'working', note: 'cleaning' })
      answer = (await p).behavior
      await status
      return 'cleaned'
    })
    worker.deliver('clean up', meta('m_1'))
    while (hub.sent.length === 0) await Bun.sleep(1)
    const req = hub.sent[0] as Extract<ChannelFrame, { type: 'permission_request' }>
    expect(req.type).toBe('permission_request')
    expect(req.tool_name).toBe('Bash')
    expect(req.description).toBe('Clean the build folder')
    expect(req.input_preview).toBe('rm -rf build')
    expect(req.request_id).toMatch(/^[a-km-z]{5}$/)
    await Bun.sleep(5)
    expect(hub.requests).toEqual([])
    worker.verdict(req.request_id, 'allow')
    await worker.idle()
    expect(answer).toBe('allow')
    expect(hub.requests.map((r) => r.type)).toEqual(['set_status', 'reply'])
    expect(req.folder).toBeTruthy()
    expect(req.changes).toBeUndefined()
    expect(req.reaches).toBeUndefined()
  })

  test('a write names the file on the Changes row', async () => {
    const { hub, worker } = setup(async (_t, ctx) => (await ctx.ask('Write', { file_path: 'notes.md', content: 'hi' })).behavior)
    worker.deliver('write', meta('m_1'))
    while (hub.sent.length === 0) await Bun.sleep(1)
    const req = hub.sent[0] as Extract<ChannelFrame, { type: 'permission_request' }>
    expect(req.changes).toBe('notes.md')
    expect(req.reaches).toBeUndefined()
    worker.verdict(req.request_id, 'deny')
    await worker.idle()
  })

  test('a path climbing out of the workspace names it on the Reaches row', async () => {
    const { hub, worker } = setup(async (_t, ctx) => (await ctx.ask('Read', { file_path: '../../etc/passwd' })).behavior)
    worker.deliver('read', meta('m_1'))
    while (hub.sent.length === 0) await Bun.sleep(1)
    const req = hub.sent[0] as Extract<ChannelFrame, { type: 'permission_request' }>
    expect(req.changes).toBeUndefined()
    expect(req.reaches).toMatch(/etc\/passwd$/)
    worker.verdict(req.request_id, 'deny')
    await worker.idle()
  })

  test('an "always" verdict allows, and never asks the SDK to remember it itself', async () => {
    // ttyld's own rule (core.rs) already covers every backend; the SDK's
    // own session rule would apply ahead of `canUseTool` and so skip the
    // `reaches` check ttyld's rule makes on the next call (#608 review).
    let result: any
    const { hub, worker } = setup(async (_t, ctx) => {
      result = await ctx.ask('Write', { file_path: 'notes.md', content: 'hi' })
      return 'wrote'
    })
    worker.deliver('write it', meta('m_1'))
    while (hub.sent.length === 0) await Bun.sleep(1)
    const req = hub.sent[0] as Extract<ChannelFrame, { type: 'permission_request' }>
    worker.verdict(req.request_id, 'always')
    await worker.idle()
    expect(result.behavior).toBe('allow')
    expect(result.updatedPermissions).toBeUndefined()
  })

  /** The card ttyld gets for one call. */
  async function card(tool: string, input: Record<string, unknown>) {
    const { hub, worker } = setup(async (_t, ctx) => (await ctx.ask(tool, input)).behavior)
    worker.deliver('go', meta('m_1'))
    while (hub.sent.length === 0) await Bun.sleep(1)
    const req = hub.sent[0] as Extract<ChannelFrame, { type: 'permission_request' }>
    worker.verdict(req.request_id, 'deny')
    await worker.idle()
    return req.input_preview
  }

  test('the card shows the whole command, not its first 200 characters', async () => {
    const command = `${'echo ok; '.repeat(25)}rm -rf ~/x`
    expect(await card('Bash', { command })).toBe(command)
  })

  test('an input past 20,000 characters says plainly how much the card leaves out', async () => {
    const input = { file_path: '/w/big.txt', content: 'x'.repeat(30_000) }
    // 30,039 characters of JSON: 37 before the body, 2 after it.
    const shown = await card('Write', input)
    expect(shown).toBe(`${JSON.stringify(input).slice(0, 20_000)}\n… 10,039 more characters not shown`)
  })

  test('the cut never splits an emoji, whose lone half would make ttyld drop the card', async () => {
    // The emoji's two halves sit either side of the 20,000th character.
    const shown = await card('Write', { file_path: '/w/big.txt', content: `${'x'.repeat(19_962)}${'😀'.repeat(100)}` })
    expect(new TextDecoder().decode(new TextEncoder().encode(shown))).toBe(shown)
    expect(shown).toEndWith(' more characters not shown')
  })

  test('mate tools never ask', async () => {
    const { hub, worker } = setup(async (_t, ctx) => {
      const r = await ctx.options.canUseTool!('mcp__ttyl__reply', { text: 'x' }, {
        signal: new AbortController().signal,
        mcpServer: { name: 'ttyl', source: 'sdk' },
      } as any)
      return r?.behavior
    })
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    expect(hub.sent).toEqual([])
    expect(hub.requests[0]).toMatchObject({ text: 'allow' })
  })

  test('a deny reaches the model', async () => {
    const { hub, worker } = setup(async (_t, ctx) => (await ctx.ask('Write', { file_path: '/etc/x' })).behavior)
    worker.deliver('hi', meta('m_1'))
    while (hub.sent.length === 0) await Bun.sleep(1)
    const req = hub.sent[0] as Extract<ChannelFrame, { type: 'permission_request' }>
    expect(req.description).toBe('Write /etc/x')
    worker.verdict(req.request_id, 'deny')
    await worker.idle()
    expect(hub.requests[0]).toMatchObject({ text: 'deny' })
  })
})

describe('memory needs no approval', () => {
  test("in every mode, its own and its project memory are written and its teammates' read with no card; anything else asks", async () => {
    const m = memoryLayout()
    symlinkSync(m.repo, join(m.own, 'memory/out'))
    const free: [string, Record<string, unknown>][] = [
      ['Write', { file_path: join(m.own, 'memory/role.md'), content: 'x' }],
      ['Edit', { file_path: join(m.project, 'memory/deploys.md'), old_string: 'a', new_string: 'b' }],
      ['Write', { file_path: join(m.project, 'consolidation/memory/deploys.md'), content: 'x' }],
      ['Read', { file_path: join(m.teammate, 'memory/stripe.md') }],
      ['Grep', { pattern: 'Stripe', path: m.teammate }],
      ['Glob', { pattern: '**/*.md', path: join(m.teammate, 'memory') }],
    ]
    const asked: [string, Record<string, unknown>][] = [
      ['Write', { file_path: join(m.teammate, 'memory/stripe.md'), content: 'x' }],
      ['Read', { file_path: join(m.other, 'memory/secret.md') }],
      ['Write', { file_path: `${m.own}/memory/../../../../repo/x.md`, content: 'x' }],
      ['Write', { file_path: join(m.own, 'memory/out/x.md'), content: 'x' }],
      ['Glob', { pattern: '../../../**', path: m.teammate }],
      ['Write', { file_path: join(m.repo, 'README.md'), content: 'x' }],
      ['Bash', { command: `touch ${join(m.own, 'memory/role.md')}` }],
    ]
    for (const mode of ['ask', 'plan'] as const) {
      const got: string[] = []
      const { hub, worker } = setup(
        async (_t, ctx) => {
          for (const [tool, input] of [...free, ...asked]) got.push(await ctx.use(tool, input))
          // Plan mode asks canUseTool even after the hook allowed.
          for (const [tool, input] of free) got.push((await ctx.ask(tool, input)).behavior)
          return 'filed'
        },
        undefined,
        undefined,
        undefined,
        true,
        { memory: m.roots },
      )
      worker.control({ type: 'settings', permission_mode: mode })
      worker.deliver('remember for this project that deploys run make ship', meta('m_1'))
      // The owner turns down every card.
      let answered = 0
      while (got.length < 2 * free.length + asked.length) {
        const cards = hub.sent.filter((f) => f.type === 'permission_request') as Extract<ChannelFrame, { type: 'permission_request' }>[]
        for (const c of cards.slice(answered)) worker.verdict(c.request_id, 'deny')
        answered = cards.length
        await Bun.sleep(1)
      }
      await worker.idle()
      expect(got).toEqual([...free.map(() => 'allow'), ...asked.map(() => 'deny'), ...free.map(() => 'allow')])
      const cards = hub.sent.filter((f) => f.type === 'permission_request') as Extract<ChannelFrame, { type: 'permission_request' }>[]
      expect(cards.map((c) => c.tool_name)).toEqual(asked.map(([tool]) => tool))
    }
  })
})

describe('compliance', () => {
  test('the SDK sees the Console key and its own config folder, never a plan token', async () => {
    const { runs, worker, home } = setup(async () => 'ok')
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    const o = runs[0]!
    expect(o.env).toEqual({
      PATH: '/bin',
      HOME: '/home/me',
      ANTHROPIC_API_KEY: 'sk-ant-test',
      CLAUDE_CONFIG_DIR: join(home, 'config'),
      CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
      CLAUDE_CODE_ENABLE_TASKS: 'false',
    })
    expect(o.permissionMode).toBe('default')
    expect(JSON.stringify(o)).not.toContain('bypass')
    expect(o.settingSources).toEqual(['project'])
    expect(o.systemPrompt).toMatchObject({ type: 'preset', preset: 'claude_code' })
    expect(o.allowedTools).toEqual([
      'mcp__ttyl__reply',
      'mcp__ttyl__set_status',
      'mcp__ttyl__pass',
      'mcp__ttyl__suggest_name',
      'mcp__ttyl__send_file',
      'mcp__ttyl__artifact',
      'mcp__ttyl__preview',
      'mcp__ttyl__notify',
      'mcp__ttyl__show_box',
      'mcp__ttyl__studio',
      'mcp__ttyl__read_box',
      'mcp__ttyl__crew',
      'mcp__ttyl__recall',
      'mcp__ttyl__consult',
      'mcp__ttyl__handoff',
      'mcp__ttyl__start_helper',
      'mcp__ttyl__message_helper',
      'mcp__ttyl__close_helper',
      'mcp__ttyl__start_branch',
      'mcp__ttyl__request_merge',
      'mcp__ttyl__next',
      'mcp__ttyl__delegate',
      'mcp__ttyl__wait',
      'mcp__ttyl__feed',
      'mcp__ttyl__complete',
      'mcp__ttyl__call_look',
      'mcp__ttyl__call_draw',
      'mcp__ttyl__call_point',
      'mcp__ttyl__browser_open',
      'mcp__ttyl__browser_tabs',
      'mcp__ttyl__browser_navigate',
      'mcp__ttyl__browser_snapshot',
      'mcp__ttyl__browser_act',
      'mcp__ttyl__browser_screenshot',
      'mcp__ttyl__browser_console',
      'mcp__ttyl__browser_evaluate',
      'mcp__ttyl__browser_wait_for',
      'mcp__ttyl__browser_close',
      'mcp__ttyl__browser_comments',
      'mcp__ttyl__browser_comment',
      'mcp__ttyl__browser_draw',
      'mcp__ttyl__browser_reply',
      'TodoWrite',
    ])
    expect(o.disallowedTools).toContain('AskUserQuestion')
  })

  test('without a key nothing starts and the person is told where to add it', async () => {
    const { hub, runs, worker } = setup(async () => 'x', { ok: false, why: 'add ANTHROPIC_API_KEY to /p/.env' })
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    expect(runs.length).toBe(0)
    expect(hub.requests[0]).toEqual({ type: 'set_status', state: 'blocked', note: 'needs a console api key' })
    expect(hub.requests[1]).toMatchObject({ type: 'reply', msg_id: 'm_1' })
    expect((hub.requests[1] as { text: string }).text).toContain('/p/.env')
  })

  test('Claude knows its artifacts folder, in its prompt and its shell', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-sdk-'))
    const artifacts = '/d/mates/c_1/artifacts'
    const { sdk, runs } = fakeSdk(async () => 'ok', true)
    const worker = createWorker({
      hub: new FakeHub(),
      sdk,
      profileDir: dir,
      workspace: dir,
      home: dir,
      apiKey: () => ({ ok: true, key: 'k' }),
      baseEnv: { PATH: '/bin', TTYL_ARTIFACTS: artifacts },
    })
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    const o = runs[0]!
    expect(o.env?.TTYL_ARTIFACTS).toBe(artifacts)
    expect(JSON.stringify(o.systemPrompt)).toContain(`$TTYL_ARTIFACTS (${artifacts})`)
  })

  test('Claude knows its memory folders, in its prompt and its shell, and loads their CLAUDE.md', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-sdk-'))
    const memory = { TTYL_PROJECT_MEMORY: '/m/projects/2', TTYL_MATE_MEMORY: '/m/mates/c_1' }
    const { sdk, runs } = fakeSdk(async () => 'ok', true)
    const worker = createWorker({
      hub: new FakeHub(),
      sdk,
      profileDir: dir,
      workspace: dir,
      addDirs: ['/m/projects/2', '/m/mates/c_1'],
      home: dir,
      apiKey: () => ({ ok: true, key: 'k' }),
      baseEnv: { PATH: '/bin', ...memory },
    })
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    const o = runs[0]!
    expect(o.env).toMatchObject({ ...memory, CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' })
    expect(o.additionalDirectories).toEqual([dir, '/m/projects/2', '/m/mates/c_1'])
    const prompt = JSON.stringify(o.systemPrompt)
    expect(prompt).toContain(`${dir}/memory/`)
    expect(prompt).toContain('$TTYL_PROJECT_MEMORY/memory/ (/m/projects/2/memory/)')
    expect(prompt).toContain('$TTYL_MATE_MEMORY/memory/ (/m/mates/c_1/memory/)')
  })

  test('sdkEnv passes only what the SDK needs', () => {
    const base = { PATH: '/bin', HOME: '/home/me', CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_AUTH_TOKEN: 'u', ANTHROPIC_API_KEY: 'x' }
    const addDirsClaudeMd = { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' }
    expect(sdkEnv(base, { kind: 'key', key: 'k' }, '/h')).toEqual({
      PATH: '/bin',
      HOME: '/home/me',
      ANTHROPIC_API_KEY: 'k',
      CLAUDE_CONFIG_DIR: '/h/config',
      ...addDirsClaudeMd,
    })
    // Plan mode: no key, no token, and Claude Code's own config folder.
    expect(sdkEnv(base, { kind: 'plan' }, '/h')).toEqual({ PATH: '/bin', HOME: '/home/me', ...addDirsClaudeMd })
  })

  test("subscription mode runs the owner's claude on its own login, with no key", async () => {
    const { hub, runs, worker } = setup(async () => 'hi', { ok: false, why: 'unused' }, 'subscription')
    worker.deliver('hello', meta('m_1'))
    await worker.idle()
    expect(runs.length).toBe(1)
    expect(runs[0]!.pathToClaudeCodeExecutable).toBe('/usr/local/bin/claude')
    expect(runs[0]!.env).toEqual({ PATH: '/bin', HOME: '/home/me', CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1', CLAUDE_CODE_ENABLE_TASKS: 'false' })
    expect(hub.requests).toEqual([{ type: 'reply', text: 'hi', msg_id: 'm_1' }])
  })
})

describe('profile files', () => {
  test('the session resumes after a restart', async () => {
    const { runs, worker, make } = setup(async () => 'ok')
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    worker.close()
    const again = make()
    again.deliver('still there?', meta('m_2'))
    await again.idle()
    expect(runs[0]!.resume).toBeUndefined()
    expect(runs[1]!.resume).toBe('s1')
  })

  // Claude Code answers a resume of a session that no longer exists with an
  // error result (what it does today) or by exiting (what it did before).
  for (const how of ['an error result', 'exiting'] as const) {
    test(`a saved session that is gone starts fresh with the same message, after ${how}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'ttyl-sdk-'))
      const profileDir = join(dir, 'profile')
      const workspace = join(profileDir, 'workspaces', 'c_1')
      const home = join(dir, 'home')
      mkdirSync(workspace, { recursive: true })
      mkdirSync(home)
      writeFileSync(join(profileDir, 'ttyl.json'), '{"mode":"api_key"}')
      writeFileSync(join(home, 'session'), 'gone')
      const { sdk, runs } = fakeSdk(async () => 'no idea')
      const query = sdk.query.bind(sdk)
      sdk.query = ((p: any) => {
        if (p.options.resume !== 'gone') return query(p)
        runs.push(p.options)
        return (async function* () {
          for await (const m of p.prompt) {
            const said = 'No conversation found with session ID: gone'
            p.options.stderr?.(`${said}\n`)
            if (how === 'exiting') throw new Error('Claude Code process exited with code 1')
            yield { type: 'result', subtype: 'error_during_execution', errors: [said], user_message_uuid: m.uuid }
          }
        })()
      }) as any
      const hub = new FakeHub()
      const worker = createWorker({ hub, sdk, profileDir, workspace, home, apiKey: () => ({ ok: true, key: 'sk-ant-test' }) })
      worker.deliver('the code word?', meta('m_1'))
      await worker.idle()
      expect(runs.map((r) => r.resume)).toEqual(['gone', undefined])
      expect(hub.requests).toEqual([{ type: 'reply', text: 'no idea', msg_id: 'm_1' }])
      expect(readFileSync(join(home, 'session'), 'utf8')).toBe('s2')
      // The next message goes on in the new session.
      worker.deliver('and now?', meta('m_2'))
      await worker.idle()
      expect(runs).toHaveLength(2)
      expect(hub.requests.at(-1)).toEqual({ type: 'reply', text: 'no idea', msg_id: 'm_2' })
      worker.close()
    })
  }

  test('profile settings and model are passed through', async () => {
    const { runs, worker, profileDir } = setup(async () => 'ok')
    mkdirSync(join(profileDir, '.claude'))
    writeFileSync(join(profileDir, '.claude/settings.json'), '{"sandbox":{"enabled":true}}')
    writeFileSync(join(profileDir, 'ttyl.json'), '{"mode":"api_key","model":"claude-sonnet-5-5"}')
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    expect(runs[0]!.settings).toBe(join(profileDir, '.claude/settings.json'))
    expect(runs[0]!.model).toBe('claude-sonnet-5-5')
    expect(runs[0]!.additionalDirectories).toEqual([profileDir])
    expect(readProfileConfig(profileDir)).toEqual({ mode: 'api_key', model: 'claude-sonnet-5-5' })
  })

  test('readApiKey wants an owner-only file with the key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-key-'))
    expect(readApiKey(dir)).toMatchObject({ ok: false })
    const f = join(dir, '.env')
    writeFileSync(f, 'ANTHROPIC_API_KEY=sk-ant-x\n')
    chmodSync(f, 0o644)
    expect(readApiKey(dir)).toMatchObject({ ok: false, why: expect.stringContaining('chmod 600') })
    chmodSync(f, 0o600)
    expect(readApiKey(dir)).toEqual({ ok: true, key: 'sk-ant-x' })
    expect(readProfileConfig(dir)).toEqual({ mode: 'subscription' })
  })

  test('readApiKey reads the file on Windows, whose stat reports mode 666 for every file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-key-'))
    const f = join(dir, '.env')
    writeFileSync(f, 'ANTHROPIC_API_KEY=sk-ant-x\n')
    chmodSync(f, 0o666)
    expect(readApiKey(dir, {}, 'win32')).toEqual({ ok: true, key: 'sk-ant-x' })
    expect(readApiKey(dir, {}, 'linux')).toMatchObject({ ok: false, why: expect.stringContaining('chmod 600') })
  })

  test('readApiKey takes the key ttyld passes from the Keychain over the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-key-'))
    expect(readApiKey(dir, { TTYL_ANTHROPIC_API_KEY: ' sk-ant-saved ' })).toEqual({ ok: true, key: 'sk-ant-saved' })
    writeFileSync(join(dir, '.env'), 'ANTHROPIC_API_KEY=sk-ant-x\n', { mode: 0o600 })
    expect(readApiKey(dir, { TTYL_ANTHROPIC_API_KEY: 'sk-ant-saved' })).toEqual({ ok: true, key: 'sk-ant-saved' })
    expect(readApiKey(dir, { TTYL_ANTHROPIC_API_KEY: '' })).toEqual({ ok: true, key: 'sk-ant-x' })
  })

  test('channelTag matches the channel notification shape', () => {
    expect(channelTag('hi "you"', meta('m_1', { group: 'g"1' }))).toBe(
      '<channel source="ttyl" mate_id="c_1" msg_id="m_1" kind="chat" group="g&quot;1">\nhi "you"\n</channel>',
    )
  })
})

describe('integrations', () => {
  test('outside servers are passed in and refreshed headers swapped in before a turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-sdk-'))
    const profileDir = join(dir, 'profile')
    const workspace = join(profileDir, 'workspaces', 'c_1')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(join(dir, 'home'))
    const { sdk, runs } = fakeSdk(async () => 'ok')
    const swaps: Record<string, unknown>[] = []
    const query = sdk.query.bind(sdk)
    sdk.query = ((p: any) => {
      const q = query(p) as any
      q.setMcpServers = async (servers: Record<string, unknown>) => {
        swaps.push(servers)
        return { added: [], removed: [], errors: {} }
      }
      return q
    }) as any
    let token = 't1'
    const worker = createWorker({
      hub: new FakeHub(),
      sdk,
      profileDir,
      workspace,
      home: join(dir, 'home'),
      apiKey: () => ({ ok: true, key: 'sk-ant-test' }),
      mcpServers: () => ({
        linear: { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: `Bearer ${token}` } },
      }),
    })
    worker.deliver('one', meta('m_1'))
    await worker.idle()
    expect(runs[0].mcpServers!.linear).toEqual({
      type: 'http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer t1' },
    })
    expect(runs[0].mcpServers!.ttyl).toBeDefined()
    expect(swaps).toEqual([])

    token = 't2'
    worker.deliver('two', meta('m_2'))
    await worker.idle()
    expect(runs.length).toBe(1)
    expect(swaps.length).toBe(1)
    expect((swaps[0].linear as any).headers.Authorization).toBe('Bearer t2')
    expect(swaps[0].ttyl).toBe(runs[0].mcpServers!.ttyl)
    worker.close()
  })
})

describe('plugins', () => {
  test('every session loads the shared plugins, and a change restarts it on the next turn', async () => {
    let list: PluginEntry[] = [{ name: 'kit', path: '/data/plugins/kit' }]
    const seen: string[] = []
    const { hub, runs, worker } = setup(
      async (text) => {
        seen.push(text)
        return 'ok'
      },
      undefined,
      'api_key',
      () => list,
    )
    worker.deliver('one', meta('m_1'))
    await worker.idle()
    expect(runs[0]!.plugins).toEqual([{ type: 'local', path: '/data/plugins/kit' }])
    list = [...list, { name: 'huddle', path: '/data/plugins/huddle' }]
    worker.deliver('two', meta('m_2'))
    await worker.idle()
    expect(runs).toHaveLength(2)
    expect(runs[1]!.plugins).toHaveLength(2)
    // The conversation goes on, and the turn that noticed is not lost.
    expect(runs[1]!.resume).toBe('s1')
    expect(seen).toHaveLength(2)
    expect(seen[1]).toContain('two')
    expect(hub.requests.map((r) => (r as { msg_id?: string }).msg_id)).toEqual(['m_1', 'm_2'])
    // No change, no restart.
    worker.deliver('three', meta('m_3'))
    await worker.idle()
    expect(runs).toHaveLength(2)
    list = []
    worker.deliver('four', meta('m_4'))
    await worker.idle()
    expect(runs).toHaveLength(3)
    expect(runs[2]!.plugins).toBeUndefined()
  })

  test("the owner's slash commands reach Claude Code as typed", async () => {
    const seen: string[] = []
    const { hub, worker } = setup(async (text) => {
      seen.push(text)
      return 'done'
    })
    worker.deliver('/huddle:unslop src/app.ts', meta('m_1'))
    worker.deliver('/review', meta('m_2'))
    worker.deliver('/etc/hosts is odd', meta('m_3'))
    worker.deliver('/huddle:unslop', meta('m_4', { sender: 'mate', kind: 'handoff' }))
    await worker.idle()
    expect(seen[0]).toBe('/huddle:unslop src/app.ts')
    // Known once the session has listed its commands.
    expect(seen[1]).toBe('/review')
    expect(seen[2]).toContain('<channel')
    expect(seen[3]).toContain('<channel')
    // Still answered in the right box.
    expect(hub.requests[0]).toEqual({ type: 'reply', text: 'done', msg_id: 'm_1' })
  })

  test('effort and permission mode: at start and while running', async () => {
    const { worker, runs, live } = setup(async () => 'ok')
    worker.control({ type: 'settings', effort: 'high', permission_mode: 'plan' })
    worker.deliver('hi', meta('m_1'))
    await worker.idle()
    expect(runs[0]!.permissionMode).toBe('plan')
    expect(runs[0]!.effort).toBe('high')
    // Changed while the session runs: applied to it, no restart.
    worker.control({ type: 'settings', effort: null, permission_mode: 'accept_edits' })
    expect(live).toEqual([
      ['flags', { effortLevel: null }],
      ['mode', 'acceptEdits'],
    ])
    expect(runs.length).toBe(1)
    // Nonsense effort falls back to the default; the mode never becomes bypass.
    worker.control({ type: 'settings', effort: 'turbo', permission_mode: 'ask' })
    expect(live.at(-1)).toEqual(['mode', 'default'])
    worker.close()
  })

  test('a turn that fails for want of a sign-in says so before its reply', async () => {
    const { hub, worker } = setup(
      async (text, ctx) => {
        if (!text.includes('first')) return 'back'
        ctx.emit({ type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Failed to authenticate' }] } })
        return 'Failed to authenticate'
      },
      undefined,
      'subscription',
    )
    worker.deliver('first', meta('m_1'))
    worker.deliver('second', meta('m_2'))
    await worker.idle()
    const said = hub.requests.filter((r) => r.type === 'signed_out' || r.type === 'reply')
    expect(said[0]).toEqual({ type: 'signed_out', msg_id: 'm_1' })
    expect(said.slice(1).map((r) => r.type)).toEqual(['reply', 'reply'])
    expect(said[1]).toMatchObject({ text: expect.stringContaining('Failed to authenticate') })
    worker.close()
  })

  const noLogin = { type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Failed to authenticate' }] } }

  test('a turn that a stale Claude Code fails for want of a sign-in runs again on a fresh one', async () => {
    let tries = 0
    const { hub, worker, runs } = setup(
      async (_, ctx) => {
        if (++tries > 1) return 'done'
        ctx.emit(noLogin)
        return 'Failed to authenticate'
      },
      undefined,
      'subscription',
    )
    worker.deliver('first', meta('m_1'))
    await worker.idle()
    expect(tries).toBe(2)
    expect(runs.length).toBe(2)
    const said = hub.requests.filter((r) => r.type === 'signed_out' || r.type === 'reply')
    expect(said).toEqual([{ type: 'reply', msg_id: 'm_1', text: 'done' }])
    worker.close()
  })

  test('a turn that lost its sign-in halfway does not run twice', async () => {
    let tries = 0
    const { hub, worker } = setup(
      async (_, ctx) => {
        tries++
        ctx.emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'On it' }] } })
        ctx.emit(noLogin)
        return 'Failed to authenticate'
      },
      undefined,
      'subscription',
    )
    worker.deliver('first', meta('m_1'))
    await worker.idle()
    expect(tries).toBe(1)
    expect(hub.requests).toContainEqual({ type: 'signed_out', msg_id: 'm_1' })
    worker.close()
  })

  test('a command can be the first message after a restart', async () => {
    const seen: string[] = []
    const { hub, worker, make } = setup(async (text) => {
      seen.push(text)
      return text.startsWith('/clear') ? '' : 'done'
    })
    // Before the session has listed anything: Claude Code's own commands.
    worker.deliver('/compact', meta('m_1'))
    worker.deliver('/clear new session', meta('m_2'))
    worker.deliver('/mine', meta('m_3'))
    await worker.idle()
    expect(seen.slice(0, 2)).toEqual(['/compact', '/clear new session'])
    // A command with no output of its own still gets an answer in its box.
    expect(hub.requests).toContainEqual({
      type: 'reply',
      text: 'Cleared. The next message starts a fresh conversation.',
      msg_id: 'm_2',
    })
    expect(seen[2]).toBe('/mine')
    worker.close()
    // A restarted worker remembers what the last session listed.
    const again = make()
    again.deliver('/mine', meta('m_4'))
    await again.idle()
    expect(seen[3]).toBe('/mine')
    again.close()
  })

  test('each session id Claude Code gives the worker goes to ttyld once: at init and after a /clear', async () => {
    let cleared = false
    const fake = fakeSdk(async (text) => {
      if (text.startsWith('/clear')) cleared = true
      return 'ok'
    })
    // Like Claude Code, every result names its session, a new one after /clear.
    const query = fake.sdk.query.bind(fake.sdk)
    fake.sdk.query = ((p: any) => {
      const q = query(p) as AsyncIterable<any> & { interrupt(): Promise<void> }
      const named = (async function* () {
        for await (const m of q) yield m.type === 'result' ? { ...m, session_id: cleared ? 's1-cleared' : 's1' } : m
      })()
      return Object.assign(named, { interrupt: () => q.interrupt() })
    }) as any
    const { hub, worker, home } = setup(async () => 'unused', undefined, undefined, undefined, true, { sdk: fake.sdk })
    worker.deliver('hello', meta('m_1'))
    worker.deliver('again', meta('m_2'))
    worker.deliver('/clear', meta('m_3'))
    worker.deliver('and now', meta('m_4'))
    await worker.idle()
    expect(hub.nativeIds).toEqual(['claude s1', 'claude s1-cleared'])
    expect(readFileSync(join(home, 'session'), 'utf8')).toBe('s1-cleared')
    worker.close()
  })

  test('slashCommand and readPlugins', () => {
    const known = new Set(['compact'])
    expect(slashCommand('/a:b x', known)).toBe('a:b')
    expect(slashCommand('  /compact', known)).toBe('compact')
    expect(slashCommand('/nope', known)).toBeNull()
    expect(slashCommand('/usr/bin', known)).toBeNull()
    expect(slashCommand('hi /a:b', known)).toBeNull()
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-plugins-'))
    const file = join(dir, 'plugins.json')
    expect(readPlugins(file)).toEqual([])
    writeFileSync(
      file,
      JSON.stringify({ plugins: [{ name: 'kit', path: dir }, { name: 'gone', path: join(dir, 'gone') }, { bad: 1 }] }),
    )
    expect(readPlugins(file)).toEqual([{ name: 'kit', path: dir }])
    writeFileSync(file, 'not json')
    expect(readPlugins(file)).toEqual([])
  })

  test('readPlugins skips plugins switched off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-plugins-'))
    const file = join(dir, 'plugins.json')
    writeFileSync(
      file,
      JSON.stringify({
        plugins: [
          { name: 'on', path: dir, enabled: true },
          { name: 'off', path: dir, enabled: false },
          { name: 'old', path: dir },
        ],
      }),
    )
    expect(readPlugins(file)).toEqual([
      { name: 'on', path: dir },
      { name: 'old', path: dir },
    ])
  })
})

describe('rateLimitFrame', () => {
  test('passes on what Claude Code said, and nothing else', () => {
    expect(rateLimitFrame({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: 1764230400, isUsingOverage: false })).toEqual({
      type: 'rate_limit',
      status: 'rejected',
      kind: 'five_hour',
      utilization: 1,
      resets_at: 1764230400,
    })
    expect(rateLimitFrame({ status: 'allowed' })).toEqual({ type: 'rate_limit', status: 'allowed' })
    expect(rateLimitFrame({ rateLimitType: 'five_hour' })).toBeNull()
    expect(rateLimitFrame(null)).toBeNull()
  })
})

describe('turn usage and compaction', () => {
  const request = (input: number, read: number, write: number, output: number) => ({
    input_tokens: input,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
    output_tokens: output,
  })
  const usages = (hub: FakeHub) => hub.requests.filter((r): r is Extract<Request, { type: 'turn_usage' }> => r.type === 'turn_usage')

  test("a turn reports what it read, the conversation's size after it and how long the cache keeps it", async () => {
    const { worker, hub } = setup(async (_text, ctx) => {
      // Two requests: the conversation is the last one's prompt and answer.
      ctx.emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [], usage: request(3, 179_000, 400, 120) } })
      ctx.emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [], usage: request(10, 180_000, 500, 300) } })
      ctx.usage({ ...request(13, 359_000, 900, 420), cache_creation: { ephemeral_1h_input_tokens: 900, ephemeral_5m_input_tokens: 0 } })
      return 'done'
    })
    worker.deliver('go on', meta('m_1'))
    await worker.idle()
    expect(usages(hub)).toEqual([
      { type: 'turn_usage', input: 13, cache_read: 359_000, cache_write: 900, output: 420, context: 180_810, cache_ttl_ms: 3_600_000 },
    ])
    expect(hub.requests.at(-1)).toEqual({ type: 'reply', text: 'done', msg_id: 'm_1' })
  })

  test('a compaction ttyld asks for runs /compact in line, says nothing in the box and reports what is left', async () => {
    const seen: string[] = []
    const { worker, hub, inputs } = setup(async (text, ctx) => {
      seen.push(text)
      if (text === '/compact') {
        ctx.emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 180_810, post_tokens: 12_000 } })
        ctx.usage(request(0, 0, 0, 0))
        return 'Compacted.'
      }
      ctx.usage(request(10, 180_000, 500, 300))
      return 'ok'
    })
    worker.deliver('first', meta('m_1'))
    worker.control({ type: 'compact' })
    await worker.idle()
    // The owner's message first, then the bare command, with no channel tag.
    expect(seen.length).toBe(2)
    expect(seen[0]).toContain('first')
    expect(seen[1]).toBe('/compact')
    expect(inputs.at(-1)).toBe('/compact')
    expect(usages(hub).at(-1)).toEqual({ type: 'turn_usage', input: 0, cache_read: 0, cache_write: 0, output: 0, context: 12_000, compaction: 'done' })
    // Only the owner's message was answered, and only its turn showed.
    expect(hub.requests.filter((r) => r.type === 'reply')).toEqual([{ type: 'reply', text: 'ok', msg_id: 'm_1' }])
    expect(new Set(hub.activity.map((a) => a.turn))).toEqual(new Set(['m_1']))
    // It never stood in the owner's queue.
    expect(hub.queues.every((q) => q.waiting.every((id) => id))).toBe(true)
  })

  test("Claude Code's own compaction mid-turn leaves the owner's turn a turn, at its new size", async () => {
    const { worker, hub } = setup(async (_text, ctx) => {
      ctx.emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [], usage: request(5, 190_000, 0, 50) } })
      ctx.emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 190_055 } })
      ctx.emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [], usage: request(900, 0, 20_000, 70) } })
      // A subagent's request is not the conversation.
      ctx.emit({ type: 'assistant', parent_tool_use_id: 'tool_1', message: { content: [], usage: request(1, 2, 3, 4) } })
      ctx.usage(request(905, 190_000, 20_000, 120))
      return 'done'
    })
    worker.deliver('keep going', meta('m_1'))
    await worker.idle()
    expect(usages(hub)).toEqual([{ type: 'turn_usage', input: 905, cache_read: 190_000, cache_write: 20_000, output: 120, context: 20_970 }])
  })

  test("a compaction Claude Code doesn't make is reported as failed, and a cleared conversation is empty", async () => {
    const { worker, hub } = setup(async (text, ctx) => {
      ctx.usage(request(0, 0, 0, 0))
      return text === '/compact' ? 'Not enough messages to compact.' : ''
    })
    worker.control({ type: 'compact' })
    worker.deliver('/clear', meta('m_1'))
    await worker.idle()
    expect(usages(hub).map((u) => [u.compaction, u.context])).toEqual([
      ['failed', undefined],
      [undefined, 0],
    ])
    expect(hub.requests.filter((r) => r.type === 'reply')).toEqual([{ type: 'reply', text: commandDone('clear'), msg_id: 'm_1' }])
  })

  test('the frame reads the cache life off the writes, and needs usage', () => {
    expect(turnUsageFrame({ ...request(1, 2, 3, 4), cache_creation: { ephemeral_5m_input_tokens: 3 } }, null)).toEqual({
      type: 'turn_usage',
      input: 1,
      cache_read: 2,
      cache_write: 3,
      output: 4,
      cache_ttl_ms: 300_000,
    })
    // Nothing written: the cache's life is whatever it was.
    expect(turnUsageFrame(request(1, 2, 0, 4), 7)).toEqual({ type: 'turn_usage', input: 1, cache_read: 2, cache_write: 0, output: 4, context: 7 })
    expect(turnUsageFrame(undefined, 7)).toBeNull()
    expect(turnUsageFrame(undefined, null, 'failed')).toEqual({ type: 'turn_usage', input: 0, cache_read: 0, cache_write: 0, output: 0, compaction: 'failed' })
    expect(contextOf(request(1, 2, 3, 4))).toBe(10)
    expect(contextOf({})).toBeNull()
  })
})

describe('language rule', () => {
  test('follows the person, with the owner language as the default', async () => {
    const { languageRule, instructionsFor } = await import('../src/tools.ts')
    expect(languageRule('pt-BR')).toContain('Brazilian Portuguese')
    expect(languageRule('en')).toContain('reply in English')
    expect(languageRule()).toContain('Reply in the language the person writes to you in.')
    expect(instructionsFor('pt-BR')).toContain('Brazilian Portuguese')
  })
})

describe('reachesOf', () => {
  test('checks every path, not just the first', () => {
    expect(reachesOf({ op: 'write', paths: ['a.ts', 'b.ts'] }, '/repo')).toBeUndefined()
    expect(reachesOf({ op: 'write', paths: ['a.ts', '../../etc/passwd'] }, '/repo')).toBe('/etc/passwd')
    // The first path outside the folder, even when it isn't the first path.
    expect(reachesOf({ op: 'write', paths: ['../.zshrc', 'a.ts'] }, '/repo')).toMatch(/\.zshrc$/)
  })

  test('no paths at all is not a reach', () => {
    expect(reachesOf({ op: 'write', paths: [] }, '/repo')).toBeUndefined()
    expect(reachesOf(null, '/repo')).toBeUndefined()
  })
})

describe('thinkingFor', () => {
  test('asks newer models to stream their reasoning', () => {
    for (const m of [undefined, '', 'claude-opus-4-7', 'claude-sonnet-5-5', 'opus', 'claude-fable-5-2',
      'claude-opus-4-6@20260101', 'us.anthropic.claude-opus-4-6-v1:0', 'claude-sonnet-4-6@default'])
      expect(thinkingFor(m)).toEqual({ type: 'adaptive', display: 'summarized' })
  })
  test('leaves older models on their default', () => {
    for (const m of ['claude-3-5-sonnet-20241022', 'claude-sonnet-4-5', 'claude-opus-4-1-20250805', 'claude-sonnet-4',
      'us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'claude-sonnet-4-5@20250929', 'claude-sonnet-4-5[1m]'])
      expect(thinkingFor(m)).toBeNull()
  })
})

describe('what a turn cost (#825)', () => {
  test('the SDK’s running total gives the turn its difference, and the whole after a reset', () => {
    expect(costOfTurn(0, 0.5)).toBe(0.5)
    expect(costOfTurn(0.5, 0.8)).toBeCloseTo(0.3)
    expect(costOfTurn(0.8, 0.2)).toBe(0.2)
    expect(costOfTurn(0.8, 0.8)).toBeUndefined()
    expect(costOfTurn(0, undefined)).toBeUndefined()
    expect(costOfTurn(0, Number.NaN)).toBeUndefined()
    expect(costOfTurn(0.5, -1)).toBeUndefined()
  })

  test('a resumed query counts from the saved total only when the session ID matches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cost-'))
    const f = join(dir, 'session-cost')
    expect(readSavedCost(f, 's1')).toBe(0)
    writeSavedCost(f, 's1', 0.5)
    expect(readSavedCost(f, 's1')).toBe(0.5)
    // A different session ignores the previous session's saved total.
    expect(readSavedCost(f, 's2')).toBe(0)
    // The CLI restored the running total: only the new turn counts.
    expect(costOfTurn(readSavedCost(f, 's1'), 0.8)).toBeCloseTo(0.3)
    // It started from zero: the whole first turn counts, and nothing earlier twice.
    expect(costOfTurn(readSavedCost(f, 's1'), 0.2)).toBe(0.2)
    // Negative totals are not saved.
    writeSavedCost(f, 's1', -0.5)
    expect(readSavedCost(f, 's1')).toBe(0.5)
    writeFileSync(f, 'junk')
    expect(readSavedCost(f, 's1')).toBe(0)
  })

  test('the frame carries it only when there was some', () => {
    const u = { input_tokens: 1, output_tokens: 2 }
    expect(turnUsageFrame(u, null, undefined, 0.25)).toMatchObject({ type: 'turn_usage', cost_usd: 0.25 })
    expect(turnUsageFrame(u, null, undefined, undefined)).not.toHaveProperty('cost_usd')
    expect(turnUsageFrame(undefined, null, undefined, 0.25)).toMatchObject({ cost_usd: 0.25 })
  })

  test('createWorker resets session cost on /clear and ignores stale cost after session swap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-cost-e2e-'))
    const profileDir = join(dir, 'profile')
    const workspace = join(profileDir, 'workspaces', 'c_1')
    const home = join(dir, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(home)
    writeFileSync(join(profileDir, 'ttyl.json'), '{"mode":"api_key"}')

    const scriptedResults: { session_id: string; total_cost_usd?: number }[] = [
      // Turn 1 in sess-A: total 1.00 -> cost 1.00
      { session_id: 'sess-A', total_cost_usd: 1.0 },
      // Turn 2: /clear switches to sess-B with undefined cost -> must reset lastTotalCost & session-cost
      { session_id: 'sess-B', total_cost_usd: undefined },
      // Turn 3 in sess-B: negative total ignored; next turn 0.40 -> cost 0.40
      { session_id: 'sess-B', total_cost_usd: -0.5 },
      { session_id: 'sess-B', total_cost_usd: 0.4 },
      // Turn 5 (after worker restart with swapped session file to sess-C): total 0.30 -> full 0.30, not delta from sess-B's 0.40
      { session_id: 'sess-C', total_cost_usd: 0.3 },
    ]
    let idx = 0
    const sdk = {
      tool: (name: string, _d: string, _s: unknown, handler: (a: unknown) => Promise<unknown>) => ({ name, handler }),
      createSdkMcpServer: (o: { tools: { name: string; handler: (a: unknown) => Promise<unknown> }[] }) => ({
        type: 'sdk',
        name: 'ttyl',
        tools: o.tools,
      }),
      query: ({ prompt }: { prompt: AsyncIterable<any> }) => {
        const gen = (async function* () {
          let inited = false
          for await (const m of prompt) {
            const next = scriptedResults[idx++]!
            if (!inited) {
              inited = true
              yield { type: 'system', subtype: 'init', session_id: next.session_id, slash_commands: [] }
            }
            yield {
              type: 'result',
              subtype: 'success',
              is_error: false,
              result: 'ok',
              session_id: next.session_id,
              usage: { input_tokens: 1, output_tokens: 1 },
              total_cost_usd: next.total_cost_usd,
              user_message_uuid: m.uuid,
            }
          }
        })()
        return Object.assign(gen, { interrupt: async () => {} })
      },
    } as unknown as Sdk

    const hub = new FakeHub()
    const makeWorker = () =>
      createWorker({
        hub,
        sdk,
        profileDir,
        workspace,
        home,
        apiKey: () => ({ ok: true, key: 'sk-ant-test' }),
        claudePath: '/usr/local/bin/claude',
      })

    const w1 = makeWorker()
    w1.deliver('first', meta('m_1'))
    await w1.idle()
    w1.deliver('/clear', meta('m_2'))
    await w1.idle()
    // session-cost was cleared by session change when total_cost_usd was undefined
    expect(readSavedCost(join(home, 'session-cost'), 'sess-A')).toBe(0)
    w1.deliver('neg', meta('m_3'))
    await w1.idle()
    w1.deliver('after clear', meta('m_4'))
    await w1.idle()
    w1.close()

    // Simulate sessions::swap replacing home/session without touching home/session-cost
    writeFileSync(join(home, 'session'), 'sess-C')
    const w2 = makeWorker()
    w2.deliver('swapped', meta('m_5'))
    await w2.idle()
    w2.close()

    const costs = hub.requests
      .filter((r): r is Extract<Request, { type: 'turn_usage' }> => r.type === 'turn_usage')
      .map((r) => r.cost_usd)
    expect(costs).toEqual([1.0, undefined, undefined, 0.4, 0.3])
  })
})
