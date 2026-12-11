import { expect, test } from 'bun:test'
import { panelStatus } from './panel-status.ts'
import type { ApprovalView, MateView, SubagentEntry, TurnView } from './types.ts'

const NOW = 1_000_000
const mate = (over: Partial<MateView>) => ({ id: 'c1', status: 'running', status_note: null, status_since: NOW - 14_000, ...over }) as MateView
const turn = (...lines: string[]): TurnView => ({ turn: 'm1', started_at: 0, entries: lines.map((text, at): SubagentEntry => ({ kind: 'tool', text, at })) })
/** A running turn whose newest step started `ago` ms before NOW. */
const started = (line: string, ago: number, over: Partial<TurnView> = {}): TurnView => ({
  turn: 'm1',
  started_at: NOW - 20_000,
  entries: [{ kind: 'tool', text: line, at: NOW - ago }],
  ...over,
})

// Each agent's step lines as the channel writes them (Claude's `toolLine`,
// Codex's `codexStepLine`, ACP's `acpToolLine`), and the header's words for
// them while they run, then once they're done.
const STEPS: Record<'claude' | 'codex' | 'acp', [string, string, string][]> = {
  claude: [
    ['WebSearch tokio select timeout', 'WebSearch tokio select timeout', 'Researching'],
    ['Edit /w/src/auth.ts', 'Edit auth.ts', 'Writing'],
    ['Bash Run the tests', 'Run the tests', 'Analyzing'],
  ],
  codex: [
    ['WebSearch tokio select timeout', 'WebSearch tokio select timeout', 'Researching'],
    ['Edit src/auth.rs, src/lib.rs', 'Edit src/auth.rs, src/lib.rs', 'Writing'],
    ['Bash cargo test', 'cargo test', 'Analyzing'],
  ],
  acp: [
    ['google_web_search tokio', 'google_web_search tokio', 'Researching'],
    ['write_file src/auth.rs', 'write_file auth.rs', 'Writing'],
    ['ran cargo test', 'cargo test', 'Analyzing'],
  ],
}

for (const [agent, steps] of Object.entries(STEPS))
  test(`a running ${agent} mate names the tool it runs and for how long, then what its last step did`, () => {
    for (const [line, running, done] of steps) {
      expect(panelStatus(mate({}), undefined, started(line, 3_000), NOW)).toEqual({ tone: 'working', text: running, time: '3s' })
      const ended = started(line, 3_000)
      ended.entries[0].status = 'done'
      expect(panelStatus(mate({}), undefined, ended, NOW)).toEqual({ tone: 'working', text: done, time: '14s' })
    }
  })

test("with the worker's beat, the tool says whether its processes work", () => {
  const beat = (active: boolean) => mate({ busy: { tool: 'Bash cargo test', since: NOW - 6 * 60_000, active } })
  const long = started('Bash cargo test', 6 * 60_000)
  expect(panelStatus(beat(true), undefined, long, NOW)).toEqual({ tone: 'working', text: 'cargo test', time: '6m', detail: 'working' })
  expect(panelStatus(beat(false), undefined, long, NOW)).toEqual({ tone: 'working', text: 'cargo test', time: '6m', detail: 'idle' })
})

test('a silent model is waited on, counted from its last sign of life', () => {
  const silent: TurnView = { turn: 'm1', started_at: NOW - 9_000, entries: [] }
  expect(panelStatus(mate({}), undefined, silent, NOW)).toEqual({ tone: 'working', text: 'Waiting on model', time: '9s' })
  // A tool that outlived a beat and ended: its end, on the view, is the sign.
  const after = mate({ last_activity_at: NOW - 12_000 })
  expect(panelStatus(after, undefined, started('Bash cargo test', 10 * 60_000), NOW)).toEqual({ tone: 'working', text: 'Waiting on model', time: '12s' })
})

test('a stored reply reads as finishing up, until the mate does more', () => {
  const replied = started('Bash ls', 30_000, { marks: { replied_at: NOW - 20_000 } })
  expect(panelStatus(mate({}), undefined, replied, NOW)).toEqual({ tone: 'done', text: 'Finishing up' })
  const more = started('Edit /w/notes.md', 2_000, { marks: { replied_at: NOW - 20_000 } })
  expect(panelStatus(mate({}), undefined, more, NOW)).toEqual({ tone: 'working', text: 'Edit notes.md', time: '2s' })
})

test('a running mate with no steps yet is thinking, or reads its note', () => {
  expect(panelStatus(mate({}), undefined, undefined, NOW)).toEqual({ tone: 'working', text: 'Thinking', time: '14s' })
  expect(panelStatus(mate({ status_note: 'reading auth.ts' }), undefined, undefined, NOW + 60_000)).toEqual({ tone: 'working', text: 'Researching', time: '1m' })
})

test('a sleeping mate whose message waits for memory says so, not that it thinks', () => {
  const note = 'memory is under pressure; 1 mate finishing first'
  expect(panelStatus(mate({ asleep: true, status_note: note }), undefined, undefined, NOW)).toEqual({ tone: 'idle', text: note })
  expect(panelStatus(mate({ asleep: true, status_note: note }), undefined, { ...turn('Bash x'), ended_at: 5 }, NOW)).toEqual({ tone: 'idle', text: note })
})

test("an ended turn's last step no longer names the work", () => {
  expect(panelStatus(mate({}), undefined, { ...turn('WebSearch x'), ended_at: 5 }, NOW)).toMatchObject({ text: 'Thinking' })
})

test('asks, errors, stalls, done and idle keep their phrases', () => {
  const ask = { tool_name: 'Bash', input_preview: 'git push origin main' } as ApprovalView
  const ended = { ...turn('Edit a.ts'), ended_at: new Date(2026, 0, 1, 12, 46).getTime() }
  expect(panelStatus(mate({ status: 'ask' }), ask, undefined, NOW)).toEqual({ tone: 'ask', text: 'Asks to run git push' })
  expect(panelStatus(mate({ status: 'error', status_note: 'crashed' }), undefined, undefined, NOW)).toEqual({ tone: 'error', text: 'crashed' })
  expect(panelStatus(mate({ status: 'stalled' }), undefined, turn('Bash x'), NOW)).toEqual({ tone: 'stalled', text: 'Stalled · 14s' })
  expect(panelStatus(mate({ status: 'waiting' }), undefined, ended, NOW)).toEqual({ tone: 'done', text: 'Done · 12:46' })
  expect(panelStatus(mate({ status: 'waiting', asleep: true }), undefined, ended, NOW)).toMatchObject({ tone: 'idle' })
})

test('an ask to edit names the file alone, from a Mac or a Windows path', () => {
  const edit = (input_preview: string) => panelStatus(mate({ status: 'ask' }), { tool_name: 'Edit', input_preview } as ApprovalView, undefined, NOW).text
  expect(edit('/w/src/auth.ts')).toBe('Asks to edit auth.ts')
  expect(edit('C:\\w\\src\\auth.ts')).toBe('Asks to edit auth.ts')
})
