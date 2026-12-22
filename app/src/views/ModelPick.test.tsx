import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AgentView } from '../lib/agents.ts'
import type { MateView } from '../lib/types.ts'

// The bar's model picker as ttyld lists the agents: a model ttyl knows shows
// its speed and intelligence, any other shows the same rows unrated, so the
// card never changes height under the pointer.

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

let ModelPick: typeof import('../components/ModelPick.tsx').ModelPick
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
  ModelPick = (await import('../components/ModelPick.tsx')).ModelPick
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

const meters = () => [...host.querySelectorAll('.mp-detail-card [role=img]')].map((m) => `${m.previousElementSibling?.textContent} ${m.getAttribute('aria-label')}`)
const options = () => [...host.querySelectorAll('[role=option]')].map((o) => o.getAttribute('data-id'))
const efforts = () => [...host.querySelectorAll('[role=radiogroup][aria-label=Effort] [role=radio]')].map((b) => b.textContent)

test("a Claude model ttyl knows shows ttyld's speed and intelligence", async () => {
  await open('opus')
  expect(meters()).toEqual(['Speed 3 of 5', 'Intelligence 4 of 5'])
})

test('a model only the agent knows shows its meters unrated', async () => {
  await open('claude-opus-4-8')
  expect(options()).toContain('claude-opus-4-8')
  expect(meters()).toEqual(['Speed Not rated', 'Intelligence Not rated'])
})

test('moving the pointer from a rated model to an unrated one keeps the same rows', async () => {
  await open('opus')
  const rows = () => [...host.querySelector('.mp-detail-card')!.children].map((c) => c.className)
  const rated = rows()
  await act(async () => host.querySelector('[data-id="claude-opus-4-8"]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
  expect(meters()).toEqual(['Speed Not rated', 'Intelligence Not rated'])
  expect(rows()).toEqual(rated)
})

/** The card's rows and the controls in them: what sets its height. */
const shape = () =>
  [...host.querySelectorAll('.mp-detail-card > *, .mp-settings > *')].map((c) => `${c.className.replace(' off', '')}:${c.querySelectorAll('button').length}`)

test("the card keeps its shape when ttyld's agents arrive with the picker open and the effort row goes", async () => {
  const { setAgents } = await import('../lib/agents.ts')
  const noop = () => {}
  const render = (agents: AgentView[]) =>
    act(async () =>
      root.render(<ModelPick agents={agents} current="gemini" mate={mate} forNew={false} onOpenChange={noop} onPick={noop} onSettings={noop} returnFocus={noop} />),
    )
  // Before ttyld answers, `gemini` reads as a Claude model, which takes an effort.
  setAgents([])
  await render([])
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
  expect(efforts()).toEqual(['Low', 'Med', 'High', 'XHigh', 'Max'])
  const before = shape()
  setAgents(AGENTS)
  await render(AGENTS)
  // Gemini takes none: the row is no longer offered, and its room stays.
  expect(efforts()).toEqual([])
  expect(shape()).toEqual(before)
})

test('a search that finds nothing keeps the card, with or without a mate', async () => {
  const noop = () => {}
  await act(async () =>
    root.render(<ModelPick agents={AGENTS} current="opus" mate={null} forNew onOpenChange={noop} onPick={noop} onSettings={noop} returnFocus={noop} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
  const before = shape()
  const input = host.querySelector<HTMLInputElement>('.mp-search input')!
  const props = Object.entries(input).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
  await act(async () => props.onChange({ target: { value: 'zzz' }, currentTarget: input }))
  expect(options()).toEqual([])
  expect(shape()).toEqual(before)
})

test('an ACP model opens the list, without meters or effort', async () => {
  await open('gemini/gemini-2.5-pro')
  expect(options()).toEqual(['__ttyl_default__', 'opus', 'claude-opus-4-8', 'gemini', 'gemini/gemini-2.5-pro'])
  expect(meters()).toEqual(['Speed Not rated', 'Intelligence Not rated'])
  expect(efforts()).toEqual([])
})

test('every effort stays, none chosen while the model picks its own', async () => {
  await open('opus')
  expect(efforts()).toEqual(['Low', 'Med', 'High', 'XHigh', 'Max'])
  expect(host.querySelector('[role=radio][aria-checked=true]')).toBeNull()
})

test('Claude, Codex and ACP models list under their own heading', async () => {
  await open('opus')
  expect([...host.querySelectorAll('.mp-group')].map((g) => g.textContent)).toEqual(['CLAUDE', 'ACP'])
  expect(host.querySelector('[role=option][aria-selected=true]')?.getAttribute('data-id')).toBe('opus')
})

test('typing filters the list, and Enter picks the highlighted model', async () => {
  const picked: (string | null)[] = []
  const noop = () => {}
  await act(async () =>
    root.render(<ModelPick agents={AGENTS} current="opus" mate={mate} forNew={false} onOpenChange={noop} onPick={(m) => picked.push(m)} onSettings={noop} returnFocus={noop} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
  const input = host.querySelector<HTMLInputElement>('.mp-search input')!
  const props = Object.entries(input).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
  await act(async () => props.onChange({ target: { value: '2.5-pro' }, currentTarget: input }))
  expect(options()).toEqual(['gemini/gemini-2.5-pro'])
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(picked).toEqual(['gemini/gemini-2.5-pro'])
  expect(host.querySelector('[role=listbox]')).toBeNull()
})

/** Opens the picker on Opus, noting what it picks and whether it hands the keyboard back. */
async function openNoting() {
  const seen = { picked: [] as (string | null)[], refocused: 0 }
  const noop = () => {}
  await act(async () =>
    root.render(
      <ModelPick agents={AGENTS} current="opus" mate={mate} forNew={false} onOpenChange={noop} onPick={(m) => seen.picked.push(m)} onSettings={noop} returnFocus={() => seen.refocused++} />,
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
  return seen
}

test('Enter on an effort or permissions button is left to the button', async () => {
  const seen = await openNoting()
  for (const b of [host.querySelector('[role=radiogroup][aria-label=Effort] [role=radio]')!, host.querySelector('.mp-mode')!]) {
    const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => b.dispatchEvent(key))
    expect(key.defaultPrevented).toBe(false)
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    await act(async () => b.dispatchEvent(down))
    expect(down.defaultPrevented).toBe(false)
  }
  expect(seen.picked).toEqual([])
  expect(host.querySelector('[role=listbox]')).not.toBeNull()
})

test('a click outside closes the picker where it lands; Escape hands the keyboard back', async () => {
  const seen = await openNoting()
  await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(host.querySelector('[role=listbox]')).toBeNull()
  expect(seen.refocused).toBe(0)
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
  await act(async () => host.querySelector('.mp-search input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(host.querySelector('[role=listbox]')).toBeNull()
  expect(seen.refocused).toBe(1)
})

test('with no pick the corner names the model the session reports', async () => {
  const noop = () => {}
  const running = { ...mate, model_running: 'claude-opus-5-5' } as unknown as MateView
  await act(async () =>
    root.render(<ModelPick agents={AGENTS} current={null} mate={running} forNew={false} onOpenChange={noop} onPick={noop} onSettings={noop} returnFocus={noop} />),
  )
  expect(host.querySelector('.mp-name')?.textContent).toBe('Opus 5.5')
})

test('a mate the owner steered shows a lock without a trailing caption, and Unpin hands it back to the Captain', async () => {
  const sent: object[] = []
  const pinned = { ...mate, steer: { by: 'owner', at: 1, pinned: true } } as MateView
  const noop = () => {}
  await act(async () => root.render(<ModelPick agents={AGENTS} current="opus" mate={pinned} forNew={false} onOpenChange={noop} onPick={noop} onSettings={(p) => void sent.push(p)} returnFocus={noop} />))
  const chip = host.querySelector('.mp-chip')!
  expect(chip.querySelector('.mp-lock')).not.toBeNull()
  expect(chip.textContent).not.toContain('pinned by you')
  expect(chip.lastElementChild?.matches('.mp-name, .mp-detail')).toBe(true)
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
  await act(async () => host.querySelector<HTMLButtonElement>('.mp-unpin')!.click())
  expect(sent).toEqual([{ pinned: false }])
})

test('a mate the Captain changed carries a Captain tag until the owner steers it', async () => {
  const noop = () => {}
  const steered = { ...mate, steer: { by: 'captain', at: 1, pinned: false } } as MateView
  await act(async () => root.render(<ModelPick agents={AGENTS} current="opus" mate={steered} forNew={false} onOpenChange={noop} onPick={noop} onSettings={noop} returnFocus={noop} />))
  expect(host.querySelector('.mp-chip .mp-captain-tag')?.textContent).toBe('Captain')
  expect(host.querySelector('.mp-chip .mp-lock')).toBeNull()
})

// The account-scoped catalog in the picker: a model the login turned down, a
// model it no longer lists, and a list ttyl couldn't read this time.

const WITH_CATALOG = (over: Partial<import('../lib/agents.ts').AgentCatalogView>): AgentView[] =>
  AGENTS.map((a) => (a.id === 'claude' ? { ...a, catalog: { revision: 4, status: 'fresh', source: 'claude_initialize', account_known: true, unavailable_models: [], ...over } } : a))

/** Renders the picker open, on `agents`. */
async function openOn(agents: AgentView[], current: string | null, onPick: (m: string | null) => void = () => {}) {
  const noop = () => {}
  await act(async () => root.render(<ModelPick agents={agents} current={current} mate={mate} forNew={false} onOpenChange={noop} onPick={onPick} onSettings={noop} returnFocus={noop} />))
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
}

test('a denied model keeps its row and its check, and nothing picks it', async () => {
  const picked: (string | null)[] = []
  const agents = WITH_CATALOG({ unavailable_models: ['opus'] })
  await openOn(agents, 'opus', (m) => picked.push(m))
  const row = host.querySelector<HTMLElement>('[data-id="opus"]')!
  // Still there, still the chosen one: ttyl never switches the model itself.
  expect(row.getAttribute('aria-selected')).toBe('true')
  expect(row.getAttribute('aria-disabled')).toBe('true')
  expect(row.className).toContain('held')
  await act(async () => row.click())
  expect(picked).toEqual([])
  // And the panel says why, with the model named.
  expect(host.querySelector('.mp-held')?.textContent).toContain('Opus 5.5')
  expect(host.querySelector('.mp-held')?.textContent).toContain('denied')
  // An eligible model is still one click away.
  await act(async () => host.querySelector<HTMLElement>('[data-id="claude-opus-4-8"]')!.click())
  expect(picked).toEqual(['claude-opus-4-8'])
})

test('a signed-out provider holds its rows, the other agents stay pickable', async () => {
  const picked: (string | null)[] = []
  await openOn(WITH_CATALOG({ status: 'disconnected' }), 'opus', (m) => picked.push(m))
  expect(host.querySelector('[data-id="__ttyl_default__"]')!.className).toContain('held')
  expect(host.querySelector('[data-id="gemini"]')!.className).not.toContain('held')
  expect(host.querySelector('.mp-held')?.textContent).toContain('Reconnect')
  await act(async () => host.querySelector<HTMLElement>('[data-id="gemini"]')!.click())
  expect(picked).toEqual(['gemini'])
})

test("a model this login no longer lists stays, marked unverified, and still sends", async () => {
  const picked: (string | null)[] = []
  await openOn(WITH_CATALOG({}), 'claude-opus-9-9', (m) => picked.push(m))
  const row = host.querySelector<HTMLElement>('[data-id="claude-opus-9-9"]')!
  expect(row.className).not.toContain('held')
  expect(row.textContent).toContain('unverified')
  await act(async () => host.querySelector<HTMLElement>('[data-id="opus"]')!.click())
  expect(picked).toEqual(['opus'])
})

test("a list ttyl couldn't read this time says when the last one was", async () => {
  await openOn(WITH_CATALOG({ status: 'stale', last_success_at: Date.UTC(2026, 0, 2, 3, 4) }), 'opus')
  expect([...host.querySelectorAll('.mp-empty')].map((e) => e.textContent).join(' ')).toContain('Claude Code')
})

test('a row that leaves the list while the picker is open hands the highlight on', async () => {
  const agents = WITH_CATALOG({})
  await openOn(agents, 'opus')
  // Highlight the third Claude row, then let that model go from the list.
  await act(async () => host.querySelector('[data-id="claude-opus-4-8"]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
  expect(host.querySelector('.mp-row.active')?.getAttribute('data-id')).toBe('claude-opus-4-8')
  const fewer = agents.map((a) => (a.id === 'claude' ? { ...a, models: a.models.filter((m) => m.id !== 'claude-opus-4-8') } : a))
  const noop = () => {}
  await act(async () => root.render(<ModelPick agents={fewer} current="opus" mate={mate} forNew={false} onOpenChange={noop} onPick={noop} onSettings={noop} returnFocus={noop} />))
  // Its neighbour takes it, not the top of the list.
  expect(host.querySelector('.mp-row.active')?.getAttribute('data-id')).toBe('gemini')
})

// The Captain's picker: its no-pick row is Auto, which can land on any agent,
// so one provider's hold is none of Auto's business.

/** The Captain's picker: `defaultName` names the no-pick row, `auto` says what it runs now. */
async function openCaptain(agents: AgentView[], auto: string | null, onPick: (m: string | null) => void = () => {}) {
  const noop = () => {}
  await act(async () =>
    root.render(<ModelPick defaultName="Fast model · Auto" auto={auto} agents={agents} current={null} mate={null} forNew={false} onOpenChange={noop} onPick={onPick} onSettings={noop} returnFocus={noop} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click())
}

test("a signed-out Claude doesn't hold the Captain's Auto, and Auto stays pickable", async () => {
  const picked: (string | null)[] = []
  // Auto is on Gemini here, so Claude's login says nothing about it.
  await openCaptain(WITH_CATALOG({ status: 'disconnected' }), 'gemini', (m) => picked.push(m))
  const row = host.querySelector<HTMLElement>('[data-id="__ttyl_default__"]')!
  expect(row.className).not.toContain('held')
  expect(host.querySelector('.mp-held')).toBeNull()
  expect(host.querySelector('.mp-chip')!.className).not.toContain('held')
  // Claude's own models are held all the same.
  expect(host.querySelector('[data-id="opus"]')!.className).toContain('held')
  // Auto is already the pick, so clicking it sends nothing; it closes the
  // panel, which a refused row never does.
  await act(async () => row.click())
  expect(picked).toEqual([])
  expect(host.querySelector('.mp-panel')).toBeNull()
})

test('Auto is held only when the model it picks now is', async () => {
  const picked: (string | null)[] = []
  await openCaptain(WITH_CATALOG({ unavailable_models: ['opus'] }), 'opus', (m) => picked.push(m))
  expect(host.querySelector('[data-id="__ttyl_default__"]')!.className).toContain('held')
  expect(host.querySelector('.mp-held')?.textContent).toContain('denied')
  await act(async () => host.querySelector<HTMLElement>('[data-id="__ttyl_default__"]')!.click())
  expect(picked).toEqual([])
  // Refused, so the panel stays open with the reason on it.
  expect(host.querySelector('.mp-panel')).not.toBeNull()
})

test('an Auto with no model named yet is never held', async () => {
  await openCaptain(WITH_CATALOG({ status: 'disconnected' }), null)
  expect(host.querySelector('[data-id="__ttyl_default__"]')!.className).not.toContain('held')
  expect(host.querySelector('.mp-held')).toBeNull()
})

test('a mate picker still reads the no-pick row as its agent, which a hold reaches', async () => {
  // Not the Captain: `Default` is Claude on the profile's model, so a signed-out Claude holds it.
  await openOn(WITH_CATALOG({ status: 'disconnected' }), null)
  expect(host.querySelector('[data-id="__ttyl_default__"]')!.className).toContain('held')
})

test('clearing a login ttyl can no longer vouch for re-renders what reads the store', async () => {
  const { catalogSync, setAgents, useAgents, resetAgentsForTests } = await import('../lib/agents.ts')
  function Probe() {
    return <span id="probe">{useAgents().map((a) => a.id).join(',')}</span>
  }
  resetAgentsForTests()
  let drop: (up: boolean) => void = () => {}
  const stop = catalogSync({
    api: <T,>() => new Promise<T>(() => {}),
    onEvent: () => () => {},
    onConnection: (cb) => ((drop = cb), () => {}),
  })
  await act(async () => root.render(<Probe />))
  await act(async () => setAgents(AGENTS))
  expect(host.querySelector('#probe')!.textContent).toBe('claude,gemini')
  // The socket drops and the read that follows hangs: the picker must empty
  // on its own, not wait for a list that may never come.
  await act(async () => drop(false))
  expect(host.querySelector('#probe')!.textContent).toBe('')
  stop()
  await act(async () => setAgents(AGENTS))
})
