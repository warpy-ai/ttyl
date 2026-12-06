import { describe, expect, test } from 'bun:test'
import { activity, type Activity } from './activity.ts'
import type { SubagentEntry, TurnDraft, TurnView } from './types.ts'

let at = 0
const turn = (entries: SubagentEntry[], draft?: TurnDraft): TurnView => ({ turn: 'm1', started_at: 0, entries, draft })
const tool = (text: string): SubagentEntry => ({ kind: 'tool', text, at: ++at })
const running = (...entries: SubagentEntry[]) => activity('running', null, turn(entries))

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
    expect(activity('running', 'editing the parser', turn([tool('WebSearch parser combinators')]))).toBe('researching')
  })

  test('words being written are writing, thoughts are thinking', () => {
    expect(activity('running', null, turn([tool('WebSearch x')], { kind: 'text', text: 'Here is' }))).toBe('writing')
    expect(activity('running', null, turn([tool('Edit a.ts')], { kind: 'thinking', text: 'hm' }))).toBe('thinking')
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
    expect(activity('running', 'reading auth.ts', turn([tool('mcp_thing do_it')]))).toBe('researching')
    expect(activity('running', null, turn([tool('mcp_thing do_it')]))).toBe('thinking')
  })
})

test('a turn with no steps reads the note', () => {
  expect(activity('running', 'reading auth.ts', turn([]))).toBe('researching')
  expect(activity('running', 'editing the date parser')).toBe('writing')
  expect(activity('running', 'running the tests')).toBe('analyzing')
  expect(activity('running', 'pondering')).toBe('thinking')
  expect(activity('running', null)).toBe('thinking')
})

test('other states', () => {
  expect(activity('waiting', 'reading', turn([tool('Read a.ts')]))).toBeNull()
  expect(activity('ask', null)).toBeNull()
  expect(activity('error', 'crashed')).toBeNull()
  expect(activity('stalled', 'no output for 5 min')).toBe('stalled')
})
