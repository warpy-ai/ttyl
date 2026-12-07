import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ManageTab } from '../lib/bridge.ts'
import { pressOf } from '../lib/keys.ts'
import { SettingsNav, closesSettings, searchTabs } from './Manage.tsx'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

describe('the settings sidebar', () => {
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

  const show = (connected: boolean, picked: ManageTab[] = []) =>
    act(async () => root.render(<SettingsNav tab="look" setTab={(t) => picked.push(t)} connected={connected} />))
  const status = () => host.querySelector('[role="status"]')?.textContent
  const badge = () => host.querySelector('.set-up')

  test('says ttyld is running, with the green badge, while it answers', async () => {
    await show(true)
    expect(status()).toBe('Running')
    expect(badge()).not.toBeNull()
  })

  test('says ttyld is not running, without the badge, when it does not', async () => {
    await show(false)
    expect(status()).toBe('Not running')
    expect(badge()).toBeNull()
  })

  test('draws an icon before every tab, and a click picks that tab', async () => {
    const picked: ManageTab[] = []
    await show(true, picked)
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('.set-nav')]
    expect(tabs.length).toBe(13)
    for (const tab of tabs) expect(tab.firstElementChild?.tagName.toLowerCase()).toBe('svg')
    expect(tabs.find((b) => b.getAttribute('aria-current') === 'page')?.textContent).toBe('Look & feel')
    expect(tabs[0]!.textContent).toBe('General')
    await act(async () => tabs[1]!.click())
    expect(picked).toEqual(['workspaces'])
  })
  test('search finds pages by name first, then by a setting on them', () => {
    expect(searchTabs('tailscale')).toEqual(['phone', 'hosts'])
    expect(searchTabs('ro')).toEqual(['routines', 'profiles', 'router', 'workspaces'])
    expect(searchTabs('language')).toEqual(['general'])
    expect(searchTabs('  ')).toHaveLength(13)
    expect(searchTabs('zzz')).toEqual([])
  })
})

describe('closing settings from the keyboard', () => {
  const press = (k: string, on: HTMLElement) => {
    let ev!: KeyboardEvent
    on.addEventListener('keydown', (e) => (ev = e as KeyboardEvent), { once: true })
    on.dispatchEvent(new KeyboardEvent('keydown', { ...pressOf(k), bubbles: true }))
    return ev
  }

  test('Mod+W closes it even while a field has the keyboard; Esc there does not', () => {
    const field = document.createElement('input')
    const plain = document.createElement('div')
    document.body.append(field, plain)
    expect(closesSettings(press('Mod+W', field))).toBe(true)
    expect(closesSettings(press('Esc', field))).toBe(false)
    expect(closesSettings(press('Esc', plain))).toBe(true)
    field.remove()
    plain.remove()
  })
})
