import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AgentView } from '../lib/agents.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { Defaults } from '../lib/types.ts'
import { KEYS, platform, setPlatformForTests, type Platform } from '../lib/keys.ts'
import { About } from './About.tsx'
import { General } from './General.tsx'

const home = platform

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

describe('the General settings page', () => {
  let host: HTMLElement
  let root: Root
  const languages: string[] = []
  let atLogin = false
  let loginRefusal: string | null = null
  const agent = (id: string, installed = true): AgentView => ({ id, label: id, maker: '', installed, effort: false, models: [] })
  let agents: AgentView[] = []
  let saved: Defaults
  const bridge = {
    setLanguage: async (c: string) => void languages.push(c),
    openUrl: async () => {},
    openAtLogin: async () => atLogin,
    setOpenAtLogin: (on: boolean) => (loginRefusal ? Promise.reject(loginRefusal) : Promise.resolve(void (atLogin = on))),
    pickFolder: async () => '/Users/me/code',
    api: async (method: string, path: string, body?: Defaults) => {
      if (path === '/v1/agents') return agents
      if (method === 'PUT') saved = body!
      return saved
    },
  } as unknown as Bridge

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    languages.length = 0
    atLogin = false
    loginRefusal = null
    agents = [agent('claude'), agent('codex'), agent('cursor'), agent('gemini', false)]
    saved = { agent: 'claude', permission_mode: 'ask', clone_folder: null }
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    setPlatformForTests(home)
  })

  const show = (on: Platform) => (setPlatformForTests(on), act(async () => root.render(<General bridge={bridge} />)))
  const row = (words: string) => [...host.querySelectorAll('.shortcuts li')].find((li) => li.textContent!.includes(words))!
  const caps = (words: string) => [...row(words).querySelectorAll('kbd')].map((k) => k.textContent)

  test('lists one row per entry in the key table', async () => {
    await show('mac')
    expect(host.querySelectorAll('.shortcuts li').length).toBe(KEYS.length)
  })

  test('spells keys as the Mac does, a run of digits as one cap, and links as their text', async () => {
    await show('mac')
    expect(caps('mate on that key')).toEqual(['⌘1–⌘9'])
    expect(row('undo its route').textContent).toContain('Otherwise ⌘Z undoes typing')
    expect(row('as a steer').textContent).toContain('(see Stopping and the queue)')
  })

  test('off a Mac, two keys that read the same show once', async () => {
    await show('linux')
    expect(caps('Tick every project')).toEqual(['Ctrl+A'])
    expect(caps('mate on that key')).toEqual(['Ctrl+1–Ctrl+9'])
  })

  test('the language picker saves the choice through the shell', async () => {
    await show('mac')
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!
    await act(async () => {
      select.value = 'en'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(languages).toEqual(['en'])
  })

  test('the login switch shows the saved state and saves through the shell', async () => {
    atLogin = true
    await show('mac')
    const box = host.querySelector<HTMLInputElement>('input[aria-label="Open ttyl at login"]')!
    expect(box.checked).toBe(true)
    await act(async () => box.click())
    expect(box.checked).toBe(false)
    expect(atLogin).toBe(false)
  })

  test('when the OS refuses the login switch, it flips back and says why', async () => {
    loginRefusal = 'Operation not permitted'
    await show('mac')
    const box = host.querySelector<HTMLInputElement>('input[aria-label="Open ttyl at login"]')!
    await act(async () => box.click())
    expect(box.checked).toBe(false)
    expect(host.querySelector('.manage-error')!.textContent).toBe('Couldn’t switch it: Operation not permitted')
  })

  const agentOptions = () => [...host.querySelector<HTMLSelectElement>('select[aria-label="Agent for new mates"]')!.options].map((o) => o.value)

  test('new mates start on an agent this Mac has: Claude, Codex or an ACP agent', async () => {
    await show('mac')
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Agent for new mates"]')!
    expect(agentOptions()).toEqual(['claude', 'codex', 'cursor'])
    await act(async () => {
      select.value = 'cursor'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(saved).toEqual({ agent: 'cursor', permission_mode: 'ask', clone_folder: null })
  })

  test.each([
    ['claude', ['claude', 'codex', 'cursor']],
    ['gemini', ['claude', 'codex', 'cursor', 'gemini']],
  ])('the default agent shows once, installed or not (%s)', async (on, shown) => {
    agents = [agent('claude', false), agent('codex'), agent('cursor'), agent('gemini', false)]
    saved = { ...saved, agent: on }
    await show('mac')
    expect(agentOptions()).toEqual(shown)
  })

  const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('.new-defaults button')].find((b) => b.textContent === text)

  test('the permissions and the clone folder for new work save to ttyld', async () => {
    await show('mac')
    const plan = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Permissions for new mates"] button')].find((b) => b.textContent === 'Plan only')!
    await act(async () => plan.click())
    expect(saved.permission_mode).toBe('plan')
    expect(host.querySelector('.new-defaults')!.textContent).toContain('~/ttyl/repos')
    expect(button('Reset')).toBeUndefined()
    await act(async () => button('Choose…')!.click())
    expect(saved.clone_folder).toBe('/Users/me/code')
    expect(host.querySelector('.new-defaults')!.textContent).toContain('~/code')
  })

  test('Reset clones into ~/ttyl/repos again', async () => {
    saved = { ...saved, clone_folder: '/Users/me/code' }
    await show('mac')
    await act(async () => button('Reset')!.click())
    expect(saved.clone_folder).toBeNull()
    expect(host.querySelector('.new-defaults')!.textContent).toContain('~/ttyl/repos')
    expect(button('Reset')).toBeUndefined()
  })

  test('About no longer has the language picker', async () => {
    await act(async () => root.render(<About bridge={bridge} />))
    expect(host.querySelector('select')).toBeNull()
    expect(host.textContent).toContain('Credits')
  })
})
