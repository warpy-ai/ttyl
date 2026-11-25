import { describe, expect, test } from 'bun:test'
import { chosenVoice, DEFAULT_SPEECH, voiceKey, withVoice } from './speech.ts'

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
