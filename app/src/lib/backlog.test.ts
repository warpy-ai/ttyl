import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { backlogActions, mergeBacklog, pickUp, pickupActions, useBacklog, useBacklogCounts } from './backlog.ts'
import { setAgents } from './agents.ts'
import { DEMO_AGENTS } from './demo-agents.ts'
import { matchPalette, paletteActions, type PaletteHooks } from './palette.ts'
import { projectRoster } from './project.ts'
import type { MateView, SessionView, StreamEvent } from './types.ts'

const NOW = 1_764_000_000_000
const DAY = 86_400_000

const session = (id: string, state: SessionView['state'], agent: string, ago: number, extra: Partial<SessionView> = {}): SessionView => ({
  id,
  title: `title ${id}`,
  state,
  agent,
  mate_id: state === 'backlog' ? null : 'c_1',
  run_id: null,
  updated_at: NOW - ago,
  last_message: null,
  workspace: 1,
  ...(state === 'backlog' ? { imported: { agent, folder: '/src/shop', last_active: NOW - ago, gone: false } } : {}),
  ...extra,
})

const mate = (number: number, name: string, extra: Partial<MateView> = {}) =>
  ({ id: `c_${number}`, number, name, status: 'waiting', workspace: 1, ...extra }) as unknown as MateView

beforeEach(() => setAgents(DEMO_AGENTS))

describe('pick up from the backlog (docs/PROJECTS-PHASE-5.md, 5.4)', () => {
  test('⌘K offers it only when the project has a backlog', () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, { get: (_t, key) => () => calls.push(String(key)) })
    const build = (backlog?: number) => paletteActions({ mates: [mate(1, 'eng')], workspaces: [1], active: 1, commands: [], backlog }, hooks)
    expect(build().some((a) => a.id === 'pickup')).toBe(false)
    expect(build(0).some((a) => a.id === 'pickup')).toBe(false)
    const entry = matchPalette(build(3), 'backlog')[0]!
    expect([entry.label, entry.hint]).toEqual(['Pick up from the backlog…', 'sessions other agents ran here: 3'])
    entry.run()
    expect(calls).toEqual(['pickUp'])
  })

  test('the list holds only the backlog, newest first, with agent and age, typed to filter', () => {
    const picked: string[] = []
    const list = [
      session('old', 'backlog', 'claude', 9 * DAY),
      session('mine', 'active', 'claude', 0),
      session('new', 'backlog', 'codex', 2 * DAY),
      session('gem', 'backlog', 'gemini', 5 * DAY),
    ]
    const actions = backlogActions(list, NOW, (s) => picked.push(s.id))
    expect(actions.map((a) => [a.label, a.hint])).toEqual([
      ['title new', 'Codex · 2d'],
      ['title gem', 'Gemini CLI · 5d'],
      ['title old', 'Claude Code · 9d'],
    ])
    const found = matchPalette(actions, 'gemini')
    expect(found.map((a) => a.id)).toEqual(['backlog:gem'])
    found[0]!.run()
    expect(picked).toEqual(['gem'])
  })

  test("a session leaves the list once a mate has it, and another project's never joins", () => {
    const one = session('a', 'backlog', 'codex', DAY)
    let list = mergeBacklog([], one, 1)
    list = mergeBacklog(list, session('b', 'backlog', 'claude', 0), 1)
    expect(list.map((s) => s.id)).toEqual(['b', 'a'])
    expect(mergeBacklog(list, session('c', 'backlog', 'codex', 0, { workspace: 2 }), 1)).toBe(list)
    list = mergeBacklog(list, { ...one, state: 'waiting', mate_id: 'c_2' }, 1)
    expect(list.map((s) => s.id)).toEqual(['b'])
  })

  test("the roster picker lists the project's mates by their ⌘ key or name, and sends the pickup", async () => {
    const s = session('se_1', 'backlog', 'codex', DAY)
    const mates = [mate(3, 'review'), mate(1, 'eng'), mate(2, 'away', { workspace: 2 }), mate(4, 'helper', { parent: 'c_1' })]
    const sent: [string, string, unknown][] = []
    const bridge = {
      api: async <T,>(method: string, path: string, body?: unknown) => (sent.push([method, path, body]), { ...s, mate_id: 'c_3' } as T),
    }
    // The roster's own keys: #3 is on 2, as ⌘2 reaches it (lib/project.ts).
    const actions = pickupActions(projectRoster(1, null, mates), (x, c) => void pickUp(bridge, x, c), s)
    expect(actions.map((a) => [a.label, a.keys])).toEqual([
      ['#1 eng', '1'],
      ['#3 review', '2'],
    ])
    actions.find((a) => a.keys === '2')!.run()
    await Promise.resolve()
    expect(sent).toEqual([['POST', '/v1/sessions/se_1/pickup', { mate_id: 'c_3' }]])
  })
})

describe('the backlog list ⌘K reads', () => {
  beforeAll(() => GlobalRegistrator.register())
  afterAll(() => GlobalRegistrator.unregister())

  test('a session the stream moved while the list was on its way stays as the stream said', async () => {
    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    let tell: (ev: StreamEvent) => void = () => {}
    let answer: (list: SessionView[]) => void = () => {}
    const bridge = {
      api: <T,>() => new Promise<T>((done) => (answer = done as (list: SessionView[]) => void)),
      onEvent: (f: (ev: StreamEvent) => void) => ((tell = f), () => {}),
    }
    let shown: SessionView[] = []
    function Probe() {
      shown = useBacklog(bridge, 1)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Probe)))

    const taken = session('taken', 'backlog', 'codex', DAY)
    const added = session('added', 'backlog', 'claude', 0)
    // eng picks one up and an import adds another before the list comes back without the new one.
    await act(async () => tell({ type: 'session', session: { ...taken, state: 'waiting', mate_id: 'c_1' } }))
    await act(async () => tell({ type: 'session', session: added }))
    await act(async () => answer([taken, session('old', 'backlog', 'gemini', 2 * DAY)]))
    expect(shown.map((s) => s.id)).toEqual(['added', 'old'])
    await act(async () => root.unmount())
  })

  test("a tab's backlog count keeps what the stream said while the list was on its way, and holds still when nothing moved", async () => {
    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    let tell: (ev: StreamEvent) => void = () => {}
    let answer: (list: SessionView[]) => void = () => {}
    const bridge = {
      api: <T,>() => new Promise<T>((done) => (answer = done as (list: SessionView[]) => void)),
      onEvent: (f: (ev: StreamEvent) => void) => ((tell = f), () => {}),
    }
    let counts: ReadonlyMap<number, number> = new Map()
    function Probe() {
      counts = useBacklogCounts(bridge, [1])
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Probe)))

    const taken = session('taken', 'backlog', 'codex', DAY)
    await act(async () => tell({ type: 'session', session: { ...taken, state: 'waiting', mate_id: 'c_1' } }))
    await act(async () => tell({ type: 'session', session: session('added', 'backlog', 'claude', 0) }))
    await act(async () => tell({ type: 'session', session: session('also', 'backlog', 'codex', 0) }))
    // The list comes back from before all three: it still has the taken one and lacks the new ones.
    await act(async () => answer([taken, session('old', 'backlog', 'gemini', 2 * DAY)]))
    expect(counts.get(1)).toBe(3)

    // A backlog session that only changed, and another project's, leave the count as it was.
    const before = counts
    await act(async () => tell({ type: 'session', session: session('old', 'backlog', 'gemini', 0) }))
    await act(async () => tell({ type: 'session', session: session('far', 'backlog', 'codex', 0, { workspace: 2 }) }))
    expect(counts).toBe(before)
    await act(async () => root.unmount())
  })
})
