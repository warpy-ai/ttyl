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

  test('gathers the active workspace and shows both window toggles with their keys', () => {
    const calls: string[] = []
    const all = build(calls)
    const gather = all.find((a) => a.id === 'gather')
    expect(gather?.label).toBe("Gather workspace 1's boxes at the bar")
    expect(gather?.keys).toBe('⌥⌘G')
    expect(all.find((a) => a.id === 'minimize-all')?.keys).toBe('⌥⌘M')
    gather?.run()
    expect(calls).toEqual(['gather'])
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

  test('running an action calls its hook', () => {
    const calls: string[] = []
    const all = build(calls)
    all.find((a) => a.label === 'Close #1 research…')!.run()
    all.find((a) => a.label === 'Switch to workspace 2')!.run()
    expect(calls).toEqual(['close c_1', 'switchWorkspace 2'])
  })
})
