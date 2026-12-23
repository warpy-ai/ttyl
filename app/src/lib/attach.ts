// Files, folders and images in the input bar (docs/DESIGN.md, "Attachments"):
// dropped from Finder by path, or pasted and saved by ttyld first.

import type { Bridge } from './bridge.ts'
import type { Attachment } from './types.ts'
import { t } from './i18n/index.ts'

/** The most attachments one message can carry (ttyld's limit too). */
export const MAX_ATTACHMENTS = 20
/** Largest paste ttyld keeps (25 MB). */
export const MAX_UPLOAD = 25 * 1024 * 1024

/** An attachment waiting in the bar; pasted images keep a thumbnail. */
export interface Pending extends Attachment {
  /** A data: URL for the thumbnail, for pasted or dropped image files. */
  thumb?: string
  /** A pasted text: its first lines and how long it is, for the chip. */
  paste?: { preview: string; lines: number; chars: number }
}

const IMAGE = /\.(png|jpe?g|gif|webp)$/i

/** Whether a name is an image ttyld can preview. */
export function isImageName(name: string): boolean {
  return IMAGE.test(name)
}

/** What a dropped path looks like before ttyld checks it. */
export function fromPath(path: string): Pending {
  const trimmed = path.replace(/\/+$/, '')
  const name = trimmed.split('/').pop() || trimmed
  // A name without an extension is most likely a folder; ttyld decides on send.
  const kind = IMAGE.test(name) ? 'image' : /\.[^./]+$/.test(name) ? 'file' : 'folder'
  return { name, path: trimmed, kind, size: 0 }
}

/**
 * A file a sandboxed app hands over by drag (the screenshot thumbnail) sits
 * in a `TemporaryItems` folder that macOS lets only this app read: ttyld and
 * the mates get EPERM there.
 */
function handedOver(path: string): boolean {
  return path.split('/').includes('TemporaryItems')
}

/**
 * Dropped or picked paths: `ready` attach by path now; a handed-over file is
 * copied into ttyld's uploads by the app first (`copying`), like a paste.
 */
export function fromPaths(bridge: Bridge, paths: string[]): { ready: Pending[]; copying: Promise<Pending>[] } {
  return {
    ready: paths.filter((p) => !handedOver(p)).map(fromPath),
    copying: [...new Set(paths.filter(handedOver))].map((p) => bridge.uploadPath(p)),
  }
}

/** Adds to the list, skipping paths already there and anything past the limit. */
export function addAll(list: Pending[], more: Pending[], limit = MAX_ATTACHMENTS): Pending[] {
  const out = [...list]
  for (const a of more) if (out.length < limit && !out.some((x) => x.path === a.path)) out.push(a)
  return out
}

export function glyph(kind: Attachment['kind']): string {
  return kind === 'image' ? '🖼' : kind === 'folder' ? '📁' : '📄'
}

/** `1.2 MB`, `840 KB`; nothing for a folder. */
export function sizeLabel(a: Attachment): string {
  if (a.kind === 'folder' || !a.size) return ''
  return a.size >= 1024 * 1024 ? `${(a.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(a.size / 1024))} KB`
}

function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

/** A pasted screenshot has no useful name; give it one with the time. */
export function pastedName(file: { name: string; type: string }, now = new Date()): string {
  if (file.name && file.name !== 'image.png') return file.name
  const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
  const p = (n: number) => String(n).padStart(2, '0')
  return `Pasted ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} at ${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}.${ext}`
}

/** Saves a pasted or dropped file with ttyld, so it can be attached by path. */
export async function upload(bridge: Bridge, file: File): Promise<Pending> {
  if (file.size > MAX_UPLOAD) throw new Error(file.name ? t('{name} is over 25 MB. Drop it from Finder instead, so it goes by path.', { name: file.name }) : t('That file is over 25 MB. Drop it from Finder instead, so it goes by path.'))
  const url = await readDataUrl(file)
  const data_b64 = url.slice(url.indexOf(',') + 1)
  const saved = await bridge.api<Attachment>('POST', '/v1/uploads', { name: pastedName(file), data_b64 })
  return { ...saved, ...(saved.kind === 'image' ? { thumb: url } : {}) }
}

/** Thumbnails already fetched (or failed), by path, for this window's life. */
const previews = new Map<string, Promise<string | null>>()

/** A data: URL for an attached image, from ttyld; null when it can't be read. */
export function preview(bridge: Bridge, path: string): Promise<string | null> {
  let p = previews.get(path)
  if (!p) {
    p = bridge
      .api<{ mime: string; data_b64: string }>('POST', '/v1/previews', { path })
      .then((r) => `data:${r.mime};base64,${r.data_b64}`)
      .catch(() => null)
    previews.set(path, p)
  }
  return p
}

/**
 * The same for a file a mate sent (`send_file`): ttyld reads it by id, since
 * its bytes sit under `files/` with no extension.
 */
export function filePreview(bridge: Bridge, id: string): Promise<string | null> {
  const key = `file:${id}`
  let p = previews.get(key)
  if (!p) {
    p = bridge
      .api<{ mime: string; data_b64: string }>('GET', `/v1/files/${id}/preview`)
      .then((r) => `data:${r.mime};base64,${r.data_b64}`)
      .catch(() => null)
    previews.set(key, p)
  }
  return p
}

/** A paste of this many characters or lines (or more) goes as a text file (Mod+Shift+V still pastes it inline). */
export const LONG_PASTE_CHARS = 800
export const LONG_PASTE_LINES = 6

export function isLongPaste(text: string): boolean {
  if (text.length >= LONG_PASTE_CHARS) return true
  let lines = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10 && ++lines >= LONG_PASTE_LINES) return true
  return false
}

/** The chip's facts for a pasted text: a short preview and its size. */
export function pasteInfo(text: string): NonNullable<Pending['paste']> {
  const preview = text.trim().split('\n').slice(0, 3).join('\n').slice(0, 160)
  return { preview, lines: text.split('\n').length, chars: text.length }
}

/** `47 lines, 1,842 chars` */
export function pasteLabel(p: NonNullable<Pending['paste']>): string {
  return t('{lines} lines, {chars} chars', { lines: p.lines, chars: p.chars.toLocaleString('en-US') })
}

/** Saves a long paste as a text file and keeps what the chip shows. */
export async function uploadPaste(bridge: Bridge, text: string): Promise<Pending> {
  return { ...(await upload(bridge, pasteFile(text))), paste: pasteInfo(text) }
}

/** A long paste as a text file, named like a pasted screenshot. */
export function pasteFile(text: string, now = new Date()): File {
  const name = pastedName({ name: '', type: 'text/plain' }, now).replace(/^Pasted /, 'Pasted text ').replace(/\.plain$/, '.txt')
  return new File([text], name, { type: 'text/plain' })
}

/** A selection from a reply, as a Markdown quote ahead of what you type. */
export function quoteBlock(text: string, who?: string): string {
  const body = text
    .trim()
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
  return `${who ? `${who} said:\n` : ''}${body}\n\n`
}
