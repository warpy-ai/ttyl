import { expect, test } from 'bun:test'
import { toContributions } from './TeamActivity.tsx'
import { searchLabel, siteLetter, toSources } from './Search.tsx'

test('activity fills every day from a Sunday to today', () => {
  const today = new Date(2026, 10, 25) // a Wednesday
  const days = toContributions({ days: [{ date: '2026-11-24', count: 3 }], repos: [] }, today, 2)
  expect(new Date(`${days[0]!.date}T00:00:00`).getDay()).toBe(0)
  expect(days.at(-1)!.date).toBe('2026-11-25')
  expect(days).toHaveLength(7 + 4)
  expect(days.find((d) => d.date === '2026-11-24')).toEqual({ date: '2026-11-24', count: 3, level: 2 })
})

test('search sources keep http(s) links only', () => {
  const s = toSources({
    query: 'q',
    status: 'done',
    sources: [
      { title: ' A ', url: 'https://a.dev/' },
      { title: 'bad', url: 'javascript:alert(1)' },
      { title: '', url: 'http://b.dev/' },
    ],
  })
  expect(s.map((x) => [x.title, x.url, x.site])).toEqual([
    ['A', 'https://a.dev/', 'a.dev'],
    ['http://b.dev/', 'http://b.dev/', 'b.dev'],
  ])
})

test('the header names the query, running or done', () => {
  expect(searchLabel({ query: 'bun 1.3', status: 'done', sources: [] })).toBe('Searched “bun 1.3”')
  expect(searchLabel({ query: 'bun 1.3', status: 'searching', sources: [] })).toBe('Searching “bun 1.3”')
})

test("a source's tile shows its site's own name", () => {
  expect(['tauri.app', 'github.com', 'developer.apple.com', 'localhost'].map(siteLetter)).toEqual(['T', 'G', 'A', 'L'])
})
