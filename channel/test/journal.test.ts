import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEEP, acpToolLine, codexItemLine, record, sdkToolLines, toolLine } from '../src/journal.ts'

describe('tool journal', () => {
  test('one line per tool call worth keeping', () => {
    expect(toolLine('Bash', { command: 'bun test\n  --watch' })).toBe('ran `bun test --watch`')
    expect(toolLine('Edit', { file_path: '/w/a.ts' })).toBe('edited /w/a.ts')
    expect(toolLine('mcp__ttyl__reply', { text: 'hi' })).toBeNull()
    expect(toolLine('mcp__linear__create', {})).toBe('used mcp__linear__create')
  })

  test("the mate's own SDK tool calls, not a subagent's", () => {
    const msg = (parent: string | null) => ({
      type: 'assistant',
      parent_tool_use_id: parent,
      message: { content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't', name: 'Read', input: { file_path: 'x.rs' } }] },
    })
    expect(sdkToolLines(msg(null))).toEqual(['read x.rs'])
    expect(sdkToolLines(msg('t0'))).toEqual([])
    expect(sdkToolLines({ type: 'result' })).toEqual([])
  })

  test('Codex and ACP', () => {
    expect(codexItemLine({ type: 'commandExecution', command: 'cargo test' })).toBe('ran `cargo test`')
    expect(codexItemLine({ type: 'fileChange', changes: [{ path: 'a.rs' }, { path: 'b.rs' }] })).toBe('changed a.rs, b.rs')
    expect(codexItemLine({ type: 'agentMessage', text: 'hi' })).toBeNull()
    expect(acpToolLine({ sessionUpdate: 'tool_call', title: 'npm test', kind: 'execute' })).toBe('ran npm test')
  })

  test('appends and trims', () => {
    const home = mkdtempSync(join(tmpdir(), 'journal-'))
    for (let i = 0; i < KEEP * 3; i++) record(home, [`ran \`step ${i}\` with a fairly long command line to fill the file up`], i)
    const lines = readFileSync(join(home, 'tools.jsonl'), 'utf8').split('\n').filter(Boolean)
    expect(lines.length).toBeLessThanOrEqual(KEEP * 2)
    expect(JSON.parse(lines.at(-1)!)).toEqual({ at: KEEP * 3 - 1, line: `ran \`step ${KEEP * 3 - 1}\` with a fairly long command line to fill the file up` })
  })
})
