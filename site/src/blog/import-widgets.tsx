// The first post's widgets. ImportFlow replays an import: session files found on
// disk fly into the project they belong to and land in its backlog. OfferTeam
// replays what happens to a project with no mate: one call reads the backlog
// titles and proposes up to three mates, and nothing starts until you accept.
// The sessions, titles and names are a made-up sample; the limits are the real
// ones from ttyld (30 days, 100 conversations per project, 200 messages each,
// five titled sessions before it proposes a team, three offers at most).

import { useReducedMotion } from 'motion/react'
import { t } from '@/i18n.ts'
import { Big, clamp, ease, lerp, Panel, seg, useTimeline } from './widgets.tsx'

const AGENTS = [
  { id: 'claude', label: 'Claude Code', n: 18, color: 'var(--tint-5)' },
  { id: 'codex', label: 'Codex', n: 9, color: 'var(--tint-2)' },
  { id: 'gemini', label: 'Gemini CLI', n: 5, color: 'var(--tint-3)' },
  { id: 'acp', label: 'ACP', n: 4, color: 'var(--tint-4)' },
]
const PROJECTS = [
  { name: 'ttyl', n: 20, color: 'var(--tint-1)' },
  { name: 'billing-api', n: 11, color: 'var(--tint-6)' },
  { name: 'dotfiles', n: 5, color: 'var(--tint-7)' },
]
const TOTAL = AGENTS.reduce((s, a) => s + a.n, 0)

// Session i's agent, and the project it resolves to (a fixed shuffle, so the
// chips cross each other the way real folders do).
const agentOf = (i: number) => {
  let left = i
  for (const a of AGENTS) {
    if (left < a.n) return a
    left -= a.n
  }
  return AGENTS[0]!
}
const ORDER = [...Array(TOTAL).keys()].sort((a, b) => ((a * 17) % TOTAL) - ((b * 17) % TOTAL))
const PROJECT_OF = (() => {
  const out: number[] = []
  let k = 0
  PROJECTS.forEach((p, j) => {
    for (let c = 0; c < p.n; c++) out[ORDER[k++]!] = j
  })
  return out
})()
const START = (i: number) => 0.2 + 0.5 * (ORDER.indexOf(i) / TOTAL)
const FLIGHT = 0.12

const LOG = [
  ['claude', 'fix the bar jumping after sleep'],
  ['codex', 'why is the CI cache cold on main'],
  ['gemini', 'draft release notes for 0.3'],
  ['claude', 'migrate the sessions table'],
  ['acp', 'rename the daemon flag'],
]

export function ImportFlow() {
  const tl = useTimeline(9000)
  const p = tl.p
  const found = ease(seg(p, 0.02, 0.2))
  const landed = Array.from({ length: TOTAL }, (_, i) => seg(p, START(i), START(i) + FLIGHT) >= 1)
  const inBacklog = landed.filter(Boolean).length
  const perProject = PROJECTS.map((_, j) => landed.filter((l, i) => l && PROJECT_OF[i] === j).length)
  const logAt = Math.min(LOG.length - 1, Math.floor(seg(p, 0.2, 0.9) * LOG.length))
  const done = p >= 0.96

  return (
    <Panel
      tl={tl}
      label={t('the import, replayed')}
      stamp={t('last 30 days')}
      caption={t(
        'A made-up sample, replayed. The limits are the real ones: an import reads the last 30 days, takes at most 100 conversations per project, and keeps the latest 200 messages of each.',
      )}
    >
      <div className="flex flex-wrap items-end gap-x-8 gap-y-2 px-4 pt-4">
        <Big value={inBacklog} label={t('sessions in the backlog')} />
        <Big value={PROJECTS.filter((_, j) => perProject[j]! > 0).length} label={t('projects')} tint="var(--tint-1)" />
      </div>

      <div className="relative mx-4 mt-3 h-[236px]">
        {/* The agents' own session files, one chip each. */}
        <div className="absolute top-0 left-0 flex flex-col gap-0.5 text-[10.5px] text-faint">
          {AGENTS.map((a) => (
            <span key={a.id} className="flex items-center gap-1.5">
              <span className="size-2 rounded-[2px]" style={{ background: a.color }} />
              {a.label} <span className="tabular-nums">{Math.round(a.n * found)}</span>
            </span>
          ))}
        </div>
        {Array.from({ length: TOTAL }, (_, i) => {
          const a = agentOf(i)
          const x0 = (i % 6) * 14
          const y0 = 88 + Math.floor(i / 6) * 14
          const j = PROJECT_OF[i]!
          const f = ease(seg(p, START(i), START(i) + FLIGHT))
          const y1 = j * 66 + 26
          const born = seg(p, 0.04 + (i / TOTAL) * 0.12, 0.06 + (i / TOTAL) * 0.12 + 0.04)
          const opacity = born * (1 - clamp((f - 0.82) / 0.18))
          return (
            <span
              key={i}
              className="absolute size-2.5 rounded-[3px]"
              style={{
                background: a.color,
                opacity,
                left: `calc(${x0}px + (62% - ${x0 + 4}px) * ${f})`,
                top: lerp(y0, y1, f),
              }}
            />
          )
        })}

        {/* What happens in between. */}
        <div className="absolute top-[96px] left-[104px] hidden w-[26%] text-[11px] leading-[1.5] text-faint sm:block">
          <div className="border-t border-dashed border-line pt-1.5">{t('folder → nearest .git → project')}</div>
          <div className="mt-1 text-[10.5px]">{t('read in place, never copied away')}</div>
        </div>

        {/* The projects' backlogs. */}
        <div className="absolute top-0 right-0 left-[62%]">
          {PROJECTS.map((pr, j) => (
            <div key={pr.name} className="mb-[18px] h-12">
              <div className="flex items-baseline justify-between text-[11.5px]">
                <span className="text-ink">{pr.name}</span>
                <span className="text-faint tabular-nums">{perProject[j]}</span>
              </div>
              <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-fill">
                <div className="h-full rounded-full" style={{ width: `${(perProject[j]! / PROJECTS[0]!.n) * 100}%`, background: pr.color }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="mx-4 mb-4 rounded-lg border border-line bg-fill/40 px-3 py-2 text-[11.5px] leading-[1.7] text-faint">
        {LOG.map(([agent, title], i) => (
          <div key={title} className={i === logAt ? 'text-ink' : i < logAt ? 'text-dim' : 'opacity-40'}>
            · {agent} · {title}
          </div>
        ))}
        {done && <div className="text-[var(--tint-1)]">· {t('no mate in these projects yet, so ttyl asks for a team')}</div>}
      </div>
    </Panel>
  )
}

// ---- the offers ---------------------------------------------------------

const TITLES = [
  t('fix the bar jumping after sleep'),
  t('add a /rename command'),
  t('migrate the sessions table'),
  t('iOS inbox scroll'),
  t('why is the CI cache cold on main'),
  t('write the docs for routines'),
  t('settings window drag handle'),
]
const OFFERS = [
  { name: 'ui', role: t('the Mac app: windows, bar, settings'), color: 'var(--tint-1)', action: 'accept' },
  { name: 'daemon', role: t('ttyld, the database and its tests'), color: 'var(--tint-2)', action: 'accept' },
  { name: 'docs', role: t('site, docs and release notes'), color: 'var(--tint-4)', action: 'decline' },
]

export function OfferTeam() {
  const tl = useTimeline(9000)
  const reduced = useReducedMotion()
  const p = tl.p
  const titles = Math.round(TITLES.length * seg(p, 0.03, 0.3))
  const think = seg(p, 0.34, 0.58)
  const secs = (2.6 * think).toFixed(1)
  const answered = p > 0.6
  const decided = (i: number) => seg(p, 0.78 + i * 0.07, 0.82 + i * 0.07) >= 1

  return (
    <Panel
      tl={tl}
      label={t('a project with no mate')}
      stamp={t('offers, not orders')}
      caption={t(
        'A made-up sample, replayed. A project with no open mate and at least five titled sessions in its backlog gets one call; it proposes one to three mates, each waiting on its own for you.',
      )}
    >
      <div className="grid gap-3 px-4 py-4 sm:grid-cols-[1.1fr_1fr_1.2fr]">
        <div>
          <div className="mb-2 text-[10.5px] tracking-[0.12em] text-faint uppercase">{t('the backlog')}</div>
          <div className="space-y-1">
            {TITLES.map((title, i) => (
              <div
                key={title}
                className="truncate rounded-md border border-line px-2 py-1 text-[11.5px] text-dim transition-opacity"
                style={{ opacity: i < titles ? 1 : 0.12 }}
              >
                {title}
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-fill/30 p-3">
          <div className="text-[10.5px] tracking-[0.12em] text-faint uppercase">{t('one quick call')}</div>
          <div className="mt-2 text-[12px] text-dim">{t('the router’s agent reads the titles')}</div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-fill">
            <div className="h-full rounded-full bg-[var(--tint-1)]" style={{ width: `${think * 100}%` }} />
          </div>
          <div className="mt-1.5 flex justify-between text-[11px] text-faint tabular-nums">
            <span>{secs} s</span>
            <span>{t('30 s limit')}</span>
          </div>
          <div className="mt-3 text-[11px] leading-[1.5] break-words text-faint" style={{ opacity: answered ? 1 : 0.15 }}>
            {'{"mates": [{"name": "ui", …}, {"name": "daemon", …}, {"name": "docs", …}]}'}
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-[10.5px] tracking-[0.12em] text-faint uppercase">{t('offers waiting for you')}</div>
          {OFFERS.map((o, i) => {
            const shown = answered && seg(p, 0.6 + i * 0.05, 0.66 + i * 0.05) > 0
            const done = decided(i)
            const accepted = done && o.action === 'accept'
            const declined = done && o.action === 'decline'
            return (
              <div
                key={o.name}
                className="rounded-xl border px-3 py-2 transition-all"
                style={{
                  opacity: !shown ? 0 : declined ? 0.35 : 1,
                  transform: shown || reduced ? 'none' : 'translateY(6px)',
                  borderColor: accepted ? o.color : 'var(--line)',
                }}
              >
                <div className="flex items-center gap-2">
                  <span className="size-2.5 rounded-full" style={{ background: accepted ? o.color : 'var(--text-faint)' }} />
                  <span style={{ color: o.color }}>{o.name}</span>
                  <span className="ml-auto text-[11px] text-faint">{accepted ? t('waiting') : declined ? t('declined') : ''}</span>
                </div>
                <div className="mt-0.5 text-[11.5px] text-dim">{o.role}</div>
                {!done && (
                  <div className="mt-1.5 flex gap-1.5 text-[11px]">
                    <span className="rounded-md bg-fill px-2 py-0.5 text-dim">{t('Decline')}</span>
                    <span className="rounded-md bg-cta px-2 py-0.5 text-cta-text">{t('Accept')}</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </Panel>
  )
}
