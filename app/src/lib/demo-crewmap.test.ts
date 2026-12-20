import { expect, test } from 'bun:test'
import { mapText } from './crewMap.ts'
import { createDemoCrewMap, readMap } from './demo-crewmap.ts'

// The demo's crew map (H8, C9): what the editor writes reads back the same,
// a broken draft says why, and the Captain's proposal applies and undoes.

test('a map the editor writes reads back as the same stages', () => {
  const demo = createDemoCrewMap()
  const map = demo.api('GET', 1, '', undefined) as ReturnType<typeof readMap> & { text: string }
  expect(map.error).toBeNull()
  expect(map.stages.map((s) => s.stage)).toEqual(['triage', 'implement', 'review'])
  expect(readMap(mapText(map.stages)).stages).toEqual(map.stages)
})

test('a draft that hands to a stage the map lacks is refused, and nothing is saved', () => {
  const demo = createDemoCrewMap()
  const bad = 'stages:\n  build:\n    role: code\n    to:\n      - stage: ship\n'
  expect((demo.api('POST', 1, 'check', { text: bad }) as { error: string }).error).toBe("stage `build` hands to `ship`, which isn't a stage")
  expect(() => demo.api('PUT', 1, '', { text: bad })).toThrow('ship')
  expect((demo.api('GET', 1, '', undefined) as { stored: boolean }).stored).toBe(false)
})

test('accepting the proposal adds its stage, and undo puts the map back', () => {
  const demo = createDemoCrewMap()
  const card = (demo.api('GET', 1, 'settings', undefined) as { proposal: { card: string } }).proposal.card
  expect(card).toBeTruthy()
  const out = demo.api('POST', 1, 'answer', { answer: 'accept' }) as { map: { stages: { stage: string }[] } }
  expect(out.map.stages.map((s) => s.stage)).toEqual(['triage', 'implement', 'review', 'qa'])
  expect((demo.api('GET', 1, 'settings', undefined) as { proposal: unknown; can_undo: boolean }).can_undo).toBe(true)
  const back = demo.api('POST', 1, 'undo', {}) as { stages: { stage: string }[] }
  expect(back.stages.map((s) => s.stage)).toEqual(['triage', 'implement', 'review'])
})
