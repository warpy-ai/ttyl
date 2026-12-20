import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { TalkView } from '../lib/types.ts'
import { TalkNote } from './TalkPanel.tsx'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const talk = { id: 'tk1', kind: 'consult', from_id: 'eng', from_label: '#2 eng', to_id: 'pm', to_label: '#1 pm', summary: 'x', ok: true, at: 1 } as TalkView

test('a note that opens a mate is a button: focusable, and Enter-style activation opens the other mate', async () => {
  const opened: unknown[] = []
  const bridge = { openBox: (...a: unknown[]) => void opened.push(a) } as unknown as Bridge
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<TalkNote bridge={bridge} talk={talk} mateId="eng" text="Asked pm: x" time="14:51" />))
  const b = host.querySelector('button.talk-note') as HTMLButtonElement
  expect(b).not.toBeNull()
  expect(b.type).toBe('button')
  await act(async () => b.click())
  expect(opened).toEqual([['pm', { focus: true }]])
  // A recall has no other mate: a plain line, nothing to tab to.
  await act(async () => root.render(<TalkNote bridge={bridge} talk={{ ...talk, kind: 'recall', to_id: undefined } as TalkView} mateId="eng" text="Recall x" time="14:51" />))
  expect(host.querySelector('button')).toBeNull()
  expect(host.querySelector('div.talk-note')).not.toBeNull()
  await act(async () => root.unmount())
})
