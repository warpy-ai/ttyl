import { describe, expect, test } from 'bun:test'
import { openPass, passCounts } from './memory-pass.ts'
import type { MemoryPassView, MessageView } from './types.ts'

function pass(id: string, state: MemoryPassView['state'], kinds: ('added' | 'changed' | 'dropped')[] = []): MemoryPassView {
  return {
    id,
    workspace: 2,
    mate_id: 'c_1',
    state,
    changes: kinds.map((kind, i) => ({ file: `s${i}.md`, kind, diff: '' })),
    created_at: 0,
  }
}

function msg(id: string, memory_pass?: MemoryPassView): MessageView {
  return { id, mate_id: 'c_1', role: 'user', text: 'Tidy the memory…', group: null, recipients: null, reply_to: null, file: null, created_at: 0, memory_pass }
}

describe('openPass', () => {
  test('is the newest proposed pass', () => {
    const ms = [msg('1', pass('a', 'proposed')), msg('2'), msg('3', pass('b', 'proposed')), msg('4', pass('c', 'running'))]
    expect(openPass(ms)?.id).toBe('b')
  })

  test('is null once every pass is answered or still running', () => {
    const ms = [msg('1', pass('a', 'accepted')), msg('2', pass('b', 'rejected')), msg('3', pass('c', 'running'))]
    expect(openPass(ms)).toBeNull()
    expect(openPass([])).toBeNull()
  })
})

describe('passCounts', () => {
  test('counts each kind of change', () => {
    expect(passCounts(pass('a', 'proposed', ['changed', 'dropped', 'dropped', 'added']))).toEqual({ added: 1, changed: 1, dropped: 2 })
    expect(passCounts({ ...pass('b', 'running'), changes: undefined })).toEqual({ added: 0, changed: 0, dropped: 0 })
  })
})
