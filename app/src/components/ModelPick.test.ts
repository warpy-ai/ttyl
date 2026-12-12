import { describe, expect, test } from 'bun:test'
import { modeLabel, settingsDetail } from './ModelPick.tsx'

describe('the permissions the chip claims', () => {
  test('says the chosen mode while the agent is in it', () => {
    expect(modeLabel('auto')).toBe('Auto')
    expect(modeLabel('auto', 'auto')).toBe('Auto')
    expect(modeLabel('auto', null)).toBe('Auto')
  })

  test('says the mode the agent is really in when it differs', () => {
    expect(modeLabel('auto', 'ask')).toBe('Ask first (not Auto)')
    expect(settingsDetail(null, 'auto', 'accept_edits')).toBe('Accept edits (not Auto)')
  })
})
