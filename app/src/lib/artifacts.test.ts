import { describe, expect, test } from 'bun:test'
import { afterRestore, available, canRestore, changesFrom, panes, frameHeight, framed, hasSource, MAX_FRAME_HEIGHT, mergeArtifact, onLatest, openAt, parseArtifactTab, artifactTabId, parseTable, reopen } from './artifacts.ts'
import { editDoc, VIEWING } from './docEdit.ts'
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
  grants: [],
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

  test('an edit you are making stays when the tab moves or its card is opened again', () => {
    const edit = editDoc(VIEWING, { do: 'edit', base: 2, text: 'plan' })
    const tab = { ...openAt(2, 2), edit }
    expect(onLatest(tab, 3).edit).toBe(edit)
    expect(reopen(tab, 1, 3)).toEqual({ version: 1, follow: false, moved: false, edit })
    expect(reopen({ ...tab, edit: VIEWING }, 1, 3)).toEqual(openAt(1, 3))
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

test('a page and a diagram show rendered in a frame, or as their source', () => {
  expect(framed('page')).toBe(true)
  expect(framed('diagram')).toBe(true)
  expect(framed('doc')).toBe(false)
  expect(framed('image')).toBe(false)
  expect(hasSource('page', 'dash.html')).toBe(true)
  expect(hasSource('diagram', 'flow.mmd')).toBe(true)
  expect(hasSource('code', 'main.rs')).toBe(false)
})

describe('the page frame', () => {
  const frame = { name: 'the frame' }
  const height = (data: unknown, source: unknown = frame) => frameHeight({ source, data }, frame)

  test('takes a height from its own frame', () => {
    expect(height({ kind: 'height', height: 420 })).toBe(420)
    expect(height({ kind: 'height', height: 0 })).toBe(0)
    expect(height({ kind: 'height', height: 99.2 })).toBe(100)
  })

  test('ignores a message from any other window', () => {
    expect(height({ kind: 'height', height: 420 }, { name: 'another frame' })).toBeNull()
    expect(height({ kind: 'height', height: 420 }, null)).toBeNull()
    expect(frameHeight({ source: null, data: { kind: 'height', height: 420 } }, null)).toBeNull()
    expect(frameHeight({ source: undefined, data: { kind: 'height', height: 420 } }, undefined)).toBeNull()
  })

  test('ignores every other kind of message', () => {
    for (const data of [{ kind: 'invoke', cmd: 'api' }, { kind: 'theme' }, { height: 420 }, 'height', 420, null, undefined]) {
      expect(height(data)).toBeNull()
    }
  })

  test('ignores a height that is oversize or not a number', () => {
    expect(height({ kind: 'height', height: MAX_FRAME_HEIGHT })).toBe(MAX_FRAME_HEIGHT)
    for (const h of [MAX_FRAME_HEIGHT + 1, 1e12, Infinity, NaN, -1, '420', null]) {
      expect(height({ kind: 'height', height: h })).toBeNull()
    }
  })
})

describe('changes and restore', () => {
  const at = (kind: ArtifactView['kind'], name: string, latest = 2): ArtifactView => ({ ...view(latest), kind, name })

  test('Changes is offered for every text kind, page and diagram source included', () => {
    for (const [kind, name] of [
      ['doc', 'plan.md'],
      ['code', 'main.rs'],
      ['table', 'meals.csv'],
      ['page', 'dash.html'],
      ['diagram', 'flow.mmd'],
    ] as const) {
      expect(panes(at(kind, name), 2)).toContain('changes')
      expect(changesFrom(at(kind, name), 2)).toBe(1)
    }
  })

  test('no Changes for an image, an SVG included, or for the first version', () => {
    expect(panes(at('image', 'chart.png'), 2)).toEqual(['preview'])
    expect(panes(at('image', 'logo.svg'), 2)).toEqual(['preview', 'source'])
    expect(panes(at('doc', 'plan.md'), 1)).toEqual(['preview', 'source'])
    expect(panes(at('code', 'main.rs'), 1)).toEqual(['source'])
  })

  test('changes are measured from the version kept before, when older ones were pruned', () => {
    const a = { ...view(9), versions: [1, 4, 8, 9].map((n) => ({ n, size: 1, created_at: n })) }
    expect(changesFrom(a, 9)).toBe(8)
    expect(changesFrom(a, 8)).toBe(4)
    expect(changesFrom(a, 1)).toBeNull()
  })

  test('Restore is hidden on the latest version and offered on an older one', () => {
    expect(canRestore(openAt(3, 3), 3)).toBe(false)
    expect(canRestore(openAt(1, 3), 3)).toBe(true)
  })

  test('after a restore the tab is on the new version and says so', () => {
    expect(afterRestore(view(3), 2)).toEqual({ version: 3, follow: true, moved: true })
    // Restoring bytes equal to the latest makes no new version.
    expect(afterRestore(view(2), 2)).toEqual({ version: 2, follow: true, moved: false })
  })
})
