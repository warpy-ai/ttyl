// The live demo: a scripted copy of the app's one window (docs/DESIGN.md,
// "The one window"). Workspaces in the title bar, the Inbox column on the
// left, mate sessions tiled side by side with their tab strips, and the input
// bar along the bottom. It shows routing by @name, @all and ⌘N.
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import useMeasure from 'react-use-measure'
import { AiStatus } from '@/components/rare/ai-status.tsx'
import { AgentIcon } from '@/components/agents.tsx'
import { Glyph, tintVar } from '@/lib/glyphs.tsx'
import { cn } from '@/lib/utils.ts'
import { Chip, CREW, Kbd, MicIcon, Reply, StatusRing, statusWord, You, type Clippy, type Status } from './desk.tsx'
import { t, tx } from '@/i18n.ts'

// Two layouts: the full window, and a narrower one for phones that drops the
// Inbox column and shows two sessions, so the text stays readable.
const FULL = { w: 1040, h: 650, inbox: true, maxTiles: 3 }
const COMPACT = { w: 600, h: 640, inbox: false, maxTiles: 2 }
const TITLE_H = 46
const PAD = 10
const GAP = 8
const INBOX_W = 206
const BAR_H = 50
const BAR_ZONE = BAR_H + 26

// Which agent each mate in CREW runs on.
const AGENT = ['claude', 'codex', 'claude', 'gemini', 'claude']
const WORKSPACES = [
  { n: 1, name: 'ttyl', mates: [0, 1, 2, 3] },
  { n: 2, name: t('Workspace 2'), mates: [4] },
]

type Scene = {
  key: string
  prefix: string // typed, then turns into a chip
  chip: ReactNode
  text: string
  sentTo: string
  work: { state: string; label: string }
  reply: ReactNode
  done: string // the mate's note once it replied
  target: number[] // crew indexes that run
}

const SCENES: Scene[] = [
  {
    key: 'mention',
    prefix: '@research ',
    chip: <Chip slot={0} label="#1 research" />,
    text: t("what's new in Tauri 2.12?"),
    sentTo: '#1 research',
    work: { state: 'researching', label: t('reading 4 pages') },
    reply: (
      <>
        {t('Short version: faster cold starts and a proper tray API on macOS. Three details worth knowing:')}
        <ol className="mt-2 list-decimal pl-5">
          <li>
            {tx('{api} takes a template image.', { api: <code className="rounded bg-fill px-1 font-mono text-[12px]">TrayIconBuilder</code> })}
          </li>
          <li>{t('Window vibrancy moved into core.')}</li>
          <li>{t('The updater signs with minisign by default.')}</li>
        </ol>
      </>
    ),
    done: t('Tauri 2.12: faster cold starts'),
    target: [0],
  },
  {
    key: 'all',
    prefix: '@all ',
    chip: <Chip label="all" />,
    text: t('how is everyone doing?'),
    sentTo: t('all 5'),
    work: { state: 'thinking', label: '' },
    reply: null,
    done: '',
    target: [0, 1, 3],
  },
  {
    key: 'cmd',
    prefix: '',
    chip: <Chip slot={1} label="#2 code" />,
    text: t('run the tests again'),
    sentTo: '#2 code',
    work: { state: 'analyzing', label: t('running 212 tests') },
    reply: <>{t('All 212 tests pass. The flaky one behaved itself for once.')}</>,
    done: t('All 212 tests pass'),
    target: [1],
  },
]

const HUDDLE: { slot: number; n: number; name: string; text: ReactNode; at: number }[] = [
  { slot: 0, n: 1, name: 'research', text: t('Done. It was less dramatic than the error message suggested.'), at: 0 },
  { slot: 1, n: 2, name: 'code', text: t('Short version: it works now. Long version: a trailing comma, as is tradition.'), at: 700 },
  { slot: 2, n: 3, name: 'inbox', text: <i className="text-dim">{t('waiting on an approval…')}</i>, at: 0 },
  { slot: 3, n: 4, name: 'deploy', text: t("Two ways to read this. I went with the one that doesn't delete anything."), at: 1400 },
  { slot: 4, n: 5, name: 'notes', text: <i className="text-dim">{t('working…')}</i>, at: 0 },
]

const TYPE_MS = 42
const SCENE_MS = 9000

function timeline(scene: Scene) {
  const start = 700
  const prefixEnd = start + scene.prefix.length * TYPE_MS + (scene.prefix ? 0 : 500)
  const textEnd = prefixEnd + 250 + scene.text.length * TYPE_MS
  const sent = textEnd + 450
  const cleared = sent + 700
  const replied = sent + 2200
  return { start, prefixEnd, textEnd, sent, cleared, replied }
}

/** A mate icon in the title bar's workspace row. */
function MateIcon({ clippy, number, size, active, dim }: { clippy: Clippy; number: number; size: number; active?: boolean; dim?: boolean }) {
  const { slot, status, unread, name } = clippy
  return (
    <span
      role="img"
      aria-label={`#${number} ${name}, ${statusWord(status)}`}
      className={cn('relative grid shrink-0 place-items-center rounded-[10px] bg-[var(--solid)] shadow-[inset_0_0_0_1px_var(--edge)]', dim && 'opacity-70')}
      style={{ width: size, height: size }}
    >
      <Glyph slot={slot} size={Math.round(size * 0.52)} />
      {size > 28 && <span className="absolute bottom-px left-[3px] font-mono text-[8px] leading-none text-dim">{number}</span>}
      <StatusRing status={status} size={size + 6} />
      {active && <span className="pointer-events-none absolute -inset-[3px] rounded-[12px] ring-2 ring-[var(--ring)]/40" />}
      {status === 'waiting' && unread && (
        <span className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full" style={{ background: tintVar(slot) }} />
      )}
      {status === 'ask' && (
        <span className="absolute -top-1.5 -right-1.5 grid size-3.5 place-items-center rounded-full bg-ask text-[9px] font-bold text-black">?</span>
      )}
      {status === 'error' && (
        <span className="badge-error absolute -top-1.5 -right-1.5 grid size-3.5 place-items-center rounded-full bg-err text-[9px] font-bold text-white">!</span>
      )}
    </span>
  )
}

function TitleBar({ crew, focus, compact }: { crew: Clippy[]; focus: number | null; compact: boolean }) {
  return (
    <div className="flex items-center gap-3 px-3.5" style={{ height: TITLE_H }}>
      <span className="flex gap-1.5" aria-hidden>
        <span className="size-3 rounded-full bg-[#ff5f57]" />
        <span className="size-3 rounded-full bg-[#febc2e]" />
        <span className="size-3 rounded-full bg-[#28c840]" />
      </span>
      <div className="flex items-center gap-1 rounded-[14px] bg-fill p-1">
        {WORKSPACES.map((ws, wi) => {
          const current = wi === 0
          if (!current && compact)
            return (
              <span key={ws.n} className="px-2 font-mono text-[12px] text-dim">
                {ws.n}
              </span>
            )
          return (
            <div
              key={ws.n}
              className={cn('flex items-center gap-[7px] rounded-[11px] py-1 pr-1.5 pl-2.5', current && 'bg-[var(--solid)]/70 shadow-[inset_0_0_0_1px_var(--edge)]')}
            >
              <span className={cn('text-[12.5px] font-medium', current ? 'text-ink' : 'text-dim')}>{ws.name}</span>
              {ws.mates.map((i) => (
                <MateIcon key={i} clippy={crew[i]!} number={i + 1} size={current ? 30 : 22} dim={!current} active={i === focus} />
              ))}
            </div>
          )
        })}
      </div>
      <span className="ml-auto flex items-center gap-3 text-dim" aria-hidden>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M9 4v16" />
        </svg>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      </span>
    </div>
  )
}

// The Inbox column: Needs you, Working, Later, Settled (docs/DESIGN.md, "Inbox").
function group(c: Clippy): 'needs' | 'working' | 'settled' {
  if (c.status === 'ask' || c.status === 'error' || (c.status === 'waiting' && c.unread)) return 'needs'
  if (c.status === 'running' || c.status === 'stalled') return 'working'
  return 'settled'
}

const DOT: Record<Status, string> = {
  running: 'bg-[#3fb950]',
  waiting: 'bg-fill-strong',
  ask: 'bg-ask',
  stalled: 'bg-ask',
  error: 'bg-err',
}

function InboxColumn({ crew, height }: { crew: Clippy[]; height: number }) {
  const groups: { key: 'needs' | 'working' | 'later' | 'settled'; label: string }[] = [
    { key: 'needs', label: t('Needs you') },
    { key: 'working', label: t('Working') },
    { key: 'later', label: t('Later') },
    { key: 'settled', label: t('Settled') },
  ]
  const later = [{ slot: 5, n: 6, name: 'scout', note: t('Until tomorrow 09:00') }]
  return (
    <div className="absolute overflow-hidden rounded-2xl bg-[var(--solid)] px-3 py-3 shadow-[inset_0_0_0_1px_var(--edge)]" style={{ left: PAD, top: TITLE_H, width: INBOX_W, height }}>
      <LayoutGroup>
        {groups.map((g) => {
          const rows =
            g.key === 'later'
              ? later.map((l) => ({ key: l.name, slot: l.slot, n: l.n, name: l.name, note: l.note, dot: 'bg-fill-strong', ws: true, tint: '' }))
              : crew
                  .map((c, i) => ({ c, i }))
                  .filter(({ c }) => group(c) === g.key)
                  .map(({ c, i }) => ({ key: c.name, slot: c.slot, n: i + 1, name: c.name, note: c.note ?? '', dot: c.unread ? 'unread' : DOT[c.status], ws: i === 4, tint: tintVar(c.slot) }))
          return (
            <div key={g.key} className="mb-2.5">
              <div className="mb-1 font-mono text-[10.5px] font-medium tracking-wide text-dim uppercase">
                {g.label} {rows.length}
              </div>
              {rows.map((r) => (
                <motion.div
                  layout="position"
                  layoutId={`inbox-${r.key}`}
                  key={r.key}
                  transition={{ duration: 0.32, ease: [0.2, 0.8, 0.2, 1] }}
                  className="flex items-start gap-2 rounded-lg py-1"
                >
                  <Glyph slot={r.slot} size={14} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-semibold text-ink">
                      <span className="font-mono font-medium">#{r.n}</span> {r.name}
                      {r.ws && <span className="ml-1 font-mono text-[10px] font-normal text-dim">ws2</span>}
                    </div>
                    <div className="truncate text-[11.5px] text-dim">{r.note}</div>
                  </div>
                  <span
                    className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', r.dot !== 'unread' && r.dot)}
                    style={r.dot === 'unread' ? { background: r.tint } : undefined}
                  />
                </motion.div>
              ))}
            </div>
          )
        })}
      </LayoutGroup>
    </div>
  )
}

type Tab = { label: string; kind: 'stream' | 'term' | 'run' | 'nvim'; fresh?: boolean }

function TabIcon({ kind }: { kind: Tab['kind'] }) {
  if (kind === 'stream')
    return (
      <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden>
        <path d="M2 3h8M2 6h8M2 9h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  if (kind === 'run')
    return (
      <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden>
        <path d="M3 2v8l7-4z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    )
  if (kind === 'nvim') return <span className="font-mono text-[10px] font-bold">N</span>
  return <span className="font-mono text-[10px]">&gt;_</span>
}

/** A mate session: header, tab strip, then the Stream. */
function Session({
  clippy,
  number,
  statusText,
  tabs,
  pr,
  focused,
  children,
  footer,
}: {
  clippy: Clippy
  number: number
  statusText: string
  tabs: Tab[]
  pr?: string
  focused?: boolean
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div
      className={cn('flex h-full flex-col overflow-hidden rounded-2xl bg-[var(--solid)]', focused ? 'glass-shadow' : 'shadow-[inset_0_0_0_1px_var(--edge)]')}
    >
      <div className="flex h-9 items-center gap-1.5 px-3">
        <Glyph slot={clippy.slot} size={15} className="shrink-0" />
        <AgentIcon id={AGENT[clippy.slot] ?? 'claude'} className="size-3.5 shrink-0" />
        <span className="font-mono text-[12.5px] font-medium text-ink">#{number}</span>
        <span className="text-[12.5px] font-semibold text-ink">{clippy.name}</span>
        <span className="min-w-0 truncate text-[11.5px] text-dim">{statusText}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2.5 text-faint" aria-hidden>
          {pr && (
            <span className="flex items-center gap-1 rounded-full bg-fill px-1.5 py-px font-mono text-[10.5px] text-dim">
              <span className="size-1.5 rounded-full bg-[#3fb950]" />
              {pr}
            </span>
          )}
          <svg width="10" height="10" viewBox="0 0 12 12"><path d="M2 6h8" stroke="currentColor" strokeWidth="1.4" /></svg>
          <svg width="10" height="10" viewBox="0 0 12 12"><path d="M7 2h3v3M5 10H2V7" stroke="currentColor" strokeWidth="1.4" fill="none" /></svg>
          <svg width="10" height="10" viewBox="0 0 12 12"><path d="m3 3 6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.4" /></svg>
        </span>
      </div>
      <div className="flex h-7 items-center gap-1 border-b border-[var(--edge)] px-2 text-[11.5px]">
        <AnimatePresence initial={false}>
          {tabs.map((tab, i) => (
            <motion.span
              key={tab.label}
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              className={cn(
                'flex h-5.5 shrink-0 items-center gap-1 rounded-md px-1.5 whitespace-nowrap',
                i === 0 ? 'bg-fill font-medium text-ink' : 'text-dim',
                tab.kind !== 'stream' && 'font-mono text-[11px]',
              )}
            >
              <TabIcon kind={tab.kind} />
              {tab.label}
              {tab.fresh && <span className="size-1.5 rounded-full" style={{ background: 'var(--tint-1)' }} />}
            </motion.span>
          ))}
        </AnimatePresence>
        <span className="px-1 text-faint">+</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-3.5 pt-3 pb-3 text-[13.5px] leading-5">{children}</div>
      {footer}
    </div>
  )
}

function Approval() {
  return (
    <div className="m-2.5 rounded-xl bg-fill p-3 text-[12.5px]">
      <div className="flex items-center gap-2 font-semibold text-ink">
        <span className="grid size-4 shrink-0 place-items-center rounded-full bg-ask text-[10px] font-bold text-black">?</span>
        {t('inbox wants to run a command')}
      </div>
      <div className="mt-1.5 truncate pl-6 font-mono text-[12px] text-ink">Bash git push origin feat/receipts</div>
      <div className="mt-2.5 flex items-center justify-between pl-6">
        <span className="rounded-md bg-fill px-2 py-1 text-ink">
          {t('Deny')} <span className="font-mono text-[10px] text-dim">⌘⌫</span>
        </span>
        <span className="rounded-md bg-cta px-2 py-1 text-cta-text">
          {t('Allow')} <span className="font-mono text-[10px] opacity-60">⌘⏎</span>
        </span>
      </div>
    </div>
  )
}

/** The input bar along the bottom of the window. */
function WindowBar({
  needYou,
  chips,
  text,
  typing,
  running,
  agent,
  target,
  compact,
}: {
  target?: string
  needYou: number
  chips: ReactNode
  text?: ReactNode
  typing: boolean
  running: boolean
  agent: string
  compact: boolean
}) {
  return (
    <div className="glass glass-shadow flex h-[50px] w-full items-center gap-2 rounded-[14px] px-2.5">
      {needYou > 0 && (
        <span
          className="flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11.5px] whitespace-nowrap"
          style={{ color: 'var(--tint-3)', borderColor: 'color-mix(in srgb, var(--tint-3) 55%, transparent)' }}
        >
          {tx('{n} need you', { n: String(needYou) })}
          {!compact && <span className="font-mono text-[10px] opacity-75">⌘0</span>}
        </span>
      )}
      {chips}
      <div className="min-w-0 flex-1 truncate text-[14px]">
        {text ? <span className="text-ink">{text}</span> : <span className="text-dim">{target ? tx('Message {mate}…', { mate: target }) : t('Ask a new mate anything…  (@ to pick one)')}</span>}
        {typing && <span className="caret ml-px inline-block h-4 w-px translate-y-0.5 bg-ink" />}
      </div>
      {running && (
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-fill" aria-hidden>
          <span className="size-2.5 rounded-[2px] bg-ink" />
        </span>
      )}
      {!compact && (
        <>
          <span className="flex shrink-0 items-center gap-1 font-mono text-[11.5px] text-dim">
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
              <circle cx="8" cy="8" r="6" fill="none" stroke="var(--fill-strong)" strokeWidth="2" />
              <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="27 38" transform="rotate(-90 8 8)" />
            </svg>
            72%
          </span>
          <span className="flex h-6 shrink-0 items-center gap-1 rounded-md bg-fill px-1.5 font-mono text-[11px] text-dim">
            <AgentIcon id={agent} className="size-3" />
            {agent === 'codex' ? 'Codex' : 'Claude'}
          </span>
        </>
      )}
      <MicIcon />
    </div>
  )
}

export function LiveDesktop() {
  const reduced = useReducedMotion()
  const [ref, bounds] = useMeasure()
  const [scene, setScene] = useState(0)
  const [clock, setClock] = useState(0)
  const visible = useRef(true)
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = host.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => (visible.current = !!e?.isIntersecting))
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (reduced) {
      setClock(SCENE_MS - 1)
      return
    }
    let last = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const dt = now - last
      last = now
      if (visible.current && !document.hidden) {
        setClock((v) => {
          if (v + dt >= SCENE_MS) {
            setScene((s) => (s + 1) % SCENES.length)
            return 0
          }
          return v + dt
        })
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [reduced])

  const L = bounds.width && bounds.width < 640 ? COMPACT : FULL
  const compact = !L.inbox
  const W = L.w
  const H = L.h
  const s = SCENES[scene]!
  const tl = timeline(s)
  const scale = bounds.width ? bounds.width / W : 1

  // input bar state
  let chips: ReactNode = undefined
  let text: ReactNode = undefined
  let pressed = false
  if (clock >= tl.start && clock < tl.sent) {
    if (!s.prefix) {
      pressed = clock < tl.prefixEnd
      if (clock >= tl.start + 250) chips = s.chip
    } else if (clock < tl.prefixEnd) {
      text = s.prefix.slice(0, Math.floor((clock - tl.start) / TYPE_MS))
    } else chips = s.chip
    if (clock >= tl.prefixEnd + 250) text = s.text.slice(0, Math.floor((clock - tl.prefixEnd - 250) / TYPE_MS))
  } else if (clock >= tl.sent && clock < tl.cleared) {
    text = <span className="text-dim">→ {s.sentTo}</span>
  }
  const typing = clock >= tl.start && clock < tl.sent
  const sent = clock >= tl.sent
  const replied = clock >= tl.replied

  // statuses follow the scene
  const crew: Clippy[] = CREW.map((c, i) => {
    let status: Status = c.status
    let note = c.note
    if (sent && s.target.includes(i)) {
      status = replied && s.key !== 'all' ? 'waiting' : 'running'
      if (status === 'running' && s.work.label) note = s.work.label
      if (status === 'waiting' && s.done) note = s.done
    }
    if (s.key === 'all' && sent && i === 0 && clock >= tl.sent + 900) status = 'waiting'
    if (s.key === 'all' && sent && i === 1 && clock >= tl.sent + 1600) status = 'waiting'
    if (s.key === 'all' && sent && i === 3 && clock >= tl.sent + 2300) status = 'waiting'
    // research's last reply has been read once the scene moves on
    const unread = i === 0 ? s.key === 'mention' ? replied : sent && s.key === 'all' : c.unread || (status === 'waiting' && sent)
    return { ...c, status, note, unread: status === 'waiting' && !!unread }
  })
  const focusIdx = s.target[0]!
  const focus = crew[focusIdx]!
  const needYou = crew.filter((c) => c.status === 'ask' || c.status === 'error').length
  const barChip = chips ?? (s.key === 'all' || !sent ? undefined : <Chip slot={focus.slot} label={`#${focusIdx + 1} ${focus.name}`} />)

  // ⌘2 brings code's session in as a third tile; the others slide over.
  const showCode = s.key === 'cmd' && clock >= tl.start + 250
  let tiles = showCode ? ['research', 'code', 'inbox'] : ['research', 'inbox']
  if (tiles.length > L.maxTiles) tiles = tiles.filter((k) => k !== 'research')
  const tilesX = PAD + (L.inbox ? INBOX_W + GAP : 0)
  const tilesW = W - tilesX - PAD
  const tileH = H - TITLE_H - BAR_ZONE
  const barW = Math.min(560, W - 2 * PAD)
  const barX = (W - barW) / 2
  const codeRunning = s.key === 'cmd' && sent && !replied

  const stream = (k: string) => {
    if (k === 'inbox')
      return (
        <Session clippy={crew[2]!} number={3} statusText={`${t('ask')} · ${t('needs approval')}`} tabs={[{ label: 'Stream', kind: 'stream' }]} footer={<Approval />}>
          <You>{t('push the receipts branch so I can open a PR')}</You>
          <Reply>{t('Rebased on main, tests pass. Pushing now.')}</Reply>
        </Session>
      )
    const idx = k === 'code' ? 1 : 0
    const live = s.target[0] === idx && s.key !== 'all'
    const c = crew[idx]!
    const tabs: Tab[] =
      k === 'code'
        ? [
            { label: 'Stream', kind: 'stream' },
            ...(sent ? [{ label: 'bun test', kind: 'run' as const, fresh: true }] : []),
            { label: 'refs.ts', kind: 'nvim' as const },
          ]
        : [
            { label: 'Stream', kind: 'stream' },
            { label: 'Terminal', kind: 'term' },
          ]
    return (
      <Session
        clippy={c}
        number={idx + 1}
        statusText={live && sent && !replied ? `${t('running')} · ${s.work.label}` : statusWord(c.status)}
        tabs={tabs}
        pr={k === 'code' ? '#76' : '#82'}
        focused={live && sent}
      >
        {k === 'code' && (
          <>
            <You>{t('fix the date parser')}</You>
            <Reply>{t('Fixed: it assumed every month has 31 days, which is optimistic.')}</Reply>
          </>
        )}
        {k === 'research' && !live && (
          <>
            <You>{t("what's new in Tauri 2.12?")}</You>
            <Reply>{t('Short version: faster cold starts and a proper tray API on macOS.')}</Reply>
          </>
        )}
        {live && (
          <AnimatePresence>
            {sent && (
              <motion.div key="you" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col">
                <You>{s.text}</You>
              </motion.div>
            )}
            {sent && !replied && (
              <motion.div key="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <AiStatus state={s.work.state} detail={s.work.label} timer={false} className="text-[13px]" />
              </motion.div>
            )}
            {replied && (
              <motion.div key="reply" initial={{ opacity: 0, y: 6, filter: 'blur(4px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}>
                <Reply>{s.reply}</Reply>
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </Session>
    )
  }

  return (
    <div ref={host} className="relative">
      <div
        ref={ref}
        className="relative w-full overflow-hidden rounded-[18px] shadow-[0_40px_120px_-40px_rgba(0,0,0,0.6)] ring-1 ring-edge"
        style={{ height: H * scale }}
        aria-label={t('A demo of the ttyl window: workspaces in the title bar, the Inbox on the left, mate sessions side by side with their tabs, and one input bar along the bottom')}
        role="img"
      >
        <div className="app-ink absolute top-0 left-0 origin-top-left" style={{ width: W, height: H, transform: `scale(${scale})` }}>
          <TitleBar crew={crew} focus={sent && s.key !== 'all' ? focusIdx : null} compact={compact} />

          {L.inbox && <InboxColumn crew={crew} height={tileH} />}

          {/* sessions tile side by side and slide over when one opens */}
          {tiles.map((k, i) => {
            const n = tiles.length
            const w = (tilesW - GAP * (n - 1)) / n
            const x = tilesX + i * (w + GAP)
            return (
              <motion.div
                key={k}
                initial={{ opacity: 0, scale: 0.92, left: x, width: w }}
                animate={{ opacity: 1, scale: 1, left: x, width: w }}
                transition={{ duration: 0.38, ease: [0.05, 0.9, 0.1, 1.05] }}
                className="absolute"
                style={{ top: TITLE_H, height: tileH }}
              >
                {stream(k)}
              </motion.div>
            )
          })}

          {/* the @all huddle: one panel above the bar for everyone's answer */}
          <AnimatePresence>
            {s.key === 'all' && sent && (
              <motion.div
                key="huddle"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                transition={{ duration: 0.26 }}
                className="glass-shadow absolute rounded-2xl bg-[var(--solid)] p-4 text-[13.5px] leading-5"
                style={{ bottom: BAR_ZONE + 4, left: (W - Math.min(460, W - 40)) / 2, width: Math.min(460, W - 40) }}
              >
                <div className="text-dim">{t('You to 5 mates: how is everyone doing?')}</div>
                <div className="mt-3 flex flex-col gap-3">
                  {HUDDLE.map((h) => {
                    const done = h.at > 0 && clock >= tl.sent + 900 + h.at
                    return (
                      <div key={h.slot} className="flex gap-2.5">
                        <Glyph slot={h.slot} size={17} className="mt-0.5 shrink-0" />
                        <div>
                          <div className="text-[12.5px] font-semibold text-ink">
                            <span className="font-mono">#{h.n}</span> {h.name}
                          </div>
                          <div className="text-ink">{done || h.at === 0 ? h.text : <i className="text-dim">{t('thinking…')}</i>}</div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* input bar along the bottom */}
          <div className="absolute" style={{ left: barX, width: barW, bottom: (BAR_ZONE - BAR_H) / 2 }}>
            <AnimatePresence>
              {pressed && (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="absolute -top-9 left-1/2 flex -translate-x-1/2 gap-1"
                >
                  <Kbd>⌘</Kbd>
                  <Kbd>2</Kbd>
                </motion.div>
              )}
            </AnimatePresence>
            <WindowBar
              needYou={needYou}
              chips={barChip}
              text={text || undefined}
              typing={typing}
              running={codeRunning || (s.key === 'mention' && sent && !replied)}
              agent={AGENT[focus.slot] ?? 'claude'}
              target={sent && s.key !== 'all' && !text ? `#${focusIdx + 1} ${focus.name}` : undefined}
              compact={compact}
            />
          </div>
        </div>
      </div>
      <div className="mt-3 flex justify-center gap-1.5" aria-hidden>
        {SCENES.map((x, i) => (
          <button
            key={x.key}
            type="button"
            tabIndex={-1}
            onClick={() => {
              setScene(i)
              setClock(0)
            }}
            className={`h-1 cursor-pointer rounded-full transition-all ${i === scene ? 'w-6 bg-ink' : 'w-2 bg-fill-strong'}`}
          />
        ))}
      </div>
    </div>
  )
}
