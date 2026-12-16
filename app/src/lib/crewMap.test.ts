import { expect, test } from 'bun:test'
import { hasComments, lineDiff, mapText, move, newStage, renameStage, type CrewMapStage } from './crewMap.ts'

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
