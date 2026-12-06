import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { setLocaleForTests } from '../lib/i18n/index.ts'
import type { Refs } from '../lib/refs.ts'
import type { MessageView, TurnView } from '../lib/types.ts'

// A reply in the box's history, and the turn running at the box's foot.

// happy-dom rejects a cancelled animation's `finished` unhandled, where a
// browser marks it handled; the reply's copy row animates in.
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

test('a finished reply copies its markdown, rates it through ttyld, and asks again on retry', async () => {
  const { Message } = await import('./Box.tsx')
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } })
  const text = '## Fixed\n\nThe `resolver` waits for **workspaces**:\n\n- one\n- two'
  const asked = { id: 'u2', mate_id: 'c1', role: 'user', text: 'fix the resolver', created_at: Date.now() - 1_000, group: null, recipients: null, reply_to: null, file: null } as MessageView
  const m = { id: 'm2', mate_id: 'c1', role: 'mate', text, created_at: Date.now(), group: null, recipients: null, reply_to: 'u2', file: null } as MessageView
  const retried: string[] = []
  const rated: [string, string | null][] = []
  const el = (m: MessageView) => (
    <Message
      m={m}
      asked={asked}
      onRetry={(a) => retried.push(a.text)}
      onRate={(id, r) => void rated.push([id, r])}
      bridge={{} as Bridge}
      refs={{ hash: () => null, url: () => null }}
      nameOf={(id) => id}
      onArtifact={() => {}}
      onFile={() => {}}
      speaking={false}
      onSpeak={() => {}}
      fresh={false}
      onOpen={() => {}}
    />
  )
  const box = await mount(el(m))
  const button = (label: string) => box.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  await act(async () => button('Copy').click())
  expect(copied).toEqual([text])
  await act(async () => button('Good response').click())
  expect(button('Good response').getAttribute('aria-pressed')).toBe('true')
  expect(rated).toEqual([['m2', 'up']])
  await act(async () => button('Retry').click())
  expect(retried).toEqual(['fix the resolver'])
  // A rating made on another device comes back on the message.
  await box.render(el({ ...m, rating: 'down' }))
  expect(button('Bad response').getAttribute('aria-pressed')).toBe('true')
  expect(button('Good response').getAttribute('aria-pressed')).toBe('false')
  await box.unmount()
  const again = await mount(el({ ...m, rating: 'up' }))
  expect(again.host.querySelector('button[aria-label="Good response"]')?.getAttribute('aria-pressed')).toBe('true')
  await again.unmount()
})

test("a rating ttyld refused puts the thumbs back", async () => {
  const { Message } = await import('./Box.tsx')
  const m = { id: 'm3', mate_id: 'c1', role: 'mate', text: 'Done.', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} m={m} onRate={() => Promise.reject(new Error('ttyld is not running'))} />)
  const good = () => box.host.querySelector<HTMLButtonElement>('button[aria-label="Good response"]')!
  await act(async () => good().click())
  expect(good().getAttribute('aria-pressed')).toBe('false')
  await box.unmount()
})

const noRefs: Refs = { hash: () => null, url: () => null }
const base = { bridge: {} as Bridge, refs: noRefs, nameOf: (id: string) => id, onArtifact() {}, onFile() {}, speaking: false, onSpeak() {}, fresh: false, onOpen() {} }

async function mount(el: ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el))
  return {
    host,
    render: (next: ReactElement) => act(async () => root.render(next)),
    async unmount() {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}

test('the copy button speaks the page language', async () => {
  const { Message } = await import('./Box.tsx')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } })
  setLocaleForTests('pt-BR')
  const m = { id: 'm3', mate_id: 'c1', role: 'mate', text: 'Pronto.', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} m={m} />)
  try {
    const copy = box.host.querySelector<HTMLButtonElement>('button[aria-label=Copiar]')
    expect(copy).not.toBeNull()
    await act(async () => copy!.click())
    expect(box.host.querySelector('button[aria-label=Copiado]')).not.toBeNull()
  } finally {
    setLocaleForTests('en')
    await box.unmount()
  }
})

test("a reply that took under five seconds keeps its turn's plan, folded", async () => {
  const { Message } = await import('./Box.tsx')
  const at = Date.now()
  const asked = { id: 'u1', mate_id: 'c1', role: 'user', text: 'Fix the tray', created_at: at - 2_000, group: null, recipients: null, reply_to: null, file: null } as MessageView
  const m = { ...asked, id: 'm4', role: 'mate', text: 'Fixed.', created_at: at, reply_to: 'u1' } as MessageView
  const turn: TurnView = {
    turn: 'u1',
    started_at: at - 2_000,
    ended_at: at,
    entries: [],
    plan: [
      { text: 'Read the tray code', state: 'done' },
      { text: 'Fix the double click', state: 'running' },
    ],
  }
  const box = await mount(<Message {...base} m={m} asked={asked} turn={turn} />)
  expect(box.host.querySelector('.task-head')?.getAttribute('aria-expanded')).toBe('false')
  expect(box.host.querySelector('.task-count')?.textContent).toBe('1 of 2')
  await box.unmount()
})

test("a plan arriving mid-turn leaves the turn's steps as they were", async () => {
  const { LiveTurn } = await import('./Box.tsx')
  const warnings: string[] = []
  const error = console.error
  console.error = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
  const turn: TurnView = {
    turn: 'u1',
    started_at: Date.now(),
    entries: [
      { kind: 'tool', text: 'Bash cargo build', at: 1 },
      { kind: 'tool', text: 'Bash cargo test', at: 2 },
    ],
  }
  const box = await mount(<LiveTurn turn={turn} phase="working" refs={noRefs} />)
  try {
    const group = box.host.querySelector<HTMLButtonElement>('.turn-group-toggle')!
    await act(async () => group.click())
    expect(group.getAttribute('aria-expanded')).toBe('true')
    await box.render(<LiveTurn turn={{ ...turn, plan: [{ text: 'Build and test', state: 'running' }] }} phase="working" refs={noRefs} />)
    expect(box.host.querySelector('.task-list')).not.toBeNull()
    expect(box.host.querySelector('.turn-group-toggle')).toBe(group)
    expect(group.getAttribute('aria-expanded')).toBe('true')
    expect(warnings.filter((w) => w.includes('same key'))).toEqual([])
  } finally {
    console.error = error
    await box.unmount()
  }
})
