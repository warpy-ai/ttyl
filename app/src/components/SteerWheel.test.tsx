import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import { pressOf } from '../lib/keys.ts'
import { S3_BOUNDS } from '../lib/demo-bounds.ts'
import { setSoundOn, steerSounds, type SteerSound } from '../lib/sound.ts'
import { mid, PERMISSIONS, point, RADII, scaleFor, type Bounds, type Settings } from '../lib/steer.ts'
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

/** Opens a mate's wheel at a knob mid-window; what it commits and whether it closed. */
async function open(current: Settings, extra: Partial<WheelProps> = {}) {
  const sent: Settings[] = []
  let closed = 0
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<SteerWheel at={{ x: 700, y: 800 }} name="eng" agents={DEMO_AGENTS} current={current} drag={null} onCommit={(s) => void sent.push(s)} onClose={() => void closed++} {...extra} />))
  const dialog = document.querySelector<HTMLElement>('.steer-dialog')!
  const press = async (k: string) => {
    const p = pressOf(k)
    await act(async () => void dialog.dispatchEvent(new KeyboardEvent('keydown', { ...p, bubbles: true, cancelable: true })))
  }
  const typeKey = async (ch: string) => act(async () => void dialog.dispatchEvent(new KeyboardEvent('keydown', { key: ch, code: `Key${ch.toUpperCase()}`, bubbles: true, cancelable: true })))
  return { sent, closed: () => closed, dialog, press, typeKey }
}

const checked = (ring: number) => [...document.querySelectorAll('.steer-sr [role=radiogroup]')][ring]!.querySelector('[aria-checked=true]')?.textContent

describe('the wheel for one mate', () => {
  const eng: Settings = { mode: 'accept_edits', effort: 'high', model: 'codex/gpt-5.5' }

  test('opens as a dialog on ring 1 with the mate’s current settings as the candidates', async () => {
    const w = await open(eng)
    expect(w.dialog.getAttribute('role')).toBe('dialog')
    expect(w.dialog.getAttribute('aria-label')).toBe('Steer eng')
    expect([checked(0), checked(1), checked(2)]).toEqual(['Accept edits', 'High', 'GPT-5.5'])
    expect(document.querySelector('.steer-ring.active')?.getAttribute('data-ring')).toBe('0')
    expect(document.querySelector('.steer-line1')!.textContent).toContain('permission → accept edits')
    expect(document.querySelector('.steer-line2')!.textContent).toBe('accept edits · high · gpt-5.5')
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

  test('↑ sets the ring it leaves; ← → choose; ↵ commits all three', async () => {
    const w = await open(eng)
    await w.press('←')
    await w.press('↑')
    expect(document.querySelector('.steer-ring.set')?.getAttribute('data-ring')).toBe('0')
    await w.press('→')
    await w.press('↑')
    await w.press('←')
    await w.press('Enter')
    await wait(200)
    expect(w.sent).toEqual([{ mode: 'ask', effort: 'xhigh', model: 'codex/gpt-5.5-codex-mini' }])
  })

  test('effort is skipped for an agent it does not reach', async () => {
    const w = await open({ mode: 'ask', effort: null, model: 'gemini/gemini-2.5-pro' })
    await w.press('↑')
    expect(document.querySelector('.steer-ring.active')?.getAttribute('data-ring')).toBe('2')
    expect(document.querySelector('[data-ring="1"]')!.classList.contains('pending')).toBe(true)
    await w.press('↓')
    expect(document.querySelector('.steer-ring.active')?.getAttribute('data-ring')).toBe('0')
  })

  test('typing on the rim filters it: gem leaves only Gemini lit', async () => {
    const w = await open(eng)
    await w.press('↑')
    await w.press('↑')
    for (const c of 'gem') await w.typeKey(c)
    const names = [...document.querySelectorAll('.steer-ring.active .steer-name')]
    const lit = names.filter((n) => !n.classList.contains('faint')).map((n) => n.textContent)
    expect(lit).toEqual(['auto', '2.5 pro', '3 flash'])
    expect(checked(2)).toBe('Auto')
    await w.press('→')
    expect(checked(2)).toBe('gemini-2.5-pro')
  })
})

describe('the Captain’s wheel', () => {
  const captain: Settings = { mode: 'ask', effort: null, model: null }

  test('this chat steers the model alone: permission and effort are drawn, disabled and skipped', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'chat', onSet: (b) => void set.push(b) } })
    expect(document.querySelector('.steer-ring.active')?.getAttribute('data-ring')).toBe('2')
    expect(['0', '1'].map((r) => document.querySelector(`[data-ring="${r}"]`)!.classList.contains('pending'))).toEqual([true, true])
    expect([...document.querySelectorAll('.steer-sr [role=radiogroup]')].slice(0, 2).map((g) => g.getAttribute('aria-disabled'))).toEqual(['true', 'true'])
    await w.press('↓')
    expect(document.querySelector('.steer-ring.active')?.getAttribute('data-ring')).toBe('2')
    expect(document.querySelector('.steer-switch .on')?.textContent).toBe('this chat')
  })

  test('tab flips to the crew; the ranges and the rim set make the bounds ↵ posts', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'chat', onSet: (b) => void set.push(b) } })
    await w.press('Tab')
    expect(document.querySelector('.steer-switch .on')?.textContent).toBe('the crew')
    expect(document.querySelector('.steer-ring.focused')?.getAttribute('data-ring')).toBe('0')
    expect(w.dialog.getAttribute('aria-label')).toBe('Crew bounds')
    expect(document.querySelector('.steer-line1')!.textContent).toBe('crew → up to accept edits · low–xhigh claude codex gemini')
    expect(document.querySelectorAll('.steer-handle').length).toBe(4)
    await w.press('←')
    expect(document.querySelector('.steer-line1')!.textContent).toContain('up to ask first')
    await w.press('↑')
    await w.press('Shift+→')
    await w.press('→')
    expect(document.querySelector('.steer-line1')!.textContent).toContain('medium–max')
    await w.press('↑')
    // Shift+space drops the focused model's whole provider: the rim starts on Claude.
    await w.press('Shift+Space')
    expect(document.querySelector('.steer-line1')!.textContent).toContain('codex gemini')
    expect(document.querySelector('.steer-line1')!.textContent).not.toContain('claude')
    await w.press('Enter')
    await wait(200)
    expect(w.sent).toEqual([])
    expect(set).toHaveLength(1)
    expect(set[0]).toMatchObject({ max_mode: 'ask', effort_min: 'medium', effort_max: 'max', rules: S3_BOUNDS.rules })
    expect(set[0]!.models.some((m) => m === 'claude' || m.startsWith('claude'))).toBe(false)
  })

  test('the set is never empty: the last allowed model stays', async () => {
    const set: Bounds[] = []
    const w = await open(captain, { fixed: { mode: true, effort: true }, crew: { bounds: { ...S3_BOUNDS, models: ['gemini'] }, start: 'crew', onSet: (b) => void set.push(b) } })
    await w.press('↑')
    await w.press('↑')
    for (let i = 0; i < 12; i++) await w.press('Shift+Space')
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
  expect(document.querySelector('.steer-line1')!.textContent).toContain('up to accept edits')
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

  test('opening is silent; an option crossed, a ring changed and ↵ each sound', async () => {
    const w = await open(eng)
    expect(heard).toEqual([])
    await w.press('←')
    await w.press('↑')
    await w.press('Enter')
    expect(heard).toEqual(['cross', 'ring', 'take'])
    // The option's own pitch: the cross carried its index on the ring.
    expect(spies[Object.keys(steerSounds).indexOf('cross')]!.mock.calls[0]).toEqual([PERMISSIONS.findIndex((x) => x.id === 'ask'), 0] as never)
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
    const fan = document.querySelector<SVGElement>('.steer-fan')!
    const cx = parseFloat(fan.style.getPropertyValue('--cx'))
    const q = point(cx, 800, mid(names.length, k), RADII[2] * scaleFor(792))
    const move = () => act(async () => void window.dispatchEvent(new PointerEvent('pointermove', { clientX: q.x, clientY: q.y })))
    await move()
    await move()
    expect(heard).toEqual(['disabled'])
  })

  test('crew mode: a range end steps the ruler, space toggles a model, ↵ pins the bounds', async () => {
    const w = await open({ mode: 'ask', effort: null, model: null }, { fixed: { mode: true, effort: true }, crew: { bounds: S3_BOUNDS, start: 'crew', onSet: () => {} } })
    await w.press('←')
    await w.press('↑')
    await w.press('↑')
    await w.press('Space')
    await w.press('Enter')
    expect(heard).toEqual(['ruler', 'ring', 'ring', 'toggle', 'pin'])
  })
})
