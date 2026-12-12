import { describe, expect, test } from 'bun:test'
import { backgroundTasks, newTab, snapshot, typing, workedOn } from './details.ts'
import type { TurnView } from './types.ts'

const turn = (...entries: TurnView['entries']): TurnView[] => [{ turn: 't', started_at: 0, entries }]
const pick = { artifact: (id: string) => `art:${id}`, ref: (r: string) => `pr:${r}`, task: 'details', sim: 'sim' }

describe('workedOn', () => {
  test('finds github links in steps and merges them with the mate\'s own PRs, once each', () => {
    const turns = turn(
      { kind: 'tool', text: 'Bash gh pr view', output: 'https://github.com/warpy-ai/ttyl/pull/612 and https://github.com/warpy-ai/ttyl/issues/610', at: 1 },
      { kind: 'text', text: 'https://github.com/warpy-ai/ttyl/issues/999', at: 2 },
    )
    const refs = workedOn(turns, [{ repo: 'warpy-ai/ttyl', number: 612, url: 'https://github.com/warpy-ai/ttyl/pull/612', state: 'merged', title: 'Sim tab' }])
    expect(refs.map((r) => `${r.kind}:${r.n}`)).toEqual(['pull:612', 'issue:610'])
    expect(refs[0]).toMatchObject({ title: 'Sim tab', state: 'merged' })
  })
})

describe('backgroundTasks', () => {
  test('lists Monitors, background commands and background subagents', () => {
    const turns = turn(
      { kind: 'tool', text: 'Monitor ci', id: 'm1', status: 'running', at: 2 },
      { kind: 'tool', text: 'Bash ls', input: 'ls', id: 'b0', status: 'done', at: 1 },
      { kind: 'tool', text: 'Bash sleep 9', input: 'sleep 9 &', id: 'b1', status: 'done', at: 3 },
    )
    const tasks = backgroundTasks(turns, [{ id: 'a1', background: true, status: 'completed', description: 'review', started_at: 4 } as never])
    expect(tasks.map((t) => [t.id, t.kind, t.state])).toEqual([['m1', 'monitor', 'running'], ['b1', 'command', 'done'], ['a1', 'subagent', 'done']])
  })
})

describe('newTab', () => {
  const empty = snapshot(new Map(), [], [], false)
  test('nothing new, nothing opens', () => expect(newTab(empty, empty, pick)).toBeNull())
  test('a new or updated artifact, a new ref, a task and the simulator each pick their tab', () => {
    const art = (at: number) => new Map([['a', { id: 'a', updated_at: at } as never]])
    expect(newTab(snapshot(art(1), [], [], false), snapshot(art(2), [], [], false), pick)).toBe('art:a')
    expect(newTab(empty, snapshot(new Map(), [{ repo: 'o/r', n: 3, kind: 'pull', url: '' }], [], false), pick)).toBe('pr:o/r#3')
    expect(newTab(empty, snapshot(new Map(), [], [{ id: 'x', kind: 'monitor', label: '', state: 'running', at: 1 }], false), pick)).toBe('details')
    expect(newTab(empty, snapshot(new Map(), [], [], true), pick)).toBe('sim')
  })
})

describe('typing', () => {
  test('a field is typing, a button is not', () => {
    expect(typing({ tagName: 'TEXTAREA' } as Element)).toBe(true)
    expect(typing({ tagName: 'BUTTON' } as Element)).toBe(false)
    expect(typing(null)).toBe(false)
  })
})
