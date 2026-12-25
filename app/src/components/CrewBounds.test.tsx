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
import type { MateView } from '../lib/types.ts'
import { BoundsBar, BoundsCard, BoundsLine, isSteerNote, SteerCard, SteerNote } from './CrewBounds.tsx'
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

const eng = { id: 'm_eng', name: 'eng', number: 1, profile: 'eng', steer: { by: 'captain', at: 1, pinned: false } } as unknown as MateView
const steer = (x: Partial<RouterChatLine>): RouterChatLine => ({ id: 's1', role: 'router', tasks: [], created_at: 0, kind: 'steer', state: 'done', mate_id: 'm_eng', from_label: 'High', to_label: 'XHigh', text: 'LIN-73 came back from review twice.', steer: { field: 'effort', from: 'high', to: 'xhigh' }, ...x })

test('a Captain change is a card with Undo and Pin {mate}; Undo posts to its line, Pin pins the mate', async () => {
  calls.length = 0
  await render(<SteerCard bridge={bridge} workspace={2} line={steer({})} mate={eng} card time="14:52" />)
  expect(document.querySelector('.steer-card-head')!.textContent).toContain('engHigh→XHigh14:52')
  expect([...document.querySelectorAll('.steer-card button')].map((b) => b.textContent)).toEqual(['Undo', 'Pin eng'])
  await act(async () => pill('Undo').click())
  await act(async () => pill('Pin eng').click())
  expect(calls).toEqual([
    ['POST', '/v1/workspaces/2/router/steer/s1/undo', undefined],
    ['PATCH', '/v1/mates/m_eng', { pinned: true }],
  ])
})

test('a change on a timer offers Keep {model}, wait in place of Pin; an undone or older one is a line', async () => {
  await render(
    <>
      <SteerCard bridge={bridge} workspace={1} line={steer({ id: 's2', from_label: 'Gemini 2.5 Pro', to_label: 'GPT-5.5 · High', steer: { field: 'model', from: 'gemini/gemini-2.5-pro', to: 'codex/gpt-5.5', timer: true } })} mate={eng} card time="14:55" />
      <SteerCard bridge={bridge} workspace={1} line={steer({ id: 's3', state: 'undone' })} mate={eng} card time="14:50" />
      <SteerCard bridge={bridge} workspace={1} line={steer({ id: 's4' })} mate={eng} card={false} time="13:40" />
    </>,
  )
  expect([...document.querySelectorAll('.steer-card button')].map((b) => b.textContent)).toEqual(['Undo', 'Keep Gemini, wait'])
  expect([...document.querySelectorAll('.steer-line')].map((l) => [l.classList.contains('undone'), l.querySelector('.steer-line-time')!.textContent])).toEqual([
    [true, 'undone'],
    [false, '13:40'],
  ])
})

test('a mate the Captain started or closed says so, and its one button takes it back', async () => {
  calls.length = 0
  await render(
    <>
      <SteerCard bridge={bridge} workspace={2} line={steer({ id: 's5', from_label: 'eng-2', to_label: 'started', text: 'Two fixes wait', steer: { field: 'open', from: 'closed', to: 'open' } })} mate={{ ...eng, name: 'eng-2' }} card time="14:52" />
      <SteerCard bridge={bridge} workspace={2} line={steer({ id: 's6', from_label: 'web', to_label: 'closed', text: 'Idle for 4 days', steer: { field: 'open', from: 'open', to: 'closed' } })} card time="14:53" />
      <SteerCard bridge={bridge} workspace={2} line={steer({ id: 's7', from_label: 'web', to_label: 'closed', text: 'Idle', steer: { field: 'open', from: 'open', to: 'closed' } })} card={false} time="09:10" />
    </>,
  )
  expect([...document.querySelectorAll('.steer-card-head')].map((h) => h.textContent)).toEqual([expect.stringContaining('eng-2started14:52'), 'webclosed14:53'])
  expect(document.querySelector('.steer-line-text')!.textContent).toBe('web closed · Idle')
  expect([...document.querySelectorAll('.steer-card button')].map((b) => b.textContent)).toEqual(['Close it', 'Bring it back'])
  await act(async () => pill('Bring it back').click())
  expect(calls).toEqual([['POST', '/v1/workspaces/2/router/steer/s6/undo', undefined]])
})

test('the mate’s box shows the Captain’s change as its own note', async () => {
  expect([isSteerNote('Captain raised effort High → XHigh · bounced twice'), isSteerNote('Captain says hi')]).toEqual([true, false])
  await render(<SteerNote text="Captain raised effort High → XHigh · bounced twice" time="14:52" />)
  expect(document.querySelector('.steer-note b')!.textContent).toBe('Captain')
  expect(document.querySelector('.steer-note')!.textContent).toBe('Captain raised effort High → XHigh · bounced twice14:52')
})
