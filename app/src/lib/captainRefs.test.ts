import { expect, test } from 'bun:test'
import { captainSegments } from './captainRefs.ts'
import type { ArtifactView, MateView } from './types.ts'

const mate = { id: 'c_1', number: 34, name: 'implement' } as MateView
const art = (id: string, name: string, updated_at: number) => ({ id, name, updated_at, mate_id: 'c_1', title: name }) as ArtifactView

test('a #N naming a mate, a link and an artifact file name each get a segment', () => {
  const segs = captainSegments('Ask #34 about plan.md, see https://example.com/x.', [mate], [art('a1', 'plan.md', 1)])
  expect(segs.map((s) => s.t)).toEqual(['text', 'mate', 'text', 'artifact', 'text', 'url', 'text'])
  expect(segs.find((s) => s.t === 'url')).toMatchObject({ url: 'https://example.com/x' })
})

test('an unknown #N stays text and an unknown file stays code', () => {
  const segs = captainSegments('#99 and other.md', [mate], [art('a1', 'plan.md', 1)])
  expect(segs.map((s) => s.t)).toEqual(['text', 'code'])
})

test('the newest artifact of a name wins', () => {
  const segs = captainSegments('plan.md', [], [art('old', 'plan.md', 1), art('new', 'plan.md', 5)])
  expect(segs[0]).toMatchObject({ t: 'artifact', artifact: { id: 'new' } })
})
