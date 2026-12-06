import { describe, expect, test } from 'bun:test'
import { decide, FOLLOW_UP_MS, meter, pruneReview, REVIEW_TTL_MS } from './voice.ts'
import type { MateView } from './types.ts'

function c(number: number, name: string | null): MateView {
  return {
    id: `c${number}`,
    number,
    name,
    profile: 'default',
    slot: number - 1,
    status: 'waiting',
    status_note: null,
    suggested_name: null,
    unread: 0,
    window: null,
    created_at: 0,
    status_since: 0,
  }
}

const open = [c(1, 'research'), c(2, 'code'), c(3, null)]

describe('push-to-talk', () => {
  test('routes like typing and waits for the send window', () => {
    const d = decide('research check my PRs', 'push_to_talk', open, [], null, 0)
    expect(d.kind).toBe('countdown')
    if (d.kind !== 'countdown') return
    expect(d.route.targets).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(d.route.text).toBe('check my PRs')
  })

  test('uses the sticky target, or starts a new mate', () => {
    const sticky = decide('run the tests', 'push_to_talk', open, [{ kind: 'mate', id: 'c2' }], null, 0)
    expect(sticky.kind === 'countdown' && sticky.route.targets).toEqual([{ kind: 'mate', id: 'c2' }])
    const fresh = decide('what is the weather', 'push_to_talk', open, [], null, 0)
    expect(fresh.kind === 'countdown' && fresh.route.targets).toEqual([])
  })

  test('empty transcripts do nothing', () => {
    expect(decide('  ', 'push_to_talk', open, [], null, 0).kind).toBe('ignore')
  })
})

describe('open mic', () => {
  test('a named mate gets it at once and opens a follow-up window', () => {
    const d = decide('hey research check my PRs', 'open_mic', open, [], null, 1000)
    expect(d.kind).toBe('send')
    if (d.kind !== 'send') return
    expect(d.route.targets).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(d.followUp).toEqual({ mateId: 'c1', until: 1000 + FOLLOW_UP_MS })
  })

  test('"number three" and "everyone"', () => {
    const three = decide('number three, status?', 'open_mic', open, [], null, 0)
    expect(three.kind === 'send' && three.route.targets).toEqual([{ kind: 'mate', id: 'c3' }])
    const all = decide('everyone stop what you are doing', 'open_mic', open, [], null, 0)
    expect(all.kind === 'send' && all.route.targets).toEqual([{ kind: 'all' }])
    expect(all.kind === 'send' && all.followUp).toBeNull()
  })

  test('follow-ups go to the same mate without its name', () => {
    const f = { mateId: 'c2', until: 5000 }
    const d = decide('and the lint too', 'open_mic', open, [], f, 4000)
    expect(d.kind).toBe('send')
    if (d.kind !== 'send') return
    expect(d.route.targets).toEqual([{ kind: 'mate', id: 'c2' }])
    expect(d.followUp?.until).toBe(4000 + FOLLOW_UP_MS)
  })

  test('unaddressed speech goes to review, never to a new mate or the sticky target', () => {
    expect(decide('can you pass the salt', 'open_mic', open, [], null, 0).kind).toBe('review')
    expect(decide('can you pass the salt', 'open_mic', open, [{ kind: 'mate', id: 'c1' }], null, 0).kind).toBe('review')
    expect(decide('later', 'open_mic', open, [], { mateId: 'c2', until: 10 }, 20).kind).toBe('review')
  })

  test('in a call, speech that names no mate goes to everyone in it, and a name picks one out', () => {
    const all = decide('can you pass the salt', 'open_mic', open, [{ kind: 'mate', id: 'c1' }], { mateId: 'c2', until: 10 }, 0, true)
    expect(all).toEqual({ kind: 'send', route: { targets: [], text: 'can you pass the salt', source: 'none', prefixLength: 0 }, followUp: null })
    const one = decide('code run the tests', 'open_mic', open, [], null, 0, true)
    expect(one.kind).toBe('send')
    if (one.kind !== 'send') return
    expect(one.route.targets.length).toBe(1)
    expect(one.followUp).toBeNull()
  })

  test('a follow-up to a closed mate is dropped', () => {
    expect(decide('more', 'open_mic', open, [], { mateId: 'c9', until: 99 }, 0).kind).toBe('review')
  })
})

test('review chips fade', () => {
  const items = [
    { id: 1, text: 'a', at: 0 },
    { id: 2, text: 'b', at: 10_000 },
  ]
  expect(pruneReview(items, REVIEW_TTL_MS + 1).map((i) => i.id)).toEqual([2])
})

test('meter pads and clamps', () => {
  const m = meter([0.5, 0.02], 4)
  expect(m.length).toBe(4)
  expect(m[0]).toBe(0)
  expect(m[2]).toBe(1)
  expect(m[3]!).toBeGreaterThan(0.3)
})
