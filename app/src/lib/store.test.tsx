import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Shell } from './bridge.ts'
import { useWorkspaceList } from './store.ts'
import type { StreamEvent, WorkspaceView } from './types.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const WS = [{ n: 1, name: 'ttyl' }, { n: 6, name: 'college' }] as WorkspaceView[]

test('a window that opened before ttyld was up loads the workspaces when it connects', async () => {
  let up = false
  const conn = new Set<(up: boolean) => void>()
  const bridge = {
    api: (method: string, path: string) =>
      method === 'GET' && path === '/v1/workspaces' && up ? Promise.resolve(WS) : Promise.reject(new Error("couldn't find ttyld")),
    onEvent: (_cb: (ev: StreamEvent) => void) => () => {},
    onConnection: (cb: (up: boolean) => void) => {
      conn.add(cb)
      return () => conn.delete(cb)
    },
  } as unknown as Shell

  let seen = new Map<number, WorkspaceView>()
  function Probe() {
    seen = useWorkspaceList(bridge)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  expect(seen.size).toBe(0)

  up = true
  await act(async () => conn.forEach((cb) => cb(true)))
  expect([...seen.values()].map((w) => w.name)).toEqual(['ttyl', 'college'])

  await act(async () => root.unmount())
  expect(conn.size).toBe(0)
})
