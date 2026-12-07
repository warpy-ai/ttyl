// Artifacts in a mate's box (docs/ARTIFACTS-PHASE-1.md, A5): the newest
// version of each one, and what an open artifact tab shows.

import type { DocEdit } from './docEdit.ts'
import type { ArtifactKind, ArtifactView } from './types.ts'

/** An open artifact tab: the version on screen, and whether it moves to each new one. */
export interface ArtifactTab {
  version: number
  /** It shows the latest version, so a new one replaces it. Off once you pick an older one. */
  follow: boolean
  /** It just moved to a new version on its own, to say "Updated to v<n>". */
  moved: boolean
  /** Your edit of a doc while you make it (docs/ARTIFACTS-PHASE-3.md, C7); absent while viewing. */
  edit?: DocEdit
}

const PREFIX = 'artifact:'

export function artifactTabId(id: string): string {
  return PREFIX + id
}

/** The artifact id in a side panel tab's id. */
export function parseArtifactTab(tab: string): string | null {
  return tab.startsWith(PREFIX) ? tab.slice(PREFIX.length) : null
}

/** A tab opened at `version`, when the newest is `latest` (taken as `version` when not known yet). */
export function openAt(version: number, latest = version): ArtifactTab {
  return { version, follow: version >= latest, moved: false }
}

/**
 * The tab once `latest` is the newest version: on the latest, it moves to
 * the new one; on an older one you picked, it stays.
 */
export function onLatest(tab: ArtifactTab, latest: number): ArtifactTab {
  if (!tab.follow || latest <= tab.version) return tab
  return { ...tab, version: latest, follow: true, moved: true }
}

/** A card opened its artifact's tab at `version`: a tab already open keeps the edit you are making in it. */
export function reopen(tab: ArtifactTab | undefined, version: number, latest?: number): ArtifactTab {
  const next = openAt(version, latest)
  return tab?.edit && tab.edit.at !== 'viewing' ? { ...next, edit: tab.edit } : next
}

/** The newer version a tab offers ("v<n> available"), if any. */
export function available(tab: ArtifactTab, latest: number): number | null {
  return !tab.follow && latest > tab.version ? latest : null
}

/** Whether the tab offers to restore the version it shows: any but the latest. */
export function canRestore(tab: ArtifactTab, latest: number): boolean {
  return tab.version < latest
}

/**
 * The tab once a restore answered with the artifact's new view: on the
 * latest, saying "Updated to v<n>" when the restore made a new version
 * (restoring bytes equal to the latest makes none).
 */
export function afterRestore(a: ArtifactView, before: number): ArtifactTab {
  return { version: a.latest, follow: true, moved: a.latest > before }
}

/** Keeps the newest view of each artifact; a stale one (an older latest) is ignored. */
export function mergeArtifact(all: Map<string, ArtifactView>, a: ArtifactView): Map<string, ArtifactView> {
  const had = all.get(a.id)
  if (had && had.latest > a.latest) return all
  return new Map(all).set(a.id, a)
}

/** The extension of a published file's name, lowercased. */
export function extOf(name: string): string {
  const m = name.match(/\.([^./]+)$/)
  return m ? m[1]!.toLowerCase() : ''
}

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
}

export function imageType(name: string): string {
  return IMAGE_TYPES[extOf(name)] ?? 'application/octet-stream'
}

/** A data: URL, which the app's content policy allows for images (a blob: URL it doesn't). */
export function dataUrl(bytes: Uint8Array, type: string): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${type};base64,${btoa(bin)}`
}

/** Kinds whose tab can show the rendered version or its text. */
export function hasSource(kind: ArtifactKind, name: string): boolean {
  return kind === 'doc' || kind === 'table' || framed(kind) || (kind === 'image' && extOf(name) === 'svg')
}

/** What a tab shows of a version: rendered, its text, or what changed since the version before. */
export type ArtifactPane = 'preview' | 'source' | 'changes'

/**
 * The version that `version`'s changes are measured from: the one kept
 * before it. Null for the first, and for an image, which has no text to
 * compare (docs/ARTIFACTS-PHASE-2.md, B3). An SVG is an image too.
 */
export function changesFrom(a: Pick<ArtifactView, 'kind' | 'versions'>, version: number): number | null {
  if (a.kind === 'image') return null
  let before: number | null = null
  for (const v of a.versions) if (v.n < version) before = v.n
  return before
}

/** The panes a tab offers for a version, the first one shown by default. */
export function panes(a: Pick<ArtifactView, 'kind' | 'name' | 'versions'>, version: number): ArtifactPane[] {
  const out: ArtifactPane[] = hasSource(a.kind, a.name) ? ['preview', 'source'] : a.kind === 'image' ? ['preview'] : ['source']
  if (changesFrom(a, version) !== null) out.push('changes')
  return out
}

/** Kinds that render in the sandboxed frame (docs/ARTIFACTS.md, "isolated frame"). */
export function framed(kind: ArtifactKind): boolean {
  return kind === 'page' || kind === 'diagram'
}

/** Taller than any page should be; a bigger height is ignored. */
export const MAX_FRAME_HEIGHT = 50_000

/**
 * The height a message asks the frame to be, or null when the message is
 * anything else: from another window, another kind, or not a sane height.
 * The frame can only ever resize itself.
 */
export function frameHeight(e: { source: unknown; data: unknown }, frame: unknown): number | null {
  if (!frame || e.source !== frame) return null
  const d = e.data as { kind?: unknown; height?: unknown } | null
  if (typeof d !== 'object' || d === null || d.kind !== 'height') return null
  const h = d.height
  return typeof h === 'number' && Number.isFinite(h) && h >= 0 && h <= MAX_FRAME_HEIGHT ? Math.ceil(h) : null
}

/** Rows of a CSV (or, with `\t`, TSV) file. Quoted fields may hold the separator, quotes and new lines. */
export function parseTable(text: string, sep: ',' | '\t'): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === sep) row.push(cell), (cell = '')
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) row.push(cell), rows.push(row)
  return rows
}
