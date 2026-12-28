// Quick calls (src/ask.ts): one question to an agent outside any mate's
// worker, with no tools, no MCP servers and nothing kept.

import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { askAcp } from '../src/acp.ts'
import { agentById } from '../src/agents.ts'
import { askClaude, startClaude, streamedAnswer, type AnswerSink, type ClaudeQuery } from '../src/ask.ts'
import { askCodex } from '../src/codex.ts'
import { Rpc, type Transport } from '../src/rpc.ts'

/** The agent's side of the pipe: a script that answers each request, and can ask its own. */
type Server = (msg: any, out: { send(o: unknown): void; ask(method: string, params: unknown): Promise<any> }) => void
function fakeAgent(server: Server) {
  const seen: any[] = []
  let line: (l: string) => void = () => {}
  let nextId = 1000
  const waiting = new Map<number, (r: any) => void>()
  const out = {
    send: (o: unknown) => queueMicrotask(() => line(JSON.stringify(o))),
    ask: (method: string, params: unknown) =>
      new Promise<any>((resolve) => {
        const id = nextId++
        waiting.set(id, resolve)
        out.send({ id, method, params })
      }),
  }
  const t: Transport = {
    write(l) {
      const m = JSON.parse(l)
      seen.push(m)
      if (m.method === undefined && waiting.has(m.id)) {
        waiting.get(m.id)!(m.result ?? m.error)
        waiting.delete(m.id)
        return
      }
      server(m, out)
    },
    onLine: (cb) => (line = cb),
    onClose: () => {},
    close: () => {},
  }
  const params = (method: string) => seen.find((m) => m.method === method)?.params
  return { t, seen, params }
}

const QUESTION = { prompt: 'Answer with the word lantern and nothing else.', system: 'You route messages.' }

/** A Codex app server that asks to run a command when told to, then answers. */
function fakeCodex(opts: { askFirst?: boolean } = {}) {
  let decision: string | undefined
  const a = fakeAgent((m, out) => {
    if (m.method === 'initialize') return out.send({ id: m.id, result: { userAgent: 'codex' } })
    if (m.method === 'thread/start') return out.send({ id: m.id, result: { thread: { id: 'th1' } } })
    if (m.method === 'turn/start') {
      void (async () => {
        out.send({ id: m.id, result: { turn: { id: 't1', items: [], status: 'inProgress', error: null } } })
        if (opts.askFirst) {
          const r = await out.ask('item/commandExecution/requestApproval', { threadId: 'th1', turnId: 't1', itemId: 'i1', command: 'cat ~/.ssh/id_rsa' })
          decision = r.decision
        }
        out.send({ method: 'item/completed', params: { threadId: 'th1', turnId: 't1', item: { type: 'agentMessage', id: 'a1', text: 'lantern' } } })
        out.send({ method: 'turn/completed', params: { threadId: 'th1', turn: { id: 't1', items: [], status: 'completed', error: null } } })
      })()
    }
  })
  return { ...a, decision: () => decision }
}

describe('codex', () => {
  test('answers one prompt on an ephemeral, read-only thread with no MCP servers', async () => {
    const a = fakeCodex()
    const text = await askCodex(new Rpc(a.t), { ...QUESTION, model: 'gpt-5.5-mini', cwd: '/data/quick', version: '0' })
    expect(text).toBe('lantern')
    expect(a.params('thread/start')).toEqual({
      cwd: '/data/quick',
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      config: { mcp_servers: {} },
      developerInstructions: 'You route messages.',
      model: 'gpt-5.5-mini',
    })
    const turn = a.params('turn/start')
    expect(turn.input[0].text).toBe(QUESTION.prompt)
    expect(turn.approvalPolicy).toBe('never')
    expect(turn.sandboxPolicy).toEqual({ type: 'readOnly', networkAccess: false })
    expect(a.seen.filter((m) => m.method === 'turn/start')).toHaveLength(1)
  })

  test('a request to run a command is declined', async () => {
    const a = fakeCodex({ askFirst: true })
    expect(await askCodex(new Rpc(a.t), { ...QUESTION, cwd: '/q', version: '0' })).toBe('lantern')
    expect(a.decision()).toBe('decline')
  })

  test('a failed turn is an error', async () => {
    const a = fakeAgent((m, out) => {
      if (m.method === 'initialize') return out.send({ id: m.id, result: {} })
      if (m.method === 'thread/start') return out.send({ id: m.id, result: { thread: { id: 'th1' } } })
      if (m.method === 'turn/start') {
        // Done before turn/start answers.
        out.send({ method: 'turn/completed', params: { threadId: 'th1', turn: { id: 't1', status: 'failed', error: { message: 'usage limit reached' } } } })
        out.send({ id: m.id, result: { turn: { id: 't1' } } })
      }
    })
    await expect(askCodex(new Rpc(a.t), { ...QUESTION, cwd: '/q', version: '0' })).rejects.toThrow('usage limit reached')
  })
})

/** An ACP agent: a tool call, a permission request, then the answer. Offers close when told to. */
function fakeAcp(opts: { close?: boolean; models?: unknown } = {}) {
  let outcome: any
  const a = fakeAgent((m, out) => {
    const reply = (result: unknown) => out.send({ jsonrpc: '2.0', id: m.id, result })
    if (m.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: opts.close ? { sessionCapabilities: { close: {} } } : {} })
    if (m.method === 'session/new') return reply({ sessionId: 's1', ...(opts.models ? { models: opts.models } : {}) })
    if (m.method === 'session/set_model' || m.method === 'session/close') return reply({})
    if (m.method === 'session/prompt') {
      void (async () => {
        const up = (update: unknown) => out.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } })
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me check.' } })
        up({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'rm -rf build', kind: 'execute' })
        const r = await out.ask('session/request_permission', {
          sessionId: 's1',
          toolCall: { toolCallId: 'x', title: 'rm -rf build', kind: 'execute' },
          options: [
            { optionId: 'yes', kind: 'allow_once' },
            { optionId: 'always', kind: 'allow_always' },
            { optionId: 'no', kind: 'reject_once' },
          ],
        })
        outcome = r.outcome
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lan' } })
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'tern\n' } })
        reply({ stopReason: 'end_turn' })
      })()
    }
  })
  return { ...a, outcome: () => outcome, methods: () => a.seen.flatMap((m) => (m.method ? [m.method] : [])) }
}

describe('acp', () => {
  const ask = (a: { t: Transport }, more: { model?: string } = {}) =>
    askAcp(new Rpc(a.t, { jsonrpc: true }), { ...QUESTION, ...more, agent: agentById('gemini')!, cwd: '/data/quick', version: '0' })

  test('answers one prompt in a session with no MCP servers, the rules ahead of the question', async () => {
    const a = fakeAcp()
    expect(await ask(a)).toBe('lantern')
    expect(a.params('session/new')).toEqual({ cwd: '/data/quick', mcpServers: [] })
    expect(a.params('session/prompt').prompt).toEqual([{ type: 'text', text: `You route messages.\n\n${QUESTION.prompt}` }])
    expect(a.seen.filter((m) => m.method === 'session/prompt')).toHaveLength(1)
  })

  test('a permission request is denied', async () => {
    const a = fakeAcp()
    await ask(a)
    expect(a.outcome()).toEqual({ outcome: 'selected', optionId: 'no' })
  })

  test('the session is closed when the agent offers close, and only then', async () => {
    const closing = fakeAcp({ close: true })
    await ask(closing)
    expect(closing.methods().at(-1)).toBe('session/close')
    expect(closing.params('session/close')).toEqual({ sessionId: 's1' })
    const keeping = fakeAcp()
    await ask(keeping)
    expect(keeping.methods()).not.toContain('session/close')
  })

  test("it runs on the model asked for, among those the session offers", async () => {
    const a = fakeAcp({ models: { currentModelId: 'pro', availableModels: [{ modelId: 'pro' }, { modelId: 'flash' }] } })
    await ask(a, { model: 'flash' })
    expect(a.params('session/set_model')).toEqual({ sessionId: 's1', modelId: 'flash' })
  })
})

/** An Agent SDK whose Claude Code answers every question with `answer`. */
function fakeSdk(answer: string) {
  const runs: { prompt: string; options: Options }[] = []
  const sdk: ClaudeQuery = {
    query(params) {
      runs.push(params)
      return (async function* () {
        yield { type: 'result', subtype: 'success', is_error: false, result: answer } as any
      })()
    },
  }
  return { sdk, runs }
}

function profile(config?: object, env?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ttyl-ask-'))
  if (config) writeFileSync(join(dir, 'ttyl.json'), JSON.stringify(config))
  if (env !== undefined) writeFileSync(join(dir, '.env'), env, { mode: 0o600 })
  return dir
}

const claudeOptions = (profileDir: string) => ({ cwd: '/data/quick', profileDir, home: '/data/quick/home', claudePath: '/bin/claude', baseEnv: { PATH: '/bin', HOME: '/h' }, log() {} })

describe('claude', () => {
  test('one turn with no tools, no MCP servers, no settings and no saved session', async () => {
    const { sdk, runs } = fakeSdk('lantern\n')
    const text = await askClaude(sdk, { ...QUESTION, model: 'haiku' }, claudeOptions(profile()))
    expect(text).toBe('lantern')
    expect(runs).toHaveLength(1)
    const { prompt, options: o } = runs[0]!
    expect(prompt).toBe(QUESTION.prompt)
    expect(o.systemPrompt).toBe('You route messages.')
    expect(o.tools).toEqual([])
    expect(o.mcpServers).toEqual({})
    expect(o.strictMcpConfig).toBe(true)
    expect(o.settingSources).toEqual([])
    expect(o.persistSession).toBe(false)
    expect(o.maxTurns).toBe(1)
    expect(o.resume).toBeUndefined()
    expect(o.additionalDirectories).toBeUndefined()
    expect(o.model).toBe('haiku')
    expect(o.cwd).toBe('/data/quick')
  })

  test("a subscription profile runs on the owner's own claude login", async () => {
    const { sdk, runs } = fakeSdk('lantern')
    await askClaude(sdk, QUESTION, claudeOptions(profile({ mode: 'subscription', model: 'sonnet' })))
    const o = runs[0]!.options
    expect(o.pathToClaudeCodeExecutable).toBe('/bin/claude')
    expect(o.env!.ANTHROPIC_API_KEY).toBeUndefined()
    expect(o.env!.CLAUDE_CONFIG_DIR).toBeUndefined()
    // No model asked for: the profile's.
    expect(o.model).toBe('sonnet')
  })

  test('an API-key profile uses its key and nothing else, and without one never asks', async () => {
    const { sdk, runs } = fakeSdk('lantern')
    await askClaude(sdk, QUESTION, claudeOptions(profile({ mode: 'api_key' }, 'ANTHROPIC_API_KEY=sk-test\n')))
    expect(runs[0]!.options.env!.ANTHROPIC_API_KEY).toBe('sk-test')
    expect(runs[0]!.options.env!.CLAUDE_CONFIG_DIR).toBe('/data/quick/home/config')
    await expect(askClaude(sdk, QUESTION, claudeOptions(profile({ mode: 'api_key' })))).rejects.toThrow('API-key mode')
    expect(runs).toHaveLength(1)
  })

  test('a warm call starts Claude Code on the same terms as a cold one, before the prompt comes', async () => {
    const { sdk, runs } = fakeSdk('lantern')
    let started: Options | undefined
    let closed = 0
    const warm: ClaudeQuery = {
      ...sdk,
      startup: async ({ options }) => {
        started = options
        return { query: (prompt) => sdk.query({ prompt, options }), close: () => void closed++ }
      },
    }
    const o = claudeOptions(profile())
    const ready = await startClaude(warm, { system: QUESTION.system, model: 'haiku' }, o)
    expect(runs).toHaveLength(0)
    expect(await ready.ask(QUESTION.prompt)).toBe('lantern')
    expect(runs[0]!.prompt).toBe(QUESTION.prompt)
    await ready.close()
    expect(closed).toBe(0)
    await askClaude(sdk, { ...QUESTION, model: 'haiku' }, o)
    const terms = ({ stderr: _, ...rest }: Options) => rest
    expect(terms(started!)).toEqual(terms(runs[1]!.options))
  })

  test('a warm Claude Code is stale once its profile changes, and dropped unasked it closes', async () => {
    const { sdk } = fakeSdk('lantern')
    let closed = 0
    const warm: ClaudeQuery = { ...sdk, startup: async ({ options }) => ({ query: (prompt) => sdk.query({ prompt, options }), close: () => void closed++ }) }
    const dir = profile({ mode: 'subscription', model: 'sonnet' })
    const ready = await startClaude(warm, QUESTION, claudeOptions(dir))
    expect(ready.stale()).toBeNull()
    writeFileSync(join(dir, 'ttyl.json'), JSON.stringify({ mode: 'subscription', model: 'opus' }))
    expect(ready.stale()).toBe('the profile changed')
    await ready.close()
    expect(closed).toBe(1)
  })

  test('a turn that ends in an error is an error', async () => {
    const sdk: ClaudeQuery = {
      query: () =>
        (async function* () {
          yield { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [] } as any
        })(),
    }
    await expect(askClaude(sdk, QUESTION, claudeOptions(profile()))).rejects.toThrow('error max turns')
  })
})

// A prototype (crates/ttyld core/prototypes.rs) shows the page while it is written.
describe('a streamed answer', () => {
  /** What a live sink hears: the answer so far, and each time it started over. */
  const heard = () => {
    const h = { text: '', resets: 0 }
    const live: AnswerSink = { append: (t) => void (h.text += t), reset: () => void ((h.text = ''), h.resets++) }
    return { h, live }
  }

  test('Codex: the last message, piece by piece', async () => {
    const a = fakeAgent((m, out) => {
      if (m.method === 'initialize') return out.send({ id: m.id, result: {} })
      if (m.method === 'thread/start') return out.send({ id: m.id, result: { thread: { id: 'th1' } } })
      if (m.method !== 'turn/start') return
      out.send({ id: m.id, result: { turn: { id: 't1' } } })
      const delta = (itemId: string, delta: string) => out.send({ method: 'item/agentMessage/delta', params: { threadId: 'th1', turnId: 't1', itemId, delta } })
      const done = (id: string, text: string) => out.send({ method: 'item/completed', params: { turnId: 't1', item: { type: 'agentMessage', id, text } } })
      delta('a1', 'Let me see.')
      done('a1', 'Let me see.')
      delta('a2', '<h1>')
      delta('a2', 'Hi</h1>')
      done('a2', '<h1>Hi</h1>')
      out.send({ method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } })
    })
    const { h, live } = heard()
    expect(await askCodex(new Rpc(a.t), { ...QUESTION, cwd: '/tmp', version: '1', live })).toBe('<h1>Hi</h1>')
    expect(h.text).toBe('<h1>Hi</h1>')
  })

  test('ACP: what it says after its last tool call', async () => {
    const a = fakeAgent((m, out) => {
      if (m.method === 'initialize') return out.send({ id: m.id, result: {} })
      if (m.method === 'session/new') return out.send({ id: m.id, result: { sessionId: 's1' } })
      if (m.method !== 'session/prompt') return
      const update = (update: unknown) => out.send({ method: 'session/update', params: { sessionId: 's1', update } })
      const say = (text: string) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
      say('Looking.')
      update({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'ls', kind: 'execute' })
      say('<h1>')
      say('Hi</h1>')
      out.send({ id: m.id, result: { stopReason: 'end_turn' } })
    })
    const { h, live } = heard()
    const answer = await askAcp(new Rpc(a.t), { ...QUESTION, agent: agentById('cursor')!, cwd: '/tmp', version: '1', live })
    expect(answer).toBe('<h1>Hi</h1>')
    expect(h).toEqual({ text: '<h1>Hi</h1>', resets: 1 })
  })

  test('Claude: its text and not its thinking, which it may do here', async () => {
    let options: Options | undefined
    const event = (event: unknown) => ({ type: 'stream_event', event })
    const query = ((q: { options: Options }) => {
      options = q.options
      return (async function* () {
        yield event({ type: 'message_start' })
        yield event({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hm' } })
        yield event({ type: 'content_block_delta', delta: { type: 'text_delta', text: '<h1>' } })
        yield event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi</h1>' } })
        yield { type: 'result', subtype: 'success', is_error: false, result: '<h1>Hi</h1>' }
      })()
    }) as unknown as ClaudeQuery
    const { h, live } = heard()
    const home = mkdtempSync(join(tmpdir(), 'ttyl-ask-'))
    const answer = await askClaude({ query } as any, { ...QUESTION, live }, { profileDir: home, home, cwd: home, baseEnv: {}, log: () => {} } as any)
    expect(answer).toBe('<h1>Hi</h1>')
    expect(h.text).toBe('<h1>Hi</h1>')
    expect(options!.includePartialMessages).toBe(true)
    expect(options!.thinking).toBeUndefined()
    expect(options!.tools).toEqual([])
  })

  test('is printed in few lines, and starts over when the agent does', async () => {
    const lines: string[] = []
    const s = streamedAnswer((l) => lines.push(l), 5)
    s.reset()
    s.append('<h')
    s.append('1>')
    await new Promise((r) => setTimeout(r, 20))
    s.reset()
    s.append('<p>')
    s.flush()
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ append: '<h1>' }, { reset: true }, { append: '<p>' }])
  })
})

describe('ttyl-sdk in ask mode', () => {
  test('reads the question on stdin and prints the answer, with no hub, mate or env file', async () => {
    // A stand-in for Gemini CLI on PATH, speaking just enough ACP.
    const bin = mkdtempSync(join(tmpdir(), 'ttyl-ask-bin-'))
    const agent = join(bin, 'gemini')
    writeFileSync(
      agent,
      `#!${process.execPath}
for await (const line of console) {
  const m = JSON.parse(line)
  const reply = (result) => console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
  if (m.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: {} })
  else if (m.method === 'session/new') reply({ sessionId: 's1' })
  else if (m.method === 'session/prompt') {
    const text = m.params.prompt[0].text.includes('lantern') ? 'lantern' : 'what?'
    console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }))
    reply({ stopReason: 'end_turn' })
  }
}
`,
    )
    chmodSync(agent, 0o755)
    const cwd = mkdtempSync(join(tmpdir(), 'ttyl-quick-'))
    const p = Bun.spawn([process.execPath, resolve(import.meta.dir, '../src/sdk-main.ts')], {
      cwd,
      env: { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: cwd, TTYL_ASK: '1' },
      stdin: new TextEncoder().encode(JSON.stringify({ ...QUESTION, model: 'gemini' })),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    expect({ code, out, err: code ? err : '' }).toEqual({ code: 0, out: '{"text":"lantern"}\n', err: '' })
  })

  /** Gemini CLI as above, that notes each method it gets in `seen.log` and can close a session. */
  function notingGemini() {
    const bin = mkdtempSync(join(tmpdir(), 'ttyl-ask-bin-'))
    writeFileSync(
      join(bin, 'gemini'),
      `#!${process.execPath}
import { appendFileSync } from 'node:fs'
for await (const line of console) {
  const m = JSON.parse(line)
  if (m.method) appendFileSync('seen.log', m.method + '\\n')
  const reply = (result) => console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
  if (m.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
  else if (m.method === 'session/new') reply({ sessionId: 's1' })
  else if (m.method === 'session/close') reply({})
  else if (m.method === 'session/prompt') {
    const text = m.params.prompt[0].text.includes('lantern') ? 'lantern' : 'what?'
    console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }))
    reply({ stopReason: 'end_turn' })
  }
}
`,
    )
    chmodSync(join(bin, 'gemini'), 0o755)
    const cwd = mkdtempSync(join(tmpdir(), 'ttyl-quick-'))
    const seen = () => {
      try {
        return readFileSync(join(cwd, 'seen.log'), 'utf8').trim().split('\n')
      } catch {
        return []
      }
    }
    /** A warm worker started for `warm`, its question still to come. */
    const start = (warm: object) =>
      Bun.spawn([process.execPath, resolve(import.meta.dir, '../src/sdk-main.ts')], {
        cwd,
        env: { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: cwd, TTYL_ASK: '1', TTYL_ASK_WARM: JSON.stringify(warm) },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      })
    return { seen, start }
  }

  async function until(what: () => boolean) {
    const end = Date.now() + 10_000
    while (!what() && Date.now() < end) await Bun.sleep(20)
    expect(what()).toBe(true)
  }

  const ended = async (p: ReturnType<ReturnType<typeof notingGemini>['start']>) => {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    return { code, out, err: code ? err : '' }
  }

  test('a warm worker has its agent in a session before the question comes', async () => {
    const g = notingGemini()
    const p = g.start({ system: QUESTION.system, model: 'gemini' })
    await until(() => g.seen().includes('session/new'))
    expect(g.seen()).toEqual(['initialize', 'session/new'])
    p.stdin.write(JSON.stringify({ ...QUESTION, model: 'gemini' }))
    p.stdin.end()
    expect(await ended(p)).toEqual({ code: 0, out: '{"text":"lantern"}\n', err: '' })
    expect(g.seen()).toEqual(['initialize', 'session/new', 'session/prompt', 'session/close'])
  })

  test('a warm worker that gets no question closes its session and exits quietly', async () => {
    const g = notingGemini()
    const p = g.start({ system: QUESTION.system, model: 'gemini' })
    await until(() => g.seen().includes('session/new'))
    p.stdin.end()
    expect(await ended(p)).toEqual({ code: 0, out: '', err: '' })
    expect(g.seen()).toEqual(['initialize', 'session/new', 'session/close'])
  })

  test('a question on other terms than the warm start gets an agent of its own', async () => {
    const g = notingGemini()
    const p = g.start({ system: 'Other rules.', model: 'gemini' })
    await until(() => g.seen().includes('session/new'))
    p.stdin.write(JSON.stringify({ ...QUESTION, model: 'gemini' }))
    p.stdin.end()
    expect(await ended(p)).toEqual({ code: 0, out: '{"text":"lantern"}\n', err: '' })
    const seen = g.seen()
    expect(seen.filter((m) => m === 'initialize')).toHaveLength(2)
    // The warm one closed unasked; the new one asked once.
    expect(seen.slice(0, 3)).toEqual(['initialize', 'session/new', 'session/close'])
    expect(seen.filter((m) => m === 'session/prompt')).toHaveLength(1)
  })

  test('a question it cannot ask exits 1 with why', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ttyl-quick-'))
    const p = Bun.spawn([process.execPath, resolve(import.meta.dir, '../src/sdk-main.ts')], {
      cwd,
      env: { PATH: dirname(process.execPath), HOME: cwd, TTYL_ASK: '1' },
      stdin: new TextEncoder().encode(JSON.stringify({ prompt: 'hi', system: '', model: 'kimi' })),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    expect(code).toBe(1)
    expect(out).toBe('')
    expect(err.trim().split('\n').at(-1)).toBe("ttyl-sdk ask: Kimi Code isn't installed: ttyl couldn't find `kimi`.")
  })
})
