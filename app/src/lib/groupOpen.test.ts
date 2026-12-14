import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'

beforeAll(() => GlobalRegistrator.register({ url: 'http://localhost:5173/' }))
afterAll(() => GlobalRegistrator.unregister())

test('Settled starts collapsed, the rest open, and each workspace remembers its own', async () => {
  const { isOpen, loadGroupOpen, saveGroupOpen } = await import('./groupOpen.ts')
  const fresh = loadGroupOpen(1)
  expect(isOpen(fresh, 'settled')).toBe(false)
  for (const g of ['needs_you', 'working', 'later'] as const) expect(isOpen(fresh, g)).toBe(true)
  saveGroupOpen(1, { settled: true, working: false })
  expect(isOpen(loadGroupOpen(1), 'settled')).toBe(true)
  expect(isOpen(loadGroupOpen(1), 'working')).toBe(false)
  expect(isOpen(loadGroupOpen(2), 'settled')).toBe(false)
  localStorage.setItem('ttyl.sidebar.groups.3', '[1')
  expect(loadGroupOpen(3)).toEqual({})
})
