import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { RouterView } from '../lib/types.ts'
import { RouterSettings } from './RouterSettings.tsx'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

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

test.each([true, false])('settings explain unavailable installed agents (eligible agent installed: %s)', async (eligible) => {
  const view: RouterView = { pick: eligible ? { agent: 'claude', model: 'haiku' } : null, auto: null, answer_ms: {}, ask: false }
  const agents = [
    { id: 'claude', label: 'Claude Code', maker: 'Anthropic', installed: eligible, effort: true, models: [{ id: 'haiku', label: 'Haiku', hint: '' }], router: true },
    { id: 'antigravity', label: 'Antigravity', maker: 'Google', installed: true, effort: false, models: [{ id: 'antigravity', label: 'Antigravity', hint: '' }], keeps_history: true, router: false },
  ]
  const bridge = {
    api: async (_method: string, path: string) => (path === '/v1/agents' ? agents : view),
  } as unknown as Bridge
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<RouterSettings bridge={bridge} />))
  const labels = [...host.querySelectorAll('option')].map((o) => o.textContent)
  expect(labels.includes('Claude Code · Haiku')).toBe(eligible)
  expect(labels.some((l) => l?.includes('Antigravity'))).toBe(false)
  const explanation = 'The Captain needs quick calls. Antigravity can run mates only.'
  expect(host.textContent).toContain(explanation)
  if (!eligible) expect(host.querySelector('[aria-label="Captain model"] button[title]')?.getAttribute('title')).toBe(explanation)
  await act(async () => root.unmount())
  host.remove()
})

test('"Now:" names the model alone, and the hint gives the wait and who gets the message after it', async () => {
  const view: RouterView = { pick: null, auto: { agent: 'claude', model: 'haiku' }, answer_ms: { claude: 2510 }, ask: true }
  const agents = [{ id: 'claude', label: 'Claude Code', maker: 'Anthropic', installed: true, effort: true, models: [{ id: 'haiku', label: 'Haiku 5.5', hint: '' }], router: true }]
  const bridge = { api: async (_method: string, path: string) => (path === '/v1/agents' ? agents : view) } as unknown as Bridge
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<RouterSettings bridge={bridge} />))
  const rows = [...host.querySelectorAll('.set-row')].map((r) => r.textContent)
  expect(rows).toContain('Now: Haiku 5.5Answers in about 2.5 s. The wait before a message goes to the mate you messaged last is 10 seconds.')
  expect(rows.some((r) => r?.startsWith('Ask me which mateOtherwise the message goes to the mate you messaged last.'))).toBe(true)
})
