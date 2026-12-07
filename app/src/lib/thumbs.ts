// Settings → Artifacts' card previews: the newest version, drawn small from
// its own bytes. An image shows itself; a table its first rows; a doc, a
// page, code or a diagram its first lines of text. Nothing runs: a page's
// markup is read as text, never framed.

import type { ArtifactView } from './types.ts'
import { dataUrl, extOf, imageType, parseTable } from './artifacts.ts'

export type Thumb =
  | { kind: 'image'; url: string }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'lines'; lines: { text: string; head?: boolean }[]; mono: boolean }

/** Past this a card keeps its placeholder rather than fetch the bytes. */
export const MAX_THUMB_BYTES = 2_000_000
const LINES = 7
const COLS = 4

const clip = (s: string) => (s.length > 80 ? s.slice(0, 80) : s)

/** Text the page shows, roughly: no scripts, styles or tags. */
function pageText(html: string): { text: string; head?: boolean }[] {
  const body = html
    .replace(/<(script|style|head|svg|noscript)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/gi, '\n\u0001$2\n')
    .replace(/<(br|p|div|li|tr|section|article|header|footer|h[4-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim()
  const lines = body
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l && l !== '\u0001')
    .map((l) => (l.startsWith('\u0001') ? { text: clip(l.slice(1).trim()), head: true } : { text: clip(l) }))
  return title && lines[0]?.text !== title ? [{ text: clip(title), head: true }, ...lines] : lines
}

function docText(md: string): { text: string; head?: boolean }[] {
  return md
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(```|---|\|[-:| ]+\|)$/.test(l))
    .map((l) => {
      const head = /^#{1,6}\s/.test(l)
      const row = /^\|.*\|$/.test(l)
      const text = (row ? l.slice(1, -1).split('|').map((c) => c.trim()).join(' · ') : l)
        .replace(/^#{1,6}\s+|^[-*+>]\s+|^\d+\.\s+/, '')
        .replace(/^\[[ xX]\]\s+/, '')
        .replace(/[*_`]/g, '')
      return head ? { text: clip(text), head } : { text: clip(text) }
    })
}

/** The preview of `bytes`, the newest version of `a`. */
export function thumbOf(a: Pick<ArtifactView, 'kind' | 'name'>, bytes: Uint8Array): Thumb {
  if (a.kind === 'image') return { kind: 'image', url: dataUrl(bytes, imageType(a.name)) }
  const text = new TextDecoder().decode(bytes.subarray(0, 64_000))
  if (a.kind === 'table') {
    const rows = parseTable(text, extOf(a.name) === 'tsv' ? '\t' : ',')
      .filter((r) => r.some((c) => c.trim()))
      .slice(0, 5)
      .map((r) => r.slice(0, COLS).map(clip))
    return { kind: 'table', rows }
  }
  if (a.kind === 'page') return { kind: 'lines', lines: pageText(text).slice(0, LINES), mono: false }
  if (a.kind === 'doc') return { kind: 'lines', lines: docText(text).slice(0, LINES), mono: false }
  const lines = text
    .split('\n')
    .filter((l) => l.trim())
    .slice(0, LINES)
    .map((l) => ({ text: clip(l.replace(/\t/g, '  ')) }))
  return { kind: 'lines', lines, mono: true }
}

const cache = new Map<string, Promise<Thumb | null>>()

/** The card's preview, fetched once per version; `null` when it has none to show. */
export function loadThumb(
  bridge: { artifactBytes(id: string, version: number): Promise<Uint8Array> },
  a: Pick<ArtifactView, 'id' | 'kind' | 'name' | 'latest' | 'versions'>,
): Promise<Thumb | null> {
  const key = `${a.id}:${a.latest}`
  let p = cache.get(key)
  if (!p) {
    const size = a.versions.find((v) => v.n === a.latest)?.size ?? 0
    p =
      size > MAX_THUMB_BYTES
        ? Promise.resolve(null)
        : bridge.artifactBytes(a.id, a.latest).then(
            (b) => thumbOf(a, b),
            () => (cache.delete(key), null),
          )
    cache.set(key, p)
  }
  return p
}
