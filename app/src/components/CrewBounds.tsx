// Crew bounds in the Captain chat (docs/CREW-STEERING.md, canvas S3): the
// pinned bar under the header while bounds are set, the card the Captain
// proposes them on, and the line each set or undo leaves. All in the wheel's
// one ink, mono for the bounds themselves.

import { useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useAgents, type AgentView } from '../lib/agents.ts'
import { boundsCardPath, steerUndoPath } from '../lib/crewBounds.ts'
import { t } from '../lib/i18n/index.ts'
import { hint } from '../lib/keys.ts'
import { steerSound } from '../lib/sound.ts'
import type { RouterChatLine } from '../lib/routerChat.ts'
import { EFFORT_RING, effortCells, modeCells, PERMISSIONS, providersOf, rimAllowed, rimOf, type Bounds, type BoundsRules } from '../lib/steer.ts'
import { CAPTAIN } from '../views/InlineComposer.tsx'
import type { MateView } from '../lib/types.ts'
import { STEER_EVENT, SteerGlyph } from './SteerWheel.tsx'
import { Tile } from './Tile.tsx'
import './steer.css'


/** Opens the Captain's wheel on the crew, starting from `bounds` (a proposed card's, or the current ones). */
export const openCrewWheel = (bounds?: Bounds) => window.dispatchEvent(new CustomEvent(STEER_EVENT, { detail: { id: CAPTAIN, crew: bounds ?? true } }))

/** A segment bar: one cell per option, lit over the allowed ones. */
function Cells({ cells, wide = false }: { cells: readonly boolean[]; wide?: boolean }) {
  return (
    <span className={`bounds-cells${wide ? ' wide' : ''}`} aria-hidden>
      {cells.map((on, i) => (
        <i key={i} className={on ? 'on' : ''} />
      ))}
    </span>
  )
}

const modeShort = (b: Bounds) => PERMISSIONS.find((p) => p.id === b.max_mode)?.short ?? b.max_mode
const effortShort = (id: string) => EFFORT_RING.find((e) => e.id === id)?.short ?? id
const RULES: readonly (keyof BoundsRules)[] = ['raise_on_bounce', 'switch_on_cap', 'lower_on_easy', 'ask_before_auto']
const rulesOn = (r: BoundsRules) => RULES.filter((k) => r[k]).length

/** The pinned bar (S3): one line under the Captain's header while the crew has bounds. */
export function BoundsBar({ bounds }: { bounds: Bounds }) {
  const agents = useAgents()
  const providers = providersOf(bounds.models, agents).filter((p) => p.allowed)
  return (
    <div className="bounds-bar" role="note" aria-label={t('Crew bounds')}>
      <SteerGlyph size={14} />
      <span className="bounds-ink2">{t('crew bounds')}</span>
      <span>
        ≤ <span className="bounds-ink">{modeShort(bounds)}</span>
      </span>
      <Cells cells={modeCells(bounds.max_mode)} />
      <span className="bounds-ink">
        {effortShort(bounds.effort_min)} → {effortShort(bounds.effort_max)}
      </span>
      <Cells cells={effortCells(bounds.effort_min, bounds.effort_max)} />
      <span className="bounds-ink">{providers.map((p) => p.name).join(' ')}</span>
      <span>{t('{n} of {total} rules', { n: rulesOn(bounds.rules), total: RULES.length })}</span>
      <button type="button" className="bounds-edit" onClick={() => openCrewWheel(bounds)}>
        {t('edit {key}', { key: hint('steer-open') ?? '' })}
      </button>
    </div>
  )
}

/** The rules each say when the Captain may change a mate on its own. */
function Rules({ b }: { b: Bounds }) {
  const rows: Record<keyof BoundsRules, [string, string]> = {
    raise_on_bounce: [t('Raise effort when a run bounces'), t('one step per bounce, up to {max}', { max: effortShort(b.effort_max) })],
    switch_on_cap: [t('Switch provider at a cost cap'), t('closest allowed model, back when it resets')],
    lower_on_easy: [t('Drop effort on easy stages'), t('triage and answers start at {min}', { min: effortShort(b.effort_min) })],
    ask_before_auto: [t('Ask me before auto'), t('auto is outside the bounds')],
  }
  return (
    <ul className="bounds-rules">
      {RULES.map((k) => (
        <li key={k} className={b.rules[k] ? 'on' : ''}>
          <span className="bounds-rule-dot" aria-hidden>
            {b.rules[k] ? '●' : '○'}
          </span>
          <span>
            <span className="bounds-rule-name">{rows[k][0]}</span> <span className="dim">· {rows[k][1]}</span>
            <span className="steer-sr">{b.rules[k] ? t('rule|on') : t('rule|off')}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** The bounds as three mono rows: name, segment bar, words. */
function Rows({ b, agents }: { b: Bounds; agents: readonly AgentView[] }) {
  const rim = rimOf(agents, null)
  return (
    <div className="bounds-rows">
      <span className="bounds-ink3">{t('permission')}</span>
      <Cells wide cells={modeCells(b.max_mode)} />
      <span className="bounds-ink">
        {PERMISSIONS[0]!.short} → {modeShort(b)}
      </span>
      <span className="bounds-ink3">{t('effort')}</span>
      <Cells wide cells={effortCells(b.effort_min, b.effort_max)} />
      <span className="bounds-ink">
        {effortShort(b.effort_min)} → {effortShort(b.effort_max)}
      </span>
      <span className="bounds-ink3">{t('model')}</span>
      <Cells wide cells={rimAllowed(rim, b.models)} />
      <span>
        {providersOf(b.models, agents).map((p, i) => (
          <span key={p.name}>
            {i > 0 && ' '}
            <span className={p.allowed ? 'bounds-ink' : 'bounds-off'}>{p.name}</span>
          </span>
        ))}
      </span>
    </div>
  )
}

/**
 * The bounds card (`kind: bounds`, state `proposed`): what the Captain would
 * steer inside, with Set bounds, Adjust on the wheel and Not now. Answered,
 * it keeps its content and says how.
 */
export function BoundsCard({ bridge, workspace, line }: { bridge: Bridge; workspace: number; line: RouterChatLine }) {
  const agents = useAgents()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [given, setGiven] = useState<string | null>(null)
  const state = given ?? line.state ?? 'proposed'
  const b = line.bounds!
  const answer = async (a: 'set' | 'not_now', x: number) => {
    setBusy(true)
    setError(null)
    try {
      await bridge.api('POST', boundsCardPath(workspace, line.id), { answer: a })
      if (a === 'set') steerSound('pin', x)
      setGiven(a === 'set' ? 'set' : 'declined')
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  const head = state === 'set' ? t('crew bounds · set') : state === 'declined' ? t('crew bounds · not now') : state === 'undone' ? t('crew bounds · undone') : t('crew bounds · proposed')
  return (
    <li className="bounds-card" aria-label={t('Crew bounds')}>
      <p className="bounds-card-head">
        <SteerGlyph size={14} />
        {head}
      </p>
      <Rows b={b} agents={agents} />
      <hr className="bounds-rule-line" />
      <Rules b={b} />
      {state === 'proposed' && (
        <p className="router-actions">
          <button type="button" className="router-pill primary" disabled={busy} onClick={(e) => void answer('set', e.clientX)}>
            {t('Set bounds')}
          </button>
          <button type="button" className="router-pill" disabled={busy} onClick={() => openCrewWheel(b)}>
            {t('Adjust on the wheel · {key}', { key: hint('steer-open') ?? '' })}
          </button>
          <button type="button" className="router-pill" disabled={busy} onClick={(e) => void answer('not_now', e.clientX)}>
            {t('Not now')}
          </button>
        </p>
      )}
      {error && <span className="router-result err">{error}</span>}
    </li>
  )
}

/**
 * A set or undo line (`kind: bounds` without options): "you set the crew's
 * bounds · permission → accept edits · …", the time, and Undo on the newest
 * set while ttyld can still put the previous bounds back.
 */
export function BoundsLine({ line, time, undo }: { line: RouterChatLine; time: string; undo?: () => Promise<boolean> }) {
  const [busy, setBusy] = useState(false)
  const cut = line.text.indexOf(' · ')
  const [lead, rest] = cut < 0 ? [line.text, ''] : [line.text.slice(0, cut), line.text.slice(cut)]
  const undone = line.state === 'undone' && lead.includes('set')
  return (
    <li className={`bounds-line${undone ? ' undone' : ''}`}>
      <SteerGlyph size={14} />
      <span className="bounds-line-text">
        <span className="bounds-ink">{lead}</span>
        {rest}
      </span>
      <span className="bounds-line-time">{undone ? t('undone') : time}</span>
      {undo && (
        <button type="button" className="router-pill" disabled={busy} onClick={(e) => {
            const x = e.clientX
            setBusy(true)
            void undo()
              .then((ok) => ok && steerSound('remove', x))
              .finally(() => setBusy(false))
          }}>
          {t('Undo')}
        </button>
      )}
    </li>
  )
}

// ---- the Captain steering inside the bounds (S4) ----

/** A Captain change stays a card for an hour, while it is the mate's newest and stands; then it is a line. */
export const STEER_CARD_MS = 60 * 60_000
/** A mate the Captain started or closed: the owner may be away for that, so its undo stays a day. */
const CREW_CARD_MS = 24 * STEER_CARD_MS
/** How long this change is a card. */
export const steerCardMs = (line: RouterChatLine) => (line.steer?.field === 'open' ? CREW_CARD_MS : STEER_CARD_MS)

/** The model a timer change goes back to, by its picker name: `Gemini` in "Keep Gemini, wait". */
const backTo = (agents: readonly AgentView[], from: string) => {
  const agent = agents.find((a) => a.id === from || a.models.some((m) => m.id === from))
  return agent?.label.split(/\s+/)[0] ?? from
}

/**
 * One change the Captain made to a mate (`kind: steer`): the mate, from → to,
 * why, the time, and Undo with Pin {mate}, or Keep {model}, wait for a change
 * on a timer. Older, or undone, it is one quiet line. A mate it started or
 * closed (`field: open`) reads "eng-2 started", and its undo says what it does.
 */
export function SteerCard({ bridge, workspace, line, mate, card, time }: { bridge: Bridge; workspace: number; line: RouterChatLine; mate?: MateView; card: boolean; time: string }) {
  const agents = useAgents()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const crew = line.steer?.field === 'open'
  const began = crew && line.steer!.to === 'open'
  const name = crew ? (line.from_label ?? '') : (mate?.name ?? line.to_label ?? '')
  const undone = line.state === 'undone'
  const act = async (call: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await call()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  const undo = (x: number) => act(() => bridge.api('POST', steerUndoPath(workspace, line.id)).then(() => steerSound('remove', x)))
  const pin = () => act(() => bridge.api('PATCH', `/v1/mates/${line.mate_id}`, { pinned: true }))
  const s = line.steer
  const asCard = card && !undone && !!s
  // A card that folds to its line while shown glides into it; one that was always a line just sits.
  const wasCard = useRef(asCard)
  const glide = useRef(false)
  if (wasCard.current && !asCard) glide.current = true
  wasCard.current = asCard
  if (!asCard)
    return (
      <li className={`steer-line${undone ? ' undone' : ''}${glide.current ? ' collapsed' : ''}`} title={line.text}>
        <SteerGlyph />
        <span className="steer-line-text">
          <b>{name}</b> {crew ? (began ? t('started') : t('closed')) : `${line.from_label} → ${line.to_label}`}
          {line.text && <span> · {line.text}</span>}
        </span>
        <span className="steer-line-time">{undone ? t('undone') : time}</span>
      </li>
    )
  const pinned = !!mate?.steer?.pinned
  return (
    <li className="steer-card">
      <p className="steer-card-head">
        <SteerGlyph />
        {mate && <Tile mate={mate} emoji={false} />}
        <b>{name}</b>
        {crew ? (
          <span className="steer-card-to">{began ? t('started') : t('closed')}</span>
        ) : (
          <>
            <span className="dim">{line.from_label}</span>
            <span className="dim" aria-label={t('to')}>
              →
            </span>
            <span className="steer-card-to">{line.to_label}</span>
          </>
        )}
        <span className="steer-card-time">{time}</span>
      </p>
      {line.text && <p className="steer-card-why">{line.text}</p>}
      <p className="router-actions">
        <button type="button" className="router-pill" disabled={busy} onClick={(e) => void undo(e.clientX)}>
          {crew ? (began ? t('Close it') : t('Bring it back')) : t('Undo')}
        </button>
        {crew ? null : s.timer ? (
          <button type="button" className="router-pill" disabled={busy} title={t('Back to it now; it waits for its budget to reset')} onClick={(e) => void undo(e.clientX)}>
            {t('Keep {model}, wait', { model: backTo(agents, s.from) })}
          </button>
        ) : (
          !pinned && (
            <button type="button" className="router-pill" disabled={busy} title={t('The Captain leaves it alone from now on')} onClick={() => void pin()}>
              {t('Pin {mate}', { mate: name })}
            </button>
          )
        )}
      </p>
      {error && <span className="router-result err">{error}</span>}
    </li>
  )
}

/** A Captain change as the mate's own box shows it: "Captain raised effort High → XHigh · bounced twice". */
export const isSteerNote = (text: string) => /^Captain (raised|lowered|switched) /.test(text)

export function SteerNote({ text, time }: { text: string; time: string }) {
  return (
    <div className="msg steer-note" title={time}>
      <SteerGlyph />
      <span>
        <b>{t('Captain')}</b> {text.replace(/^Captain /, '')}
      </span>
      <span className="steer-line-time">{time}</span>
    </div>
  )
}

/**
 * The bounds read-only, for Settings › Workspaces: they are set in the
 * Captain chat, which `onOpen` shows. None set says what that means.
 */
export function BoundsSummary({ bounds, onOpen }: { bounds: Bounds | null; onOpen(): void }) {
  const agents = useAgents()
  return (
    <span className="bounds-summary">
      {bounds ? (
        <span className="bounds-summary-line">
          <span>
            ≤ <span className="bounds-ink">{modeShort(bounds)}</span>
          </span>
          <Cells cells={modeCells(bounds.max_mode)} />
          <span className="bounds-ink">
            {effortShort(bounds.effort_min)} → {effortShort(bounds.effort_max)}
          </span>
          <Cells cells={effortCells(bounds.effort_min, bounds.effort_max)} />
          <span className="bounds-ink">
            {providersOf(bounds.models, agents)
              .filter((p) => p.allowed)
              .map((p) => p.name)
              .join(' ')}
          </span>
          <span>{t('{n} of {total} rules', { n: rulesOn(bounds.rules), total: RULES.length })}</span>
        </span>
      ) : (
        <span className="dim">{t('None: the Captain changes no mate’s settings.')}</span>
      )}
      <button type="button" className="set-link" onClick={onOpen}>
        {t('In the Captain chat')}
      </button>
    </span>
  )
}
