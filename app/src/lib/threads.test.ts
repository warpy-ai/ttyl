import { describe, expect, test } from 'bun:test'
import { threadsOf } from './threads.ts'
import type { MateView, SessionView } from './types.ts'

// The Threads tab's model (H2): one project's mates by what they need, and the
// finished sessions no mate holds now as Earlier.

const NOW = Date.UTC(2026, 11, 20, 12, 0)
const mate = (id: string, over: Partial<MateView> = {}) =>
  ({ id, number: 1, name: id, workspace: 1, status: 'waiting', status_note: null, status_since: NOW - 60_000, unread: 0, ...over }) as MateView
const session = (id: string, over: Partial<SessionView> = {}) =>
  ({ id, title: id, state: 'done', mate_id: 'eng', updated_at: NOW - 3_600_000, workspace: 1, ...over }) as SessionView

describe('threadsOf', () => {
  test('groups this project’s mates the way the inbox does, asks before errors', () => {
    const g = threadsOf(
      [
        mate('review', { status: 'ask', status_note: 'may previews fetch private addresses?', session: 's_review' }),
        mate('deploy', { status: 'error', status_since: NOW - 10_000 }),
        mate('eng', { status: 'running', status_note: 'second pass with the burst test', session: 's_eng' }),
        mate('pm', { later_until: NOW + 3_600_000 }),
        mate('qa', { settled_since: NOW - 120_000, last_reply: '12 of 18 checks passed' }),
        mate('quiet'),
        mate('site', { workspace: 2, status: 'ask' }),
        mate('helper', { parent: 'eng', status: 'ask' }),
      ],
      [session('s_review', { title: 'Rate limit /share', state: 'waiting' }), session('s_eng', { title: 'Link previews', state: 'active' })],
      1,
      NOW,
    )
    expect(g.waiting.map((x) => [x.title, x.tone, x.line])).toEqual([
      ['Rate limit /share', 'ask', 'review: may previews fetch private addresses?'],
      ['deploy', 'error', 'deploy: Hit a problem'],
    ])
    expect(g.working.map((x) => [x.title, x.line])).toEqual([['Link previews', 'eng: second pass with the burst test']])
    expect(g.later.map((x) => x.title)).toEqual(['pm'])
    expect(g.earlier.map((x) => [x.title, x.tone])).toEqual([['qa', 'idle']])
  })

  test('finished sessions no mate holds are Earlier, newest first; another project’s and unfinished ones are not', () => {
    const g = threadsOf(
      [mate('eng', { session: 's_now', settled_since: NOW - 30 * 60_000, last_reply: 'done' })],
      [
        session('s_now', { title: 'Current' }),
        session('s_old', { title: 'Session restore on wake', updated_at: NOW - 2 * 3_600_000 }),
        session('s_new', { title: 'Crew map rescan', updated_at: NOW - 3_600_000 }),
        session('s_other', { workspace: 2 }),
        session('s_open', { state: 'waiting' }),
      ],
      1,
      NOW,
    )
    expect(g.earlier.map((x) => [x.title, x.tone])).toEqual([
      ['Current', 'idle'],
      ['Crew map rescan', 'done'],
      ['Session restore on wake', 'done'],
    ])
    expect(g.earlier[1]!.session?.id).toBe('s_new')
    expect(g.earlier[1]!.mate?.id).toBe('eng')
  })

  test('a line from the caller (an approval, an offline host) wins over the inbox line', () => {
    const g = threadsOf([mate('review', { status: 'ask' })], [], 1, NOW, () => 'Bash: rm -rf build')
    expect(g.waiting[0]!.line).toBe('review: Bash: rm -rf build')
  })

  test('an untitled session is named for its mate', () => {
    const g = threadsOf([mate('pm', { status: 'running', session: 's' })], [session('s', { title: 'New session', state: 'active' })], 1, NOW)
    expect(g.working[0]!.title).toBe('pm')
  })
})
