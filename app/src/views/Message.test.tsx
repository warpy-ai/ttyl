import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { setLocaleForTests } from '../lib/i18n/index.ts'
import type { Refs } from '../lib/refs.ts'
import type { MateView, MessageView, TurnView } from '../lib/types.ts'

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

test('a finished reply ends in words: Copy copies its markdown, Retry asks again, More rates it through ttyld', async () => {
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
  // Words, not icons: the row reads Copy, Retry and, on hover, More.
  expect([...box.host.querySelectorAll('.reply-actions > button')].map((b) => b.textContent)).toEqual(['Copy', 'Retry', 'More'])
  await act(async () => byText(box.host, 'Copy').click())
  expect(copied).toEqual([text])
  await act(async () => byText(box.host, 'Retry').click())
  expect(retried).toEqual(['fix the resolver'])
  await act(async () => byText(box.host, 'More').click())
  await act(async () => byText(box.host, 'Good response').click())
  expect(byText(box.host, 'Good response').getAttribute('aria-pressed')).toBe('true')
  expect(rated).toEqual([['m2', 'up']])
  // A rating made on another device comes back on the message.
  await box.render(el({ ...m, rating: 'down' }))
  expect(byText(box.host, 'Bad response').getAttribute('aria-pressed')).toBe('true')
  expect(byText(box.host, 'Good response').getAttribute('aria-pressed')).toBe('false')
  await box.unmount()
  // A reply rated `up` before it mounted opens More with Good response pressed.
  const again = await mount(el({ ...m, rating: 'up' }))
  await act(async () => byText(again.host, 'More').click())
  expect(byText(again.host, 'Good response').getAttribute('aria-pressed')).toBe('true')
  await again.unmount()
})

test("a rating ttyld refused goes back", async () => {
  const { Message } = await import('./Box.tsx')
  const m = { id: 'm3', mate_id: 'c1', role: 'mate', text: 'Done.', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} m={m} onRate={() => Promise.reject(new Error('ttyld is not running'))} />)
  await act(async () => byText(box.host, 'More').click())
  await act(async () => byText(box.host, 'Good response').click())
  expect(byText(box.host, 'Good response').getAttribute('aria-pressed')).toBe('false')
  await box.unmount()
})

/** The button that reads `text`. */
const byText = (host: Element, text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!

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

test('Copy speaks the page language', async () => {
  const { Message } = await import('./Box.tsx')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } })
  setLocaleForTests('pt-BR')
  const m = { id: 'm3', mate_id: 'c1', role: 'mate', text: 'Pronto.', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} m={m} />)
  try {
    await act(async () => byText(box.host, 'Copiar').click())
    expect(byText(box.host, 'Copiado')).toBeDefined()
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
    const steps = box.host.querySelector<HTMLButtonElement>('.steps-row')!
    await act(async () => steps.click())
    expect(steps.getAttribute('aria-expanded')).toBe('true')
    await box.render(<LiveTurn turn={{ ...turn, plan: [{ text: 'Build and test', state: 'running' }] }} phase="working" refs={noRefs} />)
    expect(box.host.querySelector('.task-list')).not.toBeNull()
    expect(box.host.querySelector('.steps-row')).toBe(steps)
    expect(steps.getAttribute('aria-expanded')).toBe('true')
    expect(box.host.querySelector('.turn-group-toggle')).not.toBeNull()
    expect(warnings.filter((w) => w.includes('same key'))).toEqual([])
  } finally {
    console.error = error
    await box.unmount()
  }
})

test("the owner's prompt is the turn's heading; another mate's keeps its from line", async () => {
  const { Message } = await import('./Box.tsx')
  const at = Date.now()
  const mine = { id: 'u1', mate_id: 'c1', role: 'user', text: 'Does the picker remember my choice per repo?', created_at: at, group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} m={mine} />)
  const heading = box.host.querySelector('h3.prompt')
  expect(heading?.textContent).toBe('Does the picker remember my choice per repo?')
  expect(box.host.querySelector('#m-u1 .to')).toBeNull()
  await box.render(<Message {...base} m={{ ...mine, id: 'u2', from: '#10 tray-repro', text: 'Your helper #10 tray-repro says:\n\nRepro is up.' }} />)
  expect(box.host.querySelector('#m-u2 .to')?.textContent).toBe('from #10 tray-repro')
  expect(box.host.querySelector('#m-u2 .prompt')?.textContent).toContain('Repro is up.')
  await box.unmount()
})

test("a turn's tool activity is one steps row that opens in place", async () => {
  const { Message } = await import('./Box.tsx')
  const at = Date.now()
  const asked = { id: 'u1', mate_id: 'c1', role: 'user', text: 'Does the picker remember?', created_at: at - 12_000, group: null, recipients: null, reply_to: null, file: null } as MessageView
  const m = { ...asked, id: 'm1', role: 'mate', text: 'Yes.', created_at: at, reply_to: 'u1' } as MessageView
  const turn: TurnView = {
    turn: 'u1',
    started_at: at - 12_000,
    ended_at: at,
    entries: [
      { kind: 'tool', text: 'Read app/src/views/Bar.tsx', at: 1 },
      { kind: 'text', text: 'Looking at the picker.', at: 2 },
      { kind: 'tool', text: 'Edit app/src/lib/merges.ts', at: 3 },
      { kind: 'tool', text: 'Bash rg merge_method app/src', at: 4 },
    ],
  }
  const box = await mount(<Message {...base} m={m} asked={asked} turn={turn} />)
  const rows = box.host.querySelectorAll('.steps-row')
  expect(rows.length).toBe(1)
  const row = rows[0] as HTMLButtonElement
  // A finished turn also says how long it worked, as the frames' "28 steps · Worked for 18m 58s".
  expect(row.textContent).toBe('3 steps ·rg merge_method app/src· Worked for 12s')
  // Nothing of the turn shows until it opens; how long it took is on hover.
  expect(box.host.querySelector('.turn-steps')).toBeNull()
  expect(row.title).toBe('Worked for 12s')
  await act(async () => row.click())
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(box.host.querySelector('.turn-steps')?.textContent).toContain('Looking at the picker.')
  // The reply says what it changed.
  expect(box.host.querySelector('.reply-files')?.textContent).toBe('1 file')
  await box.unmount()
})

test('a turn that only thought still opens', async () => {
  const { Message } = await import('./Box.tsx')
  const at = Date.now()
  const asked = { id: 'u1', mate_id: 'c1', role: 'user', text: 'Why?', created_at: at - 3_000, group: null, recipients: null, reply_to: null, file: null } as MessageView
  const m = { ...asked, id: 'm1', role: 'mate', text: 'Because.', created_at: at, reply_to: 'u1' } as MessageView
  const turn: TurnView = { turn: 'u1', started_at: at - 3_000, ended_at: at, entries: [{ kind: 'thinking', text: 'Weighing the cache.', at: 1 }] } as TurnView
  const box = await mount(<Message {...base} m={m} asked={asked} turn={turn} />)
  const row = box.host.querySelector<HTMLButtonElement>('.steps-row')!
  expect(row.textContent).toBe('1 step ·Weighing the cache.')
  await act(async () => row.click())
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(box.host.querySelector('.turn-steps')?.textContent).toContain('Thought')
  await box.unmount()
})

test("a helper's report is never clamped: no cap, no Show more", async () => {
  const { Message } = await import('./Box.tsx')
  const refs: Refs = { hash: () => null, url: (url) => ({ title: url, open: () => {} }) }
  const m = { id: 'u3', mate_id: 'c1', role: 'user', from: '#10 tray-repro', text: 'Your helper #10 tray-repro says:\n\nSee [the PR](https://github.com/o/r/pull/1).', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} refs={refs} m={m} />)
  const prompt = box.host.querySelector<HTMLElement>('#m-u3 .prompt')!
  Object.defineProperty(prompt, 'scrollHeight', { configurable: true, value: 400 })
  await box.render(<Message {...base} refs={refs} m={{ ...m }} />)
  expect(prompt.classList.contains('from')).toBe(true)
  expect(box.host.querySelector('#m-u3 .prompt-more')).toBeNull()
  await box.unmount()
})

test("a long owner prompt clamps with an explicit Show more / Show less", async () => {
  const { Message } = await import('./Box.tsx')
  const m = { id: 'u5', mate_id: 'c1', role: 'user', text: 'a long prompt', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} m={m} />)
  const prompt = box.host.querySelector<HTMLElement>('#m-u5 .prompt')!
  expect(box.host.querySelector('#m-u5 .prompt-more')).toBeNull()
  Object.defineProperty(prompt, 'scrollHeight', { configurable: true, value: 200 })
  await box.render(<Message {...base} m={{ ...m }} />)
  const more = box.host.querySelector<HTMLButtonElement>('#m-u5 .prompt-more')!
  expect(more.textContent).toBe('Show more')
  await act(async () => more.click())
  expect(prompt.classList.contains('open')).toBe(true)
  expect(more.textContent).toBe('Show less')
  await act(async () => more.click())
  expect(prompt.classList.contains('open')).toBe(false)
  await box.unmount()
})

test("a helper's report keeps its anchor, its state and its whole text under the sender's card", async () => {
  const { Message } = await import('./Box.tsx')
  const mate = { id: 'c10', number: 10, name: 'tray-repro', slot: 0, status: 'idle' } as unknown as MateView
  const m = { id: 'u4', mate_id: 'c1', role: 'user', from: '#10 tray-repro', text: 'Your helper #10 tray-repro says:\n\nRepro is up.\nRun it with the flag.', created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null, withdrawn: true } as MessageView
  const box = await mount(<Message {...base} mates={[mate]} live={false} m={m} />)
  const row = box.host.querySelector('#m-u4')!
  expect(row.classList.contains('withdrawn')).toBe(true)
  expect(row.querySelector('.handoff-card.inline .handoff-title')?.textContent).toBe('Repro is up.')
  expect(row.querySelector('.handoff-ring.done')).not.toBeNull()
  expect(row.querySelector('.prompt')?.textContent).toContain('Run it with the flag.')
  await box.unmount()
})

test("a helper's one long line stays whole in the body under the sender's label", async () => {
  const { Message } = await import('./Box.tsx')
  const mate = { id: 'c10', number: 10, name: 'tray-repro', slot: 0, status: 'idle' } as unknown as MateView
  const text = 'The repro is up as #82 and every one of the twenty double clicks opened a single menu, so the bug is gone.'
  const m = { id: 'u5', mate_id: 'c1', role: 'user', from: '#10 tray-repro', text, created_at: Date.now(), group: null, recipients: null, reply_to: null, file: null } as MessageView
  const box = await mount(<Message {...base} mates={[mate]} m={m} />)
  const row = box.host.querySelector('#m-u5')!
  expect(row.querySelector('.handoff-title')?.textContent).toBe('#10 tray-repro')
  expect(row.querySelector('.prompt')?.textContent).toContain('single menu')
  await box.unmount()
})

test('an image a mate sent shows inline and opens in the viewer; any other file stays a chip', async () => {
  const { Message } = await import('./Box.tsx')
  const asked: string[] = []
  const bridge = {
    api: async (method: string, path: string) => {
      asked.push(`${method} ${path}`)
      return { mime: 'image/png', data_b64: 'iVBORw0KGgo=' }
    },
  } as unknown as Bridge
  const msg = (id: string, name: string): MessageView =>
    ({ id, mate_id: 'c1', role: 'mate', text: name, created_at: Date.now(), group: null, recipients: null, reply_to: null, file: { id: `f_${id}`, name, size: 41_000 } }) as MessageView
  const opened: [string, boolean][] = []
  const el = (m: MessageView) => (
    <Message
      m={m}
      bridge={bridge}
      refs={{ hash: () => null, url: () => null } as Refs}
      nameOf={(id: string) => id}
      onArtifact={() => {}}
      onFile={(id: string, _name: string, reveal: boolean) => void opened.push([id, reveal])}
      speaking={false}
      onSpeak={() => {}}
      fresh={false}
      onOpen={() => {}}
    />
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  await act(async () => root.render(el(msg('m1', 'anvilhex-preview.png'))))
  // The preview came by file id, not by path, and shows as a tile.
  expect(asked).toEqual(['GET /v1/files/f_m1/preview'])
  const img = host.querySelector('.image-grid img.thumb') as HTMLImageElement | null
  expect(img?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
  expect(host.querySelector('.file-chip')).toBeNull()

  // The tile opens the full image, with the file's own actions.
  await act(async () => (host.querySelector('button.image-tile') as HTMLButtonElement).click())
  expect(document.querySelector('.viewer img')).not.toBeNull()
  const labels = [...document.querySelectorAll('.viewer button')].map((b) => b.textContent)
  expect(labels).toContain('Show in Finder')
  expect(labels).toContain('Open in app')
  await act(async () => ([...document.querySelectorAll('.viewer button')].find((b) => b.textContent === 'Show in Finder') as HTMLButtonElement).click())
  expect(opened).toEqual([['f_m1', true]])

  // A file that isn't an image keeps the chip, and asks ttyld for nothing.
  await act(async () => root.render(el(msg('m2', 'notes.md'))))
  expect(host.querySelector('.file-chip')?.textContent).toContain('notes.md')
  expect(host.querySelector('.image-grid')).toBeNull()
  expect(asked).toEqual(['GET /v1/files/f_m1/preview'])

  await act(async () => root.unmount())
  host.remove()
})
