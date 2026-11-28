// The floating app's window manager, inside one window (views/Window.tsx).
// Every command the shell runs on separate macOS windows (open, hide,
// expand, focus mode, side panel, arrange, minimize all, cycle, huddle)
// runs here on tiles instead, so boxes, the bar and the workspaces row keep
// working exactly as on the desktop. Tiles are kept per workspace, like
// Rex tabs: switching workspace swaps the whole set.

import type { Bridge } from './bridge.ts'
import type { MateView } from './types.ts'

type Listener<T> = (v: T) => void
class Bus<T> {
  private ls = new Set<Listener<T>>()
  on(l: Listener<T>) {
    this.ls.add(l)
    return () => void this.ls.delete(l)
  }
  emit(v: T) {
    for (const l of [...this.ls]) l(v)
  }
}

export interface StageState {
  /** Open boxes by mate id, in the order they opened. */
  open: Map<string, { expanded: boolean; panel?: boolean }>
  focused: string | null
  /** Focus mode (⌘⇧F): this box attached above the bar. */
  focus: string | null
  huddle: boolean
  /** The workspace the window shows. */
  workspace: number
  /** Boxes put away by ⌥⌘M, to bring back with the next ⌥⌘M. */
  minimized: string[]
  /** ⌥⌘A asks the tiling to start over. */
  arranged: number
}

export interface Stage {
  get(): StageState
  on(cb: (s: StageState) => void): () => void
  /** The bridge for everything inside the window. */
  bridge: Bridge
  setWorkspace(n: number): void
  /** The workspace a mate lives in (helpers: their parent's). */
  workspaceOf(id: string): number | null
}

const SAVE_KEY = 'ttyl.window.stage'

interface Saved {
  open: [string, boolean][]
  workspace: number
}

function load(): Saved | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY)
    return raw ? (JSON.parse(raw) as Saved) : null
  } catch {
    return null
  }
}

/**
 * `mates()` reads the live mate list (store.ts); `outer` is the shell's
 * bridge, used for the rest and for tearing a box off into its own window.
 */
export function createStage(outer: Bridge, mates: () => MateView[]): Stage {
  const saved = load()
  const s: StageState = {
    open: new Map((saved?.open ?? []).map(([id, expanded]) => [id, { expanded }])),
    focused: null,
    focus: null,
    huddle: false,
    workspace: saved?.workspace ?? 1,
    minimized: [],
    arranged: 0,
  }
  const bus = new Bus<StageState>()
  const palettes = new Bus<null>()
  const inboxes = new Bus<null>()
  const quotes = new Bus<{ mateId: string; text: string; note?: string }>()
  const closeAsks = new Bus<string>()
  const publish = () => {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ open: [...s.open].map(([id, w]) => [id, w.expanded]), workspace: s.workspace }))
    } catch {}
    bus.emit({ ...s, open: new Map(s.open) })
  }

  const workspaceOf = (id: string): number | null => {
    const all = mates()
    const m = all.find((x) => x.id === id)
    if (!m) return null
    const top = m.parent ? all.find((x) => x.id === m.parent) : m
    return (top ?? m).workspace ?? 1
  }
  /** Helpers open in their parent's side panel, not as their own tile. */
  const topOf = (id: string): string => {
    const all = mates()
    const m = all.find((x) => x.id === id)
    return m?.parent && all.some((x) => x.id === m.parent) ? m.parent : id
  }
  const inWorkspace = (id: string) => workspaceOf(id) === s.workspace

  const focusBar = async () => {
    document.querySelector<HTMLElement>('.window-bar .bar textarea, .window-bar .bar input')?.focus()
  }

  const bridge: Bridge = {
    ...outer,
    openBox: async (raw, opts) => {
      const id = topOf(raw)
      const ws = workspaceOf(id)
      if (ws != null && ws !== s.workspace) {
        s.workspace = ws
        outer.setWorkspace(ws)
      }
      if (s.focus && s.focus !== id) s.focus = id
      const prev = s.open.get(id)
      s.open.set(id, { ...prev, expanded: opts?.expand ? !prev?.expanded : (prev?.expanded ?? false) })
      if (opts?.focus !== false) s.focused = id
      publish()
    },
    hideBox: async (id) => {
      if (s.focus === id) s.focus = null
      s.open.delete(id)
      if (s.focused === id) s.focused = [...s.open.keys()].filter(inWorkspace).pop() ?? null
      publish()
    },
    toggleExpand: async (id) => {
      s.focus = null
      const w = s.open.get(id)
      if (w) w.expanded = !w.expanded
      for (const [other, ow] of s.open) if (other !== id) ow.expanded = false
      publish()
    },
    boxPanel: async (id, open) => {
      const w = s.open.get(id)
      if (!w || !!w.panel === open) return
      w.panel = open
      publish()
    },
    toggleFocus: async (id) => {
      if (!s.open.has(id)) return
      s.focus = s.focus === id ? null : id
      if (s.focus) s.focused = id
      publish()
    },
    // The window tiles the boxes itself (views/Window.tsx).
    startDrag: () => {},
    tileDrag: () => {},
    tileResize: () => {},
    tileRelease: () => {},
    onTile: () => () => {},
    onTileTarget: () => () => {},
    showHuddle: async () => {
      s.huddle = true
      publish()
    },
    hideHuddle: async () => {
      s.huddle = false
      publish()
    },
    // The bar is part of the window: it never hides, and has no hit regions.
    showBar: focusBar,
    hideBar: async () => {
      s.huddle = false
      publish()
    },
    focusBar,
    setHitRegions: () => {},
    arrangeBoxes: async () => {
      s.arranged++
      for (const w of s.open.values()) w.expanded = false
      s.focus = null
      publish()
    },
    // ⌥⌘M: put this workspace's boxes away; again, bring them back.
    minimizeAll: async () => {
      const here = [...s.open.keys()].filter(inWorkspace)
      if (here.length) {
        s.minimized = here
        for (const id of here) s.open.delete(id)
        s.focus = null
        s.focused = null
      } else {
        for (const id of s.minimized) s.open.set(id, { expanded: false })
        s.focused = s.minimized.at(-1) ?? s.focused
        s.minimized = []
      }
      publish()
    },
    // One window: nothing to gather.
    gatherBoxes: async () => {},
    setWorkspace: (n) => {
      if (s.workspace === n) return
      s.workspace = n
      s.focus = null
      outer.setWorkspace(n)
      publish()
    },
    barDrag: () => {},
    barHome: () => {},
    cycleBoxes: async () => {
      const ids = [...s.open.keys()].filter(inWorkspace)
      if (!ids.length) return
      s.focused = ids[(ids.indexOf(s.focused ?? '') + 1) % ids.length]!
      publish()
    },
    // These stay inside the window instead of reaching the floating bar.
    palette: () => (palettes.emit(null), void focusBar()),
    onPalette: (cb) => palettes.on(() => cb()),
    inbox: () => inboxes.emit(null),
    onInbox: (cb) => inboxes.on(() => cb()),
    quote: (mateId, text, note) => quotes.emit({ mateId, text, ...(note !== undefined ? { note } : {}) }),
    onQuote: (cb) => quotes.on(cb),
    askClose: (id) => closeAsks.emit(id),
    onAskClose: (cb) => closeAsks.on(cb),
    // The window takes its own focus; boxes inside follow `focused`.
    onFocusChange: () => () => {},
  }

  return {
    get: () => ({ ...s, open: new Map(s.open) }),
    on: (cb) => bus.on(cb),
    bridge,
    setWorkspace: (n) => bridge.setWorkspace(n),
    workspaceOf,
  }
}
