import { expect, test } from 'bun:test'
import { refSegments, urlLabel, repoOf, namedRepos, pickRepo } from './refs.ts'

const kinds = (s: string) => refSegments(s).filter((x) => x.t !== 'text').map((x) => `${x.t}:${x.s}`)

test('paths, files, flags and identifiers read as code', () => {
  expect(kinds('The 21 left are all in lib/ops and components/Ops. CLAUDE.md says to ask.')).toEqual([
    'code:lib/ops',
    'code:components/Ops',
    'code:CLAUDE.md',
  ])
  expect(kinds('Harness --strict and vitest pass; tsconfig.json now includes packages/agent test files.')).toEqual([
    'code:--strict',
    'code:tsconfig.json',
    'code:packages/agent',
  ])
  expect(kinds('so its _id filter typechecks, see report_to_parent and Tiling::widen() or open()')).toEqual([
    'code:_id',
    'code:report_to_parent',
    'code:Tiling::widen()',
    'code:open()',
  ])
  expect(kinds('Builds go to ~/Library/Caches/ttyl and ./scripts/tauri.sh runs it.')).toEqual([
    'code:~/Library/Caches/ttyl',
    'code:./scripts/tauri.sh',
  ])
})

test('English with slashes and numbers stays prose', () => {
  expect(kinds('Tests pass 1789/1789 and/or the client/server split, on 2026/11/26, TCP/IP.')).toEqual([])
  expect(kinds("It's done. Really. e.g. this, i.e. that.")).toEqual([])
  expect(kinds('A sentence ending in a path lib/ops.')).toEqual(['code:lib/ops'])
})

test('#N, owner/repo#N and ranges', () => {
  expect(refSegments('PR #880 is open; helper #10 builder; see #868–#878.')).toEqual([
    { t: 'text', s: 'PR ' },
    { t: 'hash', s: '#880', n: 880 },
    { t: 'text', s: ' is open; helper ' },
    { t: 'hash', s: '#10', n: 10 },
    { t: 'text', s: ' builder; see ' },
    { t: 'hash', s: '#868', n: 868 },
    { t: 'text', s: '–' },
    { t: 'hash', s: '#878', n: 878 },
    { t: 'text', s: '.' },
  ])
  expect(kinds('fixed in warpy-ai/ttyl#79 today')).toEqual(['hash:warpy-ai/ttyl#79'])
  expect(kinds('C# and a#1 and &#38; and ##3 stay text')).toEqual([])
})

test('links keep their brackets and drop the full stop', () => {
  expect(kinds('See https://github.com/warpy-ai/ttyl/pull/79.')).toEqual(['url:https://github.com/warpy-ai/ttyl/pull/79'])
  expect(kinds('(https://en.wikipedia.org/wiki/Tauri_(software))')).toEqual(['url:https://en.wikipedia.org/wiki/Tauri_(software)'])
  expect(kinds('(see https://ttyl.sh)')).toEqual(['url:https://ttyl.sh'])
  // Only https becomes a link.
  expect(kinds('http://example.com')).toEqual([])
})

test('link labels and repos', () => {
  expect(urlLabel('https://github.com/warpy-ai/ttyl/pull/79')).toBe('warpy-ai/ttyl#79')
  expect(urlLabel('https://ttyl.sh/')).toBe('ttyl.sh')
  expect(repoOf('https://github.com/warpy-ai/ttyl/pull/79')).toBe('warpy-ai/ttyl')
})

test('#N after a slash: the second of a pair, never a path', () => {
  expect(kinds('holds on #887/#888 and a/#12')).toEqual(['hash:#887', 'hash:#888'])
})

test('namedRepos: links, owner/repo#N, and owner/repo in backticks', () => {
  expect(namedRepos('see https://github.com/o/a/pull/1 and o/b#2, on `ClusterStack/lerio_front` not `lib/refs.ts`')).toEqual([
    { repo: 'o/a', sure: true },
    { repo: 'o/b', sure: true },
    { repo: 'ClusterStack/lerio_front', sure: false },
  ])
})

test('pickRepo: what the conversation names, then pull requests, then the workspace', () => {
  const said = ['I track issues on `ClusterStack/lerio_front` with gh.', 'Checking #880.']
  // A workspace with two repositories: the one the mate named wins, in the workspace's spelling.
  expect(pickRepo(said, ['clusterstack/api', 'clusterstack/lerio_front'], null)).toBe('clusterstack/lerio_front')
  // Named nothing: its pull requests' repository, if the workspace has it.
  expect(pickRepo(['#12'], ['o/a', 'o/b'], 'o/b')).toBe('o/b')
  expect(pickRepo(['#12'], ['o/a'], 'x/y')).toBe('o/a')
  // A repository outside the workspace doesn't steer #N.
  expect(pickRepo(['upstream https://github.com/x/y/issues/3'], ['o/a'], null)).toBe('o/a')
  // No GitHub repositories set up: pull requests, then what was named.
  expect(pickRepo(said, [], null)).toBe('ClusterStack/lerio_front')
  expect(pickRepo(said, [], 'p/q')).toBe('p/q')
  expect(pickRepo(['nothing'], [], null)).toBe(null)
})
