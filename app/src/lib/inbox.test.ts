import { describe, expect, test } from 'bun:test'
import { ago, attentionOf, backgroundNote, groupMates, laterChoices, laterLabel, needsYouCount, rowLine, STALLED_NEEDS_YOU_MS } from './inbox.ts'
import type { MateView } from './types.ts'

const NOW = new Date(2026, 10, 26, 14, 30).getTime()

const mate = (id: string, over: Partial<MateView> = {}): MateView =>
  ({
    id, number: 1, name: id, profile: 'default', slot: 0, status: 'waiting', status_note: null,
    suggested_name: null, unread: 0, window: null, created_at: 0, status_since: NOW - 1000, ...over,
  }) as MateView

describe('attentionOf', () => {
  test('mirrors ttyld', () => {
    expect(attentionOf(mate('a', { status: 'ask' }), NOW)).toBe('needs_you')
    expect(attentionOf(mate('a', { status: 'ask', later_until: 0 }), NOW)).toBe('later')
    expect(attentionOf(mate('a', { status: 'running' }), NOW)).toBe('working')
    expect(attentionOf(mate('a', { status: 'running', helper_ask: '#11 tests: Bash' }), NOW)).toBe('needs_you')
    expect(attentionOf(mate('a', { status: 'stalled' }), NOW)).toBe('working')
    expect(attentionOf(mate('a', { status: 'stalled', status_since: NOW - STALLED_NEEDS_YOU_MS }), NOW)).toBe('needs_you')
    expect(attentionOf(mate('a', { unread: 1 }), NOW)).toBe('needs_you')
    expect(attentionOf(mate('a', { back: true }), NOW)).toBe('needs_you')
    expect(attentionOf(mate('a'), NOW)).toBe('settled')
  })
})

describe('groupMates', () => {
  test('asks first, helpers left out, settled newest first', () => {
    const g = groupMates(
      [
        mate('reply', { unread: 1, status_since: NOW - 10 }),
        mate('err', { status: 'error', status_since: NOW - 50 }),
        mate('ask', { status: 'ask', status_since: NOW - 100 }),
        mate('helper', { status: 'ask', parent: 'ask' }),
        mate('old', { settled_since: 1 }),
        mate('new', { settled_since: 2 }),
        mate('l1', { later_until: 0 }),
        mate('l2', { later_until: NOW + 10 }),
      ],
      NOW,
    )
    expect(g.needs_you.map((m) => m.id)).toEqual(['ask', 'err', 'reply'])
    expect(g.settled.map((m) => m.id)).toEqual(['new', 'old'])
    expect(g.later.map((m) => m.id)).toEqual(['l2', 'l1'])
    expect(needsYouCount([mate('a', { unread: 2 }), mate('h', { status: 'ask', parent: 'a' })], NOW)).toBe(1)
  })
})

describe('rows', () => {
  test('line per state', () => {
    expect(rowLine(mate('a', { status: 'ask', status_note: 'needs approval' }), NOW)).toBe('needs approval')
    expect(rowLine(mate('a', { unread: 1, last_reply: 'PR #71 is up.' }), NOW)).toBe('PR #71 is up.')
    expect(rowLine(mate('a', { back: true, last_reply: 'Green.' }), NOW)).toBe('Back from later · Green.')
    expect(rowLine(mate('a', { later_until: 0 }), NOW)).toBe('Until it changes')
  })
  test('later labels and choices', () => {
    const tonight = new Date(2026, 10, 26, 18, 0).getTime()
    expect(laterLabel(tonight, NOW)).toBe('Until 18:00')
    expect(laterLabel(new Date(2026, 10, 27, 9, 0).getTime(), NOW)).toBe('Until tomorrow 09:00')
    expect(laterChoices(NOW).map((c) => c.label)).toEqual(['1 hour', 'This evening', 'Tomorrow 9:00', 'When it changes'])
    expect(laterChoices(new Date(2026, 10, 26, 20, 0).getTime()).map((c) => c.label)).not.toContain('This evening')
    expect(laterChoices(NOW)[1]!.req).toEqual({ until: tonight })
  })
  test('background note and ages', () => {
    expect(backgroundNote(['#5 scout'], 2, 5)).toBe('↗ #5 scout is on it in workspace 2 · ⌘5 opens')
    expect(backgroundNote(['pam', 'jim'])).toBe('↗ pam, jim are on it')
    expect(ago(NOW - 30_000, NOW)).toBe('now')
    expect(ago(NOW - 5 * 60_000, NOW)).toBe('5m')
    expect(ago(NOW - 3 * 3_600_000, NOW)).toBe('3h')
  })
})
