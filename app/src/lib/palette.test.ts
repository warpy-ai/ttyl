import { describe, expect, test } from 'bun:test'
import { matchPalette, paletteActions, type PaletteHooks } from './palette.ts'
import type { MateView } from './types.ts'

const mate = (number: number, name: string | null, status: string) =>
  ({ id: `c_${number}`, number, name, status }) as unknown as MateView

function build(calls: string[] = []) {
  const hooks = new Proxy({} as PaletteHooks, {
    get: (_t, key) => (arg?: unknown) => calls.push(`${String(key)}${arg === undefined ? '' : ` ${typeof arg === 'object' ? (arg as MateView).id : arg}`}`),
  })
  return paletteActions(
    {
      mates: [mate(2, 'code', 'running'), mate(1, 'research', 'waiting')],
      workspaces: [1, 2],
      active: 1,
      commands: [{ name: 'compact', description: 'Compact the conversation', source: 'claude', run: () => {} }],
    },
    hooks,
  )
}

describe('command palette', () => {
  test('lists mates in order, then workspaces, windows, settings and commands', () => {
    const labels = build().map((a) => a.label)
    expect(labels.slice(0, 5)).toEqual(['Talk to #1 research', 'Talk to #2 code', 'Inbox', 'New mate', 'Message every mate'])
    // Only a running mate can be stopped.
    expect(labels).toContain('Stop #2 code')
    expect(labels).not.toContain('Stop #1 research')
    expect(labels).toContain('Switch to workspace 2')
    expect(labels).not.toContain('Switch to workspace 1')
    expect(labels).toContain('Settings: Skills')
    expect(labels.at(-1)).toBe('/compact')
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

  test('every word must match; label starts rank first', () => {
    const all = build()
    expect(matchPalette(all, 'stop code').map((a) => a.label)).toEqual(['Stop #2 code'])
    expect(matchPalette(all, 'settings').map((a) => a.label)[0]).toBe('Settings: Workspaces')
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
    const about = (who: string) => labels.filter((l) => l.includes(who) && /^(Invite|Start|Remove|Make)/.test(l))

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

  test('running an action calls its hook', () => {
    const calls: string[] = []
    const all = build(calls)
    all.find((a) => a.label === 'Archive #1 research…')!.run()
    all.find((a) => a.label === 'Switch to workspace 2')!.run()
    matchPalette(all, 'resume research')[0]!.run()
    expect(calls).toEqual(['archive c_1', 'switchWorkspace 2', 'sessions c_1'])
  })
})
