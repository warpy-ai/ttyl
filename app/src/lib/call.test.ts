import { describe, expect, test } from 'bun:test'
import { callTone } from './call.ts'

describe('@unhinged', () => {
  test('sets the tone only inside a call that opted in', () => {
    expect(callTone(null)).toBeUndefined()
    expect(callTone('call')).toBeUndefined()
    expect(callTone('unhinged')).toBe('unhinged')
  })
})
