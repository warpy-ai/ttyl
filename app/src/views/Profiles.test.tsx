import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { Defaults, ProfileView } from '../lib/types.ts'
import { Profiles } from './Profiles.tsx'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const profile = (name: string, over: Partial<ProfileView> = {}): ProfileView => ({ name, open: 0, routines: 0, path: `~/ttyl/profiles/${name}`, mode: 'subscription', key_set: false, ...over })

/** A stand-in for ttyld that records every change the page asks for. */
function fakeTtyld(profiles: ProfileView[]) {
  const sent: [string, string, unknown][] = []
  let defaults: Defaults = { agent: 'claude', permission_mode: 'ask', clone_folder: null, profile: 'default' }
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => {
      if (method !== 'GET') sent.push([method, path, body])
      if (path === '/v1/profiles') return profiles
      if (path === '/v1/defaults') {
        if (method === 'PUT') defaults = body as Defaults
        return { ...defaults }
      }
      return null
    },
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
const pick = async (label: string, value: string) => {
  const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
  await act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('New mates start in', () => {
  test('lists every profile and saves the pick with the other defaults', async () => {
    const { bridge, sent } = fakeTtyld([profile('default'), profile('work')])
    await act(async () => root.render(<Profiles bridge={bridge} version={0} />))
    await settle()
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="New mates start in"]')!
    expect([...select.options].map((o) => o.value)).toEqual(['default', 'work'])
    expect(select.value).toBe('default')
    await pick('New mates start in', 'work')
    await settle()
    expect(sent).toEqual([['PUT', '/v1/defaults', { agent: 'claude', permission_mode: 'ask', clone_folder: null, profile: 'work' }]])
  })
})
