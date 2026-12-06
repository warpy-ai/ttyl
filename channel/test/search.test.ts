import { describe, expect, test } from 'bun:test'
import { acpSearchTracker, codexSearch, parseSources, searchTracker, type SearchRequest, type Source } from '../src/search.ts'
import recorded from './fixtures/web-search.json'

const Q = 'Bun 1.3 release notes'
const searching = (id: string): SearchRequest => ({ type: 'search', id, query: Q, status: 'searching', sources: [] })
const done = (id: string, sources: Source[] = []): SearchRequest => ({ type: 'search', id, query: Q, status: 'done', sources })
const acp = (updates: unknown[]) => {
  const track = acpSearchTracker()
  return updates.flatMap((u) => track.update(u))
}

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

describe('codexSearch', () => {
  const [started, completed] = recorded.codex.notifications.map((n) => n.params.item)

  test('a search is one frame once it ends, with the results Codex found', () => {
    expect(codexSearch(started)).toBeNull()
    expect(codexSearch(completed)).toEqual(
      done(completed!.id, [
        { title: 'Blog | Bun', url: 'https://bun.com/blog' },
        { title: 'Bun 1.3 | Bun Blog', url: 'https://bun.com/blog/bun-v1.3' },
        { title: 'Bun 1.3 | Bun Blog', url: 'https://bun.sh/blog/bun-v1.3' },
        { title: 'Bun v1.4.1 | Bun Blog', url: 'https://bun.sh/blog/release-notes/bun-v1.4.1' },
        { title: 'Bun v1.3.13 | Bun Blog', url: 'https://bun.com/blog/bun-v1.3.13' },
      ]),
    )
  })

  test('opening a page is no search', () => {
    expect(codexSearch(recorded.codex.openPage)).toBeNull()
  })
})

describe('acpSearchTracker', () => {
  test('Antigravity, Gemini CLI and Cursor say what they searched for but not what they found', () => {
    for (const agent of [recorded.antigravity, recorded.gemini, recorded.cursor]) {
      const id = agent.updates[0]!.toolCallId
      expect(acp(agent.updates)).toEqual([searching(id), done(id)])
    }
  })

  test("OpenCode names its query once it runs, and its sources are Exa's results", () => {
    expect(acp(recorded.opencode.updates)).toEqual([
      searching('call_ws1'),
      done('call_ws1', [
        { title: 'Bun 1.3 | Bun Blog', url: 'https://bun.com/blog/bun-v1.3' },
        { title: 'Bun v1.3', url: 'https://github.com/oven-sh/bun/releases/tag/bun-v1.3.0' },
        { title: 'WhatChanged', url: 'https://whatchanged.sh/library/bun/bun-v1.3.0' },
      ]),
    ])
  })

  test("Exa's results read the same with Windows line ends", () => {
    const crlf = JSON.parse(JSON.stringify(recorded.opencode.updates).replaceAll('\\n', '\\r\\n'))
    expect(acp(crlf)).toEqual(acp(recorded.opencode.updates))
  })

  test('a grep or a code search of kind search is no web search', () => {
    expect(acp([recorded.gemini.grep, recorded.cursor.semanticSearch, recorded.opencode.grep])).toEqual([])
  })

  test('a failed search ends with no sources', () => {
    const running = recorded.opencode.updates[1]
    expect(acp([running, { sessionUpdate: 'tool_call_update', toolCallId: 'call_ws1', status: 'failed', content: [] }])).toEqual([
      searching('call_ws1'),
      done('call_ws1'),
    ])
  })

  test('a search the turn ends before it finishes ends with it', () => {
    const track = acpSearchTracker()
    expect(track.update(recorded.antigravity.updates[0])).toEqual([searching(recorded.antigravity.updates[0]!.toolCallId)])
    expect(track.end()).toEqual([done(recorded.antigravity.updates[0]!.toolCallId)])
    expect(track.end()).toEqual([])
  })
})
