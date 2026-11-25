// Decides who a message from the input bar goes to. The order and edge
// cases follow docs/DESIGN.md ("Addressing rules and conflicts"):
// inline mentions, then leading names, then the sticky target, then a new
// clippy. Pure, so the rules are easy to test.

import type { ClippyView } from './types.ts'

export type Target =
  | { kind: 'all' }
  | { kind: 'clippy'; id: string }
  /** A mention of a name nobody has: starts a new clippy with that name. */
  | { kind: 'new'; name: string }

export interface Route {
  targets: Target[]
  /** The text the clippy receives, with mentions and leading names removed. */
  text: string
  /** Where the targets came from, for the chips and hints. */
  source: 'mention' | 'leading' | 'sticky' | 'none'
  /** Characters at the start of the input that named the targets. */
  prefixLength: number
}

export interface RouteOptions {
  /** Speech transcripts get the voice-only rules. */
  voice?: boolean
}

const NAME = /^[a-z][a-z0-9-]{0,15}$/i
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

function byName(open: ClippyView[], name: string): ClippyView | undefined {
  const lower = name.toLowerCase()
  return open.find((c) => c.name === lower)
}

function byNumber(open: ClippyView[], n: number): ClippyView | undefined {
  return open.find((c) => c.number === n)
}

function dedupe(targets: Target[]): Target[] {
  const seen = new Set<string>()
  const out: Target[] = []
  for (const t of targets) {
    const key = t.kind === 'all' ? 'all' : t.kind === 'clippy' ? t.id : `new:${t.name}`
    if (!seen.has(key)) {
      seen.add(key)
      out.push(t)
    }
  }
  return out
}

/** `@2 @research @all` at the start of the message. */
function mentions(input: string, open: ClippyView[]): Route | null {
  const re = /^@([A-Za-z0-9-]+)\s*/
  let rest = input.replace(/^\s+/, '')
  const targets: Target[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(rest))) {
    const word = m[1]!
    rest = rest.slice(m[0].length)
    if (word.toLowerCase() === 'all' || word.toLowerCase() === 'everyone') {
      targets.push(open.length ? { kind: 'all' } : { kind: 'new', name: '' })
    } else if (/^\d+$/.test(word)) {
      const c = byNumber(open, Number(word))
      if (c) targets.push({ kind: 'clippy', id: c.id })
    } else {
      const c = byName(open, word)
      if (c) targets.push({ kind: 'clippy', id: c.id })
      else if (NAME.test(word)) targets.push({ kind: 'new', name: word.toLowerCase() })
    }
  }
  if (!targets.length) return null
  // `@all` with nobody open means "no target": a new unnamed clippy.
  const cleaned = targets.filter((t) => !(t.kind === 'new' && t.name === ''))
  return {
    targets: dedupe(cleaned),
    text: rest,
    source: cleaned.length ? 'mention' : 'none',
    prefixLength: input.length - rest.length,
  }
}

/** `research, find...`, `research: ...`, `research, code: ...`. */
function leadingNames(input: string, open: ClippyView[], voice: boolean): Route | null {
  // A leading space or backslash sends the text literally.
  if (/^[\s\\]/.test(input)) return null
  let rest = input
  const targets: Target[] = []

  if (voice) {
    rest = rest.replace(/^(hey|ok|okay)[,\s]+/i, '')
    const all = /^(everyone|all of you|all mates|all clippys)\b[,:]?\s*/i.exec(rest)
    if (all && open.length) {
      return { targets: [{ kind: 'all' }], text: rest.slice(all[0].length), source: 'leading', prefixLength: input.length - rest.length + all[0].length }
    }
  }

  const sep = voice ? /^([A-Za-z][A-Za-z0-9-]*)\s*(?:[,:]\s*|\s+)/ : /^([A-Za-z][A-Za-z0-9-]*)\s*[,:]\s*/
  for (;;) {
    const m = sep.exec(rest)
    if (!m) break
    const word = m[1]!
    let c = byName(open, word)
    if (!c && voice) {
      const idx = NUMBER_WORDS.indexOf(word.toLowerCase())
      if (idx >= 0) c = byNumber(open, idx + 1)
      if (!c && word.toLowerCase() === 'number') {
        const n = /^number\s+(\w+)\s*[,:]?\s*/i.exec(rest)
        const i = n ? NUMBER_WORDS.indexOf(n[1]!.toLowerCase()) : -1
        const hit = i >= 0 ? byNumber(open, i + 1) : undefined
        if (n && hit) {
          targets.push({ kind: 'clippy', id: hit.id })
          rest = rest.slice(n[0].length)
          continue
        }
      }
    }
    if (!c) break
    targets.push({ kind: 'clippy', id: c.id })
    rest = rest.slice(m[0].length)
  }
  if (!targets.length) return null
  return { targets: dedupe(targets), text: rest, source: 'leading', prefixLength: input.length - rest.length }
}

export function route(
  input: string,
  open: ClippyView[],
  sticky: Target[] = [],
  opts: RouteOptions = {},
): Route {
  const literal = input.startsWith('\\') ? input.slice(1) : null
  if (literal === null) {
    const m = mentions(input, open)
    if (m) return m
    const l = leadingNames(input, open, !!opts.voice)
    if (l) return l
  }
  const text = (literal ?? input).trim()
  const live = sticky.filter(
    (t) => t.kind !== 'clippy' || open.some((c) => c.id === t.id),
  )
  if (live.length) return { targets: live, text, source: 'sticky', prefixLength: 0 }
  return { targets: [], text, source: 'none', prefixLength: 0 }
}

/** Turns a route into the body of `POST /v1/messages`. */
export function toRequest(r: Route): { targets: { all: boolean; ids: string[]; names: string[] }; text: string; new_name: string | null } {
  const ids: string[] = []
  let all = false
  let newName: string | null = null
  for (const t of r.targets) {
    if (t.kind === 'all') all = true
    else if (t.kind === 'clippy') ids.push(t.id)
    else newName = t.name
  }
  return { targets: { all, ids, names: [] }, text: r.text.trim(), new_name: newName }
}
