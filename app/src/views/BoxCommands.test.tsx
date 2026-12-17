// Every command a box offers does what it says: the header's buttons and its
// More menu call the bridge, and each slash command typed in the box's line
// runs against that box's mate (#849).

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const now = Date.now()
const mate = { id: 'c1', number: 1, name: 'eng', profile: 'eng', slot: 0, status: 'running', status_note: null, suggested_name: null, unread: 0, window: null, created_at: now - 60_000, status_since: now, workspace: 1 } as MateView
const state = (extra: Partial<MateView> = {}): DaemonState => ({ mates: [{ ...mate, ...extra }], helpers: [], approvals: [], merges: [], connected: true, rosters: new Map([[1, []], [2, []]]) })

/** A bridge that records every call as `name(args)`, and answers api calls with `reply`. */
function recorder(reply: (method: string, path: string) => unknown = () => undefined) {
  const calls: string[] = []
  const noop: (() => void) & { then(r: (v: undefined) => void): void; catch(): unknown } = Object.assign(() => {}, { then: (r: (v: undefined) => void) => r(undefined), catch: () => noop })
  const bridge = new Proxy({} as Bridge, {
    get: (_, k) => {
      if (k === 'then') return undefined
      if (k === 'api') return async (method: string, path: string, body?: unknown) => (calls.push(`${method} ${path}${body ? ' ' + JSON.stringify(body) : ''}`), method === 'GET' ? (path === '/v1/hosts' ? [{ id: 'box', name: 'linux-box', online: true }] : path === '/v1/host' ? { id: '', name: 'mac' } : []) : reply(method, path))
      if (k === 'onEvent') return () => () => {}
      if (typeof k !== 'string') return undefined
      return (...args: unknown[]) => (calls.push(`${k}(${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(', ')})`), noop)
    },
  })
  return { bridge, calls }
}

/** What a command did: the bridge calls that act, not the ones a box makes to load itself. */
const acted = (c: string) => !/^(GET |on[A-Z])/.test(c)

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))

describe("a box's header", () => {
  async function header(over: Partial<MateView> = {}) {
    const { Box } = await import('./Box.tsx')
    const { bridge, calls } = recorder()
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const pane = { tabs: null, body: null, stream: true, showStream() {} }
    await act(async () => root.render(createElement(Box, { bridge, state: state(over), mateId: 'c1', focused: true, expanded: false, focusMode: false, pane })))
    await settle()
    const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    const item = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find((b) => b.textContent!.startsWith(text))!
    const openMore = async () => {
      if (!host.querySelector('[role=menuitem]')) await act(async () => button('More').click())
    }
    return { host, calls, button, item, openMore, done: () => (act(() => root.unmount()), host.remove()) }
  }

  test('Close hides the box, and Expand toggles it over the others', async () => {
    const h = await header()
    await act(async () => h.button('Close').click())
    await act(async () => h.button('Expand over the others').click())
    expect(h.calls.filter((c) => /^(hideBox|toggleExpand)/.test(c))).toEqual(['hideBox(c1)', 'toggleExpand(c1)'])
    h.done()
  })

  test('the side panel button opens the panel and a second click shuts it', async () => {
    const h = await header()
    expect(h.button('Side panel').getAttribute('aria-pressed')).toBe('false')
    await act(async () => h.button('Side panel').click())
    expect(h.button('Side panel').getAttribute('aria-pressed')).toBe('true')
    await act(async () => h.button('Side panel').click())
    expect(h.button('Side panel').getAttribute('aria-pressed')).toBe('false')
    h.done()
  })

  test('More: Stop, Expand, Focus, Minimize and New routine reach the bridge', async () => {
    const h = await header({ name: 'eng' })
    for (const [label, call] of [
      ['Stop', 'POST /v1/mates/c1/stop'],
      ['Expand over the others', 'toggleExpand(c1)'],
      ['Focus', 'toggleFocus(c1)'],
      ['Minimize', 'hideBox(c1)'],
      ['New routine', 'showManage(workspaces, 1, {"mate":"eng"})'],
    ] as const) {
      await h.openMore()
      h.calls.length = 0
      await act(async () => h.item(label).click())
      await settle()
      expect(h.calls.filter(acted)).toEqual([call])
    }
    h.done()
  })

  test('More: Rename, Edit role and Archive open their forms; Archive then asks ttyld and hides', async () => {
    const h = await header()
    await h.openMore()
    await act(async () => h.item('Rename').click())
    expect(h.host.querySelector('input')).not.toBeNull()
    h.done()
    const a = await header()
    await a.openMore()
    await act(async () => a.item('Edit role').click())
    expect(a.host.querySelector('textarea, input')).not.toBeNull()
    a.done()
    const b = await header()
    await b.openMore()
    await act(async () => b.item('Archive mate').click())
    const confirm = [...b.host.querySelectorAll<HTMLButtonElement>('button')].find((x) => x.classList.contains('primary') && x.textContent!.trim() === 'Archive mate')
    expect(confirm).toBeDefined()
    await act(async () => confirm!.click())
    await settle()
    expect(b.calls).toContain('POST /v1/mates/c1/archive')
    expect(b.calls).toContain('hideBox(c1)')
    b.done()
  })
})

describe("the slash commands typed in a box's line", () => {
  async function line(over: Partial<MateView> = {}) {
    await import('../lib/commands-builtin.ts')
    const { InlineComposer } = await import('./InlineComposer.tsx')
    ;(await import('./InlineComposer.tsx')).forgetDrafts()
    const rec = recorder((method, path) => (path.endsWith('/helpers') ? { number: 9, name: null } : path.includes('/workspaces/') ? { moved: [] } : path.endsWith('/branch') ? { branch: 'x', repos: [] } : undefined))
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const m = { ...mate, ...over }
    await act(async () => root.render(createElement(InlineComposer, { bridge: rec.bridge, mate: m, working: false, state: state(over) })))
    await settle()
    const field = host.querySelector<HTMLTextAreaElement>('textarea')!
    const run = async (text: string) => {
      rec.calls.length = 0
      const props = Object.entries(field).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
      await act(async () => props.onChange({ target: { value: text } }))
      const enter = () => act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })))
      await enter()
      await settle()
      // The menu takes the first Enter to pick the row; the next one runs the line.
      if (field.value.trim() === text.trim() && !host.querySelector('.inline-error')) {
        await enter()
        await settle()
      }
      return { calls: rec.calls.filter(acted), error: host.querySelector('.inline-error')?.textContent ?? null, note: host.querySelector('.slash-note, .inline-note')?.textContent ?? null }
    }
    return { run, done: () => (act(() => root.unmount()), host.remove()) }
  }

  test('/stop, /clear, /rename, /branch and /helper act on the box\'s own mate', async () => {
    const l = await line()
    expect((await l.run('/stop')).calls).toEqual(['POST /v1/mates/c1/stop'])
    expect((await l.run('/clear')).calls).toEqual(['POST /v1/mates/c1/clear'])
    expect((await l.run('/branch ttyl/x')).calls).toEqual(['POST /v1/mates/c1/branch {"name":"ttyl/x"}'])
    expect((await l.run('/helper look at it')).calls).toEqual(['POST /v1/mates/c1/helpers {"task":"look at it"}'])
    expect((await l.run('/rename scout')).error).toBeNull()
    l.done()
  })

  test('/view and /settings open the box\'s view and the settings', async () => {
    const l = await line()
    expect((await l.run('/view term')).calls).toEqual(['askView(c1, terminal, {"keep":true})'])
    expect((await l.run('/settings phone')).calls).toEqual(['showManage(phone, )'])
    l.done()
  })

  test('/model sets the box\'s mate model', async () => {
    const l = await line()
    const out = await l.run('/model default')
    expect(out.error).toBeNull()
    expect(out.calls[0]).toStartWith('PATCH /v1/mates/c1')
    l.done()
  })

  test('/workspace n moves the window, /workspace settings opens them, an unknown one is refused', async () => {
    const l = await line()
    expect((await l.run('/workspace 2')).calls).toEqual(['setWorkspace(2)'])
    expect((await l.run('/workspace settings')).calls).toEqual(['showManage(workspaces, 1)'])
    expect((await l.run('/workspace 7')).error).toContain("no workspace 7")
    l.done()
  })

  test('/hosts opens the Hosts settings; /host points at the workspace bar', async () => {
    const l = await line()
    expect((await l.run('/hosts')).calls).toEqual(['showManage(hosts)'])
    expect((await l.run('/host linux-box')).error).toContain('workspace bar')
    l.done()
  })

  test('/workspace create says where its form is', async () => {
    const l = await line()
    expect((await l.run('/workspace create')).error).toContain('workspace bar')
    l.done()
  })
})
