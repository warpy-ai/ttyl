// What waits in the input bar besides the text (docs/DESIGN.md, "Drafts,
// notes and context"): a draft per mate, drafts you stash with Mod+S, notes
// on reply text, and other mates you dragged in as context.

import type { Pending } from './attach.ts'
import type { Target } from './routing.ts'
import type { MateView } from './types.ts'
import { t, tn } from './i18n/index.ts'

export interface Draft {
  text: string
  attached: Pending[]
}

export interface Stashed extends Draft {
  id: string
  at: number
}

/** A selection from a mate's reply, with what you want to say about it. */
export interface Note {
  id: string
  mateId: string
  quote: string
  /** Empty for a plain quote kept for later. */
  note: string
}

/** The most stashed drafts kept; the oldest goes first. */
export const MAX_STASH = 20
/** The most notes waiting at once. */
export const MAX_NOTES = 12

export const EMPTY: Draft = { text: '', attached: [] }

export function isEmpty(d: Draft): boolean {
  return !d.text.trim() && d.attached.length === 0
}

/**
 * Which draft the field shows: one per single mate, one for every mate,
 * and one for no target (a new mate or names typed in the text).
 */
export function draftKey(target: Target[]): string {
  if (target.some((t) => t.kind === 'all')) return 'all'
  if (target.length === 1 && target[0]!.kind === 'mate') return `mate:${target[0]!.id}`
  if (target.length === 0) return 'new'
  return `many:${target.map((t) => (t.kind === 'mate' ? t.id : t.kind)).sort().join(',')}`
}

/**
 * Moving the bar from one target to another. What you typed for a mate
 * stays with that mate; what you typed with nobody picked yet comes along
 * to the first mate you pick, unless that mate already has a draft, or
 * `carry` is off (Input › Inline: picking a mate while the bar is away
 * leaves the router's draft where it was).
 */
export function switchDraft(
  drafts: Map<string, Draft>,
  from: string,
  to: string,
  current: Draft,
  carry = true,
): { drafts: Map<string, Draft>; next: Draft } {
  const out = new Map(drafts)
  if (from === to) return { drafts: out, next: current }
  const waiting = out.get(to)
  if (isEmpty(current)) out.delete(from)
  else if (carry && from === 'new' && !waiting) {
    out.delete(from)
    return { drafts: out, next: current }
  } else out.set(from, current)
  out.delete(to)
  return { drafts: out, next: waiting ?? EMPTY }
}

/** Drafts kept for mates that have closed are dropped. */
export function pruneDrafts(drafts: Map<string, Draft>, open: MateView[]): Map<string, Draft> {
  const ids = new Set(open.map((m) => m.id))
  const out = new Map<string, Draft>()
  for (const [k, d] of drafts) {
    if (k.startsWith('mate:') && !ids.has(k.slice(5))) continue
    if (k.startsWith('many:') && k.slice(5).split(',').some((id) => id !== 'new' && !ids.has(id))) continue
    out.set(k, d)
  }
  return out
}

/** Mod+S with something in the field: newest first. */
export function stash(list: Stashed[], d: Draft, now = Date.now()): Stashed[] {
  if (isEmpty(d)) return list
  const item: Stashed = { id: `s${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: now, text: d.text, attached: d.attached }
  return [item, ...list].slice(0, MAX_STASH)
}

/** One line for the stash list. */
export function stashLabel(s: Stashed): string {
  const line = s.text.trim().split('\n')[0]!.replace(/\s+/g, ' ')
  const files = s.attached.length ? tn(s.attached.length, '{n} file', '{n} files') : ''
  if (!line) return files || t('Empty draft')
  const short = line.length > 60 ? `${line.slice(0, 57)}…` : line
  return files ? `${short} · ${files}` : short
}

export function addNote(list: Note[], n: Omit<Note, 'id'>, now = Date.now()): Note[] {
  const quote = n.quote.trim()
  if (!quote || list.length >= MAX_NOTES) return list
  if (list.some((x) => x.mateId === n.mateId && x.quote === quote && x.note === n.note.trim())) return list
  return [...list, { ...n, quote, note: n.note.trim(), id: `n${now.toString(36)}${list.length}` }]
}

/** The notes and context refs that go with a message to these mates. */
export function forTargets<T extends { mateId: string }>(items: T[], ids: string[], all: boolean): T[] {
  return all ? items : items.filter((x) => ids.includes(x.mateId))
}

function quoted(text: string): string {
  return text
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
}

/**
 * The message a mate receives: your notes on its replies first, then what
 * you typed, then the mates you pointed it at.
 */
export function compose(text: string, notes: Note[], context: MateView[], self: string[] = []): string {
  const parts: string[] = []
  if (notes.length) {
    const lines = notes.map((n, i) => {
      const head = notes.length > 1 ? `${i + 1}. ${t('On this part of your reply:')}` : t('On this part of your reply:')
      return `${head}\n${quoted(n.quote)}\n${n.note || t('(quoted for context)')}`
    })
    parts.push(lines.join('\n\n'))
  }
  if (text.trim()) parts.push(text.trim())
  const refs = context.filter((m) => !self.includes(m.id))
  if (refs.length) {
    const names = refs.map((m) => `#${m.number}${m.name ? ` ${m.name}` : ''}`)
    parts.push(
      tn(refs.length, 'Context: {names}. Read that box with read_box ({ids}) before you answer.', 'Context: {names}. Read their boxes with read_box ({ids}) before you answer.', {
        names: names.join(', '),
        ids: refs.map((m) => `"${m.number}"`).join(', '),
      }),
    )
  }
  return parts.join('\n\n')
}

// ---- kept across restarts, in this window's storage ----

const DRAFTS = 'ttyl.drafts'
const STASH = 'ttyl.stash'

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage full or off: drafts just won't survive a restart.
  }
}

/** Thumbnails are data: URLs; they're left out of storage to keep it small. */
const slim = (d: Draft): Draft => ({ text: d.text, attached: d.attached.map(({ thumb: _t, ...a }) => a) })

export function loadDrafts(): Map<string, Draft> {
  const obj = read<Record<string, Draft>>(DRAFTS, {})
  return new Map(Object.entries(obj).filter(([, d]) => d && typeof d.text === 'string' && Array.isArray(d.attached)))
}

export function saveDrafts(drafts: Map<string, Draft>) {
  write(DRAFTS, Object.fromEntries([...drafts].map(([k, d]) => [k, slim(d)])))
}

export function loadStash(): Stashed[] {
  const list = read<Stashed[]>(STASH, [])
  return Array.isArray(list) ? list.filter((s) => s && typeof s.text === 'string' && Array.isArray(s.attached)) : []
}

export function saveStash(list: Stashed[]) {
  write(STASH, list.map((s) => ({ ...s, ...slim(s) })))
}
