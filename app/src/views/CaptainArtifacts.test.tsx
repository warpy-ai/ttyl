// `#` in the Captain's line (components/ArtifactMenu.tsx): two artifacts with one title, picked by
// keyboard and by pointer, and a URL with a query and a fragment, go to the Captain as one message
// that names which artifact and which version, and the URL as typed.

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'

type Say = { text: string; attachments: { path: string }[]; artifacts: { id: string; title: string }[] }

const art = (id: string, mate_id: string, latest: number, title = 'Launch plan', name = 'plan.md') => ({ id, mate_id, workspace_id: 1, title, kind: 'doc', name, latest, created_at: 1, updated_at: 2, versions: [], grants: [] })
const URL1 = 'https://example.com/a/b?x=1&y=two%20words#frag-2'

describe('# artifacts in the Captain line', () => {
  let root: Root
  let said: Say[] = []
  let ok = true
  let latest: Record<string, number> = {}
  const bridge = {
    api: async (method: string, path: string) => {
      if (path === '/v1/router') return { pick: null }
      if (path.startsWith('/v1/artifacts?')) return [art('a_one', 'm_1', 3), art('a_two', 'm_2', 7), art('a_img', 'm_1', 1, 'Chart', 'chart.md')]
      if (path === '/v1/mates') return [{ id: 'm_1', number: 4, name: 'eng' }, { id: 'm_2', number: 9, name: 'design' }]
      const m = /^\/v1\/artifacts\/(\w+)$/.exec(path)
      if (m && method === 'GET') return art(m[1]!, 'm_1', latest[m[1]!] ?? 0)
      return undefined
    },
    onFileDrop: () => () => {},
    onSnapshot: () => () => {},
    onQuote: () => () => {},
  } as unknown as Bridge

  beforeAll(() => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })
  beforeEach(async () => {
    act(() => root.render(null))
    ;(await import('./InlineComposer.tsx')).forgetDrafts()
    said = []
    ok = true
    latest = { a_one: 3, a_two: 7 }
  })
  afterAll(() => (act(() => root.unmount()), GlobalRegistrator.unregister()))

  const type = async (el: HTMLTextAreaElement, value: string) => {
    const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value } }))
  }
  const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true })))
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))))
  const chips = () => [...document.querySelectorAll('.artifact-chips .inline-chip.artifact')].map((c) => c.getAttribute('data-artifact'))

  async function mount() {
    const { InlineComposer } = await import('./InlineComposer.tsx')
    act(() =>
      root.render(
        createElement(InlineComposer, {
          bridge,
          captain: { workspace: 1, busy: false, say: async (text, attachments, artifacts) => (said.push({ text, attachments, artifacts: artifacts ?? [] }), ok) },
        }),
      ),
    )
    await settle()
    const line = document.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => line.focus())
    return line
  }

  test('# lists both same-title artifacts with what tells them apart; ⏎ picks the highlighted one', async () => {
    const line = await mount()
    await type(line, 'look at #')
    await settle()
    const rows = [...document.querySelectorAll('.artifact-menu .row')]
    expect(rows.map((r) => r.getAttribute('data-artifact'))).toEqual(['a_one', 'a_two', 'a_img'])
    expect(rows[0]!.textContent).toContain('#4 eng · plan.md · v3')
    expect(rows[1]!.textContent).toContain('#9 design · plan.md · v7')
    await key(line, 'ArrowDown')
    expect(document.querySelector('.artifact-menu .row.active')!.getAttribute('data-artifact')).toBe('a_two')
    await key(line, 'Enter')
    expect(chips()).toEqual(['a_two'])
    // The words stay; the `#` is gone from them; nothing was sent.
    expect(line.value).toBe('look at ')
    expect(said).toEqual([])
    expect(document.querySelector('.artifact-chips')!.textContent).toContain('#9 design · plan.md · v7')
  })

  test('a click picks too, × removes, Esc keeps the words and shuts the menu', async () => {
    const line = await mount()
    await type(line, '#plan')
    await settle()
    await act(async () => void document.querySelector('.artifact-menu .row[data-artifact="a_one"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })))
    expect(chips()).toEqual(['a_one'])
    await act(async () => void document.querySelector<HTMLButtonElement>('.artifact-chips .inline-chip-x')!.click())
    expect(chips()).toEqual([])
    await type(line, '#plan')
    await settle()
    await key(line, 'Escape')
    expect(document.querySelector('.artifact-menu')).toBeNull()
    expect(line.value).toBe('#plan')
  })

  test('send: words, the URL as typed, the picked artifact by id and version in the Linked: list', async () => {
    const line = await mount()
    await type(line, `compare with ${URL1} please #`)
    await settle()
    expect([...document.querySelectorAll('.artifact-chips .inline-chip.url')].map((c) => c.getAttribute('data-url'))).toEqual([URL1])
    await key(line, 'ArrowDown')
    await key(line, 'Enter')
    await type(line, `compare with ${URL1} please`)
    // The newest version is what ttyld attaches, and what the list names.
    latest.a_two = 8
    await key(line, 'Enter')
    await settle()
    expect(said).toHaveLength(1)
    const s = said[0]!
    expect(s.artifacts.map((a) => a.id)).toEqual(['a_two'])
    expect(s.text.startsWith(`compare with ${URL1} please\n\nLinked:\n`)).toBe(true)
    expect(s.text).toContain('- “Launch plan”: artifact a_two, v8, published by #9 design, plan.md')
    expect(s.text).not.toContain('a_one')
    expect(line.value).toBe('')
    expect(chips()).toEqual([])
  })

  test('a failed send brings back the words and the picks; sending again sends the same', async () => {
    const line = await mount()
    await type(line, 'x #')
    await settle()
    await key(line, 'Enter')
    await type(line, `see ${URL1}`)
    ok = false
    await key(line, 'Enter')
    await settle()
    expect(line.value).toBe(`see ${URL1}`)
    expect(chips()).toEqual(['a_one'])
    ok = true
    await key(line, 'Enter')
    await settle()
    expect(said).toHaveLength(2)
    expect(said[1]).toEqual(said[0]!)
  })

  test('an artifact alone, with no words, sends', async () => {
    const line = await mount()
    await type(line, '#')
    await settle()
    await key(line, 'Enter')
    expect(line.value).toBe('')
    await key(line, 'Enter')
    await settle()
    expect(said).toHaveLength(1)
    expect(said[0]!.text.startsWith('Linked:\n- “Launch plan”: artifact a_one, v3')).toBe(true)
  })
})
