// The consolidation pass in the lead's box (docs/PROJECTS-PHASE-3.md, 3.6):
// a line where ttyld asked for it, and while it waits for you, a card with
// the diff. Nothing in the memory changes until you accept.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { typingIn } from '../lib/asks.ts'
import { passCounts } from '../lib/memory-pass.ts'
import { diffRows } from '../lib/pulls.ts'
import type { MemoryChange, MemoryPassView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'

/** Where ttyld's prompt was: what became of the pass. */
export function MemoryPassNote({ pass, time }: { pass: MemoryPassView; time: string }) {
  const n = pass.changes?.length ?? 0
  const text =
    pass.state === 'running'
      ? t('Tidying the project memory…')
      : pass.state === 'proposed'
        ? t('Proposed changes to the project memory')
        : pass.state === 'accepted'
          ? tn(n, 'Accepted {n} change to the project memory', 'Accepted {n} changes to the project memory')
          : pass.state === 'rejected'
            ? t('Rejected the memory changes: nothing changed')
            : t('Nothing in the project memory to tidy')
  return (
    <div className="msg handoff-note" title={time}>
      {text}
    </div>
  )
}

function kindLabel(kind: MemoryChange['kind']): string {
  return kind === 'added' ? t('new') : kind === 'dropped' ? t('dropped') : t('rewritten')
}

/** One file's change, drawn like a pull request's diff. A dropped file starts folded. */
function FileChange({ change }: { change: MemoryChange }) {
  const rows = diffRows(change.diff)
  return (
    <details className="pass-file" open={change.kind !== 'dropped'}>
      <summary>
        <span className="mono">{change.file}</span> <span className={`pass-kind ${change.kind}`}>{kindLabel(change.kind)}</span>
      </summary>
      <div className="pr-diff mono art-diff" role="table" aria-label={t('Changes to {file}', { file: change.file })}>
        {rows.map((r, i) =>
          r.t === 'hunk' || r.t === 'note' ? (
            <div key={i} className="pr-hunk">
              {r.text}
            </div>
          ) : (
            <div key={i} className={`pr-line ${r.t}`} role="row">
              <span className="pr-ln">{r.old ?? ''}</span>
              <span className="pr-ln">{r.new ?? ''}</span>
              <span className="pr-sign">{r.t === 'add' ? '+' : r.t === 'del' ? '−' : ' '}</span>
              <span className="pr-code">{r.text || ' '}</span>
            </div>
          ),
        )}
      </div>
    </details>
  )
}

/** `keys`: this card owns ⌘⏎ (accept) and ⌘⌫ (reject) in its window. */
export function MemoryPassCard({ bridge, pass, name, keys }: { bridge: Bridge; pass: MemoryPassView; name: string; keys: boolean }) {
  const [busy, setBusy] = useState<'accept' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const counts = passCounts(pass)

  const answer = async (action: 'accept' | 'reject') => {
    if (busy) return
    setBusy(action)
    setError(null)
    try {
      await bridge.api('POST', `/v1/memory-passes/${pass.id}`, { action })
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    if (!keys) return
    const onKey = (e: KeyboardEvent) => {
      // In the input bar or a terminal the keys edit text; the bar answers
      // the pass itself, on an empty field (lib/asks.ts).
      if (!e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented || typingIn(e.target)) return
      if (e.key === 'Enter') (e.preventDefault(), void answer('accept'))
      if (e.key === 'Backspace') (e.preventDefault(), void answer('reject'))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="card memory-pass" role="alertdialog" aria-label={t('{name} proposes tidying the project memory', { name })}>
      <div className="head">
        <span className="q" aria-hidden>
          ≡
        </span>
        {t('{name} proposes tidying the project memory', { name })}
      </div>
      <div className="pass-counts">
        {counts.changed > 0 && <span className="chip">{tn(counts.changed, '{n} subject rewritten', '{n} subjects rewritten')}</span>}
        {counts.dropped > 0 && <span className="chip">{tn(counts.dropped, '{n} subject dropped', '{n} subjects dropped')}</span>}
        {counts.added > 0 && <span className="chip">{tn(counts.added, '{n} subject added', '{n} subjects added')}</span>}
      </div>
      <div className="pass-files">
        {(pass.changes ?? []).map((c) => (
          <FileChange key={c.file} change={c} />
        ))}
      </div>
      <div className="why dim">{t('Nothing changes until you accept. Old versions stay in the memory folder’s git.')}</div>
      {error && <div className="why fail">{error}</div>}
      <div className="actions">
        <button className="btn" disabled={busy !== null} onClick={() => void answer('reject')}>
          {t('Reject')}
          {keys && <kbd>⌘⌫</kbd>}
        </button>
        <button className="btn primary" disabled={busy !== null} onClick={() => void answer('accept')}>
          {busy === 'accept' ? t('Accepting…') : t('Accept')}
          {keys && <kbd>⌘⏎</kbd>}
        </button>
      </div>
    </div>
  )
}
