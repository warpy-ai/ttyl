// A stand-in for clippyd that runs in the browser, so the design can be
// previewed without a Mac: `bun run dev`, then open the printed URL.

import type { Bridge } from './bridge.ts'
import type { Target } from './routing.ts'
import type { VoiceEvent, VoiceMode } from './voice.ts'
import type {
  ApprovalView,
  ClippyView,
  MessageView,
  SendMessage,
  Status,
  StreamEvent,
} from './types.ts'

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

export interface DemoWindows {
  open: Map<string, { expanded: boolean }>
  focused: string | null
  huddle: boolean
}

export const demoWindows = new Bus<DemoWindows>()
const windows: DemoWindows = { open: new Map(), focused: null, huddle: false }

let seq = 0
const id = (p: string) => `${p}_${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`
const now = () => Date.now()

function clippy(number: number, name: string | null, status: Status, note: string | null = null): ClippyView {
  return {
    id: `c_demo${number}`,
    number,
    name,
    profile: 'default',
    slot: number - 1,
    status,
    status_note: note,
    suggested_name: null,
    unread: 0,
    window: null,
    created_at: now() - number * 600_000,
    status_since: now() - 120_000,
  }
}

function msg(clippy_id: string, role: MessageView['role'], text: string, ago = 0, extra: Partial<MessageView> = {}): MessageView {
  return {
    id: id('m'),
    clippy_id,
    role,
    text,
    group: null,
    recipients: null,
    reply_to: null,
    file: null,
    created_at: now() - ago,
    ...extra,
  }
}

const WITTY = [
  'Done. It was less dramatic than the error message suggested.',
  "Short version: it works now. Long version: a trailing comma, as is tradition.",
  'Two ways to read this. I went with the one that doesn\'t delete anything; say so if you meant the other.',
  'Checked. Nothing on fire, one thing smouldering slightly: the CI cache is 9 GB.',
]

export function createDemoBridge(): Bridge {
  const events = new Bus<StreamEvent>()
  const targets = new Bus<Target[]>()
  const clippys = new Map<string, ClippyView>()
  const messages = new Map<string, MessageView[]>()
  const approvals = new Map<string, ApprovalView>()
  let witty = 0

  const seed: ClippyView[] = [
    clippy(1, 'research', 'waiting'),
    clippy(2, 'code', 'running', 'running 212 tests'),
    clippy(3, 'inbox', 'ask', 'needs approval'),
    clippy(4, null, 'stalled', 'quiet for 10 minutes'),
    clippy(5, 'deploy', 'error', 'session ended unexpectedly'),
  ]
  for (const c of seed) {
    clippys.set(c.id, c)
    messages.set(c.id, [])
  }
  clippys.get('c_demo1')!.unread = 1
  messages.get('c_demo1')!.push(
    msg('c_demo1', 'user', "what's new in Tauri 2.12?", 900_000),
    msg(
      'c_demo1',
      'clippy',
      'Short version: faster cold starts and a proper tray API on macOS. Three details worth knowing:\n\n1. `TrayIconBuilder` now takes a template image directly.\n2. Window vibrancy moved into core.\n3. The updater signs with minisign by default.',
      840_000,
    ),
  )
  messages.get('c_demo2')!.push(msg('c_demo2', 'user', 'run the test suite and fix what breaks', 300_000))
  messages.get('c_demo3')!.push(
    msg('c_demo3', 'user', 'push the receipts branch so I can open a PR', 200_000),
    msg('c_demo3', 'clippy', 'Rebased on main, tests pass. Pushing now.', 150_000),
  )
  approvals.set('a_demo1', {
    id: 'a_demo1',
    clippy_id: 'c_demo3',
    tool_name: 'Bash',
    description: 'Push the receipts branch so you can open a PR.',
    input_preview: 'git push origin feat/receipts',
    created_at: now() - 140_000,
  })
  messages.get('c_demo4')!.push(msg('c_demo4', 'user', 'summarise the 40 PDFs in ~/Downloads/papers', 1_400_000))
  messages.get('c_demo5')!.push(
    msg('c_demo5', 'user', 'deploy the staging build', 3_000_000),
    msg('c_demo5', 'system', 'The session ended unexpectedly.', 2_900_000),
  )

  const emitClippy = (c: ClippyView) => events.emit({ type: 'clippy', clippy: { ...c } })
  const setStatus = (c: ClippyView, status: Status, note: string | null) => {
    c.status = status
    c.status_note = note
    c.status_since = now()
    emitClippy(c)
  }
  const reply = (c: ClippyView, text: string, extra: Partial<MessageView> = {}) => {
    const m = msg(c.id, 'clippy', text, 0, extra)
    messages.get(c.id)!.push(m)
    c.unread += windows.open.has(c.id) ? 0 : 1
    events.emit({ type: 'message', message: m })
    setStatus(c, 'waiting', null)
  }

  function nextNumber(): number {
    const used = new Set([...clippys.values()].map((c) => c.number))
    let n = 1
    while (used.has(n)) n++
    return n
  }
  function nextSlot(): number {
    const used = new Set([...clippys.values()].map((c) => c.slot))
    let n = 0
    while (used.has(n)) n++
    return n
  }

  function create(name: string | null): ClippyView {
    if (clippys.size >= 9) throw new Error('9 clippys are open; close one first')
    const c = clippy(nextNumber(), name, 'running', 'starting')
    c.slot = nextSlot()
    c.id = id('c')
    c.created_at = now()
    clippys.set(c.id, c)
    messages.set(c.id, [])
    emitClippy(c)
    return c
  }

  function send(req: SendMessage) {
    let ids: string[] = []
    if (req.targets.all) ids = [...clippys.values()].sort((a, b) => a.number - b.number).map((c) => c.id)
    ids.push(...(req.targets.ids ?? []).filter((x) => !ids.includes(x)))
    const created: string[] = []
    if (!ids.length) {
      const c = create(req.new_name ?? null)
      created.push(c.id)
      ids = [c.id]
    }
    const group = ids.length > 1 ? id('g') : null
    const recipients = group
      ? ids.map((i) => clippys.get(i)!).map((c) => (c.name ? `#${c.number} ${c.name}` : `#${c.number}`)).join(', ')
      : null
    const deliveries = ids.map((cid, i) => {
      const c = clippys.get(cid)!
      const m = msg(cid, 'user', req.text, 0, { group, recipients })
      messages.get(cid)!.push(m)
      events.emit({ type: 'message', message: m })
      const blocked = () => [...approvals.values()].some((a) => a.clippy_id === cid)
      if (!blocked()) setStatus(c, 'running', null)
      const delay = 900 + i * 700 + Math.random() * 600
      setTimeout(() => !blocked() && setStatus(c, 'running', 'reading 4 files'), 400)
      setTimeout(() => {
        if (blocked()) return
        if (group && i % 3 === 2) {
          events.emit({ type: 'passed', clippy_id: cid, msg_id: m.id })
          setStatus(c, 'waiting', null)
          return
        }
        reply(c, WITTY[witty++ % WITTY.length]!, {
          reply_to: m.id,
        })
        if (!c.name && !c.suggested_name && created.includes(cid)) {
          c.suggested_name = 'invoices'
          emitClippy(c)
        }
      }, delay)
      return { clippy_id: cid, msg_id: m.id }
    })
    return { group, deliveries, created }
  }

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    await new Promise((r) => setTimeout(r, 30))
    const parts = path.split('?')[0]!.split('/').filter(Boolean)
    const [, res, rid, sub] = parts
    const fail = (m: string) => {
      throw new Error(m)
    }
    if (res === 'clippys' && !rid && method === 'GET')
      return [...clippys.values()].sort((a, b) => a.number - b.number) as T
    if (res === 'clippys' && !rid && method === 'POST')
      return create((body as { name?: string })?.name ?? null) as T
    if (res === 'clippys' && rid) {
      const c = clippys.get(rid) ?? fail('no open clippy')!
      if (sub === 'messages') return [...(messages.get(rid) ?? [])] as T
      if (sub === 'restart') {
        setStatus(c, 'running', 'starting')
        setTimeout(() => setStatus(c, 'waiting', null), 1200)
        return c as T
      }
      if (method === 'GET') return c as T
      if (method === 'DELETE') {
        clippys.delete(rid)
        events.emit({ type: 'clippy_closed', id: rid })
        return null as T
      }
      if (method === 'PATCH') {
        const p = body as { name?: string; read?: boolean; dismiss_suggestion?: boolean; window?: unknown }
        if (p.name !== undefined) {
          c.name = p.name ? p.name.toLowerCase() : null
          c.suggested_name = null
        }
        if (p.read) c.unread = 0
        if (p.dismiss_suggestion) c.suggested_name = null
        emitClippy(c)
        return c as T
      }
    }
    if (res === 'messages' && method === 'POST') return send(body as SendMessage) as T
    if (res === 'approvals' && !rid) return [...approvals.values()] as T
    if (res === 'approvals' && rid) {
      const a = approvals.get(rid) ?? fail('that approval is no longer pending')!
      approvals.delete(rid)
      const behavior = (body as { behavior: 'allow' | 'deny' }).behavior
      events.emit({ type: 'approval_resolved', id: rid, clippy_id: a.clippy_id, behavior })
      const c = clippys.get(a.clippy_id)!
      setStatus(c, 'running', behavior === 'allow' ? 'pushing' : null)
      setTimeout(
        () =>
          behavior === 'allow'
            ? reply(c, 'Pushed. The PR link is waiting for you on GitHub.')
            : reply(c, 'Okay, not pushing. What should I do instead?', {
                options: ['open a draft PR', 'keep it local', 'push to a fork'],
              }),
        1400,
      )
      return null as T
    }
    if (res === 'profiles') return [{ name: 'default', open: clippys.size, routines: 0, path: '~/Clippy/profiles/default' }] as T
    throw new Error(`demo: ${method} ${path} not handled`)
  }

  // Voice, simulated: a hold "hears" the next canned phrase; open mic hears
  // a short scripted scene, addressed and not.
  const voice = new Bus<VoiceEvent>()
  let voiceMode: VoiceMode = 'off'
  let held: ReturnType<typeof setInterval> | null = null
  let heardAt = 0
  let scene: ReturnType<typeof setTimeout>[] = []
  const phrases = ['research what changed in whisper.cpp this month', 'code run the linter too', 'remind me to call the bank']
  let phrase = 0
  const levels = (ms: number) => {
    const t = setInterval(() => voice.emit({ kind: 'level', level: 0.02 + Math.random() * 0.12 }), 60)
    setTimeout(() => clearInterval(t), ms)
    return t
  }
  const setVoice = (mode: VoiceMode) => {
    scene.forEach(clearTimeout)
    scene = []
    voiceMode = mode
    voice.emit({ kind: 'state', mode, live: mode === 'open_mic' })
    if (mode !== 'open_mic') return
    const script: [number, string][] = [
      [2500, 'did anyone feed the cat'],
      [6000, 'hey research, find the whisper large v3 turbo benchmarks'],
      [10000, 'and compare them with base'],
    ]
    for (const [at, text] of script) {
      scene.push(setTimeout(() => levels(1200), at - 1300))
      scene.push(setTimeout(() => voice.emit({ kind: 'final', text, mode: 'open_mic' }), at))
    }
  }

  const publish = () => demoWindows.emit({ ...windows, open: new Map(windows.open) })

  return {
    demo: true,
    api,
    onEvent: (cb) => events.on(cb),
    onConnection: (cb) => {
      setTimeout(() => cb(true), 0)
      return () => {}
    },
    setTarget: (t) => targets.emit(t),
    onTarget: (cb) => targets.on(cb),
    openBox: async (cid, opts) => {
      const prev = windows.open.get(cid)
      windows.open.set(cid, { expanded: opts?.expand ? !prev?.expanded : (prev?.expanded ?? false) })
      if (opts?.focus !== false) windows.focused = cid
      publish()
    },
    hideBox: async (cid) => {
      windows.open.delete(cid)
      if (windows.focused === cid) windows.focused = null
      publish()
    },
    toggleExpand: async (cid) => {
      const w = windows.open.get(cid)
      if (w) w.expanded = !w.expanded
      publish()
    },
    startDrag: () => {},
    showHuddle: async () => {
      windows.huddle = true
      publish()
    },
    hideHuddle: async () => {
      windows.huddle = false
      publish()
    },
    showBar: async () => {},
    hideBar: async () => {},
    focusBar: async () => {
      document.querySelector<HTMLTextAreaElement>('.bar textarea')?.focus()
    },
    setHitRegions: () => {},
    arrangeBoxes: async () => {},
    minimizeAll: async () => {
      windows.open.clear()
      windows.focused = null
      publish()
    },
    cycleBoxes: async () => {
      const ids = [...windows.open.keys()]
      if (!ids.length) return
      windows.focused = ids[(ids.indexOf(windows.focused ?? '') + 1) % ids.length]!
      publish()
    },
    openFile: async () => {},
    openTerminal: async () => {},
    onFocusChange: () => () => {},
    voiceSetMode: async (mode) => setVoice(mode),
    voicePtt: async (down) => {
      if (voiceMode === 'open_mic') return
      if (down && !held) {
        heardAt = now()
        voice.emit({ kind: 'state', mode: voiceMode, live: true })
        held = levels(60_000)
        const text = phrases[phrase++ % phrases.length]!
        const words = text.split(' ')
        let shown = 0
        const partials = setInterval(() => {
          if (!held) return clearInterval(partials)
          shown = Math.min(words.length, shown + 2)
          voice.emit({ kind: 'partial', text: words.slice(0, shown).join(' ') })
        }, 350)
      } else if (!down && held) {
        clearInterval(held)
        held = null
        voice.emit({ kind: 'state', mode: voiceMode, live: false })
        if (now() - heardAt < 300) return
        const text = phrases[(phrase - 1) % phrases.length]!
        setTimeout(() => voice.emit({ kind: 'final', text, mode: 'push_to_talk' }), 250)
      }
    },
    voiceState: async () => ({ mode: voiceMode, live: voiceMode === 'open_mic' || !!held }),
    onVoice: (cb) => voice.on(cb),
  }
}
