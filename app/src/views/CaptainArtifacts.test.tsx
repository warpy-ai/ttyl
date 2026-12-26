// The Captain's line: `#` picks an artifact (title, source and version tell
// two of one title apart), a pasted URL stays exact in the words, and the
// message says both to the Captain.

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { ArtifactView, MateView } from '../lib/types.ts'
import type { Captain } from './InlineComposer.tsx'

const view = (id: string, mate_id: string, name: string, latest: number, workspace_id = 1): ArtifactView =>
  ({ id, mate_id, workspace_id, title: 'Launch plan', kind: 'doc', name, latest, created_at: 1, updated_at: 1, versions: [], grants: [] }) as ArtifactView

const URL = 'https://example.com/launch?type=release&ref=a%2Bb#ready'

describe("the Captain's line takes artifact references", () => {
  let root: Root
  const says: { text: string; paths: { path: string }[]; artifacts: unknown }[] = []
  let ok = true
  const opened: { mate: string; ref: unknown }[] = []
  const launched: unknown[][] = []
  const all = [view('a_first', 'c_1', 'production.md', 3), view('a_second', 'c_2', 'alternate.md', 1), view('a_other', 'c_1', 'elsewhere.md', 1, 2)]
  const bridge = {
    api: async (_m: string, path: string) =>
      path === '/v1/artifacts?workspace=1' ? all : all.find((a) => path === `/v1/artifacts/${a.id}`) ?? [],
    openArtifact: async (mate: string, ref: unknown) => void opened.push({ mate, ref }),
    artifactFile: async (...args: unknown[]) => (launched.push(args), true),
    onFileDrop: () => () => {},
    onSnapshot: () => () => {},
    onQuote: () => () => {},
  } as unknown as Bridge
  const mates = [
    { id: 'c_1', name: 'eng', number: 1, slot: 0, status: 'idle' },
    { id: 'c_2', name: 'pm', number: 2, slot: 1, status: 'idle' },
  ] as unknown as MateView[]
  const captain: Captain = {
    workspace: 1,
    busy: false,
    mates,
    say: async (text, paths, artifacts) => (says.push({ text, paths, artifacts }), ok),
  }
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))))
  const field = () => document.querySelector<HTMLTextAreaElement>('.inline-composer textarea')!
  const type = async (value: string) => {
    const props = Object.entries(field()).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value, selectionStart: value.length } }))
    await settle()
  }
  const key = (k: string) => act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true })))
  const rows = () => [...document.querySelectorAll('.captain-reference-menu .row')].map((r) => r.textContent)
  const chips = () => [...document.querySelectorAll('.captain-artifact .inline-chip-open')].map((c) => c.textContent)

  beforeAll(() => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })
  afterAll(() => (act(() => root.unmount()), GlobalRegistrator.unregister()))
  beforeEach(async () => {
    act(() => root.render(null))
    ;(await import('./InlineComposer.tsx')).forgetDrafts()
    says.length = 0
    opened.length = 0
    launched.length = 0
    ok = true
    const { InlineComposer } = await import('./InlineComposer.tsx')
    act(() => root.render(createElement(InlineComposer, { bridge, captain })))
    await settle()
    act(() => field().focus())
  })

  test('keyboard: # lists both same-title artifacts by source and version, and the second one goes with the URL as typed', async () => {
    await type(`Check this against ${URL}`)
    expect(document.querySelector('.captain-reference-menu')).toBeNull()
    await type(`Check this against ${URL} #`)
    await settle()
    // The other workspace's artifact is not offered; the two of one title differ by maker and version.
    expect(rows().filter((r) => r!.includes('Launch plan'))).toEqual([
      'Launch plan#1 eng · production.md · v3',
      'Launch plan#2 pm · alternate.md · v1',
    ])
    // The URL's own `#ready` did not open the menu earlier: only the trailing ` #` did.
    await key('ArrowDown')
    expect(document.querySelector('.captain-reference-menu .row.active')!.textContent).toContain('alternate.md')
    await key('Enter')
    expect(chips()).toEqual(['Launch plan#2 pm · alternate.md · v1'])
    expect(field().value).toBe(`Check this against ${URL} `)
    expect(document.querySelector('.captain-reference-menu')).toBeNull()

    await key('Enter')
    await settle()
    expect(says).toEqual([{ text: `Check this against ${URL}`, paths: [], artifacts: [{ id: 'a_second', title: 'Launch plan', name: 'alternate.md', version: 1, publisher: '#2 pm' }] }])
    expect(chips()).toEqual([])
    expect(field().value).toBe('')
  })

  test('pointer: a click picks the row; × removes the chip so it does not send', async () => {
    await type('see #')
    const row = [...document.querySelectorAll<HTMLElement>('.captain-reference-menu .row')].find((r) => r.textContent!.includes('production.md'))!
    await act(async () => void row.click())
    expect(chips()).toEqual(['Launch plan#1 eng · production.md · v3'])
    expect(row.title).toContain('/v1/artifacts/a_first/v/3/raw')
    await act(async () => void document.querySelector<HTMLElement>('.inline-chip-x')!.click())
    expect(chips()).toEqual([])
    await type('see the plan')
    await key('Enter')
    await settle()
    expect(says).toEqual([{ text: 'see the plan', paths: [], artifacts: [] }])
  })

  test('a failed send brings the chip and the exact words back for a retry', async () => {
    ok = false
    await type(`${URL} #`)
    await key('Enter')
    await settle()
    expect(chips()).toEqual(['Launch plan#1 eng · production.md · v3'])
    await type(`${URL} `)
    await key('Enter')
    await settle()
    expect(says.length).toBe(1)
    expect(says[0]!.artifacts).toEqual([{ id: 'a_first', title: 'Launch plan', name: 'production.md', version: 3, publisher: '#1 eng' }])
    expect(says[0]!.text).toBe(URL)
    // Back in the line after the failure, retried as it was.
    expect(chips()).toEqual(['Launch plan#1 eng · production.md · v3'])
    expect(field().value).toBe(`${URL} `)
  })

  // warpy-ai/ttyl#1066 fixed the chip in the Captain panel's lines; the chip
  // sitting above the composer is the same component and the one the owner
  // clicks first, right after picking it, so it gets its own guard.
  test('a chip in the composer opens the artifact beside the chat, never in another app', async () => {
    await type('see #')
    const row = [...document.querySelectorAll<HTMLElement>('.captain-reference-menu .row')].find((r) => r.textContent!.includes('production.md'))!
    await act(async () => void row.click())
    const chip = document.querySelector<HTMLElement>('.captain-artifact .inline-chip-open')!
    // The tooltip says what the click does, rather than the raw bytes URL.
    expect(chip.title).toBe('Open Launch plan')
    await act(async () => void chip.click())
    await settle()
    expect(opened).toEqual([{ mate: 'c_1', ref: { id: 'a_first', title: 'Launch plan', kind: 'doc', version: 3 } }])
    expect(launched).toEqual([])
    // Opening it is not picking it up: the chip still goes with the message.
    expect(chips()).toEqual(['Launch plan#1 eng · production.md · v3'])
    expect(document.querySelector('.inline-error')).toBeNull()
  })

  test('a mate reference with # still inserts its number in the words', async () => {
    await type('ask #')
    const row = [...document.querySelectorAll<HTMLElement>('.captain-reference-menu .row')].find((r) => r.textContent!.startsWith('#2 pm'))!
    await act(async () => void row.click())
    expect(field().value).toBe('ask #2 ')
    expect(chips()).toEqual([])
  })
})
