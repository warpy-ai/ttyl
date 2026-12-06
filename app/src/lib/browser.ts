// The shared browser panel's data: what ttyld's browser view sends
// (crates/ttyld/src/browser/view.rs) and what the panel sends back. The
// page runs in ttyld's headless Chromium; the panel shows its frames and
// forwards the person's input in the page's own CSS pixels.

/** A tab in the workspace's browser; `owner` is the mate's label and `owner_id` its id, `null` for the person's own. */
export interface BrowserTab {
  id: string
  title: string
  url: string
  owner: string | null
  owner_id?: string | null
}

/** The tab on the panel, its history, and every tab. `tab` is null with no browser running. */
export interface BrowserPage {
  tab: string | null
  title?: string
  url?: string
  back?: boolean
  forward?: boolean
  phone?: boolean
  tabs: BrowserTab[]
}

/** One screencast frame: base64 image of the viewport, `w`×`h` CSS pixels, scrolled by `sx`,`sy`. */
export interface BrowserFrame {
  tab: string | null
  data: string
  w: number
  h: number
  sx?: number
  sy?: number
  /** The demo's frames are SVG; ttyld's are JPEG. */
  mime?: string
}

/** Who left a mark or picked an element: the person (`person`) or a mate by id and label. */
export interface BrowserWho {
  id: string
  label: string
}

/** An element on the page: a selector that finds it and its box in document pixels. */
export interface MarkTarget {
  selector: string
  x: number
  y: number
  w: number
  h: number
}

export type MarkKind = 'comment' | 'note' | 'stroke' | 'box' | 'circle' | 'arrow' | 'text' | 'artboard'

export interface MarkReply {
  by: BrowserWho
  text: string
  at: number
}

/** A comment, note or drawing on a page; `n` numbers a page's comments and notes. */
export interface Mark {
  id: number
  kind: MarkKind
  n?: number
  page: string
  by: BrowserWho
  at: number
  target?: MarkTarget
  points?: [number, number][]
  text?: string
  replies?: MarkReply[]
  resolved: boolean
}

export interface NewMark {
  kind: MarkKind
  target?: MarkTarget
  points?: [number, number][]
  text?: string
}

/** The shown page's marks, and what the person and each mate picked on it. */
export interface BrowserMarks {
  page: string
  marks: Mark[]
  picks: { by: BrowserWho; target: MarkTarget }[]
}

export const PERSON = 'person'
export const NO_MARKS: BrowserMarks = { page: '', marks: [], picks: [] }

export type BrowserOut = ({ kind: 'page' } & BrowserPage) | ({ kind: 'frame' } & BrowserFrame) | ({ kind: 'marks' } & BrowserMarks)

export type MouseAction = 'down' | 'up' | 'move'
export type MouseButton = 'none' | 'left' | 'middle' | 'right'

export type BrowserIn =
  | { kind: 'open'; url: string }
  | { kind: 'go'; to: 'back' | 'forward' | 'reload' }
  | { kind: 'show'; tab: string }
  | { kind: 'width'; phone: boolean }
  /** The page area's size: a desktop-width page fills it. */
  | { kind: 'size'; w: number; h: number }
  | { kind: 'mouse'; action: MouseAction; x: number; y: number; button: MouseButton; clicks: number; modifiers: number }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'key'; down: boolean; key: string; code: string; modifiers: number }
  | { kind: 'text'; text: string }
  /** Picks the element at a viewport point; no `at` lets go. */
  | { kind: 'pick'; at?: [number, number] }
  | { kind: 'mark'; mark: NewMark }
  | { kind: 'reply'; id: number; text: string }
  | { kind: 'resolve'; id: number; resolved: boolean }
  | { kind: 'remove'; id: number }

export const NO_PAGE: BrowserPage = { tab: null, tabs: [] }

/** The tile id of workspace `n`'s browser panel in the window's tiling. */
export const browserTile = (n: number) => `browser:${n}`
/** The workspace of a browser panel's tile id, or null for a mate's box. */
export function browserTileOf(id: string): number | null {
  const m = /^browser:(\d+)$/.exec(id)
  return m ? Number(m[1]) : null
}

export function mouseButton(button: number): MouseButton {
  return button === 0 ? 'left' : button === 1 ? 'middle' : button === 2 ? 'right' : 'none'
}

/** Where the viewport sits in a box `bw`×`bh`: scaled to fit, centred across, at the top. */
export function fit(w: number, h: number, bw: number, bh: number): { x: number; y: number; w: number; h: number; scale: number } {
  if (w <= 0 || h <= 0 || bw <= 0 || bh <= 0) return { x: 0, y: 0, w: 0, h: 0, scale: 1 }
  const scale = Math.min(bw / w, bh / h)
  return { x: (bw - w * scale) / 2, y: 0, w: w * scale, h: h * scale, scale }
}

/** A point on the shown frame (relative to its top left, in screen pixels) in the page's CSS pixels. */
export function toPage(px: number, py: number, scale: number): { x: number; y: number } {
  return { x: Math.round((px / scale) * 10) / 10, y: Math.round((py / scale) * 10) / 10 }
}

/** The address field's parts: the host bright, the rest dim, as the panel draws it. */
export function addressParts(url: string | undefined): { host: string; rest: string } {
  if (!url || url === 'about:blank') return { host: '', rest: '' }
  try {
    const u = new URL(url)
    if (u.protocol === 'http:' || u.protocol === 'https:') return { host: u.host, rest: `${u.pathname}${u.search}${u.hash}` }
  } catch {
    // not a URL the parser knows: show it whole
  }
  return { host: '', rest: url }
}

/** The panel's tools, in the palette's order, each with its icon's path. */
export const TOOLS = [
  { id: 'select', d: 'M5 3l14 7-6 2-2 6L5 3z' },
  { id: 'hand', d: 'M8 13V6a1.5 1.5 0 0 1 3 0v5m0-6.5a1.5 1.5 0 0 1 3 0V11m0-5a1.5 1.5 0 0 1 3 0v6m0-3a1.5 1.5 0 0 1 3 0v5a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L5 15.5a1.6 1.6 0 0 1 2.6-1.8L8 14' },
  { id: 'comment', d: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4a2 2 0 0 1-2-2z' },
  { id: 'pencil', d: 'M4 20l4-1L19 8l-3-3L5 16l-1 4z' },
  { id: 'shapes', d: 'M3 13h8v8H3zM17.5 3a4.5 4.5 0 1 0 0 9a4.5 4.5 0 0 0 0-9z' },
  { id: 'text', d: 'M5 6V4h14v2M12 4v16M9 20h6' },
  { id: 'notes', d: 'M5 4h14v10l-5 6H5zM14 20v-6h5' },
  { id: 'artboard', d: 'M7 3v18M17 3v18M3 7h18M3 17h18' },
] as const

export type Tool = (typeof TOOLS)[number]['id']

/**
 * Where the input bar's next message goes while the browser panel has the
 * keyboard's attention: a reply on a thread, or a new comment on the
 * element the person picked. One per workspace; the panel sets it, the bar
 * reads it.
 */
export type BrowserAim = { ws: number; thread: { id: number; n: number; by: string; selector: string } } | { ws: number; pick: MarkTarget }

let aim: BrowserAim | null = null
const aimSubs = new Set<() => void>()

export function setBrowserAim(next: BrowserAim | null): void {
  if (aim === next || (aim == null && next == null)) return
  aim = next
  aimSubs.forEach((f) => f())
}

export const browserAim = (): BrowserAim | null => aim

export function onBrowserAim(f: () => void): () => void {
  aimSubs.add(f)
  return () => void aimSubs.delete(f)
}

/** What the bar sends to the panel's page for `text` with `aim`. */
export function aimedMessage(a: BrowserAim, text: string): BrowserIn {
  return 'thread' in a ? { kind: 'reply', id: a.thread.id, text } : { kind: 'mark', mark: { kind: 'comment', target: a.pick, text } }
}

/** The open and resolved comments and notes, newest last. */
export function threads(marks: Mark[]): { open: Mark[]; resolved: Mark[] } {
  const all = marks.filter((m) => m.kind === 'comment' || m.kind === 'note')
  return { open: all.filter((m) => !m.resolved), resolved: all.filter((m) => m.resolved) }
}
