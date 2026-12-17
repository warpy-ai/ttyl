import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { StepRow } from './StepRow.tsx'
import { ChangesTab } from './ChangesTab.tsx'
import { ChangesChip } from './ChangesChip.tsx'
import { StepEditsContext, type StepEditsValue } from '../lib/stepEdit.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { SubagentEntry, TurnChanges } from '../lib/types.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

let root: Root | undefined
let host: HTMLElement
async function show(el: ReactElement) {
  if (!root) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => root!.render(el))
}
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
})

const none: StepEditsValue = { live: {}, changes: {}, openChanges: () => {} }
const edit = (over: Partial<SubagentEntry>): SubagentEntry => ({ kind: 'tool', text: 'Edit /src/a.ts', at: 1, id: 't1', status: 'done', ...over })

describe('an edit step', () => {
  test('is closed with its +/− until opened, then draws the removed and added rows', async () => {
    await show(<StepRow e={edit({ edit: { edits: [{ old: 'let a = 1', new: 'let a = 2\nlet b = 3' }] } })} />)
    expect(host.querySelector('.turn-row-stat')?.textContent).toContain('+2')
    expect(host.querySelector('.edit-card')).toBeNull()
    await act(async () => (host.querySelector('.turn-row-toggle') as HTMLElement).click())
    const rows = [...host.querySelectorAll('.edit-card .pr-line')].map((r) => `${r.className.replace('pr-line ', '')}:${r.textContent}`)
    expect(rows).toEqual(['del:−let a = 1', 'add:+let a = 2', 'add:+let b = 3'])
  })

  test('while it streams the card is open and follows the text that came', async () => {
    const live: StepEditsValue = { ...none, live: { t1: { path: '/src/a.ts', old: 'x', new: 'xy' } } }
    await show(
      <StepEditsContext.Provider value={live}>
        <StepRow e={edit({ status: 'running' })} live />
      </StepEditsContext.Provider>,
    )
    expect(host.querySelector('.edit-card[data-streaming]')).not.toBeNull()
    expect(host.querySelector('.edit-card')?.textContent).toContain('xy')
    // Its own change, once whole, takes over and the card shuts.
    await show(
      <StepEditsContext.Provider value={live}>
        <StepRow e={edit({ status: 'done', edit: { edits: [{ old: 'x', new: 'xyz' }] } })} live />
      </StepEditsContext.Provider>,
    )
    expect(host.querySelector('.edit-card')).toBeNull()
  })

  test('text from the session is text, never markup', async () => {
    await show(<StepRow e={edit({ edit: { edits: [{ old: '', new: '<img src=x onerror=alert(1)>' }] } })} />)
    await act(async () => (host.querySelector('.turn-row-toggle') as HTMLElement).click())
    expect(host.querySelector('.edit-card img')).toBeNull()
    expect(host.querySelector('.edit-card')?.textContent).toContain('<img src=x')
  })

  test('a long change shows its first rows and a button for the rest', async () => {
    const big = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n')
    await show(<StepRow e={edit({ edit: { write: true, edits: [{ old: '', new: big }] } })} />)
    await act(async () => (host.querySelector('.turn-row-toggle') as HTMLElement).click())
    expect(host.querySelectorAll('.edit-card .pr-line').length).toBe(40)
    await act(async () => (host.querySelector('.edit-more') as HTMLElement).click())
    expect(host.querySelectorAll('.edit-card .pr-line').length).toBe(60)
  })
})

describe('the Changes chip', () => {
  test('shows only for a turn that changed files, and opens its tab', async () => {
    let opened = ''
    const ctx: StepEditsValue = { ...none, changes: { m_1: { files: 3, additions: 40, deletions: 12 } }, openChanges: (t) => (opened = t) }
    await show(
      <StepEditsContext.Provider value={ctx}>
        <ChangesChip turn="m_0" />
        <ChangesChip turn="m_1" />
      </StepEditsContext.Provider>,
    )
    expect(host.querySelectorAll('.changes-chip').length).toBe(1)
    expect(host.querySelector('.changes-chip')?.textContent).toContain('3 files +40 −12')
    await act(async () => (host.querySelector('.changes-chip') as HTMLElement).click())
    expect(opened).toBe('m_1')
  })
})

describe('ChangesTab', () => {
  const data: TurnChanges = {
    turn: 'm_1',
    more: 0,
    additions: 2,
    deletions: 1,
    files: [
      { root: 'repo', path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,2 +1,2 @@\n keep\n-old\n+new' },
      { root: 'repo', path: 'b.txt', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+hi' },
    ],
  }
  const bridge = (calls: [string, string, unknown][], fail = false) =>
    ({
      api: async (method: string, path: string, body?: unknown) => {
        calls.push([method, path, body])
        if (method === 'POST') {
          if (fail) throw new Error('the file changed since the turn ended')
          return undefined
        }
        return data
      },
    }) as unknown as Bridge

  test('lists the files with their diffs, and a revert waits for its confirm', async () => {
    const calls: [string, string, unknown][] = []
    await show(<ChangesTab bridge={bridge(calls)} mateId="c_1" turn="m_1" />)
    expect(host.textContent).toContain('2 files +2 −1')
    expect(host.querySelectorAll('.pr-file').length).toBe(2)
    expect(host.querySelector('.pr-diff')?.textContent).toContain('new')
    const revert = [...host.querySelectorAll('.changes-foot button')].find((b) => b.textContent === 'Revert') as HTMLElement
    await act(async () => revert.click())
    // Asked first; nothing was sent.
    expect(host.textContent).toContain('Put src/a.ts back')
    expect(calls.filter((c) => c[0] === 'POST').length).toBe(0)
    await act(async () => ([...host.querySelectorAll('.changes-foot button')].find((b) => b.textContent === 'Put back') as HTMLElement).click())
    expect(calls.filter((c) => c[0] === 'POST')).toEqual([['POST', '/v1/mates/c_1/turns/m_1/changes/revert', { root: 'repo', path: 'src/a.ts' }]])
    // The file is back as it was: it leaves the list.
    expect(host.querySelectorAll('.pr-file').length).toBe(1)
  })

  test('a refused revert says why and keeps the file listed', async () => {
    const calls: [string, string, unknown][] = []
    await show(<ChangesTab bridge={bridge(calls, true)} mateId="c_1" turn="m_1" />)
    await act(async () => ([...host.querySelectorAll('.changes-foot button')].find((b) => b.textContent === 'Revert') as HTMLElement).click())
    await act(async () => ([...host.querySelectorAll('.changes-foot button')].find((b) => b.textContent === 'Put back') as HTMLElement).click())
    expect(host.querySelector('.changes-error')?.textContent).toContain('changed since')
    expect(host.querySelectorAll('.pr-file').length).toBe(2)
  })
})
