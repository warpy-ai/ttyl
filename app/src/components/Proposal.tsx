// The proposal card: the router, or a mate's handoff to a name nobody has,
// proposes a new mate, and nothing starts until you say so
// (docs/PROJECTS-PHASE-4.md, 4.6). An import into a project with no mate
// proposes its team the same way, one card per mate, with no message to
// give anyone (docs/PROJECTS-PHASE-5.md, 5.7). It sits above the input
// bar's field.

import type { MouseEvent } from 'react'
import { Glyph } from '../lib/glyphs.tsx'
import { givable, offerLine, proposalLine } from '../lib/routing.ts'
import type { MateView, RouteView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

/**
 * `from` is the mate whose handoff it is; `project` names the proposal's
 * project. `keys`: ⏎, 1–9 and Esc act on it now (the field is empty), so
 * the buttons show them.
 */
export function Proposal({
  r,
  from,
  project,
  keys,
  onAccept,
  onGive,
  onBack,
}: {
  r: RouteView
  from?: MateView
  project: string
  keys: boolean
  onAccept(): void
  onGive(): void
  onBack(): void
}) {
  const keep = (e: MouseEvent) => e.preventDefault()
  if (r.state === 'asking') return <WhichMate r={r} keys={keys} onGive={onGive} onBack={onBack} keep={keep} />
  const p = r.decision && 'propose' in r.decision ? r.decision.propose : null
  if (!p) return null
  const handoff = !!r.from
  const give = givable(r)
  const line = give ? proposalLine(r) : offerLine(r, project)
  // Your own message, or the sender's task when its role says something else.
  const said = r.text && r.text !== p.role ? r.text : null
  return (
    <div className="ask-strip proposal glass" role="alertdialog" aria-label={t('A new mate waits for you')}>
      {handoff && (
        <span className="who">
          {from && <Glyph slot={from.slot} size={14} />} {from ? (from.name ?? `#${from.number}`) : t('a closed mate')}
        </span>
      )}
      <span className="what" title={line}>
        {handoff ? t('proposes a {line}', { line }) : line}
      </span>
      <button
        className="chip answer"
        onMouseDown={keep}
        onClick={onBack}
        title={give ? (handoff ? t('Nobody gets the task, and the mate hears so') : t('Your message goes back in the field')) : t('No mate starts')}
      >
        {keys && <kbd className="key">Esc</kbd>}
        {handoff || !give ? t('Decline') : t('Put back')}
      </button>
      {give && (
        <button className="chip answer" onMouseDown={keep} onClick={onGive} title={t('Give it to a mate there is instead')}>
          {keys && <kbd className="key">1–9</kbd>}
          {t('Give to…')}
        </button>
      )}
      <button className="chip answer primary" onMouseDown={keep} onClick={onAccept}>
        {keys && <kbd className="key">⏎</kbd>}
        {t('Start {name}', { name: p.name })}
      </button>
      {said && <span className="said">“{said}”</span>}
    </div>
  )
}

/** Settings → Router "Ask me which mate": the router couldn't decide, so the message waits for your pick. */
function WhichMate({ r, keys, onGive, onBack, keep }: { r: RouteView; keys: boolean; onGive(): void; onBack(): void; keep(e: MouseEvent): void }) {
  const why = r.why === 'timeout' ? t('the Captain timed out') : r.why
  return (
    <div className="ask-strip proposal glass" role="alertdialog" aria-label={t('Which mate should get it?')}>
      <span className="what" title={why ?? undefined}>
        {t('Which mate should get it?')}
      </span>
      <button className="chip answer" onMouseDown={keep} onClick={onBack} title={t('Your message goes back in the field')}>
        {keys && <kbd className="key">Esc</kbd>}
        {t('Put back')}
      </button>
      <button className="chip answer primary" onMouseDown={keep} onClick={onGive} title={t('Give it to a mate there is instead')}>
        {keys && <kbd className="key">1–9</kbd>}
        {t('Give to…')}
      </button>
      {r.text && <span className="said">“{r.text}”</span>}
    </div>
  )
}
