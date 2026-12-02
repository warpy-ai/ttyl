// Orchestration × presence: 19 agent tools placed by the same 16-question
// feature matrix (eight questions per axis, yes = 1, partial = ½, no or
// unconfirmed = 0), so a dot only moves when an answer changes. The answers
// come from public pages read between 27 Nov and 2 Dec 2026; edit a string
// below and the dot follows. Dots slide in from the origin the first time the
// chart scrolls into view.

import { motion, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { t } from '@/i18n.ts'

type Cat = 'ttyl' | 'companion' | 'workspace' | 'cli'
/** Eight answers per axis, in the order of ORCH and PRES: y yes, p partial, n no, q couldn't confirm. */
type Tool = { name: string; cat: Cat; orch: string; pres: string; label?: [number, number, 'start' | 'middle' | 'end'] }

const TOOLS: Tool[] = [
  { name: 'ttyl', cat: 'ttyl', orch: 'yyyyyyyy', pres: 'yyyyypny' },
  { name: 'Grok Bot', cat: 'companion', orch: 'yynpnypy', pres: 'yyyyyyyy', label: [0, 22, 'middle'] },
  { name: 'Hermes Agent', cat: 'companion', orch: 'pnpnnyny', pres: 'yynyyyyy', label: [0, -13, 'middle'] },
  { name: 'OpenClaw', cat: 'companion', orch: 'pppnnyny', pres: 'yyqyyyyy', label: [0, 20, 'middle'] },
  { name: 'Claude Code app', cat: 'workspace', orch: 'ypyynyyy', pres: 'npppnypp', label: [11, 4, 'start'] },
  { name: 'Codex app', cat: 'workspace', orch: 'ynpynyyy', pres: 'ppppnppp', label: [0, -12, 'middle'] },
  { name: 'Cursor', cat: 'workspace', orch: 'ynpynpyy', pres: 'npnpnpyn', label: [11, 4, 'start'] },
  { name: 'Orca', cat: 'workspace', orch: 'ypnyynyp', pres: 'nnpnnyyp', label: [11, 4, 'start'] },
  { name: 't3code', cat: 'workspace', orch: 'ypnyypyp', pres: 'nnpnnpnp', label: [11, 4, 'start'] },
  { name: 'Conductor', cat: 'workspace', orch: 'ynnyynyp', pres: 'nnpnnpnp', label: [-11, 4, 'end'] },
  { name: 'Warp', cat: 'workspace', orch: 'ynnpppyy', pres: 'nppynnpp', label: [-11, 4, 'end'] },
  { name: 'OpenBot', cat: 'workspace', orch: 'yynpyqny', pres: 'pypnnnnp', label: [-11, 4, 'end'] },
  { name: 'herdr', cat: 'cli', orch: 'yynpynny', pres: 'nnynnnnp', label: [0, 20, 'middle'] },
  { name: 'Rex', cat: 'cli', orch: 'ypnnynny', pres: 'nnynnynp', label: [-11, 4, 'end'] },
  { name: 'Claude Code CLI', cat: 'cli', orch: 'npypnpnp', pres: 'npnnnppp', label: [-11, 4, 'end'] },
  { name: 'Codex CLI', cat: 'cli', orch: 'nnpnnnpp', pres: 'ppnnnppn', label: [0, -12, 'middle'] },
  { name: 'OpenCode', cat: 'cli', orch: 'pnynnnnp', pres: 'npnnnpnn', label: [11, 4, 'start'] },
  { name: 'Gemini CLI', cat: 'cli', orch: 'nnpnnnnn', pres: 'npnnnnnn', label: [11, 4, 'start'] },
  { name: 'Grok Build', cat: 'cli', orch: 'nnpnnnnn', pres: 'nnnnnnnn', label: [11, 4, 'start'] },
]

const score = (s: string) => [...s].reduce((n, c) => n + (c === 'y' ? 1 : c === 'p' ? 0.5 : 0), 0)

const COLOR: Record<Cat, string> = {
  ttyl: 'var(--tint-1)',
  companion: 'var(--tint-4)',
  workspace: 'var(--tint-5)',
  cli: 'var(--tint-2)',
}

export function Quadrant() {
  const ORCH = [
    t('many agents at once'),
    t('agents hand work to each other'),
    t('subagents you can watch and steer'),
    t('a git worktree per agent'),
    t('runs other vendors’ agents'),
    t('scheduled or event-triggered runs'),
    t('a review and merge flow'),
    t('keeps working while you’re away'),
  ]
  const PRES = [
    t('a named persona'),
    t('memory across sessions'),
    t('status you see while working elsewhere'),
    t('you can talk to it'),
    t('it talks back'),
    t('reach it from your phone'),
    t('reach it from chat apps'),
    t('it comes to you with asks'),
  ]
  const CATS: [Cat, string][] = [
    ['ttyl', 'ttyl'],
    ['companion', t('Companions and bots')],
    ['workspace', t('Agent apps and workspaces')],
    ['cli', t('Terminal agents and runtimes')],
  ]

  const reduced = useReducedMotion()
  const ref = useRef<SVGSVGElement>(null)
  const seen = useInView(ref, { once: true, amount: 0.35 })
  const show = reduced || seen
  const [hover, setHover] = useState<string | null>(null)
  // On a phone the chart scrolls sideways; start at the right, where ttyl is.
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [])

  const W = 760
  const H = 600
  const L = 58
  const R = 22
  const T = 22
  const B = 58
  const pw = W - L - R
  const ph = H - T - B
  const sx = (v: number) => L + (v / 8) * pw
  const sy = (v: number) => T + ph - (v / 8) * ph

  // Two tools on the same spot sit a little apart.
  const taken = new Map<string, number>()
  const dots = TOOLS.map((tool) => {
    const x = score(tool.orch)
    const y = score(tool.pres)
    const key = `${x},${y}`
    const n = taken.get(key) ?? 0
    taken.set(key, n + 1)
    return { ...tool, x, y, cx: sx(x) + n * 13, cy: sy(y) }
  })
  // ttyl last, so it draws on top.
  dots.sort((a, b) => Number(a.cat === 'ttyl') - Number(b.cat === 'ttyl'))
  const active = dots.find((d) => d.name === hover)

  const corner = (x: number, y: number, anchor: 'start' | 'end', title: string, sub: string) => (
    <g>
      <text x={x} y={y} textAnchor={anchor} fontSize={11.5} fontWeight={600} letterSpacing="0.08em" className="fill-faint font-mono uppercase">
        {title}
      </text>
      <text x={x} y={y + 16} textAnchor={anchor} fontSize={12} className="fill-faint">
        {sub}
      </text>
    </g>
  )

  return (
    <div className="rounded-2xl border border-line bg-[var(--solid)] p-3 sm:p-5">
      <div ref={scroller} className="overflow-x-auto">
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[540px]" role="img" aria-labelledby="quad-title">
          <title id="quad-title">{t('Coding agent tools by orchestration and presence. ttyl sits in the top-right corner.')}</title>
          {/* the corner ttyl is built for */}
          <rect x={sx(4)} y={sy(8)} width={pw / 2} height={ph / 2} fill="var(--tint-1)" fillOpacity={0.07} />
          {Array.from({ length: 9 }, (_, i) => (
            <g key={i}>
              <line x1={sx(i)} x2={sx(i)} y1={sy(0)} y2={sy(8)} stroke="var(--text-faint)" strokeOpacity={0.12} />
              <line x1={sx(0)} x2={sx(8)} y1={sy(i)} y2={sy(i)} stroke="var(--text-faint)" strokeOpacity={0.12} />
              <text x={sx(i)} y={sy(0) + 18} textAnchor="middle" fontSize={11} className="fill-faint font-mono">
                {i}
              </text>
              <text x={sx(0) - 10} y={sy(i) + 4} textAnchor="end" fontSize={11} className="fill-faint font-mono">
                {i}
              </text>
            </g>
          ))}
          <line x1={sx(4)} x2={sx(4)} y1={sy(0)} y2={sy(8)} stroke="var(--text-faint)" strokeOpacity={0.45} strokeDasharray="4 5" />
          <line x1={sx(0)} x2={sx(8)} y1={sy(4)} y2={sy(4)} stroke="var(--text-faint)" strokeOpacity={0.45} strokeDasharray="4 5" />
          <rect x={sx(0)} y={sy(8)} width={pw} height={ph} fill="none" stroke="var(--text-faint)" strokeOpacity={0.35} />

          {corner(sx(0) + 14, sy(8) + 22, 'start', t('Companions'), t('a persona, one agent'))}
          {corner(sx(8) - 14, sy(8) + 22, 'end', t('A crew'), t('many agents that are around'))}
          {corner(sx(0) + 14, sy(4) + 24, 'start', t('Single agents'), t('one agent in a terminal'))}
          {corner(sx(8) - 14, sy(0) - 30, 'end', t('Control rooms'), t('many agents, in a window'))}

          <text x={L + pw / 2} y={H - 14} textAnchor="middle" fontSize={13} fontWeight={600} className="fill-dim">
            {t('Orchestration → one agent … a team of agents')}
          </text>
          <text x={16} y={T + ph / 2} transform={`rotate(-90 16 ${T + ph / 2})`} textAnchor="middle" fontSize={13} fontWeight={600} className="fill-dim">
            {t('Presence → a tool you open … a companion')}
          </text>

          {dots.map((d, i) => {
            const big = d.cat === 'ttyl'
            const [lx, ly, anchor] = d.label ?? [-20, 6, 'end']
            const dim = hover && hover !== d.name
            return (
              <motion.g
                key={d.name}
                initial={reduced ? false : { x: sx(0) - d.cx, y: sy(0) - d.cy, opacity: 0 }}
                animate={show ? { x: 0, y: 0, opacity: dim ? 0.35 : 1 } : undefined}
                transition={{ type: 'spring', stiffness: 90, damping: 16, delay: reduced ? 0 : big ? 1.1 : i * 0.045, opacity: { duration: 0.2, delay: 0 } }}
                tabIndex={0}
                role="img"
                aria-label={t('{name}: orchestration {x} of 8, presence {y} of 8', { name: d.name, x: d.x, y: d.y })}
                onMouseEnter={() => setHover(d.name)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(d.name)}
                onBlur={() => setHover(null)}
                className="cursor-default outline-none"
              >
                {big && (
                  <motion.circle
                    cx={d.cx}
                    cy={d.cy}
                    r={16}
                    fill="none"
                    stroke={COLOR.ttyl}
                    strokeWidth={1.5}
                    animate={reduced ? undefined : { r: [14, 24], opacity: [0.7, 0] }}
                    transition={{ duration: 2.2, repeat: Infinity, ease: 'easeOut', delay: 1.6 }}
                  />
                )}
                <circle cx={d.cx} cy={d.cy} r={14} fill="transparent" />
                <circle cx={d.cx} cy={d.cy} r={big ? 8 : 5.5} fill={COLOR[d.cat]} stroke="var(--solid)" strokeWidth={1.5} />
                <text
                  x={big ? d.cx - 18 : d.cx + lx}
                  y={big ? d.cy + 6 : d.cy + ly}
                  textAnchor={big ? 'end' : anchor}
                  fontSize={big ? 22 : 12.5}
                  fontWeight={big ? 700 : 500}
                  className={big ? 'fill-ink font-display' : 'fill-dim'}
                >
                  {d.name}
                </text>
              </motion.g>
            )
          })}

          {active && (
            <g pointerEvents="none">
              <rect
                x={Math.min(Math.max(active.cx - 80, L + 4), W - R - 164)}
                y={active.cy > T + 70 ? active.cy - 58 : active.cy + 18}
                width={160}
                height={40}
                rx={8}
                fill="var(--bg)"
                stroke="var(--text-faint)"
                strokeOpacity={0.4}
              />
              <text
                x={Math.min(Math.max(active.cx - 80, L + 4), W - R - 164) + 10}
                y={(active.cy > T + 70 ? active.cy - 58 : active.cy + 18) + 17}
                fontSize={12}
                fontWeight={600}
                className="fill-ink"
              >
                {active.name}
              </text>
              <text
                x={Math.min(Math.max(active.cx - 80, L + 4), W - R - 164) + 10}
                y={(active.cy > T + 70 ? active.cy - 58 : active.cy + 18) + 32}
                fontSize={11}
                className="fill-dim font-mono"
              >
                {t('orch {x}/8 · presence {y}/8', { x: active.x, y: active.y })}
              </text>
            </g>
          )}
        </svg>
      </div>

      <p className="mt-2 px-1 font-mono text-[11px] text-faint sm:hidden">{t('← swipe for the rest of the map')}</p>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 px-1 text-[12.5px] text-dim">
        {CATS.map(([c, label]) => (
          <span key={c} className="inline-flex items-center gap-2">
            <span className="size-2.5 rounded-full" style={{ background: COLOR[c] }} />
            {label}
          </span>
        ))}
      </div>

      <details className="group mt-4 rounded-xl border border-line px-4 py-3 text-[13.5px] leading-6">
        <summary className="cursor-pointer list-none font-mono text-[12px] text-dim select-none hover:text-ink">
          <span className="inline-block transition-transform group-open:rotate-90">›</span> {t('How the dots are placed')}
        </summary>
        <p className="mt-3 text-dim">
          {t('Each axis is eight yes-or-no questions: yes is 1, partial is ½, no or unconfirmed is 0. We answered them for every tool from its public docs and announcements, read between 27 November and 2 December 2026, so single answers can be off and products change fast. Hover a dot for its score.')}
        </p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <div className="font-mono text-[11.5px] tracking-wide text-faint uppercase">{t('Orchestration')}</div>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-dim">
              {ORCH.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ul>
          </div>
          <div>
            <div className="font-mono text-[11.5px] tracking-wide text-faint uppercase">{t('Presence')}</div>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-dim">
              {PRES.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ul>
          </div>
        </div>
      </details>
    </div>
  )
}
