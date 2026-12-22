import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { CrewBoard } from '../lib/crew.ts'
import type { CrewMapFile } from '../lib/crewMap.ts'

// The Project home's Map tab (H8, was #581's Map view): the map as written, an editor whose
// drafts ttyld checks as they change, a Save that only works on a valid
// draft, and a two-click reset to the default.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const TEXT = 'stages:\n  build:\n    role: eng\n    split:\n      helper: long work\n    to:\n      - stage: end\n        when: done\n'
const file = (over: Partial<CrewMapFile> = {}): CrewMapFile => ({
  workspace: 1,
  text: TEXT,
  stored: true,
  stages: [{ stage: 'build', role: 'eng', in: null, out: null, to: [{ stage: 'end', when: 'done', guard: null }], split: { subagent: null, helper: 'long work', mate: null } }],
  error: null,
  warnings: [],
  roles: ['eng', 'pm', 'review'],
  ...over,
})

type Call = [string, string, unknown]
/** What the map tab's other calls answer (#785); a test sets what it needs. */
type Plan = { file?: CrewMapFile; settings?: unknown; scan?: unknown; proposal?: { card: string; text: string }; undo?: boolean; rescan?: unknown; answered?: unknown }
const SCAN_TEXT = TEXT.replace('role: eng', 'role: review')
function bridgeWith(calls: Call[], checkError: (text: string) => string | null = () => null, plan: Plan = {}) {
  return {
    api: async (method: string, path: string, body?: { text: string }) => {
      calls.push([method, path, body])
      if (path.endsWith('/crew/map/settings')) return plan.settings ?? { workspace: 1, mode: 'propose', pins: [], proposal: plan.proposal ?? null, can_undo: !!plan.undo }
      if (path.endsWith('/crew/map/scan')) return plan.scan ?? { workspace: 1, text: TEXT, changed: false, valid: true, error: null, stages: [], reasons: [], pinned: [] }
      if (path.endsWith('/crew/map/rescan')) return plan.rescan ?? { outcome: 'unchanged' }
      if (path.includes('/router/map/')) return plan.answered ?? { state: 'accepted', map: file({ text: SCAN_TEXT }) }
      if (method === 'GET') return plan.file ?? file()
      if (method === 'DELETE') return file({ stored: false, text: 'default', stages: [] })
      const error = checkError(body!.text)
      if (method === 'PUT' && error) throw new Error(error)
      return error ? file({ text: body!.text, stages: [], error }) : file({ text: body!.text })
    },
    onEvent: () => () => {},
  } as unknown as Bridge
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 350))))

async function mount(bridge: Bridge, board: CrewBoard | null = null) {
  const { CrewMap } = await import('./CrewMap.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(CrewMap, { bridge, workspace: 1, board })))
  await settle()
  return { el, done: () => act(async () => (root.unmount(), el.remove())) }
}

const button = (el: HTMLElement, name: string) => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)!
const click = (b: HTMLElement) => act(async () => b.click())
const last = (calls: Call[], method: string) => calls.filter(([m]) => m === method).at(-1)
// happy-dom doesn't raise React's onChange for text fields, so call the
// handler React put on the node with the value typed.
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const key = Object.keys(input).find((k) => k.startsWith('__reactProps'))!
  const props = (input as unknown as Record<string, { onChange: (e: unknown) => void }>)[key]
  await act(async () => props.onChange({ target: { value } }))
}

test('shows the map as written, stage by stage', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls))
  expect(calls[0]).toEqual(['GET', '/v1/workspaces/1/crew/map', undefined])
  expect(el.textContent).toContain("This project's own map")
  const stage = el.querySelector('.crew-map-stage')!.textContent
  expect(stage).toContain('build')
  expect(stage).toContain(', when done')
  // The rows read as the frame's do: what goes in, out and splits off is the editor's, unless the owner pinned it.
  expect(stage).not.toContain('Split to')
  expect(stage).not.toContain('In:')
  await done()
})

test('each stage shows what runs and what waits there, by kind once rework is among it', async () => {
  const q = (run: string, kind: string) => ({ stage: 'build', role: 'eng', kind, run, from: '#1', task: 't', enqueued_at: 1 })
  const board: CrewBoard = {
    crew: true,
    stages: [{ stage: 'build', role: 'eng', mates: [{ mate_id: 'c_1', label: '#1', busy: true, run: 'r_a' }], queued: 2 }],
    queue: [q('r_b', 'rework'), q('r_c', 'new')],
    warnings: [],
  }
  const without = await mount(bridgeWith([]))
  expect(without.el.querySelector('.crew-map-live')).toBeNull()
  await without.done()
  const { el, done } = await mount(bridgeWith([]), board)
  const live = [...el.querySelector('.crew-map-live')!.children].map((s) => [s.textContent, s.getAttribute('title')])
  expect(live).toEqual([
    ['1 running', 'r_a'],
    ['1 rework · 1 new', 'r_b, r_c'],
  ])
  // The mate shows as its label without a view.
  expect(el.querySelector('.crew-map-mates')!.textContent).toBe('#1')
  await done()
})

test('a stage with nothing waiting says so, and plain new work reads as a count', async () => {
  const board = (queue: CrewBoard['queue']): CrewBoard => ({ crew: true, stages: [{ stage: 'build', role: 'eng', mates: [], queued: queue.length }], queue, warnings: [] })
  const waiting = async (queue: CrewBoard['queue']) => {
    const { el, done } = await mount(bridgeWith([]), board(queue))
    const text = el.querySelector('.crew-map-live')!.lastElementChild!.textContent
    await done()
    return text
  }
  const q = (run: string) => ({ stage: 'build', role: 'eng', kind: 'new', run, from: '#1', task: 't', enqueued_at: 1 })
  expect(await waiting([])).toBe('none queued')
  expect(await waiting([q('r_b'), q('r_c')])).toBe('2 queued')
})

test('a form edit is checked by ttyld, then saved with PUT', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls))
  await click(button(el, 'Edit map'))
  expect(button(el, 'Save').disabled).toBe(true)
  await type(el.querySelector<HTMLInputElement>('input[aria-label="When"]')!, 'all green')
  await settle()
  const sent = TEXT.replace('when: done', 'when: all green')
  expect(calls.at(-1)).toEqual(['POST', '/v1/workspaces/1/crew/map/check', { text: sent }])
  expect(el.textContent).toContain('Looks good.')
  await click(button(el, 'Save'))
  expect(last(calls, 'PUT')).toEqual(['PUT', '/v1/workspaces/1/crew/map', { text: sent }])
  expect(el.querySelector('.crew-map-edit')).toBeNull()
  await done()
})

test('a broken raw draft shows the error, blocks Save and the form', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls, (t) => (t.includes('nobody') ? 'stage `build` uses unknown role `nobody`' : null)))
  await click(button(el, 'Raw file'))
  await type(el.querySelector<HTMLTextAreaElement>('textarea')!, TEXT.replace('role: eng', 'role: nobody'))
  await settle()
  expect(el.querySelector('.crew-map-error')!.textContent).toBe('stage `build` uses unknown role `nobody`')
  expect(button(el, 'Save').disabled).toBe(true)
  expect(el.querySelector('.crew-edit-problems')!.textContent).toBe('1 problem to fix before saving')
  expect(calls.some(([m]) => m === 'PUT')).toBe(false)
  await done()
})

test('the form is locked while the file is ahead of it, so a form edit cannot wipe the raw edit', async () => {
  const { el, done } = await mount(bridgeWith([], (t) => (t.includes('nobody') ? 'stage `build` uses unknown role `nobody`' : null)))
  await click(button(el, 'Edit map'))
  await type(el.querySelector<HTMLTextAreaElement>('textarea')!, TEXT.replace('role: eng', 'role: nobody'))
  expect(el.querySelector<HTMLFieldSetElement>('fieldset.crew-edit-lock')!.disabled).toBe(true)
  await settle()
  expect(el.querySelector<HTMLFieldSetElement>('fieldset.crew-edit-lock')!.disabled).toBe(true)
  expect(button(el, '+ Stage').disabled).toBe(true)
  await type(el.querySelector<HTMLTextAreaElement>('textarea')!, TEXT)
  await settle()
  expect(el.querySelector<HTMLFieldSetElement>('fieldset.crew-edit-lock')!.disabled).toBe(false)
  expect(button(el, '+ Stage').disabled).toBe(false)
  await done()
})

test('the form and the file sit side by side, and the line ttyld names is marked in the file', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls, (t) => (t.includes('nobody') ? 'line 3: stage `build` uses unknown role `nobody`' : null)))
  await click(button(el, 'Edit map'))
  expect(el.querySelector('.crew-edit-form')).not.toBeNull()
  expect(el.querySelector('.crew-edit-raw')).not.toBeNull()
  // The gutter numbers every line of the file.
  expect(el.querySelectorAll('.crew-raw-lines > div').length).toBe(TEXT.split('\n').length)
  await type(el.querySelector<HTMLTextAreaElement>('textarea')!, TEXT.replace('role: eng', 'role: nobody'))
  await settle()
  expect(el.querySelector('.crew-raw-lines .bad .crew-raw-n')!.textContent).toBe('3')
  // The draft's lines are drawn as they are, never wrapped.
  expect(el.querySelector('.crew-raw-lines .bad')!.textContent).toBe('3    role: nobody')
  expect(el.querySelector('.crew-raw textarea')!.getAttribute('wrap')).toBe('off')
  await done()
})

const TWO: CrewMapFile = file({
  text: 'stages:\n  plan:\n    role: pm\n    to:\n      - stage: build\n  build:\n    role: eng\n    to:\n      - stage: plan\n        when: changes asked\n      - stage: end\n        guard: ci_green\n',
  stages: [
    { stage: 'plan', role: 'pm', in: null, out: null, to: [{ stage: 'build', when: null, guard: null }], split: { subagent: null, helper: null, mate: null } },
    { stage: 'build', role: 'eng', in: null, out: null, to: [{ stage: 'plan', when: 'changes asked', guard: null }, { stage: 'end', when: null, guard: 'ci_green' }], split: { subagent: null, helper: null, mate: null } },
  ],
})

test('the form shows one stage at a time, from the tabs', async () => {
  const { el, done } = await mount(bridgeWith([], () => null, { file: TWO }))
  await click(button(el, 'Edit map'))
  const tabs = [...el.querySelectorAll<HTMLButtonElement>('.crew-edit-tabs [role="tab"]')]
  expect(tabs.map((b) => b.textContent)).toEqual(['plan', 'build'])
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Stage name"]')!.value).toBe('plan')
  await click(tabs[1]!)
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Stage name"]')!.value).toBe('build')
  expect(el.querySelectorAll('.crew-edge-card').length).toBe(2)
  await click(button(el, '+ Stage'))
  expect(el.querySelectorAll('.crew-edit-tabs [role="tab"]').length).toBe(3)
  await done()
})

test('bounces are a segmented control on the stage, set on its rework rules', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls, () => null, { file: TWO }))
  await click(button(el, 'Edit map'))
  await click([...el.querySelectorAll<HTMLButtonElement>('.crew-edit-tabs [role="tab"]')][1]!)
  const bounce = () => [...el.querySelectorAll<HTMLButtonElement>('[role="radiogroup"][aria-label="Bounces"] button')]
  expect(bounce().map((b) => b.textContent)).toEqual(['1', '2', '3'])
  expect(el.textContent).toContain('rounds back to plan, then the Captain asks you')
  await click(bounce()[1]!)
  await settle()
  expect(calls.at(-1)![2]).toEqual({ text: expect.stringContaining('when: changes asked\n        bounces: 2') })
  await click(bounce()[1]!)
  await settle()
  expect(calls.at(-1)![2]).toEqual({ text: expect.not.stringContaining('bounces') })
  await done()
})

test('a guard one slip from a real check is a problem to fix before saving, and its fix is one click', async () => {
  const { el, done } = await mount(bridgeWith([], () => null, { file: TWO }))
  await click(button(el, 'Edit map'))
  await click([...el.querySelectorAll<HTMLButtonElement>('.crew-edit-tabs [role="tab"]')][1]!)
  const guard = [...el.querySelectorAll<HTMLInputElement>('input[aria-label="Guard"]')][1]!
  await type(guard, 'ci_pass')
  await settle()
  expect(el.querySelector('.crew-guard-error')!.textContent).toContain("ci_pass isn't a guard. Did you mean ci_green?")
  expect(el.querySelector('.crew-edit-problems')!.textContent).toBe('1 problem to fix before saving')
  expect(button(el, 'Save').disabled).toBe(true)
  // The file marks the line the guard sits on.
  expect(el.querySelector('.crew-raw-lines .bad')!.textContent).toContain('guard: ci_pass')
  await click(el.querySelector<HTMLButtonElement>('.crew-guard-error .link')!)
  await settle()
  expect(el.querySelector('.crew-guard-error')).toBeNull()
  expect(el.querySelector('.crew-edit-problems')).toBeNull()
  expect(el.querySelector<HTMLInputElement>('.crew-edge-card input.mono')!.value || [...el.querySelectorAll<HTMLInputElement>('input[aria-label="Guard"]')][1]!.value).toBe('ci_green')
  await done()
})

test('a prose guard saves as prose', async () => {
  const { el, done } = await mount(bridgeWith([], () => null, { file: TWO }))
  await click(button(el, 'Edit map'))
  await click([...el.querySelectorAll<HTMLButtonElement>('.crew-edit-tabs [role="tab"]')][1]!)
  await type([...el.querySelectorAll<HTMLInputElement>('input[aria-label="Guard"]')][1]!, 'the owner is happy')
  await settle()
  expect(el.querySelector('.crew-guard-error')).toBeNull()
  expect(button(el, 'Save').disabled).toBe(false)
  await done()
})

test('reset to default sits in the editor and takes a second click', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls))
  // H8's row holds Raw file, Rescan and Edit map only.
  expect([...el.querySelectorAll('.crew-map-top button')].map((b) => b.textContent)).toEqual(['Raw file', 'Rescan', 'Edit map'])
  await click(button(el, 'Edit map'))
  await click(button(el, 'Reset to default'))
  expect(calls.some(([m]) => m === 'DELETE')).toBe(false)
  await click(button(el, 'Click again to reset'))
  expect(last(calls, 'DELETE')).toEqual(['DELETE', '/v1/workspaces/1/crew/map', undefined])
  expect(el.textContent).toContain('Default, provisional')
  await done()
})

const PIN = { key: 'build.role', stage: 'build', line: 'role: eng' }

test('the mode picker saves, and the source line says when the file was edited (H8)', async () => {
  const calls: Call[] = []
  const edited = file({ edited_at: Date.now() - 2 * 86_400_000 })
  const { el, done } = await mount(bridgeWith(calls, () => null, { file: edited, settings: { workspace: 1, mode: 'propose', pins: [PIN, { ...PIN, key: 'build.out' }] } }))
  expect(el.querySelector('.crew-map-source')!.textContent).toBe('crew-map.md· edited 2 days ago')
  const radio = (n: string) => [...el.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === n)!
  expect(radio('Propose').getAttribute('aria-checked')).toBe('true')
  await click(radio('Auto'))
  expect(last(calls, 'PUT')).toEqual(['PUT', '/v1/workspaces/1/crew/map/settings', { mode: 'auto' }])
  await done()
})

test('a pinned line shows its pin, and a click lets it go', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls, () => null, { settings: { workspace: 1, mode: 'propose', pins: [PIN] } }))
  const pin = el.querySelector<HTMLButtonElement>('.crew-pin')!
  expect(pin.closest('.crew-map-head')!.textContent).toContain('role eng')
  await click(pin)
  expect(calls.find(([m, p]) => m === 'PUT' && p.endsWith('/settings'))![2]).toEqual({ unpin: ['build.role'] })
  await done()
})

test("the proposal's card says why, and the rows carry no reason of their own (H8)", async () => {
  const scan = { workspace: 1, text: SCAN_TEXT, changed: true, valid: true, error: null, stages: [], reasons: [{ stage: 'build', reason: 'Two repos, one eng.' }], pinned: [], note: 'a second review lane: review waited 38 min twice today.' }
  const { el, done } = await mount(bridgeWith([], () => null, { scan, proposal: { card: 'c1', text: SCAN_TEXT } }))
  expect(el.querySelector('.crew-proposal-why')!.textContent).toBe('Captain proposes a second review lane: review waited 38 min twice today.')
  expect(el.querySelector('.crew-map-stage')!.textContent).not.toContain('Two repos')
  await done()
})

test('Rescan says what came of it', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls, () => null, { rescan: { outcome: 'invalid' } }))
  await click(button(el, 'Rescan'))
  expect(calls.some(([m, p]) => m === 'POST' && p === '/v1/workspaces/1/crew/map/rescan')).toBe(true)
  expect(el.querySelector('[role="status"]')!.textContent).toContain("isn't a valid map")
  await done()
})

test('a proposal shows its change and Accept saves it through the Captain card', async () => {
  const calls: Call[] = []
  const scan = { workspace: 1, text: SCAN_TEXT, changed: true, valid: true, error: null, stages: [], reasons: [], pinned: [PIN] }
  const { el, done } = await mount(bridgeWith(calls, () => null, { scan, proposal: { card: 'c1', text: SCAN_TEXT } }))
  const card = el.querySelector('.crew-proposal')!
  // One line first, as H8 draws it: the change and its Accept wait behind See the diff.
  expect(card.querySelector('.crew-diff')).toBeNull()
  expect(button(el, 'Accept')).toBeUndefined()
  await click(button(el, 'See the diff'))
  expect(card.querySelector('.del')!.textContent).toContain('- ')
  expect(card.querySelector('.del')!.textContent).toContain('role: eng')
  expect(card.querySelector('.add')!.textContent).toContain('+ ')
  expect(card.querySelector('.add')!.textContent).toContain('role: review')
  await click(button(el, 'Accept'))
  expect(calls.find(([, p]) => p === '/v1/workspaces/1/router/map/c1')![2]).toEqual({ answer: 'accept' })
  await done()
})

test('Edit opens the editor on the proposal without answering it, so Cancel keeps the card', async () => {
  const calls: Call[] = []
  const scan = { workspace: 1, text: TEXT, changed: false, valid: true, error: null, stages: [], reasons: [], pinned: [] }
  const { el, done } = await mount(bridgeWith(calls, () => null, { scan, proposal: { card: 'c1', text: SCAN_TEXT } }))
  await click(button(el, 'See the diff'))
  await click(button(el, 'Edit'))
  expect(el.querySelector('.crew-map-edit')).not.toBeNull()
  expect(calls.some(([, p]) => p.includes('/router/map/'))).toBe(false)
  await click(button(el, 'Discard'))
  expect(el.querySelector('.crew-proposal')).not.toBeNull()
  await click(button(el, 'See the diff'))
  await click(button(el, 'Edit'))
  expect(button(el, 'Save').disabled).toBe(false)
  await click(button(el, 'Save'))
  expect(last(calls, 'PUT')).toEqual(['PUT', '/v1/workspaces/1/crew/map', { text: SCAN_TEXT, base_card: 'c1' }])
  await done()
})

test('Undo shows when ttyld says there is a change to undo', async () => {
  const { el, done } = await mount(bridgeWith([], () => null, { undo: true }))
  expect(button(el, 'Undo').title).toBe('Undo the last automatic change')
  await done()
})

test('Undo after a route change from Captain names that change', async () => {
  const settings = { workspace: 1, mode: 'propose', pins: [], can_undo: true, undo_route: 'Put `app` → `review` back to `end`' }
  const { el, done } = await mount(bridgeWith([], () => null, { settings }))
  expect(button(el, 'Undo').title).toBe('Put `app` → `review` back to `end`')
  await done()
})

test('unpinning an edge lets go of every pinned line on it', async () => {
  const calls: Call[] = []
  const pins = [
    { key: 'build.to.end.when', stage: 'build', line: 'when: done' },
    { key: 'build.to.end.guard', stage: 'build', line: 'guard: ci_green' },
  ]
  const { el, done } = await mount(bridgeWith(calls, () => null, { settings: { workspace: 1, mode: 'propose', pins } }))
  await click(el.querySelector<HTMLButtonElement>('.crew-map-edges .crew-pin')!)
  expect(calls.find(([m, p]) => m === 'PUT' && p.endsWith('/settings'))![2]).toEqual({ unpin: ['build.to.end.when', 'build.to.end.guard'] })
  await done()
})

test('Not now answers the card and drops it', async () => {
  const calls: Call[] = []
  const scan = { workspace: 1, text: SCAN_TEXT, changed: true, valid: true, error: null, stages: [], reasons: [], pinned: [] }
  const { el, done } = await mount(bridgeWith(calls, () => null, { scan, proposal: { card: 'c1', text: SCAN_TEXT } }))
  await click(button(el, 'Not now'))
  expect(calls.find(([, p]) => p === '/v1/workspaces/1/router/map/c1')![2]).toEqual({ answer: 'not_now' })
  await done()
})
