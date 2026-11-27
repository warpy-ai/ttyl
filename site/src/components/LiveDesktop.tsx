// The hero demo: a scripted desktop that shows routing by @name, @all and ⌘N,
// in the app's layout: tiled boxes, the input bar, workspaces beside it.
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import useMeasure from 'react-use-measure'
import { AiStatus } from '@/components/rare/ai-status.tsx'
import { Glyph } from '@/lib/glyphs.tsx'
import { Box, Chip, CREW, DockIcon, InputBar, Kbd, Reply, statusWord, You, type Clippy, type Status } from './desk.tsx'
import { t, tx } from '@/i18n.ts'

const W = 1040
const H = 650
// The input bar sits centred at the bottom with the workspaces on its right;
// boxes tile the space above it (docs/DESIGN.md, "Tiling").
const BAR_W = 400
const BAR_X = (W - BAR_W) / 2
const GAP = 8
const TILE_X = 12
const TILE_W = W - 24
const TILE_Y = 36
const TILE_H = H - 24 - 52 - 16 - TILE_Y
const WORKSPACES = [
  { n: 1, mates: [0, 1, 2, 3] },
  { n: 2, mates: [4] },
]

type Scene = {
  key: string
  prefix: string // typed, then turns into a chip
  chip: ReactNode
  text: string
  sentTo: string
  work: { state: string; label: string }
  reply: ReactNode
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

export function LiveDesktop() {
  const reduced = useReducedMotion()
  const [ref, bounds] = useMeasure()
  const [scene, setScene] = useState(0)
  const [clock, setClock] = useState(0)
  const [hover, setHover] = useState<number | null>(null)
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

  // dock statuses follow the scene
  const crew: Clippy[] = CREW.map((c, i) => {
    let status: Status = c.status
    if (sent && s.target.includes(i)) status = replied && s.key !== 'all' ? 'waiting' : 'running'
    if (s.key === 'all' && sent && i === 0 && clock >= tl.sent + 900) status = 'waiting'
    if (s.key === 'all' && sent && i === 1 && clock >= tl.sent + 1600) status = 'waiting'
    if (s.key === 'all' && sent && i === 3 && clock >= tl.sent + 2300) status = 'waiting'
    return { ...c, status, unread: c.unread || (status === 'waiting' && sent) }
  })
  const focusIdx = s.target[0]!
  const focus = crew[focusIdx]!
  // ⌘2 opens code's box: it pops in as a third column and the others slide over.
  const tiles = s.key === 'cmd' && clock >= tl.start + 250 ? ['research', 'inbox', 'code'] : ['research', 'inbox']

  return (
    <div ref={host} className="relative">
      <div
        ref={ref}
        className="relative w-full overflow-hidden rounded-[18px] shadow-[0_40px_120px_-40px_rgba(0,0,0,0.6)] ring-1 ring-edge"
        style={{ height: H * scale }}
        aria-label={t('A demo of the ttyl desktop: mate boxes tiled side by side above one input bar, with the mates in workspaces beside it')}
        role="img"
      >
        <div className="wallpaper absolute top-0 left-0 origin-top-left" style={{ width: W, height: H, transform: `scale(${scale})` }}>
          {/* menu bar */}
          <div className="flex h-7 items-center justify-between bg-black/20 px-4 text-[12px] text-white/85 dark:bg-black/30">
            <span className="font-semibold">Finder</span>
            <span className="flex items-center gap-3">
              <span className="flex items-center gap-1">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
                  <path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4 4v-4H6a2 2 0 0 1-2-2z" />
                </svg>
                <span className="grid size-3.5 place-items-center rounded-full bg-ask text-[9px] font-bold text-black">1</span>
              </span>
              <span>Wed 10:46</span>
            </span>
          </div>

          {/* tiled boxes: they share the area above the bar and slide over when one opens */}
          {tiles.map((k, i) => {
            const n = tiles.length
            const w = (TILE_W - GAP * (n - 1)) / n
            return (
              <motion.div
                key={k}
                initial={{ opacity: 0, scale: 0.85, left: TILE_X + i * (w + GAP), width: w }}
                animate={{ opacity: 1, scale: 1, left: TILE_X + i * (w + GAP), width: w }}
                transition={{ duration: 0.38, ease: [0.05, 0.9, 0.1, 1.05] }}
                className="absolute"
                style={{ top: TILE_Y, height: TILE_H }}
              >
                {k === 'inbox' ? (
                  <Box
                    clippy={CREW[2]!}
                    number={3}
                    statusText={t('ask · needs approval')}
                    solid
                    className="h-full"
                    footer={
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
                    }
                  >
                    <You>{t('push the receipts branch so I can open a PR')}</You>
                    <Reply>{t('Rebased on main, tests pass. Pushing now.')}</Reply>
                  </Box>
                ) : k === 'research' && s.key !== 'mention' ? (
                  <Box clippy={crew[0]!} number={1} statusText={statusWord(crew[0]!.status)} solid className="h-full">
                    <You>{t("what's new in Tauri 2.12?")}</You>
                    <Reply>{t('Short version: faster cold starts and a proper tray API on macOS.')}</Reply>
                  </Box>
                ) : (
                  <Box
                    clippy={focus}
                    number={focusIdx + 1}
                    statusText={sent && !replied ? `${t('running')} · ${s.work.label}` : t('waiting')}
                    solid
                    className="h-full"
                  >
                    {s.key === 'cmd' && (
                      <>
                        <You>{t('fix the date parser')}</You>
                        <Reply>{t('Fixed: it assumed every month has 31 days, which is optimistic.')}</Reply>
                      </>
                    )}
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
                  </Box>
                )}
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
                className="glass-shadow absolute bottom-[92px] left-[300px] w-[440px] rounded-2xl border border-edge bg-[var(--solid)] p-4 text-[13.5px] leading-5"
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

          {/* workspaces beside the bar: three icons, then +N */}
          <div className="absolute bottom-6 flex items-center gap-1.5" style={{ left: BAR_X + BAR_W + 12 }}>
            {WORKSPACES.map((ws) => (
              <div key={ws.n} className="glass flex h-[52px] items-center gap-[7px] rounded-[14px] pr-1.5 pl-2">
                <span className="w-3 font-mono text-[12px] text-dim">{ws.n}</span>
                {ws.mates.slice(0, 3).map((i) => (
                  <DockIcon key={i} clippy={crew[i]!} number={i + 1} active={i === focusIdx && sent && s.key !== 'all'} onHover={(on) => setHover(on ? i : null)} />
                ))}
                {ws.mates.length > 3 && (
                  <span className="grid size-10 place-items-center rounded-xl bg-fill font-mono text-[11px] text-dim">+{ws.mates.length - 3}</span>
                )}
              </div>
            ))}
          </div>
          <AnimatePresence>
            {hover !== null && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="glass absolute right-3 bottom-[84px] rounded-lg px-2.5 py-1.5 text-[12px] leading-4"
              >
                <div className="text-ink">
                  <span className="font-mono">#{hover + 1}</span> {crew[hover]!.name} · {crew[hover]!.status}
                </div>
                <div className="text-dim">{crew[hover]!.note}</div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* input bar */}
          <div className="absolute bottom-6" style={{ left: BAR_X, width: BAR_W }}>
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
            <InputBar chips={chips} text={text || undefined} typing={typing} />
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
