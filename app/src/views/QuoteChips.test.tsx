// Quote and Note on selected text reach the panel's own input (#787).

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { quoteClaimed } from '../lib/quote-claims.ts'
import type { MateView } from '../lib/types.ts'

describe('quotes in a panel input', () => {
  let root: Root
  const subs = new Set<(q: { mateId: string; text: string; note?: string }) => void>()
  const bridge = {
    api: async () => undefined,
    onFileDrop: () => () => {},
    onSnapshot: () => () => {},
    onQuote: (cb: (q: { mateId: string; text: string; note?: string }) => void) => (subs.add(cb), () => subs.delete(cb)),
  } as unknown as Bridge
  const mate = (id: string) => ({ id, name: id, number: 1, slot: 0, status: 'idle' }) as unknown as MateView
  const emit = (q: { mateId: string; text: string; note?: string }) => act(async () => void [...subs].forEach((f) => f(q)))
  const chips = (i: number) => [...document.querySelectorAll('[data-composer]')][i]!.querySelectorAll('.inline-chip.note')

  beforeAll(() => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })
  beforeEach(async () => {
    act(() => root.render(null))
    ;(await import('./InlineComposer.tsx')).forgetDrafts()
  })
  afterAll(() => (act(() => root.unmount()), GlobalRegistrator.unregister()))

  test('Quote and Note each make a chip in that panel only', async () => {
    const { InlineComposer } = await import('./InlineComposer.tsx')
    act(() =>
      root.render(
        createElement('div', null, [
          createElement(InlineComposer, { key: 'a', bridge, mate: mate('c_a'), working: false }),
          createElement(InlineComposer, { key: 'b', bridge, mate: mate('c_b'), working: false }),
        ]),
      ),
    )
    expect(quoteClaimed('c_a')).toBe(true)
    await emit({ mateId: 'c_a', text: 'first part' })
    await emit({ mateId: 'c_a', text: 'second part', note: 'fix this' })
    expect(chips(0).length).toBe(2)
    expect(chips(0)[1]!.textContent).toContain('fix this')
    expect(chips(1).length).toBe(0)
    act(() => root.render(null))
    expect(quoteClaimed('c_a')).toBe(false)
  })
})
