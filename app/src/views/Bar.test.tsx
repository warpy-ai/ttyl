import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { ApprovalView, MateView } from '../lib/types.ts'
import { platform, setPlatformForTests } from '../lib/keys.ts'

// The bar's strip names only the tool. Allow answers for the whole command,
// so there it opens the mate's box, where the card shows all of it (#472).

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const ASK = { id: 'a1', mate_id: 'c1', tool_name: 'Bash', description: null, input_preview: 'git status; rm -rf ~/x', created_at: 0 } as unknown as ApprovalView

/** The input bar addressed to c1, which waits on ASK with its box out of sight. */
async function openBar() {
  const { Bar } = await import('./Bar.tsx')
  // What the bar sends to ttyld, and the boxes it opens.
  const calls: string[] = []
  // ttyld has nothing to list, and no usage yet.
  const api = async (method: string, path: string, body?: unknown) => {
    if (method !== 'GET') return void calls.push(`${method} ${path} ${JSON.stringify(body)}`)
    return path === '/v1/usage' ? null : []
  }
  const noop: (() => void) & { then(r: (v: undefined) => void): void; catch(): unknown } = Object.assign(() => {}, {
    then: (r: (v: undefined) => void) => r(undefined),
    catch: () => noop,
  })
  const bridge = new Proxy({} as Bridge, {
    get: (_, k) =>
      k === 'api'
        ? api
        : k === 'openBox'
          ? (id: string, opts?: { focus?: boolean }) => (calls.push(`openBox ${id} ${JSON.stringify(opts ?? {})}`), noop)
          : k === 'voiceState'
            ? async () => ({ mode: 'off', live: false })
            : k === 'then'
              ? undefined
              : () => noop,
  })
  const now = Date.now()
  const mate = { id: 'c1', number: 1, name: 'eng', profile: 'eng', slot: 0, status: 'ask', status_note: null, suggested_name: null, unread: 0, window: null, created_at: now - 60_000, status_since: now, workspace: 1 } as MateView
  const state: DaemonState = { mates: [mate], helpers: [], approvals: [ASK], merges: [], connected: true, rosters: new Map() }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Bar bridge={bridge} state={state} target={[{ kind: 'mate', id: 'c1' }]} setTarget={() => {}} />))
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
  return {
    host,
    calls,
    strip: () => host.querySelector('.ask-strip')!,
    button: (name: string) => [...host.querySelectorAll('.ask-strip button')].find((x) => x.textContent?.includes(name)) as HTMLButtonElement | undefined,
    close: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}

async function onMac(run: () => Promise<void>) {
  const desktop = platform
  setPlatformForTests('mac')
  try {
    await run()
  } finally {
    setPlatformForTests(desktop)
  }
}

test("the strip's Allow opens the full card instead of allowing", () =>
  onMac(async () => {
    const b = await openBar()
    expect(b.strip().textContent).not.toContain('rm -rf')
    await act(async () => b.button('Allow')!.click())
    expect(b.calls).toEqual(['openBox c1 {"focus":true}'])
    await b.close()
  }))

test('its key opens the full card too, and Deny stays one step', () =>
  onMac(async () => {
    const b = await openBar()
    const field = b.host.querySelector('textarea')!
    field.focus()
    await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })))
    expect(b.calls).toEqual(['openBox c1 {"focus":true}'])
    await act(async () => b.button('Deny')!.click())
    expect(b.calls.at(-1)).toBe('POST /v1/approvals/a1 {"behavior":"deny"}')
    await b.close()
  }))
