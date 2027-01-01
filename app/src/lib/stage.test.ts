import { beforeEach, describe, expect, test } from 'bun:test'
import type { Shell } from './bridge.ts'
import { createStage, settingsPage } from './stage.ts'
import type { ArtifactRef, MateView } from './types.ts'

const mate = (id: string, workspace: number, parent?: string) => ({ id, workspace, parent }) as MateView
const shell = { windowShows() {}, openSettings: async () => false } as unknown as Shell
const plan: ArtifactRef = { id: 'a1', title: 'Plan', kind: 'doc', version: 3 }

// The stage saves its boxes to localStorage; in a full run another file's DOM provides one, so start each test empty.
beforeEach(() => globalThis.localStorage?.clear())

describe("Manage's Artifacts opens one beside its mate's chat", () => {
  test('a box that is not listening yet gets it once it does, in its workspace, with the sheet gone', async () => {
    const stage = createStage(shell, () => [mate('m1', 2)], { kind: 'settings', tab: 'artifacts', workspace: 1 })
    await stage.bridge.openArtifact('m1', plan)
    expect(stage.get()).toMatchObject({ sheet: null, workspace: 2, focused: 'm1' })
    expect(stage.get().open.has('m1')).toBe(true)

    const got: ArtifactRef[] = []
    stage.bridge.onOpenArtifact('m1', (a) => got.push(a))
    stage.bridge.onOpenArtifact('m1', (a) => got.push(a))
    expect(got).toEqual([plan])
  })

  test("a listening box gets it at once; a helper's opens in its parent's box", async () => {
    const stage = createStage(shell, () => [mate('m1', 1), mate('h1', 1, 'm1')])
    const got: ArtifactRef[] = []
    const off = stage.bridge.onOpenArtifact('m1', (a) => got.push(a))
    await stage.bridge.openArtifact('h1', plan)
    expect(got).toEqual([plan])
    off()
    await stage.bridge.openArtifact('m1', { ...plan, version: 4 })
    expect(got).toEqual([plan])
  })
})

describe('a mate in several rosters (docs/PROJECTS-PHASE-3.md, 3.4)', () => {
  const research = { id: 'm1', workspace: 1, global: true, invited: [2] } as MateView

  test('opening a global mate invited where you are keeps you there; elsewhere it takes you home', async () => {
    const stage = createStage(shell, () => [research])
    stage.setWorkspace(2)
    await stage.bridge.openBox('m1')
    expect(stage.get().workspace).toBe(2)
    stage.setWorkspace(3)
    await stage.bridge.openBox('m1')
    expect(stage.get().workspace).toBe(1)
  })

  test('its journal opens in its box, once, whether or not the box listens yet', async () => {
    const stage = createStage(shell, () => [research], { kind: 'settings', tab: 'workspaces', workspace: 1 })
    await stage.bridge.openJournal('m1')
    expect(stage.get()).toMatchObject({ sheet: null, focused: 'm1' })
    let opened = 0
    const off = stage.bridge.onOpenJournal('m1', () => opened++)
    expect(opened).toBe(1)
    await stage.bridge.openJournal('m1')
    expect(opened).toBe(2)
    off()
    // A box that closed doesn't hear it; the next one to listen does.
    await stage.bridge.openJournal('m1')
    expect(opened).toBe(2)
    stage.bridge.onOpenJournal('m1', () => opened++)
    expect(opened).toBe(3)
  })
})

describe("⌘K's “Switch {name}'s session…” (docs/PROJECTS-PHASE-6.md, 6.4)", () => {
  test('a box that is not open yet opens with its switcher, once it listens', async () => {
    const stage = createStage(shell, () => [mate('m1', 2)])
    await stage.bridge.askSessions('m1')
    expect(stage.get()).toMatchObject({ workspace: 2, focused: 'm1' })
    let opened = 0
    const off = stage.bridge.onAskSessions('m1', () => opened++)
    expect(opened).toBe(1)
    // Again, with the box listening: at once.
    await stage.bridge.askSessions('m1')
    expect(opened).toBe(2)
    off()
    // Another mate's ask isn't this box's.
    stage.bridge.onAskSessions('m1', () => opened++)
    await stage.bridge.askSessions('m2')
    expect(opened).toBe(2)
  })
})

describe("⌘K's “Archive {name}…” and “Set {name}'s role…” on a box that isn't open", () => {
  for (const [what, ask, on] of [
    ['archive', 'askArchive', 'onAskArchive'],
    ['role', 'askRole', 'onAskRole'],
  ] as const)
    test(`${what}: the box opens out from under a sheet and hears the ask once it listens`, async () => {
      const stage = createStage(shell, () => [mate('m1', 2)], { kind: 'settings', tab: 'workspaces', workspace: 1 })
      await stage.bridge[ask]('m1')
      expect(stage.get()).toMatchObject({ sheet: null, workspace: 2, focused: 'm1' })
      let asked = 0
      const off = stage.bridge[on]('m1', () => asked++)
      expect(asked).toBe(1)
      await stage.bridge[ask]('m1')
      expect(asked).toBe(2)
      off()
      stage.bridge[on]('m1', () => asked++)
      await stage.bridge[ask]('m2')
      expect(asked).toBe(2)
    })
})

test("⌘K's “Crew” on a box that isn't open: the box opens and hears the view once it listens", async () => {
  const stage = createStage(shell, () => [mate('m1', 2)], { kind: 'settings', tab: 'workspaces', workspace: 1 })
  await stage.bridge.askCrew('m1', 'graph')
  expect(stage.get()).toMatchObject({ sheet: null, workspace: 2, focused: 'm1' })
  const seen: string[] = []
  const off = stage.bridge.onAskCrew('m1', (v) => seen.push(v))
  expect(seen).toEqual(['graph'])
  await stage.bridge.askCrew('m1', 'feed')
  await stage.bridge.askCrew('m2', 'lanes')
  expect(seen).toEqual(['graph', 'feed'])
  off()
})

describe('clicking a workspace brings back the boxes you kept open there', () => {
  test('the first visit opens its mates; after that, only what was open when you left', async () => {
    const all = [mate('a1', 1), mate('a2', 1), mate('b1', 2), mate('b2', 2), mate('b3', 2)]
    const stage = createStage(shell, () => all)
    const roster = (n: number) => all.filter((m) => m.workspace === n).map((m) => m.id)
    await stage.bridge.openBox('a1')
    await stage.bridge.showWorkspace(2, roster(2))
    expect(stage.get().workspace).toBe(2)
    expect([...stage.get().open.keys()]).toEqual(['b1', 'b2', 'b3'])
    await stage.bridge.hideBox('b2')
    await stage.bridge.showWorkspace(1, roster(1))
    expect([...stage.get().open.keys()]).toEqual(['a1'])
    await stage.bridge.showWorkspace(2, roster(2))
    expect([...stage.get().open.keys()]).toEqual(['b1', 'b3'])
    expect(stage.get().focused).toBe('b3')
  })

  test('a mate that left the workspace does not come back with it', async () => {
    const all = [mate('a1', 1), mate('b1', 2), mate('b2', 2)]
    const stage = createStage(shell, () => all)
    await stage.bridge.showWorkspace(2, ['b1', 'b2'])
    await stage.bridge.showWorkspace(1, ['a1'])
    await stage.bridge.showWorkspace(2, ['b1'])
    expect([...stage.get().open.keys()]).toEqual(['b1'])
  })

  test('a tab click after the workspace changed elsewhere still brings its boxes', async () => {
    const all = [mate('a1', 1), mate('b1', 2), mate('b2', 2)]
    const stage = createStage(shell, () => all)
    await stage.bridge.openBox('a1')
    // Moving a mate switches the workspace without touching the boxes.
    stage.bridge.setWorkspace(2)
    await stage.bridge.showWorkspace(2, ['b1', 'b2'])
    expect([...stage.get().open.keys()]).toEqual(['b1', 'b2'])
    await stage.bridge.showWorkspace(1, ['a1'])
    expect([...stage.get().open.keys()]).toEqual(['a1'])
  })
})

describe('a fresh merge card (#753)', () => {
  test('never opens the stand-up on its own; the menu and the pill do, as a dialog', () => {
    const stage = createStage(shell, () => [mate('ws1', 1), mate('ws7', 7), mate('h7', 7, 'ws7')])
    stage.setWorkspace(7)
    stage.show({ kind: 'merge', mate_id: 'ws1' })
    stage.show({ kind: 'merge', mate_id: 'h7' })
    expect(stage.get().huddle).toBe(false)
    stage.show({ kind: 'huddle' })
    expect(stage.get()).toMatchObject({ huddle: true, standup: true })
    void stage.bridge.hideHuddle()
    expect(stage.get()).toMatchObject({ huddle: false, standup: false })
  })
})

describe('the router panel (Mod+0, #663)', () => {
  test('open at first (#868); closing it sticks per workspace, Mod+0 reopens it and asks for the caret once', () => {
    const stage = createStage(shell, () => [])
    expect(stage.get()).toMatchObject({ routerClosed: [], routerFocus: false })
    stage.bridge.showRouter()
    expect(stage.get()).toMatchObject({ routerClosed: [], routerFocus: true })
    stage.bridge.routerFocused()
    expect(stage.get().routerFocus).toBe(false)
    stage.bridge.routerFocused()
    expect(stage.get().routerFocus).toBe(false)
  })

  test('open or closed per workspace, and kept across launches', async () => {
    const real = globalThis.localStorage
    const mem = new Map<string, string>()
    const doc = (globalThis as { document?: unknown }).document
    if (!doc) Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => null, querySelectorAll: () => [] } })
    if (!real) Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k), clear: () => mem.clear() } })
    const stage = createStage(shell, () => [])
    stage.bridge.hideRouter()
    await stage.setWorkspace(2)
    expect(stage.get().routerClosed).toEqual([1])
    stage.bridge.hideRouter()
    expect(stage.get().routerClosed).toEqual([1, 2])
    stage.bridge.showRouter()
    expect(stage.get().routerClosed).toEqual([1])
    try {
      expect(createStage(shell, () => []).get().routerClosed).toEqual([1])
    } finally {
      if (!real) delete (globalThis as { localStorage?: unknown }).localStorage
      if (!doc) delete (globalThis as { document?: unknown }).document
    }
  })
})

describe('the Inbox column (Mod+B, ⌘K “Inbox column”)', () => {
  test('starts closed; each toggle opens or closes it, and the window hears it', async () => {
    const stage = createStage(shell, () => [])
    const seen: boolean[] = []
    stage.on((s) => seen.push(s.inboxColumn))
    expect(stage.get().inboxColumn).toBe(false)
    await stage.bridge.toggleInboxColumn()
    expect(stage.get().inboxColumn).toBe(true)
    await stage.bridge.toggleInboxColumn()
    expect(seen).toEqual([true, false])
    expect(createStage(shell, () => []).get().inboxColumn).toBe(false)
  })
})

describe("⌘K's panel views (“Show terminal”, “New terminal”…)", () => {
  test('the box hears the view it was asked for, once it listens, out from under a sheet', async () => {
    const stage = createStage(shell, () => [mate('m1', 2), mate('h1', 2, 'm1')], { kind: 'settings', tab: 'workspaces', workspace: 1 })
    await stage.bridge.askView('m1', 'terminal')
    expect(stage.get()).toMatchObject({ sheet: null, workspace: 2, focused: 'm1' })
    const got: string[] = []
    const off = stage.bridge.onAskView('m1', (v) => got.push(v))
    expect(got).toEqual(['terminal'])
    // A helper's ask goes to its parent's box.
    await stage.bridge.askView('h1', 'new-terminal')
    expect(got).toEqual(['terminal', 'new-terminal'])
    off()
    await stage.bridge.askView('m2', 'stream')
    expect(got).toEqual(['terminal', 'new-terminal'])
  })

  test('/view keeps the keyboard where it is: the box shows the view without taking focus', async () => {
    const stage = createStage(shell, () => [mate('m1', 1), mate('m2', 1)])
    await stage.bridge.openBox('m2')
    const got: [string, boolean][] = []
    stage.bridge.onAskView('m1', (v, keep) => got.push([v, keep]))
    await stage.bridge.askView('m1', 'terminal', { keep: true })
    expect(got).toEqual([['terminal', true]])
    expect(stage.get().focused).toBe('m2')
    expect(stage.get().open.has('m1')).toBe(true)
    await stage.bridge.askView('m1', 'stream')
    expect(got).toEqual([['terminal', true], ['stream', false]])
    expect(stage.get().focused).toBe('m1')
  })

  test('after /view on the focused box, Mod+J still asks that box for the keyboard', async () => {
    const stage = createStage(shell, () => [mate('m1', 1)])
    await stage.bridge.openBox('m1')
    const asks = stage.get().focusAsks
    await stage.bridge.askView('m1', 'terminal', { keep: true })
    expect(stage.get().focusAsks).toBe(asks)
    await stage.bridge.openBox('m1', { focus: true })
    expect(stage.get()).toMatchObject({ focused: 'm1', focusAsks: asks + 1 })
  })
})

describe('settings open on General', () => {
  test('from the gear and from the menu bar, each time they open', async () => {
    const stage = createStage(shell, () => [], null)
    await stage.bridge.showManage()
    expect(stage.get().sheet).toEqual({ kind: 'settings', tab: 'general', workspace: 1 })
    await stage.bridge.showManage('look')
    await stage.bridge.showOnboarding()
    await stage.bridge.showManage()
    expect(stage.get().sheet).toMatchObject({ kind: 'settings', tab: 'general' })
  })

  test('in the app, in the settings window, with no sheet over the sessions', async () => {
    const asked: unknown[] = []
    const app = { windowShows() {}, openSettings: async (a: unknown) => (asked.push(a), true) } as unknown as Shell
    const stage = createStage(app, () => [], null)
    await stage.bridge.showManage('voice')
    await stage.bridge.showManage('workspaces', 3, { mate: 'reviewer' })
    await stage.bridge.showManage('workspaces', 2, undefined, 'crew')
    expect(asked).toEqual([
      { tab: 'voice', workspace: 1 },
      { tab: 'workspaces', workspace: 3, schedule: { mate: 'reviewer' } },
      { tab: 'crew-map:2', workspace: 2 },
    ])
    // The settings window reads the page back as the workspace's Crew map tab.
    expect(settingsPage('crew-map:2')).toEqual({ tab: 'workspaces', workspace: 2, section: 'crew' })
    expect(settingsPage('crew-map:x')).toEqual({ tab: 'routines' })
    expect(stage.get().sheet).toBeNull()
  })
})

describe('@call', () => {
  test('the call shows in place of the boxes, which stay open behind it for Leave', async () => {
    const stage = createStage(shell, () => [mate('m1', 1)])
    await stage.bridge.openBox('m1')
    expect(stage.get().call).toBe(null)
    await stage.bridge.showCall()
    expect(stage.get().call).toBe('call')
    await stage.bridge.hideCall()
    expect(stage.get()).toMatchObject({ call: null, focused: 'm1' })
    expect(stage.get().open.has('m1')).toBe(true)
  })

  test("Crew's full view (C2) covers the boxes, opens a run's detail, and ends as the call does", async () => {
    const shown: string[][] = []
    const stage = createStage({ windowShows: (ids: string[]) => shown.push(ids) } as unknown as Shell, () => [mate('m1', 1), mate('m2', 1), mate('m3', 2)])
    await stage.bridge.openBox('m1')
    await stage.bridge.showCrew()
    expect(stage.get().crew).toEqual({ run: null, tab: null })
    expect(shown.at(-1)).toEqual([])
    await stage.bridge.showCrew('LIN-42')
    expect(stage.get().crew).toEqual({ run: 'LIN-42', tab: 'graph' })
    await stage.bridge.showCrew(null, 'threads')
    expect(stage.get().crew).toEqual({ run: null, tab: 'threads' })
    await stage.bridge.showCrew()
    expect(stage.get().crew).toEqual({ run: null, tab: 'threads' })
    // A call takes its place, and the full view ends a call.
    await stage.bridge.showCall()
    expect(stage.get()).toMatchObject({ call: 'call', crew: null })
    await stage.bridge.showCrew()
    expect(stage.get()).toMatchObject({ call: null, crew: { run: null } })
    await stage.bridge.hideCrew()
    expect(stage.get().crew).toBe(null)
    expect(shown.at(-1)).toEqual(['m1'])
    const ends = async (what: () => unknown) => {
      await stage.bridge.showCrew()
      await what()
      return stage.get().crew === null
    }
    expect(await ends(() => stage.bridge.openBox('m2', { focus: false }))).toBe(false)
    expect(await ends(() => stage.bridge.openBox('m1', { focus: true }))).toBe(true)
    expect(await ends(() => stage.bridge.toggleExpand('m1'))).toBe(true)
    expect(await ends(() => stage.bridge.openBox('m3', { focus: false }))).toBe(true)
    expect(await ends(() => stage.setWorkspace(1))).toBe(true)
  })

  test('the call covers the boxes, so the shell hears none show while it is on', async () => {
    const shown: string[][] = []
    const stage = createStage({ windowShows: (ids: string[]) => shown.push(ids) } as unknown as Shell, () => [mate('m1', 1), mate('m2', 1)])
    await stage.bridge.openBox('m1')
    await stage.bridge.showCall()
    expect(shown.at(-1)).toEqual([])
    // A reply routed to a mate opens its box behind the call.
    await stage.bridge.openBox('m2', { focus: false })
    expect(stage.get().call).toBe('call')
    expect(shown.at(-1)).toEqual([])
    await stage.bridge.hideCall()
    expect(shown.at(-1)).toEqual(['m1', 'm2'])
  })

  test('another workspace, or a box you ask to see, ends the call', async () => {
    const stage = createStage(shell, () => [mate('m1', 1), mate('m2', 1), mate('m3', 2)])
    await stage.bridge.openBox('m1')
    await stage.bridge.openBox('m2')
    const ends = async (what: () => unknown) => {
      await stage.bridge.showCall()
      await what()
      return stage.get().call === null
    }
    expect(await ends(() => stage.bridge.openBox('m1', { focus: true }))).toBe(true)
    expect(await ends(() => stage.bridge.cycleBoxes())).toBe(true)
    expect(await ends(() => stage.bridge.toggleFocus('m1'))).toBe(true)
    expect(await ends(() => stage.bridge.toggleExpand('m1'))).toBe(true)
    expect(await ends(() => stage.bridge.openBox('m3', { focus: false }))).toBe(true)
    expect(stage.get().workspace).toBe(2)
    expect(await ends(() => stage.setWorkspace(1))).toBe(true)
    expect(await ends(() => stage.bridge.showWorkspace(2, ['m3']))).toBe(true)
  })
})

describe('"New routine…" opens the workspace\'s routine form', () => {
  test('the sheet carries the mate, fresh each time, and only with a workspace', async () => {
    const stage = createStage(shell, () => [], null)
    await stage.bridge.showManage('workspaces', 2, { mate: 'reviewer' })
    const first = stage.get().sheet
    expect(first).toMatchObject({ kind: 'settings', tab: 'workspaces', workspace: 2, schedule: { mate: 'reviewer' } })
    await new Promise((r) => setTimeout(r, 2))
    await stage.bridge.showManage('workspaces', 2, { mate: 'reviewer' })
    const again = stage.get().sheet
    expect(again?.kind === 'settings' && first?.kind === 'settings' && again.schedule!.at > first.schedule!.at).toBe(true)
    await stage.bridge.showManage('routines')
    expect(stage.get().sheet).toEqual({ kind: 'settings', tab: 'routines', workspace: 2 })
  })

  test("a workspace's menu opens the form with no mate", async () => {
    const stage = createStage(shell, () => [], null)
    await stage.bridge.showManage('workspaces', 3, {})
    const sheet = stage.get().sheet
    expect(sheet).toMatchObject({ kind: 'settings', tab: 'workspaces', workspace: 3 })
    expect(sheet?.kind === 'settings' && sheet.schedule && !('mate' in sheet.schedule) && sheet.schedule.at > 0).toBe(true)
  })

  test("the Crew tab's link opens the workspace's Crew map tab", async () => {
    const stage = createStage(shell, () => [], null)
    await stage.bridge.showManage('workspaces', 3, undefined, 'crew')
    const sheet = stage.get().sheet
    expect(sheet).toMatchObject({ kind: 'settings', tab: 'workspaces', workspace: 3, section: { name: 'crew' } })
  })
})

describe('pre-warming a sleeping mate when its box opens', () => {
  test('calls POST /v1/mates/{id}/wake for an asleep mate and skips awake ones', async () => {
    const calls: string[] = []
    const spy = {
      ...shell,
      api: async (method: string, path: string) => {
        calls.push(`${method} ${path}`)
        return undefined as never
      },
    } as Shell
    const asleep = { ...mate('m1', 1), asleep: true }
    const awake = { ...mate('m2', 1), asleep: false }
    const stage = createStage(spy, () => [asleep, awake])
    await stage.bridge.openBox('m1')
    await stage.bridge.openBox('m2')
    expect(calls).toEqual(['POST /v1/mates/m1/wake'])
  })
})

describe('Router only (R2, #668): the box you ask to see is a peek, and only it shows', () => {
  test('a focusing openBox peeks; a quiet one stays hidden; Esc, Mod+0, a box closing or another workspace end the peek', async () => {
    const shown: string[][] = []
    const stage = createStage({ windowShows: (ids: string[]) => shown.push(ids) } as unknown as Shell, () => [mate('m1', 1), mate('m2', 1), mate('b1', 2)])
    await stage.bridge.openBox('m1', { focus: false })
    expect(shown.at(-1)).toEqual(['m1'])
    stage.bridge.setRouterOnly([1])
    expect(shown.at(-1)).toEqual([])
    // Mod+1–9, the inbox, a notification: all openBox with focus.
    await stage.bridge.openBox('m2', { focus: true })
    expect(stage.get().peek).toBe('m2')
    expect(shown.at(-1)).toEqual(['m2'])
    await stage.bridge.openBox('m1', { focus: false })
    expect(stage.get().peek).toBe('m2')
    stage.bridge.hidePeek()
    expect([stage.get().peek, stage.get().routerFocus, shown.at(-1)]).toEqual([null, true, []])
    await stage.bridge.openBox('m1')
    stage.bridge.showRouter()
    expect(stage.get().peek).toBe(null)
    await stage.bridge.openBox('m1')
    await stage.bridge.hideBox('m1')
    expect(stage.get().peek).toBe(null)
    await stage.bridge.openBox('m2')
    stage.bridge.setWorkspace(2)
    expect(stage.get().peek).toBe(null)
    // Another workspace isn't Router only: its boxes show as before, and a focusing open doesn't peek.
    await stage.bridge.openBox('b1')
    expect([stage.get().peek, shown.at(-1)]).toEqual([null, ['m1', 'm2', 'b1'].filter((id) => stage.get().open.has(id))])
  })

  test('turning Router only off ends the peek and shows the boxes again', async () => {
    const shown: string[][] = []
    const stage = createStage({ windowShows: (ids: string[]) => shown.push(ids) } as unknown as Shell, () => [mate('m1', 1)])
    stage.bridge.setRouterOnly([1])
    await stage.bridge.openBox('m1')
    expect(shown.at(-1)).toEqual(['m1'])
    stage.bridge.setRouterOnly([])
    expect([stage.get().peek, shown.at(-1)]).toEqual([null, ['m1']])
  })

  test('box view actions (expand, focus, cycle, minimizeAll) keep peek in sync in Router only', async () => {
    const stage = createStage(shell, () => [mate('m1', 1), mate('m2', 1)])
    await stage.bridge.openBox('m1')
    await stage.bridge.openBox('m2')
    stage.bridge.setRouterOnly([1])
    expect(stage.get().peek).toBe(null)
    await stage.bridge.toggleExpand('m1')
    expect([stage.get().peek, stage.get().focused, stage.get().open.get('m1')?.expanded]).toEqual(['m1', 'm1', true])
    stage.bridge.hidePeek()
    await stage.bridge.toggleFocus('m2')
    expect([stage.get().peek, stage.get().focus, stage.get().focused]).toEqual(['m2', 'm2', 'm2'])
    await stage.bridge.cycleBoxes()
    expect([stage.get().peek, stage.get().focused]).toEqual(['m1', 'm1'])
    await stage.bridge.minimizeAll()
    expect(stage.get().peek).toBe(null)
  })
})

describe('the router panel expanded over the boxes (Mod+Shift+E, #915)', () => {
  const noDoc = () => {
    if (!(globalThis as { document?: unknown }).document) Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => null, querySelectorAll: () => [] } })
  }

  test('toggles per workspace, and asks for the caret on the way in', () => {
    noDoc()
    const stage = createStage(shell, () => [])
    expect(stage.get().routerExpanded).toEqual([])
    stage.bridge.toggleRouterExpand()
    expect(stage.get()).toMatchObject({ routerExpanded: [1], routerFocus: true })
    stage.bridge.toggleRouterExpand()
    expect(stage.get().routerExpanded).toEqual([])
  })

  test('it ends the other expansions, and a box expanding or opening ends it', async () => {
    noDoc()
    const stage = createStage(shell, () => [])
    await stage.bridge.openBox('c_a', { focus: true })
    await stage.bridge.toggleExpand('c_a')
    stage.bridge.toggleRouterExpand()
    expect(stage.get().open.get('c_a')!.expanded).toBe(false)
    expect(stage.get().routerExpanded).toEqual([1])
    await stage.bridge.toggleExpand('c_a')
    expect(stage.get().routerExpanded).toEqual([])
    expect(stage.get().open.get('c_a')!.expanded).toBe(true)
    stage.bridge.toggleRouterExpand()
    await stage.bridge.openBox('c_b', { focus: true })
    expect(stage.get().routerExpanded).toEqual([])
  })

  test('opening the call or the Crew view ends it, so they are not hidden behind the router', async () => {
    noDoc()
    const stage = createStage(shell, () => [])
    stage.bridge.toggleRouterExpand()
    await stage.bridge.showCrew()
    expect(stage.get().routerExpanded).toEqual([])
    stage.bridge.toggleRouterExpand()
    await stage.bridge.showCall()
    expect(stage.get().routerExpanded).toEqual([])
  })

  test('hiding the router ends it; expanding opens a closed one', () => {
    noDoc()
    const stage = createStage(shell, () => [])
    stage.bridge.hideRouter()
    stage.bridge.toggleRouterExpand()
    expect(stage.get()).toMatchObject({ routerClosed: [], routerExpanded: [1] })
    stage.bridge.hideRouter()
    expect(stage.get().routerExpanded).toEqual([])
  })
})
