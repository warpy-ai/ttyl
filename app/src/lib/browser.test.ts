import { describe, expect, test } from 'bun:test'
import { addressParts, browserTile, browserTileOf, fit, toPage } from './browser.ts'
import { pageModifiers, pageTakes, setPlatformForTests } from './keys.ts'

describe('the browser panel', () => {
  test('the page fits its box and a click lands in page pixels', () => {
    const v = fit(1280, 800, 640, 600)
    expect(v).toEqual({ x: 0, y: 0, w: 640, h: 400, scale: 0.5 })
    expect(toPage(100, 50, v.scale)).toEqual({ x: 200, y: 100 })
    const tall = fit(390, 844, 800, 422)
    expect(tall.scale).toBe(0.5)
    expect(tall.x).toBe((800 - 195) / 2)
  })

  test('the address shows the host apart from the rest', () => {
    expect(addressParts('http://localhost:4321/')).toEqual({ host: 'localhost:4321', rest: '/' })
    expect(addressParts('https://x.dev/a?b#c')).toEqual({ host: 'x.dev', rest: '/a?b#c' })
    expect(addressParts('about:blank')).toEqual({ host: '', rest: '' })
    expect(addressParts('data:text/html,hi')).toEqual({ host: '', rest: 'data:text/html,hi' })
  })

  test('app shortcuts stay with the app; editing keys go to the page', () => {
    setPlatformForTests('mac')
    const k = (key: string, metaKey = false, ctrlKey = false) => ({ key, metaKey, ctrlKey })
    expect(pageTakes(k('a'))).toBe(true)
    expect(pageTakes(k('a', true))).toBe(true)
    expect(pageTakes(k('k', true))).toBe(false)
    expect(pageTakes(k('1', false, true))).toBe(false)
    expect(pageTakes(k('a', false, true))).toBe(false)
    expect(pageModifiers({ altKey: true, ctrlKey: false, metaKey: true, shiftKey: true })).toBe(13)
  })

  test("a panel's tile id names its workspace", () => {
    expect(browserTileOf(browserTile(3))).toBe(3)
    expect(browserTileOf('c_demo1')).toBeNull()
  })
})
