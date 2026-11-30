import { describe, expect, it } from 'bun:test'
import { checksLine, diffRows, githubRef, notesMessage, parsePullTab, pullTabId, readiness } from './pulls.ts'
import type { PullDetail } from './types.ts'

const pr = (over: Partial<PullDetail> = {}): PullDetail => ({
  repo: 'o/r',
  number: 7,
  url: 'https://github.com/o/r/pull/7',
  title: 't',
  body: '',
  state: 'open',
  head: 'feat',
  base: 'main',
  head_sha: 'abc',
  additions: 1,
  deletions: 0,
  changed_files: 1,
  commits: 1,
  checks: [],
  files: [],
  timeline: [],
  can_act: true,
  ...over,
})

describe('pull tabs and links', () => {
  it('round-trips a tab id', () => {
    expect(parsePullTab(pullTabId('warpy-ai/ttyl', 80))).toEqual({ repo: 'warpy-ai/ttyl', n: 80 })
    expect(parsePullTab('helper-id')).toBeNull()
  })
  it('reads pull and issue URLs', () => {
    expect(githubRef('https://github.com/o/r/pull/12/files')).toEqual({ repo: 'o/r', n: 12, kind: 'pull' })
    expect(githubRef('https://github.com/o/r/issues/3#issuecomment-1')).toEqual({ repo: 'o/r', n: 3, kind: 'issue' })
    expect(githubRef('https://github.com/o/r/blob/main/x.ts')).toBeNull()
    expect(githubRef('https://example.com/o/r/pull/1')).toBeNull()
  })
})

describe('checks and readiness', () => {
  it('counts checks by outcome', () => {
    expect(checksLine([])).toBe('No checks')
    expect(
      checksLine([
        { name: 'a', status: 'completed', conclusion: 'failure' },
        { name: 'b', status: 'in_progress' },
        { name: 'c', status: 'completed', conclusion: 'success' },
        { name: 'd', status: 'completed', conclusion: 'success' },
      ]),
    ).toBe('1 failing · 1 running · 2 passed')
  })
  it('says why it can or cannot merge', () => {
    expect(readiness(pr({ mergeable_state: 'clean' }))).toEqual({ text: 'Ready to merge', tone: 'ok' })
    expect(readiness(pr({ mergeable_state: 'dirty' })).text).toBe('Conflicts with main')
    expect(readiness(pr({ state: 'merged' })).text).toBe('Merged')
    expect(readiness(pr({ state: 'draft' })).tone).toBe('neutral')
    expect(readiness(pr({ mergeable_state: 'clean', checks: [{ name: 'x', status: 'queued' }] })).tone).toBe('running')
  })
})

describe('diffs', () => {
  it('numbers old and new lines', () => {
    const rows = diffRows('@@ -10,3 +10,4 @@ fn x\n ctx\n-old\n+new\n+more\n ctx2\n\\ No newline at end of file')
    expect(rows[0]).toEqual({ t: 'hunk', text: '@@ -10,3 +10,4 @@ fn x' })
    expect(rows[1]).toEqual({ t: 'ctx', text: 'ctx', old: 10, new: 10 })
    expect(rows[2]).toEqual({ t: 'del', text: 'old', old: 11 })
    expect(rows[3]).toEqual({ t: 'add', text: 'new', new: 11 })
    expect(rows[4]).toEqual({ t: 'add', text: 'more', new: 12 })
    expect(rows[5]).toEqual({ t: 'ctx', text: 'ctx2', old: 12, new: 13 })
    expect(rows[6]).toEqual({ t: 'note', text: 'No newline at end of file' })
  })
  it('skips the file headers and the trailing new line', () => {
    const rows = diffRows('--- a/v1\n+++ b/v2\n@@ -1,2 +1,2 @@\n-Tuesday: soup\n+Tuesday: tacos\n Wednesday: pasta\n')
    expect(rows).toEqual([
      { t: 'hunk', text: '@@ -1,2 +1,2 @@' },
      { t: 'del', text: 'Tuesday: soup', old: 1 },
      { t: 'add', text: 'Tuesday: tacos', new: 1 },
      { t: 'ctx', text: 'Wednesday: pasta', old: 2, new: 2 },
    ])
  })
  it('writes line notes as one message', () => {
    expect(
      notesMessage('o/r', 7, [
        { path: 'src/a.ts', line: 4, side: 'new', code: '  const `x` = 1', text: 'off by one ' },
        { path: 'b.rs', line: 9, side: 'old', code: '', text: 'keep this' },
      ]),
    ).toBe("Review notes on o/r#7:\n- src/a.ts:4\n  `const 'x' = 1`\n  off by one\n- b.rs:9 (removed line)\n  keep this")
  })
})

describe('issues', () => {
  it('gives an issue to a mate as a task', async () => {
    const { issueTask, issuePath } = await import('./pulls.ts')
    expect(issuePath('o/r', 9, 'state')).toBe('/v1/github/issues/o/r/9/state')
    expect(issueTask({ repo: 'o/r', number: 9, title: 'Tray icon vanishes', body: 'After sleep.', url: 'https://github.com/o/r/issues/9' })).toBe(
      'Work on o/r#9: Tray icon vanishes\n\nAfter sleep.\n\nhttps://github.com/o/r/issues/9\nRead the comments on it first. Open a pull request that fixes it and mention o/r#9 in it.',
    )
  })
})
