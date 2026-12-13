import { describe, expect, test } from 'bun:test'
import { activity, BEAT_MS, doing, liveness, liveRow, QUIET_MS, type Activity } from './activity.ts'
import type { MateView, SubagentEntry, TurnDraft, TurnView } from './types.ts'

let at = 0
const turn = (entries: SubagentEntry[], draft?: TurnDraft): TurnView => ({ turn: 'm1', started_at: 0, entries, draft })
const tool = (text: string): SubagentEntry => ({ kind: 'tool', text, at: ++at })
const running = (...entries: SubagentEntry[]) => activity(null, turn(entries))

// Each agent's step lines as the channel writes them: Claude's `toolLine`,
// Codex's `codexStepLine`, ACP's `acpToolLine` (the agent's own title, or
// "ran …" for a command).
const LINES: Record<'claude' | 'codex' | 'acp', [string, Activity][]> = {
  claude: [
    ['WebSearch tokio select timeout', 'researching'],
    ['WebFetch https://docs.rs/tokio', 'researching'],
    ['Read /w/src/auth.ts', 'researching'],
    ['Grep fn parse', 'researching'],
    ['Glob src/**/*.ts', 'researching'],
    ['Edit /w/src/auth.ts', 'writing'],
    ['Write /w/src/new.ts', 'writing'],
    ['Bash Run the tests', 'analyzing'],
    ['Subagent review the diff', 'analyzing'],
  ],
  codex: [
    ['WebSearch tokio select timeout', 'researching'],
    ['Edit src/auth.rs, src/lib.rs', 'writing'],
    ['Bash cargo test', 'analyzing'],
    ['Subagent review the diff', 'analyzing'],
    ['github search_issues', 'researching'],
  ],
  acp: [
    ['google_web_search tokio', 'researching'],
    ['Searching the web for: "tokio select"', 'researching'],
    ['web_fetch https://docs.rs/tokio', 'researching'],
    ['read_file src/auth.rs', 'researching'],
    ['ReadFile src/auth.rs', 'researching'],
    ['write_file src/auth.rs', 'writing'],
    ['WriteFile src/auth.rs', 'writing'],
    ['ran cargo test', 'analyzing'],
  ],
}

describe('the last step names what a running mate does', () => {
  for (const [agent, lines] of Object.entries(LINES)) {
    test(agent, () => {
      for (const [line, want] of lines) expect([line, running(tool('Read a.ts'), tool(line))]).toEqual([line, want])
    })
  }

  test('the step beats the note', () => {
    expect(activity('editing the parser', turn([tool('WebSearch parser combinators')]))).toBe('researching')
  })

  test('words being written are writing, thoughts are thinking', () => {
    expect(activity(null, turn([tool('WebSearch x')], { kind: 'text', text: 'Here is' }))).toBe('writing')
    expect(activity(null, turn([tool('Edit a.ts')], { kind: 'thinking', text: 'hm' }))).toBe('thinking')
  })

  test('after its words, a thought or a failed step, the mate is thinking', () => {
    expect(running(tool('Edit a.ts'), { kind: 'text', text: 'Done with that.', at: ++at })).toBe('thinking')
    expect(running(tool('Edit a.ts'), { kind: 'thinking', text: 'next', at: ++at })).toBe('thinking')
    expect(running(tool('Bash x'), { kind: 'error', text: 'exit 1', at: ++at })).toBe('thinking')
  })

  test("an ACP step's kind decides over its title's words", () => {
    const acp = (text: string, tool_kind: SubagentEntry['tool_kind']): SubagentEntry => ({ ...tool(text), tool_kind })
    expect(running(acp('Checking the docs page', 'fetch'))).toBe('researching')
    expect(running(acp('Removing old.ts', 'edit'))).toBe('writing')
    expect(running(acp('Checking the docs page', 'unknown'))).toBe('analyzing')
  })

  test('a tool with no known kind or words falls back to the note', () => {
    expect(activity('reading auth.ts', turn([tool('mcp_thing do_it')]))).toBe('researching')
    expect(activity(null, turn([tool('mcp_thing do_it')]))).toBe('thinking')
  })
})

test('a turn with no steps reads the note', () => {
  expect(activity('reading auth.ts', turn([]))).toBe('researching')
  expect(activity('editing the date parser')).toBe('writing')
  expect(activity('running the tests')).toBe('analyzing')
  expect(activity('pondering')).toBe('thinking')
  expect(activity(null)).toBe('thinking')
})

describe('liveness: what the header says a running mate is doing', () => {
  const NOW = 1_000_000
  const view = (over: Partial<MateView> = {}) => ({ status_note: null, ...over })
  const live = (entries: SubagentEntry[], over: Partial<TurnView> = {}): TurnView => ({ turn: 'm1', started_at: NOW - 20_000, entries, ...over })
  const step = (text: string, ago: number): SubagentEntry => ({ kind: 'tool', text, at: NOW - ago })
  // Each agent's line for a command, as its worker writes it; ttyld's beat carries the same line.
  const COMMANDS = { claude: 'Bash cargo test', codex: 'Bash cargo test', acp: 'ran cargo test' }

  for (const [agent, line] of Object.entries(COMMANDS))
    test(`the same for a ${agent} mate`, () => {
      const beat = (active: boolean) => view({ busy: { tool: line, since: NOW - 360_000, active } })
      // A tool with a beat: working, or idle.
      expect(liveness(beat(true), live([step(line, 360_000)]), NOW)).toEqual({ kind: 'tool', line, since: NOW - 360_000, procs: 'working' })
      expect(liveness(beat(false), live([step(line, 360_000)]), NOW)).toEqual({ kind: 'tool', line, since: NOW - 360_000, procs: 'idle' })
      // A tool too young for a beat: the newest step, with no word on its processes.
      expect(liveness(view(), live([step(line, 4_000)]), NOW)).toEqual({ kind: 'tool', line, since: NOW - 4_000 })
      // No tool open, nothing streaming, quiet past QUIET_MS: the model.
      expect(liveness(view(), live([step(line, BEAT_MS + 1)], { started_at: NOW - 100_000 }), NOW)).toEqual({ kind: 'model', since: NOW - BEAT_MS - 1 })
      expect(liveness(view(), live([]), NOW)).toEqual({ kind: 'model', since: NOW - 20_000 })
      // The reply is stored and nothing followed it.
      const replied = live([step(line, 30_000)], { marks: { replied_at: NOW - 10_000 } })
      expect(liveness(view(), replied, NOW)).toEqual({ kind: 'finishing', since: NOW - 10_000 })
      // Plain: words streaming, or quiet for less than QUIET_MS.
      expect(liveness(view(), live([step(line, 30_000)], { draft: { kind: 'text', text: 'All green.' } }), NOW)).toEqual({ kind: 'doing', activity: 'writing' })
      expect(liveness(view(), live([], { started_at: NOW - QUIET_MS + 1 }), NOW)).toEqual({ kind: 'doing', activity: 'thinking' })
    })

  test("the latest sign of life counts, the view's included", () => {
    const quiet = live([step('Bash cargo test', 600_000)], { marks: { first_output_at: NOW - 590_000 } })
    expect(liveness(view({ last_activity_at: NOW - 7_000 }), quiet, NOW)).toEqual({ kind: 'model', since: NOW - 7_000 })
    expect(liveness(view({ last_activity_at: NOW - 3_000 }), quiet, NOW).kind).toBe('doing')
  })

  test("a step that ended, or that the reply followed, isn't open", () => {
    const done = step('Bash ls', 2_000)
    expect(liveness(view(), live([{ ...done, status: 'done' }]), NOW).kind).toBe('doing')
    expect(liveness(view(), live([done], { marks: { replied_at: NOW - 1_000 } }), NOW).kind).toBe('finishing')
  })

  test('a step after the reply is more work, not finishing', () => {
    const more = live([step('Edit /w/notes.md', 2_000)], { marks: { replied_at: NOW - 9_000 } })
    expect(liveness(view(), more, NOW)).toEqual({ kind: 'tool', line: 'Edit /w/notes.md', since: NOW - 2_000 })
  })

  test('with no running turn, only the beat or the note speak', () => {
    const ended = live([step('Bash ls', 2_000)], { ended_at: NOW - 1_000 })
    expect(liveness(view({ status_note: 'reading auth.ts' }), ended, NOW)).toEqual({ kind: 'doing', activity: 'researching' })
    expect(liveness(view({ busy: { tool: 'Bash make', since: NOW - 90_000, active: true } }), undefined, NOW).kind).toBe('tool')
  })
})


describe("the working row: the step's word and what it does", () => {
  const NOW = 2_000_000
  const view = { status_note: null }
  const live = (entries: SubagentEntry[], over: Partial<TurnView> = {}): TurnView => ({ turn: 'm1', started_at: NOW - 20_000, entries, ...over })
  const step = (text: string, ago = 1_000, more: Partial<SubagentEntry> = {}): SubagentEntry => ({ kind: 'tool', text, at: NOW - ago, ...more })

  test('each step kind maps to its state, with its label inline', () => {
    const rows: [string, Activity, string][] = [
      ['Read /w/app/src/views/Bar.tsx', 'researching', 'Reading Bar.tsx'],
      ['Grep merge_method app/src', 'researching', 'Searching merge_method app/src'],
      ['WebFetch https://docs.rs/tokio', 'researching', 'Fetching https://docs.rs/tokio'],
      ['Bash cargo test -p ttyld', 'analyzing', 'Running cargo test -p ttyld'],
      ['ran bun test', 'analyzing', 'Running bun test'],
      ['Edit /w/src/auth.ts', 'writing', 'Editing auth.ts'],
      ['Edit src/auth.rs, src/lib.rs', 'writing', 'Editing src/auth.rs, src/lib.rs'],
      ['Subagent review the diff', 'analyzing', 'review the diff'],
    ]
    for (const [line, state, detail] of rows) expect([line, liveRow(view, live([step(line)]), NOW)]).toEqual([line, { state, detail }])
  })

  test("an ACP step's kind decides its label", () => {
    expect(doing({ text: 'Checking the docs page', tool_kind: 'fetch' })).toBe('Checking the docs page')
    expect(doing({ text: 'mcp_thing do_it' })).toBe('mcp_thing do_it')
  })

  test('an ended step keeps its label until the next one', () => {
    expect(liveRow(view, live([step('Read /w/a.ts', 2_000, { status: 'done' })]), NOW)).toEqual({ state: 'researching', detail: 'Reading a.ts' })
  })

  test('thinking, words, a silent model and a reply in', () => {
    expect(liveRow(view, live([step('Edit a.ts', 2_000), { kind: 'thinking', text: 'hm', at: NOW - 1_000 }]), NOW)).toEqual({ state: 'thinking' })
    expect(liveRow(view, live([step('Edit a.ts', 30_000)], { draft: { kind: 'text', text: 'Fixed.' } }), NOW)).toEqual({ state: 'writing' })
    expect(liveRow(view, live([], { started_at: NOW - 60_000 }), NOW)).toEqual({ state: 'thinking', detail: 'Waiting on model' })
    expect(liveRow(view, live([step('Bash ls', 30_000, { status: 'done' })], { marks: { replied_at: NOW - 10_000 } }), NOW)).toEqual({ state: 'writing', detail: 'Finishing up' })
  })

  test("ttyld's busy beat names the tool when the turn hasn't caught up", () => {
    const beat = { status_note: null, busy: { tool: 'Bash cargo build', since: NOW - 90_000, active: true } }
    expect(liveRow(beat, live([]), NOW)).toEqual({ state: 'analyzing', detail: 'Running cargo build' })
  })
})
