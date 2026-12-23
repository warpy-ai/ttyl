import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView, TermView } from '../lib/types.ts'
import { SignIn } from './SignIn.tsx'

let root: Root
let host: HTMLElement
beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
afterAll(() => GlobalRegistrator.unregister())

const mate = { id: 'c_1', model: null, sign_in: 'claude auth login' } as unknown as MateView
const login = (exited: number | null) => ({ id: 't_1', mate_id: 'c_1', kind: 'login', title: 'claude auth login', exited }) as unknown as TermView

function card(refuse?: string) {
  const calls: [string, string, unknown?][] = []
  const attached: string[] = []
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => {
      calls.push(body === undefined ? [method, path] : [method, path, body])
      if (refuse) throw new Error(refuse)
    },
    termAttach: (id: string) => (attached.push(id), () => {}),
    termWrite: () => {},
  } as unknown as Bridge
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return { calls, attached, show: (term?: TermView) => act(async () => root.render(<SignIn bridge={bridge} mate={mate} term={term} />)) }
}
const button = () => host.querySelector('button')!
const press = () => act(async () => button().click())

test('says who is signed out and what it will run, and runs nothing until asked', async () => {
  const { calls, show } = card()
  await show()
  expect(host.textContent).toContain('is signed out')
  expect(host.querySelector('code')?.textContent).toBe('claude auth login')
  expect(calls).toEqual([])
  await press()
  expect(calls).toEqual([['POST', '/v1/mates/c_1/terms', { kind: 'login', cols: 90, rows: 12 }]])
})

test('shows the terminal while it runs, and Cancel closes it', async () => {
  const { calls, attached, show } = card()
  await show(login(null))
  expect(host.querySelector('.sign-in-term .xterm')).not.toBeNull()
  expect(attached).toEqual(['t_1'])
  expect(button().textContent).toBe('Cancel')
  await press()
  expect(calls).toEqual([['DELETE', '/v1/terms/t_1']])
})

test('one that failed stays to be read, with another try', async () => {
  const { show } = card()
  await show(login(1))
  expect(host.querySelector('.sign-in-term')).not.toBeNull()
  expect(button().textContent).toBe('Try again')
})

test('one that worked gives way to the check, also once its terminal is gone', async () => {
  const { show } = card()
  await show(login(0))
  await show()
  expect(host.querySelector('.sign-in-term')).toBeNull()
  expect(host.textContent).toContain('Checking the sign-in…')
  expect(button().disabled).toBe(true)
})

test('says why it could not start', async () => {
  const { show } = card('Install Claude Code first')
  await show()
  await press()
  expect(host.querySelector('[role=alert]')?.textContent).toBe('Install Claude Code first')
})
