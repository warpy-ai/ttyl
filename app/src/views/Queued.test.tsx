// A queued message in a panel: Send now, Steer and Edit on its row (#750).

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView, MessageView } from '../lib/types.ts'

type Call = { method: string; path: string }

describe('a queued row', () => {
  let root: Root
  const calls: Call[] = []
  const bridge = {
    api: async (method: string, path: string) => {
      calls.push({ method, path })
      return method === 'DELETE' ? { id: 'q_1', text: 'and the docs', created_at: 1 } : undefined
    },
    onFileDrop: () => () => {},
    onSnapshot: () => () => {},
    onQuote: () => () => {},
  } as unknown as Bridge
  const mate = { id: 'c_1', name: 'eng', number: 1, slot: 0, status: 'running' } as unknown as MateView
  const m = {
    id: 'q_1',
    mate_id: 'c_1',
    role: 'user',
    text: 'and the docs',
    created_at: 1,
    attachments: [{ path: '/tmp/a.txt', name: 'a.txt', kind: 'file', size: 1 }],
  } as unknown as MessageView

  beforeAll(() => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })
  afterAll(() => (act(() => root.unmount()), GlobalRegistrator.unregister()))
  beforeEach(async () => {
    act(() => root.render(null))
    ;(await import('./InlineComposer.tsx')).forgetDrafts()
  })

  async function show(steer: boolean, line = true) {
    const { Message, queueHandlers } = await import('./Box.tsx')
    const { InlineComposer } = await import('./InlineComposer.tsx')
    calls.length = 0
    act(() =>
      root.render(
        createElement(Fragment, null, [
          createElement(Message, {
            key: 'm',
            m,
            bridge,
            queued: true,
            onQueue: queueHandlers(bridge, 'c_1', steer),
            onFile: () => {},
            speaking: false,
            onSpeak: () => {},
            onArtifact: () => {},
            nameOf: (id: string) => id,
            refs: { hash: () => null, url: () => null },
          } as never),
          line && createElement(InlineComposer, { key: 'c', bridge, mate, working: true }),
        ]),
      ),
    )
  }
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.queue-actions button')].find((b) => b.textContent === label)

  test('Send now and Steer post to the queue endpoints', async () => {
    await show(true)
    await act(async () => button('Send now')!.click())
    await act(async () => button('Steer')!.click())
    expect(calls).toEqual([
      { method: 'POST', path: '/v1/mates/c_1/queue/q_1/now' },
      { method: 'POST', path: '/v1/mates/c_1/queue/q_1/steer' },
    ])
  })

  test('a message held for a limit reset has no Steer', async () => {
    await show(false)
    expect(button('Steer')).toBeUndefined()
    expect(button('Send now')).toBeDefined()
  })

  test('Edit takes it out of the queue and puts its words and files in the panel line', async () => {
    await show(true)
    await act(async () => button('Edit')!.click())
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))))
    expect(calls).toEqual([{ method: 'DELETE', path: '/v1/mates/c_1/queue/q_1' }])
    expect(document.querySelector<HTMLTextAreaElement>('.inline-composer textarea')!.value).toBe('and the docs')
    expect(document.querySelector('.inline-composer')!.textContent).toContain('a.txt')
  })

  test('Edit with no line mounted (an approval is up) keeps the message in the draft', async () => {
    await show(true, false)
    await act(async () => button('Edit')!.click())
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))))
    expect(calls).toEqual([{ method: 'DELETE', path: '/v1/mates/c_1/queue/q_1' }])
    const { InlineComposer } = await import('./InlineComposer.tsx')
    act(() => root.render(createElement(InlineComposer, { bridge, mate, working: true })))
    expect(document.querySelector<HTMLTextAreaElement>('.inline-composer textarea')!.value).toBe('and the docs')
    expect(document.querySelector('.inline-composer')!.textContent).toContain('a.txt')
  })
})
