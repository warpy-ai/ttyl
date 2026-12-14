import { describe, expect, test } from 'bun:test'
import { agentTracker, toolInput, toolLine } from '../src/subagents.ts'
import { searchTracker } from '../src/search.ts'

const sys = (subtype: string, extra: Record<string, unknown>) => ({ type: 'system', subtype, session_id: 's', uuid: 'u', ...extra })

describe('agentTracker', () => {
  test('follows one subagent from the Agent call to its report', () => {
    const track = agentTracker(() => 1000)
    expect(
      track({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: { description: 'Find callers', prompt: 'grep', name: 'scout' } }] },
      }),
    ).toEqual([])
    expect(
      track(
        sys('task_started', {
          task_id: 't1',
          tool_use_id: 'tu1',
          description: 'Find callers',
          subagent_type: 'Explore',
          task_type: 'local_agent',
          prompt: 'Find every caller',
          is_backgrounded: true,
        }),
      ),
    ).toEqual([
      {
        type: 'subagent',
        id: 't1',
        status: 'running',
        description: 'Find callers',
        agent_type: 'Explore',
        name: 'scout',
        prompt: 'Find every caller',
        background: true,
        started_at: 1000,
      },
    ])
    expect(
      track(sys('task_progress', { task_id: 't1', description: 'x', usage: { total_tokens: 50, tool_uses: 2, duration_ms: 900 }, last_tool_name: 'Grep', summary: 'Reading the submit path' })),
    ).toEqual([{ type: 'subagent', id: 't1', tokens: 50, tool_uses: 2, duration_ms: 900, last_tool: 'Grep', summary: 'Reading the submit path' }])
    expect(
      track({
        type: 'assistant',
        parent_tool_use_id: 'tu1',
        message: {
          content: [
            { type: 'text', text: 'Looking now.' },
            { type: 'tool_use', id: 'x', name: 'Grep', input: { pattern: 'fetchWithKeepalive' } },
          ],
        },
      }),
    ).toEqual([
      {
        type: 'subagent',
        id: 't1',
        entries: [
          { kind: 'text', text: 'Looking now.', at: 1000 },
          { kind: 'tool', text: 'Grep fetchWithKeepalive', at: 1000 },
        ],
      },
    ])
    expect(
      track(sys('task_notification', { task_id: 't1', status: 'completed', output_file: '', summary: '14 call sites', usage: { total_tokens: 80, tool_uses: 3, duration_ms: 2000 } })),
    ).toEqual([{ type: 'subagent', id: 't1', status: 'completed', tokens: 80, tool_uses: 3, duration_ms: 2000, result: '14 call sites', ended_at: 1000 }])
  })

  test('ignores shells, monitors and messages from unknown calls', () => {
    const track = agentTracker()
    expect(track(sys('task_started', { task_id: 'b1', task_type: 'local_bash', description: 'npm test' }))).toEqual([])
    expect(track(sys('task_progress', { task_id: 'b1', description: 'x', usage: {} }))).toEqual([])
    expect(track({ type: 'assistant', parent_tool_use_id: 'nope', message: { content: [{ type: 'text', text: 'hi' }] } })).toEqual([])
  })

  test('a name given after the task started still arrives', () => {
    const track = agentTracker(() => 1)
    track(sys('task_started', { task_id: 't2', tool_use_id: 'tu2', description: 'd', task_type: 'local_agent' }))
    expect(
      track({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'tu2', name: 'Agent', input: { name: 'helper-a' } }] },
      }),
    ).toEqual([{ type: 'subagent', id: 't2', name: 'helper-a' }])
  })

  test('a killed task reads as stopped', () => {
    const track = agentTracker(() => 5)
    track(sys('task_started', { task_id: 't3', description: 'd', task_type: 'local_agent' }))
    expect(track(sys('task_updated', { task_id: 't3', patch: { status: 'killed' } }))).toEqual([
      { type: 'subagent', id: 't3', status: 'stopped', ended_at: 5 },
    ])
  })
})

test('toolLine names the tool and its main argument', () => {
  expect(toolLine('Bash', { command: 'bun   test', description: 'Run tests' })).toBe('Bash Run tests')
  expect(toolLine('mcp__github__get_file', { path: 'a.ts' })).toBe('github get_file a.ts')
  expect(toolLine('TodoWrite', {})).toBe('TodoWrite')
})

test("toolInput carries a Bash command or an edit tool's path for session touches (#722), unclipped unlike toolLine", () => {
  const longPath = `/r/src/${'a'.repeat(250)}.rs`
  expect(toolInput('Bash', { command: 'git checkout -b feat/x' })).toBe('git checkout -b feat/x')
  expect(toolInput('Edit', { file_path: longPath })).toBe(longPath)
  expect(toolInput('Write', { path: '/r/new.rs' })).toBe('/r/new.rs')
  expect(toolInput('NotebookEdit', { notebook_path: '/r/nb.ipynb' })).toBe('/r/nb.ipynb')
  // A Read's file_path isn't a touch.
  expect(toolInput('Read', { file_path: '/r/a.rs' })).toBeUndefined()
  expect(toolInput('Grep', { pattern: 'foo' })).toBeUndefined()
})

test("a subagent's Bash call carries its command as the step's input, so a branch it creates is still read off it (#722)", () => {
  const track = agentTracker(() => 1000)
  track(sys('task_started', { task_id: 't1', tool_use_id: 'tu1', description: 'Branch it', task_type: 'local_agent' }))
  expect(
    track({
      type: 'assistant',
      parent_tool_use_id: 'tu1',
      message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'git checkout -b feat/sub' } }] },
    }),
  ).toEqual([
    {
      type: 'subagent',
      id: 't1',
      entries: [{ kind: 'tool', text: 'Bash git checkout -b feat/sub', input: 'git checkout -b feat/sub', at: 1000 }],
    },
  ])
})

test("a subagent's web searches stay out of the mate's box", () => {
  const track = searchTracker()
  expect(
    track({
      type: 'assistant',
      parent_tool_use_id: 'tu1',
      message: { content: [{ type: 'tool_use', id: 's', name: 'WebSearch', input: { query: 'q' } }] },
    }),
  ).toEqual([])
})

describe('agentToHelper', () => {
  const { agentToHelper } = require('../src/subagents.ts') as typeof import('../src/subagents.ts')
  test('an explicit background Agent call starts a helper instead', async () => {
    const started: unknown[] = []
    const reason = await agentToHelper(
      'Agent',
      { description: 'Candidate 1', prompt: 'Build it', run_in_background: true, subagent_type: 'huddle:runner', name: 'Cand One' },
      false,
      async (h) => {
        started.push(h)
        return 'Started helper #10 cand-one.'
      },
    )
    expect(started).toEqual([{ task: 'Candidate 1\n\nBuild it', name: 'cand-one', agent_type: 'huddle:runner' }])
    expect(reason).toContain('Started helper #10 cand-one.')
  })

  test('foreground calls, calls from subagents and refused starts stay subagents', async () => {
    const start = async () => 'ok'
    expect(await agentToHelper('Agent', { prompt: 'x' }, false, start)).toBeNull()
    expect(await agentToHelper('Agent', { prompt: 'x', run_in_background: true }, true, start)).toBeNull()
    expect(await agentToHelper('Bash', { prompt: 'x', run_in_background: true }, false, start)).toBeNull()
    const refuse = async () => {
      throw new Error('a helper can\'t start helpers of its own')
    }
    expect(await agentToHelper('Agent', { prompt: 'x', run_in_background: true }, false, refuse)).toBeNull()
  })
})
