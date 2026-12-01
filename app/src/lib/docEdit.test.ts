import { describe, expect, test } from 'bun:test'
import { carryOver, dirty, editDoc, mapLine, mergeComment, placeComments, placedFrom, VIEWING, type DocEdit, type DocEditEvent } from './docEdit.ts'
import { blockOf, docBlocks } from './markdown.ts'
import type { ArtifactComment } from './types.ts'

// v3 of a meal plan, and the mate's v4: a line added under the title, and Thursday changed.
const V3 = '# Meal plan\n\n## Monday\n- Soup\n\n## Tuesday\n- Tacos\n\n## Wednesday\n- Pasta\n\n## Thursday\n- Pizza\n\n## Friday\n- Fish\n'
const V4 = '# Meal plan\n\nLess cooking midweek.\n\n## Monday\n- Soup\n\n## Tuesday\n- Tacos\n\n## Wednesday\n- Pasta\n\n## Thursday\n- Leftovers\n\n## Friday\n- Fish\n'
// What `GET /v1/artifacts/{id}/changes?from=3&to=4` answers (git's own diff).
const V3_TO_V4 = `--- a/v3
+++ b/v4
@@ -1,5 +1,7 @@
 # Meal plan

+Less cooking midweek.
+
 ## Monday
 - Soup

@@ -10,7 +12,7 @@
 - Pasta

 ## Thursday
-- Pizza
+- Leftovers

 ## Friday
 - Fish
`

const run = (events: DocEditEvent[], from: DocEdit = VIEWING) => events.reduce(editDoc, from)
const editing = run([{ do: 'edit', base: 3, text: V3 }, { do: 'type', text: V3.replace('Tacos', 'Burritos') }])

describe('editing a doc', () => {
  test('starts from the version shown, and a typed change makes it dirty', () => {
    const start = run([{ do: 'edit', base: 3, text: V3 }])
    expect(start).toEqual({ at: 'editing', base: 3, from: V3, text: V3 })
    expect(dirty(start)).toBe(false)
    expect(dirty(editing)).toBe(true)
  })

  test('a save that fails while the doc stayed put keeps your text and says why', () => {
    const s = run([{ do: 'save' }, { do: 'failed', error: 'no space left', latest: 3 }], editing)
    expect(s).toMatchObject({ at: 'editing', base: 3, error: 'no space left' })
    expect(s.at !== 'viewing' && s.text).toBe(V3.replace('Tacos', 'Burritos'))
  })

  test('cancel goes back to the doc, but not while a save is on its way', () => {
    expect(run([{ do: 'cancel' }], editing)).toEqual(VIEWING)
    expect(run([{ do: 'save' }, { do: 'cancel' }], editing).at).toBe('saving')
  })
})

describe('a stale base', () => {
  test('a refused save, because the mate published meanwhile, keeps your text and names its version', () => {
    const s = run([{ do: 'save' }, { do: 'failed', error: 'v4 is the latest now; edit that instead', latest: 4 }], editing)
    expect(s).toMatchObject({ at: 'stale', base: 3, latest: 4, text: V3.replace('Tacos', 'Burritos') })
  })

  test('a newer version arriving while you edit says so before you save', () => {
    expect(run([{ do: 'latest', latest: 4 }], editing)).toMatchObject({ at: 'stale', base: 3, latest: 4 })
    expect(run([{ do: 'latest', latest: 3 }], editing)).toBe(editing)
  })

  test('while saving, a new version is the save’s own until ttyld answers', () => {
    const saving = run([{ do: 'save' }], editing)
    expect(run([{ do: 'latest', latest: 4 }], saving)).toBe(saving)
  })

  test('the mate’s changes carry over onto your edit, which then saves on its version', () => {
    const stale = run([{ do: 'latest', latest: 4 }], editing)
    if (stale.at !== 'stale') throw new Error('not stale')
    const theirs = carryOver(stale.from, V3_TO_V4)
    const merged = carryOver(stale.text, V3_TO_V4)
    expect(theirs).toBe(V4)
    expect(merged).toBe(V4.replace('Tacos', 'Burritos'))
    const s = run([{ do: 'rebase', latest: 4, from: theirs!, text: merged! }, { do: 'save' }], stale)
    expect(s).toMatchObject({ at: 'saving', base: 4, text: V4.replace('Tacos', 'Burritos') })
  })

  test('your edit of the line the mate changed doesn’t carry over', () => {
    expect(carryOver(V3.replace('Pizza', 'Pasta again'), V3_TO_V4)).toBeNull()
  })

  test('keeping your text over the mate’s version saves it on that version', () => {
    const stale = run([{ do: 'latest', latest: 4 }], editing)
    const s = run([{ do: 'rebase', latest: 4, from: V4, text: V3.replace('Tacos', 'Burritos') }, { do: 'save' }], stale)
    expect(s).toMatchObject({ at: 'saving', base: 4, text: V3.replace('Tacos', 'Burritos') })
  })

  test('a choice made for v4 after v5 came in is dropped', () => {
    const stale = run([{ do: 'latest', latest: 4 }, { do: 'latest', latest: 5 }], editing)
    expect(stale).toMatchObject({ at: 'stale', latest: 5 })
    expect(run([{ do: 'rebase', latest: 4, from: V4, text: V4 }], stale)).toBe(stale)
  })
})

const comment = (id: string, version: number, line: number, more: Partial<ArtifactComment> = {}): ArtifactComment => ({
  id,
  artifact_id: 'a_1',
  version,
  line,
  body: `on ${line}`,
  author: 'owner',
  created_at: Number(id.slice(1)),
  ...more,
})

describe('comments on a newer version', () => {
  test('a comment follows its line through the diff', () => {
    expect(mapLine(V3_TO_V4, 1)).toBe(1)
    // "- Tacos" moved down two lines.
    expect(mapLine(V3_TO_V4, 7)).toBe(9)
    expect(mapLine(V3_TO_V4, 16)).toBe(18)
    expect(mapLine('', 7)).toBe(7)
  })

  test('a comment whose line changed drifts off it', () => {
    expect(mapLine(V3_TO_V4, 13)).toBeNull()
  })

  test('v4 shows its own comments, and v3’s open ones where their lines went', () => {
    const all = [comment('c1', 3, 7), comment('c2', 3, 13), comment('c3', 4, 2), comment('c4', 3, 16, { resolved_by: 4 })]
    expect(placedFrom(all, 4)).toEqual([3])
    const placed = placeComments(all, 4, new Map([[3, V3_TO_V4]]))
    expect(placed.map((p) => [p.comment.id, p.line])).toEqual([
      ['c1', 9],
      ['c2', null],
      ['c3', 2],
    ])
  })

  test('a resolved comment shows on the version it was made on', () => {
    const placed = placeComments([comment('c4', 3, 16, { resolved_by: 4 })], 3, new Map())
    expect(placed.map((p) => [p.comment.id, p.line])).toEqual([['c4', 16]])
  })

  test('a comment waits for its diff, and one from a pruned version drifts', () => {
    const all = [comment('c1', 3, 7)]
    expect(placeComments(all, 4, new Map())).toEqual([])
    expect(placeComments(all, 4, new Map([[3, null]])).map((p) => p.line)).toEqual([null])
  })

  test('a late copy of a comment never takes back that it was sent or resolved', () => {
    let all = mergeComment(new Map(), comment('c1', 3, 7))
    all = mergeComment(all, comment('c1', 3, 7, { sent_at: 10, resolved_by: 4 }))
    all = mergeComment(all, comment('c1', 3, 7))
    all = mergeComment(all, comment('c0', 3, 2))
    expect(all.get('a_1')!.map((c) => [c.id, c.sent_at, c.resolved_by])).toEqual([
      ['c0', undefined, undefined],
      ['c1', 10, 4],
    ])
  })
})

describe('the lines of a doc you can comment on', () => {
  const doc = '# Plan\n\nIntro line one.\nIntro line two.\n\n- Soup\n- Tacos\n  - with salsa\n\n1. Shop\n1. Cook\n'
  const blocks = docBlocks(doc)

  test('each block and list item starts on its own line', () => {
    expect(blocks.map((b) => [b.line, b.item])).toEqual([
      [1, false],
      [3, false],
      [6, false],
      [7, true],
      [10, false],
      [11, true],
    ])
  })

  test('an ordered item keeps its number when it renders alone', () => {
    expect(blocks[5]!.text).toBe('2. Cook')
  })

  test('a line inside a block belongs to it', () => {
    expect(blockOf(blocks, 4)).toBe(1)
    expect(blockOf(blocks, 8)).toBe(3)
    expect(blockOf(blocks, 1)).toBe(0)
    expect(blockOf(blocks, 99)).toBe(5)
  })
})
