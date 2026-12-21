import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AgentView } from '../lib/agents.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { Defaults } from '../lib/types.ts'
import { KEYS, platform, sendKey, setPlatformForTests, type Platform } from '../lib/keys.ts'
import type { UpdateCheck } from '../lib/updates.ts'
import { soundOn } from '../lib/sound.ts'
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
  let menuBar = true
  let loginRefusal: string | null = null
  let updates: { on: boolean; signed: boolean } = { on: true, signed: false }
  let check: UpdateCheck = { state: 'unsigned' }
  let resetReady = true
  const resets: string[] = []
  const agent = (id: string, installed = true): AgentView => ({ id, label: id, maker: '', installed, effort: false, models: [] })
  let agents: AgentView[] = []
  let saved: Defaults
  const bridge = {
    setLanguage: async (c: string) => void languages.push(c),
    openUrl: async () => {},
    appVersion: async () => '0.1.0',
    openAtLogin: async () => atLogin,
    setOpenAtLogin: (on: boolean) => (loginRefusal ? Promise.reject(loginRefusal) : Promise.resolve(void (atLogin = on))),
    menuBar: async () => menuBar,
    setMenuBar: async (on: boolean) => void (menuBar = on),
    pickFolder: async () => '/Users/me/code',
    updateAuto: async () => ({ ...updates }),
    updateSetAuto: async (on: boolean) => void (updates.on = on),
    updateCheck: async () => check,
    updateInstall: async () => {},
    resetReady: async () => ({ ready: resetReady }),
    resetMac: async (typed: string) => void resets.push(typed),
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
    updates = { on: true, signed: false }
    check = { state: 'unsigned' }
    resetReady = true
    resets.length = 0
    localStorage.clear()
    agents = [agent('claude'), agent('codex'), agent('cursor'), agent('gemini', false)]
    saved = { agent: 'claude', permission_mode: 'ask', clone_folder: null }
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    setPlatformForTests(home)
  })

  const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)
  const show = async (on: Platform, keys = true) => {
    setPlatformForTests(on)
    await act(async () => root.render(<General bridge={bridge} />))
    if (keys) await act(async () => button('View all')!.click())
  }
  const row = (words: string) => [...host.querySelectorAll('.set-keys li')].find((li) => li.textContent!.includes(words))!
  const caps = (words: string) => [...row(words).querySelectorAll('kbd')].map((k) => k.textContent)

  test('lists one row per entry in the key table, after View all', async () => {
    await show('mac', false)
    expect(host.querySelectorAll('.set-keys li').length).toBe(0)
    await act(async () => button('View all')!.click())
    expect(host.querySelectorAll('.set-keys li').length).toBe(KEYS.length)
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
    const box = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Open ttyl when you log in"]')!
    expect(box.getAttribute('aria-checked')).toBe('true')
    await act(async () => box.click())
    expect(box.getAttribute('aria-checked')).toBe('false')
    expect(atLogin).toBe(false)
  })

  test('interface sounds start off and the switch keeps the choice', async () => {
    await show('mac', false)
    const box = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Interface sounds"]')!
    expect(box.getAttribute('aria-checked')).toBe('false')
    expect(soundOn()).toBe(false)
    await act(async () => box.click())
    expect(box.getAttribute('aria-checked')).toBe('true')
    expect(soundOn()).toBe(true)
  })

  test('the menu bar switch hides the crescent through the shell', async () => {
    await show('mac')
    const box = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show ttyl in the menu bar"]')!
    expect(box.getAttribute('aria-checked')).toBe('true')
    await act(async () => box.click())
    expect(menuBar).toBe(false)
  })

  test('when the OS refuses the login switch, it flips back and says why', async () => {
    loginRefusal = 'Operation not permitted'
    await show('mac')
    const box = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Open ttyl when you log in"]')!
    await act(async () => box.click())
    expect(box.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('.set-error')!.textContent).toBe('Couldn’t switch it: Operation not permitted')
  })

  const agentButtons = () => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Agent for new mates"] button')]
  const agentOptions = () => agentButtons().map((o) => o.textContent)

  test('new mates start on an agent this Mac has: Claude, Codex or an ACP agent', async () => {
    await show('mac')
    expect(agentOptions()).toEqual(['claude', 'codex', 'cursor'])
    await act(async () => agentButtons()[2]!.click())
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

  const folder = () => host.querySelector<HTMLButtonElement>('[aria-label="Default folder for new workspaces"]')!

  test('the permissions and the clone folder for new work save to ttyld', async () => {
    await show('mac')
    const modes = host.querySelector<HTMLSelectElement>('select[aria-label="Permissions for new mates"]')!
    await act(async () => {
      modes.value = 'plan'
      modes.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(saved.permission_mode).toBe('plan')
    expect(folder().textContent).toContain('~/ttyl/repos')
    expect(button('Reset')).toBeUndefined()
    await act(async () => folder().click())
    expect(saved.clone_folder).toBe('/Users/me/code')
    expect(folder().textContent).toContain('~/code')
  })

  test('Reset clones into ~/ttyl/repos again', async () => {
    saved = { ...saved, clone_folder: '/Users/me/code' }
    await show('mac')
    await act(async () => button('Reset')!.click())
    expect(saved.clone_folder).toBeNull()
    expect(folder().textContent).toContain('~/ttyl/repos')
    expect(button('Reset')).toBeUndefined()
  })

  test('⌘Enter to send moves the background send to ⌥⌘Enter in the key list', async () => {
    await show('mac')
    expect(caps('Send')[0]).toBe('⏎')
    await act(async () => button('⌘ Enter')!.click())
    expect(sendKey()).toBe('mod-enter')
    expect(host.textContent).toContain('Enter makes a new line. ⌥⌘⏎ sends to the background.')
    await act(async () => button('Hide')!.click())
    await act(async () => button('View all')!.click())
    expect(caps('send it to the background')).toEqual(['⌥⌘⏎'])
    expect(caps('A new line')).toEqual(['⏎', '⇧⏎'])
  })

  test('without the updater key the switch stays off and says why', async () => {
    await show('mac', false)
    const box = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Install updates automatically"]')!
    expect([box.getAttribute('aria-checked'), box.disabled]).toEqual(['false', true])
    expect(host.textContent).toContain('Updates need a signed release; see docs/RELEASING.md.')
    await act(async () => root.render(<About bridge={bridge} />))
    expect(host.textContent).toContain('Updates need a signed release')
    expect(button('Check again')).toBeUndefined()
  })

  test('with the key, the switch saves and About checks the feed', async () => {
    updates = { on: true, signed: true }
    check = { state: 'current', version: '0.1.0' }
    await show('mac', false)
    const box = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Install updates automatically"]')!
    expect(box.getAttribute('aria-checked')).toBe('true')
    await act(async () => box.click())
    expect(updates.on).toBe(false)
    await act(async () => root.render(<About bridge={bridge} />))
    expect(host.textContent).toContain('ttyl is up to date')
    expect(host.textContent).toContain('Checked just now')
    check = { state: 'available', version: '0.2.0' }
    await act(async () => button('Check again')!.click())
    expect(host.textContent).toContain('ttyl 0.2.0 is ready')
    expect(button('Install and restart')).toBeDefined()
  })

  test('when Install finds nothing newer, About checks the feed again', async () => {
    updates = { on: true, signed: true }
    check = { state: 'available', version: '0.2.0' }
    await act(async () => root.render(<About bridge={bridge} />))
    check = { state: 'current', version: '0.1.0' }
    await act(async () => button('Install and restart')!.click())
    expect(host.textContent).toContain('ttyl is up to date')
  })

  test('Privacy says ttyl sends no usage data, with nothing to switch', async () => {
    await show('mac', false)
    expect(host.textContent).toContain('ttyl sends no usage data')
    expect(host.querySelector('[role="switch"][aria-label*="usage"]')).toBeNull()
  })

  test('Reset this Mac waits for a typed "reset"', async () => {
    await act(async () => root.render(<About bridge={bridge} />))
    await act(async () => button('Reset…')!.click())
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Type reset to confirm"]')!
    const go = () => [...host.querySelectorAll<HTMLButtonElement>('button.danger')].find((b) => b.textContent === 'Reset this Mac')!
    expect(go().disabled).toBe(true)
    const props = Object.entries(field).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'Reset' } }))
    expect(go().disabled).toBe(false)
    await act(async () => go().click())
    expect(resets).toEqual(['Reset'])
  })

  test('a dev build points at the script instead', async () => {
    resetReady = false
    await act(async () => root.render(<About bridge={bridge} />))
    expect(button('Reset…')!.disabled).toBe(true)
    expect(host.textContent).toContain('From a checkout, run scripts/reset-local.sh.')
  })

  test('About no longer has the language picker', async () => {
    await act(async () => root.render(<About bridge={bridge} />))
    expect(host.querySelector('select')).toBeNull()
    expect(host.textContent).toContain('Credits')
  })
})
