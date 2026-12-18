// The merge card: a mate asks you to merge a reviewed pull request, and ttyl
// merges it only when you say yes (docs/DESIGN.md, "The merge card").

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { cardKey } from '../lib/asks.ts'
import { mergeStats, mergeStatus, mergeTitle } from '../lib/merge-facts.ts'
import { live as isLive, setChoice, setMark } from '../lib/merge-set.ts'
import type { MergeMethod, MergeScope, MergeView, SetPr } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { keyLabel } from '../lib/keys.ts'

/** The pull requests of a merge set, each with its green dot. */
function SetList({ bridge, set }: { bridge: Bridge; set: SetPr[] }) {
  return (
    <ul className="merge-set" aria-label={t('Pull requests in this set')}>
      {set.map((p) => {
        const mark = setMark(p)
        return (
          <li key={`${p.repo}#${p.number}`}>
            <span className={`dot ${mark.tone}`} title={mark.label} aria-label={mark.label}>
              {mark.glyph}
            </span>
            <button className="pr-link mono" onClick={() => bridge.openUrl(p.url)}>
              {p.repo}#{p.number}
            </button>
            {p.title && <span className="dim">{p.title}</span>}
          </li>
        )
      })}
    </ul>
  )
}

/** `keys`: this card owns Mod+Enter (merge) and Mod+Backspace (not yet) in its window.
 * "Not yet" declines in one step; "Send back with a note…" opens the field. */
export function MergeCard({
  bridge,
  merge,
  name,
  compact,
  slim,
  keys,
}: {
  bridge: Bridge
  merge: MergeView
  name: string
  compact?: boolean
  /** The router chat's slim card; `compact` alone (the team stand-up) keeps the full one. */
  slim?: boolean
  keys?: boolean
}) {
  const [declining, setDeclining] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A merge commit unless the owner picks another.
  const [method, setMethod] = useState<MergeMethod>('merge')
  const pr = `${merge.repo}#${merge.number}`

  const choice = setChoice(merge)
  const set = merge.set ?? []
  const open = set.filter(isLive).length
  // Mod+Enter does the safe thing: merge when everything is green, else wait.
  const primary: MergeScope | undefined = choice === 'lone' ? undefined : choice === 'ready' ? 'all' : choice === 'waiting' ? undefined : 'wait'

  const answer = async (action: 'merge' | 'decline', scope?: MergeScope, withNote = false) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await bridge.api(
        'POST',
        `/v1/merges/${merge.id}`,
        action === 'merge' ? { action, method, ...(scope ? { scope } : {}) } : { action, note: (withNote && note.trim()) || null },
      )
      setDeclining(false)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  const live = keys && merge.state === 'open' && !declining
  useEffect(() => {
    if (!live) return
    const onKey = (e: KeyboardEvent) => {
      const k = cardKey(e)
      if (k === 'yes' && choice !== 'waiting') (e.preventDefault(), void answer('merge', primary))
      if (k === 'no') (e.preventDefault(), void answer('decline'))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (merge.state === 'merged' || merge.state === 'declined') {
    return (
      <div className={`merge-done ${merge.state}`}>
        <span className="tick">{merge.state === 'merged' ? '✓' : '–'}</span>
        <span>
          {merge.state === 'merged' ? t('Merged') : t('Not merged')}{' '}
          <button className="pr-link mono" onClick={() => bridge.openUrl(merge.url)}>
            {pr}
          </button>
          {merge.state === 'merged' && merge.note && <span className="dim mono"> {merge.note.slice(0, 7)}</span>}
          {merge.state === 'declined' && merge.note && <span className="dim">: {merge.note}</span>}
        </span>
      </div>
    )
  }

  const merging = merge.state === 'merging'
  // The router chat's card (R3 frame 4): header, one question, the pull requests of a set,
  // one line with the method, one row of three actions. A set's other choices sit on a quiet
  // line under the row, so the column never wraps into four rows of buttons.
  if (slim) {
    const { title, rest } = mergeTitle(merge)
    const status = mergeStatus(merge)
    const stats = mergeStats(merge)
    return (
      <div className="card merge-card slim" role="alertdialog" aria-label={t('{name} asks you to merge {pr}', { name, pr })}>
        <div className="slim-head">
          <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
            <circle cx="2.5" cy="2" r="1.2" />
            <circle cx="2.5" cy="8" r="1.2" />
            <circle cx="7.5" cy="8" r="1.2" />
            <path d="M2.5 3.2v3.6M2.5 4.5c0 2 5 1 5 2.3" />
          </svg>
          <b>{name}</b>
          <span className="dim">· {status ?? t('asks you to merge')}</span>
        </div>
        <p className="slim-q">
          {set.length > 0
            ? t('Merge {n} pull requests together?', { n: set.length })
            : title
              ? t('Merge #{n} {title}?', { n: merge.number, title })
              : t('Merge #{n}?', { n: merge.number })}
        </p>
        {set.length === 0 && rest && (
          <p className="slim-rest dim" title={merge.summary}>
            {rest}
          </p>
        )}
        {set.length > 0 && <SetList bridge={bridge} set={set} />}
        <div className="slim-line dim">
          {set.length === 0 && (
            <>
              <button className="pr-link mono" onClick={() => bridge.openUrl(merge.url)} title={t('Open the pull request')}>
                {pr}
              </button>
              <span>·</span>
            </>
          )}
          {set.length === 0 && stats && (
            <>
              <span className="slim-stats">{stats}</span>
              <span>·</span>
            </>
          )}
          <select className="merge-method" value={method} disabled={busy || merging} onChange={(e) => setMethod(e.target.value as MergeMethod)} aria-label={t('Merge method')}>
            <option value="merge">{t('Merge commit')}</option>
            <option value="squash">{t('Squash and merge')}</option>
            <option value="rebase">{t('Rebase and merge')}</option>
          </select>
        </div>
        {merge.state === 'open' && merge.note && (
          <div className={`why${set.length > 0 && !merge.note.includes('refused') ? ' dim' : ' fail'}`}>
            {set.length > 0 ? merge.note : t("Couldn't merge: {note}", { note: merge.note })}
          </div>
        )}
        {choice === 'waiting' && merge.state === 'open' && <div className="why dim">{t('Waiting until every one is green. ttyl merges them all then.')}</div>}
        {error && <div className="why fail">{error}</div>}
        <div className="slim-actions">
          {primary || set.length === 0 ? (
            <button className="btn primary" disabled={busy || merging} onClick={() => answer('merge', primary)}>
              {merging ? t('Merging…') : choice === 'ready' ? t('Merge all {n}', { n: open }) : choice === 'lone' ? t('Merge') : t('Wait until all are green')}
            </button>
          ) : null}
          <button className="btn" disabled={busy || merging} onClick={() => answer('decline')}>
            {t('Not yet')}
          </button>
          <button className="btn" onClick={() => bridge.openUrl(`${merge.url}/files`)}>
            {t('Open the diff')}
          </button>
        </div>
        {set.length > 0 && !merging && choice !== 'ready' && (
          <div className="slim-more dim">
            {choice === 'mixed' && (
              <button className="btn link" disabled={busy} onClick={() => answer('merge', 'green')}>
                {t('Merge the green ones now')}
              </button>
            )}
            <button className="btn link" disabled={busy} onClick={() => answer('merge', 'all')}>
              {t('Merge all anyway')}
            </button>
          </div>
        )}
      </div>
    )
  }
  return (
    <div className={`card merge-card${compact ? ' compact' : ''}`} role="alertdialog" aria-label={t('{name} asks you to merge {pr}', { name, pr })}>
      <div className="head">
        <span className="q merge-q" aria-hidden>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="2.5" cy="2" r="1.2" />
            <circle cx="2.5" cy="8" r="1.2" />
            <circle cx="7.5" cy="8" r="1.2" />
            <path d="M2.5 3.2v3.6M2.5 4.5c0 2 5 1 5 2.3" />
          </svg>
        </span>
        {t('{name} asks you to merge', { name })}
      </div>
      <div className="call">
        <button className="pr-link mono" onClick={() => bridge.openUrl(merge.url)} title={t('Open the pull request')}>
          {pr} ↗
        </button>
      </div>
      {/* Plain text only: the summary comes from the session. */}
      <div className="why">{merge.summary}</div>
      {set.length > 0 && <SetList bridge={bridge} set={set} />}
      {merge.note && merge.state === 'open' && (
        // A set's note says what merged and what is left; red only when
        // GitHub refused one.
        <div className={`why${set.length > 0 && !merge.note.includes('refused') ? ' dim' : ' fail'}`}>
          {set.length > 0 ? merge.note : t("Couldn't merge: {note}", { note: merge.note })}
        </div>
      )}
      {choice === 'waiting' && merge.state === 'open' && (
        <div className="why dim">{t('Waiting until every one is green. ttyl merges them all then.')}</div>
      )}
      {(choice === 'mixed' || choice === 'none') && merge.state === 'open' && !merge.note && (
        <div className="why dim">{choice === 'mixed' ? t('Only some of these are green.') : t('None of these is green yet.')}</div>
      )}
      {error && <div className="why fail">{error}</div>}
      {declining ? (
        <div className="decline">
          <input
            autoFocus
            placeholder={t('What should change? (optional)')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void answer('decline', undefined, true)
              if (e.key === 'Escape') setDeclining(false)
            }}
          />
          <button className="btn" disabled={busy} onClick={() => answer('decline', undefined, true)}>
            {t('Send back')}
          </button>
        </div>
      ) : (
        <div className="actions">
          <div className="merge-no">
            <button className="btn" disabled={busy || merging} onClick={() => answer('decline')}>
              {t('Not yet')}{live && <kbd>{keyLabel('Mod+Backspace')}</kbd>}
            </button>
            <button className="btn link" disabled={busy || merging} onClick={() => setDeclining(true)}>
              {t('Send back with a note…')}
            </button>
          </div>
          <select
            className="merge-method"
            value={method}
            disabled={busy || merging}
            onChange={(e) => setMethod(e.target.value as MergeMethod)}
            aria-label={t('Merge method')}
          >
            <option value="merge">{t('Merge commit')}</option>
            <option value="squash">{t('Squash and merge')}</option>
            <option value="rebase">{t('Rebase and merge')}</option>
          </select>
          {choice === 'lone' || choice === 'ready' ? (
            <button className="btn primary" disabled={busy || merging} onClick={() => answer('merge', primary)}>
              {merging ? t('Merging…') : choice === 'ready' ? t('Merge all {n}', { n: open }) : t('Merge')}
              {live && !merging && <kbd>{keyLabel('Mod+Enter')}</kbd>}
            </button>
          ) : merging ? (
            <button className="btn primary" disabled>
              {t('Merging…')}
            </button>
          ) : (
            <div className="merge-choices">
              {choice === 'mixed' && (
                <button className="btn" disabled={busy} onClick={() => answer('merge', 'green')}>
                  {t('Merge the green ones now')}
                </button>
              )}
              <button className="btn" disabled={busy} onClick={() => answer('merge', 'all')}>
                {t('Merge all anyway')}
              </button>
              {choice !== 'waiting' && (
                <button className="btn primary" disabled={busy} onClick={() => answer('merge', 'wait')}>
                  {t('Wait until all are green')}
                  {live && <kbd>{keyLabel('Mod+Enter')}</kbd>}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
