// Your edits and comments on a mate's doc (docs/ARTIFACTS-PHASE-3.md, C7).
// An edit is one state at a time, and ttyld refuses a save from a base that
// is no longer the latest, so a version the mate made meanwhile is never
// overwritten by accident. A comment stays pinned to the version and line
// you made it on; shown on another version, it follows its line through
// the diff between the two, or drifts off when that line changed.

import { diffRows } from './pulls.ts'
import type { ArtifactComment } from './types.ts'

/** Where your edit of a doc stands. */
export type DocEdit =
  | { at: 'viewing' }
  /** Your text, edited from version `base`, whose text is `from`. */
  | { at: 'editing'; base: number; from: string; text: string; error?: string }
  | { at: 'saving'; base: number; from: string; text: string }
  /** Version `latest` came in while you edited `base`: your text waits for you to choose. */
  | { at: 'stale'; base: number; from: string; text: string; latest: number }

export const VIEWING: DocEdit = { at: 'viewing' }

export type DocEditEvent =
  /** Start editing version `base`, whose text is `text`. */
  | { do: 'edit'; base: number; text: string }
  | { do: 'type'; text: string }
  | { do: 'save' }
  /** The save failed, and the doc's newest version is now `latest`. */
  | { do: 'failed'; error: string; latest: number }
  /** The doc's newest version, as the stream has it. */
  | { do: 'latest'; latest: number }
  /** Go on editing on top of `latest`, whose text is `from`, with `text` as yours. */
  | { do: 'rebase'; latest: number; from: string; text: string }
  | { do: 'cancel' }

/** The edit after `e`. An event that doesn't apply where the edit stands leaves it as it is. */
export function editDoc(s: DocEdit, e: DocEditEvent): DocEdit {
  switch (e.do) {
    case 'edit':
      return s.at === 'viewing' ? { at: 'editing', base: e.base, from: e.text, text: e.text } : s
    case 'type':
      return s.at === 'editing' || s.at === 'stale' ? { ...s, text: e.text } : s
    case 'save':
      return s.at === 'editing' ? { at: 'saving', base: s.base, from: s.from, text: s.text } : s
    case 'failed':
      if (s.at !== 'saving') return s
      return e.latest > s.base
        ? { at: 'stale', base: s.base, from: s.from, text: s.text, latest: e.latest }
        : { at: 'editing', base: s.base, from: s.from, text: s.text, error: e.error }
    case 'latest':
      // While saving, the new version may be the save's own: its answer decides.
      if (s.at === 'editing' && e.latest > s.base) return { at: 'stale', base: s.base, from: s.from, text: s.text, latest: e.latest }
      if (s.at === 'stale' && e.latest > s.latest) return { ...s, latest: e.latest }
      return s
    case 'rebase':
      return s.at === 'stale' && e.latest === s.latest ? { at: 'editing', base: e.latest, from: e.from, text: e.text } : s
    case 'cancel':
      return s.at === 'saving' ? s : VIEWING
  }
}

/** Whether the edit holds text you changed, which closing it would lose. */
export function dirty(s: DocEdit): boolean {
  return s.at !== 'viewing' && s.text !== s.from
}

/**
 * Where line `line` (from 1) of a unified diff's old side is on its new
 * side, or null when the diff changed or removed it. An empty diff (the two
 * are the same) keeps every line where it was.
 */
export function mapLine(diff: string, line: number): number | null {
  let shift = 0
  // The old line the next row is at, for lines added before it.
  let next = 1
  for (const r of diffRows(diff)) {
    if (r.t === 'hunk') {
      const m = r.text.match(/^@@ -(\d+)(?:,(\d+))?/)
      // An empty old side (`-12,0`) adds after line 12.
      if (m) next = Number(m[1]) + (m[2] === '0' ? 1 : 0)
    } else if (r.t === 'add') {
      if (next <= line) shift++
    } else if (r.t === 'ctx' || r.t === 'del') {
      if (r.old! > line) break
      if (r.old === line) return r.t === 'ctx' ? r.new! : null
      if (r.t === 'del') shift--
      next = r.old! + 1
    }
  }
  return line + shift
}

/** A diff's hunks: the old lines each replaces (from line `start`), and its new ones. */
function hunks(diff: string): { start: number; old: string[]; new: string[] }[] {
  const out: { start: number; old: string[]; new: string[] }[] = []
  for (const r of diffRows(diff)) {
    if (r.t === 'hunk') {
      const m = r.text.match(/^@@ -(\d+)(?:,(\d+))?/)
      out.push({ start: m ? Number(m[1]) + (m[2] === '0' ? 1 : 0) : 1, old: [], new: [] })
    } else if (r.t !== 'note') {
      const h = out[out.length - 1]!
      if (r.t !== 'add') h.old.push(r.text)
      if (r.t !== 'del') h.new.push(r.text)
    }
  }
  return out
}

/**
 * `text` with a diff's changes made to it, when each hunk's old lines are
 * still in it: where the diff says, or once anywhere after the hunk
 * before. Null when a hunk no longer fits, because `text` changed the same
 * lines. A diff from `text` itself always fits.
 */
export function carryOver(text: string, diff: string): string | null {
  const lines = text.split('\n')
  const fits = (old: string[], at: number) => at >= 0 && at + old.length <= lines.length && old.every((l, i) => lines[at + i] === l)
  // How far `lines` has moved from the diff's old side, and where the last hunk ended.
  let shift = 0
  let after = 0
  for (const h of hunks(diff)) {
    const want = h.start - 1 + shift
    let at: number | null = fits(h.old, want) && want >= after ? want : null
    if (at === null && h.old.length) {
      const found: number[] = []
      for (let i = after; i + h.old.length <= lines.length; i++) if (fits(h.old, i)) found.push(i)
      at = found.length === 1 ? found[0]! : null
    }
    if (at === null) return null
    lines.splice(at, h.old.length, ...h.new)
    shift = at + h.new.length - (h.start - 1 + h.old.length)
    after = at + h.new.length
  }
  return lines.join('\n')
}

/** A comment where the version on screen shows it: at one of its lines, or adrift (null) when its line changed since. */
export interface Placed {
  comment: ArtifactComment
  line: number | null
}

/** Whether a comment still waits for the mate: no version of its has changed the line. */
export function isOpen(c: ArtifactComment): boolean {
  return c.resolved_by == null
}

/** The versions whose diff to `shown` places its comments: those holding an open comment. */
export function placedFrom(comments: readonly ArtifactComment[], shown: number): number[] {
  return [...new Set(comments.filter((c) => isOpen(c) && c.version !== shown).map((c) => c.version))].sort((a, b) => a - b)
}

/**
 * The comments to show on version `shown`: every one made on it, resolved
 * ones too, and the open ones from other versions at their line on `shown`,
 * through `diffs` (each version's diff to `shown`, null when there is none,
 * as for a pruned version). One whose diff isn't in yet waits for it.
 */
export function placeComments(comments: readonly ArtifactComment[], shown: number, diffs: ReadonlyMap<number, string | null>): Placed[] {
  const out: Placed[] = []
  for (const c of comments) {
    if (c.version === shown) out.push({ comment: c, line: c.line })
    else if (isOpen(c) && diffs.has(c.version)) {
      const d = diffs.get(c.version)
      out.push({ comment: c, line: d == null ? null : mapLine(d, c.line) })
    }
  }
  return out
}

/** Keeps each comment once, oldest first. A comment only ever gets sent and resolved, so a late copy never takes that back. */
export function mergeComment(all: Map<string, ArtifactComment[]>, c: ArtifactComment): Map<string, ArtifactComment[]> {
  const list = all.get(c.artifact_id) ?? []
  const had = list.find((x) => x.id === c.id)
  const next = had ? { ...had, ...c, sent_at: c.sent_at ?? had.sent_at, resolved_by: c.resolved_by ?? had.resolved_by } : c
  const rest = list.filter((x) => x.id !== c.id)
  return new Map(all).set(
    c.artifact_id,
    [...rest, next].sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id)),
  )
}
