import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import { pressOf } from '../lib/keys.ts'
import { S3_BOUNDS } from '../lib/demo-bounds.ts'
import { setSoundOn, steerSounds, type SteerSound } from '../lib/sound.ts'
import { EFFORT_RING, PERMISSIONS, RADII, SET_TEXT, mid, overlaps, plateOf, readoutBox, tiersOf, type Box, type Bounds, type Settings } from '../lib/steer.ts'
import { isolate } from '../lib/testing.ts'
import { SteerWheel, type WheelProps } from './SteerWheel.tsx'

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

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const KNOB = { x: 700, y: 800 }

/** Opens a mate's wheel at a knob mid-window; what it commits and whether it closed. */
async function open(current: Settings, extra: Partial<WheelProps> = {}, knob = KNOB) {
  const sent: Settings[] = []
  let closed = 0
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<SteerWheel at={knob} name="eng" agents={DEMO_AGENTS} current={current} drag={null} onCommit={(s) => void sent.push(s)} onClose={() => void closed++} {...extra} />))
  const dialog = document.querySelector<HTMLElement>('.steer-dialog')!
  const press = async (k: string) => {
    const p = pressOf(k)
    await act(async () => void dialog.dispatchEvent(new KeyboardEvent('keydown', { ...p, bubbles: true, cancelable: true })))
  }
  const typeKey = async (ch: string) => act(async () => void dialog.dispatchEvent(new KeyboardEvent('keydown', { key: ch, code: `Key${ch.toUpperCase()}`, bubbles: true, cancelable: true })))
  return { sent, closed: () => closed, dialog, press, typeKey }
}

/** A point at angle θ (degrees from straight up) and radius r from the knob. */
const at = (deg: number, r: number) => ({ clientX: KNOB.x + Math.sin((deg * Math.PI) / 180) * r, clientY: KNOB.y - Math.cos((deg * Math.PI) / 180) * r })
const pointer = (type: string, p: { clientX: number; clientY: number }) => new PointerEvent(type, { ...p, pointerId: 1, bubbles: true, cancelable: true })
async function drag(path: { clientX: number; clientY: number }[]) {
  const layer = document.querySelector('.steer-layer')!
  await act(async () => void layer.dispatchEvent(pointer('pointerdown', path[0]!)))
  for (const p of path.slice(1)) await act(async () => void window.dispatchEvent(pointer('pointermove', p)))
  await act(async () => void window.dispatchEvent(pointer('pointerup', path.at(-1)!)))
}

const group = (label: string) => [...document.querySelectorAll('.steer-sr [role=radiogroup]')].find((g) => g.getAttribute('aria-label') === label)
const checked = (label: string) => group(label)?.querySelector('[aria-checked=true]')?.textContent
const readout = () => document.querySelector('.steer-readout')!.textContent
const active = () => document.querySelector('.steer-ring.active')
const shown = () => [...document.querySelectorAll('.steer-names.active .steer-name')].map((n) => n.textContent)

/** The names drawn on ring `i`, the set ring's word among them. */
const namesOn = (i: number) => [...document.querySelectorAll(`.steer-names[data-ring="${i}"] .steer-name`)].map((n) => n.textContent)
const plated = () => document.querySelector('.steer-name.plated')?.textContent

describe('the wheel for one mate', () => {
  const eng: Settings = { mode: 'accept_edits', effort: 'high', model: 'codex/gpt-5.5' }
  const codex = tiersOf(DEMO_AGENTS, eng.model).find((x) => x.agent === 'codex')!.models
  const gemini = tiersOf(DEMO_AGENTS, eng.model).find((x) => x.agent === 'gemini')!.models

  test('opens as a dialog on the permission ring, the mate’s settings as the candidates, the readout in ring order', async () => {
    const w = await open(eng)
    expect(w.dialog.getAttribute('role')).toBe('dialog')
    expect(w.dialog.getAttribute('aria-label')).toBe('Steer eng')
    expect([checked('permission'), checked('provider'), checked('model'), checked('effort')]).toEqual(['Accept edits', 'Codex', 'GPT-5.5', 'High'])
    expect(active()?.getAttribute('data-ring')).toBe('0')
    expect(readout()).toBe('accept edits › codex › gpt-5.5 › high')
    expect(document.querySelector('.steer-readout [data-tone=live]')?.textContent).toBe('accept edits')
  })

  test('names show only as you steer: the candidate and a faint neighbour each side; rings not reached name nothing', async () => {
    const w = await open(eng)
    expect(shown()).toEqual(['ask first', 'accept edits', 'auto'])
    expect(plated()).toBe('accept edits')
    expect(document.querySelectorAll('.steer-names.active .steer-name.faint').length).toBe(2)
    expect([1, 2, 3].map(namesOn)).toEqual([[], [], []])
    // Every option still reaches a screen reader.
    expect(group('provider')!.querySelectorAll('[role=radio]').length).toBe(6)
    await w.press('↑')
    expect(namesOn(0)).toEqual(['accept edits'])
    expect(document.querySelector('.steer-names[data-ring="0"] .steer-name')!.classList.contains('steer-set-word')).toBe(true)
    expect(shown()).toEqual(['claude', 'codex', 'gemini'])
    await w.press('←')
    // At the end of the ring, one neighbour.
    expect(shown()).toEqual(['claude', 'codex'])
  })

  test('↑ walks permission, provider, model, effort; ↵ sets all four', async () => {
    const w = await open(eng)
    await w.press('←')
    await w.press('↑')
    expect(document.querySelector('.steer-ring.set')?.getAttribute('data-ring')).toBe('0')
    await w.press('↑')
    await w.press('←')
    await w.press('↑')
    await w.press('→')
    expect(readout()).toBe(`ask first › codex › ${codex[3]!.short} › xhigh`)
    expect([0, 1, 2].map(namesOn)).toEqual([['ask first'], ['codex'], [codex[3]!.short]])
    await w.press('Enter')
    await wait(200)
    expect(w.sent).toEqual([{ mode: 'ask', effort: 'xhigh', model: 'codex/gpt-5.5-codex-mini' }])
  })

  test('a new provider brings its last-picked model, or its current one', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('→')
    expect(checked('model')).toBe(gemini[0]!.label)
    await w.press('↑')
    await w.press('→')
    await w.press('↓')
    await w.press('←')
    expect(checked('model')).toBe('GPT-5.5')
    await w.press('→')
    expect(checked('model')).toBe(gemini[1]!.label)
  })

  test('typing on the provider ring filters it', async () => {
    const w = await open(eng)
    await w.press('↑')
    for (const c of 'gem') await w.typeKey(c)
    expect(checked('provider')).toBe('Gemini CLI')
    expect(document.querySelectorAll('.steer-names.active .steer-name[data-off]').length).toBe(2)
  })

  test('effort waits, skipped, where the provider takes none', async () => {
    const w = await open({ mode: 'ask', effort: null, model: 'gemini/gemini-2.5-pro' })
    for (let i = 0; i < 3; i++) await w.press('↑')
    expect(active()?.getAttribute('data-ring')).toBe('2')
    expect(document.querySelector('[data-ring="3"]')!.classList.contains('pending')).toBe(true)
    expect(group('effort')!.getAttribute('aria-disabled')).toBe('true')
    expect(readout()).toBe('ask first › gemini › 2.5 pro')
    await w.press('↓')
    expect(active()?.getAttribute('data-ring')).toBe('1')
  })

  test('a drag out through the rings sets each and lets go on effort', async () => {
    const w = await open(eng)
    // accept edits (third of four), codex (second of six), gpt-5.5 mini (fourth of five), xhigh (fifth of six).
    await drag([at(15, RADII[0]), at(-30, RADII[1]), at(24, RADII[2]), at(30, RADII[3])])
    await wait(200)
    expect(w.sent).toEqual([{ mode: 'accept_edits', effort: 'xhigh', model: 'codex/gpt-5.5-codex-mini' }])
  })

  test('past the model ring, a waiting effort ring is the model ring still', async () => {
    const w = await open({ mode: 'ask', effort: null, model: 'gemini/gemini-2.5-pro' })
    await drag([at(-15, RADII[0]), at(-10, RADII[1]), at(-50, RADII[3])])
    await wait(200)
    expect(w.sent).toEqual([{ mode: 'ask', effort: null, model: gemini[0]!.id }])
  })

  test('a drag let go outside the wheel leaves without a change', async () => {
    const w = await open(eng)
    await drag([at(15, RADII[0]), at(-30, RADII[1]), at(0, RADII[3] + 120)])
    await wait(200)
    expect([w.sent, w.closed()]).toEqual([[], 1])
  })
})

/** Every name the wheel drew, as the line box the collision pass keeps apart. */
const drawnBoxes = (): { text: string; box: Box }[] =>
  [...document.querySelectorAll<SVGTextElement>('.steer-name')].map((n) => {
    const text = n.textContent ?? ''
    const at = { anchor: n.getAttribute('text-anchor') as 'start' | 'middle' | 'end', baseline: n.getAttribute('dominant-baseline') === 'text-after-edge' ? ('bottom' as const) : ('middle' as const) }
    return { text, box: plateOf(Number(n.getAttribute('x')), Number(n.getAttribute('y')), text, at, true, n.classList.contains('steer-set-word') ? SET_TEXT : undefined) }
  })

/**
 * The names-as-you-steer rule at one moment: at most three names on the ring
 * in play, its candidate plated; one word on each set ring (`set`, mate mode)
 * or none (crew mode); none on the rest; no two touching; the readout one
 * line inside the window with a margin.
 */
function expectRule(where: string, w: number, set: readonly number[] | null) {
  const ring = Number((active() ?? document.querySelector('.steer-ring.focused'))!.getAttribute('data-ring'))
  for (const i of [0, 1, 2, 3]) {
    const n = namesOn(i).length
    if (i === ring) expect([where, i, n >= 1 && n <= 3]).toEqual([where, i, true])
    else expect([where, i, n]).toEqual([where, i, set?.includes(i) ? 1 : 0])
  }
  const boxes = drawnBoxes()
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i]!.box, boxes[j]!.box) ? `${where}: ${boxes[i]!.text} touches ${boxes[j]!.text}` : '').toBe('')
  const ro = document.querySelector('.steer-readout')!
  const box = readoutBox(Number(ro.getAttribute('x')), Number(ro.getAttribute('y')), ro.textContent ?? '')
  expect([where, box.x >= 16 && box.x + box.width <= w - 16]).toEqual([where, true])
}

describe('a real Mac’s list (33 models, six providers) at the window’s edges: names only as you steer', () => {
  const tiers = tiersOf(DEMO_AGENTS, 'opus')
  const windows = [
    { w: 1440, h: 900 },
    { w: 1024, h: 700 },
  ]
  const setView = (w: number, h: number) => (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width: w, height: h })
  afterAll(() => setView(1440, 900))

  test('the demo is real-sized, every provider’s names distinct', () => {
    expect(tiers.length).toBeGreaterThanOrEqual(6)
    expect(tiers.reduce((n, x) => n + x.models.length, 0)).toBeGreaterThanOrEqual(30)
    for (const x of tiers) expect(new Set(x.models.map((m) => m.short)).size).toBe(x.models.length)
  })

  for (const { w, h } of windows)
    for (const side of ['left', 'right'] as const) {
      const knob = { x: side === 'left' ? 40 : w - 40, y: h - 40 }

      test(`a mate’s wheel, ${w}×${h}, knob at the ${side}: every candidate on every ring`, async () => {
        setView(w, h)
        const wheel = await open({ mode: 'accept_edits', effort: 'xhigh', model: 'opus' }, {}, knob)
        /** Walks ring `i` from its first option to its last, checking each candidate is plated and the rule holds. */
        const walk = async (i: number, names: readonly string[], set: number[]) => {
          for (let k = 0; k < names.length; k++) await wheel.press('←')
          for (let k = 0; k < names.length; k++) {
            expect([i, k, plated()]).toEqual([i, k, names[k]])
            expectRule(`ring ${i}, ${names[k]}`, w, set)
            if (k < names.length - 1) await wheel.press('→')
          }
        }
        await walk(0, PERMISSIONS.map((x) => x.short), [])
        await wheel.press('↑')
        await walk(1, tiers.map((x) => x.name), [0])
        // Back to Claude, the longest list.
        for (let k = 0; k < tiers.length; k++) await wheel.press('←')
        await wheel.press('↑')
        await walk(2, tiers[0]!.models.map((m) => m.short), [0, 1])
        await wheel.press('↑')
        await walk(3, EFFORT_RING.map((x) => x.short), [0, 1, 2])
        // Down again: a set ring outside the one in play keeps its word.
        await wheel.press('↓')
        await wheel.press('↓')
        expectRule('back on the provider ring', w, [0, 2])
      })

      test(`crew mode, ${w}×${h}, knob at the ${side}: every ring in play`, async () => {
        setView(w, h)
        const wheel = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: { ...S3_BOUNDS, models: [], effort_max: 'max' }, start: 'crew', onSet: () => {} } }, knob)
        expectRule('permission', w, null)
        for (const k of ['←', '→', '→']) (await wheel.press(k), expectRule(`permission ${k}`, w, null))
        await wheel.press('↑')
        for (let k = 0; k < tiers.length; k++) (await wheel.press('→'), expectRule(`provider ${k}`, w, null))
        await wheel.press('Space')
        expectRule('a provider dropped', w, null)
        for (let k = 0; k < tiers.length; k++) await wheel.press('←')
        await wheel.press('↑')
        for (let k = 0; k < tiers[0]!.models.length; k++) (await wheel.press('→'), expectRule(`model ${k}`, w, null))
        await wheel.press('Space')
        expectRule('a model dropped', w, null)
        await wheel.press('↑')
        for (const k of ['←', '←', 'Shift+→', 'Shift+→']) (await wheel.press(k), expectRule(`effort ${k}`, w, null))
      })
    }
})

describe('the Captain’s wheel', () => {
  const captain: Settings = { mode: 'ask', effort: null, model: null }

  test('this chat steers the provider and model alone: permission and effort are drawn, disabled and skipped', async () => {
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'chat', onSet: () => {} } })
    expect(active()?.getAttribute('data-ring')).toBe('1')
    expect(['0', '3'].map((r) => document.querySelector(`[data-ring="${r}"]`)!.classList.contains('pending'))).toEqual([true, true])
    expect([group('permission'), group('effort')].map((g) => g!.getAttribute('aria-disabled'))).toEqual(['true', 'true'])
    await w.press('↓')
    expect(active()?.getAttribute('data-ring')).toBe('1')
    await w.press('↑')
    await w.press('↑')
    expect(active()?.getAttribute('data-ring')).toBe('2')
    expect(readout()).toBe('claude › default')
    expect(document.querySelector('.steer-switch .on')?.textContent).toBe('this chat')
  })

  test('tab flips to the crew: the same four rings make the bounds ↵ posts', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'chat', onSet: (b) => void set.push(b) } })
    await w.press('Tab')
    expect(document.querySelector('.steer-switch .on')?.textContent).toBe('the crew')
    expect(document.querySelector('.steer-ring.focused')?.getAttribute('data-ring')).toBe('0')
    expect(w.dialog.getAttribute('aria-label')).toBe('Crew bounds')
    expect(readout()).toBe('crew up to accept edits › claude codex +1 › low–xhigh')
    expect(document.querySelectorAll('.steer-handle').length).toBe(4)
    // A range in play names its two ends.
    expect(namesOn(0)).toEqual(['plan only', 'accept edits'])
    await w.press('←')
    expect(readout()).toContain('up to ask first')
    await w.press('↑')
    // Space on the provider ring drops the whole provider: it starts on Claude.
    await w.press('Space')
    expect(readout()).toContain('codex gemini')
    expect(readout()).not.toContain('claude')
    await w.press('↑')
    await w.press('↑')
    expect(namesOn(3)).toEqual(['low', 'xhigh'])
    await w.press('Shift+→')
    await w.press('→')
    expect(readout()).toContain('medium–max')
    await w.press('Enter')
    await wait(200)
    expect(w.sent).toEqual([])
    expect(set).toHaveLength(1)
    expect(set[0]).toMatchObject({ max_mode: 'ask', effort_min: 'medium', effort_max: 'max', rules: S3_BOUNDS.rules })
    expect(set[0]!.models.some((m) => m === 'claude' || m.startsWith('claude'))).toBe(false)
  })

  test('the model ring is the candidate provider’s: space drops a model, shift+space the whole provider', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: { ...S3_BOUNDS, models: [] }, start: 'crew', onSet: (b) => void set.push(b) } })
    await w.press('↑')
    await w.press('→')
    await w.press('↑')
    expect(readout()).toContain('codex: 5 of 5')
    await w.press('Space')
    expect(readout()).toContain('codex: 4 of 5')
    await w.press('Shift+Space')
    expect(readout()).toContain('codex: 5 of 5')
    await w.press('Space')
    await w.press('Enter')
    await wait(200)
    const codex = DEMO_AGENTS.find((a) => a.id === 'codex')!.models
    expect(set[0]!.models).not.toContain(codex[0]!.id ?? 'codex')
    expect(set[0]!.models).toContain(codex.at(-1)!.id!)
  })

  test('the set is never empty: the last allowed provider stays', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: { ...S3_BOUNDS, models: ['gemini'] }, start: 'crew', onSet: (b) => void set.push(b) } })
    await w.press('↑')
    for (let i = 0; i < 6; i++) (await w.press('Space'), await w.press('→'))
    await w.press('Enter')
    await wait(200)
    expect(set[0]!.models.length).toBeGreaterThan(0)
  })
})

test('with “ask me before auto” on, crew mode can’t reach auto: it is drawn faint and its radio disabled', async () => {
  const set: Bounds[] = []
  const w = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'crew', onSet: (b) => void set.push(b) } })
  await w.press('→')
  await w.press('→')
  expect(readout()).toContain('up to accept edits')
  const auto = [...document.querySelectorAll('.steer-sr [role=radiogroup]')][0]!.querySelectorAll('button')[3]!
  expect(auto.disabled).toBe(true)
  await w.press('Enter')
  await wait(200)
  expect(set[0]!.max_mode).toBe('accept_edits')
})

describe('the wheel’s sounds', () => {
  const eng: Settings = { mode: 'accept_edits', effort: 'high', model: 'codex/gpt-5.5' }
  let heard: string[] = []
  let spies: Mock<() => []>[] = []
  beforeEach(() => {
    setSoundOn(true)
    heard = []
    spies = (Object.keys(steerSounds) as SteerSound[]).map((name) => spyOn(steerSounds, name).mockImplementation(() => (heard.push(name), [])) as unknown as Mock<() => []>)
  })
  afterEach(() => {
    for (const s of spies) s.mockRestore()
    setSoundOn(false)
  })
  const crossed = () => spies[Object.keys(steerSounds).indexOf('cross')]!.mock.calls.map((c) => (c as unknown[])[0])

  test('opening is silent; an option crossed, a ring changed and ↵ each sound', async () => {
    const w = await open(eng)
    expect(heard).toEqual([])
    await w.press('←')
    await w.press('↑')
    await w.press('Enter')
    expect(heard).toEqual(['cross', 'ring', 'take'])
    // The option's own pitch: the cross carried its index on the ring.
    expect(crossed()).toEqual([PERMISSIONS.findIndex((x) => x.id === 'ask')] as never)
  })

  test('every ring: each ring change rings, each option crossed crosses, a new provider once; esc leaves', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('←')
    await w.press('↑')
    await w.press('→')
    await w.press('↑')
    await w.press('→')
    await w.press('Esc')
    expect(heard).toEqual(['ring', 'cross', 'ring', 'cross', 'ring', 'cross', 'remove'])
    // Claude, the first provider; its second model; xhigh, the fifth effort.
    expect(crossed()).toEqual([0, 1, 4] as never)
  })

  test('esc leaves with the remove sound', async () => {
    const w = await open(eng)
    await w.press('Esc')
    expect(heard).toEqual(['remove'])
  })

  test('the pointer landing on an option that can’t be chosen blips once', async () => {
    const w = await open(eng)
    await w.press('↑')
    for (const c of 'gem') await w.typeKey(c)
    heard = []
    // codex, a faint neighbour of gemini that the typing ruled out.
    const q = at(mid(6, 1), RADII[1] - 8)
    await act(async () => void document.querySelector('.steer-layer')!.dispatchEvent(pointer('pointerdown', q)))
    await act(async () => void window.dispatchEvent(pointer('pointermove', q)))
    await act(async () => void window.dispatchEvent(pointer('pointermove', q)))
    expect(heard).toEqual(['grab', 'disabled'])
  })

  test('crew mode: a range end steps the ruler, space toggles a provider, ↵ pins the bounds', async () => {
    const w = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'crew', onSet: () => {} } })
    await w.press('←')
    await w.press('↑')
    await w.press('Space')
    await w.press('Enter')
    expect(heard).toEqual(['ruler', 'ring', 'toggle', 'pin'])
  })

  test('crew mode on every ring: ring, cross, toggle, ruler', async () => {
    const w = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'crew', onSet: () => {} } })
    await w.press('↑')
    await w.press('→')
    await w.press('↑')
    await w.press('→')
    await w.press('Space')
    await w.press('↑')
    await w.press('→')
    await w.press('Esc')
    expect(heard).toEqual(['ring', 'cross', 'ring', 'cross', 'toggle', 'ring', 'ruler', 'remove'])
  })
})

describe('the wheel and the account-scoped catalog', () => {
  /** DEMO_AGENTS with Codex's login holding something (lib/agents.ts). */
  const denied = (over: Partial<import('../lib/agents.ts').AgentCatalogView>) =>
    DEMO_AGENTS.map((a) => (a.id === 'codex' ? { ...a, catalog: { revision: 3, status: 'fresh' as const, source: 'codex_model_list' as const, account_known: true, unavailable_models: [], ...over } } : a))

  test("a model this login denied is drawn but can't be taken, and the wheel steps past it", async () => {
    const agents = denied({ unavailable_models: ['codex/gpt-5.5'] })
    const w = await open({ mode: 'accept_edits', effort: 'high', model: 'codex' }, { agents })
    const models = tiersOf(agents, 'codex').find((x) => x.agent === 'codex')!.models
    const at = models.findIndex((m) => m.id === 'codex/gpt-5.5')
    const option = (k: number) => group('model')!.querySelectorAll('button')[k]!
    // Its option is still there, named as before, so the ring keeps its shape.
    expect(group('model')!.querySelectorAll('button').length).toBe(models.length)
    expect(option(at).textContent).toBe(models[at]!.label)
    expect(option(at).disabled).toBe(true)
    expect(option(at === 0 ? 1 : at - 1).disabled).toBe(false)
    // ↑ walks the rings to the model ring, → steps its options: the
    // candidate never rests on the held one, whole way round.
    await w.press('↑')
    await w.press('↑')
    expect(active()?.getAttribute('data-ring')).toBe('2')
    for (let i = 0; i < models.length; i++) {
      expect(checked('model')).not.toBe(models[at]!.label)
      await w.press('→')
    }
    await w.press('Enter')
    await wait(200)
    expect(w.sent.map((s) => s.model)).not.toContain('codex/gpt-5.5')
  })

  test('a denial that lands while the wheel is open stops the candidate under it', async () => {
    const current: Settings = { mode: 'ask', effort: null, model: 'codex' }
    const w = await open(current)
    const target = () => [...group('model')!.querySelectorAll('button')].find((b) => b.textContent === 'GPT-5.5')!
    await act(async () => target().click())
    expect(checked('model')).toBe('GPT-5.5')
    // ttyld's catalog turns it down with the wheel open and the candidate on it.
    const agents = denied({ unavailable_models: ['codex/gpt-5.5'] })
    const render = (over: Partial<WheelProps> = {}) =>
      act(async () => root!.render(<SteerWheel at={KNOB} name="eng" agents={agents} current={current} drag={null} onCommit={(s) => void w.sent.push(s)} onClose={() => {}} {...over} />))
    await render()
    expect(target().disabled).toBe(true)
    await w.press('Enter')
    await wait(200)
    // Nothing else changed, so nothing is sent at all.
    expect(w.sent).toEqual([])
  })

  test('a held model never blocks the mode or the effort beside it', async () => {
    const agents = denied({ unavailable_models: ['codex/gpt-5.5'] })
    // The mate already runs the held model: changing its permission still takes.
    const w = await open({ mode: 'ask', effort: null, model: 'codex/gpt-5.5' }, { agents })
    await w.press('→')
    await w.press('Enter')
    await wait(200)
    expect(w.sent.length).toBe(1)
    expect(w.sent[0]!.model).toBe('codex/gpt-5.5')
    expect(w.sent[0]!.mode).not.toBe('ask')
  })

  test('a signed-out provider is refused on the provider ring', async () => {
    const agents = denied({ status: 'disconnected' })
    await open({ mode: 'accept_edits', effort: 'high', model: 'opus' }, { agents })
    const names = tiersOf(agents, 'opus').map((x) => x.agent)
    const option = (k: number) => group('provider')!.querySelectorAll('button')[k]!
    expect(option(names.indexOf('codex')).disabled).toBe(true)
    expect(option(names.indexOf('claude')).disabled).toBe(false)
  })
})
