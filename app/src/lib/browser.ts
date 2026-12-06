// The shared browser panel's data: what ttyld's browser view sends
// (crates/ttyld/src/browser/view.rs) and what the panel sends back. The
// page runs in ttyld's headless Chromium; the panel shows its frames and
// forwards the person's input in the page's own CSS pixels.

/** A tab in the workspace's browser; `owner` is the mate's label, `null` for the person's own. */
export interface BrowserTab {
  id: string
  title: string
  url: string
  owner: string | null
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

export type BrowserOut = ({ kind: 'page' } & BrowserPage) | ({ kind: 'frame' } & BrowserFrame)

export type MouseAction = 'down' | 'up' | 'move'
export type MouseButton = 'none' | 'left' | 'middle' | 'right'

export type BrowserIn =
  | { kind: 'open'; url: string }
  | { kind: 'go'; to: 'back' | 'forward' | 'reload' }
  | { kind: 'show'; tab: string }
  | { kind: 'width'; phone: boolean }
  | { kind: 'mouse'; action: MouseAction; x: number; y: number; button: MouseButton; clicks: number; modifiers: number }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'key'; down: boolean; key: string; code: string; modifiers: number }
  | { kind: 'text'; text: string }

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
