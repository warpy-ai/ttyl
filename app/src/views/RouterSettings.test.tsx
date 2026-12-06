import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { RouterView } from '../lib/types.ts'
import { RouterSettings } from './RouterSettings.tsx'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

test('"Ask me which mate" flips back and says why when ttyld refuses it', async () => {
  const view: RouterView = { pick: null, auto: null, answer_ms: {}, ask: false }
  const bridge = {
    api: async (method: string, path: string) => {
      if (path === '/v1/agents') return []
      if (method === 'PATCH') throw new Error('ttyld is not running')
      return view
    },
  } as unknown as Bridge
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<RouterSettings bridge={bridge} />))
  const sw = () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Ask me which mate"]')!
  expect(sw().getAttribute('aria-checked')).toBe('false')
  await act(async () => sw().click())
  expect(sw().getAttribute('aria-checked')).toBe('false')
  expect(host.querySelector('.set-error')?.textContent).toBe('ttyld is not running')
  await act(async () => root.unmount())
  host.remove()
})
