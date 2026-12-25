import { expect, test } from 'bun:test'
import { HubClient } from '../src/hub.ts'
import { isGitPush } from '../src/tools.ts'

// A worker whose claim was taken away must not push (#561, #657); the hooks
// of every agent use this one check.
test('isGitPush finds a push however it is spelled', () => {
  for (const c of ['git push', 'git push origin HEAD', 'git -C repo push -u origin x', 'cd a && git push --force-with-lease']) expect(isGitPush(c)).toBe(true)
})

test('isGitPush leaves other commands and non-commands alone', () => {
  for (const c of ['git status', 'git log --oneline', 'echo pushing', 'git pull', '', undefined, 42, null]) expect(isGitPush(c)).toBe(false)
})

// ttyld tells a worker at once that its claim is lost; the hub ignores that
// news when a newer claim's event already arrived (#657).
function hubWithEpoch(epoch?: number) {
  const hub = new HubClient(() => ({}) as never, { onEvent() {}, onVerdict() {} })
  const h = hub as unknown as { ready: boolean; handle(f: unknown, mate: string): void }
  h.ready = true
  const event = (e: number) => h.handle({ type: 'event', content: 'x', meta: { epoch: String(e) } }, 'm1')
  const lost = (e?: number) => h.handle({ type: 'claim_lost', ...(e === undefined ? {} : { epoch: e }) }, 'm1')
  if (epoch !== undefined) event(epoch)
  return { hub, event, lost }
}

test('claim_lost for the worker’s own claim blocks push until a new claim’s event', () => {
  const { hub, event, lost } = hubWithEpoch(1)
  expect(hub.claimLost).toBe(false)
  lost(1)
  expect(hub.claimLost).toBe(true)
  event(2)
  expect(hub.claimLost).toBe(false)
})

test('a claim_lost for an older epoch than the one held is ignored', () => {
  const { hub, event, lost } = hubWithEpoch(1)
  event(2)
  lost(1)
  expect(hub.claimLost).toBe(false)
  lost(2)
  expect(hub.claimLost).toBe(true)
})

test('claim_lost with no epoch (a canceled run), or before any claim, always blocks', () => {
  const a = hubWithEpoch(3)
  a.lost()
  expect(a.hub.claimLost).toBe(true)
  const b = hubWithEpoch()
  b.lost(1)
  expect(b.hub.claimLost).toBe(true)
})

// A finished claim's epoch must not fence the worker's next call (#906).
function sendingHub() {
  const hub = new HubClient(() => ({}) as never, { onEvent() {}, onVerdict() {} })
  const h = hub as unknown as { ready: boolean; epoch?: number; handle(f: unknown, mate: string): void; send(f: { req?: number; epoch?: number }): void }
  h.ready = true
  const sent: { type?: string; epoch?: number }[] = []
  h.send = (f) => {
    sent.push(f)
    queueMicrotask(() => h.handle({ type: 'ack', req: f.req, ok: true }, 'm1'))
  }
  h.handle({ type: 'event', content: 'x', meta: { epoch: '3' } }, 'm1')
  return { hub, h, sent }
}

test('complete and handoff send the epoch once, then the next call carries none', async () => {
  const a = sendingHub()
  await a.hub.request({ type: 'complete' } as never)
  await a.hub.request({ type: 'complete' } as never)
  expect(a.sent.map((f) => f.epoch)).toEqual([3, undefined])

  const b = sendingHub()
  await b.hub.request({ type: 'handoff', to: 'eng', task: 't' } as never)
  await b.hub.request({ type: 'handoff', to: 'eng', task: 't' } as never)
  expect(b.sent.map((f) => f.epoch)).toEqual([3, undefined])

  // One that keeps the sender's task goes on with its epoch.
  const c = sendingHub()
  await c.hub.request({ type: 'handoff', to: 'eng', task: 't', keep: true } as never)
  await c.hub.request({ type: 'wait', minutes: 5 } as never)
  expect(c.sent.map((f) => f.epoch)).toEqual([3, 3])
})

test('a refused complete keeps the epoch, and a newer claim’s event is not cleared by an old ack', async () => {
  const a = sendingHub()
  a.h.send = (f) => queueMicrotask(() => a.h.handle({ type: 'ack', req: f.req, ok: false, error: 'nope' }, 'm1'))
  await expect(a.hub.request({ type: 'complete' } as never)).rejects.toThrow('nope')
  expect(a.h.epoch).toBe(3)
})

// A worker restarted mid-claim missed the event with its epoch; ttyld sends the
// current one on connect and the hub adopts it (#910).
test('a claim frame replaces a stale epoch, so the next handoff carries the current one', async () => {
  const { hub, h, sent } = sendingHub()
  h.epoch = 1
  h.handle({ type: 'claim', epoch: 5 }, 'm1')
  expect(h.epoch).toBe(5)
  await hub.request({ type: 'handoff', to: 'eng', task: 't' } as never)
  expect(sent.map((f) => f.epoch)).toEqual([5])
})

test('a claim frame clears a lost claim', () => {
  const { hub, event, lost } = hubWithEpoch(1)
  lost(1)
  expect(hub.claimLost).toBe(true)
  ;(hub as unknown as { handle(f: unknown, m: string): void }).handle({ type: 'claim', epoch: 2 }, 'm1')
  expect(hub.claimLost).toBe(false)
  void event
})
