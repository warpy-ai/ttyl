import { describe, expect, test } from 'bun:test'
import { GROUP_CAP, backgroundTasks, capped, newTab, snapshot, typing, when, workedOn } from './details.ts'
import type { TurnView } from './types.ts'

const turn = (...entries: TurnView['entries']): TurnView[] => [{ turn: 't', started_at: 0, entries }]
const pick = { artifact: (id: string) => `art:${id}`, ref: (r: string) => `pr:${r}`, task: 'details', sim: 'sim' }

describe('workedOn', () => {
  test('finds github links in steps and merges them with the mate\'s own PRs, once each', () => {
    const turns = turn(
      { kind: 'tool', text: 'Bash gh pr view', input: 'gh view https://github.com/warpy-ai/ttyl/issues/610', output: 'https://github.com/other/repo/pull/5', at: 1 },
      { kind: 'text', text: 'https://github.com/warpy-ai/ttyl/issues/999', at: 2 },
    )
    const refs = workedOn(turns, [{ repo: 'warpy-ai/ttyl', number: 612, url: 'https://github.com/warpy-ai/ttyl/pull/612', state: 'merged', title: 'Sim tab' }])
    expect(refs.map((r) => `${r.kind}:${r.n}`)).toEqual(['issue:610', 'pull:612'])
    expect(refs[1]).toMatchObject({ title: 'Sim tab', state: 'merged' })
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

describe('groups (#800)', () => {
  test('a group shows the first few until the owner asks for all', () => {
    const items = [1, 2, 3, 4, 5]
    expect(capped(items, false)).toEqual(items.slice(0, GROUP_CAP))
    expect(capped(items, true)).toEqual(items)
    expect(capped([1], false)).toEqual([1])
  })
  test('a row says the clock today, "yesterday", else the day', () => {
    const now = new Date(2026, 11, 15, 21, 30).getTime()
    expect(when(new Date(2026, 11, 15, 9, 5).getTime(), now)).toBe('09:05')
    expect(when(new Date(2026, 11, 14, 23, 0).getTime(), now)).toBe('yesterday')
    expect(when(new Date(2026, 10, 2, 12, 0).getTime(), now)).toBe(new Date(2026, 10, 2).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))
  })
})

describe('typing', () => {
  const field = (value: string) => ({ tagName: 'TEXTAREA', value }) as unknown as Element
  test('an empty field that merely has focus is not typing', () => {
    expect(typing(field(''), 0, 100_000)).toBe(false)
    expect(typing({ tagName: 'BUTTON' } as Element, 0, 100_000)).toBe(false)
    expect(typing(null)).toBe(false)
  })
  test('a half-written message or a key a moment ago is', () => {
    expect(typing(field('hel'), 0, 100_000)).toBe(true)
    expect(typing(null, 99_000, 100_000)).toBe(true)
    expect(typing(null, 90_000, 100_000)).toBe(false)
  })
})
