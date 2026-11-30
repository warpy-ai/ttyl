import { describe, expect, test } from 'bun:test'
import { available, hasSource, mergeArtifact, onLatest, openAt, parseArtifactTab, artifactTabId, parseTable } from './artifacts.ts'
import type { ArtifactView } from './types.ts'

const view = (latest: number, title = 'Meal plan'): ArtifactView => ({
  id: 'a_1',
  mate_id: 'c_1',
  workspace_id: 1,
  title,
  kind: 'doc',
  name: 'meal-plan.md',
  latest,
  created_at: 1,
  updated_at: latest,
  versions: Array.from({ length: latest }, (_, i) => ({ n: i + 1, size: 10, created_at: i + 1 })),
})

describe('the artifact store', () => {
  test('keeps the latest version per artifact', () => {
    let all = new Map<string, ArtifactView>()
    all = mergeArtifact(all, view(1))
    all = mergeArtifact(all, view(2))
    expect(all.get('a_1')!.latest).toBe(2)
  })

  test('a late event for an older version does not win', () => {
    const all = mergeArtifact(mergeArtifact(new Map(), view(3)), view(2))
    expect(all.get('a_1')!.latest).toBe(3)
  })

  test('a new title on the same version replaces it', () => {
    const all = mergeArtifact(mergeArtifact(new Map(), view(2)), view(2, 'Week plan'))
    expect(all.get('a_1')!.title).toBe('Week plan')
  })
})

describe('a new version while the tab is open', () => {
  test('a tab on the latest version moves to the new one and says so', () => {
    const tab = onLatest(openAt(2, 2), 3)
    expect(tab).toEqual({ version: 3, follow: true, moved: true })
    expect(available(tab, 3)).toBeNull()
  })

  test('a tab on an older version you picked stays, and offers the new one', () => {
    const tab = onLatest(openAt(1, 2), 3)
    expect(tab).toEqual({ version: 1, follow: false, moved: false })
    expect(available(tab, 3)).toBe(3)
  })

  test('nothing changes until a newer version arrives', () => {
    const tab = openAt(2, 2)
    expect(onLatest(tab, 2)).toBe(tab)
  })
})

test('artifact tab ids', () => {
  expect(parseArtifactTab(artifactTabId('a_1'))).toBe('a_1')
  expect(parseArtifactTab('pr:o/r#1')).toBeNull()
})

test('tables: quotes, separators and new lines in fields', () => {
  expect(parseTable('day,meal\nMon,"Soup, bread"\r\nTue,"say ""hi""\nthen"\n', ',')).toEqual([
    ['day', 'meal'],
    ['Mon', 'Soup, bread'],
    ['Tue', 'say "hi"\nthen'],
  ])
  expect(parseTable('a\tb\n1\t2', '\t')).toEqual([
    ['a', 'b'],
    ['1', '2'],
  ])
})

describe('a diagram', () => {
  test('shows as its source until it has a renderer', () => {
    expect(hasSource('diagram', 'flow.mmd')).toBe(false)
  })
})
