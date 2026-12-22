import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { VoiceEvent, VoiceMode } from '../lib/voice.ts'
import { DEFAULT_ALERTS, DEFAULT_SPEECH } from '../lib/speech.ts'
import { VoiceSettings } from './VoiceSettings.tsx'

// Settings › Voice & alerts owns the dictation mode (#1047). The mic in a
// panel's corner is dimmed while the mode is off and its tooltip sends the
// owner here, so the control it promises has to be on this page, and it has to
// follow the menu bar, which sets the same mode.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))

function harness(mode: VoiceMode = 'off') {
  const set: VoiceMode[] = []
  let emit: (ev: VoiceEvent) => void = () => {}
  const bridge = {
    api: async () => [],
    onEvent: () => () => {},
    onConnection: () => () => {},
    speechPrefs: async () => DEFAULT_SPEECH,
    alertPrefs: async () => DEFAULT_ALERTS,
    speechKeys: async () => ({}),
    speechVoices: async () => [],
    speechAssigned: async () => new Map(),
    voiceWords: async () => [],
    voiceState: async () => ({ mode, live: false }),
    voiceSetMode: async (m: VoiceMode) => void set.push(m),
    onSpeech: () => () => {},
    onVoice: (cb: (ev: VoiceEvent) => void) => ((emit = cb), () => {}),
  } as unknown as Bridge
  return { bridge, set, fire: (ev: VoiceEvent) => emit(ev) }
}

const seg = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>('.set-voice-dictation [role="radio"], .set-voice-dictation button')]

async function render(bridge: Bridge) {
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<VoiceSettings bridge={bridge} />))
  await settle()
  return host
}

test('the page offers the dictation mode the panel mic points at, showing the current one', async () => {
  const { bridge } = harness('push_to_talk')
  const host = await render(bridge)
  const row = host.querySelector('.set-voice-dictation')!
  expect(row).not.toBeNull()
  expect(row.textContent).toContain('Dictation')
  expect(seg(host).map((b) => b.textContent)).toEqual(['Off', 'Hold to talk', 'Open mic'])
  const pressed = seg(host).find((b) => b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-pressed') === 'true')
  expect(pressed?.textContent).toBe('Hold to talk')
})

test('choosing a mode tells the shell, so the mic in every panel comes alive', async () => {
  const { bridge, set } = harness('off')
  const host = await render(bridge)
  await act(async () => seg(host).find((b) => b.textContent === 'Hold to talk')!.click())
  await settle()
  expect(set).toEqual(['push_to_talk'])
})

test('the row follows the menu bar, which sets the same mode', async () => {
  const { bridge, fire } = harness('off')
  const host = await render(bridge)
  await act(async () => fire({ kind: 'state', mode: 'open_mic', live: true }))
  await settle()
  const pressed = seg(host).find((b) => b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-pressed') === 'true')
  expect(pressed?.textContent).toBe('Open mic')
})
