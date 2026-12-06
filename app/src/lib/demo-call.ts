// The call's demo (ttyld's core/call.rs): rooms per workspace, and mates
// that act the way the call tools let them. Soon after a call starts, the
// mates label the whiteboard, one puts a note under a dashed arrow, and two
// leave their cursors on it; the first frame of your screen gets a mate
// pointing at a line. The first transcript line saves the call.

import type { CallFeed, CallMark, CallPointer, CallShape, CallView, MateView, StreamEvent } from './types.ts'

interface Hooks {
  emit(ev: StreamEvent): void
  /** Workspace `n`'s roster, in number order. */
  roster(n: number): MateView[]
  /** Workspace `n`'s project memory folder. */
  folder(n: number): string
}

interface Room {
  on: boolean
  started_at: number
  marks: CallMark[]
  pointers: CallPointer[]
  feeds: Set<CallFeed>
  lines: Map<string, string>
  saved?: string
  timers: ReturnType<typeof setTimeout>[]
}

/** How long the mates take to show up on the board, and to point at your screen. */
const BOARD_MS = 1800
const POINT_MS = 1500

export function createDemoCall({ emit, roster, folder }: Hooks) {
  const rooms = new Map<number, Room>()

  const view = (n: number, r: Room): CallView => ({
    workspace: n,
    started_at: r.started_at,
    marks: r.marks.map((m) => ({ ...m })),
    pointers: r.pointers.map((p) => ({ ...p })),
    feeds: [...r.feeds].sort(),
    ...(r.saved ? { saved: r.saved } : {}),
  })
  const changed = (n: number, r: Room) => {
    const call = view(n, r)
    emit({ type: 'call', call })
    return call
  }
  const room = (n: number) => {
    const r = rooms.get(n)
    if (!r?.on) throw new Error(`no call is on in workspace ${n}`)
    return r
  }
  const later = (r: Room, ms: number, f: () => void) => r.timers.push(setTimeout(() => r.on && f(), ms))

  const mateMark = (by: MateView, shape: CallShape): CallMark => ({ id: `${by.id}-${Math.random().toString(36).slice(2, 8)}`, by: by.id, ...shape })
  const point = (r: Room, by: MateView, on: CallPointer['on'], x: number, y: number, label?: string) => {
    r.pointers = [...r.pointers.filter((p) => p.mate_id !== by.id), { mate_id: by.id, on, at: { x, y }, ...(label ? { label } : {}), since: Date.now() }]
  }

  /** What the mates do on a fresh board: labels joined by arrows, a review note, and two cursors. */
  function board(n: number, r: Room) {
    const [a, b, c] = roster(n)
    if (!a || r.marks.some((m) => m.by)) return
    const at = (x: number, y: number) => ({ x, y })
    r.marks.push(
      mateMark(a, { kind: 'note', at: at(0.08, 0.22), title: 'Bar.tsx', text: '"#" opens the same menu as "@"' }),
      mateMark(a, { kind: 'note', at: at(0.4, 0.22), title: 'lib/linkables.ts', text: 'mates, PRs, issues' }),
      mateMark(a, { kind: 'note', at: at(0.72, 0.22), title: 'GitHub', text: 'PR 2' }),
      mateMark(a, { kind: 'arrow', from: at(0.27, 0.3), to: at(0.4, 0.3) }),
      mateMark(a, { kind: 'arrow', from: at(0.6, 0.3), to: at(0.72, 0.3) }),
    )
    const reviewer = c ?? b
    if (reviewer) {
      r.marks.push(
        mateMark(reviewer, { kind: 'arrow', from: at(0.5, 0.38), to: at(0.5, 0.56) }),
        mateMark(reviewer, { kind: 'note', at: at(0.38, 0.56), text: 'Escaped labels in list items break here.' }),
      )
    }
    point(r, a, 'board', 0.3, 0.4)
    if (b) point(r, b, 'board', 0.6, 0.74)
    changed(n, r)
  }

  function api(method: string, parts: string[], body?: unknown): unknown {
    // /v1/workspaces/:n/call[/marks|lines|feeds/:id | /frames]
    const n = Number(parts[2])
    const [, , , , kind, id] = parts
    if (!kind) {
      if (method === 'POST') {
        const old = rooms.get(n)
        if (old?.on) return view(n, old)
        const r: Room = { on: true, started_at: Date.now(), marks: old?.marks ?? [], pointers: [], feeds: new Set(), lines: new Map(), timers: [] }
        rooms.set(n, r)
        later(r, BOARD_MS, () => board(n, r))
        return changed(n, r)
      }
      const r = room(n)
      if (method === 'DELETE') {
        r.timers.forEach(clearTimeout)
        r.on = false
        r.feeds.clear()
        r.pointers = []
        return changed(n, r)
      }
      return view(n, r)
    }
    const r = room(n)
    if (kind === 'marks') {
      if (method === 'DELETE') r.marks = r.marks.filter((m) => m.id !== id)
      else {
        const shape = body as CallShape
        const i = r.marks.findIndex((m) => m.id === id)
        if (i >= 0) r.marks[i] = { ...shape, id: id!, ...(r.marks[i]!.by ? { by: r.marks[i]!.by } : {}) }
        else r.marks.push({ ...shape, id: id! })
      }
      return changed(n, r)
    }
    if (kind === 'lines') {
      r.lines.set(id!, (body as { text: string }).text)
      if (r.saved) return view(n, r)
      const d = new Date(r.started_at)
      const two = (v: number) => String(v).padStart(2, '0')
      r.saved = `${folder(n)}/calls/${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.md`
      return changed(n, r)
    }
    if (kind === 'feeds') {
      const feed = id as CallFeed
      if (method === 'DELETE') {
        r.feeds.delete(feed)
        if (feed === 'screen') r.pointers = r.pointers.filter((p) => p.on !== 'screen')
        return changed(n, r)
      }
      if (r.feeds.has(feed)) return view(n, r)
      r.feeds.add(feed)
      const eng = roster(n).find((c) => c.name === 'eng') ?? roster(n)[0]
      if (feed === 'screen' && eng) later(r, POINT_MS, () => (point(r, eng, 'screen', 0.5, 0.2, 'line 214'), changed(n, r)))
      return changed(n, r)
    }
    if (kind === 'frames') return { paths: [...r.feeds].map((f) => `/Users/you/Library/Application Support/ttyl/calls/${n}/${Date.now()}-${f}.jpg`) }
    throw new Error(`no such call route: ${parts.join('/')}`)
  }

  return { api }
}
