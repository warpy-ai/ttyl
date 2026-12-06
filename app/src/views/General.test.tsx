import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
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
  const bridge = {
    setLanguage: async (c: string) => void languages.push(c),
    openUrl: async () => {},
    openAtLogin: async () => atLogin,
    setOpenAtLogin: async (on: boolean) => void (atLogin = on),
  } as unknown as Bridge

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    languages.length = 0
    atLogin = false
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

  test('About no longer has the language picker', async () => {
    await act(async () => root.render(<About bridge={bridge} />))
    expect(host.querySelector('select')).toBeNull()
    expect(host.textContent).toContain('Credits')
  })
})
