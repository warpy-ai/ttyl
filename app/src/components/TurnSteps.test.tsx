import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { TurnView } from '../lib/types.ts'

// A live turn: the words the mate is writing right now are the reply, ending in a caret.

let animate: Element['animate']
beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  animate = Element.prototype.animate
  Element.prototype.animate = (() => ({ cancel() {}, effect: null })) as unknown as Element['animate']
})
afterAll(() => {
  Element.prototype.animate = animate
  GlobalRegistrator.unregister()
})

test('the draft keeps its caret once its words are on screen, and offers no copy yet', async () => {
  const { LiveTurn } = await import('../views/Box.tsx')
  const turn = { turn: 't1', started_at: Date.now(), entries: [], draft: { kind: 'text', text: 'Fixed the resolver. Running the suite ' } } as TurnView
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<LiveTurn turn={turn} phase="working" refs={{ hash: () => null, url: () => null }} />))
  for (let n = 0; n < 100 && !host.textContent?.includes('suite'); n++) await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(host.querySelector('.msg.mate.writing')?.textContent).toBe('Fixed the resolver. Running the suite')
  expect(host.querySelector('.msg.mate.writing [data-slot=streaming-response-caret]')).not.toBeNull()
  expect(host.querySelector('button[aria-label=Copy]')).toBeNull()
  await act(async () => root.unmount())
  host.remove()
})
