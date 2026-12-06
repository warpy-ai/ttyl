import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MateStatus } from './MateStatus.tsx'
import type { MateView, TurnView } from '../lib/types.ts'

// The status line in a box's header: what the mate does while it works,
// how long it took once it is done, else the header's own state word.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const mate = (over: Partial<MateView>) => ({ id: 'c1', status: 'running', status_note: null, status_since: Date.now(), ...over }) as MateView
const searching: TurnView = { turn: 'm1', started_at: 0, entries: [{ kind: 'tool', text: 'WebSearch tokio select', at: 1 }] }
const ended: TurnView = { ...searching, started_at: 1_000, ended_at: 121_000 }

async function shown(el: ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el))
  const status = host.querySelector('[data-slot="ai-status"]')
  const out = { state: status?.getAttribute('data-state') ?? null, text: (status ?? host).textContent }
  await act(async () => root.unmount())
  host.remove()
  return out
}

const word = <span>waiting</span>

test('a mate searching the web reads Researching', async () => {
  expect(await shown(<MateStatus mate={mate({})} turn={searching} fallback={word} />)).toMatchObject({ state: 'researching', text: expect.stringContaining('Researching') })
})

test('a mate done with its turn reads how long it worked, and nothing else', async () => {
  for (const status_note of [null, 'reading 4 files'])
    expect(await shown(<MateStatus mate={mate({ status: 'waiting', status_note })} turn={ended} fallback={word} />)).toEqual({ state: 'done', text: 'Worked for 2m 00s' })
})

test('the state word shows when the mate asks, failed, sleeps, or has no turn', async () => {
  for (const m of [mate({ status: 'ask' }), mate({ status: 'error' }), mate({ status: 'waiting', asleep: true }), mate({ status: 'waiting' })]) {
    const turn = m.status === 'waiting' && !m.asleep ? undefined : ended
    expect(await shown(<MateStatus mate={m} turn={turn} fallback={word} />)).toEqual({ state: null, text: 'waiting' })
  }
})
