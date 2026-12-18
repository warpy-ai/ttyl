import { expect, test } from 'bun:test'
import { backEdges, errorLine, guardProblems, hasComments, lineDiff, mapText, move, newStage, renameStage, setStageBounces, stageBounces, type CrewMapStage } from './crewMap.ts'

// The form writes the file back in the layout ttyld's parser reads
// (crates/ttyld/src/core/crew.rs); ttyld still does the validating.

const DEFAULT_MAP = `stages:
  triage:
    role: pm
    in: an issue, a message or a routine
    out: a spec, or an answer
    to:
      - stage: implement
        when: the spec is ready
      - stage: end
        when: the answer is the whole deliverable
  implement:
    role: eng
    in: a spec
    out: a pull request with passing tests
    split:
      subagent: quick read-only lookups
      helper: long work the owner may watch
    to:
      - stage: review
        when: PR open and tests pass
  review:
    role: review
    in: a pull request
    out: an approval and a merge card, or changes asked for
    to:
      - stage: implement
        when: changes are needed
      - stage: end
        when: approved and the merge card is asked
`

const none = { subagent: null, helper: null, mate: null }
const st = (stage: string, role: string, to: CrewMapStage['to'], more: Partial<CrewMapStage> = {}): CrewMapStage => ({ stage, role, in: null, out: null, to, split: none, ...more })

test('mapText writes the default map back byte for byte', () => {
  const stages = [
    st('triage', 'pm', [{ stage: 'implement', when: 'the spec is ready' }, { stage: 'end', when: 'the answer is the whole deliverable' }], { in: 'an issue, a message or a routine', out: 'a spec, or an answer' }),
    st('implement', 'eng', [{ stage: 'review', when: 'PR open and tests pass' }], {
      in: 'a spec',
      out: 'a pull request with passing tests',
      split: { subagent: 'quick read-only lookups', helper: 'long work the owner may watch', mate: null },
    }),
    st('review', 'review', [{ stage: 'implement', when: 'changes are needed' }, { stage: 'end', when: 'approved and the merge card is asked' }], {
      in: 'a pull request',
      out: 'an approval and a merge card, or changes asked for',
    }),
  ]
  expect(mapText(stages)).toBe(DEFAULT_MAP)
})

test('mapText flattens newlines, drops blank optionals and keeps guards', () => {
  const text = mapText([st('a', 'eng', [{ stage: 'end', when: ' done\n  and  dusted ', guard: 'tests pass' }], { in: '   ', out: 'x', split: { ...none, mate: '' } })])
  expect(text).toBe('stages:\n  a:\n    role: eng\n    out: x\n    to:\n      - stage: end\n        when: done and  dusted\n        guard: tests pass\n')
})

test('renaming a stage renames the edges that point at it', () => {
  const stages = [st('a', 'pm', [{ stage: 'b' }]), st('b', 'eng', [{ stage: 'a' }, { stage: 'end' }])]
  const out = renameStage(stages, 1, 'build')
  expect(out.map((s) => s.stage)).toEqual(['a', 'build'])
  expect(out[0].to[0].stage).toBe('build')
  expect(out[1].to.map((e) => e.stage)).toEqual(['a', 'end'])
})

test('renaming into a taken name never merges stages', () => {
  const stages = [st('x', 'pm', [{ stage: 'xy' }]), st('xy', 'eng', [{ stage: 'end' }])]
  let out = renameStage(stages, 0, 'xy')
  expect(out.map((s) => s.stage)).toEqual(['xy', 'xy'])
  expect(out[0].to[0].stage).toBe('xy')
  out = renameStage(out, 0, 'xyz')
  expect(out.map((s) => s.stage)).toEqual(['xyz', 'xy'])
  expect(out[0].to[0].stage).toBe('xy')
  expect(out[1].to[0].stage).toBe('end')
  const cleared = renameStage(renameStage(stages, 0, ''), 1, '')
  const back = renameStage(cleared, 1, 'b')
  expect(back.map((s) => s.stage)).toEqual(['', 'b'])
})

test('move clamps at the ends and newStage picks a free name', () => {
  expect(move([1, 2, 3], 0, 1)).toEqual([2, 1, 3])
  expect(move([1, 2, 3], 2, 1)).toEqual([1, 2, 3])
  const s = newStage([st('stage2', 'pm', [{ stage: 'end' }])], 'eng')
  expect(s.stage).toBe('stage3')
  expect(s.to).toEqual([{ stage: 'end', when: null, guard: null }])
  expect(hasComments('stages:\n  # note\n')).toBe(true)
  expect(hasComments(DEFAULT_MAP)).toBe(false)
})

test('mapText writes stuck_after and bounces, and leaves the defaults out', () => {
  const stages = [st('a', 'eng', [{ stage: 'a', bounces: 2 }, { stage: 'end', bounces: null }])]
  expect(mapText(stages, '4h')).toBe('stuck_after: 4h\nstages:\n  a:\n    role: eng\n    to:\n      - stage: a\n        bounces: 2\n      - stage: end\n')
  expect(mapText(stages, '1h').startsWith('stages:')).toBe(true)
  expect(mapText(stages, 'off').startsWith('stuck_after: off\n')).toBe(true)
  expect(mapText(stages, 'bogus').startsWith('stages:')).toBe(true)
  expect(mapText([st('a', 'eng', [{ stage: 'end', bounces: 0 }])])).toContain('bounces: 0')
})

test('lineDiff lists what a draft drops and adds, in order', () => {
  expect(lineDiff('a\nb\nc\n', 'a\nc\nd\n')).toEqual([
    { op: '-', text: 'b' },
    { op: '+', text: 'd' },
  ])
  expect(lineDiff('a\n', 'a\n')).toEqual([])
})

test('guardProblems flags a word that nearly names a check, and leaves prose and commands alone', () => {
  const to = (guard: string | null) => [{ stage: 'end', when: null, guard }]
  const stage = (guard: string | null) => ({ stage: 'qa', role: 'qa', in: null, out: null, to: to(guard), split: { subagent: null, helper: null, mate: null } })
  expect(guardProblems([stage('ci_pass')], 'a\n  guard: ci_pass\n')).toEqual([{ stage: 'qa', edge: 0, word: 'ci_pass', suggest: 'ci_green', line: 2 }])
  expect(guardProblems([stage('pr_open, ci_gren')]).map((p) => [p.word, p.suggest])).toEqual([['ci_gren', 'ci_green']])
  expect(guardProblems([stage('pr_open, ci_green'), stage('approved'), stage('the owner is happy'), stage('cmd: make check'), stage(null)])).toEqual([])
  // Backticked commands and a later `cmd:` hold the command's words; `approved` is not a check ttyld runs.
  // No comma: ttyld reads `ci_green pr_open` as one prose word.
  expect(guardProblems([stage('ci_green pr_open')])).toEqual([{ stage: 'qa', edge: 0, word: 'ci_green pr_open', suggest: 'ci_green, pr_open', fix: 'ci_green, pr_open', line: null }])
  expect(guardProblems([stage('`bun run ci_lint` passes'), stage('pr_open, cmd: ci_lint'), stage('owner will approve')])).toEqual([])
})

test('errorLine reads the line ttyld names; stageBounces reads and sets the limit on the rework rules', () => {
  expect(errorLine('line 28: `bounces` is a whole number of times, like 2')).toBe(28)
  expect(errorLine('stage `x` needs a role')).toBeNull()
  const s = (stage: string, to: { stage: string; bounces?: number | null }[]) => ({ stage, role: 'r', in: null, out: null, to: to.map((e) => ({ when: null, guard: null, ...e })), split: { subagent: null, helper: null, mate: null } })
  const stages = [s('plan', [{ stage: 'build' }]), s('build', [{ stage: 'plan' }, { stage: 'end' }])]
  expect(backEdges(stages, 1)).toEqual([0])
  expect(stageBounces(stages, 1)).toBeNull()
  const set = setStageBounces(stages, 1, 2)
  expect(stageBounces(set, 1)).toBe(2)
  expect(set[1]!.to[1]!.bounces).toBeUndefined()
  expect(stageBounces(setStageBounces(set, 1, null), 1)).toBeNull()
  expect(backEdges(stages, 0)).toEqual([])
})
