import { describe, expect, test } from 'bun:test'
import { applyDraft, cutDraft, draftTabKey, isProvisional, provisional, titleOf } from './artifactDraft.ts'
import type { StreamEvent } from './types.ts'

type Ev = Extract<StreamEvent, { type: 'artifact_draft' }>
const ev = (over: Partial<Ev>): Ev => ({ type: 'artifact_draft', mate_id: 'm', id: 't1', name: 'plan.md', kind: 'doc', field: 'content', append: '', ...over })

describe('applyDraft', () => {
  test('the text of a call adds up, and the draft goes when it ends', () => {
    let d = applyDraft(undefined, ev({ append: '# Pl' }))
    d = applyDraft(d ?? undefined, ev({ append: 'an\n' }))
    expect(d).toMatchObject({ call: 't1', name: 'plan.md', content: '# Plan\n', change: '' })
    expect(applyDraft(d ?? undefined, ev({ field: '', end: 'committed', artifact: 'a_1' }))).toBeNull()
    expect(applyDraft(d ?? undefined, ev({ field: '', end: 'dropped' }))).toBeNull()
  })
  test('a change to a file is kept apart from the file, per field', () => {
    let d = applyDraft(undefined, ev({ artifact: 'a_1', field: 'new_string', append: 'two' }))
    d = applyDraft(d ?? undefined, ev({ artifact: 'a_1', field: 'new_string', append: ' lines' }))
    expect(d).toMatchObject({ artifact: 'a_1', content: '', changeField: 'new_string', change: 'two lines' })
    expect(draftTabKey(d!)).toBe('a_1')
  })
  test('a draft with no artifact has a tab of its own, until its version exists', () => {
    const d = applyDraft(undefined, ev({ append: 'x' }))!
    expect(draftTabKey(d)).toBe('draft:t1')
    expect(isProvisional('draft:t1')).toBe(true)
    expect(isProvisional('a_1')).toBe(false)
    const v = provisional(d, 'm_1', 5)
    expect(v).toMatchObject({ id: 'draft:t1', title: 'Plan', kind: 'doc', latest: 0, versions: [] })
    expect(titleOf('meal-plan.md')).toBe('Meal plan')
  })
})

describe('cutDraft', () => {
  test('Markdown is drawn by whole block, never into an open fence', () => {
    expect(cutDraft('doc', '# Title\n\nFirst para\n\nSecond, still wri')).toEqual({ head: '# Title\n\nFirst para\n\n', tail: 'Second, still wri' })
    expect(cutDraft('doc', '# Only a heading, not closed')).toEqual({ head: '', tail: '# Only a heading, not closed' })
    const fenced = 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2'
    expect(cutDraft('doc', fenced)).toEqual({ head: 'Intro\n\n', tail: '```ts\nconst a = 1\n\nconst b = 2' })
    expect(cutDraft('doc', 'Intro\n\n```ts\nx\n```\n\nafter')).toEqual({ head: 'Intro\n\n```ts\nx\n```\n\n', tail: 'after' })
  })
  test('a table, a diagram and code are drawn by whole line', () => {
    expect(cutDraft('table', 'a,b\n1,2\n3,')).toEqual({ head: 'a,b\n1,2\n', tail: '3,' })
    expect(cutDraft('diagram', 'graph TD\n  A-->B\n  B--')).toEqual({ head: 'graph TD\n  A-->B\n', tail: '  B--' })
    expect(cutDraft('code', 'one line')).toEqual({ head: '', tail: 'one line' })
  })
  test('a page and an image wait to be whole', () => {
    expect(cutDraft('page', '<p>hi</p>\n')).toEqual({ head: '', tail: '<p>hi</p>\n' })
  })
})

describe('pageSrcdoc', () => {
  test('the policy goes after the doctype, so the page keeps standards mode', async () => {
    const { pageSrcdoc } = await import('./artifactDraft.ts')
    expect(pageSrcdoc('<!DOCTYPE html><p>a')).toMatch(/^<!DOCTYPE html><meta http-equiv="Content-Security-Policy"[^>]*><p>a$/)
    expect(pageSrcdoc('<p>a')).toMatch(/^<meta/)
  })
})
