// Artifacts in a mate's box (docs/ARTIFACTS-PHASE-1.md, A5): the newest
// version of each one, and what an open artifact tab shows.

import type { ArtifactKind, ArtifactView } from './types.ts'

/** An open artifact tab: the version on screen, and whether it moves to each new one. */
export interface ArtifactTab {
  version: number
  /** It shows the latest version, so a new one replaces it. Off once you pick an older one. */
  follow: boolean
  /** It just moved to a new version on its own, to say "Updated to v<n>". */
  moved: boolean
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
  return { version: latest, follow: true, moved: true }
}

/** The newer version a tab offers ("v<n> available"), if any. */
export function available(tab: ArtifactTab, latest: number): number | null {
  return !tab.follow && latest > tab.version ? latest : null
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

/** Kinds whose tab can show the rendered version or its text. */
export function hasSource(kind: ArtifactKind, name: string): boolean {
  return kind === 'doc' || kind === 'table' || framed(kind) || (kind === 'image' && extOf(name) === 'svg')
}

/** Kinds that render in the sandboxed frame (docs/ARTIFACTS.md, "isolated frame"). */
export function framed(kind: ArtifactKind): boolean {
  return kind === 'page' || kind === 'diagram'
}

/** What the frame loads: the app's `ttyl-artifact` scheme (app/src-tauri/src/artifact_scheme.rs). */
export function frameUrl(id: string, version: number): string {
  return `ttyl-artifact://${id}/${version}`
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
