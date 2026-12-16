// The live canvas (#839): an artifact as the mate writes it. ttyld sends
// `artifact_draft` events with each piece of the text; this keeps them as
// one draft per tool call, and cuts the text where it can be drawn:
// Markdown by block, a table or a diagram by line. Nothing here is stored:
// when the tool completes, the artifact's new version replaces the draft.

import type { ArtifactKind, ArtifactView, StreamEvent } from './types.ts'

type DraftEvent = Extract<StreamEvent, { type: 'artifact_draft' }>

/** Characters of a draft kept, so a runaway write never fills memory. */
export const MAX_DRAFT = 2_000_000

export interface ArtifactDraft {
  /** The tool call writing it. */
  call: string
  /** The artifact it will be the next version of, when there is one. */
  artifact?: string
  name: string
  kind: ArtifactKind
  /** The file as written so far: the call's `content`. */
  content: string
  /** A change to the file as written so far (`new_string`, `patch`), and which. */
  change: string
  changeField: string
}

/** The id a draft's tab has: the artifact's when it is one's next version, else one of its own. */
export function draftTabKey(d: Pick<ArtifactDraft, 'artifact' | 'call'>): string {
  return d.artifact ?? `draft:${d.call}`
}

/** Whether a tab key is a draft with no artifact yet. */
export function isProvisional(key: string): boolean {
  return key.startsWith('draft:')
}

/**
 * The draft after `ev`: `null` once it ended. A draft starts on its first
 * text; a path alone never reaches here (ttyld sends nothing for it).
 */
export function applyDraft(prev: ArtifactDraft | undefined, ev: DraftEvent): ArtifactDraft | null {
  if (ev.end) return null
  const d: ArtifactDraft = prev ?? { call: ev.id, artifact: ev.artifact, name: ev.name, kind: ev.kind, content: '', change: '', changeField: '' }
  if (ev.field === 'content') return { ...d, content: (d.content + ev.append).slice(0, MAX_DRAFT) }
  if (!ev.field) return d
  const change = d.changeField === ev.field ? d.change : ''
  return { ...d, changeField: ev.field, change: (change + ev.append).slice(-MAX_DRAFT) }
}

/** `meal-plan.md` reads as "Meal plan", as ttyld titles it. */
export function titleOf(name: string): string {
  const stem = name.replace(/\.[^.]*$/, '').replace(/[-_]/g, ' ').trim()
  return stem ? stem[0]!.toUpperCase() + stem.slice(1) : 'Untitled'
}

/** An artifact the tab strip can show before ttyld has made one. */
export function provisional(d: ArtifactDraft, mateId: string, now = Date.now()): ArtifactView {
  return { id: draftTabKey(d), mate_id: mateId, workspace_id: 0, title: titleOf(d.name), kind: d.kind, name: d.name, latest: 0, created_at: now, updated_at: now, versions: [], grants: [] }
}

/** Where a draft's text is whole, and what follows it. */
export interface Cut {
  /** Drawn: whole blocks, or whole lines. */
  head: string
  /** Still being written. */
  tail: string
}

/**
 * Splits `text` where it can be drawn as it is. Markdown ends a block at a
 * blank line outside a code fence; a table, a diagram or code ends a line at
 * a newline; a page or an image is drawn whole or not at all.
 */
export function cutDraft(kind: ArtifactKind, text: string): Cut {
  if (kind === 'doc') {
    let at = -1
    let fenced = false
    let from = 0
    while (from <= text.length) {
      const eol = text.indexOf('\n', from)
      const line = text.slice(from, eol < 0 ? text.length : eol)
      if (/^\s{0,3}(```|~~~)/.test(line)) fenced = !fenced
      // A blank line closes the block before it, unless a fence is open.
      if (eol < 0) break
      if (!fenced && line.trim() === '' && from > 0 && text.slice(0, from).trim() !== '') at = eol + 1
      from = eol + 1
    }
    return at < 0 ? { head: '', tail: text } : { head: text.slice(0, at), tail: text.slice(at) }
  }
  if (kind === 'page' || kind === 'image') return { head: '', tail: text }
  const eol = text.lastIndexOf('\n')
  return eol < 0 ? { head: '', tail: text } : { head: text.slice(0, eol + 1), tail: text.slice(eol + 1) }
}

/** A page being written, as a document a frame with no scripts and no network may show. */
export function pageSrcdoc(html: string): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`
  // After the doctype, so the page keeps its standards mode.
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
  return doctype ? doctype[0] + csp + html.slice(doctype[0].length) : csp + html
}
