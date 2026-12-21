import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setAgents } from '../lib/agents.ts'
import type { Bridge } from '../lib/bridge.ts'
import { S3_BOUNDS, summary } from '../lib/demo-bounds.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import type { RouterChatLine } from '../lib/routerChat.ts'
import { isolate } from '../lib/testing.ts'
import { BoundsBar, BoundsCard, BoundsLine } from './CrewBounds.tsx'
import { STEER_EVENT } from './SteerWheel.tsx'

isolate()

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/', width: 1440, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  setAgents(DEMO_AGENTS)
})
afterAll(() => GlobalRegistrator.unregister())

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

async function render(node: React.ReactNode) {
  const host = document.createElement('ul')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

const card: RouterChatLine = { id: 'b1', role: 'router', text: '', tasks: [], created_at: 0, kind: 'bounds', state: 'proposed', options: ['Set bounds', 'Not now'], bounds: S3_BOUNDS }
const calls: [string, string, unknown][] = []
const bridge = { api: async (method: string, path: string, body?: unknown) => (calls.push([method, path, body]), {}) } as unknown as Bridge
const pill = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.startsWith(name))!

test('the pinned bar reads the bounds in one line', async () => {
  await render(<BoundsBar bounds={S3_BOUNDS} />)
  const bar = document.querySelector('.bounds-bar')!
  expect(bar.textContent).toContain('crew bounds≤ accept edits')
  expect(bar.textContent).toContain('low → xhigh')
  expect(bar.textContent).toContain('claude codex gemini')
  expect(bar.textContent).toContain('3 of 4 rules')
  expect([...bar.querySelectorAll('.bounds-cells')].map((c) => [...c.children].map((i) => (i.classList.contains('on') ? 1 : 0)).join(''))).toEqual(['1110', '011110'])
})

test('a proposed card sets on Set bounds and keeps its content, its pills gone', async () => {
  calls.length = 0
  await render(<BoundsCard bridge={bridge} workspace={1} line={card} />)
  expect(document.querySelector('.bounds-card-head')!.textContent).toBe('crew bounds · proposed')
  expect([...document.querySelectorAll('.bounds-rules li')].map((l) => l.classList.contains('on'))).toEqual([true, true, false, true])
  await act(async () => pill('Set bounds').click())
  expect(calls).toEqual([['POST', '/v1/workspaces/1/router/bounds/b1', { answer: 'set' }]])
  expect(document.querySelector('.bounds-card-head')!.textContent).toBe('crew bounds · set')
  expect(document.querySelector('.bounds-card .router-actions')).toBeNull()
  expect(document.querySelector('.bounds-rows')!.textContent).toContain('plan only → accept edits')
})

test('Adjust on the wheel opens the Captain’s wheel on the crew from the card’s bounds', async () => {
  const asked: unknown[] = []
  const on = (e: Event) => void asked.push((e as CustomEvent).detail)
  window.addEventListener(STEER_EVENT, on)
  await render(<BoundsCard bridge={bridge} workspace={1} line={card} />)
  await act(async () => pill('Adjust on the wheel').click())
  window.removeEventListener(STEER_EVENT, on)
  expect(asked).toEqual([{ id: 'router', crew: S3_BOUNDS }])
})

test('a set line leads with what happened and offers Undo only where it is given one', async () => {
  let undone = 0
  const line: RouterChatLine = { ...card, id: 'b2', options: undefined, state: 'set', text: `you set the crew’s bounds · ${summary(S3_BOUNDS)}` }
  await render(
    <>
      <BoundsLine line={line} time="14:31" undo={async () => (undone++, true)} />
      <BoundsLine line={{ ...line, id: 'b3', state: 'undone' }} time="14:30" />
    </>,
  )
  const [a, b] = [...document.querySelectorAll('.bounds-line')]
  expect(a!.querySelector('.bounds-ink')!.textContent).toBe('you set the crew’s bounds')
  expect(a!.textContent).toContain('· permission → accept edits · effort low → xhigh')
  await act(async () => a!.querySelector<HTMLButtonElement>('button')!.click())
  expect(undone).toBe(1)
  expect([b!.classList.contains('undone'), b!.querySelector('button'), b!.querySelector('.bounds-line-time')!.textContent]).toEqual([true, null, 'undone'])
})
