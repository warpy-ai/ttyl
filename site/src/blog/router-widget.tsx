// The second post's widget: one message into a project with no target, run
// through the router. Fixed rules go first and cost nothing; when they can't
// decide, one quick call reads the roster, recall hits and the message and
// answers with one JSON object. Five messages show the five things it can do,
// plus the failure that falls back to the last mate or the lead. The project, mates and
// messages are a made-up sample; the rules, the answer's shape, the 10 s
// deadline and the fallback are the real ones from ttyld's router.

import { useState } from 'react'
import { t } from '@/i18n.ts'
import { clamp, Panel, seg, useTimeline } from './widgets.tsx'

type Outcome = 'continue' | 'switch' | 'pickup' | 'propose' | 'lead'
type Case = {
  message: string
  recall: string[]
  answer: string
  outcome: Outcome
  note: string
  secs: number
}

const MATES = [
  { name: 'ui', color: 'var(--tint-1)', role: () => t('the Mac app'), sessions: () => t('current: the bar jumps on a second screen') },
  { name: 'api', color: 'var(--tint-2)', role: () => t('ttyld and billing'), sessions: () => t('current: webhook retries · earlier: Stripe v3 migration') },
  { name: 'docs', color: 'var(--tint-4)', role: () => t('site, docs, release notes'), sessions: () => t('current: routines page') },
]

const CASES = (): Case[] => [
  {
    message: t('the bar still snaps back when I drag it to my second screen'),
    recall: [t('ui: the bar jumps on a second screen')],
    answer: '{"mate": "ui", "session": "current"}',
    outcome: 'continue',
    note: t('same work, so it keeps the current session'),
    secs: 2.4,
  },
  {
    message: t('back to the Stripe v3 migration: what was left?'),
    recall: [t('api: Stripe v3 migration, wrapped up Tuesday')],
    answer: '{"mate": "api", "session": "se_4f2a"}',
    outcome: 'switch',
    note: t('api switches back to its earlier session, resumed where it left off'),
    secs: 2.7,
  },
  {
    message: t('can you finish the flaky CI cache work I started in Codex?'),
    recall: [t('backlog: why is the CI cache cold on main (Codex, 3 days ago)')],
    answer: '{"mate": "api", "session": "se_91c0"}',
    outcome: 'pickup',
    note: t('a backlog session goes to the mate whose role fits, and you can undo it until the mate moves in'),
    secs: 3.1,
  },
  {
    message: t('the iPhone widget shows stale data after a reboot'),
    recall: [t('nothing matched')],
    answer: '{"new_mate": {"name": "ios", "role": "the iPhone app and widgets"}}',
    outcome: 'propose',
    note: t('no role or memory covers it, so a new mate is proposed and the message waits for you'),
    secs: 2.9,
  },
  {
    message: t('is the changelog ready for 0.4?'),
    recall: [t('docs: routines page')],
    answer: t('no answer within 10 s'),
    outcome: 'lead',
    note: t('a missed deadline never loses the message: it goes to the mate you messaged last in that project, or to the lead if you haven’t messaged one'),
    secs: 10,
  },
]

const RULES = () => [t('an @mention'), t('a name at the start'), t('a sticky target'), t('only one mate open')]

const OUTCOME_LABEL = (o: Outcome) =>
  ({ continue: t('continue'), switch: t('switch back'), pickup: t('pick up from the backlog'), propose: t('propose a new mate'), lead: t('fall back to the last mate or the lead') })[o]

export function RouterFlow() {
  const tl = useTimeline(11000)
  const [i, setI] = useState(0)
  const cases = CASES()
  const c = cases[i]!
  const p = tl.p
  const rules = RULES()

  const shownRules = Math.floor(seg(p, 0.1, 0.3) * (rules.length + 1))
  const call = seg(p, 0.32, 0.62)
  const elapsed = c.secs * call
  const typed = Math.round(c.answer.length * seg(p, 0.62, 0.8))
  const decided = p > 0.82
  const outcomeColor = c.outcome === 'lead' ? 'var(--error-text)' : c.outcome === 'propose' ? 'var(--ask-text)' : 'var(--tint-2)'

  const next = () => {
    setI((i + 1) % cases.length)
    tl.play()
  }

  return (
    <Panel
      tl={tl}
      label={t('one message, routed')}
      stamp={t('message {n} of {total}', { n: i + 1, total: cases.length })}
      button={tl.phase === 'done' ? t('▶ next message') : tl.phase === 'idle' ? t('▶ play') : t('↺ restart')}
      onButton={tl.phase === 'done' ? next : tl.play}
      caption={t(
        'A made-up project, replayed. The rules, the shape of the answer, the 10 s deadline and the fall back to the last mate or the lead are the real ones.',
      )}
    >
      <div className="px-4 pt-4">
        <div className="ml-auto max-w-[90%] rounded-xl rounded-br-sm bg-fill px-3 py-2 text-ink sm:max-w-[70%]">{c.message}</div>
        <div className="mt-1 text-right text-[10.5px] text-faint">{t('sent to the project, no target')}</div>
      </div>

      <div className="grid gap-3 px-4 py-4 sm:grid-cols-[190px_minmax(0,1fr)]">
        {/* Rules first. */}
        <div className="min-w-0 rounded-xl border border-line p-3">
          <div className="text-[10.5px] tracking-[0.12em] text-faint uppercase">{t('fixed rules, first')}</div>
          <ul className="mt-2 space-y-1">
            {rules.map((r, k) => (
              <li key={r} className="flex items-center gap-2 text-[11.5px] transition-opacity" style={{ opacity: k < shownRules ? 1 : 0.2 }}>
                <span className="text-faint">{k < shownRules ? '✗' : '·'}</span>
                <span className="text-dim">{r}</span>
              </li>
            ))}
            <li className="flex items-center gap-2 text-[11.5px] transition-opacity" style={{ opacity: shownRules > rules.length - 1 ? 1 : 0.2 }}>
              <span className="text-[var(--tint-1)]">→</span>
              <span className="text-ink">{t('ask the router')}</span>
            </li>
          </ul>
        </div>

        {/* The call. */}
        <div className="min-w-0 overflow-hidden rounded-xl border border-line bg-fill/30 p-3" style={{ opacity: 0.25 + 0.75 * clamp(call * 4) }}>
          <div className="flex items-baseline justify-between">
            <span className="text-[10.5px] tracking-[0.12em] text-faint uppercase">{t('one quick call')}</span>
            <span className="text-[11px] text-faint tabular-nums">
              {elapsed.toFixed(1)} s / 10 s
            </span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-fill">
            <div className="h-full rounded-full" style={{ width: `${(elapsed / 10) * 100}%`, background: c.outcome === 'lead' ? 'var(--error)' : 'var(--tint-1)' }} />
          </div>
          <div className="mt-2.5 space-y-0.5 text-[11px] text-faint">
            {MATES.map((m) => (
              <div key={m.name} className="truncate">
                <span style={{ color: m.color }}>{m.name}</span> · {m.role()} · {m.sessions()}
              </div>
            ))}
            <div className="truncate">
              {t('recall')}: {c.recall.join(' · ')}
            </div>
          </div>
          <div className="mt-2.5 min-h-[2.6em] rounded-md bg-[var(--solid)] px-2 py-1.5 text-[11.5px] break-words text-ink">
            {c.answer.slice(0, typed)}
            {tl.phase === 'playing' && typed > 0 && typed < c.answer.length && <span className="animate-pulse">▍</span>}
          </div>
        </div>
      </div>

      {/* What happened to the message. */}
      <div className="mx-4 mb-4 flex min-h-[3.2em] flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 transition-opacity" style={{ opacity: decided ? 1 : 0.15, borderColor: outcomeColor }}>
        <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ color: outcomeColor, border: `1px solid ${outcomeColor}` }}>
          {OUTCOME_LABEL(c.outcome)}
        </span>
        <span className="text-[11.5px] text-dim">{c.note}</span>
      </div>
    </Panel>
  )
}
