// Pictures posts place with a fenced block: ```figure <name>```.

import type { ReactNode } from 'react'
import { t } from '@/i18n.ts'
import { CrewReplay } from './replay.tsx'

/** Orchestration × presence: where each camp sits, and ttyl in the top-right. */
function WhereTtylSits() {
  const W = 640
  const H = 420
  const pad = { l: 44, r: 16, t: 16, b: 44 }
  const x = (v: number) => pad.l + (v / 10) * (W - pad.l - pad.r)
  const y = (v: number) => H - pad.b - (v / 10) * (H - pad.t - pad.b)
  const camps: { label: string; examples: string[]; cx: number; cy: number; rx: number; ry: number; tint: string }[] = [
    { label: t('Companions'), examples: [t('Grok Bot, Hermes Agent, OpenClaw')], cx: 2.8, cy: 7.3, rx: 2.3, ry: 1.5, tint: 'var(--tint-4)' },
    { label: t('Editors with an agent'), examples: [t('Cursor, editor chat panels')], cx: 2.5, cy: 2.2, rx: 2.1, ry: 1.4, tint: 'var(--tint-3)' },
    { label: t('Control rooms'), examples: [t('Claude Code and Codex apps,'), t('Conductor, Orca, t3code, herdr')], cx: 7.4, cy: 2.8, rx: 2.3, ry: 1.7, tint: 'var(--tint-2)' },
  ]
  return (
    <div className="rounded-2xl border border-line bg-fill/30 p-3 sm:p-5">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-labelledby="wts-title">
        <title id="wts-title">{t('Coding agent tools by orchestration and presence. ttyl sits in the top-right corner.')}</title>
        {/* quadrant lines */}
        <line x1={x(5)} x2={x(5)} y1={y(10)} y2={y(0)} stroke="var(--text-faint)" strokeOpacity={0.35} strokeWidth={1.2} strokeDasharray="4 6" />
        <line x1={x(0)} x2={x(10)} y1={y(5)} y2={y(5)} stroke="var(--text-faint)" strokeOpacity={0.35} strokeWidth={1.2} strokeDasharray="4 6" />
        {/* axes */}
        <line x1={x(0)} x2={x(10)} y1={y(0)} y2={y(0)} stroke="var(--text-faint)" strokeOpacity={0.6} strokeWidth={1.5} />
        <line x1={x(0)} x2={x(0)} y1={y(0)} y2={y(10)} stroke="var(--text-faint)" strokeOpacity={0.6} strokeWidth={1.5} />
        <text x={x(10)} y={H - 14} textAnchor="end" className="fill-dim font-mono" fontSize={13}>
          {t('Orchestration →')}
        </text>
        <text transform={`translate(16 ${y(10)}) rotate(-90)`} textAnchor="end" className="fill-dim font-mono" fontSize={13}>
          {t('Presence →')}
        </text>
        {camps.map((c) => (
          <g key={c.label}>
            <ellipse cx={x(c.cx)} cy={y(c.cy)} rx={(c.rx / 10) * (W - pad.l - pad.r)} ry={(c.ry / 10) * (H - pad.t - pad.b)} fill={c.tint} fillOpacity={0.1} stroke={c.tint} strokeOpacity={0.45} />
            <text x={x(c.cx)} y={y(c.cy) - 4} textAnchor="middle" fontSize={17} fontWeight={600} fill={c.tint}>
              {c.label}
            </text>
            {c.examples.map((line, i) => (
              <text key={i} x={x(c.cx)} y={y(c.cy) + 17 + i * 15} textAnchor="middle" fontSize={11.5} className="fill-dim">
                {line}
              </text>
            ))}
          </g>
        ))}
        {/* ttyl */}
        <circle cx={x(8.2)} cy={y(7.6)} r={26} fill="var(--tint-1)" fillOpacity={0.14} />
        <circle cx={x(8.2)} cy={y(7.6)} r={9} fill="var(--tint-1)" />
        <text x={x(8.2) - 18} y={y(7.6) + 6} textAnchor="end" fontSize={22} fontWeight={700} className="fill-ink font-display">
          ttyl
        </text>
        <text x={x(8.2)} y={y(7.6) + 44} textAnchor="middle" fontSize={11.5} className="fill-dim">
          {t('a crew you talk to')}
        </text>
      </svg>
      <figcaption className="mt-2 px-1 text-[13px] leading-5 text-faint">
        {t('A rough map, not a benchmark: camps placed by what their tools do today. The top-right is filling up as companions learn to code and control rooms gain a personality.')}
      </figcaption>
    </div>
  )
}

export const FIGURES: Record<string, () => ReactNode> = {
  'where-ttyl-sits': () => <WhereTtylSits />,
  'crew-replay': () => <CrewReplay />,
}
