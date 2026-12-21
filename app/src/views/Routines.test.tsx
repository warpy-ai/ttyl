import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView, WorkspaceView } from '../lib/types.ts'
import { RoutinesOverview } from './Routines.tsx'
import { WorkspaceSettings } from './WorkspaceSettings.tsx'

// The routine form as "New routine…" opens it, against a stand-in for ttyld
// that has no routines yet and records what the form sends.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const mate = (number: number, name: string, workspace: number) => ({ id: `c_${number}`, number, slot: number, name, workspace, status: 'waiting' }) as unknown as MateView
// pm and eng are workspace 2's; ops is workspace 1's.
const MATES = [mate(1, 'ops', 1), mate(4, 'pm', 2), mate(7, 'eng', 2)]
const workspace = (n: number, name: string) => ({ n, name, dir: null, repos: [], context: '', env_keys: [], mates: [] }) as unknown as WorkspaceView
const WORKSPACES = [workspace(1, 'home'), workspace(2, 'shop')]

function fakeTtyld() {
  const sent: [string, string, unknown][] = []
  const bridge = {
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET') {
        if (path === '/v1/routines') return Promise.resolve([])
        if (path === '/v1/profiles') return Promise.resolve([{ name: 'default' }, { name: 'code' }])
        if (path === '/v1/workspaces') return Promise.resolve(WORKSPACES)
        if (path === '/v1/mates') return Promise.resolve(MATES)
        return Promise.reject(new Error('not here'))
      }
      sent.push([method, path, body])
      return Promise.resolve(null)
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
    showManage: async () => {},
  } as unknown as Bridge
  return { bridge, sent }
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const card = () => [...host.querySelectorAll('form')].find((f) => f.querySelector('b')?.textContent === 'New routine') ?? null
const mateField = () => host.querySelector<HTMLInputElement>('input[aria-label="Mate"]')!
const workspacePicker = () => host.querySelector('select[aria-label="Workspace"]')
const fixedWorkspace = () => host.querySelector('span[aria-label="Workspace"]')?.textContent ?? null
const profilePicker = () => host.querySelector('select[aria-label="Profile"]')
const listed = () => [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!

/** Types into `el` through its onChange: happy-dom's input event doesn't always reach React (lib/keys.test.ts). */
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
  await act(async () => props.onChange({ target: { value } }))
}
const submit = () => act(async () => card()!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

describe('New routine…', () => {
  test("from a mate's menu: a card on the workspace's page, with the workspace and the mate set", async () => {
    const { bridge, sent } = fakeTtyld()
    await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} schedule={{ mate: 'pm', at: 1 }} />))
    await settle()
    expect(card()).not.toBeNull()
    expect(workspacePicker()).toBeNull()
    expect(fixedWorkspace()).toBe('shop')
    expect(mateField().value).toBe('pm')
    expect(mateField().readOnly).toBe(true)
    expect(mateField().getAttribute('role')).toBeNull()
    expect(profilePicker()).toBeNull()

    await type(host.querySelector('textarea')!, 'Draft the roadmap.')
    await submit()
    await settle()
    expect(sent).toEqual([['POST', '/v1/routines', { mate: 'pm', profile: 'default', schedule: '0 9 * * 1-5', prompt: 'Draft the roadmap.', target: 'mate', workspace: 2 }]])
    expect(card()).toBeNull()
    expect(host.querySelector('input[aria-label="Name"]')).not.toBeNull()
  })

  test('the card offers the four plain schedules; GitHub events and cron wait for the full form', async () => {
    const { bridge } = fakeTtyld()
    await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} schedule={{ mate: 'pm', at: 1 }} />))
    await settle()
    const when = [...card()!.querySelectorAll('[role="radiogroup"][aria-label="When"] button')].map((b) => b.textContent)
    expect(when).toEqual(['Weekdays', 'Every day', 'Once a week', 'Every hour'])
  })

  test("from a workspace's menu: the workspace is set, and the mate is one of its own", async () => {
    const { bridge, sent } = fakeTtyld()
    await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} schedule={{ at: 1 }} />))
    await settle()
    expect(fixedWorkspace()).toBe('shop')
    expect(mateField().value).toBe('')
    expect(mateField().readOnly).toBe(false)
    await act(async () => mateField().click())
    expect(listed()).toEqual(['pm', 'eng'])

    await act(async () => ([...host.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === 'eng')!).click())
    expect(mateField().value).toBe('eng')
    await type(host.querySelector('textarea')!, 'Fix the build.')
    await submit()
    await settle()
    expect(sent).toEqual([['POST', '/v1/routines', { mate: 'eng', profile: 'default', schedule: '0 9 * * 1-5', prompt: 'Fix the build.', target: 'mate', workspace: 2 }]])
  })

  test('a mate that is not open starts in the profile picked for it', async () => {
    const { bridge, sent } = fakeTtyld()
    await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} schedule={{ at: 1 }} />))
    await settle()
    await type(mateField(), 'nightly')
    expect(profilePicker()).not.toBeNull()
    await act(async () => {
      const select = profilePicker() as HTMLSelectElement
      select.value = 'code'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await type(host.querySelector('textarea')!, 'Check the nightly build.')
    await submit()
    await settle()
    expect(sent).toEqual([['POST', '/v1/routines', { mate: 'nightly', profile: 'code', schedule: '0 9 * * 1-5', prompt: 'Check the nightly build.', target: 'mate', workspace: 2 }]])
  })

  test('from Settings → Routines: both the workspace and the mate can be picked', async () => {
    const { bridge } = fakeTtyld()
    await act(async () => root.render(<RoutinesOverview bridge={bridge} mates={MATES} workspace={1} onChange={() => {}} />))
    await settle()
    await act(async () => button('New routine').click())
    await settle()
    expect(workspacePicker()).not.toBeNull()
    expect(mateField().readOnly).toBe(false)
    await act(async () => mateField().click())
    expect(listed()).toEqual(['ops'])
  })
})

describe('a routine title', () => {
  test('the list shows the title, or the prompt’s first line without one', async () => {
    const { routineTitle } = await import('./Routines.tsx')
    expect(routineTitle({ title: 'Morning brief', prompt: 'Summarise my inbox\nand more' })).toBe('Morning brief')
    expect(routineTitle({ prompt: 'Summarise my inbox\nand more' })).toBe('Summarise my inbox')
  })
})

describe("a workspace's Delete…", () => {
  test('asks first, then deletes and goes back to workspace 1', async () => {
    const { bridge, sent } = fakeTtyld()
    const went: number[] = []
    await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={(n: number) => went.push(n)} />))
    await settle()
    await act(async () => button('Delete…').click())
    expect(sent).toEqual([])
    const ask = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Delete it'))!
    await act(async () => ask.click())
    await settle()
    expect(sent).toEqual([['DELETE', '/v1/workspaces/2', undefined]])
    expect(went).toEqual([1])
  })

  test('workspace 1 has none', async () => {
    const { bridge } = fakeTtyld()
    await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={1} setWorkspace={() => {}} />))
    await settle()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Delete…')).toBe(false)
  })
})

describe('C12: routine sent to a stage (#876)', () => {
  test('inline stage list shows role and mate counts, summary updates, rows show target chips and Three kinds of target card', async () => {
    const sent: [string, string, unknown][] = []
    const routines = [
      { id: 'r1', workspace: 2, mate: '', target: 'stage', stage: 'implement', profile: 'default', schedule: '0 3 * * *', title: 'Dependabot sweep', prompt: 'Bump PRs', enabled: true, next_run_at: Date.now() + 3_600_000, last_result: null },
      { id: 'r2', workspace: 2, mate: 'eng', target: 'mate', profile: 'default', schedule: '0 * * * *', title: 'PR hygiene', prompt: 'Check PRs', enabled: true, next_run_at: Date.now() + 600_000, last_result: null },
      { id: 'r3', workspace: 2, mate: '', target: 'router', profile: 'default', schedule: '0 16 * * 5', title: 'Friday status', prompt: 'Status', enabled: true, next_run_at: Date.now() + 7_200_000, last_result: null },
    ]
    const bridge = {
      api: (method: string, path: string, body?: unknown) => {
        if (method === 'GET') {
          if (path === '/v1/routines') return Promise.resolve(routines)
          if (path === '/v1/profiles') return Promise.resolve([{ name: 'default' }])
          if (path === '/v1/workspaces') return Promise.resolve(WORKSPACES)
          if (path === '/v1/mates') return Promise.resolve(MATES)
          if (path.startsWith('/v1/crew/map'))
            return Promise.resolve({
              stages: [
                { stage: 'triage', role: 'pm', edges: [] },
                { stage: 'implement', role: 'eng', edges: [] },
              ],
            })
          if (path.startsWith('/v1/crew/debug'))
            return Promise.resolve({
              crew: true,
              stages: [
                { stage: 'triage', role: 'pm', queued: 0, mates: [{ mate_id: 'c_4', label: '#4 pm', busy: false, run: null }] },
                {
                  stage: 'implement',
                  role: 'eng',
                  queued: 0,
                  mates: [
                    { mate_id: 'c_7', label: '#7 eng', busy: true, run: 'r_1' },
                    { mate_id: 'c_8', label: '#8 eng-2', busy: false, run: null },
                  ],
                },
              ],
              queue: [],
              warnings: [],
            })
          return Promise.reject(new Error(`unexpected ${path}`))
        }
        sent.push([method, path, body])
        return Promise.resolve(null)
      },
      onEvent: () => () => {},
      onConnection: () => () => {},
      showManage: async () => {},
    } as unknown as Bridge

    await act(async () => root.render(<RoutinesOverview bridge={bridge} mates={MATES} workspace={2} onChange={() => {}} />))
    await settle()

    // Row target chips and tiles (stage gets stage tile, router gets RouterMark)
    const chips = [...host.querySelectorAll('.set-rt-target-chip')].map((c) => c.getAttribute('data-target'))
    expect(chips).toEqual(['stage:implement', 'router', 'mate'])
    // the target shows once per row, as the chip (no leading tile), and the switch stays on the row line
    expect(host.querySelector('.set-rt-stage-tile')).toBeNull()
    expect(host.querySelector('.set-rt > .mate-tile')).toBeNull()
    expect(host.querySelector('.set-rt .router-mark')).not.toBeNull()
    expect(host.querySelector('.set-rt-kinds')!.textContent).toContain('Three kinds of target')

    // Open New routine -> A stage -> inline list with role & mate counts
    await act(async () => button('New routine').click())
    await settle()
    await act(async () => button('A stage').click())
    await settle()
    const opts = [...host.querySelectorAll('.set-rt-stage-opt')]
    expect(opts.map((o) => o.textContent)).toEqual(['triagepm1 mate', 'implementeng2 mates · 1 free'])
    expect(opts.every((o) => o.tagName === 'BUTTON')).toBe(true)
    await act(async () => (opts[1] as HTMLElement).click())
    expect(opts[1]!.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('.set-rt-summary')!.textContent).toContain('Each run goes into the implement queue. The first free mate with the eng role takes it')
    await type(host.querySelector('textarea')!, 'Bump Dependabot PRs.')
    await submit()
    await settle()
    expect(sent).toEqual([['POST', '/v1/routines', { mate: '', profile: 'default', schedule: '0 9 * * 1-5', prompt: 'Bump Dependabot PRs.', target: 'stage', stage: 'implement', workspace: 2 }]])
  })
})
