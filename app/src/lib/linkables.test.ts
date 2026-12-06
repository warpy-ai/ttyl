import { expect, test } from 'bun:test'
import { hashQuery, insertLink, linkedFooter, matchLinkables, mateLinkables, subagentLinkables } from './linkables.ts'
import type { MateView, SubagentView } from './types.ts'

const mate = (id: string, number: number, name: string | null, extra: Partial<MateView> = {}) =>
  ({ id, number, name, status: 'waiting', ...extra }) as MateView

const lead = mate('a', 1, 'lead')
const tests = mate('b', 11, 'tests', { parent: 'a' })
const review = mate('c', 12, 'review')
const all = mateLinkables([lead, tests, review])

test('a # being typed at the end opens the menu; mid-word or after a space it does not', () => {
  expect(hashQuery('#')).toBe('')
  expect(hashQuery('look at #1')).toBe('1')
  expect(hashQuery('see #mate:te')).toBe('mate:te')
  expect(hashQuery('look at # ')).toBeNull()
  expect(hashQuery('color#fff')).toBeNull()
  expect(hashQuery('plain text')).toBeNull()
})

test('picking replaces the query with the token', () => {
  expect(insertLink('ask #te', '#11')).toBe('ask #11 ')
  expect(insertLink('#', '#1')).toBe('#1 ')
})

test('mates and helpers link by number; a helper names its parent', () => {
  expect(all.map((l) => [l.kind, l.token])).toEqual([
    ['mate', '#1'],
    ['helper', '#11'],
    ['mate', '#12'],
  ])
  expect(all[1]!.hint).toBe('helper of #1 lead')
})

test('numbers match by their start, words by any word in the title, mates before helpers', () => {
  expect(matchLinkables(all, '1').map((l) => l.token)).toEqual(['#1', '#12', '#11'])
  expect(matchLinkables(all, '11').map((l) => l.token)).toEqual(['#11'])
  expect(matchLinkables(all, 're').map((l) => l.token)).toEqual(['#12'])
  expect(matchLinkables(all, 'helper:').map((l) => l.token)).toEqual(['#11'])
  expect(matchLinkables(all, '').length).toBe(3)
})

test('only named subagents link, by name', () => {
  const subs = [
    { id: 's1', name: 'scout', description: 'find the bug', status: 'running' },
    { id: 's2', description: 'no name', status: 'completed' },
  ] as SubagentView[]
  const ls = subagentLinkables(subs, lead)
  expect(ls.map((l) => l.token)).toEqual(['scout'])
  expect(matchLinkables([...all, ...ls], 'sub:').map((l) => l.token)).toEqual(['scout'])
  expect(ls[0]!.line).toBe('scout: subagent of #1 lead, “find the bug” (running)')
})

test('the footer lists picked links still in the text, once each', () => {
  expect(linkedFooter('ask #11 and #12', [all[1]!, all[2]!, all[1]!])).toBe(
    'Linked:\n- #11 tests: helper of #1 lead, waiting\n- #12 review: a mate, waiting',
  )
  // Deleted from the text, or only a longer number left: not linked.
  expect(linkedFooter('ask #112', [all[1]!])).toBe('')
  expect(linkedFooter('nothing', [])).toBe('')
  // A longer name or a dotted word isn't the token; a full stop after it is.
  const scout = subagentLinkables([{ id: 's1', name: 'scout', description: '', status: 'running' } as SubagentView], lead)
  expect(linkedFooter('ask scout-2', scout)).toBe('')
  expect(linkedFooter('see scout.ts', scout)).toBe('')
  expect(linkedFooter('ask scout.', scout)).toContain('- scout:')
  expect(linkedFooter('ask #11.', [all[1]!])).toContain('- #11 tests')
})
