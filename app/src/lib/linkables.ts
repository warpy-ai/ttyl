// `#` in the input bar: things in the project a message can point at.
// Typing `#` offers them; picking one puts its ref in the text (`#12`,
// which lib/refs.ts already turns into a link), and on send a short
// `Linked:` list tells the mate what each ref is. Pure functions; the bar
// (views/Bar.tsx) draws the menu.

import type { MateView, SubagentView } from './types.ts'
import { statusLabel } from './status.ts'
import { t } from './i18n/index.ts'

export type LinkKind = 'mate' | 'helper' | 'subagent'

export interface Linkable {
  key: string
  kind: LinkKind
  /** What picking it puts in the text. */
  token: string
  /** The name or title the menu shows and a query matches. */
  title: string
  /** The menu's dim right-hand note. */
  hint?: string
  /** Its line in the `Linked:` list the mate gets. */
  line: string
}

/** The order the menu lists kinds in. */
const ORDER: LinkKind[] = ['mate', 'helper', 'subagent']

/** `#pr:`-style prefixes that keep the menu to one kind. */
const PREFIX: Record<string, LinkKind[]> = {
  mate: ['mate', 'helper'],
  helper: ['helper'],
  sub: ['subagent'],
  agent: ['subagent'],
}

/** The `#query` being typed at the caret's end, or null. */
export function hashQuery(text: string): string | null {
  const m = /(?:^|\s)#([\w:.-]*)$/.exec(text)
  return m ? m[1]! : null
}

/** Puts a picked token where the `#query` was. */
export function insertLink(text: string, token: string): string {
  return text.replace(/#[\w:.-]*$/, `${token} `)
}

/** Mates and helpers, by their number. */
export function mateLinkables(mates: MateView[]): Linkable[] {
  return mates.map((c) => {
    const parent = c.parent ? mates.find((p) => p.id === c.parent) : undefined
    const kind: LinkKind = c.parent ? 'helper' : 'mate'
    const name = c.name ?? t('unnamed')
    const mate = parent && `#${parent.number}${parent.name ? ` ${parent.name}` : ''}`
    const of = mate ? (c.second_worker ? t('extra worker of {mate}', { mate }) : t('helper of {mate}', { mate })) : null
    return {
      key: `mate:${c.id}`,
      kind,
      token: `#${c.number}`,
      title: name,
      hint: of ?? statusLabel(c.status),
      line: `#${c.number} ${name}: ${of ?? t('a mate')}, ${statusLabel(c.status)}`,
    }
  })
}

/** A mate's subagents that have a name, which is how its notes reach them. */
export function subagentLinkables(subs: SubagentView[], owner: MateView): Linkable[] {
  const who = `#${owner.number}${owner.name ? ` ${owner.name}` : ''}`
  return subs
    .filter((s) => s.name)
    .map((s) => ({
      key: `sub:${owner.id}:${s.id}`,
      kind: 'subagent' as const,
      token: s.name!,
      title: s.name!,
      hint: s.description || s.status,
      line: `${s.name}: ${t('subagent of {mate}', { mate: who })}${s.description ? `, “${s.description}”` : ''} (${s.status})`,
    }))
}

/**
 * What a `#query` matches, kinds in menu order. A number matches by its
 * start (`#1` → #1, #12); a word matches the start of any word in a
 * title; `mate:`, `helper:` and `sub:` keep to one kind.
 */
export function matchLinkables(all: Linkable[], query: string, limit = 12): Linkable[] {
  let q = query.toLowerCase()
  let kinds: LinkKind[] = ORDER
  const p = /^([a-z]+):(.*)$/.exec(q)
  if (p && PREFIX[p[1]!]) {
    kinds = PREFIX[p[1]!]!
    q = p[2]!
  }
  const hit = (l: Linkable) => {
    if (!q) return true
    if (/^\d+$/.test(q)) return l.token.startsWith(`#${q}`)
    if (l.token.toLowerCase().startsWith(q)) return true
    return l.title.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(q))
  }
  return kinds.flatMap((k) => all.filter((l) => l.kind === k && hit(l))).slice(0, limit)
}

/** The `Linked:` list for the picked links whose token is still in the text. */
export function linkedFooter(text: string, picked: Linkable[]): string {
  const seen = new Set<string>()
  const lines = picked.filter((l) => {
    if (seen.has(l.key) || !new RegExp(`(?:^|[^\\w#.-])${escape(l.token)}(?![\\w-]|\\.\\w)`).test(text)) return false
    seen.add(l.key)
    return true
  })
  if (!lines.length) return ''
  return `${t('Linked:')}\n${lines.map((l) => `- ${l.line}`).join('\n')}`
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
