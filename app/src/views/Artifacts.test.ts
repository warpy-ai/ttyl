import { describe, expect, test } from 'bun:test'
import { shownArtifacts } from './Artifacts.tsx'
import type { ArtifactView } from '../lib/types.ts'

const art = (id: string, workspace_id: number, updated_at: number, title: string, name = `${id}.md`): ArtifactView => ({
  id,
  mate_id: 'm',
  workspace_id,
  title,
  kind: 'doc',
  name,
  latest: 1,
  created_at: 0,
  updated_at,
  versions: [],
  grants: [],
})

const all = [
  art('a', 1, 100, 'Meal plan', 'meal-plan.md'),
  art('b', 2, 300, 'Release notes'),
  art('c', 1, 200, 'Launch dashboard', 'dash.html'),
  art('d', 2, 200, 'Meal costs', 'costs.csv'),
]
const ids = (list: ArtifactView[]) => list.map((a) => a.id)

describe('shownArtifacts', () => {
  test('every artifact, newest change first; a tie keeps a steady order', () => {
    expect(ids(shownArtifacts(all, { workspace: null, query: '' }))).toEqual(['b', 'c', 'd', 'a'])
  })

  test('one workspace', () => {
    expect(ids(shownArtifacts(all, { workspace: 1, query: '' }))).toEqual(['c', 'a'])
    expect(ids(shownArtifacts(all, { workspace: 3, query: '' }))).toEqual([])
  })

  test('words match the title or the file name, in any case and order', () => {
    expect(ids(shownArtifacts(all, { workspace: null, query: 'MEAL' }))).toEqual(['d', 'a'])
    expect(ids(shownArtifacts(all, { workspace: null, query: 'costs meal' }))).toEqual(['d'])
    expect(ids(shownArtifacts(all, { workspace: null, query: 'dash.html' }))).toEqual(['c'])
    expect(ids(shownArtifacts(all, { workspace: 2, query: 'meal' }))).toEqual(['d'])
  })
})
