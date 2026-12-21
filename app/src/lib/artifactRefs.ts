// `#` in the Captain's line: artifacts a message can point at (the `#` of
// the workspace bar, lib/linkables.ts, for the Captain's panel). A pick
// becomes a chip that goes with the message as `artifacts: [id]` (ttyld
// attaches the latest version's file) and as a line of the `Linked:` list
// that names the id and version, so two artifacts with one title stay
// apart in what the Captain reads. Pure functions; the menu is
// components/ArtifactMenu.tsx.

import type { ArtifactView, MateView } from './types.ts'
import { t } from './i18n/index.ts'

/** A picked artifact as the line holds it: what the chip shows and what sends. */
export interface ArtifactPick {
  id: string
  title: string
  /** The file it was published from, e.g. `plan.md`. */
  name: string
  /** The version the menu showed when it was picked. */
  version: number
  /** `#3 eng`, the mate that published it, when known. */
  source: string
  /** Shown on the chip when another pick or artifact in the list has this title. */
  hint: string
}

/** `#12 eng`, or `#12`, or the id of a mate that is gone. */
export function sourceOf(a: ArtifactView, mates: MateView[]): string {
  const m = mates.find((x) => x.id === a.mate_id)
  if (!m) return a.mate_id
  return m.name ? `#${m.number} ${m.name}` : `#${m.number}`
}

/** What tells two artifacts of one title apart: who published it, its file, its version. */
export function describe(a: ArtifactView, mates: MateView[]): string {
  return [sourceOf(a, mates), a.name, `v${a.latest}`].filter(Boolean).join(' · ')
}

export const pickOf = (a: ArtifactView, mates: MateView[]): ArtifactPick => ({
  id: a.id,
  title: a.title,
  name: a.name,
  version: a.latest,
  source: sourceOf(a, mates),
  hint: describe(a, mates),
})

/** The `#query` at the end of the text, or null (`#12` and `#mate` stay the bar's). */
export function artifactQuery(text: string): string | null {
  const m = /(?:^|\s)#([^\s#]*)$/.exec(text)
  return m ? m[1]! : null
}

/** Takes the `#query` out of the text: the pick lives in a chip, not in the words. */
export function dropQuery(text: string): string {
  return text.replace(/(^|\s)#[^\s#]*$/, '$1')
}

/** Artifacts whose title, file name or source starts a word with the query; newest first, as listed. */
export function matchArtifacts(list: ArtifactView[], query: string, mates: MateView[], limit = 12): ArtifactView[] {
  const q = query.toLowerCase()
  const hit = (a: ArtifactView) => !q || [a.title, a.name, sourceOf(a, mates), a.id].some((s) => s.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(q)) || s.toLowerCase().startsWith(q))
  return list.filter(hit).slice(0, limit)
}

/** Adds a pick, or replaces the one of the same artifact. */
export const addPick = (picks: ArtifactPick[], p: ArtifactPick): ArtifactPick[] => [...picks.filter((x) => x.id !== p.id), p]

/** http(s) URLs in the text, exactly as typed (query and fragment kept), in order, once each. */
export function urlsIn(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
    // Trailing sentence punctuation is not part of the URL; a closing bracket only when it has no opener.
    let u = m[0]
    for (;;) {
      const last = u.slice(-1)
      if (/[.,;:!?'"]/.test(last)) u = u.slice(0, -1)
      else if (last === ')' && !u.includes('(')) u = u.slice(0, -1)
      else break
    }
    if (u && !out.includes(u)) out.push(u)
  }
  return out
}

/**
 * The `Linked:` list for the picks, with the version each will really send:
 * `latest` has each artifact's newest version at send time (what ttyld
 * attaches), else the one that was picked.
 */
export function artifactFooter(picks: ArtifactPick[], latest: Map<string, number> = new Map()): string {
  if (!picks.length) return ''
  const lines = picks.map((p) => {
    const v = latest.get(p.id) ?? p.version
    return `- “${p.title}”: artifact ${p.id}, v${v}${p.source ? `, published by ${p.source}` : ''}${p.name ? `, ${p.name}` : ''}`
  })
  return `${t('Linked:')}\n${lines.join('\n')}`
}

/** The text with the footer, as it goes to the Captain. */
export const withFooter = (body: string, footer: string): string => (footer ? (body ? `${body}\n\n${footer}` : footer) : body)
