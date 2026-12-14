import { describe, expect, test } from 'bun:test'
import { activityTracker, chunkedDraft, liveTurn, partialJsonString, type LiveSink } from '../src/activity.ts'
import type { Request } from '../src/protocol.ts'

type Frame = Extract<Request, { type: 'activity' }>

// The `queued_at` stamp is the wall clock; its own test reads it.
const bare = (f: unknown): Frame => {
  const { queued_at: _, ...rest } = f as Frame & { queued_at?: number }
  return rest as Frame
}

const delta = (text: string, kind: 'text_delta' | 'thinking_delta' = 'text_delta') => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_delta', index: 0, delta: kind === 'text_delta' ? { type: kind, text } : { type: kind, thinking: text } },
})
const start = (type: string) => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_start', index: 0, content_block: { type } },
})

describe('activity', () => {
  test('streamed text goes out as a throttled draft, then as a step once more follows it', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 5)
    a.begin('m_1')
    a.feed(start('text'))
    // The first words go out at once; the rest waits for its slot.
    a.feed(delta('Hel'))
    expect(out[1]).toEqual({ type: 'activity', turn: 'm_1', draft: { kind: 'text', text: 'Hel' } })
    a.feed(delta('lo'))
    expect(out).toHaveLength(2)
    await Bun.sleep(15)
    expect(out[2]).toEqual({ type: 'activity', turn: 'm_1', draft: { kind: 'text', text: 'Hello' } })
    // Landed, it may be the answer (#453): the draft stays up.
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Hello' }] } })
    expect(out).toHaveLength(3)
    // More follows, so it was no answer.
    a.feed(start('thinking'))
    expect(out[3]).toEqual({ type: 'activity', turn: 'm_1', entries: [{ kind: 'text', text: 'Hello', at: 1 }], draft: null })
    // A last text no reply took is a step too, once the turn ends.
    a.feed(start('text'))
    a.feed(delta('Done.'))
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Done.' }] } })
    a.end()
    expect(out.slice(-2)).toEqual([
      { type: 'activity', turn: 'm_1', entries: [{ kind: 'text', text: 'Done.', at: 1 }], draft: null },
      { type: 'activity', turn: 'm_1', done: true },
    ])
  })

  test('a long draft goes out whole, so the app only ever appends to it', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 1)
    a.begin('m_9')
    a.feed(start('text'))
    const first = 'a'.repeat(5000)
    a.feed(delta(first))
    await Bun.sleep(5)
    a.feed(delta('b'.repeat(10)))
    await Bun.sleep(5)
    const drafts = out.flatMap((f) => (f.draft ? [f.draft.text] : []))
    expect(drafts).toEqual([first, first + 'b'.repeat(10)])
  })

  test('thinking streams too; subagent messages and quiet tools stay out', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 1)
    a.begin('m_2')
    a.feed(start('thinking'))
    a.feed(delta('hmm', 'thinking_delta'))
    await Bun.sleep(5)
    expect(out[1].draft).toEqual({ kind: 'thinking', text: 'hmm' })
    a.feed({ type: 'assistant', parent_tool_use_id: 'toolu_agent', message: { content: [{ type: 'text', text: 'inside a subagent' }] } })
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_use', name: 'mcp__ttyl__set_status', input: {} },
          { type: 'tool_use', name: 'Agent', input: { description: 'Audit open PRs' } },
          { type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } },
        ],
      },
    })
    a.feed({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', is_error: true, content: 'no such file' }] } })
    const steps = out.flatMap((f) => f.entries ?? []).map((e) => `${e.kind}: ${e.text}`)
    expect(steps).toEqual(['tool: Subagent Audit open PRs', 'tool: Read src/a.ts', 'error: no such file'])
  })

  test('nothing goes out between turns', () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)))
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'x' }] } })
    a.end()
    expect(out).toEqual([])
  })

  test('the reply streams as the draft while the mate writes it through the reply tool', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 1)
    a.begin('m_3')
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'mcp__ttyl__reply', input: {} } } })
    const json = (partial_json: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } } })
    a.feed(json('{"msg_id": "m_3", "te'))
    a.feed(json('xt": "Turned off all '))
    await Bun.sleep(5)
    a.feed(json('7 workflows.\\nNone were'))
    await Bun.sleep(5)
    const drafts = out.flatMap((f) => (f.draft ? [f.draft.text] : []))
    expect(drafts).toEqual(['Turned off all ', 'Turned off all 7 workflows.\nNone were'])
  })

  test("the reply tool's draft stays up, whole, until ttyld has the reply (#453)", async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 50)
    a.begin('m_3')
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'mcp__ttyl__reply', input: {} } } })
    const json = (partial_json: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } } })
    a.feed(json('{"msg_id": "m_3", "text": "Turned off all 7 workflows.'))
    await Bun.sleep(60)
    a.feed(json(' None were running."}'))
    // It lands as the mate's message, never as a step. The rest of its words
    // go out at once, and stay while the tool stores the reply.
    const input = { msg_id: 'm_3', text: 'Turned off all 7 workflows. None were running.' }
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__ttyl__reply', input }] } })
    const draft = (text: string): Frame => ({ type: 'activity', turn: 'm_3', draft: { kind: 'text', text } })
    expect(out.slice(1)).toEqual([draft('Turned off all 7 workflows.'), draft(input.text)])
    await Bun.sleep(60)
    expect(out).toHaveLength(3)
    // The tool returned: ttyld has the reply, and the box shows it in the draft's place.
    a.feed({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'sent' }] } })
    expect(out.slice(3)).toEqual([{ type: 'activity', turn: 'm_3', draft: null }])
    expect(out.flatMap((f) => f.entries ?? [])).toEqual([])
  })

  test("looking up ttyl's own tools, and their refusals, are no steps", () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 1)
    a.begin('m_4')
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_use', id: 'q1', name: 'ToolSearch', input: { query: 'select:mcp__ttyl__reply,mcp__ttyl__suggest_name' } },
          { type: 'tool_use', id: 'q2', name: 'mcp__ttyl__suggest_name', input: { name: 'hue' } },
          { type: 'tool_use', id: 'q3', name: 'ToolSearch', input: { query: 'select:WebFetch' } },
        ],
      },
    })
    a.feed({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'q2', is_error: true, content: 'you already have a name' }] } })
    expect(out.flatMap((f) => f.entries ?? []).map((e) => e.text)).toEqual(['ToolSearch select:WebFetch'])
  })
})

describe('a tool step and its end', () => {
  test('a step goes out running; its end goes out once, a non-zero exit failed, and only for a step the turn sent', () => {
    const out: Frame[] = []
    const live = liveTurn((f) => out.push(bare(f)), () => 3, 1)
    live.begin('m_1')
    live.step({ kind: 'tool', text: 'Bash make', id: 'c1', input: ' make all ' })
    live.toolEnd('c1', { failed: false, exit_code: 2, output: 'make: *** [all] Error 2\n\n' })
    live.toolEnd('c1', { failed: false, exit_code: 0 })
    live.toolEnd('never-a-step', { failed: false })
    expect(out.slice(1)).toEqual([
      { type: 'activity', turn: 'm_1', entries: [{ kind: 'tool', text: 'Bash make', at: 3, id: 'c1', status: 'running', input: 'make all' }] },
      { type: 'activity', turn: 'm_1', updates: [{ id: 'c1', status: 'failed', exit_code: 2, ended_at: 3, output: 'make: *** [all] Error 2' }] },
    ])
  })

  test('an exit code ttyld cannot hold as an i32 still fails the step but goes unsaid', () => {
    const out: Frame[] = []
    const live = liveTurn((f) => out.push(bare(f)), () => 3, 1)
    live.begin('m_1')
    live.step({ kind: 'tool', text: 'Bash x', id: 'c1', input: 'x' })
    live.toolEnd('c1', { failed: true, exit_code: 99999999999 })
    expect(out.at(-1)).toEqual({ type: 'activity', turn: 'm_1', updates: [{ id: 'c1', status: 'failed', ended_at: 3 }] })
  })

  test('a step still running when its turn ends sends no end into the next turn', () => {
    const out: Frame[] = []
    const live = liveTurn((f) => out.push(bare(f)), () => 3, 1)
    live.begin('m_1')
    live.step({ kind: 'tool', text: 'Bash x', id: 'c1', input: 'x' })
    live.end()
    live.begin('m_2')
    const sent = out.length
    live.toolEnd('c1', { failed: false, exit_code: 0 })
    expect(out.length).toBe(sent)
  })

  test('a long command keeps its start and a long output its end, and neither cut splits a character', () => {
    const out: Frame[] = []
    const live = liveTurn((f) => out.push(bare(f)), () => 3, 1)
    live.begin('m_1')
    // Each emoji is two UTF-16 units; the cuts fall in the middle of one.
    const command = `echo ${'😀'.repeat(1500)}`
    live.step({ kind: 'tool', text: 'Bash echo', id: 'c1', input: command })
    live.toolEnd('c1', { failed: false, output: `${'😀'.repeat(3000)}tail!` })
    const step = out[1].entries![0]
    const update = out[2].updates![0]
    expect(step.input!.startsWith('echo 😀')).toBe(true)
    expect(step.input!.endsWith('😀…')).toBe(true)
    expect(step.input!.length).toBeLessThanOrEqual(2001)
    expect(update.output!.startsWith('…😀')).toBe(true)
    expect(update.output!.endsWith('😀tail!')).toBe(true)
    expect(update.output!.length).toBeLessThanOrEqual(4001)
    expect(JSON.stringify(out)).not.toMatch(/\\ud[89a-f]/i)
  })
})

describe('partialJsonString', () => {
  test('reads a string field from JSON still being written', () => {
    expect(partialJsonString('{"msg_id": "m', 'text')).toBeNull()
    expect(partialJsonString('{"msg_id": "m", "text": "', 'text')).toBe('')
    expect(partialJsonString('{"text": "a \\"b\\" \\u00e9', 'text')).toBe('a "b" é')
    expect(partialJsonString('{"text": "cut \\', 'text')).toBe('cut ')
    expect(partialJsonString('{"text": "cut \\u00', 'text')).toBe('cut ')
    expect(partialJsonString('{"text": "done", "options": ["x"]}', 'text')).toBe('done')
    expect(partialJsonString('{"context": "the text: \\"x\\"", "text": "y', 'text')).toBe('y')
  })
})

describe('coalescing', () => {
  test("the reply's text is parsed once per flush, not once per token, and comes out exact", async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 5)
    a.begin('m_4')
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'mcp__ttyl__reply', input: {} } } })
    const json = (partial_json: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } } })
    const text = String.raw`Done: 3 files, \"quoted\", a tab\there and \u00e9.`
    const whole = `{"msg_id": "m_4", "text": "${text}"}`
    // One token at a time, as the SDK streams it.
    let reads = 0
    const realExec = RegExp.prototype.exec
    RegExp.prototype.exec = function (this: RegExp, s: string) {
      if (this.source.includes('"text"')) reads++
      return realExec.call(this, s)
    }
    try {
      for (const c of whole) a.feed(json(c))
    } finally {
      RegExp.prototype.exec = realExec
    }
    // The first token's slot reads it once (nothing to show yet); the rest wait.
    expect(reads).toBeLessThanOrEqual(1)
    await Bun.sleep(15)
    const drafts = out.flatMap((f) => (f.draft ? [f.draft.text] : []))
    expect(drafts).toEqual(['Done: 3 files, "quoted", a tab\there and é.'])
    // A flush with nothing new sends nothing.
    a.feed(json(''))
    await Bun.sleep(15)
    expect(out.flatMap((f) => (f.draft ? [f.draft.text] : []))).toHaveLength(1)
  })

  test('a reply that has not reached its text yet leaves the draft shown', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 1)
    a.begin('m_5')
    a.feed(start('text'))
    a.feed(delta('Let me answer.'))
    await Bun.sleep(5)
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'mcp__ttyl__reply', input: {} } } })
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"msg_id": "m_5", ' } } })
    await Bun.sleep(5)
    expect(out.map((f) => f.draft).filter((d) => d !== undefined)).toEqual([{ kind: 'text', text: 'Let me answer.' }])
  })

  test('the draft never outlives the turn: end drops a pending flush', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 5)
    a.begin('m_6')
    a.feed(start('text'))
    a.feed(delta('half'))
    a.feed(delta(' a tho'))
    a.end()
    await Bun.sleep(15)
    expect(out).toEqual([
      { type: 'activity', turn: 'm_6' },
      { type: 'activity', turn: 'm_6', draft: { kind: 'text', text: 'half' } },
      { type: 'activity', turn: 'm_6', done: true },
    ])
  })
})

describe('chunkedDraft', () => {
  const sink = () => {
    const calls: string[] = []
    const live: LiveSink = {
      draft: (d) => calls.push(`draft ${d && typeof d !== 'function' ? `${d.kind}:${d.text}` : 'null'}`),
      step: (...e) => calls.push(...e.map((x) => `step ${x.kind}:${x.text}`)),
    }
    return { calls, live }
  }

  test('chunks from one read go out as one draft, with the exact text', async () => {
    const { calls, live } = sink()
    const c = chunkedDraft(live)
    for (const t of ['Hel', 'lo, ', 'wor', 'ld', '\n', '']) c.add('text', t)
    expect(calls).toEqual([])
    await Promise.resolve()
    expect(calls).toEqual(['draft text:Hello, world\n'])
    c.add('text', '!')
    await Promise.resolve()
    expect(calls.at(-1)).toBe('draft text:Hello, world\n!')
  })

  test('a step, a question or the end comes after the text it follows', async () => {
    const { calls, live } = sink()
    const c = chunkedDraft(live)
    c.add('thinking', 'pondering')
    c.add('text', 'Running it')
    // The change of kind settled the thinking at once.
    expect(calls).toEqual(['draft null', 'step thinking:pondering'])
    c.flush()
    expect(calls.at(-1)).toBe('draft text:Running it')
    c.add('text', ' now')
    c.settle()
    expect(calls.slice(-2)).toEqual(['draft null', 'step text:Running it now'])
    c.add('text', 'gone')
    c.drop()
    await Promise.resolve()
    // Neither a settle nor a drop lets a stale draft out afterwards.
    expect(calls.slice(-2)).toEqual(['step text:Running it now', 'draft null'])
  })
})

describe('a tool step shows when its call starts (#474)', () => {
  const toolStart = (id: string) => ({
    type: 'stream_event',
    parent_tool_use_id: null,
    event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id, name: 'Bash', input: {} } },
  })
  test('it goes out running as its name, then takes its line and command when the call lands, with no second step', () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 5)
    a.begin('m_1')
    a.feed(toolStart('tu_1'))
    const first = out.flatMap((f) => f.entries ?? [])
    expect(first).toEqual([{ kind: 'tool', text: 'Bash', at: 1, id: 'tu_1', status: 'running' }])
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls -la' } }] },
    })
    expect(out.flatMap((f) => f.entries ?? [])).toHaveLength(1)
    const [update] = out.flatMap((f) => f.updates ?? [])
    expect(update!.id).toBe('tu_1')
    expect(update!.text).toContain('ls -la')
    expect(update!.input).toBe('ls -la')
    // Its end still closes the same step.
    a.feed({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' }] } })
    expect(out.flatMap((f) => f.updates ?? []).at(-1)!.status).toBe('done')
  })
  test('an edit step that starts early still carries its path for session touches (#722)', () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 5)
    a.begin('m_1')
    a.feed({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'Edit', input: {} } },
    })
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'Edit', input: { file_path: '/r/src/a.ts' } }] },
    })
    const [update] = out.flatMap((f) => f.updates ?? [])
    expect(update!.id).toBe('tu_1')
    expect(update!.input).toBe('/r/src/a.ts')
  })
  const blockEv = (index: number, content_block: unknown) => ({
    type: 'stream_event',
    parent_tool_use_id: null,
    event: { type: 'content_block_start', index, content_block },
  })
  const delta = (index: number, d: unknown) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index, delta: d } })

  test('text that came before the tool in the same message is stored first, and only once', () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 5)
    a.begin('m_1')
    a.feed(blockEv(0, { type: 'text', text: '' }))
    a.feed(delta(0, { type: 'text_delta', text: 'Let me look' }))
    a.feed(toolStart('tu_1'))
    expect(out.flatMap((f) => f.entries ?? []).map((e) => `${e.kind}:${e.text}`)).toEqual(['text:Let me look', 'tool:Bash'])
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'text', text: 'Let me look' },
          { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls' } },
        ],
      },
    })
    expect(out.flatMap((f) => f.entries ?? [])).toHaveLength(2)
  })

  test('a turn that ends before the call lands closes its early step as failed', () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(bare(f)), () => 1, 5)
    a.begin('m_1')
    a.feed(toolStart('tu_1'))
    a.end()
    const last = out.flatMap((f) => f.updates ?? []).at(-1)!
    expect(last.id).toBe('tu_1')
    expect(last.status).toBe('failed')
  })
})


describe('a recorded turn, replayed (#474, #469)', () => {
  test('thinking and text show while they stream, the tool step follows the reasoning, and no draft stalls', async () => {
    const out: { at: number; f: Frame }[] = []
    const t0 = Date.now()
    const a = activityTracker((f) => out.push({ at: Date.now() - t0, f: f as Frame }), Date.now, 10)
    a.begin('m_1')
    a.feed(start('thinking'))
    for (let i = 0; i < 12; i++) {
      a.feed(delta(`t${i} `, 'thinking_delta'))
      await Bun.sleep(4)
    }
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'thinking', thinking: 'done thinking' },
          { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls' } },
        ],
      },
    })
    const toolAt = out.findIndex((o) => o.f.entries?.some((e) => e.kind === 'tool'))
    expect(toolAt).toBeGreaterThan(-1)
    // The reasoning was on screen before the tool, not after.
    const thoughts = out.slice(0, toolAt).filter((o) => o.f.draft?.kind === 'thinking')
    expect(thoughts.length).toBeGreaterThan(1)
    expect(thoughts.at(-1)!.f.draft!.text.startsWith('t0 t1')).toBe(true)
    // Steady: draft frames come at the throttle, never a long stall in between.
    const gaps = thoughts.slice(1).map((o, i) => o.at - thoughts[i]!.at)
    expect(Math.max(...gaps)).toBeLessThan(150)
  })
})
