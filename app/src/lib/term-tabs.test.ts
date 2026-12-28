// Which term each Terminal tab of the side panel holds (#1086).

import { expect, test } from 'bun:test'
import { reconcileTerms } from './term-tabs.ts'
import type { TermView } from './types.ts'

const term = (id: string, by = 'owner', kind: TermView['kind'] = 'shell'): TermView => ({
  id,
  mate_id: 'c1',
  kind,
  title: 'Terminal',
  command: ['zsh', '-l'],
  cwd: '~/ttyl',
  opened_by: by,
  created_at: 1,
})

test('the tab that asked for a shell gets it, whichever answer arrives first', () => {
  const first = reconcileTerms({}, ['surface:terminal'], 'surface:terminal', [term('t1')])
  expect(first.bind).toEqual({ 'surface:terminal': 't1' })
  expect(first.tabs).toEqual(['surface:terminal'])
  expect(first.claim).toBeNull()
  expect(first.opened).toEqual([])
  // Running it again binds nothing new.
  const again = reconcileTerms(first.bind, first.tabs, first.claim, [term('t1')])
  expect(again).toMatchObject({ bind: { 'surface:terminal': 't1' }, opened: [], closed: [] })
})

test('a term a mate opened gets a tab of its own, with a dot', () => {
  const out = reconcileTerms({ 'surface:terminal': 't1' }, ['surface:terminal'], null, [term('t1'), term('t2', 'c1', 'run')])
  expect(out.tabs).toEqual(['surface:terminal', 'surface:terminal:2'])
  expect(out.bind).toEqual({ 'surface:terminal': 't1', 'surface:terminal:2': 't2' })
  expect(out.fresh).toEqual(['surface:terminal:2'])
  expect(out.opened).toEqual(['surface:terminal:2'])
})

test('a term the CLI opened comes up without a dot, beside the other tabs', () => {
  const out = reconcileTerms({}, ['surface:browser'], null, [term('t9')])
  expect(out.tabs).toEqual(['surface:browser', 'surface:terminal'])
  expect(out.fresh).toEqual([])
  expect(out.opened).toEqual(['surface:terminal'])
})

test("a sign-in term never becomes a tab: it shows in the chat", () => {
  expect(reconcileTerms({}, [], null, [term('t3', 'owner', 'login')])).toMatchObject({ tabs: [], bind: {}, opened: [] })
})

test('a tab whose term is gone closes, and the rest keep their terms', () => {
  const bind = { 'surface:terminal': 't1', 'surface:terminal:2': 't2' }
  const out = reconcileTerms(bind, ['surface:terminal', 'surface:terminal:2'], null, [term('t2')])
  expect(out.closed).toEqual(['surface:terminal'])
  expect(out.tabs).toEqual(['surface:terminal:2'])
  expect(out.bind).toEqual({ 'surface:terminal:2': 't2' })
})

test('a tab that is gone takes its binding with it', () => {
  const out = reconcileTerms({ 'surface:terminal': 't1' }, [], null, [])
  expect(out.bind).toEqual({})
  expect(out.closed).toEqual([])
})

test('a term that was already open gets no tab, but a tab that holds one keeps it', () => {
  const seen = new Set(['t1'])
  expect(reconcileTerms({}, [], null, [term('t1')], seen)).toMatchObject({ tabs: [], opened: [] })
  // The panel was closed, not the term: its tab comes back bound to it.
  expect(reconcileTerms({ 'surface:terminal': 't1' }, ['surface:terminal'], null, [term('t1')], seen)).toMatchObject({
    bind: { 'surface:terminal': 't1' },
    closed: [],
  })
})

test('a claim takes the new term, never the shell that was already open', () => {
  const out = reconcileTerms({}, ['surface:terminal'], 'surface:terminal', [term('old'), term('new')], new Set(['old']))
  expect(out.bind).toEqual({ 'surface:terminal': 'new' })
  expect(out.tabs).toEqual(['surface:terminal'])
  expect(out.opened).toEqual([])
})

test('the claim waits for the owner’s own term, not a mate’s', () => {
  const out = reconcileTerms({}, ['surface:terminal'], 'surface:terminal', [term('t5', 'c1')])
  expect(out.claim).toBe('surface:terminal')
  expect(out.bind).toEqual({ 'surface:terminal:2': 't5' })
  expect(out.fresh).toEqual(['surface:terminal:2'])
})
