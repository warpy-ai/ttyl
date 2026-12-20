// The demo's crew map (`/v1/workspaces/{n}/crew/map…`, the Project home's
// Map tab and its editor, H8 and C9): one map per workspace, read back from
// the layout `mapText` writes: H8's five stages, saved two days ago, with a
// proposal from the Captain waiting.

import { END } from './crew.ts'
import { mapText, SPLITS, type CrewMapFile, type CrewMapPin, type CrewMapScan, type CrewMapSettings, type CrewMapStage, type MapMode, type RescanOutcome } from './crewMap.ts'

const stage = (name: string, role: string, to: CrewMapStage['to'], io: { in?: string; out?: string } = {}): CrewMapStage => ({
  stage: name,
  role,
  in: io.in ?? null,
  out: io.out ?? null,
  to,
  split: { subagent: null, helper: null, mate: null },
})

/** H8's map, which the demo's crew board runs (triage, plan, implement, review, qa), so the live counts line up. */
const DEFAULT: CrewMapStage[] = [
  stage(
    'triage',
    'pm',
    [
      { stage: 'plan', when: 'it touches 2+ services', guard: null },
      { stage: 'implement', when: 'small and well understood', guard: null },
      { stage: END, when: 'the answer is the deliverable', guard: null },
    ],
    { in: 'an issue, a message or a routine', out: 'a spec, or an answer' },
  ),
  stage('plan', 'pm', [{ stage: 'implement', when: 'the spec is agreed', guard: null }], { in: 'a spec', out: 'a plan with its slices' }),
  {
    ...stage('implement', 'eng', [{ stage: 'review', when: null, guard: 'pr_open, ci_green' }], { in: 'a task with its acceptance', out: 'a PR with CI green' }),
    split: { subagent: 'quick read-only lookups', helper: 'long work the owner may watch', mate: null },
  },
  stage(
    'review',
    'review',
    [
      { stage: 'implement', when: 'changes are asked', guard: null, bounces: 2 },
      { stage: 'qa', when: null, guard: 'approved' },
    ],
    { in: 'a PR that is open, with CI green', out: 'approval, or changes asked with a reason' },
  ),
  stage(
    'qa',
    'qa',
    [
      { stage: 'implement', when: 'checks fail', guard: null },
      { stage: END, when: null, guard: 'ci_green' },
    ],
    { in: 'an approved PR', out: 'a merge, or the failing check' },
  ),
]

/** What the Captain proposes (H8): a second review lane, a mate review hands to while two PRs wait. */
const PROPOSED: CrewMapStage[] = DEFAULT.map((s) => (s.stage === 'review' ? { ...s, split: { ...s.split, mate: 'a second reviewer while two PRs wait' } } : s))

/** Why the scan proposes it, the card's line (H8). */
const NOTE = 'a second review lane: review waited 38 min twice today.'

const ROLES = ['pm', 'eng', 'review', 'qa', 'research', 'design']

/** Reads the map back from the layout `mapText` writes; an error says what is wrong, as ttyld would. */
export function readMap(text: string): { stages: CrewMapStage[]; error: string | null } {
  const stages: CrewMapStage[] = []
  let cur: CrewMapStage | null = null
  let edge: CrewMapStage['to'][number] | null = null
  let block: 'to' | 'split' | null = null
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.replace(/\s+#.*$/, '')
    if (!line.trim() || line.trim().startsWith('#')) continue
    const depth = line.length - line.trimStart().length
    const kv = /^(-\s+)?([a-z_]+):\s*(.*)$/.exec(line.trim())
    if (!kv) return { stages: [], error: `line ${i + 1}: expected \`key: value\`` }
    const dash = kv[1]
    const key = kv[2]!
    const value = kv[3]!
    if (depth === 0) {
      if (key !== 'stages' && key !== 'stuck_after') return { stages: [], error: `line ${i + 1}: unknown key \`${key}\`` }
    } else if (depth === 2) {
      cur = stage(key, '', [])
      stages.push(cur)
      block = null
    } else if (depth === 4 && cur) {
      if (key === 'to' || key === 'split') block = key
      else if (key === 'role') cur.role = value
      else if (key === 'in' || key === 'out') cur[key] = value || null
      else return { stages: [], error: `line ${i + 1}: unknown key \`${key}\`` }
    } else if (depth === 6 && cur && block === 'to' && dash && key === 'stage') {
      edge = { stage: value, when: null, guard: null }
      cur.to.push(edge)
    } else if (depth === 6 && cur && block === 'split' && (SPLITS as readonly string[]).includes(key)) {
      cur.split[key as (typeof SPLITS)[number]] = value || null
    } else if (depth === 8 && edge && (key === 'when' || key === 'guard')) {
      edge[key] = value || null
    } else if (depth === 8 && edge && key === 'bounces') {
      edge.bounces = Number(value)
    } else return { stages: [], error: `line ${i + 1}: \`${key}\` isn't expected here` }
  }
  if (!stages.length) return { stages: [], error: 'the map has no stages' }
  const names = new Set(stages.map((s) => s.stage))
  for (const s of stages) {
    if (!s.role) return { stages: [], error: `stage \`${s.stage}\` has no role` }
    if (!s.to.length) return { stages: [], error: `stage \`${s.stage}\` hands to nothing: give it a \`to\`` }
    const bad = s.to.find((e) => e.stage !== END && !names.has(e.stage))
    if (bad) return { stages: [], error: `stage \`${s.stage}\` hands to \`${bad.stage}\`, which isn't a stage` }
  }
  return { stages, error: null }
}

type Held = { text: string | null; editedAt: number | null; mode: MapMode; pins: CrewMapPin[]; scannedAt: number; proposal: { card: string; text: string } | null; undo?: { text: string | null } }

export function createDemoCrewMap() {
  const held = new Map<number, Held>()
  const of = (n: number): Held => {
    let h = held.get(n)
    if (!h) {
      // The owner's own map, edited two days ago (H8), with nothing pinned.
      h = {
        text: mapText(DEFAULT),
        editedAt: Date.now() - 2 * 86_400_000,
        mode: 'propose',
        pins: [],
        scannedAt: Date.now() - 2 * 86_400_000,
        proposal: { card: `rc_map${n}`, text: mapText(PROPOSED) },
      }
      held.set(n, h)
    }
    return h
  }
  const file = (n: number, text: string, stored: boolean, editedAt: number | null = null): CrewMapFile => {
    const r = readMap(text)
    return { workspace: n, text, stored, stages: r.stages, error: r.error, warnings: [], roles: ROLES, ...(editedAt ? { edited_at: editedAt } : {}) }
  }
  /** The map in use; with no file, ttyld's default, which is H8's map here too. */
  const current = (n: number) => {
    const h = of(n)
    return file(n, h.text ?? mapText(DEFAULT), h.text !== null, h.text !== null ? h.editedAt : null)
  }
  /** Writes the file, as a save or an accepted proposal does. */
  const write = (h: Held, text: string | null) => {
    h.text = text
    h.editedAt = text === null ? null : Date.now()
  }
  const settings = (n: number): CrewMapSettings => {
    const h = of(n)
    return { mode: h.mode, pins: h.pins, scanned_at: h.scannedAt, proposal: h.proposal, can_undo: !!h.undo }
  }

  /** `route` is the path after `/v1/workspaces/{n}/crew/map` (`''`, `check`, `settings`…); `answer` is `router/map/{card}`. */
  function api(method: string, n: number, route: string, body: unknown): unknown {
    const h = of(n)
    if (!route) {
      if (method === 'GET') return current(n)
      if (method === 'DELETE') return (write(h, null), current(n))
      const b = body as { text: string; base_card?: string }
      const f = file(n, b.text, true)
      if (f.error) throw new Error(f.error)
      write(h, b.text)
      if (b.base_card) h.proposal = null
      return current(n)
    }
    if (route === 'check') return file(n, (body as { text: string }).text, true)
    if (route === 'settings') {
      if (method === 'PUT') {
        const b = body as { mode?: MapMode; unpin?: string[] }
        if (b.mode) h.mode = b.mode
        if (b.unpin) h.pins = h.pins.filter((p) => !b.unpin!.includes(p.key))
      }
      return settings(n)
    }
    if (route === 'scan') {
      const text = h.proposal?.text ?? current(n).text
      const r = readMap(text)
      return { text, changed: !!h.proposal, valid: !r.error, error: r.error, stages: r.stages, reasons: [{ stage: 'review', reason: 'Review waited 38 min twice today.' }], pinned: h.pins, note: h.proposal ? NOTE : null } satisfies CrewMapScan
    }
    if (route === 'rescan') {
      h.scannedAt = Date.now()
      // The scan finds the second review lane until the map has it; a card already open stays the one waiting.
      const outcome: RescanOutcome = current(n).text === mapText(PROPOSED) ? 'unchanged' : h.mode === 'auto' ? 'applied' : 'proposed'
      if (outcome === 'applied') ((h.undo = { text: h.text }), write(h, mapText(PROPOSED)), (h.proposal = null))
      if (outcome === 'proposed') h.proposal ??= { card: `rc_map${n}_${h.scannedAt}`, text: mapText(PROPOSED) }
      return { outcome, ...(h.proposal ? { card: h.proposal.card } : {}) }
    }
    if (route === 'answer') {
      const a = (body as { answer: string }).answer
      if (a === 'accept' && h.proposal) ((h.undo = { text: h.text }), write(h, h.proposal.text))
      h.proposal = null
      return { state: a === 'accept' ? 'map_accepted' : 'map_not_now', map: current(n) }
    }
    if (route === 'undo') {
      if (!h.undo) throw new Error('nothing to undo')
      write(h, h.undo.text)
      h.undo = undefined
      return current(n)
    }
    throw new Error(`no such crew map route \`${route}\``)
  }
  return { api }
}
