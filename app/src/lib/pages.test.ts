import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { BLANK, __resetHeldPagesForTests, addPage, applyEvent, dropPages, faviconUrl, loadPages, pageLabel, removePage, sameRect, savePages, toUrl, type Pages } from './pages.ts'

describe('toUrl', () => {
  test('keeps a typed URL', () => {
    expect(toUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(toUrl('  http://localhost:3000 ')).toBe('http://localhost:3000/')
  })
  test('a local host is http, any other host https', () => {
    expect(toUrl('localhost:3000')).toBe('http://localhost:3000/')
    expect(toUrl('127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080/x')
    expect(toUrl('example.com')).toBe('https://example.com/')
    expect(toUrl('github.com/warpy-ai/ttyl')).toBe('https://github.com/warpy-ai/ttyl')
    expect(toUrl('devbox:8080')).toBe('https://devbox:8080/')
  })
  test('words search', () => {
    expect(toUrl('tauri child webview')).toBe('https://duckduckgo.com/?q=tauri%20child%20webview')
  })
  test('nothing is nothing', () => {
    expect(toUrl('   ')).toBeNull()
  })
  test('never another scheme', () => {
    expect(toUrl('javascript:alert(1)')).toStartWith('https://duckduckgo.com/')
    expect(toUrl('file:///etc/passwd')).toStartWith('https://duckduckgo.com/')
  })
})

test('faviconUrl', () => {
  expect(faviconUrl('https://example.com/a/b')).toBe('https://example.com/favicon.ico')
  expect(faviconUrl(BLANK)).toBeNull()
  expect(faviconUrl('nope')).toBeNull()
})

test('pageLabel: title, else host, else blank', () => {
  expect(pageLabel({ id: 'a', url: 'https://x.dev/p', title: ' Hi ' }, 'New tab')).toBe('Hi')
  expect(pageLabel({ id: 'a', url: 'https://x.dev/p' }, 'New tab')).toBe('x.dev')
  expect(pageLabel({ id: 'a', url: BLANK }, 'New tab')).toBe('New tab')
})

describe('page sets', () => {
  test('add opens after the given page and brings it in front', () => {
    let s = addPage({ pages: [], active: null }, 'https://a.dev/')
    const a = s.active!
    s = addPage(s, 'https://c.dev/')
    s = addPage(s, 'https://b.dev/', a)
    expect(s.pages.map((p) => p.url)).toEqual(['https://a.dev/', 'https://b.dev/', 'https://c.dev/'])
    expect(s.active).toBe(s.pages[1]!.id)
  })
  test('remove hands the front to a neighbour', () => {
    let s = addPage(addPage(addPage({ pages: [], active: null }, '1'), '2'), '3')
    const [p1, p2, p3] = s.pages
    s = removePage({ ...s, active: p2!.id }, p2!.id)
    expect(s.active).toBe(p3!.id)
    s = removePage(s, p3!.id)
    expect(s.active).toBe(p1!.id)
    expect(removePage(s, 'gone')).toBe(s)
  })
  test('events update their own page only', () => {
    const s = addPage({ pages: [], active: null }, 'https://a.dev/')
    const id = s.active!
    const titled = applyEvent(s, { kind: 'title', id, title: 'A' })
    expect(titled.pages[0]!.title).toBe('A')
    const moved = applyEvent(titled, { kind: 'load', id, url: 'https://a.dev/next', loading: true })
    expect(moved.pages[0]).toMatchObject({ url: 'https://a.dev/next', loading: true, title: undefined })
    expect(applyEvent(s, { kind: 'title', id: 'other', title: 'x' })).toBe(s)
    expect(applyEvent(s, { kind: 'popup', id, url: 'https://b.dev/' })).toBe(s)
  })
  test('sameRect ignores sub-pixel jitter', () => {
    expect(sameRect({ x: 1, y: 2, w: 3, h: 4 }, { x: 1.2, y: 2, w: 3, h: 4.3 })).toBe(true)
    expect(sameRect({ x: 1, y: 2, w: 3, h: 4 }, { x: 2, y: 2, w: 3, h: 4 })).toBe(false)
    expect(sameRect(null, { x: 1, y: 2, w: 3, h: 4 })).toBe(false)
  })
})

describe('remembered pages', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const store = new Map<string, string>()
  beforeAll(() =>
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    }),
  )
  afterAll(() => {
    if (had) Object.defineProperty(globalThis, 'localStorage', had)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  })
  beforeEach(() => {
    store.clear()
    __resetHeldPagesForTests()
  })
  test('a tab keeps its pages per mate, and forgets them when it closes', () => {
    const s = addPage(addPage({ pages: [], active: null }, 'https://a.dev/'), 'https://b.dev/')
    savePages('m1', 'surface:browser', s)
    expect(loadPages('m1', 'surface:browser')).toEqual(s)
    expect(loadPages('m2', 'surface:browser').pages).toEqual([])
    const closed: string[] = []
    const pages = { close: async (id: string) => void closed.push(id) } as unknown as Pages
    dropPages(pages, 'm1', 'surface:browser')
    expect(closed).toEqual(s.pages.map((p) => p.id))
    expect(loadPages('m1', 'surface:browser').pages).toEqual([])
  })
  test('a restart reads them back without their load state', () => {
    localStorage.setItem('ttyl.browser-pages.m3.surface:browser:2', JSON.stringify({ pages: [{ id: 'p1', url: 'https://a.dev/', title: 'A', loading: true }, { id: 'bad id!', url: 'x' }], active: 'p1' }))
    expect(loadPages('m3', 'surface:browser:2')).toEqual({ pages: [{ id: 'p1', url: 'https://a.dev/', title: 'A' }], active: 'p1' })
  })
})
