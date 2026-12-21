import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import { pressOf } from '../lib/keys.ts'
import type { Settings } from '../lib/steer.ts'
import { isolate } from '../lib/testing.ts'
import { SteerWheel } from './SteerWheel.tsx'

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
async function open(current: Settings) {
  const sent: Settings[] = []
  let closed = 0
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<SteerWheel at={{ x: 700, y: 800 }} name="eng" agents={DEMO_AGENTS} current={current} drag={null} onCommit={(s) => void sent.push(s)} onClose={() => void closed++} />))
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
