// The side panel's Files surface (#1088): a mate's folders as a tree, and
// one file at a time beside it. Read-only. ttyld walks the folders and reads
// the files (#1085, `GET /v1/mates/{id}/tree[/read]`) and owns path safety:
// the app only ever names `root/rest` paths it was given.

import { scopePath } from './scope.ts'
import type { Bridge } from './bridge.ts'

/** A folder's listing, or the roots when `path` is empty (#1085 `TreeView`). */
export interface TreeView {
  /** The roots, when `path` was empty; else empty. */
  roots: string[]
  /** `root/rest`, as asked. */
  path: string
  entries: TreeEntry[]
  /** Entries past the cap, not listed. */
  more: number
}

export interface TreeEntry {
  name: string
  dir: boolean
  size: number
  /** A symlink. One pointing out of its root is not a dir and can't be read. */
  link: boolean
}

/** One file, read (#1085 `FileRead`). */
export interface FileRead {
  path: string
  size: number
  /** UTF-8 text, when it is text: under the cap, all of it; over, the first part. */
  text?: string | null
  /** Not UTF-8. */
  binary: boolean
  /** Over the cap. */
  cut: boolean
  /** Sniffed from the extension. */
  mime?: string | null
  /** The image itself, base64, when `mime` is an image under the cap. */
  data?: string | null
  /** The file's absolute path, for Reveal in Finder. */
  abs?: string | null
}

const q = (path: string) => (path ? `?path=${encodeURIComponent(path)}` : '')

/** `scope` is a mate's id, or the Captain's (lib/scope.ts): its workspace's folders. */
export const fetchTree = (bridge: Pick<Bridge, 'api'>, scope: string, path = '') => bridge.api<TreeView>('GET', `${scopePath(scope)}/tree${q(path)}`)

export const readFile = (bridge: Pick<Bridge, 'api'>, scope: string, path: string) => bridge.api<FileRead>('GET', `${scopePath(scope)}/tree/read${q(path)}`)

/** `a/b` joined to `c`. */
export const joinPath = (dir: string, name: string) => `${dir}/${name}`

/** `root/rest` split at the root. */
export function splitRoot(path: string): { root: string; rest: string } {
  const i = path.indexOf('/')
  return i < 0 ? { root: path, rest: '' } : { root: path.slice(0, i), rest: path.slice(i + 1) }
}

/** Whether `name` is hidden: a dotfile. `.git` never shows at all. */
export const isHidden = (name: string) => name.startsWith('.')

/** A listing as the tree shows it: no `.git`, dotfiles only when asked, folders first, then by name. */
export function shown(entries: TreeEntry[], hidden: boolean): TreeEntry[] {
  return entries
    .filter((e) => e.name !== '.git' && (hidden || !isHidden(e.name)))
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.dir ? -1 : 1))
}

export function extOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg'])

/** How the viewer draws a file. */
export type FileViewer = 'image' | 'markdown' | 'html' | 'diagram' | 'text' | 'info'

/**
 * The viewer for a read file: an image, a preview for Markdown, a page or a
 * diagram, a read-only column for other text, and only its name and size
 * for a binary or a file over the cap.
 */
export function viewerFor(f: Pick<FileRead, 'path' | 'binary' | 'cut' | 'mime' | 'text'>): FileViewer {
  const ext = extOf(f.path)
  const image = (f.mime ?? '').startsWith('image/') || IMAGE_EXT.has(ext)
  if (f.cut) return 'info'
  if (image) return 'image'
  if (f.binary || typeof f.text !== 'string') return 'info'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'mmd') return 'diagram'
  return 'text'
}

/** The image type for a data: URL. */
export function imageMime(f: Pick<FileRead, 'path' | 'mime'>): string {
  if (f.mime?.startsWith('image/')) return f.mime
  const ext = extOf(f.path)
  return ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext || 'png'}`
}

/** A data: URL for an image file, from its bytes or, for SVG, its text. */
export function imageUrl(f: FileRead): string | null {
  const type = imageMime(f)
  if (f.data) return `data:${type};base64,${f.data}`
  if (type === 'image/svg+xml' && typeof f.text === 'string') return `data:${type};charset=utf-8,${encodeURIComponent(f.text)}`
  return null
}

/** 1.2 KB, 3.4 MB: a file's size for the head row. */
export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`
}

/** What a failed tree call says in the panel: ttyld's refusal as a plain row. */
export function treeError(e: unknown): string {
  const msg = String((e as Error)?.message ?? e)
  return /\b403\b|forbidden|outside/i.test(msg) ? 'refused' : msg
}

/** What a Files tab remembers while it is open: kept in the tab's own state, never in localStorage. */
export interface FilesState {
  /** Folders open, as `root/rest`. */
  open: string[]
  /** The file in the viewer. */
  selected: string | null
}

export const EMPTY_FILES: FilesState = { open: [], selected: null }

export function toggleOpen(s: FilesState, path: string): FilesState {
  return { ...s, open: s.open.includes(path) ? s.open.filter((p) => p !== path) : [...s.open, path] }
}
