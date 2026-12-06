import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { Refs } from '../lib/refs.ts'
import type { MessageView } from '../lib/types.ts'

// A reply in the box's history: its links follow what they resolve to.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

test('a reply links #N to what it is now, when refsKey says that changed', async () => {
  const { Message } = await import('./Box.tsx')
  // The box hands every message one refs object that calls its latest resolver.
  let state = 'open'
  const refs: Refs = { hash: (n) => ({ title: `#${n} (${state})`, open: () => {} }), url: () => null }
  const m = { id: 'm1', mate_id: 'c1', role: 'mate', text: 'Intro.\n\nFixed in #12.\n\nThat is all.', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const props = {
    m,
    bridge: {} as Bridge,
    refs,
    nameOf: (id: string) => id,
    onArtifact: () => {},
    onFile: () => {},
    speaking: false,
    onSpeak: () => {},
    fresh: false,
    onOpen: () => {},
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Message {...props} refsKey="a" />))
  const link = () => host.querySelector('a.ref-link')?.getAttribute('title')
  expect(link()).toBe('#12 (open)')
  state = 'merged'
  await act(async () => root.render(<Message {...props} refsKey="b" />))
  expect(link()).toBe('#12 (merged)')
  await act(async () => root.unmount())
  host.remove()
})

test('a finished reply copies its markdown, with nothing to rate or retry', async () => {
  const { Message } = await import('./Box.tsx')
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } })
  const text = '## Fixed\n\nThe `resolver` waits for **workspaces**:\n\n- one\n- two'
  const m = { id: 'm2', mate_id: 'c1', role: 'mate', text, created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <Message m={m} bridge={{} as Bridge} refs={{ hash: () => null, url: () => null }} nameOf={(id) => id} onArtifact={() => {}} onFile={() => {}} speaking={false} onSpeak={() => {}} fresh={false} onOpen={() => {}} />,
    ),
  )
  const copy = host.querySelector<HTMLButtonElement>('button[aria-label=Copy]')
  expect(copy).not.toBeNull()
  expect(host.querySelector('button[aria-label="Good response"], button[aria-label="Bad response"], button[aria-label=Retry]')).toBeNull()
  await act(async () => copy!.click())
  expect(copied).toEqual([text])
  await act(async () => root.unmount())
  host.remove()
})
