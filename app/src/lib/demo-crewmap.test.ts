import { expect, test } from 'bun:test'
import { mapText } from './crewMap.ts'
import { createDemoCrewMap, readMap } from './demo-crewmap.ts'

// The demo's crew map (H8, C9): what the editor writes reads back the same,
// a broken draft says why, and the Captain's proposal applies and undoes.

test('a map the editor writes reads back as the same stages', () => {
  const demo = createDemoCrewMap()
  const map = demo.api('GET', 1, '', undefined) as ReturnType<typeof readMap> & { text: string }
  expect(map.error).toBeNull()
  expect(map.stages.map((s) => s.stage)).toEqual(['triage', 'plan', 'implement', 'review', 'qa'])
  expect(readMap(mapText(map.stages)).stages).toEqual(map.stages)
})

test("the owner's map was edited two days ago, and a save stamps it now", () => {
  const demo = createDemoCrewMap()
  const map = demo.api('GET', 1, '', undefined) as { stored: boolean; edited_at: number; text: string }
  expect(map.stored).toBe(true)
  expect(Math.round((Date.now() - map.edited_at) / 86_400_000)).toBe(2)
  const saved = demo.api('PUT', 1, '', { text: map.text }) as { edited_at: number }
  expect(Date.now() - saved.edited_at).toBeLessThan(1000)
})

test('a draft that hands to a stage the map lacks is refused, and nothing is saved', () => {
  const demo = createDemoCrewMap()
  const before = (demo.api('GET', 1, '', undefined) as { text: string }).text
  const bad = 'stages:\n  build:\n    role: code\n    to:\n      - stage: ship\n'
  expect((demo.api('POST', 1, 'check', { text: bad }) as { error: string }).error).toBe("stage `build` hands to `ship`, which isn't a stage")
  expect(() => demo.api('PUT', 1, '', { text: bad })).toThrow('ship')
  expect((demo.api('GET', 1, '', undefined) as { text: string }).text).toBe(before)
})

test('accepting the proposal adds the second review lane, and undo puts the map back', () => {
  const demo = createDemoCrewMap()
  const card = (demo.api('GET', 1, 'settings', undefined) as { proposal: { card: string } }).proposal.card
  expect(card).toBeTruthy()
  expect((demo.api('POST', 1, 'scan', {}) as { note: string }).note).toBe('a second review lane: review waited 38 min twice today.')
  const review = (m: { stages: { stage: string; split: { mate: string | null } }[] }) => m.stages.find((s) => s.stage === 'review')!.split.mate
  const out = demo.api('POST', 1, 'answer', { answer: 'accept' }) as { map: { stages: { stage: string; split: { mate: string | null } }[] } }
  expect(review(out.map)).toBe('a second reviewer while two PRs wait')
  expect((demo.api('GET', 1, 'settings', undefined) as { proposal: unknown; can_undo: boolean }).can_undo).toBe(true)
  const back = demo.api('POST', 1, 'undo', {}) as { stages: { stage: string; split: { mate: string | null } }[] }
  expect(review(back)).toBeNull()
})
