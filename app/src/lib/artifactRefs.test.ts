import { describe, expect, test } from 'bun:test'
import { artifactFooter, artifactQuery, dropQuery, urlsIn, type ArtifactPick } from './artifactRefs.ts'

describe('artifact refs', () => {
  test('urlsIn keeps query and fragment exactly, drops sentence punctuation, lists each once', () => {
    const u = 'https://example.com/a?x=1&y=%20z#frag'
    expect(urlsIn(`see ${u}. And (${u}) or http://h/p_(x) again ${u}`)).toEqual([u, 'http://h/p_(x)'])
    expect(urlsIn('no links, just #12')).toEqual([])
  })
  test('the # query is the last word only, and picking removes it', () => {
    expect(artifactQuery('look #pl')).toBe('pl')
    expect(artifactQuery('look #pl more')).toBeNull()
    expect(artifactQuery('see https://x/y#frag')).toBeNull()
    expect(dropQuery('look at #pl')).toBe('look at ')
    expect(dropQuery('#')).toBe('')
  })
  test('the footer names id and the version that will send', () => {
    const p: ArtifactPick = { id: 'a_1', title: 'Plan', name: 'plan.md', version: 2, source: '#4 eng', hint: '' }
    expect(artifactFooter([p])).toContain('- “Plan”: artifact a_1, v2, published by #4 eng, plan.md')
    expect(artifactFooter([p], new Map([['a_1', 5]]))).toContain('a_1, v5')
    expect(artifactFooter([])).toBe('')
  })
})
