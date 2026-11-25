import { describe, expect, test } from 'bun:test'
import { parseSources, searchTracker } from '../src/search.ts'

describe('parseSources', () => {
  test('reads the structured result first', () => {
    const structured = { query: 'q', results: [{ tool_use_id: 't', content: [{ title: 'A', url: 'https://a.dev/' }] }] }
    expect(parseSources('Links: []', structured)).toEqual([{ title: 'A', url: 'https://a.dev/' }])
  })

  test('reads the Links list from text blocks', () => {
    const content = [{ type: 'text', text: 'Web search results for query: "x"\n\nLinks: [{"title":"A [beta]","url":"https://a.dev/"},{"title":"B","url":"https://b.dev/"}]\n\nSummary' }]
    expect(parseSources(content).map((s) => s.title)).toEqual(['A [beta]', 'B'])
  })

  test('falls back to markdown links, keeps http(s) only and drops repeats', () => {
    const body = 'See [A](https://a.dev/) and [again](https://a.dev/) and [bad](javascript:alert(1)) and [ftp](ftp://x.dev/f)'
    expect(parseSources(body)).toEqual([{ title: 'A', url: 'https://a.dev/' }])
  })

  test('caps the list at twelve', () => {
    const links = Array.from({ length: 20 }, (_, i) => ({ title: `${i}`, url: `https://s${i}.dev/` }))
    expect(parseSources(`Links: ${JSON.stringify(links)}\n`)).toHaveLength(12)
  })
})

describe('searchTracker', () => {
  test('ignores other tools and results it did not see start', () => {
    const track = searchTracker()
    expect(track({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: {} }] } })).toEqual([])
    expect(track({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'zz', content: 'x' }] } })).toEqual([])
  })

  test('a refused search ends with no sources', () => {
    const track = searchTracker()
    track({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'WebSearch', input: { query: 'q' } }] } })
    expect(
      track({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'denied' }] } }),
    ).toEqual([{ type: 'search', id: 'a', query: 'q', status: 'done', sources: [] }])
  })
})
