import { describe, expect, test } from 'bun:test'
import { activityTracker } from '../src/activity.ts'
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
    const a = activityTracker((f) => out.push(f), () => 1, 5)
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

  test('thinking streams too; subagent messages and quiet tools stay out', async () => {
    const out: Frame[] = []
    const a = activityTracker((f) => out.push(f), () => 1, 1)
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
    const a = activityTracker((f) => out.push(f))
    a.feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'x' }] } })
    a.end()
    expect(out).toEqual([])
  })
})
