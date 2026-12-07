import { describe, expect, test } from 'bun:test'
import { syncList } from './sync.ts'
import { foldMessage } from './store.ts'
import type { MessageView, StreamEvent } from './types.ts'

/** A bridge whose events, connection changes and reads the test drives. */
function fakeBridge() {
  const evs = new Set<(ev: StreamEvent) => void>()
  const conns = new Set<(up: boolean) => void>()
  const reads: { resolve: (v: MessageView[]) => void; reject: (e: unknown) => void }[] = []
  return {
    bridge: {
      onEvent: (cb: (ev: StreamEvent) => void) => (evs.add(cb), () => void evs.delete(cb)),
      onConnection: (cb: (up: boolean) => void) => (conns.add(cb), () => void conns.delete(cb)),
    },
    load: () => new Promise<MessageView[]>((resolve, reject) => void reads.push({ resolve, reject })),
    reads,
    emit: (ev: StreamEvent) => evs.forEach((cb) => cb(ev)),
    connect: (up: boolean) => conns.forEach((cb) => cb(up)),
    listeners: () => evs.size + conns.size,
  }
}

const msg = (id: string, text = id): MessageView => ({ id, mate_id: 'm', role: 'mate', text, created_at: 1 }) as MessageView
const said = (m: MessageView): StreamEvent => ({ type: 'message', message: m })
const tick = () => new Promise((r) => setTimeout(r, 0))

function messages() {
  const f = fakeBridge()
  let shown: MessageView[] = []
  const sync = syncList(f.bridge, {
    load: f.load,
    pick: (ev) => (ev.type === 'message' || ev.type === 'message_deleted' || ev.type === 'message_rated' ? ev : undefined),
    fold: (ms, ev) => foldMessage(ms, ev, 'm'),
    set: (l) => (shown = l),
  })
  return { ...f, sync, shown: () => shown.map((m) => m.id) }
}

describe('a synced list', () => {
  test('keeps a message that lands while the first read is in flight', async () => {
    const s = messages()
    s.emit(said(msg('b')))
    s.reads[0]!.resolve([msg('a')])
    await tick()
    expect(s.shown()).toEqual(['a', 'b'])
  })

  test('a message both read and sent shows once', async () => {
    const s = messages()
    s.emit(said(msg('a', 'first')))
    s.reads[0]!.resolve([msg('a', 'first')])
    await tick()
    s.emit(said(msg('a', 'first')))
    expect(s.shown()).toEqual(['a'])
  })

  test('reads again on reconnect, for what was missed while away', async () => {
    const s = messages()
    s.reads[0]!.resolve([msg('a')])
    await tick()
    s.connect(false)
    expect(s.reads.length).toBe(1)
    s.connect(true)
    expect(s.reads.length).toBe(2)
    s.emit(said(msg('d')))
    s.reads[1]!.resolve([msg('a'), msg('b'), msg('c')])
    await tick()
    expect(s.shown()).toEqual(['a', 'b', 'c', 'd'])
  })

  test('drops a read that a newer one replaced', async () => {
    const s = messages()
    s.connect(true)
    s.reads[1]!.resolve([msg('new')])
    await tick()
    s.reads[0]!.resolve([msg('old')])
    await tick()
    expect(s.shown()).toEqual(['new'])
  })

  test('a failed read keeps what was shown, with what came since', async () => {
    const s = messages()
    s.reads[0]!.resolve([msg('a')])
    await tick()
    s.connect(true)
    s.emit(said(msg('b')))
    s.reads[1]!.reject(new Error('down'))
    await tick()
    expect(s.shown()).toEqual(['a', 'b'])
  })

  test('folds deletes and live events once loaded, and stops cleanly', async () => {
    const s = messages()
    s.reads[0]!.resolve([msg('a'), msg('b')])
    await tick()
    s.emit({ type: 'message_deleted', id: 'a', mate_id: 'm' })
    s.emit({ type: 'message_deleted', id: 'b', mate_id: 'other' })
    expect(s.shown()).toEqual(['b'])
    s.sync.stop()
    expect(s.listeners()).toBe(0)
    s.emit(said(msg('c')))
    expect(s.shown()).toEqual(['b'])
  })

  test('resync waits for a read already under way', async () => {
    const s = messages()
    s.sync.resync()
    expect(s.reads.length).toBe(1)
    s.reads[0]!.resolve([])
    await tick()
    s.sync.resync()
    expect(s.reads.length).toBe(2)
  })
})
