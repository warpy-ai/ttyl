import { describe, expect, test } from 'bun:test'
import { activityTracker, partialJsonString } from '../src/activity.ts'
import type { Request } from '../src/protocol.ts'

type Frame = Extract<Request, { type: 'activity' }>

const delta = (text: string, kind: 'text_delta' | 'thinking_delta' = 'text_delta') => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_delta', index: 0, delta: kind === 'text_delta' ? { type: kind, text } : { type: kind, thinking: text } },
})
const start = (type: string) => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_start', index: 0, content_block: { type } },
})

describe('activity', () => {
  test('streamed text goes out as a throttled draft, then as a step', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(f as Frame), () => 1, 5)
    a.begin('m_1')
    a.feed(start('text'))
    a.feed(delta('Hel'))
    a.feed(delta('lo'))
    expect(out).toEqual([{ type: 'activity', turn: 'm_1' }])
    await Bun.sleep(15)
    expect(out[1]).toEqual({ type: 'activity', turn: 'm_1', draft: { kind: 'text', text: 'Hello' } })
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Hello' }] } })
    expect(out[2]).toEqual({ type: 'activity', turn: 'm_1', entries: [{ kind: 'text', text: 'Hello', at: 1 }], draft: null })
    a.end()
    expect(out.at(-1)).toEqual({ type: 'activity', turn: 'm_1', done: true })
  })

  test('a long draft goes out whole, so the app only ever appends to it', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(f as Frame), () => 1, 1)
    a.begin('m_9')
    a.feed(start('text'))
    const first = 'a'.repeat(5000)
    a.feed(delta(first))
    await Bun.sleep(5)
    a.feed(delta('b'.repeat(10)))
    await Bun.sleep(5)
    const drafts = out.flatMap((f) => (f.draft ? [f.draft.text] : []))
    expect(drafts).toEqual([first, first + 'b'.repeat(10)])
  })

  test('thinking streams too; subagent messages and quiet tools stay out', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(f as Frame), () => 1, 1)
    a.begin('m_2')
    a.feed(start('thinking'))
    a.feed(delta('hmm', 'thinking_delta'))
    await Bun.sleep(5)
    expect(out[1].draft).toEqual({ kind: 'thinking', text: 'hmm' })
    a.feed({ type: 'assistant', parent_tool_use_id: 'toolu_agent', message: { content: [{ type: 'text', text: 'inside a subagent' }] } })
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_use', name: 'mcp__ttyl__set_status', input: {} },
          { type: 'tool_use', name: 'Agent', input: { description: 'Audit open PRs' } },
          { type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } },
        ],
      },
    })
    a.feed({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', is_error: true, content: 'no such file' }] } })
    const steps = out.flatMap((f) => f.entries ?? []).map((e) => `${e.kind}: ${e.text}`)
    expect(steps).toEqual(['tool: Subagent Audit open PRs', 'tool: Read src/a.ts', 'error: no such file'])
  })

  test('nothing goes out between turns', () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(f as Frame))
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'x' }] } })
    a.end()
    expect(out).toEqual([])
  })

  test('the reply streams as the draft while the mate writes it through the reply tool', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(f as Frame), () => 1, 1)
    a.begin('m_3')
    a.feed({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'mcp__ttyl__reply', input: {} } } })
    const json = (partial_json: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } } })
    a.feed(json('{"msg_id": "m_3", "te'))
    a.feed(json('xt": "Turned off all '))
    await Bun.sleep(5)
    a.feed(json('7 workflows.\\nNone were'))
    await Bun.sleep(5)
    const drafts = out.flatMap((f) => (f.draft ? [f.draft.text] : []))
    expect(drafts).toEqual(['Turned off all ', 'Turned off all 7 workflows.\nNone were'])
    // It lands as the mate's message, never as a step, and the draft goes.
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__ttyl__reply', input: { msg_id: 'm_3', text: 'x' } }] } })
    expect(out.at(-1)).toEqual({ type: 'activity', turn: 'm_3', draft: null })
    expect(out.flatMap((f) => f.entries ?? [])).toEqual([])
  })

  test("looking up ttyl's own tools, and their refusals, are no steps", () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(f as Frame), () => 1, 1)
    a.begin('m_4')
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_use', id: 'q1', name: 'ToolSearch', input: { query: 'select:mcp__ttyl__reply,mcp__ttyl__suggest_name' } },
          { type: 'tool_use', id: 'q2', name: 'mcp__ttyl__suggest_name', input: { name: 'hue' } },
          { type: 'tool_use', id: 'q3', name: 'ToolSearch', input: { query: 'select:WebFetch' } },
        ],
      },
    })
    a.feed({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'q2', is_error: true, content: 'you already have a name' }] } })
    expect(out.flatMap((f) => f.entries ?? []).map((e) => e.text)).toEqual(['ToolSearch select:WebFetch'])
  })
})

describe('partialJsonString', () => {
  test('reads a string field from JSON still being written', () => {
    expect(partialJsonString('{"msg_id": "m', 'text')).toBeNull()
    expect(partialJsonString('{"msg_id": "m", "text": "', 'text')).toBe('')
    expect(partialJsonString('{"text": "a \\"b\\" \\u00e9', 'text')).toBe('a "b" é')
    expect(partialJsonString('{"text": "cut \\', 'text')).toBe('cut ')
    expect(partialJsonString('{"text": "cut \\u00', 'text')).toBe('cut ')
    expect(partialJsonString('{"text": "done", "options": ["x"]}', 'text')).toBe('done')
    expect(partialJsonString('{"context": "the text: \\"x\\"", "text": "y', 'text')).toBe('y')
  })
})
