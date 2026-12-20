// `/` in a panel's input opens the bar's command menu (#780): in a mate's
// box and in the Captain's panel, both views/InlineComposer.tsx.

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'

type Call = { method: string; path: string; body: any }

describe('the slash menu in panel inputs', () => {
  let root: Root
  const calls: Call[] = []
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => (calls.push({ method, path, body }), path === '/v1/router' && method === 'GET' ? { pick: null } : undefined),
    onFileDrop: () => () => {},
    onSnapshot: () => () => {},
    onQuote: () => () => {},
  } as unknown as Bridge
  const mate = { id: 'c_1', name: 'eng', number: 1, slot: 0, status: 'idle' } as unknown as MateView

  beforeAll(async () => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const { registerSource } = await import('../lib/commands.ts')
    registerSource('test', () => [
      { name: 'ping', description: 'Says pong', source: 'test', run: () => ({ note: 'pong' }) },
      { name: 'boom', description: 'Fails', source: 'test', run: () => ({ error: 'nope' }) },
    ])
  })
  beforeEach(async () => {
    act(() => root.render(null))
    ;(await import('../views/InlineComposer.tsx')).forgetDrafts()
    calls.length = 0
  })
  afterAll(() => (act(() => root.unmount()), GlobalRegistrator.unregister()))

  const type = async (el: HTMLTextAreaElement, value: string) => {
    const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value } }))
  }
  const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true })))
  const rows = () => [...document.querySelectorAll('.slash-menu .row')].map((r) => r.querySelector('.mono')!.textContent)

  async function mount(which: 'inline' | 'router') {
    if (which === 'inline') {
      const { InlineComposer } = await import('../views/InlineComposer.tsx')
      act(() => root.render(createElement(InlineComposer, { bridge, mate, working: false })))
    } else {
      const { InlineComposer } = await import('../views/InlineComposer.tsx')
      act(() => root.render(createElement(InlineComposer, { bridge, captain: { workspace: 1, busy: false, say: async () => true } })))
    }
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))))
    const line = document.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => line.focus())
    return line
  }

  for (const which of ['inline', 'router'] as const) {
    describe(which, () => {
      test('/ opens the menu above the line, and typing narrows it', async () => {
        const line = await mount(which)
        expect(document.querySelector('.slash-menu')).toBeNull()
        await type(line, '/')
        expect(rows()).toContain('/ping')
        // It sits ahead of the line in the panel, not in a floating layer.
        const anchor = document.querySelector('.slash-anchor')!
        expect(anchor.contains(document.querySelector('.slash-menu'))).toBe(true)
        expect(anchor.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        await type(line, '/pi')
        expect(rows()).toEqual(['/ping'])
      })

      test('⏎ picks the row, a second ⏎ runs the command and sends nothing as a message', async () => {
        const line = await mount(which)
        await type(line, '/pi')
        await key(line, 'Enter')
        expect(line.value).toBe('/ping ')
        expect(document.querySelector('.slash-menu')).toBeNull()
        await key(line, 'Enter')
        expect(document.querySelector('.slash-note, .inline-note')?.textContent).toBe('pong')
        expect(calls.filter((c) => c.path === '/v1/messages')).toEqual([])
        expect(line.value).toBe('')
      })

      test('↑↓ move and ⇥ picks; Esc shuts the menu and keeps the text', async () => {
        const line = await mount(which)
        await type(line, '/')
        const all = rows()
        await key(line, 'ArrowDown')
        expect(document.querySelector('.slash-menu .row.active .mono')!.textContent).toBe(all[1])
        await key(line, 'ArrowUp')
        expect(document.querySelector('.slash-menu .row.active .mono')!.textContent).toBe(all[0])
        await key(line, 'Escape')
        expect(document.querySelector('.slash-menu')).toBeNull()
        expect(line.value).toBe('/')
        await type(line, '/bo')
        await key(line, 'Tab')
        expect(line.value).toBe('/boom ')
      })

      test('a refused command shows its error and keeps the line', async () => {
        const line = await mount(which)
        await type(line, '/boom')
        await key(line, 'Enter')
        await key(line, 'Enter')
        expect(document.querySelector('.inline-error')?.textContent).toBe('nope')
        expect(line.value).toBe('/boom ')
      })

      test('an unknown command is an error, not a message', async () => {
        const line = await mount(which)
        await type(line, '/nothing at all')
        await key(line, 'Enter')
        expect(document.querySelector('.inline-error')?.textContent).toContain('no /nothing command')
        expect(calls.filter((c) => c.path === '/v1/messages')).toEqual([])
      })
    })
  }

  test('a plain line still sends as a message', async () => {
    const line = await mount('inline')
    await type(line, 'hello there')
    await key(line, 'Enter')
    expect(calls).toEqual([{ method: 'POST', path: '/v1/messages', body: { targets: { ids: ['c_1'] }, text: 'hello there', via: 'box' } }])
  })
})
