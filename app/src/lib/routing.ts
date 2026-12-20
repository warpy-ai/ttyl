// Decides who a message from the input bar goes to. The order and edge
// cases follow docs/DESIGN.md ("Addressing rules and conflicts"):
// inline mentions, then leading names, then the sticky target. With none,
// ttyld's router finds the mate in the project you are in
// (docs/PROJECTS-PHASE-4.md, 4.4). Pure, so the rules are easy to test.

import type { CallMode } from './call.ts'
import { agentView } from './agents.ts'
import { t } from './i18n/index.ts'
import { keyIndex, matches, type KeyPress } from './keys.ts'
import type { MateView, RouteView, SendMessage, Via } from './types.ts'

export type Target =
  | { kind: 'all' }
  | { kind: 'mate'; id: string }
  /**
   * `@workspace:2` (or `@workspace:research`): every mate in that workspace,
   * resolved to their ids when the message was read.
   */
  | { kind: 'workspace'; n: number; ids: string[] }
  /**
   * A mention of a name nobody has: starts a new mate with that name, in
   * `workspace` when the mention said one (`@pam:2`).
   */
  | { kind: 'new'; name: string; workspace?: number }

/** What the input bar starts instead of sending: `@call` turns the workspace into a call, `@unhinged` into one where mates roast you. */
export type Mode = CallMode

export interface Route {
  targets: Target[]
  /** The text the mate receives, with mentions and leading names removed. */
  text: string
  /** Where the targets came from, for the chips and hints. */
  source: 'mention' | 'leading' | 'sticky' | 'none'
  /** Characters at the start of the input that named the targets. */
  prefixLength: number
  /** Set when the line starts a mode: nothing is sent to a mate. */
  mode?: Mode
  /**
   * `@linux-box`: a peer's id (docs/HOSTS.md, "Host picker"). The new mate
   * the line starts, named or not, runs there.
   */
  host?: string
}

export interface RouteOptions {
  /** Speech transcripts get the voice-only rules. */
  voice?: boolean
  /** Workspace names, so `@workspace:research` finds workspace 2. */
  workspaces?: { n: number; name: string | null }[]
  /** The workspace you are in: a name two workspaces share (each team's
   *  `pm`) means the mate here. */
  active?: number
  /** The hub's peers, so `@linux-box` starts a new mate there. */
  hosts?: { id: string; name: string }[]
}

/** The word that names a workspace in a mention: `@workspace:2`. */
export const WORKSPACE_WORD = 'workspace'

/** How a workspace name is typed after `@workspace:` ("My App" is `my-app`). */
export function workspaceSlug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** Workspace `n` from `2` (or `12`: no cap) or a workspace's name, else null. */
export function workspaceByRef(ref: string, workspaces: { n: number; name: string | null }[] = []): number | null {
  if (/^[1-9]\d*$/.test(ref)) return Number(ref)
  const slug = workspaceSlug(ref)
  if (!slug) return null
  return workspaces.find((w) => w.name && workspaceSlug(w.name) === slug)?.n ?? null
}

/** The top-level mates in workspace `n` (helpers ride along with their parent). */
export function matesIn(open: MateView[], n: number): MateView[] {
  return open.filter((c) => (c.workspace ?? 1) === n && !c.parent).sort((a, b) => a.number - b.number)
}

function workspaceTarget(open: MateView[], n: number): Target {
  const ids = matesIn(open, n).map((c) => c.id)
  // Nobody there yet: the message starts a mate in that workspace.
  return ids.length ? { kind: 'workspace', n, ids } : { kind: 'new', name: '', workspace: n }
}

/** Every mate id the targets reach (not `@all`, not new mates). */
export function targetIds(targets: Target[]): string[] {
  const out: string[] = []
  for (const t of targets) {
    const ids = t.kind === 'mate' ? [t.id] : t.kind === 'workspace' ? t.ids : []
    for (const id of ids) if (!out.includes(id)) out.push(id)
  }
  return out
}

const NAME = /^[a-z][a-z0-9-]{0,15}$/i
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

/** The open mate with this name, in `prefer` first: names repeat across
 *  workspaces (every workspace's coding team has a `pm`). */
function byName(open: MateView[], name: string, prefer?: number): MateView | undefined {
  const lower = name.toLowerCase()
  const hits = open.filter((c) => c.name === lower)
  return hits.find((c) => (c.workspace ?? 1) === prefer) ?? hits[0]
}

function byNumber(open: MateView[], n: number): MateView | undefined {
  return open.find((c) => c.number === n)
}

function dedupe(targets: Target[]): Target[] {
  const seen = new Set<string>()
  const out: Target[] = []
  for (const t of targets) {
    const key = t.kind === 'all' ? 'all' : t.kind === 'mate' ? t.id : t.kind === 'workspace' ? `ws:${t.n}` : `new:${t.name}:${t.workspace ?? ''}`
    if (!seen.has(key)) {
      seen.add(key)
      out.push(t)
    }
  }
  return out
}

/** `@2 @research @all @pam:2 @workspace:2` at the start of the message. */
function mentions(input: string, open: MateView[], workspaces: RouteOptions['workspaces'], active?: number, hosts: RouteOptions['hosts'] = []): Route | null {
  const re = /^@([A-Za-z0-9-]+)(?::([1-9]\d*))?(?![\w:])\s*/
  const wsRe = /^@workspace:([A-Za-z0-9][A-Za-z0-9-]*)(?![\w:])\s*/i
  let rest = input.replace(/^\s+/, '')
  const targets: Target[] = []
  let host: string | undefined
  let m: RegExpExecArray | null
  for (;;) {
    const w = wsRe.exec(rest)
    if (w) {
      const n = workspaceByRef(w[1]!, workspaces)
      // A workspace nobody has: leave the rest as plain text.
      if (n == null) break
      rest = rest.slice(w[0].length)
      targets.push(workspaceTarget(open, n))
      continue
    }
    if (!(m = re.exec(rest))) break
    const word = m[1]!
    rest = rest.slice(m[0].length)
    if (word.toLowerCase() === 'all' || word.toLowerCase() === 'everyone') {
      targets.push(open.length ? { kind: 'all' } : { kind: 'new', name: '' })
    } else if (/^\d+$/.test(word)) {
      const c = byNumber(open, Number(word))
      if (c) targets.push({ kind: 'mate', id: c.id })
    } else {
      // `@pm:2` is workspace 2's pm when two workspaces have one; a name
      // only one mate has reaches it wherever it is.
      const ws = m[2] ? Number(m[2]) : undefined
      const c = byName(open, word, ws ?? active)
      const peer = c || ws ? undefined : hosts.find((h) => h.id === word.toLowerCase() || h.name.toLowerCase() === word.toLowerCase())
      if (c) targets.push({ kind: 'mate', id: c.id })
      else if (peer) host = peer.id
      else if (NAME.test(word)) targets.push(ws ? { kind: 'new', name: word.toLowerCase(), workspace: ws } : { kind: 'new', name: word.toLowerCase() })
    }
  }
  if (!targets.length && !host) return null
  // `@linux-box` alone: a new unnamed mate on that host.
  if (host && !targets.length) targets.push({ kind: 'new', name: '' })
  // `@all` with nobody open means "no target": a new unnamed mate. An empty
  // `@workspace:N` keeps its new mate, so it starts in workspace N.
  const cleaned = targets.filter((t) => !(t.kind === 'new' && t.name === '' && !t.workspace && !host))
  return {
    targets: dedupe(cleaned),
    text: rest,
    source: cleaned.length ? 'mention' : 'none',
    prefixLength: input.length - rest.length,
    ...(host ? { host } : {}),
  }
}

/**
 * `hi @pam how's the heater?`: a mention in the middle of the text. Only
 * open mates (and `@all`) count here, so an `@word` that names nobody stays
 * plain text instead of starting a new mate. The `@` is dropped from what
 * the mate reads ("hi pam how's the heater?").
 */
function inlineMentions(input: string, open: MateView[], workspaces: RouteOptions['workspaces'], active?: number): Route | null {
  const re = /(^|\s)@([A-Za-z0-9-]+)(?::([A-Za-z0-9][A-Za-z0-9-]*))?(?![A-Za-z0-9:-])/g
  const targets: Target[] = []
  const text = input.replace(re, (whole, pre: string, word: string, ref?: string) => {
    if (ref !== undefined) {
      // Only `@workspace:N` counts mid-text, and only when it has mates.
      if (word.toLowerCase() !== WORKSPACE_WORD) return whole
      const n = workspaceByRef(ref, workspaces)
      const t = n == null ? null : workspaceTarget(open, n)
      if (!t || t.kind !== 'workspace') return whole
      targets.push(t)
      return `${pre}workspace ${ref}`
    }
    const lower = word.toLowerCase()
    if ((lower === 'all' || lower === 'everyone') && open.length) {
      targets.push({ kind: 'all' })
      return `${pre}${word}`
    }
    const c = /^\d+$/.test(word) ? byNumber(open, Number(word)) : byName(open, word, active)
    if (!c) return whole
    targets.push({ kind: 'mate', id: c.id })
    return `${pre}${c.name ?? `#${c.number}`}`
  })
  if (!targets.length) return null
  return { targets: dedupe(targets), text: text.trim(), source: 'mention', prefixLength: 0 }
}

/** `research, find...`, `research: ...`, `research, code: ...`. */
function leadingNames(input: string, open: MateView[], voice: boolean, active?: number): Route | null {
  // A leading space or backslash sends the text literally.
  if (/^[\s\\]/.test(input)) return null
  let rest = input
  const targets: Target[] = []

  if (voice) {
    rest = rest.replace(/^(hey|ok|okay)[,\s]+/i, '')
    const all = /^(everyone|all of you|all mates|all mates)\b[,:]?\s*/i.exec(rest)
    if (all && open.length) {
      return { targets: [{ kind: 'all' }], text: rest.slice(all[0].length), source: 'leading', prefixLength: input.length - rest.length + all[0].length }
    }
  }

  const sep = voice ? /^([A-Za-z][A-Za-z0-9-]*)\s*(?:[,:]\s*|\s+)/ : /^([A-Za-z][A-Za-z0-9-]*)\s*[,:]\s*/
  for (;;) {
    const m = sep.exec(rest)
    if (!m) break
    const word = m[1]!
    let c = byName(open, word, active)
    if (!c && voice) {
      const idx = NUMBER_WORDS.indexOf(word.toLowerCase())
      if (idx >= 0) c = byNumber(open, idx + 1)
      if (!c && word.toLowerCase() === 'number') {
        const n = /^number\s+(\w+)\s*[,:]?\s*/i.exec(rest)
        const i = n ? NUMBER_WORDS.indexOf(n[1]!.toLowerCase()) : -1
        const hit = i >= 0 ? byNumber(open, i + 1) : undefined
        if (n && hit) {
          targets.push({ kind: 'mate', id: hit.id })
          rest = rest.slice(n[0].length)
          continue
        }
      }
    }
    if (!c) break
    targets.push({ kind: 'mate', id: c.id })
    rest = rest.slice(m[0].length)
  }
  if (!targets.length) return null
  return { targets: dedupe(targets), text: rest, source: 'leading', prefixLength: input.length - rest.length }
}

export function route(
  input: string,
  open: MateView[],
  sticky: Target[] = [],
  opts: RouteOptions = {},
): Route {
  const literal = input.startsWith('\\') ? input.slice(1) : null
  if (literal === null) {
    const call = /^\s*@(call|unhinged)\s*$/i.exec(input)
    if (call) return { targets: [], text: '', source: 'none', prefixLength: input.length, mode: call[1]!.toLowerCase() as CallMode }
    const m = mentions(input, open, opts.workspaces, opts.active, opts.hosts)
    if (m) return m
    const l = leadingNames(input, open, !!opts.voice, opts.active)
    if (l) return l
    const i = inlineMentions(input, open, opts.workspaces, opts.active)
    if (i) return i
  }
  const text = (literal ?? input).trim()
  const live = sticky.filter(
    (t) => t.kind !== 'mate' || open.some((c) => c.id === t.id),
  )
  if (live.length) return { targets: live, text, source: 'sticky', prefixLength: 0 }
  return { targets: [], text, source: 'none', prefixLength: 0 }
}

/**
 * Naming mates (a mention or a leading name) switches the sticky target to
 * them, so the next message goes to the same mates without naming them
 * again. `@all`, `@workspace:N` and new mates leave it alone; a new mate is picked up from
 * the send result instead.
 */
export function switchTo(r: Route): Target[] | null {
  if (r.source !== 'mention' && r.source !== 'leading') return null
  const mates = r.targets.filter((t) => t.kind === 'mate')
  if (!mates.length || mates.length !== r.targets.length) return null
  return mates
}

/** The body of `POST /v1/messages` the bar builds. */
export type MessageRequest = Required<Pick<SendMessage, 'targets' | 'text'>> & {
  targets: { all: boolean; ids: string[]; names: string[] }
  new_name: string | null
  new_workspace: number | null
  via?: Via
  route?: number
}

/**
 * Turns a route into the body of `POST /v1/messages`. No target routes it
 * in `workspace` (the project you are in): ttyld picks the mate. A new
 * mate (a mention of a name nobody has, Mod+K New mate) starts in the
 * workspace its mention named, else `workspace`. `via` says which rule
 * picked the targets, `new` when they reach no open mate.
 */
export function toRequest(r: Route, workspace = 1): MessageRequest {
  if (!r.targets.length) {
    return { targets: { all: false, ids: [], names: [] }, text: r.text.trim(), new_name: null, new_workspace: null, route: workspace }
  }
  const ids: string[] = []
  let all = false
  let newName: string | null = null
  let newWs: number | null = null
  for (const t of r.targets) {
    if (t.kind === 'all') all = true
    else if (t.kind === 'mate' || t.kind === 'workspace') {
      for (const id of t.kind === 'mate' ? [t.id] : t.ids) if (!ids.includes(id)) ids.push(id)
    }
    else {
      newName = t.name || null
      newWs = t.workspace ?? null
    }
  }
  const lone = !all && !ids.length
  return {
    targets: { all, ids, names: [] },
    text: r.text.trim(),
    new_name: newName,
    new_workspace: lone ? (newWs ?? (workspace > 1 ? workspace : null)) : null,
    via: lone || r.source === 'none' ? 'new' : r.source,
  }
}

/** The mate a route sent its message to. */
export function routedTo(r: RouteView): string | null {
  const d = r.decision
  if (!d) return null
  if ('continue' in d) return d.continue.mate_id
  if ('switch_back' in d) return d.switch_back.mate_id
  if ('clear' in d) return d.clear.mate_id
  if ('pick_up' in d) return d.pick_up.mate_id
  return d.propose.mate_id ?? null
}

/**
 * A route's chip, in the bar and on the message in the box: "routing…"
 * while ttyld decides, then where it went (`→ #2 eng · ↩ resumed “login
 * fix”`), and what you did with it since.
 */
export function routeLine(r: RouteView, nameOf: (id: string) => string): string {
  if (r.state === 'proposed' || r.state === 'asking') return proposalLine(r)
  if (r.state === 'undone') return t('undone')
  if (r.state === 'reassigned') return r.reassigned_to ? t('reassigned to {name}', { name: nameOf(r.reassigned_to) }) : t('reassigned')
  const to = routedTo(r)
  if (r.state === 'deciding' || !to) return t('routing…')
  const name = nameOf(to)
  if (r.rule === 'owner')
    return r.reassigned_from ? t('→ {name} · reassigned from {from}', { name, from: nameOf(r.reassigned_from) }) : t('→ {name} · reassigned', { name })
  const why = r.why === 'timeout' ? t('the Captain timed out') : (r.why ?? '')
  if (r.rule === 'last_used') return t('→ {name} · last used: {why}', { name, why })
  if (r.rule === 'lead') return t('→ {name} · lead: {why}', { name, why })
  const d = r.decision!
  if ('switch_back' in d) return t('→ {name} · ↩ resumed “{title}”', { name, title: r.session_title ?? '' })
  if ('clear' in d) return t('→ {name} · new session “{title}”', { name, title: r.session_title ?? d.clear.title ?? '' })
  if ('propose' in d) return t('→ {name} · new mate', { name })
  if ('pick_up' in d) {
    const from = r.picked_up_from ?? ''
    return t('→ {name} · picked up “{title}” from the backlog ({agent})', { name, title: r.session_title ?? '', agent: agentView(from)?.label ?? from })
  }
  return `→ ${name}`
}

/** Routes shown as a chip: the ones ttyld decided, and your reassigns. A proposal has its card instead. */
export function chipped(r: RouteView): boolean {
  return (r.rule === 'router' || r.rule === 'last_used' || r.rule === 'lead' || r.rule === 'owner') && !waits(r)
}

/** A route waiting for you on the card: a proposed mate, or the router asking which mate. */
export function waits(r: RouteView): boolean {
  return r.state === 'proposed' || r.state === 'asking'
}

/**
 * Whether an undo or a reassign may still apply. ttyld refuses the rest
 * with why: an undo of a message its mate answered.
 */
export function movable(r: RouteView): boolean {
  return !!r.id && (r.state === 'deciding' || r.state === 'delivered' || r.state === 'asking')
}

/** How long after a send Mod+Z and Mod+R act on its route (docs/PROJECTS-PHASE-4.md, Question 3). */
export const ROUTE_KEYS_MS = 30_000

/** The route of the bar's last routed send, and when it went. */
export interface SentRoute {
  route: RouteView
  at: number
}

/** Whether Mod+Z and Mod+R act on `last` now: with the field empty, within 30 seconds of the send. */
export function routeKeysLive(last: SentRoute | null, text: string, now: number): boolean {
  return !!last && !text && now - last.at < ROUTE_KEYS_MS && movable(last.route)
}

// ---- proposed mates (docs/PROJECTS-PHASE-4.md, 4.6) ---------------------

/** A proposal's line: `new mate: billing (payments, Stripe webhooks)`. */
export function proposalLine(r: RouteView): string {
  if (r.state === 'asking') return t('which mate? The Captain couldn’t decide')
  const p = r.decision && 'propose' in r.decision ? r.decision.propose : null
  if (!p) return t('new mate')
  return p.role ? t('new mate: {name} ({role})', { name: p.name, role: p.role }) : t('new mate: {name}', { name: p.name })
}

/** The open proposals, oldest first, after a route event: a proposal joins or changes, anything else leaves. */
export function withProposal(list: RouteView[], r: RouteView): RouteView[] {
  const known = list.some((x) => x.id === r.id)
  if (!r.id || (!known && !waits(r))) return list
  if (!waits(r)) return list.filter((x) => x.id !== r.id)
  return known ? list.map((x) => (x.id === r.id ? r : x)) : [...list, r]
}

/** The proposal the bar's card shows: the one Mod+K picked, else the oldest in project `n`. */
export function shownProposal(list: RouteView[], n: number, picked: string | null): RouteView | null {
  return list.find((r) => r.id === picked) ?? list.find((r) => (r.workspace ?? 1) === n) ?? null
}

/**
 * What a key does to the card with the field empty: ⏎ starts the mate,
 * Esc puts the message back, and 1–9 gives it to that mate. Any other key
 * types, and with text in the field every key does. `give` is false for a
 * proposal with no message ({@link givable}), so 1–9 type.
 */
export function proposalKey(e: KeyPress, text: string, give = true): 'accept' | 'back' | number | null {
  if (text) return null
  if (matches(e, 'proposal-accept')) return 'accept'
  if (matches(e, 'proposal-back')) return 'back'
  const k = keyIndex(e, 'proposal-give')
  return give && k >= 0 ? k + 1 : null
}

// ---- proposed teams (docs/PROJECTS-PHASE-5.md, 5.7) ----------------------

/** Whether a proposal has a message to give a mate there is: an import's has none. */
export function givable(r: RouteView): boolean {
  return r.rule !== 'import'
}

/** An import's proposal on the card: `The import proposes a new mate for shop: ui (the app's views and styles)`. */
export function offerLine(r: RouteView, project: string): string {
  const p = r.decision && 'propose' in r.decision ? r.decision.propose : null
  if (!p) return t('The import proposes a new mate for {project}', { project })
  return p.role
    ? t('The import proposes a new mate for {project}: {name} ({role})', { project, name: p.name, role: p.role })
    : t('The import proposes a new mate for {project}: {name}', { project, name: p.name })
}
