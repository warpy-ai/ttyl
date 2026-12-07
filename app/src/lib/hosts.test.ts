import { describe, expect, test } from 'bun:test'
import { auditLine, fleet, hostByRef, hostTag, loadShare, moveTargets, multiHost, offlineLine, tagLetter, type Hosts } from './hosts.ts'
import type { MateView, PeerView } from './types.ts'

function peer(id: string, over: Partial<PeerView> = {}): PeerView {
  return { id, name: id, address: `${id}.tail.ts.net`, port: 37130, online: true, mates: 0, queued: 0, added_at: 0, ...over }
}

function mate(n: number, host?: string, over: Partial<MateView> = {}): MateView {
  return {
    id: host ? `${host}:c${n}` : `c${n}`,
    number: n,
    name: `m${n}`,
    profile: 'default',
    slot: n,
    status: 'waiting',
    status_note: null,
    suggested_name: null,
    unread: 0,
    window: null,
    created_at: 0,
    status_since: 0,
    ...(host ? { host } : {}),
    ...over,
  }
}

const one: Hosts = { peers: [], here: null }
const two: Hosts = { peers: [peer('linux-box'), peer('mac-mini', { online: false, last_seen_at: new Date(2026, 11, 7, 14, 2).getTime() })], here: { name: 'studio' } as Hosts['here'] }

describe('hosts', () => {
  test('with one host, no tags at all', () => {
    expect(multiHost(one)).toBe(false)
    expect(hostTag(one, mate(1))).toBeNull()
    expect(hostTag(one, mate(2, 'linux-box'))).toBeNull()
  })

  test("with more, every mate carries its host's letter, the hub's too", () => {
    expect(hostTag(two, mate(1))).toEqual({ id: '', letter: 'S', name: 'studio', online: true })
    expect(hostTag(two, mate(2, 'linux-box'))).toMatchObject({ letter: 'L', online: true })
    expect(hostTag(two, mate(3, 'mac-mini'))).toMatchObject({ letter: 'M', online: false })
    expect(tagLetter('  -9box')).toBe('9')
    expect(tagLetter('')).toBe('?')
  })

  test('an unreachable mate says which host and since when', () => {
    const now = new Date(2026, 11, 7, 15, 0).getTime()
    const line = offlineLine(two, mate(3, 'mac-mini', { status: 'unreachable' }), now)
    expect(line).toStartWith('mac-mini offline since ')
    expect(line).toContain('02')
    expect(offlineLine(two, mate(2, 'linux-box'), now)).toBeNull()
    expect(offlineLine(two, mate(4, 'gone', { status: 'unreachable', status_since: 0 }), now)).toBe('gone is offline')
  })

  test('the load bar is mates out of the maximum, clamped', () => {
    expect(loadShare({ mates: 3, max_mates: 8 })).toBe(0.375)
    expect(loadShare({ mates: 9, max_mates: 8 })).toBe(1)
    expect(loadShare({ mates: 1, max_mates: 0 })).toBe(0)
    expect(loadShare(undefined)).toBe(0)
  })

  test('the fleet groups mates by machine, the hub first, unknown hosts last', () => {
    const f = fleet(two, [mate(1), mate(2, 'linux-box'), mate(3, 'gone')])
    expect(f.map((g) => [g.id, g.mates.map((m) => m.number)])).toEqual([
      ['', [1]],
      ['linux-box', [2]],
      ['mac-mini', []],
      ['gone', [3]],
    ])
    expect(f[3]!.online).toBe(false)
  })

  test('/host takes an id, a name, or here', () => {
    expect(hostByRef(two, 'linux-box')).toBe('linux-box')
    expect(hostByRef(two, 'Mac-Mini')).toBe('mac-mini')
    expect(hostByRef(two, 'here')).toBe('')
    expect(hostByRef(two, 'studio')).toBe('')
    expect(hostByRef(two, 'nope')).toBeUndefined()
  })

  test('the audit reads in words', () => {
    expect(auditLine(two, { at: 0, kind: 'host_added', host: 'linux-box', detail: 'linux-box' })).toBe('Added linux-box')
    expect(auditLine(two, { at: 0, kind: 'host_mate_start', host: 'linux-box', mate_id: 'linux-box:c1', detail: 'scout' })).toBe('Started scout on linux-box')
    expect(auditLine(two, { at: 0, kind: 'host_removed', host: 'old', detail: 'Old box' })).toBe('Removed Old box')
    expect(auditLine(two, { at: 0, kind: 'host_mate_move', host: 'linux-box', mate_id: 'linux-box:c1', detail: 'eng (studio → linux-box)' })).toBe('Moved eng (studio → linux-box) to linux-box')
    expect(auditLine(two, { at: 0, kind: 'host_mate_move', host: 'local', mate_id: 'c2', detail: 'eng (linux-box → studio)' })).toBe('Moved eng (linux-box → studio) to studio')
  })

  test('moveTargets lists every host except the mate’s current one', () => {
    expect(moveTargets(one, mate(1))).toEqual([])
    expect(moveTargets(two, mate(1))).toEqual([
      { id: 'linux-box', name: 'linux-box', online: true },
      { id: 'mac-mini', name: 'mac-mini', online: false },
    ])
    expect(moveTargets(two, mate(2, 'linux-box'))).toEqual([
      { id: '', name: 'studio', online: true },
      { id: 'mac-mini', name: 'mac-mini', online: false },
    ])
  })
})
