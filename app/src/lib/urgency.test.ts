import { describe, expect, test } from 'bun:test'
import { isMateAsking, mostUrgent, needsYou } from './urgency.ts'

describe('urgency helpers', () => {
  test('mostUrgent ranks ask > error > stalled and ignores waiting/running', () => {
    expect(mostUrgent([{ status: 'waiting' }, { status: 'running' }])).toBeNull()
    expect(mostUrgent([{ status: 'stalled' }, { status: 'error' }])).toBe('error')
    expect(mostUrgent([{ status: 'error' }, { status: 'ask' }])).toBe('ask')
    expect(needsYou([{ status: 'stalled' }])).toBe(false)
    expect(needsYou([{ status: 'error' }])).toBe(true)
  })

  test('isMateAsking checks both mate status and pending approvals', () => {
    expect(isMateAsking({ id: 'm1', status: 'ask' }, [])).toBe(true)
    expect(isMateAsking({ id: 'm1', status: 'running' }, [{ mate_id: 'm1' }])).toBe(true)
    expect(isMateAsking({ id: 'm1', status: 'running' }, [{ mate_id: 'm2' }])).toBe(false)
    expect(isMateAsking({ id: 'm1', status: 'waiting' }, [])).toBe(false)
  })
})
