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
