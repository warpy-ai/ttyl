import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { MateView, MessageView, StreamEvent, TurnDraft } from '../lib/types.ts'

// A reply whose words streamed in the box as its turn's draft lands settled
// and takes the draft's place, whichever message it answers (#408, #453).

let animate: Element['animate']
/** Elements a word developed in on: a reply playing in. */
const developed: Element[] = []
beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  animate = Element.prototype.animate
  Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null) {
    if (Array.isArray(frames) && frames[0]?.filter === 'blur(5px)') developed.push(this)
    return { cancel() {}, effect: null, finished: Promise.resolve() } as unknown as Animation
  } as Element['animate']
})
afterAll(() => {
  Element.prototype.animate = animate
  GlobalRegistrator.unregister()
})
beforeEach(() => void (developed.length = 0))

const ANSWER = 'Fixed the scroll: the box holds still while you read, and follows again once you reach the bottom.'

const msg = (id: string, role: MessageView['role'], text: string, created_at: number, reply_to: string | null = null) =>
  ({ id, mate_id: 'c1', role, text, created_at, group: null, recipients: null, reply_to, file: null }) as MessageView

/** A box on mate c1, running, fed ttyld's events by hand. */
async function openBox() {
  const { Box } = await import('./Box.tsx')
  const listeners = new Set<(ev: StreamEvent) => void>()
  // ttyld has nothing yet: the box starts empty.
  const api = async () => []
  // Every other call the box makes: a no-op that is also an unsubscribe and a settled promise.
  const noop: (() => void) & { then(r: (v: undefined) => void): void; catch(): unknown } = Object.assign(() => {}, {
    then: (r: (v: undefined) => void) => r(undefined),
    catch: () => noop,
  })
  const bridge = new Proxy({} as Bridge, {
    get: (_, k) =>
      k === 'api'
        ? api
        : k === 'onEvent'
          ? (cb: (ev: StreamEvent) => void) => (listeners.add(cb), () => void listeners.delete(cb))
          : k === 'then'
            ? undefined
            : () => noop,
  })
  const now = Date.now()
  const mate = { id: 'c1', number: 1, name: 'eng', profile: 'eng', slot: 0, status: 'running', status_note: null, suggested_name: null, unread: 0, window: null, created_at: now - 60_000, status_since: now, workspace: 1 } as MateView
  const state: DaemonState = { mates: [mate], helpers: [], approvals: [], merges: [], connected: true, rosters: new Map() }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const pane = { tabs: null, body: null, stream: true, showStream() {} }
  await act(async () => root.render(<Box bridge={bridge} state={state} mateId="c1" focused={false} expanded={false} focusMode={false} pane={pane} />))
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
  const emit = async (ev: StreamEvent) => {
    await act(async () => listeners.forEach((cb) => cb(ev)))
    // Long enough for a fresh reply's first words to develop in.
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))))
  }
  return {
    // Starts after the box opened: what comes now is new.
    at: now + 1_000,
    /** The live turn `turn`'s draft, as ttyld sends it. */
    draft: (turn: string, started_at: number, text: string | null) =>
      emit({ type: 'turn', mate_id: 'c1', turn, started_at, draft: text === null ? null : ({ kind: 'text', text } as TurnDraft) } as StreamEvent),
    end: (turn: string, started_at: number, ended_at: number) => emit({ type: 'turn', mate_id: 'c1', turn, started_at, draft: null, ended_at } as StreamEvent),
    message: (m: MessageView) => emit({ type: 'message', message: m } as StreamEvent),
    /** The draft row at the box's foot. */
    writing: () => host.querySelector('.msg.mate.writing')?.textContent ?? null,
    /** Whether reply `id` played in word by word. */
    playedIn: (id: string) => {
      const row = host.querySelector(`#m-${id}`)
      expect(row).not.toBeNull()
      return developed.some((el) => row!.contains(el))
    },
    close: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}

test('a reply that never streamed plays in', async () => {
  const b = await openBox()
  await b.message(msg('u1', 'user', 'fix the scroll', b.at))
  await b.draft('u1', b.at + 10, null)
  await b.message(msg('r1', 'mate', ANSWER, b.at + 500, 'u1'))
  expect(b.playedIn('r1')).toBe(true)
  await b.close()
})

test('a steered turn: the reply answers the steer, and still lands settled', async () => {
  const b = await openBox()
  await b.message(msg('u1', 'user', 'fix the scroll', b.at))
  await b.draft('u1', b.at + 10, ANSWER.slice(0, 60))
  // Alt+Enter steers the running turn; the fallback reply answers the last steer.
  await b.message(msg('u2', 'user', 'and keep the rail in sync', b.at + 100))
  await b.draft('u1', b.at + 10, ANSWER)
  await b.end('u1', b.at + 10, b.at + 400)
  await b.message(msg('r1', 'mate', ANSWER, b.at + 410, 'u2'))
  expect(b.playedIn('r1')).toBe(false)
  await b.close()
})

test("a reply-tool reply whose msg_id isn't the turn's first message lands settled", async () => {
  const b = await openBox()
  await b.message(msg('u0', 'user', 'what about the scroll?', b.at - 500))
  await b.message(msg('u1', 'user', 'go ahead', b.at))
  await b.draft('u1', b.at + 10, ANSWER)
  // The mate passed the earlier message's id to the reply tool.
  await b.message(msg('r1', 'mate', ANSWER, b.at + 300, 'u0'))
  expect(b.playedIn('r1')).toBe(false)
  await b.close()
})

test('the draft stays up until its reply lands, and the reply takes its place', async () => {
  const b = await openBox()
  await b.message(msg('u1', 'user', 'fix the scroll', b.at))
  await b.draft('u1', b.at + 10, ANSWER)
  expect(b.writing()).toContain('Fixed the scroll')
  // The reply tool's draft is still up (channel/src/activity.ts) when ttyld stores the reply.
  await b.message(msg('r1', 'mate', ANSWER, b.at + 300, 'u1'))
  expect(b.writing()).toBeNull()
  expect(b.playedIn('r1')).toBe(false)
  await b.close()
})

test("a reply that isn't what the draft was writing plays in, and the draft stays", async () => {
  const b = await openBox()
  await b.message(msg('u1', 'user', 'fix the scroll', b.at))
  await b.draft('u1', b.at + 10, 'Looking at the rail next.')
  await b.message(msg('r1', 'mate', ANSWER, b.at + 300, 'u1'))
  expect(b.playedIn('r1')).toBe(true)
  expect(b.writing()).toContain('Looking at the rail')
  await b.close()
})
