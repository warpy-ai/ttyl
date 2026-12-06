import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AgentView } from '../lib/agents.ts'
import type { MateView } from '../lib/types.ts'

// The bar's model picker as ttyld lists the agents: a model ttyl knows shows
// its speed and intelligence, any other shows the list alone.

const AGENTS: AgentView[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    maker: 'Anthropic',
    installed: true,
    effort: true,
    models: [
      { id: null, label: 'Default', hint: "the profile's model" },
      { id: 'opus', label: 'Opus 5.5', hint: 'Best for everyday, complex tasks', speed: 3, intelligence: 4 },
      { id: 'claude-opus-4-8', label: 'Opus 4.8', hint: 'Best for everyday, complex tasks' },
    ],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    maker: 'Google',
    installed: true,
    effort: false,
    models: [
      { id: 'gemini', label: 'Gemini', hint: 'its default model' },
      { id: 'gemini/gemini-2.5-pro', label: 'gemini-2.5-pro', hint: '' },
    ],
  },
]

let ModelPick: typeof import('./Bar.tsx').ModelPick
let host: HTMLElement
let root: Root

beforeAll(async () => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // happy-dom rejects a cancelled animation's `finished`, which nobody awaits.
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...a: Parameters<typeof animate>) {
    const run = animate.apply(this, a)
    run.finished.catch(() => {})
    return run
  }
  const { setAgents } = await import('../lib/agents.ts')
  setAgents(AGENTS)
  ModelPick = (await import('./Bar.tsx')).ModelPick
})
afterAll(() => GlobalRegistrator.unregister())

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const mate = { effort: null, permission_mode: 'ask' } as unknown as MateView

/** Opens the picker on a mate running `current`. */
async function open(current: string) {
  const noop = () => {}
  await act(async () =>
    root.render(
      <ModelPick agents={AGENTS} current={current} mate={mate} forNew={false} onOpenChange={noop} onPick={noop} onSettings={noop} returnFocus={noop} />,
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
}

const footer = () => host.querySelector('[data-slot=model-picker-footer]')!
const meters = () => [...footer().querySelectorAll('[role=img]')].map((m) => `${m.previousElementSibling?.textContent} ${m.getAttribute('aria-label')}`)
const options = () => [...host.querySelectorAll('[role=option]')].map((o) => o.getAttribute('data-id'))
const efforts = () => [...footer().querySelectorAll('[role=radiogroup][aria-label=Effort] [role=radio]')].map((b) => b.textContent)

test("a Claude model ttyl knows shows ttyld's speed and intelligence", async () => {
  await open('opus')
  expect(meters()).toEqual(['Speed 3 of 5', 'Intelligence 4 of 5'])
})

test('a model only the agent knows shows no meters', async () => {
  await open('claude-opus-4-8')
  expect(options()).toContain('claude-opus-4-8')
  expect(meters()).toEqual([])
})

test('an ACP model opens the list, without meters or effort', async () => {
  await open('gemini/gemini-2.5-pro')
  expect(options()).toEqual(['__ttyl_default__', 'opus', 'claude-opus-4-8', 'gemini', 'gemini/gemini-2.5-pro'])
  expect(meters()).toEqual([])
  expect(efforts()).toEqual([])
})

test("the model's own effort reads Auto, and every effort stays", async () => {
  await open('opus')
  expect(efforts()).toEqual(['Auto', 'Low', 'Med', 'High', 'XHigh', 'Max'])
})
