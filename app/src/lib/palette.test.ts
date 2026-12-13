import { afterAll, describe, expect, test } from 'bun:test'
import { matchPalette, paletteActions, type PaletteHooks } from './palette.ts'
import type { MateView, RunView } from './types.ts'
import { platform, setPlatformForTests } from './keys.ts'

// A Mac's keys and labels: lib/keys.test.ts covers every platform.
const desktop = platform
setPlatformForTests('mac')
afterAll(() => setPlatformForTests(desktop))

const mate = (number: number, name: string | null, status: string) =>
  ({ id: `c_${number}`, number, name, status }) as unknown as MateView

function build(calls: string[] = [], lastRoute?: string) {
  const hooks = new Proxy({} as PaletteHooks, {
    get: (_t, key) => (arg?: unknown) => calls.push(`${String(key)}${arg === undefined ? '' : ` ${typeof arg === 'object' ? (arg as MateView).id : arg}`}`),
  })
  return paletteActions(
    {
      mates: [mate(2, 'code', 'running'), mate(1, 'research', 'waiting')],
      workspaces: [1, 2],
      active: 1,
      commands: [{ name: 'compact', description: 'Compact the conversation', source: 'claude', run: () => {} }],
      lastRoute,
    },
    hooks,
  )
}

describe('command palette', () => {
  test('lists mates in order, then workspaces, windows, settings and commands', () => {
    const labels = build().map((a) => a.label)
    expect(labels.slice(0, 6)).toEqual(['Talk to #1 research', 'Talk to #2 code', 'Inbox column', 'Inbox', 'New mate', 'Message every mate'])
    // Only a running mate can be stopped.
    expect(labels).toContain('Stop #2 code')
    expect(labels).not.toContain('Stop #1 research')
    expect(labels).toContain('Switch to workspace 2')
    expect(labels).not.toContain('Switch to workspace 1')
    expect(labels).toContain('Settings: Skills')
    expect(labels.at(-1)).toBe('/compact')
  })

  test('Router model… opens the router settings', () => {
    const calls: string[] = []
    const all = build(calls)
    expect(matchPalette(all, 'router').map((a) => a.label)).toEqual(['Router model…'])
    all.find((a) => a.id === 'router')?.run()
    expect(calls).toEqual(['settings router'])
  })

  test('undo and reassign the last route while one may move', () => {
    expect(build().some((a) => a.id.startsWith('route-'))).toBe(false)
    const calls: string[] = []
    const all = build(calls, '→ #2 code')
    const undo = all.find((a) => a.id === 'route-undo')!
    const reassign = all.find((a) => a.id === 'route-reassign')!
    expect([undo.label, undo.hint, undo.keys]).toEqual(['Undo the last route', '→ #2 code', '⌘Z'])
    expect([reassign.label, reassign.keys]).toEqual(['Reassign the last message…', '⌘R'])
    expect(matchPalette(all, 'reassign').map((a) => a.id)).toEqual(['route-reassign'])
    undo.run()
    reassign.run()
    expect(calls).toEqual(['undoRoute', 'reassignRoute'])
  })

  test('Answer the proposal… while a proposed mate waits off the card', () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, { get: (_t, key) => () => calls.push(String(key)) })
    const with2 = (proposals?: number) => paletteActions({ mates: [], workspaces: [1], active: 1, commands: [], proposals }, hooks)
    expect(with2().some((a) => a.id === 'proposal')).toBe(false)
    expect(with2(0).some((a) => a.id === 'proposal')).toBe(false)
    const answer = with2(2).find((a) => a.id === 'proposal')!
    expect([answer.label, answer.hint]).toEqual(['Answer the proposal…', 'new mates waiting: 2'])
    expect(matchPalette(with2(2), 'proposal').map((a) => a.id)).toEqual(['proposal'])
    answer.run()
    expect(calls).toEqual(['answerProposal'])
  })

  test('shows the window toggles with their keys', () => {
    const calls: string[] = []
    const all = build(calls)
    const minimize = all.find((a) => a.id === 'minimize-all')
    expect(minimize?.keys).toBe('⌥⌘M')
    expect(all.find((a) => a.id === 'arrange')?.keys).toBe('⌥⌘A')
    minimize?.run()
    expect(calls).toEqual(['minimizeAll'])
  })

  test('"inbox" then ⏎ opens the Inbox column, ⌘B', () => {
    const calls: string[] = []
    const first = matchPalette(build(calls), 'inbox')[0]!
    expect([first.label, first.keys]).toEqual(['Inbox column', '⌘B'])
    first.run()
    expect(calls).toEqual(['inboxColumn'])
  })

  test('Crew and Router chat open the Crew tab where Crew is on; the Crew map row is always there (C10)', () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, {
      get: (_t, key) => (m: MateView | number, view?: string) => calls.push([String(key), typeof m === 'number' ? m : m.id, view].filter((x) => x !== undefined).join(' ')),
    })
    const code = mate(2, 'code', 'running')
    const rows = (crew?: MateView) => paletteActions({ mates: [code], workspaces: [1, 3], active: 3, commands: [], crew }, hooks)
    const crewRows = (all: ReturnType<typeof rows>) => all.filter((a) => ['crew', 'router-chat', 'crew-feed', 'crew-map'].includes(a.id))
    expect(crewRows(rows()).map((a) => a.label)).toEqual(['Settings: Crew map'])
    const all = rows(code)
    expect(crewRows(all).map((a) => [a.label, a.group])).toEqual([
      ['Crew', 'Windows'],
      ['Router chat', 'Windows'],
      ['Crew feed', 'Windows'],
      ['Settings: Crew map', 'Settings'],
    ])
    matchPalette(all, 'router chat')[0]!.run()
    for (const a of crewRows(all)) a.run()
    expect(calls).toEqual(['crew c_2 chat', 'crew c_2 graph', 'crew c_2 chat', 'crew c_2 feed', 'crewMap 3'])
  })

  test("the panel views act on the box with the focus ring, and only with one", () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, {
      get: (_t, key) => (m: MateView, view: string) => calls.push(`${String(key)} ${m.id} ${view}`),
    })
    const code = mate(2, 'code', 'running')
    const rows = (panel?: MateView) => paletteActions({ mates: [code], workspaces: [1], active: 1, commands: [], panel }, hooks)
    const views = (all: ReturnType<typeof rows>) => all.filter((a) => ['show-stream', 'show-terminal', 'new-terminal', 'open-nvim'].includes(a.id))
    expect(views(rows())).toEqual([])
    const all = rows(code)
    expect(views(all).map((a) => [a.label, a.hint, a.keys])).toEqual([
      ['Show stream', '#2 code', undefined],
      ['Show terminal', '#2 code', undefined],
      ['New terminal', '#2 code', '⌘T'],
      ['Open Neovim', '#2 code', undefined],
    ])
    matchPalette(all, 'terminal')[0]!.run()
    for (const a of views(all)) a.run()
    expect(calls).toEqual(['view c_2 terminal', 'view c_2 stream', 'view c_2 terminal', 'view c_2 new-terminal', 'view c_2 nvim'])
  })

  test('every word must match; label starts rank first', () => {
    const all = build()
    expect(matchPalette(all, 'stop code').map((a) => a.label)).toEqual(['Stop #2 code'])
    expect(matchPalette(all, 'settings').map((a) => a.label)[0]).toBe('Settings: General')
    expect(matchPalette(all, '/comp').map((a) => a.label)).toEqual(['/compact'])
    // Hints match too: "conversation" is in /compact's description.
    expect(matchPalette(all, 'conversation').map((a) => a.label)).toEqual(['/compact'])
    expect(matchPalette(all, 'zzz')).toEqual([])
  })

  test('memory, journal and invites show only where they apply (docs/PROJECTS-PHASE-3.md, 3.4)', () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, {
      get: (_t, key) => (...args: unknown[]) =>
        calls.push([String(key), ...args.map((a) => (typeof a === 'object' && a && 'id' in a ? (a as MateView).id : JSON.stringify(a)))].join(' ')),
    })
    // research is global, at home in 1 and invited into 2; code is workspace 1's own.
    const research = { ...mate(1, 'research', 'waiting'), workspace: 1, global: true, invited: [2] } as MateView
    const code = { ...mate(2, 'code', 'running'), workspace: 1 } as MateView
    const all = paletteActions({ mates: [research, code], workspaces: [1, 2, 3], active: 1, commands: [], names: new Map([[1, 'ttyl'], [2, 'bee']]) }, hooks)
    const labels = all.map((a) => a.label)
    const about = (who: string) => labels.filter((l) => l.includes(who) && /^(Invite|Start|Remove|Make)/.test(l) && !l.endsWith("'s lead"))

    // Invite only where the global mate isn't yet; Start where it may work; Remove only where it's a guest.
    expect(about('#1 research')).toEqual(['Invite #1 research to workspace 3', 'Start #1 research in ttyl', 'Start #1 research in bee', 'Remove #1 research from bee'])
    // A project mate: no Invite, no Start, no Remove, but it can be made global.
    expect(about('#2 code')).toEqual(['Make #2 code global'])
    // Every mate's memory and journal, and every project's memory.
    for (const who of ['#1 research', '#2 code']) expect(labels).toContain(`Open ${who}'s journal`)
    expect(labels).toContain("Open #2 code's memory")
    expect(labels.filter((l) => l.endsWith(' memory') && l.startsWith('Open ') && !l.includes('#'))).toEqual(['Open ttyl memory', 'Open bee memory', 'Open workspace 3 memory'])

    matchPalette(all, 'invite research')[0]!.run()
    matchPalette(all, 'start research bee')[0]!.run()
    matchPalette(all, 'remove research')[0]!.run()
    matchPalette(all, 'journal research')[0]!.run()
    matchPalette(all, 'open bee memory')[0]!.run()
    matchPalette(all, 'make code global')[0]!.run()
    expect(calls).toEqual(['invite c_1 3', 'startIn c_1 2', 'uninvite c_1 2', 'journal c_1', 'openMemory {"workspace":2}', 'makeGlobal c_2'])
  })

  test("Make lead shows only in its rosters where it doesn't lead, and Set role for every mate (docs/PROJECTS-PHASE-4.md, 4.1)", () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, {
      get: (_t, key) => (...args: unknown[]) =>
        calls.push([String(key), ...args.map((a) => (typeof a === 'object' && a && 'id' in a ? (a as MateView).id : JSON.stringify(a)))].join(' ')),
    })
    // pm and review are ttyl's own, pm first; research is bee's, invited into ttyl.
    const pm = { ...mate(1, 'pm', 'waiting'), workspace: 1, created_at: 1 } as MateView
    const review = { ...mate(2, 'review', 'waiting'), workspace: 1, created_at: 2 } as MateView
    const research = { ...mate(3, 'research', 'waiting'), workspace: 2, global: true, invited: [1], created_at: 0 } as MateView
    const names = new Map([[1, 'ttyl'], [2, 'bee']])
    const leadEntries = (picks?: Map<number, string | null>) =>
      paletteActions({ mates: [pm, review, research], workspaces: [1, 2], active: 1, commands: [], names, picks }, hooks)
        .map((a) => a.label)
        .filter((l) => l.endsWith("'s lead"))

    // No pick: pm leads ttyl as its first mate, and research leads bee.
    expect(leadEntries()).toEqual(["Make #2 review ttyl's lead", "Make #3 research ttyl's lead"])
    // A pick moves the entry; a guest can be picked; a pick that is gone counts as none.
    expect(leadEntries(new Map([[1, 'c_2']]))).toEqual(["Make #1 pm ttyl's lead", "Make #3 research ttyl's lead"])
    expect(leadEntries(new Map([[1, 'c_3']]))).toEqual(["Make #1 pm ttyl's lead", "Make #2 review ttyl's lead"])
    expect(leadEntries(new Map([[1, 'c_gone']]))).toEqual(["Make #2 review ttyl's lead", "Make #3 research ttyl's lead"])

    const all = paletteActions({ mates: [pm, review, research], workspaces: [1, 2], active: 1, commands: [], names }, hooks)
    expect(all.filter((a) => a.label.endsWith("'s role…")).map((a) => a.label)).toEqual(["Set #1 pm's role…", "Set #2 review's role…", "Set #3 research's role…"])
    matchPalette(all, 'make review lead')[0]!.run()
    matchPalette(all, 'role pm')[0]!.run()
    expect(calls).toEqual(['makeLead c_2 1', 'setRole c_1'])
  })

  test('New routine for a named mate only, and it opens the form for that mate', () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, { get: (_t, key) => (m: MateView) => calls.push(`${String(key)} ${m.id}`) })
    const all = paletteActions({ mates: [mate(1, 'research', 'waiting'), mate(2, null, 'waiting')], workspaces: [1], active: 1, commands: [] }, hooks)
    expect(matchPalette(all, 'new routine').map((a) => a.label)).toEqual(['New routine for #1 research…'])
    matchPalette(all, 'routine research')[0]!.run()
    expect(calls).toEqual(['newRoutine c_1'])
  })

  test('running an action calls its hook', () => {
    const calls: string[] = []
    const all = build(calls)
    all.find((a) => a.label === 'Archive #1 research…')!.run()
    all.find((a) => a.label === 'Switch to workspace 2')!.run()
    matchPalette(all, "switch research's session")[0]!.run()
    expect(calls).toEqual(['archive c_1', 'switchWorkspace 2', 'sessions c_1'])
  })
})

describe("a run's current step (docs/PROJECTS-PHASE-4.md, 4.7)", () => {
  const run = (id: string, title: string, mate: string | null, merged = false) =>
    ({
      id,
      started_at: 0,
      updated_at: 0,
      steps: [{ id: `h_${id}`, run: id, from_id: 'c_1', from_label: '#1 pm', to_id: 'c_2', to_label: '#2 code', task: title, msg_id: 'm', created_at: 0 }],
      merges: merged ? [{ id: 'pr', mate_id: 'c_2', run: id, repo: 'o/r', number: 1, url: '', summary: '', state: 'merged', created_at: 0 }] : [],
      ...(mate ? { active: { id: `se_${id}`, title, state: 'active', agent: 'claude', mate_id: mate, run_id: id, updated_at: 0, last_message: null } } : {}),
    }) as unknown as RunView

  test('each run still going offers its step, with the mate that has it', () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, {
      get: (_t, key) => (arg?: { id: string }) => calls.push(`${String(key)} ${arg?.id}`),
    })
    const runs = [run('r1', 'LIN-42: CSV export', 'c_2'), run('r2', 'LIN-40: shipped', 'c_2', true), run('r3', 'LIN-41: no step', null)]
    const all = paletteActions({ mates: [mate(2, 'code', 'running')], workspaces: [1], active: 1, commands: [], runs }, hooks)
    const entries = all.filter((a) => a.id.startsWith('reassign-run:'))
    expect(entries.map((a) => [a.label, a.hint])).toEqual([['Reassign the current step of “LIN-42: CSV export”…', 'now with #2 code']])
    matchPalette(all, 'reassign csv')[0]!.run()
    expect(calls).toEqual(['reassignRun r1'])
  })
})
