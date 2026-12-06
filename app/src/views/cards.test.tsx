import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Bridge } from '../lib/bridge.ts'
import type { ApprovalView, MemoryPassView, MergeView } from '../lib/types.ts'
import { platform, setPlatformForTests } from '../lib/keys.ts'

// A Mac's keys and labels: lib/keys.test.ts covers every platform.
const desktop = platform
setPlatformForTests('mac')
afterAll(() => setPlatformForTests(desktop))

beforeAll(() => GlobalRegistrator.register())
afterAll(() => GlobalRegistrator.unregister())

/** Renders a card in a page with an input bar, and records the API calls it makes. */
async function mount(card: (bridge: Bridge) => React.ReactElement) {
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  document.body.innerHTML = '<textarea class="bar-field"></textarea><div id="root"></div>'
  const calls: string[] = []
  const bridge = { api: async (method: string, path: string, body?: unknown) => void calls.push(`${method} ${path} ${JSON.stringify(body)}`) } as unknown as Bridge
  const root = createRoot(document.getElementById('root')!)
  await act(async () => root.render(card(bridge)))
  const press = async (target: Element, key: 'Enter' | 'Backspace') =>
    act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true })))
  return { calls, press, field: document.querySelector('textarea')!, unmount: () => act(async () => root.unmount()) }
}

const approval = { id: 'a1', mate_id: 'm1', tool_name: 'Bash', description: '', input_preview: 'ls' } as unknown as ApprovalView

describe('a card leaves the input bar alone while you type', () => {
  test('⌘⌫ in a text field never denies an approval; outside one it does', async () => {
    const { ApprovalCard } = await import('./Box.tsx')
    const { calls, press, field, unmount } = await mount((bridge) => <ApprovalCard bridge={bridge} approval={approval} name="#1 research" onDeny={() => {}} />)
    await press(field, 'Backspace')
    await press(field, 'Enter')
    expect(calls).toEqual([])
    await press(document.body, 'Backspace')
    expect(calls).toEqual(['POST /v1/approvals/a1 {"behavior":"deny"}'])
    await unmount()
  })

  test('a card without the keys ignores them everywhere', async () => {
    const { ApprovalCard } = await import('./Box.tsx')
    const { calls, press, unmount } = await mount((bridge) => <ApprovalCard bridge={bridge} approval={approval} name="#1 research" keys={false} />)
    await press(document.body, 'Enter')
    expect(calls).toEqual([])
    await unmount()
  })

  test('the merge card and the memory pass card follow the same rule', async () => {
    const { MergeCard } = await import('../components/MergeCard.tsx')
    const merge = { id: 'g1', mate_id: 'm1', repo: 'warpy-ai/ttyl', number: 7, url: 'https://github.com/warpy-ai/ttyl/pull/7', state: 'open', created_at: 0 } as unknown as MergeView
    const m = await mount((bridge) => <MergeCard bridge={bridge} merge={merge} name="#3 review" keys />)
    await m.press(m.field, 'Enter')
    expect(m.calls).toEqual([])
    await m.press(document.body, 'Enter')
    expect(m.calls).toEqual(['POST /v1/merges/g1 {"action":"merge","method":"merge"}'])
    await m.unmount()

    const { MemoryPassCard } = await import('../components/MemoryPass.tsx')
    const pass = { id: 'mp1', workspace: 2, mate_id: 'm1', state: 'proposed', changes: [], created_at: 0 } as MemoryPassView
    const p = await mount((bridge) => <MemoryPassCard bridge={bridge} pass={pass} name="#2 pm" keys />)
    await p.press(p.field, 'Backspace')
    expect(p.calls).toEqual([])
    await p.press(document.body, 'Backspace')
    expect(p.calls).toEqual(['POST /v1/memory-passes/mp1 {"action":"reject"}'])
    await p.unmount()
  })
})
