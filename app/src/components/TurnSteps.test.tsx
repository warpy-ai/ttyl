import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { SubagentEntry, TurnView } from '../lib/types.ts'

// A live turn: the words the mate is writing right now are the reply, ending in a caret.

let animate: Element['animate']
beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  animate = Element.prototype.animate
  Element.prototype.animate = (() => ({ cancel() {}, effect: null })) as unknown as Element['animate']
})
afterAll(() => {
  Element.prototype.animate = animate
  GlobalRegistrator.unregister()
})

test('the draft keeps its caret once its words are on screen, and offers no copy yet', async () => {
  const { LiveTurn } = await import('../views/Box.tsx')
  const turn = { turn: 't1', started_at: Date.now(), entries: [], draft: { kind: 'text', text: 'Fixed the resolver. Running the suite ' } } as TurnView
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<LiveTurn turn={turn} phase="working" refs={{ hash: () => null, url: () => null }} />))
  for (let n = 0; n < 100 && !host.textContent?.includes('suite'); n++) await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(host.querySelector('.msg.mate.writing')?.textContent).toBe('Fixed the resolver. Running the suite')
  expect(host.querySelector('.msg.mate.writing [data-slot=streaming-response-caret]')).not.toBeNull()
  expect(host.querySelector('button[aria-label=Copy]')).toBeNull()
  await act(async () => root.unmount())
  host.remove()
})

test("a finished turn's marks say where its time went", async () => {
  const { timings } = await import('./TurnSteps.tsx')
  const turn = (over: Partial<TurnView>) => ({ turn: 't1', started_at: 10_000, ended_at: 396_000, entries: [], ...over }) as TurnView
  const marks = { sent_at: 8_000, delivered_at: 9_000, first_output_at: 24_000, replied_at: 30_000 }
  expect(timings(turn({ marks }))).toBe('Waited 2s · first output in 14s · answered in 6s · finished 6m 06s later')
  // A Codex or ACP worker replies once the turn ended: nothing comes after the reply.
  expect(timings(turn({ marks: { ...marks, replied_at: 397_000 } }))).toBe('Waited 2s · first output in 14s · answered in 6m 13s')
  // A turn that ends within a second of its reply has nothing to add.
  expect(timings(turn({ marks: { ...marks, replied_at: 395_600 } }))).toBe('Waited 2s · first output in 14s · answered in 6m 12s')
  // An older ttyld sends no marks.
  expect(timings(turn({}))).toBeNull()
})

test('the tool in flight shows how long it has run, and a finished turn leads with its timings', async () => {
  const { TurnSteps } = await import('./TurnSteps.tsx')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const now = Date.now()
  const turn = (ago: number, over: Partial<TurnView> = {}) =>
    ({ turn: 't1', started_at: now - 400_000, entries: [{ kind: 'tool', text: 'Bash cargo test', at: now - ago }], ...over }) as TurnView
  const latest = () => host.querySelector('.turn-group-latest')?.textContent
  const beat = { tool: 'Bash cargo test', since: now - 360_000, active: true }

  // Six minutes in, with the worker's beat.
  await act(async () => root.render(<TurnSteps turn={turn(360_000)} live busy={beat} />))
  expect(latest()).toBe('cargo test · 6m 00s')
  // Past a beat with none, the tool has ended: no timer.
  await act(async () => root.render(<TurnSteps turn={turn(360_000)} live />))
  expect(latest()).toBe('cargo test')
  // A tool too young for a beat counts from its step.
  await act(async () => root.render(<TurnSteps turn={turn(3_000)} live />))
  expect(latest()).toBe('cargo test · 3s')

  const done = turn(3_000, { ended_at: now, marks: { sent_at: now - 401_000, first_output_at: now - 396_000 } })
  await act(async () => root.render(<TurnSteps turn={done} />))
  expect(host.querySelector('.turn-timings')?.textContent).toBe('Waited 1s · first output in 4s')
  await act(async () => root.unmount())
  host.remove()
})

test('the timer only follows the step the beat names', async () => {
  const { TurnSteps } = await import('./TurnSteps.tsx')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const now = Date.now()
  const turn = (...entries: Partial<SubagentEntry>[]) =>
    ({ turn: 't1', started_at: now - 400_000, entries: entries.map((e) => ({ kind: 'tool', at: now - 60_000, ...e })) }) as TurnView
  const latest = () => host.querySelector('.turn-group-latest')?.textContent
  const beat = { tool: 'Bash cargo test', since: now - 60_000, active: true }
  const show = (t: TurnView, busy = beat) => act(async () => root.render(<TurnSteps turn={t} live busy={busy} />))

  await show(turn({ text: 'Bash cargo test' }))
  expect(latest()).toBe('cargo test · 1m 00s')
  // An error came after it.
  await show(turn({ text: 'Bash cargo test' }, { kind: 'error', text: 'permission denied' }))
  expect(latest()).toBe('permission denied')
  // A newer tool than the one the beat names.
  await show(turn({ text: 'Bash cargo test' }, { text: 'Read src/main.rs' }))
  expect(latest()).toBe('Read main.rs')
  // The beat cuts its line to 200 characters; the step keeps all of it.
  const long = `Bash ${'x'.repeat(300)}`
  await show(turn({ text: long }), { ...beat, tool: `${long.slice(0, 199)}…` })
  expect(latest()).toBe(`${'x'.repeat(300)} · 1m 00s`)
  await act(async () => root.unmount())
  host.remove()
})
