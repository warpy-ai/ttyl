import { expect, test } from 'bun:test'
import { panelStatus } from './panel-status.ts'
import type { ApprovalView, MateView, SubagentEntry, TurnView } from './types.ts'

const NOW = 1_000_000
const mate = (over: Partial<MateView>) => ({ id: 'c1', status: 'running', status_note: null, status_since: NOW - 14_000, ...over }) as MateView
const turn = (...lines: string[]): TurnView => ({ turn: 'm1', started_at: 0, entries: lines.map((text, at): SubagentEntry => ({ kind: 'tool', text, at })) })

// Each agent's step lines as the channel writes them: Claude's `toolLine`,
// Codex's `codexStepLine`, ACP's `acpToolLine`.
const STEPS: Record<'claude' | 'codex' | 'acp', [string, string][]> = {
  claude: [
    ['WebSearch tokio select timeout', 'Researching'],
    ['Edit /w/src/auth.ts', 'Writing'],
    ['Bash Run the tests', 'Analyzing'],
  ],
  codex: [
    ['WebSearch tokio select timeout', 'Researching'],
    ['Edit src/auth.rs, src/lib.rs', 'Writing'],
    ['Bash cargo test', 'Analyzing'],
  ],
  acp: [
    ['google_web_search tokio', 'Researching'],
    ['write_file src/auth.rs', 'Writing'],
    ['ran cargo test', 'Analyzing'],
  ],
}

for (const [agent, steps] of Object.entries(STEPS))
  test(`a running ${agent} mate says what its last step does, and for how long`, () => {
    for (const [line, word] of steps) expect(panelStatus(mate({}), undefined, turn(line), NOW)).toEqual({ tone: 'working', text: word, time: '14s' })
  })

test('a running mate with no steps yet is thinking, or reads its note', () => {
  expect(panelStatus(mate({}), undefined, undefined, NOW)).toEqual({ tone: 'working', text: 'Thinking', time: '14s' })
  expect(panelStatus(mate({ status_note: 'reading auth.ts' }), undefined, undefined, NOW + 60_000)).toEqual({ tone: 'working', text: 'Researching', time: '1m' })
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
