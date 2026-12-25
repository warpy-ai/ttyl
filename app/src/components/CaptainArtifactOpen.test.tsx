// A Captain artifact chip opens the preview beside the chat, never the
// machine's app for that file type. The reference surface is Settings →
// Artifacts (views/Artifacts.tsx), whose card has always opened the sidebar:
// the same artifact clicked in either place must reach `openArtifact` with
// the same box, id, kind and version, and `artifactFile` must stay untouched.

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Shell } from '../lib/bridge.ts'
import type { ArtifactView } from '../lib/types.ts'
import type { RouterChatLine } from '../lib/routerChat.ts'

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))))

const artifact = {
  id: 'a_ev', mate_id: 'c_eng', workspace_id: 2, title: 'Criteria evidence', kind: 'doc', name: 'evidence.md',
  latest: 2, created_at: 1, updated_at: 7, versions: [{ n: 2, size: 12 }], grants: [],
} as unknown as ArtifactView

const mates = [{ id: 'c_eng', number: 4, name: 'eng', slot: 0, workspace: 2, status: 'idle' }]

/** One line of the Captain panel: the engineer published v2 of `evidence.md`. */
const messages = [
  {
    id: 'm', role: 'mate', mate_id: 'c_eng', from_label: '#4 eng', run: 'r_1', run_tag: '#1041', tasks: [], created_at: 2,
    text: 'Criteria evidence',
    refs: [{ kind: 'artifact', id: 'a_ev', title: 'Criteria evidence', version: 2, source: 'evidence.md' }],
  },
] as unknown as RouterChatLine[]

function recorder() {
  const opened: unknown[] = []
  const bridge = {
    api: async (_m: string, path: string) => {
      if (path === '/v1/artifacts' || path.startsWith('/v1/artifacts?')) return [artifact]
      if (path === '/v1/artifacts/a_ev/comments') return []
      if (path === '/v1/artifacts/a_ev') return artifact
      if (path === '/v1/mates') return mates
      if (path === '/v1/archived') return []
      if (path === '/v1/workspaces') return [{ n: 2, name: 'ttyl' }]
      return { workspace: 2, messages }
    },
    // Whatever opens here is wrong: this hands the file to the OS.
    artifactFile: async (id: string, version: number, name: string, action: string) => (opened.push(['artifactFile', id, version, name, action]), true),
    artifactBytes: async () => new Uint8Array(),
    openArtifact: async (mate: string, a: { id: string; title: string; kind: string; version: number }) =>
      void opened.push(['openArtifact', mate, a.id, a.title, a.kind, a.version]),
    onEvent: () => () => {},
  } as unknown as Shell
  return { opened, bridge }
}

async function mount(bridge: Shell, render: (root: ReturnType<typeof createRoot>) => void) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => render(root))
  await tick()
  return { el, done: () => act(async () => (root.unmount(), el.remove())) }
}

test('a Captain chip and a Settings → Artifacts card open the same sidebar preview, and neither launches another app', async () => {
  const captain = recorder()
  const { RouterPanel } = await import('./RouterChat.tsx')
  const panel = await mount(captain.bridge, (root) =>
    root.render(createElement(RouterPanel, { bridge: captain.bridge, workspace: 2, name: 'ttyl', mates } as never)))
  const chip = panel.el.querySelector<HTMLElement>('.captain-artifact .inline-chip-open')!
  expect(chip.textContent).toBe('Criteria evidence#4 eng · evidence.md · v2')
  // The tooltip says what the click does, not which URL it would fetch.
  expect(chip.title).toBe('Open Criteria evidence')
  await act(async () => chip.click())
  await tick()
  expect(panel.el.querySelector('.inline-error')).toBeNull()
  await panel.done()

  const list = recorder()
  const { ArtifactsTab } = await import('../views/Artifacts.tsx')
  const settings = await mount(list.bridge, (root) => root.render(createElement(ArtifactsTab, { bridge: list.bridge } as never)))
  await act(async () => settings.el.querySelector<HTMLElement>('.set-art-open')!.click())
  await tick()
  await settings.done()

  expect(captain.opened).toEqual([['openArtifact', 'c_eng', 'a_ev', 'Criteria evidence', 'doc', 2]])
  expect(captain.opened).toEqual(list.opened)
})

test('a chip whose artifact is gone says so instead of opening anything', async () => {
  const { opened, bridge } = recorder()
  const gone = { ...bridge, api: async (m: string, path: string) => {
    if (path === '/v1/artifacts/a_ev') throw new Error('no such artifact')
    return (bridge as unknown as { api(m: string, p: string): Promise<unknown> }).api(m, path)
  } } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const { el, done } = await mount(gone, (root) =>
    root.render(createElement(RouterPanel, { bridge: gone, workspace: 2, name: 'ttyl', mates } as never)))
  await act(async () => el.querySelector<HTMLElement>('.captain-artifact .inline-chip-open')!.click())
  await tick()
  expect(el.querySelector('.inline-error')!.textContent).toBe('Could not open artifact')
  expect(opened).toEqual([])
  await done()
})
