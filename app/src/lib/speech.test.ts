import { describe, expect, test } from 'bun:test'
import { alertOn, chosenVoice, DEFAULT_ALERTS, DEFAULT_SPEECH, SPEAK_MODES, voiceKey, withAlert, withVoice } from './speech.ts'

describe('speak replies', () => {
  test('never, in a call, or always, and never until you turn it on', () => {
    expect(SPEAK_MODES.map((m) => [m.mode, m.label])).toEqual([
      ['never', 'Never'],
      ['in_call', 'In a call'],
      ['always', 'Always'],
    ])
    expect(DEFAULT_SPEECH.mode).toBe('never')
  })
})

describe('voice choices', () => {
  test('keys by name, else slot', () => {
    expect(voiceKey('Research', 0)).toBe('research')
    expect(voiceKey(null, 3)).toBe('slot:3')
  })

  test('choices are per provider', () => {
    let p = withVoice(DEFAULT_SPEECH, 'research', 'Daniel')
    expect(p.voices).toEqual({ research: 'system:Daniel' })
    expect(chosenVoice(p, 'research')).toBe('Daniel')
    p = { ...p, provider: 'openai' }
    expect(chosenVoice(p, 'research')).toBeNull()
    p = withVoice(p, 'research', 'nova')
    expect(chosenVoice(p, 'research')).toBe('nova')
    p = withVoice(p, 'research', null)
    expect(p.voices).toEqual({})
  })
})

describe('notification switches', () => {
  test('each kind switches on its own', () => {
    const p = withAlert(DEFAULT_ALERTS, 'notes', false)
    expect(alertOn(p, 'notes')).toBe(false)
    expect(alertOn(p, 'replies')).toBe(true)
  })

  test('after every notification was switched off, turning one on brings back only that one', () => {
    const off = { ...DEFAULT_ALERTS, enabled: false }
    expect(alertOn(off, 'replies')).toBe(false)
    const p = withAlert(off, 'asks', true)
    expect(alertOn(p, 'asks')).toBe(true)
    expect(alertOn(p, 'replies')).toBe(false)
    expect(alertOn(p, 'sound')).toBe(false)
  })
})
