import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView, WorkspaceView } from '../lib/types.ts'
import { RoutinesOverview, WorkspaceRoutines } from './Routines.tsx'

// The routine form as "New routine…" opens it, against a stand-in for ttyld
// that has no routines yet and records what the form sends.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const mate = (number: number, name: string, workspace: number) => ({ id: `c_${number}`, number, name, workspace, status: 'waiting' }) as unknown as MateView
// pm and eng are workspace 2's; ops is workspace 1's.
const MATES = [mate(1, 'ops', 1), mate(4, 'pm', 2), mate(7, 'eng', 2)]
const WORKSPACES = [{ n: 1, name: 'home' }, { n: 2, name: 'shop' }] as WorkspaceView[]

function fakeTtyld() {
  const sent: [string, string, unknown][] = []
  const bridge = {
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET' && path === '/v1/routines') return Promise.resolve([])
      if (method === 'GET' && path === '/v1/profiles') return Promise.resolve([{ name: 'default' }])
      if (method === 'GET' && path === '/v1/workspaces') return Promise.resolve(WORKSPACES)
      sent.push([method, path, body])
      return Promise.resolve(null)
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
    showManage: async () => {},
  } as unknown as Bridge
  return { bridge, sent }
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const mateField = () => host.querySelector<HTMLInputElement>('.routine-form .at input')!
const workspacePicker = () => [...host.querySelectorAll('.routine-form label')].find((l) => l.querySelector('span')?.textContent === 'Workspace') ?? null
const suggested = () => [...host.querySelectorAll('.routine-form datalist option')].map((o) => o.getAttribute('value'))

/** Types into `el` through its onChange: happy-dom's input event doesn't always reach React (lib/keys.test.ts). */
async function type(el: HTMLTextAreaElement, value: string) {
  const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
  await act(async () => props.onChange({ target: { value } }))
}

describe('New routine…', () => {
  test("from a mate's menu: the workspace and the mate are fixed, and it saves for them", async () => {
    const { bridge, sent } = fakeTtyld()
    await act(async () => root.render(<WorkspaceRoutines bridge={bridge} workspace={2} mates={MATES} schedule={{ mate: 'pm', at: 1 }} />))
    await settle()
    expect(workspacePicker()).toBeNull()
    expect(mateField().value).toBe('pm')
    expect(mateField().readOnly).toBe(true)
    expect(mateField().hasAttribute('list')).toBe(false)

    await type(host.querySelector('textarea')!, 'Draft the roadmap.')
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await settle()
    expect(sent).toEqual([['POST', '/v1/routines', { mate: 'pm', profile: 'default', schedule: '0 8 * * 1-5', prompt: 'Draft the roadmap.', workspace: 2 }]])
  })

  test("from a workspace's menu: the workspace is fixed, and the mate is any of its own", async () => {
    const { bridge } = fakeTtyld()
    await act(async () => root.render(<WorkspaceRoutines bridge={bridge} workspace={2} mates={MATES} schedule={{ at: 1 }} />))
    await settle()
    expect(workspacePicker()).toBeNull()
    expect(mateField().value).toBe('')
    expect(mateField().readOnly).toBe(false)
    expect(mateField().hasAttribute('list')).toBe(true)
    expect(suggested()).toEqual(['pm', 'eng'])
  })

  test('from Settings → Routines: both the workspace and the mate can be picked', async () => {
    const { bridge } = fakeTtyld()
    await act(async () => root.render(<RoutinesOverview bridge={bridge} mates={MATES} workspace={1} onChange={() => {}} />))
    await settle()
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'New routine')!.click())
    await settle()
    expect(workspacePicker()).not.toBeNull()
    expect(mateField().readOnly).toBe(false)
    expect(suggested()).toEqual(['ops'])
  })
})
