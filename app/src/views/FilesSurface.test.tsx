import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { demoRead, demoTree } from '../lib/demo-files.ts'
import { FilesSurface } from './FilesSurface.tsx'

// The surface against the demo's projects (lib/demo-files.ts), answered the
// way ttyld's tree routes answer: c_demo1 works in web and api, c_demo2 in demo2.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))

function fakeBridge() {
  const calls: string[] = []
  const revealed: string[] = []
  return {
    calls,
    revealed,
    bridge: {
      api: async <T,>(method: string, path: string): Promise<T> => {
        calls.push(`${method} ${path}`)
        const [route, query] = path.split('?')
        const [, , , mate, , read] = route!.split('/')
        const at = new URLSearchParams(query ?? '').get('path') ?? ''
        return (read === 'read' ? demoRead(mate!, at) : demoTree(mate!, at)) as T
      },
      revealTreeFile: async (_mate: string, path: string) => void revealed.push(path),
      fileDiagram: async (source: string) => "<!doctype html><pre>" + source + "</pre>",
    },
  }
}

let root: Root
let host: HTMLDivElement
async function mount(mate: string, b = fakeBridge(), visible = true, fresh = true, hidden = false, scope = mate) {
  if (fresh) await act(async () => root.render(null))
  await act(async () => root.render(createElement('div', { style: { display: visible ? undefined : 'none' } }, createElement(FilesSurface, { bridge: b.bridge, mate, hidden, scope }))))
  await settle()
  return b
}
const rows = () => [...host.querySelectorAll('.fsurf-tree .fsurf-row')].map((r) => r.textContent)
const rootLabels = () => [...host.querySelectorAll('.fsurf-root-label')].map((r) => r.textContent)
const row = (name: string) => [...host.querySelectorAll<HTMLElement>('.fsurf-row')].find((r) => r.textContent === name)!
const click = async (el: HTMLElement) => (await act(async () => el.click()), await settle())
const viewer = () => host.querySelector('.fsurf-body')?.getAttribute('data-viewer')

describe('the Files surface', () => {
  beforeAll(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterAll(() => act(() => root.unmount()))

  test('lists one labelled group per root, with .git and dotfiles hidden', async () => {
    await mount('c_demo1')
    expect(rootLabels()).toEqual(['web', 'api'])
    expect(rows().filter((r) => r!.startsWith('.'))).toEqual([])
    expect(rows().slice(0, 6)).toEqual(['assets', 'src', 'data.csv', 'package.json', 'README.md', 'assets'])
  })

  test('the panel’s hidden-files setting shows dotfiles without .git', async () => {
    const b = await mount('c_demo1')
    await mount('c_demo1', b, true, false, true)
    expect(rows()).toContain('.env.example')
    expect(rows()).not.toContain('.git')
    await mount('c_demo1', b, true, false)
    expect(rows()).not.toContain('.env.example')
  })

  test('a folder expands lazily and collapses, keeping what it loaded', async () => {
    const b = await mount('c_demo2')
    expect(rows()).not.toContain('export.ts')
    await click(row('src'))
    expect(rows()).toContain('export.ts')
    expect(b.calls).toContain('GET /v1/mates/c_demo2/tree?path=demo2%2Fsrc')
    await click(row('src'))
    expect(rows()).not.toContain('export.ts')
    const asked = b.calls.length
    await click(row('src'))
    expect(rows()).toContain('export.ts')
    expect(b.calls.length).toBe(asked)
  })

  test('a .ts file opens in the line column, under its path and size', async () => {
    await click(row('export.ts'))
    expect(viewer()).toBe('text')
    expect(host.querySelector('.fsurf-path')!.textContent).toBe('src/export.ts')
    expect(host.querySelector('.fsurf-size')!.textContent).toMatch(/B$/)
    expect(host.querySelector('.fsurf-lines .pr-line .pr-ln')!.textContent).toBe('1')
    expect(host.querySelector('.fsurf-lines')!.textContent).toContain('toCsv')
  })

  test('a Markdown file opens in the preview, with a Source switch', async () => {
    await click(row('README.md'))
    expect(viewer()).toBe('markdown')
    expect(host.querySelector('.fsurf-md h1')?.textContent).toBe('demo2')
    await click([...host.querySelectorAll<HTMLElement>('.pr-view')].find((b) => b.textContent === 'Source')!)
    expect(viewer()).toBe('markdown')
    expect(host.querySelector('.fsurf-lines')!.textContent).toContain('# demo2')
  })

  test('a Mermaid diagram opens in the isolated preview with a Source switch', async () => {
    await mount('c_demo2')
    await click(row('src'))
    await click(row('flow.mmd'))
    expect(viewer()).toBe('diagram')
    const frame = host.querySelector('iframe[title="flow.mmd"]')!
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain('flowchart LR')
    await click([...host.querySelectorAll<HTMLElement>('.pr-view')].find((b) => b.textContent === 'Source')!)
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.querySelector('.fsurf-lines')!.textContent).toContain('rows --> toCsv')
  })

  test('an image opens in the image viewer', async () => {
    await click(row('assets'))
    await click(row('logo.png'))
    expect(viewer()).toBe('image')
    expect(host.querySelector<HTMLImageElement>('.fsurf-image img')!.src).toStartWith('data:image/png;base64,')
    await click(host.querySelector<HTMLElement>('.fsurf-image')!)
    expect(document.querySelector('.viewer, [role="dialog"]')).not.toBeNull()
    await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    await settle()
  })

  test('a binary shows its name, size and Show in Finder, no bytes', async () => {
    const b = await mount('c_demo2')
    await click(row('assets'))
    await click(row('font.woff2'))
    expect(viewer()).toBe('info')
    expect(host.querySelector('.fsurf-info-name')!.textContent).toBe('font.woff2')
    expect(host.querySelector('.fsurf-lines')).toBeNull()
    await click([...host.querySelectorAll<HTMLElement>('.fsurf-info button')].find((x) => x.textContent === 'Show in Finder')!)
    expect(b.revealed).toEqual(['demo2/assets/font.woff2'])
  })

  test('a file over the cap shows the cut notice, not its text', async () => {
    await click(row('data.csv'))
    expect(viewer()).toBe('info')
    expect(host.querySelector('.fsurf-cut')!.textContent).toContain('2 MB')
    expect(host.querySelector('.fsurf-lines')).toBeNull()
  })

  test('hidden and shown again, the tree stays expanded and the file open', async () => {
    const b = fakeBridge()
    await mount('c_demo2', b)
    await click(row('src'))
    await click(row('export.ts'))
    await mount('c_demo2', b, false, false)
    await mount('c_demo2', b, true, false)
    expect(rows()).toContain('export.ts')
    expect(host.querySelector('.fsurf-path')!.textContent).toBe('src/export.ts')
  })

  test('another mate shows only its own roots, with nothing carried over', async () => {
    const b = fakeBridge()
    await mount('c_demo1', b)
    await click(row('src'))
    await click(row('README.md'))
    await mount('c_demo2', b, true, false)
    expect(rootLabels()).toEqual(['demo2'])
    expect(rows()).not.toContain('export.ts')
    expect(host.querySelector('.fsurf-head')).toBeNull()
    expect(b.calls.filter((c) => c.includes('/c_demo2/')).every((c) => !/path=(web|api)/.test(c))).toBe(true)
  })

  test('a different workspace resets a Files tab even for the same mate', async () => {
    const b = fakeBridge()
    const original = b.bridge.api
    let workspace = 2
    b.bridge.api = (method, path) => original(method, workspace === 2 ? path : path.replace('/c_demo2/', '/c_demo1/'))
    await mount('c_demo2', b, true, true, false, 'workspace:2')
    expect(rootLabels()).toEqual(['demo2'])
    await click(row('src'))
    await click(row('export.ts'))
    workspace = 3
    await mount('c_demo2', b, true, false, false, 'workspace:3')
    expect(rootLabels()).toEqual(['web', 'api'])
    expect(rows()).not.toContain('export.ts')
    expect(host.querySelector('.fsurf-head')).toBeNull()
  })

  test('under StrictMode, which mounts twice, the listing still arrives', async () => {
    await act(async () => root.render(null))
    await act(async () => root.render(createElement(StrictMode, null, createElement(FilesSurface, { bridge: fakeBridge().bridge, mate: 'c_demo2', scope: '2', hidden: false }))))
    await settle()
    expect(rows()).toContain('src')
  })

  test('ttyld refusing a path shows as a plain row', async () => {
    const b = fakeBridge()
    const refuse = { ...b.bridge, api: async () => Promise.reject(new Error('403 Forbidden: outside the mate’s folders')) }
    await act(async () => root.render(createElement(FilesSurface, { bridge: refuse, mate: 'c_demo3', scope: '3', hidden: false })))
    await settle()
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toBe('ttyld refused this path: it is outside the mate’s folders.')
  })
})
