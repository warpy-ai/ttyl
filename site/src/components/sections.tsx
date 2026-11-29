import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import MatrixOrb from '@/components/rare/matrix-orb.tsx'
import { Glyph, GLYPH_NAMES } from '@/lib/glyphs.tsx'
import { cn } from '@/lib/utils.ts'
import { Chip, CREW, DockIcon, InputBar, Kbd, statusWord, type Status } from './desk.tsx'
import { t, tx } from '@/i18n.ts'

export function Section({
  id,
  index,
  eyebrow,
  title,
  lede,
  children,
  className,
}: {
  id?: string
  index?: string
  eyebrow?: string
  title: ReactNode
  lede?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <section id={id} className={cn('mx-auto w-full max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6 md:py-28', className)}>
      <div className="grid gap-6 border-t border-line pt-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] md:gap-10">
        <div className="flex items-start justify-between gap-4 md:flex-col md:justify-start">
          {eyebrow && (
            <div className="font-mono text-[12px] tracking-wide text-dim uppercase">
              {index && <span className="text-faint">({index}) </span>}
              {eyebrow}
            </div>
          )}
          {index && (
            <div aria-hidden className="font-display outline-num text-[64px] leading-[0.8] font-bold tracking-[-0.05em] md:mt-4 md:text-[120px]">
              {index}
            </div>
          )}
        </div>
        <div>
          <h2 className="font-display text-[36px] leading-[1.02] font-semibold tracking-[-0.04em] text-balance sm:text-[52px]">{title}</h2>
          {lede && <p className="mt-5 max-w-2xl text-[17px] leading-7 text-pretty text-dim">{lede}</p>}
        </div>
      </div>
      {children && <div className="mt-10 md:mt-16">{children}</div>}
    </section>
  )
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('rounded-2xl border border-line bg-bg-2 p-5 sm:p-6', className)}>{children}</div>
}

/* ── Status at a glance ─────────────────────────────────────────────── */

const STATUS_COPY: Record<Status, { what: string; shape: string }> = {
  running: { what: t('Working. The icon’s border fills and empties.'), shape: t('filling border') },
  waiting: { what: t('Done and idle. A dot in its tint means unread replies.'), shape: t('dot') },
  ask: { what: t('Needs you: an approval or a question. The only thing that pulses.'), shape: t('amber ring and “?”') },
  stalled: { what: t('No output for a while. Worth a look, not an alarm.'), shape: t('dashed ring') },
  error: { what: t('Something failed. One shake when it happens, then quiet.'), shape: t('red “!”') },
}

export function StatusKit() {
  const [pick, setPick] = useState(2)
  const c = CREW[pick]!
  return (
    <div className="grid gap-4 md:grid-cols-[1.1fr_1fr]">
      <Panel className="wallpaper relative min-h-[260px] overflow-hidden">
        <div className="grid w-max grid-cols-3 gap-2">
          {CREW.map((x, i) => (
            <DockIcon key={x.slot} clippy={x} number={i + 1} active={i === pick} onClick={() => setPick(i)} onHover={(on) => on && setPick(i)} />
          ))}
        </div>
        <AnimatePresence mode="wait">
          <motion.div
            key={pick}
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="glass mt-4 w-max max-w-full rounded-lg px-3 py-2 text-[13px] leading-5"
          >
            <div className="text-ink">
              <span className="font-mono">#{pick + 1}</span> {c.name} · {statusWord(c.status)} · 2 min
            </div>
            <div className="text-dim">{c.note}</div>
          </motion.div>
        </AnimatePresence>
        <p className="absolute right-5 bottom-4 left-5 text-[12px] text-white/70">{t('Hover or tap an icon. They sit in the window\'s title bar.')}</p>
      </Panel>
      <div className="flex flex-col divide-y divide-line rounded-2xl border border-line">
        {(Object.keys(STATUS_COPY) as Status[]).map((s, i) => (
          <button
            key={s}
            type="button"
            onClick={() => setPick(i)}
            className={cn('flex cursor-pointer items-start gap-3 px-4 py-3.5 text-left transition-colors', i === pick ? 'bg-fill' : 'hover:bg-fill/60')}
          >
            <span className="mt-0.5 w-20 shrink-0 font-mono text-[12.5px] text-ink">{statusWord(s)}</span>
            <span className="text-[14px] leading-5 text-dim">
              {STATUS_COPY[s].what} <span className="text-faint">({STATUS_COPY[s].shape})</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

/* ── Addressing ─────────────────────────────────────────────────────── */

const ROUTES: { key: string; label: string; chips: ReactNode; text: ReactNode; result: ReactNode; note: string }[] = [
  {
    key: 'at',
    label: '@name',
    chips: <Chip slot={0} label="#1 research" />,
    text: t('compare Tauri and Electron for a menu bar app'),
    result: t('Goes to research, and the bar stays on research for what you type next.'),
    note: t('Works mid-sentence too: “hi @research, any news?”. Type @ and pick from the list.'),
  },
  {
    key: 'lead',
    label: t('Leading name'),
    chips: <Chip slot={1} label="#2 code" />,
    text: (
      <>
        {tx('{code}, the build is red again', {
          code: <span className="underline decoration-[var(--tint-2)] decoration-2 underline-offset-4">code</span>,
        })}
      </>
    ),
    result: t('Starts with a mate’s name and a comma, so it goes to code.'),
    note: t('The name gets a tinted underline before you send, so you see the route.'),
  },
  {
    key: 'cmd',
    label: '⌘1–9',
    chips: <Chip slot={2} label="#3 inbox" />,
    text: t('anything from the landlord?'),
    result: t('⌘3 switches to inbox from any ttyl window and stays until you change it.'),
    note: t('⌘-click mate icons to build a group. ⌘0 targets everyone.'),
  },
  {
    key: 'all',
    label: '@all',
    chips: <Chip label="all" />,
    text: t('stand-up: one line each'),
    result: t('One huddle panel, one notification: “4 mates replied”.'),
    note: t('Replies stack in arrival order. Nobody floods your screen.'),
  },
  {
    key: 'new',
    label: t('Nothing'),
    chips: <Chip label={t('new')} className="text-dim" />,
    text: t('find me a cheap flight to Lisbon in March'),
    result: t('Starts a fresh mate, which suggests its own name once.'),
    note: t('“I’ll go by travel, unless you have a better one.”'),
  },
]

export function Addressing() {
  const [i, setI] = useState(0)
  const r = ROUTES[i]!
  return (
    <div>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label={t('Ways to address a mate')}>
        {ROUTES.map((x, n) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            aria-selected={n === i}
            onClick={() => setI(n)}
            className={cn(
              'h-9 cursor-pointer rounded-full px-4 text-[14px] transition-colors',
              n === i ? 'bg-cta text-cta-text' : 'bg-fill text-dim hover:text-ink',
            )}
          >
            {x.label}
          </button>
        ))}
      </div>
      <Panel className="wallpaper mt-5 overflow-hidden px-4 py-10 sm:px-10 sm:py-14">
        <AnimatePresence mode="wait">
          <motion.div
            key={r.key}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
            className="mx-auto max-w-[640px]"
          >
            <InputBar chips={r.chips} text={r.text} typing />
            <div className="mt-5 text-center text-[15px] text-white">{r.result}</div>
            <div className="mt-1 text-center text-[13px] text-white/65">{r.note}</div>
          </motion.div>
        </AnimatePresence>
      </Panel>
    </div>
  )
}

function useDark() {
  const [dark, setDark] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)')
    const on = () => setDark(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return dark
}

/* ── Voice ──────────────────────────────────────────────────────────── */

const SAID = t('research check my PRs')

export function Voice() {
  const dark = useDark()
  const [state, setState] = useState<'idle' | 'listening' | 'thinking'>('idle')
  const [words, setWords] = useState(0)
  const [routed, setRouted] = useState(false)
  const all = SAID.split(' ')

  useEffect(() => {
    if (state !== 'listening') return
    setWords(0)
    setRouted(false)
    const id = setInterval(() => setWords((w) => Math.min(all.length, w + 1)), 320)
    return () => clearInterval(id)
  }, [state, all.length])

  const release = () => {
    if (state !== 'listening') return
    setWords(all.length)
    setState('thinking')
    setTimeout(() => {
      setRouted(true)
      setState('idle')
    }, 900)
  }

  return (
    <div className="grid gap-4 md:grid-cols-[1fr_1.1fr]">
      <Panel className="flex flex-col items-center justify-center gap-5 py-10">
        <MatrixOrb
          state={state}
          size={170}
          color={dark ? '#6CB4FF' : '#1F6FD1'}
          labels={{ idle: routed ? t('Sent') : t('Mic off'), listening: t('Listening'), thinking: t('Transcribing on this Mac') }}
        />
        <button
          type="button"
          onPointerDown={() => setState('listening')}
          onPointerUp={release}
          onPointerLeave={release}
          onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && setState('listening')}
          onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && release()}
          className={cn(
            'h-11 cursor-pointer touch-none rounded-full px-5 text-[14px] font-medium transition-colors select-none',
            state === 'listening' ? 'bg-err text-white' : 'bg-cta text-cta-text',
          )}
        >
          {state === 'listening' ? t('Release to send') : t('Hold to talk')}
        </button>
        <div className="flex items-center gap-1.5 text-[12px] text-faint">
          {tx('or hold {keys} in the app', {
            keys: (
              <>
                <Kbd>⌃</Kbd>
                <Kbd>⌥</Kbd>
                <Kbd>{t('Space')}</Kbd>
              </>
            ),
          })}
        </div>
      </Panel>
      <div className="flex flex-col gap-4">
        <Panel>
          <InputBar
            chips={routed || words >= 1 ? <Chip slot={0} label="#1 research" /> : undefined}
            text={
              routed ? (
                <span className="text-dim">→ #1 research</span>
              ) : words ? (
                <span className={state === 'listening' ? 'text-dim' : ''}>{all.slice(words >= 1 ? 1 : 0, words).join(' ')}</span>
              ) : undefined
            }
            placeholder={t('Hold the button and listen…')}
            live={state === 'listening'}
          />
          <p className="mt-4 text-[14px] leading-6 text-dim">
            {tx('Words appear as Whisper hears them, then the route is applied. A leading name needs no comma out loud, and “everyone” means {all}.', {
              all: <span className="font-mono text-ink">@all</span>,
            })}
          </p>
        </Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <Panel>
            <div className="text-[15px] font-semibold">{t('Local speech')}</div>
            <p className="mt-1.5 text-[14px] leading-6 text-dim">
              {t('Whisper runs on your Mac. Push-to-talk, or open mic that ignores chatter until you say a mate’s name.')}
            </p>
          </Panel>
          <Panel>
            <div className="text-[15px] font-semibold">{t('They talk back')}</div>
            <p className="mt-1.5 text-[14px] leading-6 text-dim">
              {t('Replies to what you said out loud are read aloud, each mate in its own Mac voice. Talk over one to stop it.')}
            </p>
          </Panel>
        </div>
      </div>
    </div>
  )
}

/* ── Approval ───────────────────────────────────────────────────────── */

export function Approval() {
  const [answer, setAnswer] = useState<'allow' | 'deny' | null>(null)
  useEffect(() => {
    if (answer) {
      const id = setTimeout(() => setAnswer(null), 2600)
      return () => clearTimeout(id)
    }
  }, [answer])
  return (
    <Panel className="wallpaper flex min-h-[320px] items-center justify-center p-4 sm:p-10">
      <div className="glass glass-shadow w-full max-w-[480px] rounded-2xl p-4 text-[14px]">
        <AnimatePresence mode="wait" initial={false}>
          {answer ? (
            <motion.div
              key="done"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="py-8 text-center text-ink"
            >
              {answer === 'allow' ? (
                <>{t('Pushed. PR link is in the box.')}</>
              ) : (
                <span className="text-dim">{t('Denied. The input bar now says “Tell inbox what to do instead…”')}</span>
              )}
            </motion.div>
          ) : (
            <motion.div key="card" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <div className="flex items-center gap-2 font-semibold text-ink">
                <span className="grid size-5 place-items-center rounded-full bg-ask text-[11px] font-bold text-black">?</span>
                {t('inbox wants to run a command')}
              </div>
              <div className="mt-2 pl-7 font-mono text-[13px] text-ink">
                <span className="text-dim">Bash</span> git push origin feat/receipts
              </div>
              <div className="mt-1 pl-7 text-[13px] text-dim">{t('The mate says: push the branch so you can open a PR.')}</div>
              <div className="mt-4 flex items-center justify-between pl-7">
                <button type="button" onClick={() => setAnswer('deny')} className="cursor-pointer rounded-lg bg-fill px-3 py-1.5 text-ink hover:bg-fill-strong">
                  {t('Deny')} <span className="font-mono text-[11px] text-dim">⌘⌫</span>
                </button>
                <button type="button" onClick={() => setAnswer('allow')} className="cursor-pointer rounded-lg bg-cta px-3 py-1.5 text-cta-text">
                  {t('Allow')} <span className="font-mono text-[11px] opacity-60">⌘⏎</span>
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Panel>
  )
}

/* ── Personality ────────────────────────────────────────────────────── */

const SPICE: { name: string; tests: string; opinion: string }[] = [
  { name: t('Plain'), tests: t('All 212 tests pass.'), opinion: t('Tauri. Smaller binaries and the backend is already Rust.') },
  {
    name: t('Warm'),
    tests: t('All 212 tests pass. Nice, that took a while.'),
    opinion: t('I’d go with Tauri: smaller, and it fits the Rust you already have.'),
  },
  {
    name: t('Witty'),
    tests: t('All 212 tests pass. The flaky one behaved itself for once.'),
    opinion: t('Tauri. Smaller, Rust like the rest of the stack, and you won’t miss Electron’s RAM habit.'),
  },
  {
    name: t('Unhinged-lite'),
    tests: t('All 212 pass, including test_final_v2_REAL, which I respect as a cry for help.'),
    opinion: t('Tauri, obviously. Shipping a whole browser to draw nine icons is a choice, and not a good one.'),
  },
]

export function Spice() {
  const [level, setLevel] = useState(2)
  const s = SPICE[level]!
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_1.3fr]">
      <Panel>
        <label htmlFor="spice" className="flex items-baseline justify-between">
          <span className="text-[15px] font-semibold">{t('Spice level')}</span>
          <span className="font-mono text-[13px] text-dim">
            {level} · {s.name}
          </span>
        </label>
        <input
          id="spice"
          type="range"
          min={0}
          max={3}
          step={1}
          value={level}
          onChange={(e) => setLevel(Number(e.target.value))}
          className="mt-5 w-full accent-[var(--tint-3)]"
        />
        <div className="mt-1 flex justify-between font-mono text-[11px] text-faint">
          <span>0</span>
          <span>1</span>
          <span>2</span>
          <span>3</span>
        </div>
        <p className="mt-5 text-[14px] leading-6 text-dim">
          {t('Set per profile, or mid-chat: “dial it down”, “spice 3”, “be boring”. Humour never goes into errors, approvals or anything about other people.')}
        </p>
      </Panel>
      <Panel className="flex flex-col gap-4">
        {[
          { q: t('run the tests'), a: s.tests },
          { q: t('Tauri or Electron?'), a: s.opinion },
        ].map((m) => (
          <div key={m.q} className="flex flex-col gap-2">
            <div className="max-w-[85%] self-end rounded-xl bg-fill px-3 py-1.5 text-[14px]">{m.q}</div>
            <AnimatePresence mode="wait">
              <motion.div
                key={m.a}
                initial={{ opacity: 0, filter: 'blur(4px)' }}
                animate={{ opacity: 1, filter: 'blur(0px)' }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="flex gap-2.5 text-[14.5px] leading-6"
              >
                <Glyph slot={1} size={18} className="mt-0.5 shrink-0" />
                <span>{m.a}</span>
              </motion.div>
            </AnimatePresence>
          </div>
        ))}
      </Panel>
    </div>
  )
}

/* ── Glyphs ─────────────────────────────────────────────────────────── */

export function GlyphRow() {
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-9">
      {GLYPH_NAMES.map((n, i) => (
        <div key={n} className="flex flex-col items-center gap-2 rounded-xl border border-line py-4">
          <Glyph slot={i} size={26} />
          <span className="text-[11.5px] text-dim">{n}</span>
        </div>
      ))}
    </div>
  )
}

/* ── Routines and integrations ──────────────────────────────────────── */

const ROUTINES = [
  { slot: 5, name: 'morning-brief', when: t('Weekdays at 08:00'), prompt: t('Summarise my inbox and calendar'), next: t('next tomorrow 08:00 · sent') },
  { slot: 6, name: 'pr-sweep', when: t('Every hour at :15'), prompt: t('List PRs waiting on my review'), next: t('next 11:15 · sent'), profile: 'code' },
  { slot: 7, name: 'sunday-plan', when: t('Sundays at 18:00'), prompt: t('Draft my week from Linear and my calendar'), next: t('next Sun 18:00') },
]

const SERVICES = ['Linear', 'Slack', 'Gmail', 'Google Drive', 'Jira']

export function Routines() {
  const [on, setOn] = useState([true, true, false])
  return (
    <div className="grid gap-4 md:grid-cols-[1.4fr_1fr]">
      <Panel className="p-0 sm:p-0">
        <div className="border-b border-line px-5 py-3 text-[13px] text-dim">{t('Routines')}</div>
        {ROUTINES.map((r, i) => (
          <div key={r.name} className="flex items-center gap-3 border-b border-line px-5 py-4 last:border-0">
            <Glyph slot={r.slot} size={18} className="shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-[14px]">
                <span className="font-mono">@{r.name}</span>
                <span className="text-dim">{r.when}</span>
                {r.profile && <span className="rounded bg-fill px-1.5 font-mono text-[11px] text-dim">{r.profile}</span>}
              </div>
              <div className="truncate text-[13px] text-dim">{r.prompt}</div>
              <div className="text-[12px] text-faint">{on[i] ? r.next : t('paused')}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={on[i]}
              aria-label={t('Run {name}', { name: r.name })}
              onClick={() => setOn((v) => v.map((x, n) => (n === i ? !x : x)))}
              className={cn('relative h-6 w-10 shrink-0 cursor-pointer rounded-full transition-colors', on[i] ? 'bg-[var(--tint-2)]' : 'bg-fill-strong')}
            >
              <span className={cn('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', on[i] ? 'left-[18px]' : 'left-0.5')} />
            </button>
          </div>
        ))}
      </Panel>
      <div className="flex flex-col gap-4">
        <Panel>
          <div className="text-[15px] font-semibold">{t('Profiles')}</div>
          <p className="mt-1.5 text-[14px] leading-6 text-dim">
            {t('Each profile is a folder with its own persona, skills, connectors and memory. Keep work and home apart, and run a profile on your own plans or on an API key.')}
          </p>
        </Panel>
        <Panel>
          <div className="text-[15px] font-semibold">{t('Integrations')}</div>
          <div className="mt-3 flex flex-wrap gap-2">
            {SERVICES.map((s, i) => (
              <span key={s} className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-[13px]">
                <span className={cn('size-1.5 rounded-full', i < 3 ? 'bg-[var(--tint-2)]' : 'bg-fill-strong')} />
                {s}
              </span>
            ))}
          </div>
          <p className="mt-3 text-[14px] leading-6 text-dim">{t('Sign in once in your browser. Tokens stay in your macOS Keychain.')}</p>
        </Panel>
      </div>
    </div>
  )
}

/* ── Anywhere: the session server ───────────────────────────────────── */

export function Anywhere() {
  const [appOpen, setAppOpen] = useState(true)
  const clients = [
    { name: t('ttyl app'), where: t('this Mac'), on: appOpen },
    { name: 'iPhone', where: t('over Tailscale'), on: true },
    { name: 'ttyl CLI', where: t('this Mac'), on: true },
  ]
  return (
    <div className="grid gap-4 md:grid-cols-[1.3fr_1fr]">
      <Panel className="p-0 sm:p-0">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
          <span className="font-mono text-[13px] text-dim">{t('ttyld on studio')}</span>
          <button
            type="button"
            onClick={() => setAppOpen((v) => !v)}
            className="cursor-pointer rounded-lg bg-fill px-3 py-1 text-[13px] text-ink hover:bg-fill-strong"
          >
            {appOpen ? t('Quit the app') : t('Open the app')}
          </button>
        </div>
        <div className="px-5 pt-4 font-mono text-[11.5px] tracking-wide text-faint uppercase">{t('attached')}</div>
        {clients.map((c) => (
          <div key={c.name} className="flex items-center gap-3 px-5 py-2.5 text-[14px]">
            <span className={cn('size-2 shrink-0 rounded-full transition-colors', c.on ? 'bg-[var(--tint-2)]' : 'bg-fill-strong')} />
            <span className={cn('font-mono transition-opacity', !c.on && 'opacity-50')}>{c.name}</span>
            <span className="text-dim">{c.where}</span>
            <span className="ml-auto text-[13px] text-faint">{c.on ? t('attached') : t('detached')}</span>
          </div>
        ))}
        <div className="mt-2 border-t border-line px-5 pt-4 font-mono text-[11.5px] tracking-wide text-faint uppercase">{t('mates')}</div>
        {CREW.slice(0, 3).map((m) => (
          <div key={m.name} className="flex items-center gap-3 px-5 py-2.5 text-[14px] last:pb-5">
            <Glyph slot={m.slot} size={16} className="shrink-0" />
            <span className="font-mono">{m.name}</span>
            <span className="truncate text-dim">{m.note}</span>
            <span className="ml-auto shrink-0 text-[13px] text-faint">{statusWord(m.status)}</span>
          </div>
        ))}
        <div className="border-t border-line px-5 py-3 text-[13px] text-dim">
          {appOpen ? t('Every client sees the same mates, live.') : t('The app is gone. Nothing stopped; it catches up when it’s back.')}
        </div>
      </Panel>
      <div className="flex items-start justify-center">
        <div className="w-full max-w-[290px] rounded-[40px] border border-line bg-bg-2 p-3 shadow-sm">
          <div className="rounded-[30px] border border-line bg-bg px-4 pt-3 pb-5">
            <div className="mx-auto h-5 w-24 rounded-full bg-fill-strong" />
            <div className="mt-4 flex items-center justify-between text-[12px] text-dim">
              <span className="font-mono">studio</span>
              <span>{t('over Tailscale')}</span>
            </div>
            <div className="mt-4 font-mono text-[11.5px] tracking-wide text-faint uppercase">{t('Needs you')}</div>
            <div className="mt-2 rounded-2xl border border-line bg-bg-2 p-3 text-[13px]">
              <div className="flex items-center gap-2 font-semibold text-ink">
                <span className="grid size-4 place-items-center rounded-full bg-ask text-[10px] font-bold text-black">?</span>
                {t('inbox wants to run a command')}
              </div>
              <div className="mt-1.5 font-mono text-[12px] text-ink">git push origin feat/receipts</div>
              <div className="mt-3 flex gap-2">
                <span className="flex-1 rounded-lg bg-fill py-1.5 text-center">{t('Deny')}</span>
                <span className="flex-1 rounded-lg bg-cta py-1.5 text-center text-cta-text">{t('Allow')}</span>
              </div>
            </div>
            <div className="mt-4 font-mono text-[11.5px] tracking-wide text-faint uppercase">{t('Working')}</div>
            <div className="mt-2 flex items-center gap-2 text-[13px]">
              <Glyph slot={1} size={14} className="shrink-0" />
              <span className="font-mono">code</span>
              <span className="truncate text-dim">{t('running 212 tests')}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ── How it runs ────────────────────────────────────────────────────── */

export function Architecture() {
  const steps = [
    { name: t('ttyl app'), what: t('Menu bar and one window: workspaces, sessions with terminal tabs, the input bar, voice. Holds no agent credentials.') },
    { name: t('ttyl session server'), what: t('A small Rust daemon that owns every mate. The app, the CLI and your paired iPhone attach and detach; nothing stops when they go.') },
    { name: t('mate channel'), what: t('One MCP channel per mate: messages in, replies and approvals out.') },
    { name: t('Your coding agents'), what: t('Claude Code, Codex, Gemini CLI, Cursor, OpenCode and more: the unmodified CLIs, one session per mate, each signed in by you.') },
  ]
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_1fr]">
      <div className="flex flex-col">
        {steps.map((s, i) => (
          <div key={s.name} className="relative flex gap-4 pb-6 last:pb-0">
            {i < steps.length - 1 && <span className="absolute top-8 bottom-0 left-[15px] w-px bg-line" />}
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-line font-mono text-[12px] text-dim">{i + 1}</span>
            <div>
              <div className="font-mono text-[14px] text-ink">{s.name}</div>
              <div className="mt-0.5 text-[14px] leading-6 text-dim">{s.what}</div>
            </div>
          </div>
        ))}
      </div>
      <Panel className="overflow-x-auto bg-[#0e0e12] font-mono text-[12.5px] leading-6 text-[#d6d6de] dark:bg-black/40">
        <div className="text-[#8b8b96]">$ ttyl ls</div>
        <pre className="whitespace-pre">{`#  NAME      PROFILE  STATUS    NOTE
1  research  default  waiting   read 4 pages
2  code      code     running   running 212 tests
3  inbox     default  ask       wants to push a branch
4  deploy    code     stalled   no output for 6 min
5  notes     default  error     git: permission denied`}</pre>
        <div className="mt-3 text-[#8b8b96]">$ ttyl send @all "wrap up, I'm going for lunch"</div>
        <div>→ delivered to 5 · 1 queued behind an approval</div>
      </Panel>
    </div>
  )
}
