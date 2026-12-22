// Changes this turn (#840) in the box's side panel: what the turn did to the
// mate's worktrees, one card per file with its diff, and a revert for each
// behind a confirm. ttyld takes git snapshots at the turn's start and end
// (core/turn_changes.rs); the list is capped in files and bytes.
//
// Paths and diff text come from the mate's files: rendered as text.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { FileChange, TurnChanges } from '../lib/types.ts'
import { changesPath, fileKey, revertPath, revertWords, totalsLine } from '../lib/changes.ts'
import { diffRows } from '../lib/pulls.ts'
import { t, tn } from '../lib/i18n/index.ts'

const WORD = { added: 'A', modified: 'M', deleted: 'D' } as const

function File({ f, running, onRevert }: { f: FileChange; running?: boolean; onRevert?: (f: FileChange) => Promise<string | null> }) {
  const [open, setOpen] = useState(f.additions + f.deletions <= 120)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const rows = f.patch ? diffRows(f.patch) : []
  const slash = f.path.lastIndexOf('/')
  const go = async () => {
    setBusy(true)
    setError(await onRevert?.(f) ?? null)
    setBusy(false)
    setConfirming(false)
  }
  return (
    <div className="pr-file">
      <button className="pr-file-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="pr-chev">{open ? '▾' : '▸'}</span>
        <span className={`pr-fstat ${f.status === 'added' ? 'added' : f.status === 'deleted' ? 'removed' : ''}`}>{WORD[f.status]}</span>
        <span className="mono pr-path" title={f.root === '.' ? f.path : `${f.root}/${f.path}`}>
          {slash >= 0 && <span className="dim">{f.path.slice(0, slash + 1)}</span>}
          {f.path.slice(slash + 1)}
        </span>
        <span className="mono pr-delta">
          {f.additions > 0 && <span className="add">+{f.additions}</span>} {f.deletions > 0 && <span className="del">−{f.deletions}</span>}
        </span>
      </button>
      {open && (
        <>
          {f.binary ? (
            <div className="pr-hunk">{t('Binary file')}</div>
          ) : rows.length ? (
            <div className="pr-diff mono art-diff">
              {rows.map((r, i) =>
                r.t === 'hunk' || r.t === 'note' ? (
                  <div key={i} className="pr-hunk">{r.text}</div>
                ) : (
                  <div key={i} className={`pr-line ${r.t}`}>
                    <span className="pr-ln">{r.old ?? ''}</span>
                    <span className="pr-ln">{r.new ?? ''}</span>
                    <span className="pr-sign">{r.t === 'add' ? '+' : r.t === 'del' ? '−' : ' '}</span>
                    <span className="pr-code">{r.text || ' '}</span>
                  </div>
                ),
              )}
              {f.cut && <div className="pr-hunk">{t('Cut to fit; the file has the rest')}</div>}
            </div>
          ) : (
            <div className="pr-hunk">{f.cut ? t('Too large to show here') : t('No lines changed')}</div>
          )}
          <div className="changes-foot">
            {confirming ? (
              <>
                <span>{revertWords(f)}</span>
                <button className="btn" autoFocus disabled={busy} onClick={() => setConfirming(false)}>
                  {t('Keep it')}
                </button>
                <button className="btn danger" disabled={busy} onClick={() => void go()}>
                  {f.status === 'added' ? t('Delete') : t('Put back')}
                </button>
              </>
            ) : running || !onRevert ? null : (
              <button className="btn" onClick={() => (setError(null), setConfirming(true))}>
                {t('Revert')}
              </button>
            )}
            {error && <span className="changes-error">{error}</span>}
          </div>
        </>
      )}
    </div>
  )
}

type ChangesSource = { mateId: string; turn: string; readPath?: never; live?: never } | { readPath: string; live: boolean; mateId?: never; turn?: never }

export function ChangesTab({ bridge, mateId, turn, readPath, live }: { bridge: Bridge } & ChangesSource) {
  const path = readPath ?? changesPath(mateId!, turn!)
  const [data, setData] = useState<TurnChanges | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [gone, setGone] = useState<Set<string>>(new Set())
  const load = async () => {
    try {
      setData(await bridge.api<TurnChanges>('GET', path))
      setError(null)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }
  useEffect(() => {
    setData(null)
    setGone(new Set())
    void load()
  }, [path, live])
  // While the turn runs the list follows it.
  const running = data?.running
  useEffect(() => {
    if (!running && !live) return
    const id = setInterval(() => void load(), 4000)
    return () => clearInterval(id)
  }, [running, live, path])
  const revert = async (f: FileChange): Promise<string | null> => {
    try {
      await bridge.api('POST', revertPath(mateId!, turn!), { root: f.root, path: f.path })
      setGone((g) => new Set(g).add(fileKey(f)))
      return null
    } catch (e) {
      return String((e as Error).message ?? e)
    }
  }
  if (error && !data) return <div className="sub-body"><div className="sub-live">{error}</div></div>
  if (!data) return <div className="sub-body"><div className="sub-live">{t('Reading…')}</div></div>
  const files = data.files.filter((f) => !gone.has(fileKey(f)))
  return (
    <div className="sub-body changes">
      <div className="art-changes-head">
        {data.unknown
          ? t('No snapshot of this turn: it began before ttyl started watching.')
          : files.length
            ? `${data.running ? t('So far this turn: ') : ''}${totalsLine(files.length, files.reduce((n, f) => n + f.additions, 0), files.reduce((n, f) => n + f.deletions, 0))}`
            : t('This turn changed no files.')}
      </div>
      {files.map((f) => (
        <File key={fileKey(f)} f={f} running={data.running} onRevert={readPath ? undefined : revert} />
      ))}
      {data.more > 0 && <div className="art-changes-head">{tn(data.more, '1 more file not shown', '{n} more files not shown')}</div>}
    </div>
  )
}
