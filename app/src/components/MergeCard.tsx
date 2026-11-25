// The merge card: a mate asks you to merge a reviewed pull request, and ttyl
// merges it only when you say yes (docs/DESIGN.md, "The merge card").

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { MergeView } from '../lib/types.ts'

/** `keys`: this card owns ⌘⏎ (merge) and ⌘⌫ (not yet) in its window. */
export function MergeCard({
  bridge,
  merge,
  name,
  compact,
  keys,
}: {
  bridge: Bridge
  merge: MergeView
  name: string
  compact?: boolean
  keys?: boolean
}) {
  const [declining, setDeclining] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pr = `${merge.repo}#${merge.number}`

  const answer = async (action: 'merge' | 'decline') => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await bridge.api('POST', `/v1/merges/${merge.id}`, action === 'merge' ? { action } : { action, note: note.trim() || null })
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
      if (!e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return
      if (e.key === 'Enter') (e.preventDefault(), void answer('merge'))
      if (e.key === 'Backspace') (e.preventDefault(), setDeclining(true))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (merge.state === 'merged' || merge.state === 'declined') {
    return (
      <div className={`merge-done ${merge.state}`}>
        <span className="tick">{merge.state === 'merged' ? '✓' : '–'}</span>
        <span>
          {merge.state === 'merged' ? 'Merged' : 'Not merged'}{' '}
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
  return (
    <div className={`card merge-card${compact ? ' compact' : ''}`} role="alertdialog" aria-label={`${name} asks you to merge ${pr}`}>
      <div className="head">
        <span className="q merge-q" aria-hidden>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="2.5" cy="2" r="1.2" />
            <circle cx="2.5" cy="8" r="1.2" />
            <circle cx="7.5" cy="8" r="1.2" />
            <path d="M2.5 3.2v3.6M2.5 4.5c0 2 5 1 5 2.3" />
          </svg>
        </span>
        {name} asks you to merge
      </div>
      <div className="call">
        <button className="pr-link mono" onClick={() => bridge.openUrl(merge.url)} title="Open the pull request">
          {pr} ↗
        </button>
      </div>
      {/* Plain text only: the summary comes from the session. */}
      <div className="why">{merge.summary}</div>
      {merge.note && merge.state === 'open' && <div className="why fail">Couldn't merge: {merge.note}</div>}
      {error && <div className="why fail">{error}</div>}
      {declining ? (
        <div className="decline">
          <input
            autoFocus
            placeholder="What should change? (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void answer('decline')
              if (e.key === 'Escape') setDeclining(false)
            }}
          />
          <button className="btn" disabled={busy} onClick={() => answer('decline')}>
            Send back
          </button>
        </div>
      ) : (
        <div className="actions">
          <button className="btn" disabled={busy || merging} onClick={() => setDeclining(true)}>
            Not yet{live && <kbd>⌘⌫</kbd>}
          </button>
          <button className="btn primary" disabled={busy || merging} onClick={() => answer('merge')}>
            {merging ? 'Merging…' : 'Squash and merge'}
            {live && !merging && <kbd>⌘⏎</kbd>}
          </button>
        </div>
      )}
    </div>
  )
}
