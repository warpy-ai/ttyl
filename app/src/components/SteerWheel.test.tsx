import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import { pressOf } from '../lib/keys.ts'
import { S3_BOUNDS } from '../lib/demo-bounds.ts'
import { setSoundOn, steerSounds, type SteerSound } from '../lib/sound.ts'
import { LINE, MAX_LABELS, PERMISSIONS, RADII, labelsOf, mid, overlaps, plateOf, readoutBox, tiersOf, type Box, type Bounds, type Settings } from '../lib/steer.ts'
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
const shown = () => [...document.querySelectorAll('.steer-ring.active .steer-name')].map((n) => n.textContent)

describe('the wheel for one mate', () => {
  const eng: Settings = { mode: 'accept_edits', effort: 'high', model: 'codex/gpt-5.5' }

  test('opens as a dialog on ring 1 with the mate’s current settings as the candidates', async () => {
    const w = await open(eng)
    expect(w.dialog.getAttribute('role')).toBe('dialog')
    expect(w.dialog.getAttribute('aria-label')).toBe('Steer eng')
    expect([checked('permission'), checked('effort'), checked('provider'), checked('model')]).toEqual(['Accept edits', 'High', 'Codex', 'GPT-5.5'])
    expect(active()?.getAttribute('data-ring')).toBe('0')
    expect(readout()).toBe('permission accept edits')
  })

  test('↵ with no change and esc send nothing', async () => {
    let w = await open(eng)
    await w.press('Enter')
    await wait(200)
    expect([w.sent, w.closed()]).toEqual([[], 1])
    await act(async () => root!.unmount())
    w = await open(eng)
    await w.press('Esc')
    await wait(200)
    expect([w.sent, w.closed()]).toEqual([[], 1])
  })

  test('the rim offers providers, dashed; ↑ opens one, solid, and ↵ sets all three', async () => {
    const w = await open(eng)
    await w.press('←')
    await w.press('↑')
    expect(document.querySelector('.steer-ring.set')?.getAttribute('data-ring')).toBe('0')
    await w.press('→')
    await w.press('↑')
    expect(active()?.getAttribute('data-tier')).toBe('providers')
    expect(active()?.querySelector('.steer-arc')!.classList.contains('dashed')).toBe(true)
    expect(shown()).toEqual(['claude', 'codex', 'gemini', 'opencode', 'cursor', 'copilot'])
    expect(readout()).toBe('ask first · xhigh › provider codex')
    await w.press('↑')
    expect(active()?.getAttribute('data-tier')).toBe('models')
    expect(active()?.querySelector('.steer-arc')!.classList.contains('dashed')).toBe(false)
    expect(readout()).toBe('ask first · xhigh › codex › gpt-5.5')
    await w.press('←')
    await w.press('Enter')
    await wait(200)
    expect(w.sent).toEqual([{ mode: 'ask', effort: 'xhigh', model: 'codex/gpt-5.5-codex-mini' }])
  })

  test('esc on a provider’s models goes back to the providers; esc again leaves', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('↑')
    await w.press('Enter')
    expect(active()?.getAttribute('data-tier')).toBe('models')
    await w.press('Esc')
    expect(active()?.getAttribute('data-tier')).toBe('providers')
    expect(w.closed()).toBe(0)
    await w.press('Esc')
    await wait(200)
    expect([w.sent, w.closed()]).toEqual([[], 1])
  })

  test('← past the first model goes back to the providers; ↵ there opens the next one', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('↑')
    await w.press('↑')
    // gpt-5.5 is the fifth of five: four ← reach the default, the fifth goes back.
    for (let i = 0; i < 5; i++) await w.press('←')
    expect(active()?.getAttribute('data-tier')).toBe('providers')
    await w.press('→')
    expect(readout()).toContain('provider gemini')
    await w.press('Enter')
    expect(readout()).toContain('gemini ›')
    expect(checked('model')).toBe(DEMO_AGENTS.find((a) => a.id === 'gemini')!.models[0]!.label)
  })

  test('typing on the rim filters the tier it shows', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('↑')
    for (const c of 'gem') await w.typeKey(c)
    const lit = [...document.querySelectorAll('.steer-ring.active .steer-name')].filter((n) => !n.classList.contains('faint')).map((n) => n.textContent)
    expect(lit).toEqual(['gemini'])
    expect(checked('provider')).toBe('Gemini CLI')
  })

  test('effort is skipped for an agent it does not reach', async () => {
    const w = await open({ mode: 'ask', effort: null, model: 'gemini/gemini-2.5-pro' })
    await w.press('↑')
    expect(active()?.getAttribute('data-ring')).toBe('2')
    expect(document.querySelector('[data-ring="1"]')!.classList.contains('pending')).toBe(true)
    await w.press('↓')
    expect(active()?.getAttribute('data-ring')).toBe('0')
  })

  test('a drag carried through the rim opens the provider, and lets go on a model', async () => {
    const w = await open(eng)
    // Down on ring 1's accept edits, out past the rim on codex (the second of six), back onto gpt-5.5 mini (the fourth of five).
    await drag([at(15, 70), at(-30, RADII[2] + 20), at(24, RADII[2] - 10)])
    await wait(200)
    expect(w.sent).toEqual([{ mode: 'accept_edits', effort: 'high', model: 'codex/gpt-5.5-codex-mini' }])
  })

  test('a drag let go outside the wheel leaves without a change', async () => {
    const w = await open(eng)
    await drag([at(15, 70), at(-30, RADII[2] + 20), at(0, RADII[2] + 120)])
    await wait(200)
    expect([w.sent, w.closed()]).toEqual([[], 1])
  })
})

describe('a real Mac’s list: 33 models across six providers', () => {
  const tiers = tiersOf(DEMO_AGENTS, 'claude/opus-5-5')

  test('the demo is real-sized', () => {
    expect(tiers.length).toBeGreaterThanOrEqual(6)
    expect(tiers.reduce((n, x) => n + x.models.length, 0)).toBeGreaterThanOrEqual(30)
  })

  test('on every provider and every candidate, the rim shows at most ten distinct names whose boxes never touch', () => {
    for (const x of tiers) {
      const names = x.models.map((m) => m.short)
      expect(new Set(names).size).toBe(names.length)
      for (let k = 0; k < names.length; k++) {
        const placed = labelsOf(names, k, 700, 800, RADII[2])
        expect(placed.length).toBeLessThanOrEqual(MAX_LABELS)
        expect(placed.some((l) => l.k === k)).toBe(true)
        const boxes = placed.map((l) => plateOf(l.x, l.y, names[l.k]!, l.at, true))
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i]!, boxes[j]!)).toBe(false)
        expect(boxes.every((b) => b.height === LINE)).toBe(true)
      }
    }
  })

  test('the wheel draws Claude’s nine models with no repeated name', async () => {
    const w = await open({ mode: 'ask', effort: 'high', model: 'claude/opus-5-5' })
    await w.press('↑')
    await w.press('↑')
    await w.press('↑')
    expect(readout()).toContain('claude ›')
    const names = shown()
    expect(names.length).toBeLessThanOrEqual(MAX_LABELS)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain('opus 5.5')
    expect(names).toContain('opus 4.7')
  })
})

/** Every name the wheel drew, as the line box the collision pass keeps apart. */
const drawnBoxes = (): { text: string; box: Box }[] =>
  [...document.querySelectorAll<SVGTextElement>('.steer-name')].map((n) => {
    const text = n.textContent ?? ''
    const at = { anchor: n.getAttribute('text-anchor') as 'start' | 'middle' | 'end', baseline: n.getAttribute('dominant-baseline') === 'text-after-edge' ? ('bottom' as const) : ('middle' as const) }
    return { text, box: plateOf(Number(n.getAttribute('x')), Number(n.getAttribute('y')), text, at, true) }
  })

/** No two names touch, across every ring, and the readout stays one line inside the window with a margin. */
function expectClear(where: string, w: number) {
  const boxes = drawnBoxes()
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i]!.box, boxes[j]!.box) ? `${where}: ${boxes[i]!.text} touches ${boxes[j]!.text}` : '').toBe('')
  const ro = document.querySelector('.steer-readout')!
  const box = readoutBox(Number(ro.getAttribute('x')), Number(ro.getAttribute('y')), ro.textContent ?? '')
  expect([where, box.x >= 16 && box.x + box.width <= w - 16]).toEqual([where, true])
}

describe('a real-sized list at the window’s edges: names never touch, the readout stays in', () => {
  const windows = [
    { w: 1440, h: 900 },
    { w: 1024, h: 700 },
  ]
  const setView = (w: number, h: number) => (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width: w, height: h })
  afterAll(() => setView(1440, 900))

  for (const { w, h } of windows)
    for (const side of ['left', 'right'] as const) {
      const knob = { x: side === 'left' ? 40 : w - 40, y: h - 40 }

      test(`crew mode, ${w}×${h}, knob at the ${side}`, async () => {
        setView(w, h)
        // Open bounds up to max: the ranges' end names sit where rings 1 and 2 crowd each other.
        const wheel = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: { ...S3_BOUNDS, models: [], effort_max: 'max' }, start: 'crew', onSet: () => {} } }, knob)
        expectClear('ranges', w)
        for (const k of ['→', '→', 'Shift+←']) await wheel.press(k)
        expectClear('ranges moved', w)
        await wheel.press('↑')
        await wheel.press('→')
        await wheel.press('→')
        expectClear('effort', w)
        await wheel.press('↑')
        expectClear('providers', w)
        await wheel.press('→')
        await wheel.press('Space')
        expectClear('a provider dropped', w)
        await wheel.press('←')
        await wheel.press('↑')
        expectClear('claude’s models', w)
        await wheel.press('Space')
        expectClear('a model dropped', w)
      })

      test(`a mate’s wheel, ${w}×${h}, knob at the ${side}`, async () => {
        setView(w, h)
        const wheel = await open({ mode: 'accept_edits', effort: 'xhigh', model: 'claude/opus-5-5' }, {}, knob)
        expectClear('permission', w)
        await wheel.press('↑')
        expectClear('effort', w)
        await wheel.press('↑')
        expectClear('providers', w)
        await wheel.press('↑')
        expectClear('claude’s models', w)
        for (let i = 0; i < 9; i++) (await wheel.press('→'), expectClear(`model ${i}`, w))
      })
    }

  test('the crew readout sums the set up: every model, a few providers and a count, one provider’s share', async () => {
    const wheel = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: { ...S3_BOUNDS, models: [] }, start: 'crew', onSet: () => {} } })
    expect(readout()).toBe('crew up to accept edits · low–xhigh all models')
    await wheel.press('↑')
    await wheel.press('↑')
    await wheel.press('Space')
    expect(readout()).toBe('crew up to accept edits · low–xhigh codex gemini +3')
    await wheel.press('→')
    await wheel.press('↑')
    await wheel.press('Space')
    expect(readout()).toBe(`crew up to accept edits · low–xhigh codex: 4 of 5`)
  })
})

describe('the Captain’s wheel', () => {
  const captain: Settings = { mode: 'ask', effort: null, model: null }

  test('this chat steers the model alone: permission and effort are drawn, disabled and skipped', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'chat', onSet: (b) => void set.push(b) } })
    expect(active()?.getAttribute('data-ring')).toBe('2')
    expect(['0', '1'].map((r) => document.querySelector(`[data-ring="${r}"]`)!.classList.contains('pending'))).toEqual([true, true])
    expect([group('permission'), group('effort')].map((g) => g!.getAttribute('aria-disabled'))).toEqual(['true', 'true'])
    await w.press('↓')
    expect(active()?.getAttribute('data-ring')).toBe('2')
    expect(document.querySelector('.steer-switch .on')?.textContent).toBe('this chat')
  })

  test('tab flips to the crew; the ranges and the provider set make the bounds ↵ posts', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'chat', onSet: (b) => void set.push(b) } })
    await w.press('Tab')
    expect(document.querySelector('.steer-switch .on')?.textContent).toBe('the crew')
    expect(document.querySelector('.steer-ring.focused')?.getAttribute('data-ring')).toBe('0')
    expect(w.dialog.getAttribute('aria-label')).toBe('Crew bounds')
    expect(readout()).toBe('crew up to accept edits · low–xhigh claude codex +1')
    expect(document.querySelectorAll('.steer-handle').length).toBe(4)
    await w.press('←')
    expect(readout()).toContain('up to ask first')
    await w.press('↑')
    await w.press('Shift+→')
    await w.press('→')
    expect(readout()).toContain('medium–max')
    await w.press('↑')
    // Space on the provider tier drops the whole provider: the rim starts on Claude.
    await w.press('Space')
    expect(readout()).toContain('codex gemini')
    expect(readout()).not.toContain('claude')
    await w.press('Enter')
    await wait(200)
    expect(w.sent).toEqual([])
    expect(set).toHaveLength(1)
    expect(set[0]).toMatchObject({ max_mode: 'ask', effort_min: 'medium', effort_max: 'max', rules: S3_BOUNDS.rules })
    expect(set[0]!.models.some((m) => m === 'claude' || m.startsWith('claude'))).toBe(false)
  })

  test('↑ opens a provider’s models in crew mode: space drops one model, esc goes back', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: { ...S3_BOUNDS, models: [] }, start: 'crew', onSet: (b) => void set.push(b) } })
    await w.press('↑')
    await w.press('↑')
    await w.press('→')
    await w.press('↑')
    expect(document.querySelector('.steer-ring.focused')?.getAttribute('data-tier')).toBe('models')
    expect(readout()).toContain('codex: 5 of 5')
    await w.press('Space')
    expect(readout()).toContain('codex: 4 of 5')
    await w.press('Esc')
    expect(document.querySelector('.steer-ring.focused')?.getAttribute('data-tier')).toBe('providers')
    expect(w.closed()).toBe(0)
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

  test('the rim: a provider crossed, into its models and back each sound; esc then leaves', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('↑')
    await w.press('→')
    await w.press('↑')
    await w.press('→')
    await w.press('Esc')
    await w.press('Esc')
    expect(heard).toEqual(['ring', 'ring', 'cross', 'ring', 'cross', 'ring', 'remove'])
    // gemini is the third provider; its second model is the one crossed to.
    expect(crossed()).toEqual([2, 1] as never)
  })

  test('esc leaves with the remove sound', async () => {
    const w = await open(eng)
    await w.press('Esc')
    expect(heard).toEqual(['remove'])
  })

  test('the pointer landing on an option that can’t be chosen blips once', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('↑')
    for (const c of 'gem') await w.typeKey(c)
    heard = []
    const names = [...document.querySelectorAll('.steer-ring.active .steer-name')]
    const k = names.findIndex((n) => n.classList.contains('faint'))
    const q = at(mid(names.length, k), RADII[2] - 8)
    await act(async () => void document.querySelector('.steer-layer')!.dispatchEvent(pointer('pointerdown', q)))
    await act(async () => void window.dispatchEvent(pointer('pointermove', q)))
    await act(async () => void window.dispatchEvent(pointer('pointermove', q)))
    expect(heard).toEqual(['grab', 'disabled'])
  })

  test('crew mode: a range end steps the ruler, space toggles a provider, ↵ pins the bounds', async () => {
    const w = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'crew', onSet: () => {} } })
    await w.press('←')
    await w.press('↑')
    await w.press('↑')
    await w.press('Space')
    await w.press('Enter')
    expect(heard).toEqual(['ruler', 'ring', 'ring', 'toggle', 'pin'])
  })

  test('crew mode: into a provider’s models and back is a ring, a model crossed a cross', async () => {
    const w = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'crew', onSet: () => {} } })
    await w.press('↑')
    await w.press('↑')
    heard = []
    await w.press('↑')
    await w.press('→')
    await w.press('Space')
    await w.press('Esc')
    expect(heard).toEqual(['ring', 'cross', 'toggle', 'ring'])
  })
})
