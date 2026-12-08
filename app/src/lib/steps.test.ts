import { describe, expect, test } from 'bun:test'
import { segments, summary, title } from './steps.ts'
import type { SubagentEntry } from './types.ts'

let at = 0
const tool = (text: string): SubagentEntry => ({ kind: 'tool', text, at: ++at })
const text = (s: string): SubagentEntry => ({ kind: 'text', text: s, at: ++at })
const thinking = (s: string): SubagentEntry => ({ kind: 'thinking', text: s, at: ++at })
const error = (s: string): SubagentEntry => ({ kind: 'error', text: s, at: ++at })

/** Each segment as text or the lines of its group. */
const shape = (entries: SubagentEntry[]) =>
  segments(entries).map((s) => (s.kind === 'text' ? s.entry.text : s.steps.map((e) => e.text)))

describe('segments', () => {
  test('the mate\'s words stay apart and the tools between them group', () => {
    expect(
      shape([text('Looking.'), tool('Bash ls'), tool('Read a.ts'), text('Found it.'), tool('Edit a.ts'), text('Done.')]),
    ).toEqual(['Looking.', ['Bash ls', 'Read a.ts'], 'Found it.', ['Edit a.ts'], 'Done.'])
  })

  test('thinking and errors join the group next to them', () => {
    expect(
      shape([
        text('Start.'),
        thinking('plan'),
        tool('Bash bun test'),
        error('exit 1'),
        thinking('hm'),
        text('Fixed.'),
      ]),
    ).toEqual(['Start.', ['plan', 'Bash bun test', 'exit 1', 'hm'], 'Fixed.'])
  })

  test('thinking between two texts is its own group', () => {
    expect(shape([text('A'), thinking('why'), text('B')])).toEqual(['A', ['why'], 'B'])
  })

  test('a turn with only tools is one group, and none is no segment', () => {
    expect(shape([tool('Bash a'), tool('Bash b')])).toEqual([['Bash a', 'Bash b']])
    expect(segments([])).toEqual([])
  })

  test('each group keeps its key as entries arrive', () => {
    const first = [text('A'), tool('Bash a'), text('B'), tool('Read x')]
    const keys = (es: SubagentEntry[]) => segments(es).flatMap((s) => (s.kind === 'group' ? [s.key] : []))
    const before = keys(first)
    const after = keys([...first, tool('Read y'), text('C'), tool('Bash z')])
    expect(after.slice(0, 2)).toEqual(before)
    expect(new Set(after).size).toBe(3)
  })
})

describe('summary', () => {
  test('one kind, singular and plural', () => {
    expect(summary([tool('Bash a'), tool('Bash b'), tool('Bash c')])).toBe('Ran 3 commands')
    expect(summary([tool('Read a.ts')])).toBe('Read 1 file')
    expect(summary([tool('Grep foo'), tool('Glob *.ts'), tool('WebSearch bun')])).toBe('Searched 3 times')
    expect(summary([tool('WebFetch https://x.dev')])).toBe('Fetched 1 page')
  })

  test('two kinds, the most frequent first', () => {
    expect(summary([tool('Edit a.ts'), tool('Read a'), tool('Read b'), tool('Write c'), tool('Read d'), tool('Read e')])).toBe(
      'Read 4 files, edited 2 files',
    )
  })

  test('a third kind and beyond becomes "and N more"', () => {
    expect(
      summary([tool('Bash a'), tool('Bash b'), tool('Bash c'), tool('Read x'), tool('Grep y'), tool('WebFetch z'), tool('Task t')]),
    ).toBe('Ran 3 commands, read 1 file and 3 more')
  })

  test('errors add how many failed', () => {
    expect(summary([tool('Bash a'), error('exit 1'), tool('Bash b'), tool('Bash c'), error('exit 2')])).toBe(
      'Ran 3 commands, 2 failed',
    )
    expect(summary([tool('Bash a'), error('boom')])).toBe('Ran 1 command, 1 failed')
  })

  test('a failed step counts once, with or without the error line that reports it', () => {
    const broke = { ...tool('Bash a'), status: 'failed' as const, exit_code: 1 }
    expect(summary([broke, tool('Bash b')])).toBe('Ran 2 commands, 1 failed')
    expect(summary([broke, error('Exit code 1'), tool('Bash b')])).toBe('Ran 2 commands, 1 failed')
    // Parallel calls: the error line lands after the other call's step.
    expect(summary([broke, tool('Read a'), error('Exit code 1')])).toBe('Ran 1 command, read 1 file, 1 failed')
    expect(summary([broke, tool('Read a'), error('Exit code 1'), error('boom')])).toBe('Ran 1 command, read 1 file, 2 failed')
  })

  test('live words it as still going', () => {
    expect(summary([tool('Bash a'), tool('Bash b'), tool('Bash c')], true)).toBe('Running 3 commands')
    expect(summary([tool('Read a'), tool('Read b'), tool('Edit c')], true)).toBe('Reading 2 files, editing 1 file')
  })

  test('Codex and ACP lines map to the same words', () => {
    // Codex: commandExecution, fileChange, webSearch, collabAgentToolCall, an MCP call.
    expect(summary([tool('Bash npm test'), tool('Bash ls')])).toBe('Ran 2 commands')
    expect(summary([tool('Edit src/a.ts, src/b.ts')])).toBe('Edited 1 file')
    expect(summary([tool('Subagent look into it'), tool('Subagent and this')])).toBe('Ran 2 agents')
    expect(summary([tool('linear list_issues')])).toBe('1 step')
    // ACP: a command is "ran <title>", the rest is the agent's own title.
    expect(summary([tool('ran bun test'), tool('ran ls'), tool('Read file.ts')])).toBe('Ran 2 commands, read 1 file')
  })

  test("an ACP step's kind decides over its title", () => {
    const acp = (text: string, tool_kind: SubagentEntry['tool_kind']): SubagentEntry => ({ ...tool(text), tool_kind })
    expect(summary([acp('Removing old.ts', 'edit'), acp('Looking up tokio', 'fetch')])).toBe('Edited 1 file, fetched 1 page')
    expect(summary([acp('Read file.ts', 'unknown')])).toBe('Read 1 file')
  })

  test('an unknown tool counts as a step', () => {
    expect(summary([tool('Frobnicate x'), tool('Zap')])).toBe('2 steps')
  })

  test('only thinking', () => {
    expect(summary([thinking('hm')])).toBe('Thought')
    expect(summary([thinking('hm')], true)).toBe('Thinking')
  })
})

describe('title', () => {
  test('a command or a subagent shows its description without the tool name', () => {
    expect(title(tool('Bash Find bun usage in ttyl'))).toBe('Find bun usage in ttyl')
    expect(title(tool('ran bun test'))).toBe('bun test')
    expect(title(tool('Subagent Review the diff'))).toBe('Review the diff')
  })

  test('a file shows its verb and its name', () => {
    expect(title(tool('Read /Volumes/x/app/src/views/Box.tsx'))).toBe('Read Box.tsx')
    expect(title(tool('Grep LIVE_STEPS'))).toBe('Grep LIVE_STEPS')
  })

  test('a bare name stays, an error is its message', () => {
    expect(title(tool('TodoWrite'))).toBe('TodoWrite')
    expect(title(error('exit 1'))).toBe('exit 1')
  })
})
