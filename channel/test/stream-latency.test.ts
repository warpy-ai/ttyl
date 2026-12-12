// #474: a recorded turn replayed in real time: the order of what goes out,
// and that streamed text leaves in small steady chunks, within the latency
// budget, for Claude (activityTracker) and for Codex and ACP (chunkedDraft
// into liveTurn, the path src/codex.ts and src/acp.ts take).
import { describe, expect, test } from 'bun:test'
import { activitySender, activityTracker, chunkedDraft, liveTurn, THROTTLE_MS } from '../src/activity.ts'
import { frameKind, LATENCY_BUDGET_MS, latencyLine, latencyMeter, queuedAt } from '../src/latency.ts'
import type { Request } from '../src/protocol.ts'

type Frame = Extract<Request, { type: 'activity' }>
type Seen = { at: number; waited: number; f: Frame }

/** A recorded turn: a word every ~15 ms for 1.2 s, then a tool, then a short answer. */
const WORDS = Array.from({ length: 80 }, (_, i) => `word${i} `)
const GAP_MS = 15

const clock = () => performance.now()
function recorder() {
  const seen: Seen[] = []
  const send = (f: unknown) => {
    const at = clock()
    seen.push({ at, waited: at - (queuedAt.get(f as object) ?? at), f: f as Frame })
  }
  return { seen, send }
}

/** Drafts (kind, text) in the order they went out. */
const drafts = (seen: Seen[]) => seen.flatMap((s) => (s.f.draft ? [s] : []))

function expectSteady(seen: Seen[], firstTokenAt: number, lastTokenAt: number) {
  const d = drafts(seen)
  // Small chunks: many frames, not one lump at the end.
  expect(d.length).toBeGreaterThanOrEqual(6)
  // The first words are on screen at once, not after a throttle window.
  expect(d[0]!.at - firstTokenAt).toBeLessThan(THROTTLE_MS / 2)
  // Append-only, in order.
  for (let i = 1; i < d.length; i++) expect(d[i]!.f.draft!.text.startsWith(d[i - 1]!.f.draft!.text)).toBe(true)
  // No stall: no gap between two drafts reaches the budget (a lump would be seconds).
  for (let i = 1; i < d.length; i++) expect(d[i]!.at - d[i - 1]!.at).toBeLessThan(LATENCY_BUDGET_MS)
  // Every change waited at most a slot, well under the budget; p95 too.
  const waits = d.map((s) => s.waited).sort((a, b) => a - b)
  expect(waits[Math.ceil(0.95 * waits.length) - 1]!).toBeLessThan(LATENCY_BUDGET_MS)
  // The last draft is a prefix of the text, at most one slot of words short of it; what is
  // left lands in the step (or the final draft) the moment the text is settled.
  const full = WORDS.join('')
  expect(full.startsWith(d.at(-1)!.f.draft!.text)).toBe(true)
  expect(full.length - d.at(-1)!.f.draft!.text.length).toBeLessThan(((THROTTLE_MS + GAP_MS) / GAP_MS) * 8)
  void lastTokenAt
}

describe('replayed turn', () => {
  test('Claude: text streams in steady chunks, then the tool step, then done', async () => {
    const { seen, send } = recorder()
    const a = activityTracker(send)
    a.begin('m_1')
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })
    const first = clock()
    for (const w of WORDS) {
      a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } })
      await Bun.sleep(GAP_MS)
    }
    const last = clock() - GAP_MS
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: WORDS.join('') }] } })
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'Bash', input: {} } } })
    const toolAt = clock()
    a.end()
    expectSteady(seen, first, last)
    // Order: begin, drafts, the text lands as a step as the tool starts, the tool step runs, done is last.
    const kinds = seen.map((s) => (s.f.done ? 'done' : s.f.entries?.[0]?.kind ?? (s.f.draft ? 'draft' : 'begin')))
    expect(kinds[0]).toBe('begin')
    expect(kinds.at(-1)).toBe('done')
    expect(kinds.indexOf('text')).toBeGreaterThan(kinds.lastIndexOf('draft') - 1)
    const toolStep = seen.find((s) => s.f.entries?.some((e) => e.kind === 'tool'))!
    // A tool step shows as its call starts (#502): within a tick, not a throttle window.
    expect(toolStep.at - toolAt).toBeLessThan(THROTTLE_MS)
  })

  for (const agent of ['Codex', 'ACP']) {
    test(`${agent}: chunks streamed through chunkedDraft arrive steady, steps in order`, async () => {
      const { seen, send } = recorder()
      const live = liveTurn(send)
      const chunks = chunkedDraft(live)
      live.begin('m_2')
      const first = clock()
      for (const w of WORDS) {
        chunks.add('text', w)
        await Bun.sleep(GAP_MS)
      }
      const last = clock() - GAP_MS
      // A tool starts: the text so far becomes a step, then the tool's.
      chunks.settle()
      live.step({ kind: 'tool', text: 'ran ls', id: 'c1' })
      live.end()
      expectSteady(seen, first, last)
      const order = seen.map((s) => (s.f.done ? 'done' : s.f.entries?.map((e) => e.kind).join('+') ?? (s.f.draft ? 'draft' : 'begin')))
      expect(order[0]).toBe('begin')
      // The settled text is whole in its step, not cut at the last draft.
      expect(seen.find((s) => s.f.entries?.[0]?.kind === 'text')!.f.entries![0]!.text).toBe(WORDS.join('').trim())
      expect(order.at(-1)).toBe('done')
      expect(order.indexOf('text')).toBeLessThan(order.indexOf('tool'))
    })
  }

  test('a burst of chunks in one read goes out as one draft, with no stall after it', async () => {
    const { seen, send } = recorder()
    const live = liveTurn(send)
    const chunks = chunkedDraft(live)
    live.begin('m_3')
    for (const w of WORDS.slice(0, 40)) chunks.add('text', w)
    await Bun.sleep(30)
    expect(drafts(seen)).toHaveLength(1)
    for (const w of WORDS.slice(40)) chunks.add('text', w)
    await Bun.sleep(THROTTLE_MS + 40)
    expect(drafts(seen)).toHaveLength(2)
    expect(drafts(seen)[1]!.f.draft!.text).toBe(WORDS.join(''))
  })
})

describe('latency budget', () => {
  test('the sender logs each turn\'s worker-to-ttyld p50/p95 when it ends, and flags a turn over budget', async () => {
    const logs: string[] = []
    const ack = (ms: number) => ({ request: (f: unknown) => (send_(f), new Promise<void>((r) => setTimeout(r, ms))) })
    let send_: (f: unknown) => void = () => {}
    for (const [ackMs, over] of [[5, false], [LATENCY_BUDGET_MS + 60, true]] as const) {
      logs.length = 0
      const hub = ack(ackMs)
      const sender = activitySender(hub as never, (m) => logs.push(m))
      send_ = () => {}
      const a = activityTracker(sender)
      a.begin('m_4')
      a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })
      for (const w of WORDS.slice(0, 20)) {
        a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } })
        await Bun.sleep(GAP_MS)
      }
      a.end()
      await Bun.sleep(ackMs + 40)
      const line = logs.find((l) => l.startsWith('activity latency:'))!
      expect(line).toBeDefined()
      expect(line.includes('OVER BUDGET')).toBe(over)
      const p95 = Number(/p95=(\d+)ms/.exec(line)![1])
      if (over) expect(p95).toBeGreaterThan(LATENCY_BUDGET_MS)
      else expect(p95).toBeLessThan(LATENCY_BUDGET_MS)
    }
  })
})

describe('frame kind tag (#474)', () => {
  test('frameKind: done wins, then entries, updates, draft', () => {
    expect(frameKind({ done: true, entries: [] })).toBe('done')
    expect(frameKind({ entries: [] })).toBe('entries')
    expect(frameKind({ updates: [] })).toBe('updates')
    expect(frameKind({})).toBe('draft')
  })

  test('the turn line names the slow frame kind; the totals are unchanged', () => {
    const m = latencyMeter()
    for (const ms of [10, 12, 15]) m.add(ms, 'draft')
    m.add(300, 'updates')
    const s = m.take()
    expect(s).toMatchObject({ n: 4, max: 300 })
    expect(s.kinds.draft).toMatchObject({ n: 3, max: 15 })
    expect(s.kinds.updates).toMatchObject({ n: 1, p95: 300, max: 300 })
    const line = latencyLine(s)
    expect(line).toContain('updates[n=1 p95=300ms max=300ms]')
    expect(line).toContain('OVER BUDGET')
    expect(m.take().n).toBe(0)
  })
})

describe('the wire stamp (#474)', () => {
  test('every live frame says when its change first happened, so the app can time it to the screen', () => {
    const out: Frame[] = []
    let t = 1000
    const live = liveTurn((f) => out.push(f as Frame), () => t, 1)
    live.begin('m_1')
    live.draft({ kind: 'text', text: 'Hel' })
    t = 1040
    live.draft({ kind: 'text', text: 'Hello' })
    live.end()
    const stamped = out.filter((f) => f.draft !== undefined)
    expect(stamped.length).toBeGreaterThan(0)
    for (const f of stamped) expect(f.queued_at).toBeGreaterThanOrEqual(1000)
    // The stamp is what the worker measures its own leg from.
    for (const f of out) expect(f.queued_at).toBe(queuedAt.get(f))
  })

  test('a draft that showed nothing leaves no wait behind for the first words that do (#549)', () => {
    let t = 1000
    const out: (Extract<Request, { type: 'activity' }> & { queued_at?: number })[] = []
    const live = liveTurn((f) => out.push(f as never), () => t, 120)
    live.begin('t1')
    // A thinking block opens with nothing to show; the model takes 2 s to say anything.
    live.draft({ kind: 'thinking', text: ' ' })
    t = 3000
    live.draft({ kind: 'text', text: 'hello' })
    const first = out.find((f) => f.draft !== undefined)!
    // The frame's change is the words arriving, not the empty block before them.
    expect(first.draft).toEqual({ kind: 'text', text: 'hello' })
    expect(first.queued_at).toBe(3000)
    expect(queuedAt.get(first)).toBe(3000)
  })
})
