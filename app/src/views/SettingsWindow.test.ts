import { describe, expect, test } from 'bun:test'
import type { Forward, Shell } from '../lib/bridge.ts'
import { settingsBridge } from './SettingsWindow.tsx'

describe("the settings window's bridge", () => {
  test('a call it hands to the main window returns a promise, as Bridge says', async () => {
    const sent: [Forward, boolean][] = []
    const shell = { toMain: (call: Forward, show: boolean) => void sent.push([call, show]) } as unknown as Shell
    const bridge = settingsBridge(shell, () => {})
    const done = bridge.openBox('m1', { focus: true })
    expect(done).toBeInstanceOf(Promise)
    await done.catch(() => {})
    await bridge.hideBox('m1')
    expect(sent).toEqual([
      [{ method: 'openBox', args: ['m1', { focus: true }] }, true],
      [{ method: 'hideBox', args: ['m1'] }, false],
    ])
  })
})
