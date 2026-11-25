// The hero demo: a scripted desktop that shows routing by @name, @all and ⌘N.
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import useMeasure from 'react-use-measure'
import { AiStatus } from '@/components/rare/ai-status.tsx'
import { Glyph } from '@/lib/glyphs.tsx'
import { Box, Chip, CREW, DockIcon, InputBar, Kbd, Reply, You, type Clippy, type Status } from './desk.tsx'

const W = 1040
const H = 650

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
    text: "what's new in Tauri 2.12?",
    sentTo: '#1 research',
    work: { state: 'researching', label: 'reading 4 pages' },
    reply: (
      <>
        Short version: faster cold starts and a proper tray API on macOS. Three details worth knowing:
        <ol className="mt-2 list-decimal pl-5">
          <li>
            <code className="rounded bg-fill px-1 font-mono text-[12px]">TrayIconBuilder</code> takes a template image.
          </li>
          <li>Window vibrancy moved into core.</li>
          <li>The updater signs with minisign by default.</li>
        </ol>
      </>
    ),
    target: [0],
  },
  {
    key: 'all',
    prefix: '@all ',
    chip: <Chip label="all" />,
    text: 'how is everyone doing?',
    sentTo: 'all 5',
    work: { state: 'thinking', label: '' },
    reply: null,
    target: [0, 1, 3],
  },
  {
    key: 'cmd',
    prefix: '',
    chip: <Chip slot={1} label="#2 code" />,
    text: 'run the tests again',
    sentTo: '#2 code',
    work: { state: 'analyzing', label: 'running 212 tests' },
    reply: <>All 212 tests pass. The flaky one behaved itself for once.</>,
    target: [1],
  },
]

const HUDDLE: { slot: number; n: number; name: string; text: ReactNode; at: number }[] = [
  { slot: 0, n: 1, name: 'research', text: 'Done. It was less dramatic than the error message suggested.', at: 0 },
  { slot: 1, n: 2, name: 'code', text: 'Short version: it works now. Long version: a trailing comma, as is tradition.', at: 700 },
  { slot: 2, n: 3, name: 'inbox', text: <i className="text-dim">waiting on an approval…</i>, at: 0 },
  { slot: 3, n: 4, name: 'deploy', text: "Two ways to read this. I went with the one that doesn't delete anything.", at: 1400 },
  { slot: 4, n: 5, name: 'notes', text: <i className="text-dim">working…</i>, at: 0 },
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
  const [t, setT] = useState(0)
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
      setT(SCENE_MS - 1)
      return
    }
    let last = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const dt = now - last
      last = now
      if (visible.current && !document.hidden) {
        setT((v) => {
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
  if (t >= tl.start && t < tl.sent) {
    if (!s.prefix) {
      pressed = t < tl.prefixEnd
      if (t >= tl.start + 250) chips = s.chip
    } else if (t < tl.prefixEnd) {
      text = s.prefix.slice(0, Math.floor((t - tl.start) / TYPE_MS))
    } else chips = s.chip
    if (t >= tl.prefixEnd + 250) text = s.text.slice(0, Math.floor((t - tl.prefixEnd - 250) / TYPE_MS))
  } else if (t >= tl.sent && t < tl.cleared) {
    text = <span className="text-dim">→ {s.sentTo}</span>
  }
  const typing = t >= tl.start && t < tl.sent
  const sent = t >= tl.sent
  const replied = t >= tl.replied

  // dock statuses follow the scene
  const crew: Clippy[] = CREW.map((c, i) => {
    let status: Status = c.status
    if (sent && s.target.includes(i)) status = replied && s.key !== 'all' ? 'waiting' : 'running'
    if (s.key === 'all' && sent && i === 0 && t >= tl.sent + 900) status = 'waiting'
    if (s.key === 'all' && sent && i === 1 && t >= tl.sent + 1600) status = 'waiting'
    if (s.key === 'all' && sent && i === 3 && t >= tl.sent + 2300) status = 'waiting'
    return { ...c, status, unread: c.unread || (status === 'waiting' && sent) }
  })
  const focusIdx = s.target[0]!
  const focus = crew[focusIdx]!

  return (
    <div ref={host} className="relative">
      <div
        ref={ref}
        className="relative w-full overflow-hidden rounded-[18px] shadow-[0_40px_120px_-40px_rgba(0,0,0,0.6)] ring-1 ring-edge"
        style={{ height: H * scale }}
        aria-label="A demo of the Clippy desktop: a dock of clippys top-left, chat boxes and one input bar"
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

          {/* dock */}
          <div className="absolute top-10 left-4 grid grid-cols-3 gap-2">
            {crew.map((c, i) => (
              <DockIcon key={c.slot} clippy={c} number={i + 1} active={i === focusIdx && sent} onHover={(on) => setHover(on ? i : null)} />
            ))}
          </div>
          <AnimatePresence>
            {hover !== null && (
              <motion.div
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="glass absolute top-10 left-[156px] rounded-lg px-2.5 py-1.5 text-[12px] leading-4"
              >
                <div className="text-ink">
                  <span className="font-mono">#{hover + 1}</span> {crew[hover]!.name} · {crew[hover]!.status}
                </div>
                <div className="text-dim">{crew[hover]!.note}</div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* right box: an approval waiting */}
          <Box
            clippy={CREW[2]!}
            number={3}
            statusText="ask · needs approval"
            idle
            className="absolute top-[86px] right-6 h-[400px] w-[340px]"
            footer={
              <div className="m-2.5 rounded-xl bg-fill p-3 text-[12.5px]">
                <div className="flex items-center gap-2 font-semibold text-ink">
                  <span className="grid size-4 place-items-center rounded-full bg-ask text-[10px] font-bold text-black">?</span>
                  inbox wants to run a command
                </div>
                <div className="mt-1.5 pl-6 font-mono text-[12px] text-ink">Bash git push origin feat/receipts</div>
                <div className="mt-1 pl-6 text-dim">The clippy says: push the branch so you can open a PR.</div>
                <div className="mt-2.5 flex items-center justify-between pl-6">
                  <span className="rounded-md bg-fill px-2 py-1 text-ink">
                    Deny <span className="font-mono text-[10px] text-dim">⌘⌫</span>
                  </span>
                  <span className="rounded-md bg-cta px-2 py-1 text-cta-text">
                    Allow <span className="font-mono text-[10px] opacity-60">⌘⏎</span>
                  </span>
                </div>
              </div>
            }
          >
            <You>push the receipts branch so I can open a PR</You>
            <Reply>Rebased on main, tests pass. Pushing now.</Reply>
          </Box>

          {/* left: the scene's box or the huddle */}
          <AnimatePresence mode="wait">
            {s.key !== 'all' ? (
              <motion.div
                key={s.key}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.26, ease: [0.2, 0.8, 0.2, 1] }}
                className="absolute top-[70px] left-[250px] h-[420px] w-[420px]"
              >
                <Box
                  clippy={focus}
                  number={focusIdx + 1}
                  statusText={sent && !replied ? `running · ${s.work.label}` : 'waiting'}
                  className="h-full"
                >
                  {s.key === 'cmd' && (
                    <>
                      <You>fix the date parser</You>
                      <Reply>Fixed: it assumed every month has 31 days, which is optimistic.</Reply>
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
              </motion.div>
            ) : (
              <motion.div
                key="huddle"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: sent ? 1 : 0.0, y: sent ? 0 : 12 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.26 }}
                className="glass glass-shadow absolute top-[92px] left-[230px] w-[470px] rounded-2xl p-4 text-[13.5px] leading-5"
              >
                <div className="text-dim">You to 5 clippys: how is everyone doing?</div>
                <div className="mt-3 flex flex-col gap-3">
                  {HUDDLE.map((h) => {
                    const done = h.at > 0 && t >= tl.sent + 900 + h.at
                    return (
                      <div key={h.slot} className="flex gap-2.5">
                        <Glyph slot={h.slot} size={17} className="mt-0.5 shrink-0" />
                        <div>
                          <div className="text-[12.5px] font-semibold text-ink">
                            <span className="font-mono">#{h.n}</span> {h.name}
                          </div>
                          <div className="text-ink">{done || h.at === 0 ? h.text : <i className="text-dim">thinking…</i>}</div>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="mt-3 text-[12px] text-dim">
                  {HUDDLE.filter((h) => h.at > 0 && t >= tl.sent + 900 + h.at).length} replied
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* input bar */}
          <div className="absolute bottom-6 left-1/2 w-[600px] -translate-x-1/2">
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
              setT(0)
            }}
            className={`h-1 cursor-pointer rounded-full transition-all ${i === scene ? 'w-6 bg-ink' : 'w-2 bg-fill-strong'}`}
          />
        ))}
      </div>
    </div>
  )
}
