import { describe, expect, test } from 'bun:test'
import { onMateEvent } from './mateEvents.ts'
import { syncList } from './sync.ts'
import { foldMessage, mergeTurn } from './store.ts'
import type { MessageView, StreamEvent, TurnView } from './types.ts'

/** A bridge that counts the listeners it hands the stream to. */
function fakeBridge() {
  const evs = new Set<(ev: StreamEvent) => void>()
  let subscribed = 0
  return {
    bridge: {
      onEvent: (cb: (ev: StreamEvent) => void) => {
        subscribed++
        evs.add(cb)
        return () => void evs.delete(cb)
      },
      onConnection: () => () => {},
    },
    emit: (ev: StreamEvent) => evs.forEach((cb) => cb(ev)),
    listening: () => evs.size,
    subscribed: () => subscribed,
  }
}

const turn = (mate: string, i: number): StreamEvent => ({
  type: 'turn',
  mate_id: mate,
  turn: 't1',
  started_at: 1,
  draft_append: { rev: i, text: 'x' },
})
const msg = (id: string, mate: string): MessageView => ({ id, mate_id: mate, role: 'mate', text: id, created_at: 1 }) as MessageView

describe('per-mate events', () => {
  test("a streaming box's turns reach only its own listeners, through one stream listener", () => {
    const f = fakeBridge()
    const calls = new Map<string, number>()
    const offs = ['a', 'b', 'c', 'd'].flatMap((m) =>
      // Each box has three: messages, turns, subagents.
      [0, 1, 2].map(() => onMateEvent(f.bridge, m, () => calls.set(m, (calls.get(m) ?? 0) + 1))),
    )
    expect(f.listening()).toBe(1)
    for (let i = 1; i <= 100; i++) f.emit(turn('a', i))
    expect(Object.fromEntries(calls)).toEqual({ a: 300 })
    // Events no mate owns reach none of them.
    f.emit({ type: 'workspace_removed', n: 3 })
    expect(Object.fromEntries(calls)).toEqual({ a: 300 })
    offs.forEach((off) => off())
    expect(f.listening()).toBe(0)
    // A box opened later listens again.
    const off = onMateEvent(f.bridge, 'b', () => calls.set('b', 1))
    f.emit(turn('b', 1))
    expect(calls.get('b')).toBe(1)
    expect(f.subscribed()).toBe(2)
    off()
  })

  test('a listener that leaves while an event is being handed out hears nothing more, that event included', () => {
    const f = fakeBridge()
    const heard: string[] = []
    let offB = () => {}
    const offA = onMateEvent(f.bridge, 'a', () => (heard.push('a1'), offB()))
    offB = onMateEvent(f.bridge, 'a', () => heard.push('a2'))
    f.emit(turn('a', 1))
    f.emit(turn('a', 2))
    expect(heard).toEqual(['a1', 'a1'])
    offA()
    offB()
    expect(f.listening()).toBe(0)
  })

  test('turns synced for idle boxes never fold or set anything while another box streams', () => {
    const f = fakeBridge()
    const sets = new Map<string, number>()
    const syncs = ['a', 'b', 'c'].map((m) =>
      syncList(f.bridge, {
        load: () => Promise.resolve([] as TurnView[]),
        pick: (ev) => (ev.type === 'turn' ? ev : undefined),
        fold: mergeTurn,
        set: () => sets.set(m, (sets.get(m) ?? 0) + 1),
        mate: m,
      }),
    )
    return Promise.resolve().then(() => {
      sets.clear()
      for (let i = 1; i <= 50; i++) f.emit(turn('a', i))
      expect([...sets.keys()]).toEqual(['a'])
      syncs.forEach((s) => s.stop())
      expect(f.listening()).toBe(0)
    })
  })

  test("a message that moved to another mate still leaves the box that showed it", async () => {
    const f = fakeBridge()
    const shown = new Map<string, string[]>()
    const box = (mate: string, start: MessageView[]) =>
      syncList(f.bridge, {
        load: () => Promise.resolve(start),
        pick: (ev) => (ev.type === 'message' || ev.type === 'message_deleted' || ev.type === 'message_rated' ? ev : undefined),
        fold: (ms, ev) => foldMessage(ms, ev, mate),
        set: (l) => shown.set(mate, l.map((m) => m.id)),
        mate,
        claims: (ms, ev) => ev.type === 'message' && (!ms || ms.some((m) => m.id === ev.message.id)),
      })
    const a = box('a', [msg('1', 'a'), msg('2', 'a')])
    const b = box('b', [])
    const c = box('c', [msg('9', 'c')])
    await Promise.resolve()
    let cHeard = 0
    const offC = onMateEvent(f.bridge, 'c', () => cHeard++)
    f.emit({ type: 'message', message: msg('2', 'b') })
    expect(shown.get('a')).toEqual(['1'])
    expect(shown.get('b')).toEqual(['2'])
    expect(shown.get('c')).toEqual(['9'])
    expect(cHeard).toBe(0)
    ;[a, b, c].forEach((s) => s.stop())
    offC()
  })

  test('a message that moves away while its box is still reading leaves that box too', async () => {
    const f = fakeBridge()
    let shown: string[] = []
    let answer: (ms: MessageView[]) => void = () => {}
    const a = syncList(f.bridge, {
      load: () => new Promise<MessageView[]>((r) => (answer = r)),
      pick: (ev) => (ev.type === 'message' || ev.type === 'message_deleted' || ev.type === 'message_rated' ? ev : undefined),
      fold: (ms, ev) => foldMessage(ms, ev, 'a'),
      set: (l) => (shown = l.map((m) => m.id)),
      mate: 'a',
      claims: (ms, ev) => ev.type === 'message' && (!ms || ms.some((m) => m.id === ev.message.id)),
    })
    // The read hasn't come back: the box can't know it holds message 2 yet.
    f.emit({ type: 'message', message: msg('2', 'b') })
    // Another mate's message it never held is folded in as nothing.
    f.emit({ type: 'message', message: msg('7', 'b') })
    answer([msg('1', 'a'), msg('2', 'a')])
    await Promise.resolve()
    await Promise.resolve()
    expect(shown).toEqual(['1'])
    a.stop()
  })

  test("a claimer never hears its own mate's event twice", () => {
    const f = fakeBridge()
    let n = 0
    const off = onMateEvent(f.bridge, 'a', () => n++, () => true)
    f.emit({ type: 'message', message: msg('1', 'a') })
    expect(n).toBe(1)
    off()
  })
})
