import { expect, test } from 'bun:test'
import type { PermissionState, SetupStatus } from '../lib/setup.ts'
import { permissionSummary, STEPS, type SetupState, type StepId } from './steps.ts'

const step = (id: StepId) => STEPS.find((s) => s.id === id)!

const status = (daemon: boolean, installed: boolean) =>
  ({ daemon, agents: [{ id: 'claude', installed: installed ? 'ok' : 'missing' }] }) as SetupStatus

function state(permissions: Record<string, PermissionState> = {}, tested: string[] = [], s = status(true, true)): SetupState {
  return { status: s, permissions, tested: new Set(tested) }
}

test('This Mac reads “Continue anyway” until the service runs and Notifications and Terminal are allowed', () => {
  const mac = step('mac')
  expect(mac.done(state())).toBe(false)
  expect(mac.done(state({ terminal: 'granted' }))).toBe(false)
  // Notifications can't say: a sent test is as far as setup can tell.
  expect(mac.done(state({ terminal: 'granted' }, ['notifications']))).toBe(true)
  expect(mac.done(state({ terminal: 'granted' }, ['notifications'], status(false, true)))).toBe(false)
})

test('Agents needs one installed agent, once the first check answers', () => {
  const agents = step('agents')
  expect(agents.done({ status: null, permissions: {}, tested: new Set() })).toBe(true)
  expect(agents.done(state({}, [], status(true, false)))).toBe(false)
  expect(agents.done(state())).toBe(true)
})

test('the permissions line counts what is allowed and names what is still needed', () => {
  expect(permissionSummary(state())).toEqual({ text: 'None allowed yet', tone: 'dim' })
  expect(permissionSummary(state({ microphone: 'granted' })).text).toBe('1 of 5 allowed · Notifications and Terminal needed')
  expect(permissionSummary(state({ terminal: 'granted' })).text).toBe('1 of 5 allowed · Notifications needed')
  expect(permissionSummary(state({ terminal: 'granted' }, ['notifications']))).toEqual({ text: '2 of 5 allowed', tone: 'ok' })
  const all = { terminal: 'granted', microphone: 'granted', 'input-monitoring': 'granted', 'screen-recording': 'granted' } as const
  expect(permissionSummary(state(all, ['notifications']))).toEqual({ text: 'All allowed', tone: 'ok' })
})

test('on Linux the macOS-only permissions are left out, so only Notifications is asked for', () => {
  const linux = { terminal: 'not_applicable', microphone: 'not_applicable', 'input-monitoring': 'not_applicable', 'screen-recording': 'not_applicable', notifications: 'unknown' } as const
  expect(permissionSummary(state(linux))).toEqual({ text: 'None allowed yet', tone: 'dim' })
  expect(step('mac').done(state(linux))).toBe(false)
  expect(permissionSummary(state(linux, ['notifications']))).toEqual({ text: 'All allowed', tone: 'ok' })
  expect(step('mac').done(state(linux, ['notifications']))).toBe(true)
})

test('only Phone, Your apps and Projects can be skipped, and Setup ends on the first mate', () => {
  expect(STEPS.filter((s) => s.canSkip).map((s) => s.id)).toEqual(['phone', 'apps', 'projects'])
  expect(STEPS.map((s) => s.id).slice(0, 6)).toEqual(['welcome', 'look', 'agents', 'mac', 'phone', 'apps'])
  expect(STEPS.at(-1)!.id).toBe('first')
})
