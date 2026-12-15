import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { Hosts } from '../lib/hosts.ts'
import type { DaemonState } from '../lib/store.ts'
import type { MateView, PeerView, StreamEvent } from '../lib/types.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterAll(() => {
  GlobalRegistrator.unregister()
})

function peer(id: string, over: Partial<PeerView> = {}): PeerView {
  return { id, name: id, address: `${id}.tail.ts.net`, port: 37130, online: true, mates: 0, queued: 0, added_at: 0, ...over }
}

function mate(n: number, host?: string, over: Partial<MateView> = {}): MateView {
  return {
    id: host ? `${host}:c${n}` : `c${n}`,
    number: n,
    name: `m${n}`,
    profile: 'default',
    slot: n,
    status: 'waiting',
    status_note: null,
    suggested_name: null,
    unread: 0,
    window: null,
    created_at: 0,
    status_since: 0,
    ...(host ? { host } : {}),
    ...over,
  }
}

const hosts: Hosts = {
  here: { name: 'studio', mates: 1, max_mates: 8, mode: 'always' } as Hosts['here'],
  peers: [peer('linux-box', { online: true }), peer('mac-mini', { online: false })],
}

function dragEvent(type: string, mateId: string) {
  const store = new Map<string, string>([['text/plain', mateId]])
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    dataTransfer: { setData(k: string, v: string): void; getData(k: string): string; effectAllowed: string; dropEffect: string }
  }
  ev.dataTransfer = {
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
    effectAllowed: 'move',
    dropEffect: 'move',
  }
  return ev
}

describe('HostsPanel drag-to-move', () => {
  test('dragging a mate onto an online peer invokes onMove', async () => {
    const { HostsPanel } = await import('./HostsPanel.tsx')
    const moves: [string, string][] = []
    const m1 = mate(1)
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    await act(async () =>
      root.render(
        <HostsPanel
          hosts={hosts}
          mates={[m1]}
          now={Date.now()}
          onPick={() => {}}
          onMove={async (m, hostId) => {
            moves.push([m.id, hostId])
          }}
          onClose={() => {}}
          onSettings={() => {}}
        />,
      ),
    )

    const row = el.querySelector('.fleet-row')!
    expect(row.getAttribute('draggable')).toBe('true')
    const targetSection = el.querySelector('section[aria-label="linux-box"]')!

    await act(async () => {
      row.dispatchEvent(dragEvent('dragstart', m1.id))
    })
    await act(async () => {
      targetSection.dispatchEvent(dragEvent('dragover', m1.id))
    })
    expect(targetSection.className).toContain('drop-over')
    await act(async () => {
      targetSection.dispatchEvent(dragEvent('drop', m1.id))
    })

    expect(moves).toEqual([['c1', 'linux-box']])
    await act(async () => root.unmount())
    el.remove()
  })

  test('dropping onto an offline host or the same host does nothing', async () => {
    const { HostsPanel } = await import('./HostsPanel.tsx')
    const moves: [string, string][] = []
    const m1 = mate(1)
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    await act(async () =>
      root.render(
        <HostsPanel
          hosts={hosts}
          mates={[m1]}
          now={Date.now()}
          onPick={() => {}}
          onMove={async (m, hostId) => {
            moves.push([m.id, hostId])
          }}
          onClose={() => {}}
          onSettings={() => {}}
        />,
      ),
    )

    const row = el.querySelector('.fleet-row')!
    const offlineSection = el.querySelector('section[aria-label="mac-mini"]')!
    const sameSection = el.querySelector('section[aria-label="studio"]')!

    await act(async () => {
      row.dispatchEvent(dragEvent('dragstart', m1.id))
      offlineSection.dispatchEvent(dragEvent('dragover', m1.id))
      offlineSection.dispatchEvent(dragEvent('drop', m1.id))
      sameSection.dispatchEvent(dragEvent('dragover', m1.id))
      sameSection.dispatchEvent(dragEvent('drop', m1.id))
    })

    expect(offlineSection.className).not.toContain('drop-over')
    expect(sameSection.className).not.toContain('drop-over')
    expect(moves).toEqual([])
    await act(async () => root.unmount())
    el.remove()
  })

  test('shows error message when move fails', async () => {
    const { HostsPanel } = await import('./HostsPanel.tsx')
    const m1 = mate(1)
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    await act(async () =>
      root.render(
        <HostsPanel
          hosts={hosts}
          mates={[m1]}
          now={Date.now()}
          onPick={() => {}}
          onMove={async () => {
            throw new Error('linux-box is offline')
          }}
          onClose={() => {}}
          onSettings={() => {}}
        />,
      ),
    )

    const row = el.querySelector('.fleet-row')!
    const targetSection = el.querySelector('section[aria-label="linux-box"]')!

    await act(async () => {
      row.dispatchEvent(dragEvent('dragstart', m1.id))
      targetSection.dispatchEvent(dragEvent('drop', m1.id))
    })

    expect(el.querySelector('[role="status"]')?.textContent).toBe('linux-box is offline')
    await act(async () => root.unmount())
    el.remove()
  })
})

describe('Box mate menu Move to host…', () => {
  test('opens host list and calls POST /v1/mates/{id}/move', async () => {
    const { Box } = await import('./Box.tsx')
    const calls: [string, string, unknown][] = []
    const opened: string[] = []
    const listeners = new Set<(ev: StreamEvent) => void>()
    const api = async (method: string, path: string, body?: unknown) => {
      calls.push([method, path, body])
      if (path === '/v1/hosts') return hosts.peers
      if (path === '/v1/host') return hosts.here
      if (method === 'POST' && path === '/v1/mates/c1/move') return mate(1, 'linux-box')
      return []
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
            ? (id: string) => void opened.push(id)
            : k === 'onEvent'
              ? (cb: (ev: StreamEvent) => void) => (listeners.add(cb), () => void listeners.delete(cb))
              : k === 'then'
                ? undefined
                : () => noop,
    })
    const m1 = mate(1)
    const state: DaemonState = { mates: [m1], helpers: [], approvals: [], merges: [], connected: true, rosters: new Map() }
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    const pane = { tabs: null, body: null, stream: true, showStream() {} }
    await act(async () => root.render(<Box bridge={bridge} state={state} mateId="c1" focused={false} expanded={false} focusMode={false} pane={pane} />))
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))))

    const moreBtn = el.querySelector<HTMLButtonElement>('button[aria-label="More"]')!
    await act(async () => moreBtn.click())

    const moveBtn = [...el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('Move to host'))!
    expect(moveBtn).toBeDefined()
    await act(async () => moveBtn.click())

    const items = [...el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    const linuxBtn = items.find((b) => b.textContent?.includes('linux-box'))!
    const miniBtn = items.find((b) => b.textContent?.includes('mac-mini'))!
    expect(linuxBtn.disabled).toBe(false)
    expect(miniBtn.disabled).toBe(true)

    await act(async () => linuxBtn.click())
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))))

    expect(calls).toContainEqual(['POST', '/v1/mates/c1/move', { host: 'linux-box' }])
    expect(opened).toContain('linux-box:c1')

    await act(async () => root.unmount())
    el.remove()
  })
})
