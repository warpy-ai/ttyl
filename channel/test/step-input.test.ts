import { describe, expect, test } from 'bun:test'
import { activityTracker } from '../src/activity.ts'
import { partialJsonString } from '../src/partial-json.ts'
import type { Request } from '../src/protocol.ts'
import { applyPatch } from '../src/tools.ts'

type Input = Extract<Request, { type: 'step_input' }>

const toolStart = (id: string, name: string) => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } },
})
const json = (partial_json: string) => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } },
})
const landed = (id: string, name: string, input: unknown) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { content: [{ type: 'tool_use', id, name, input }] },
})
const result = (id: string, is_error = false) => ({
  type: 'user',
  parent_tool_use_id: null,
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error }] },
})

/** A tracker whose step_input frames are collected; throttle off so each delta goes out. */
function tracker() {
  const out: Input[] = []
  const a = activityTracker((f) => void (f.type === 'step_input' && out.push(f)), () => 1, 0)
  a.begin('m_1')
  return { a, out }
}
const text = (out: Input[], field: string) => out.filter((f) => f.field === field).map((f) => f.append).join('')

describe('partial JSON of a streaming tool input', () => {
  test('a string field grows as the chunks arrive, split anywhere', () => {
    const whole = '{"file_path":"/a/plan.md","content":"# Plan\\n\\nCaf\\u00e9 \\"one\\""}'
    let seen = ''
    for (let cut = 1; cut < whole.length; cut++) {
      const got = partialJsonString(whole.slice(0, cut), 'content') ?? ''
      // Never more than the text, and always a start of it: a cut escape waits.
      expect('# Plan\n\nCafé "one"'.startsWith(got)).toBe(true)
      expect(got.length).toBeGreaterThanOrEqual(seen.length)
      seen = got
    }
    expect(partialJsonString(whole, 'content')).toBe('# Plan\n\nCafé "one"')
    expect(partialJsonString(whole, 'file_path')).toBe('/a/plan.md')
  })
})

describe('step_input', () => {
  test('Write: the path first, then the text as it grows, then end when the result came', () => {
    const { a, out } = tracker()
    a.feed(toolStart('t1', 'Write'))
    a.feed(json('{"file_path":"/art/plan.md",'))
    a.feed(json('"content":"# Pl'))
    a.feed(json('an\\n\\nBody \\u00'))
    a.feed(json('e9"}'))
    expect(out[0]).toEqual({ type: 'step_input', id: 't1', tool: 'Write', path: '/art/plan.md', field: 'path', append: '/art/plan.md' })
    expect(out.filter((f) => f.field === 'content').map((f) => f.append)).toEqual(['# Pl', 'an\n\nBody ', 'é'])
    expect(out.every((f) => f.path === '/art/plan.md')).toBe(true)
    a.feed(landed('t1', 'Write', { file_path: '/art/plan.md', content: '# Plan\n\nBody é' }))
    // The stream already sent all of it: nothing is sent twice.
    expect(text(out, 'content')).toBe('# Plan\n\nBody é')
    a.feed(result('t1'))
    expect(out.at(-1)).toMatchObject({ id: 't1', field: '', append: '', end: 'done' })
  })

  test('what the stream did not get out goes when the message lands; an agent that never streams sends it all', () => {
    const { a, out } = tracker()
    a.feed(toolStart('t1', 'Edit'))
    a.feed(json('{"file_path":"/art/a.md","old_string":"x","new_string":"ab'))
    a.feed(landed('t1', 'Edit', { file_path: '/art/a.md', old_string: 'x', new_string: 'abcd' }))
    expect(text(out, 'new_string')).toBe('abcd')
    a.feed(landed('t2', 'mcp__ttyl__artifact', { path: 'doc.md', content: 'whole', patch: undefined }))
    expect(out.filter((f) => f.id === 't2').map((f) => [f.field, f.append])).toEqual([
      ['path', 'doc.md'],
      ['content', 'whole'],
    ])
  })

  test('a failed result ends it failed; a call that did not stream says nothing', () => {
    const { a, out } = tracker()
    a.feed(toolStart('t1', 'mcp__ttyl__artifact'))
    a.feed(json('{"path":"x.md","content":"hi"}'))
    a.feed(landed('t1', 'mcp__ttyl__artifact', { path: 'x.md', content: 'hi' }))
    a.feed(result('t1', true))
    expect(out.at(-1)).toMatchObject({ id: 't1', end: 'failed' })
    const before = out.length
    a.feed(toolStart('t9', 'Bash'))
    a.feed(json('{"command":"ls"}'))
    a.feed(landed('t9', 'Bash', { command: 'ls' }))
    a.feed(result('t9'))
    expect(out).toHaveLength(before)
  })

  test('an interrupt: calls with no result end failed, at the turn end', () => {
    const { a, out } = tracker()
    a.feed(toolStart('t1', 'Write'))
    a.feed(json('{"file_path":"/art/p.md","content":"half'))
    a.end()
    expect(out.at(-1)).toMatchObject({ id: 't1', path: '/art/p.md', end: 'failed' })
    expect(text(out, 'content')).toBe('half')
  })

  test('the text goes out throttled: one frame for the deltas inside a slot', async () => {
    const out: Input[] = []
    let t = 1_000
    const a = activityTracker((f) => void (f.type === 'step_input' && out.push(f)), () => t, 20)
    a.begin('m_1')
    a.feed(toolStart('t1', 'Write'))
    a.feed(json('{"file_path":"/art/p.md","content":"a'))
    t += 1
    a.feed(json('b'))
    a.feed(json('c'))
    expect(text(out, 'content')).toBe('a')
    await Bun.sleep(40)
    expect(text(out, 'content')).toBe('abc')
  })
})

describe('artifact patch', () => {
  test('replaces each old text once, in order', () => {
    const doc = 'one\ntwo\nthree\n'
    const patch = '<<<<<<< SEARCH\ntwo\n=======\n2\n2b\n>>>>>>> REPLACE\n<<<<<<< SEARCH\nthree\n=======\n>>>>>>> REPLACE'
    expect(applyPatch(doc, patch)).toBe('one\n2\n2b\n\n')
  })
  test('refuses an old text that is missing, repeated or empty, and a block left open', () => {
    expect(() => applyPatch('a b', '<<<<<<< SEARCH\nzzz\n=======\nx\n>>>>>>> REPLACE')).toThrow(/isn't in the file/)
    expect(() => applyPatch('a a', '<<<<<<< SEARCH\na\n=======\nx\n>>>>>>> REPLACE')).toThrow(/more than once/)
    expect(() => applyPatch('a', '<<<<<<< SEARCH\n=======\nx\n>>>>>>> REPLACE')).toThrow(/no old text/)
    expect(() => applyPatch('a', '<<<<<<< SEARCH\na\n=======\nx')).toThrow(/not closed/)
    expect(() => applyPatch('a', 'just text')).toThrow(/expected/)
  })
})

describe('artifact tool with content or patch', () => {
  test('makes the file in the artifacts folder and publishes it; a patch edits the last one', async () => {
    const { mkdtempSync, readFileSync, realpathSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { callTool } = await import('../src/tools.ts')
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'art-')))
    const prev = process.env.TTYL_ARTIFACTS
    process.env.TTYL_ARTIFACTS = dir
    const published: Extract<Request, { type: 'artifact' }>[] = []
    const hub = { publish: async (r: Extract<Request, { type: 'artifact' }>) => (published.push(r), { id: 'a_1', version: published.length, title: 'Plan' }) }
    try {
      await callTool(hub as never, dir, 'artifact', { path: 'sub/plan.md', content: '# Plan\nstep one\n' })
      expect(published[0].path).toBe(join(dir, 'plan.md'))
      await callTool(hub as never, dir, 'artifact', { path: 'plan.md', patch: '<<<<<<< SEARCH\nstep one\n=======\nstep 1\n>>>>>>> REPLACE' })
      expect(readFileSync(join(dir, 'plan.md'), 'utf8')).toBe('# Plan\nstep 1\n')
      expect(Buffer.from(published[1].data_b64, 'base64').toString()).toBe('# Plan\nstep 1\n')
      await expect(callTool(hub as never, dir, 'artifact', { path: 'new.md', patch: '<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE' })).rejects.toThrow(/nothing to patch|no new.md/)
      await expect(callTool(hub as never, dir, 'artifact', { path: 'x.md', content: 'a', patch: 'b' })).rejects.toThrow(/not both/)
    } finally {
      if (prev === undefined) delete process.env.TTYL_ARTIFACTS
      else process.env.TTYL_ARTIFACTS = prev
    }
  })
})

describe('two calls in one message', () => {
  test('a second call starting parks the first: landing sends nothing twice', () => {
    const { a, out } = tracker()
    a.feed(toolStart('t1', 'Write'))
    a.feed(json('{"file_path":"/art/a.md","content":"AAA'))
    a.feed(json('BBB'))
    a.feed(toolStart('t2', 'Write'))
    a.feed(json('{"file_path":"/art/b.md","content":"CCC'))
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [
      { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: '/art/a.md', content: 'AAABBB' } },
      { type: 'tool_use', id: 't2', name: 'Write', input: { file_path: '/art/b.md', content: 'CCC' } },
    ] } })
    const of = (id: string) => out.filter((f) => f.id === id && f.field === 'content').map((f) => f.append).join('')
    expect(of('t1')).toBe('AAABBB')
    expect(of('t2')).toBe('CCC')
    expect(out.filter((f) => f.field === 'path')).toHaveLength(2)
    a.feed(result('t1'))
    a.feed(result('t2'))
    expect(out.filter((f) => f.end).map((f) => f.id)).toEqual(['t1', 't2'])
  })
})
