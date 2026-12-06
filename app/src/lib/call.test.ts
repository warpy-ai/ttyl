import { describe, expect, test } from 'bun:test'
import { callText, UNHINGED_NOTE } from './call.ts'

describe('@unhinged', () => {
  test('changes the tone only inside a call that opted in', () => {
    const text = 'eng, where is PR 2?'
    expect(callText(text, null)).toBe(text)
    expect(callText(text, 'call')).toBe(text)
    expect(callText(text, 'unhinged')).toBe(`${UNHINGED_NOTE}\n\n${text}`)
  })

  test('an empty message stays empty', () => {
    expect(callText('', 'unhinged')).toBe('')
  })
})
