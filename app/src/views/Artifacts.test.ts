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

describe('a card preview', () => {
  const enc = (s: string) => new TextEncoder().encode(s)
  test('a doc shows its first lines, headings marked', async () => {
    const { thumbOf } = await import('../lib/thumbs.ts')
    expect(thumbOf({ kind: 'doc', name: 'plan.md' }, enc('# Meal plan\n\n- **Monday**: soup\n```\ncode\n```\n'))).toEqual({
      kind: 'lines',
      mono: false,
      lines: [{ text: 'Meal plan', head: true }, { text: 'Monday: soup' }, { text: 'code' }],
    })
  })

  test('a doc table reads as cells, a task as its text', async () => {
    const { thumbOf } = await import('../lib/thumbs.ts')
    expect(thumbOf({ kind: 'doc', name: 'plan.md' }, enc('| Day | Dinner |\n|---|---|\n| Mon | Soup |\n- [ ] Buy lentils\n'))).toEqual({
      kind: 'lines',
      mono: false,
      lines: [{ text: 'Day · Dinner' }, { text: 'Mon · Soup' }, { text: 'Buy lentils' }],
    })
  })

  test("a page shows its text, never its scripts", async () => {
    const { thumbOf } = await import('../lib/thumbs.ts')
    const t = thumbOf({ kind: 'page', name: 'x.html' }, enc('<html><head><title>Sales</title><script>alert(1)</script></head><body><h1>Q3</h1><p>Up 4%</p></body></html>'))
    expect(t).toEqual({ kind: 'lines', mono: false, lines: [{ text: 'Sales', head: true }, { text: 'Q3', head: true }, { text: 'Up 4%' }] })
  })

  test('a table shows its first rows, an image itself, code its lines in mono', async () => {
    const { thumbOf } = await import('../lib/thumbs.ts')
    expect(thumbOf({ kind: 'table', name: 't.csv' }, enc('a,b\n1,2\n'))).toEqual({ kind: 'table', rows: [['a', 'b'], ['1', '2']] })
    expect(thumbOf({ kind: 'image', name: 'p.png' }, new Uint8Array([1, 2]))).toEqual({ kind: 'image', url: 'data:image/png;base64,AQI=' })
    expect(thumbOf({ kind: 'code', name: 'a.ts' }, enc('const a = 1\n\n\tb()\n'))).toEqual({ kind: 'lines', mono: true, lines: [{ text: 'const a = 1' }, { text: '  b()' }] })
  })

  test('a big version keeps the placeholder without fetching it', async () => {
    const { loadThumb, MAX_THUMB_BYTES } = await import('../lib/thumbs.ts')
    let asked = 0
    const bridge = { artifactBytes: async () => (asked++, new Uint8Array()) }
    const big = { id: 'big', kind: 'image' as const, name: 'p.png', latest: 2, versions: [{ n: 2, size: MAX_THUMB_BYTES + 1, created_at: 0 }] }
    expect(await loadThumb(bridge, big)).toBeNull()
    expect(asked).toBe(0)
  })
})
