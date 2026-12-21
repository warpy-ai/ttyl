// The demo's crew bounds and the Captain's steering (docs/CREW-STEERING.md,
// canvas page Steering): `GET`/`PUT /v1/workspaces/{n}/crew/bounds`, its
// undo, a proposed card's answer and a steer's undo, as ttyld answers them.
// `?crew&captain=s3` opens on S3's chat with the bounds set; `=s6` the same
// bounds for crew mode on the wheel; `=s4` the Captain's changes inside them.

import type { CrewBounds } from './crewBounds.ts'
import type { RouterChatLine } from './routerChat.ts'
import { DEFAULT_RULES, EFFORT_RING, PERMISSIONS, type Bounds } from './steer.ts'
import type { RouterSteer } from './routerChat.ts'
import type { StreamEvent } from './types.ts'

/** What the demo does to a mate for the bounds: put a Captain change back (and pin it), or read a mate's id by name. */
export type DemoMates = { undo(mateId: string, steer: RouterSteer): void; who(name: string): string | undefined }

type Row = { bounds: Bounds | null; previous: Bounds | null; can_undo: boolean; set_line: string | null }

/** S3's bounds: up to accept edits, low to xhigh, Claude, Codex and Gemini. */
export const S3_BOUNDS: Bounds = { max_mode: 'accept_edits', effort_min: 'low', effort_max: 'xhigh', models: ['claude', 'codex', 'gemini'], rules: DEFAULT_RULES, set_at: 0 }

const mode = (b: Bounds) => PERMISSIONS.find((p) => p.id === b.max_mode)?.short ?? b.max_mode
const effort = (id: string) => EFFORT_RING.find((e) => e.id === id)?.short ?? id
/** As ttyld writes it after "you set the crew's bounds". */
export const summary = (b: Bounds) => `permission → ${mode(b)} · effort ${effort(b.effort_min)} → ${effort(b.effort_max)}`

export function createDemoBounds(emit: (e: StreamEvent) => void, story: () => string | null, mates: DemoMates) {
  const rows = new Map<number, Row>()
  let seq = 0
  const id = (p: string) => `${p}${Date.now().toString(36)}${seq++}`
  /** Lines the bounds wrote, per workspace, after the seeded story's. */
  const said = new Map<number, RouterChatLine[]>()
  let seeded: RouterChatLine[] | null = null

  const row = (n: number): Row => {
    let r = rows.get(n)
    if (!r) {
      const s = story()
      r = n === 1 && (s === 's3' || s === 's4' || s === 's6') ? { bounds: { ...S3_BOUNDS, set_at: Date.now() - 4 * 60_000 }, previous: null, can_undo: s === 's3', set_line: s === 's3' ? 'bs3set' : null } : { bounds: null, previous: null, can_undo: false, set_line: null }
      rows.set(n, r)
    }
    return r
  }
  const view = (n: number): CrewBounds => {
    const r = row(n)
    return { workspace: n, bounds: r.bounds, can_undo: r.can_undo }
  }
  const post = (n: number, l: Omit<RouterChatLine, 'id' | 'role' | 'tasks' | 'created_at'>) => {
    const line: RouterChatLine = { id: id('bl'), role: 'router', tasks: [], created_at: Date.now(), ...l }
    said.set(n, [...(said.get(n) ?? []), line])
    emit({ type: 'router_chat', workspace: n, message: line })
    return line
  }
  const lineById = (n: number, lid: string) => [...(n === 1 ? (seeded ?? []) : []), ...(said.get(n) ?? [])].find((l) => l.id === lid)
  const restate = (n: number, lid: string, state: string) => {
    const l = lineById(n, lid)
    if (!l) return
    l.state = state
    emit({ type: 'router_chat', workspace: n, message: { ...l } })
  }
  const setTo = (n: number, b: Bounds | null, card?: string) => {
    const r = row(n)
    const next = b ? { ...b, set_at: Date.now() } : null
    const line = card ?? post(n, { kind: 'bounds', state: 'set', text: next ? `you set the crew’s bounds · ${summary(next)}` : 'you cleared the crew’s bounds', ...(next ? { bounds: next } : {}) }).id
    Object.assign(r, { previous: r.bounds, bounds: next, can_undo: true, set_line: line })
    if (next) post(n, { kind: 'status', text: `Mates outside the bounds move at their next turn; pinned mates stay where you put them.` })
    emit({ type: 'crew_bounds', workspace: n })
  }

  return {
    /** The Captain chat's lines for S3 (`?crew&captain=s3`), kept so their states follow what the owner does. */
    story(t: number): RouterChatLine[] {
      const line = (ago: number, l: Omit<RouterChatLine, 'tasks' | 'created_at'>): RouterChatLine => ({ tasks: [], created_at: t - ago * 1000, ...l })
      seeded ??= [
        line(600, { id: 'bs3prev', role: 'router', text: 'Per review: share links can ship Friday once the 3 s timeout lands.' }),
        line(300, { id: 'bs3ask', role: 'owner', text: 'Keep the crew off auto and below max. Gemini can review, but no ACP agents yet.' }),
        line(290, { id: 'bs3here', role: 'router', text: 'Here are the bounds I’ll steer inside. pm stays where you pinned it.' }),
        line(289, { id: 'bs3card', role: 'router', kind: 'bounds', state: 'proposed', options: ['Set bounds', 'Not now'], bounds: S3_BOUNDS, text: `the crew’s bounds · ${summary(S3_BOUNDS)}` }),
        line(240, { id: 'bs3set', role: 'router', kind: 'bounds', state: 'set', bounds: S3_BOUNDS, text: `you set the crew’s bounds · ${summary(S3_BOUNDS)}` }),
        line(239, { id: 'bs3done', role: 'router', text: 'Done. review was on max, so it drops to xhigh. eng stays on GPT-5.5 · high.' }),
      ]
      return seeded
    },
    /** S4's chat (`?crew&captain=s4`): two Captain changes as cards, an Auto ask, an older change as a line. */
    steers(t: number): RouterChatLine[] {
      const line = (ago: number, l: Omit<RouterChatLine, 'tasks' | 'created_at'>): RouterChatLine => ({ tasks: [], created_at: t - ago * 60_000, ...l })
      const midnight = new Date(t)
      midnight.setHours(24, 0, 0, 0)
      seeded ??= [
        line(80, { id: 'bs4ask', role: 'owner', text: 'Can share links ship on Friday?' }),
        line(79, { id: 'bs4per', role: 'router', text: 'Per review: yes, once the 3 s timeout lands.' }),
        line(75, { id: 'bs4qa', role: 'router', kind: 'steer', state: 'done', mate_id: mates.who('release'), from_label: 'Medium', to_label: 'Low', text: 'idle checks, back to Medium on its next run', steer: { field: 'effort', from: 'medium', to: 'low', timer: true } }),
        line(3, { id: 'bs4eng', role: 'router', kind: 'steer', state: 'done', mate_id: mates.who('code'), run: 'r_73', run_tag: 'LIN-73', from_label: 'High', to_label: 'XHigh', text: 'LIN-73 came back from review twice. One step up, inside the bounds.', steer: { field: 'effort', from: 'high', to: 'xhigh' } }),
        line(2, { id: 'bs4rev', role: 'router', kind: 'steer', state: 'done', mate_id: mates.who('inbox'), from_label: 'Gemini 2.5 Pro', to_label: 'GPT-5.5 · High', text: 'Gemini hit its cost cap for today. Back to Gemini when it resets at 00:00.', steer: { field: 'model', from: 'gemini/gemini-2.5-pro', to: 'codex/gpt-5.5', timer: true, until: midnight.getTime() } }),
        line(1, { id: 'bs4auto', role: 'router', kind: 'ask', state: 'open', mate_id: mates.who('perf'), from_label: 'perf', run: 'r_74', run_tag: 'LIN-74', options: ['Allow for LIN-74', 'Not now'], text: 'LIN-74 runs the iPhone migrations, which ask before every command. Allow Auto for this run only?', steer: { field: 'permission_mode', from: 'accept_edits', to: 'auto' } }),
      ]
      return seeded
    },
    /** What the bounds wrote in workspace `n`'s chat. */
    said: (n: number) => said.get(n) ?? [],
    /** `/v1/workspaces/{n}/crew/bounds[/undo]` and `/router/bounds/{id}`. */
    api(method: string, n: number, parts: readonly (string | undefined)[], body: unknown): unknown {
      // `POST .../router/steer/{id}/undo`: the old value back, the mate pinned, the line undone.
      if (parts[3] === 'router' && parts[4] === 'steer' && parts[6] === 'undo' && method === 'POST') {
        const l = lineById(n, parts[5] ?? '')
        if (!l || l.kind !== 'steer' || l.state !== 'done' || !l.steer || !l.mate_id) throw new Error('that change is already undone')
        mates.undo(l.mate_id, l.steer)
        restate(n, l.id, 'undone')
        return { ...l }
      }
      // An Auto ask, answered: the card says so.
      if (parts[3] === 'router' && parts[4] === 'asks' && method === 'POST') {
        const l = lineById(n, parts[5] ?? '')
        if (!l) throw new Error('no such ask')
        l.answer = (body as { text: string }).text
        restate(n, l.id, 'answered')
        return { ok: true }
      }
      if (parts[4] === 'bounds' && parts[3] === 'router' && method === 'POST') {
        const card = lineById(n, parts[5] ?? '')
        if (!card || card.kind !== 'bounds' || card.state !== 'proposed') throw new Error('that card is already answered')
        if ((body as { answer: string }).answer === 'set') {
          restate(n, card.id, 'set')
          setTo(n, card.bounds!, card.id)
        } else restate(n, card.id, 'declined')
        return view(n)
      }
      if (parts[5] === 'undo' && method === 'POST') {
        const r = row(n)
        if (!r.can_undo) throw new Error("there is no change to the crew's bounds to undo")
        if (r.set_line) restate(n, r.set_line, 'undone')
        const back = r.previous
        post(n, { kind: 'bounds', state: 'undone', text: back ? `you undid the crew’s bounds · back to ${summary(back)}` : 'you undid the crew’s bounds · none are set', ...(back ? { bounds: back } : {}) })
        Object.assign(r, { bounds: back, previous: null, can_undo: false, set_line: null })
        emit({ type: 'crew_bounds', workspace: n })
        return view(n)
      }
      if (method === 'PUT') setTo(n, (body as { bounds: Bounds | null }).bounds)
      return view(n)
    },
  }
}
