import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { RouterChat, RouterChatLine } from '../lib/routerChat.ts'
import type { StreamEvent } from '../lib/types.ts'

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/?crew' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})
afterAll(() => GlobalRegistrator.unregister())

test('Code directs one turn to its workspace and late results stay in that workspace', async () => {
  const { RouterPanel } = await import('../components/RouterChat.tsx')
  const { createDemoBridge } = await import('../lib/demo.ts')
  const demo = createDemoBridge()
  const handlers = new Set<(event: StreamEvent) => void>()
  const posts: string[] = []
  const chats = new Map<number, RouterChatLine[]>()
  const payload = (workspace: number): RouterChat => ({ workspace, messages: chats.get(workspace) ?? [] })
  const card: RouterChatLine = {
    id: 'card-a', coding_turn: 'turn-a', mate_id: 'mate-a', kind: 'coding',
    role: 'router', state: 'running', text: '', tasks: [], created_at: 4,
  }
  const bridge = {
    ...demo,
    onEvent: (fn: (event: StreamEvent) => void) => {
      handlers.add(fn)
      return () => { handlers.delete(fn) }
    },
    api: async <T,>(method: string, path: string, params?: unknown) => {
      if (path === '/v1/workspaces/1/router/coding') {
        posts.push(path)
        chats.set(1, [card])
        return payload(1) as T
      }
      if (path === '/v1/workspaces/1/router/coding/turn-a/changes') {
        return { turn: 'turn-a', files: [], additions: 0, deletions: 0 } as T
      }
      const match = path.match(/^\/v1\/workspaces\/(\d+)\/router\/chat$/)
      if (match) {
        if (method === 'POST') posts.push(path)
        return payload(Number(match[1])) as T
      }
      return demo.api<T>(method, path, params)
    },
  } as Bridge
  const node = document.createElement('div')
  document.body.appendChild(node)
  const root = createRoot(node)
  const show = (workspace: number) => act(async () => root.render(<RouterPanel key={workspace} workspace={workspace} bridge={bridge} />))
  const button = (text: string) => [...node.querySelectorAll('button')].find((item) => item.textContent === text)!
  const send = async (value: string) => {
    const field = node.querySelector('textarea')!
    const props = Object.entries(field).find(([key]) => key.startsWith('__reactProps$'))![1]
    await act(async () => props.onChange({ target: { value }, currentTarget: field }))
    await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })))
  }
  try {
    await show(1)
    await act(async () => button('Code directly').click())
    expect(button('Code directly').getAttribute('aria-pressed')).toBe('true')
    await send('Edit the tracked file')
    expect(posts).toEqual(['/v1/workspaces/1/router/coding'])
    expect(node.textContent).toContain('The Captain is coding…')

    await show(2)
    const result = { ...card, text: 'A completed its edit', state: 'done' }
    chats.set(1, [result])
    await act(async () => {
      for (const handler of handlers) handler({ type: 'router_chat', workspace: 1, message: result })
    })
    expect(node.textContent).not.toContain('A completed its edit')
    expect(node.textContent).not.toContain('The Captain is coding…')
    await send('Where does this stand?')
    expect(posts).toEqual(['/v1/workspaces/1/router/coding', '/v1/workspaces/2/router/chat'])

    await show(1)
    expect(node.textContent).toContain('A completed its edit')
    await act(async () => button('Changes').click())
    expect(node.textContent).toContain('This turn changed no files.')
  } finally {
    await act(async () => root.unmount())
    node.remove()
  }
})
