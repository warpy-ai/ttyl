// A pull request in the box's side panel (docs/DESIGN.md, "Pull request
// tab"): what it is and whether it can merge, its files as diffs you can
// leave line notes on for the mate, and its conversation with the owner's
// comment, review and merge. ttyld reads GitHub (github/pulls.rs).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { Refs } from '../lib/refs.ts'
import type { PullDetail, PullEvent, PullFile } from '../lib/types.ts'
import {
  ago,
  checksLine,
  checkTone,
  diffRows,
  notesMessage,
  pullPath,
  readiness,
  type LineNote,
  markIssue,
} from '../lib/pulls.ts'
import { Reply } from './Reply.tsx'
import { IssueTab } from './IssueTab.tsx'
import { t, tn } from '../lib/i18n/index.ts'
import { keyLabel, modDown } from '../lib/keys.ts'

/** Who a tab's words go to. */
export interface Recipient {
  name: string
  /** Rejects when it could not be sent. */
  send(text: string): Promise<unknown>
}

type View = 'summary' | 'files' | 'conversation'

const STATE_WORD = { open: t('Open'), draft: t('Draft'), merged: t('Merged'), closed: t('Closed') } as const

/** Reads the pull request, again every minute while it is open. */
function usePull(bridge: Bridge, repo: string, n: number) {
  const [pr, setPr] = useState<PullDetail | null>(null)
  const [error, setError] = useState<{ text: string; missing: boolean } | null>(null)
  const [loading, setLoading] = useState(true)
  const load = async () => {
    setLoading(true)
    try {
      setPr(await bridge.api<PullDetail>('GET', pullPath(repo, n)))
      setError(null)
    } catch (e) {
      const text = String((e as Error).message ?? e)
      const missing = /isn't a pull request|not found|404/i.test(text)
      if (missing) markIssue(`${repo}#${n}`)
      setError({ text, missing })
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    setPr(null)
    void load()
  }, [repo, n])
  const live = pr?.state === 'open' || pr?.state === 'draft'
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => void load(), 60_000)
    return () => clearInterval(timer)
  }, [live, repo, n])
  return { pr, setPr, error, loading, reload: load }
}

export function PullTab({
  bridge,
  repo,
  n,
  to,
  refs,
}: {
  bridge: Bridge
  repo: string
  n: number
  /** Whose panel it is, a mate or the Captain: line notes and "fix the checks" go to it. */
  to: Recipient
  refs?: Refs
}) {
  const { pr, setPr, error, loading, reload } = usePull(bridge, repo, n)
  const [view, setView] = useState<View>('summary')
  const [notes, setNotes] = useState<LineNote[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [actError, setActError] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const ghUrl = pr?.url ?? `https://github.com/${repo}/pull/${n}`
  const openGh = () => void bridge.openUrl(ghUrl).catch(() => {})

  /** Runs one of the owner's actions; the answer is the pull request again. */
  const act = async (what: string, path: string, body: unknown) => {
    setBusy(what)
    setActError(null)
    try {
      setPr(await bridge.api<PullDetail>('POST', path, body))
      return true
    } catch (e) {
      setActError(String((e as Error).message ?? e))
      return false
    } finally {
      setBusy(null)
    }
  }
  const tell = async (text: string, what: string) => {
    setActError(null)
    try {
      await to.send(text)
      setSent(what)
      setTimeout(() => setSent(null), 2500)
      return true
    } catch (e) {
      setActError(String((e as Error).message ?? e))
      return false
    }
  }

  // GitHub numbers issues and pull requests alike: not a pull request
  // means it is probably an issue.
  if (!pr && error?.missing) return <IssueTab bridge={bridge} repo={repo} n={n} to={to} refs={refs} />
  if (!pr) {
    return (
      <div className="sub-body pr-empty">
        {loading && !error ? (
          <div className="sub-live">{t('Reading {ref} from GitHub…', { ref: `${repo}#${n}` })}</div>
        ) : (
          <>
            <div className="sub-error">
              {error?.missing ? t("{ref} isn't a pull request ttyl can see. It may be an issue, or a private repository the ttyl app isn't installed on.", { ref: `${repo}#${n}` }) : error?.text}
            </div>
            <div className="pr-row">
              <button className="pr-btn" onClick={() => void bridge.openUrl(`https://github.com/${repo}/issues/${n}`).catch(() => {})}>
                {t('Open on GitHub ↗')}
              </button>
              {!error?.missing && (
                <button className="pr-btn" onClick={() => void reload()}>
                  {t('Try again')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    )
  }

  const ready = readiness(pr)
  const failing = pr.checks.filter((c) => checkTone(c) === 'bad')
  const talk = pr.timeline.length
  return (
    <>
      <div className="sub-meta pr-meta">
        <span className={`pr-state ${pr.state}`}>{STATE_WORD[pr.state]}</span>
        <span className="mono" title={t('{head} into {base}', { head: pr.head, base: pr.base })}>
          {pr.head} → {pr.base}
        </span>
        <span className="mono pr-delta">
          <span className="add">+{pr.additions}</span> <span className="del">−{pr.deletions}</span>
        </span>
        <span style={{ flex: 1 }} />
        <button className="link" title={t('Read it again from GitHub')} onClick={() => void reload()} disabled={loading}>
          {loading ? t('refreshing') : t('refresh')}
        </button>
        <button className="link" title={ghUrl} onClick={openGh}>
          GitHub ↗
        </button>
      </div>
      <div className="pr-views" role="tablist">
        {(
          [
            ['summary', t('Summary')],
            ['files', t('Files {n}', { n: pr.changed_files || pr.files.length })],
            ['conversation', talk ? t('Conversation {n}', { n: talk }) : t('Conversation')],
          ] as const
        ).map(([v, word]) => (
          <button key={v} role="tab" aria-selected={view === v} className={`pr-view${view === v ? ' on' : ''}`} onClick={() => setView(v)}>
            {word}
            {v === 'files' && notes.length > 0 && <span className="pr-badge">{notes.length}</span>}
          </button>
        ))}
      </div>
      <div className="sub-body pr-body">
        {view === 'summary' && (
          <>
            <div className="pr-title">
              {pr.title} <span className="dim mono">#{pr.number}</span>
            </div>
            <div className="pr-by dim">
              {pr.author ? `${pr.author} · ` : ''}
              {tn(pr.commits, '{n} commit', '{n} commits')} · {tn(pr.changed_files, '{n} file', '{n} files')}
              {pr.updated_at ? ` · ${t('updated {time} ago', { time: ago(pr.updated_at) })}` : ''}
            </div>
            <div className={`pr-ready ${ready.tone}`}>
              <span className="pr-light" />
              {ready.text}
            </div>
            <div className="sub-card">
              <div className="sub-label">{t('Checks')} · {checksLine(pr.checks)}</div>
              {pr.checks.map((c, i) => (
                <button key={`${c.name}-${i}`} className="pr-check" disabled={!c.url} title={c.url ?? undefined} onClick={() => c.url && void bridge.openUrl(c.url).catch(() => {})}>
                  <span className={`pr-light ${checkTone(c)}`} />
                  <span className="pr-check-name">{c.name}</span>
                  <span className="dim">{c.status === 'completed' ? c.conclusion ?? t('done') : c.status.replace('_', ' ')}</span>
                </button>
              ))}
              {failing.length > 0 && (pr.state === 'open' || pr.state === 'draft') && (
                <button
                  className="pr-btn"
                  title={t('Send {name} the failing checks and ask it to fix them', { name: to.name })}
                  onClick={() =>
                    void tell(
                      t('The checks on {ref} are failing: {checks}. Read their logs, fix the cause on `{branch}`, push, and tell me what it was.', {
                        ref: `${pr.repo}#${pr.number}`,
                        checks: failing.map((c) => `\`${c.name}\``).join(', '),
                        branch: pr.head,
                      }),
                      'checks',
                    )
                  }
                >
                  {sent === 'checks' ? t('Sent to {name}', { name: to.name }) : t('Ask {name} to fix the checks', { name: to.name })}
                </button>
              )}
            </div>
            {pr.body.trim() ? (
              <div className="sub-reply pr-desc">
                <Reply text={pr.body} html={pr.body_html} github fresh={false} refs={refs} />
              </div>
            ) : (
              <div className="dim">{t('No description.')}</div>
            )}
            {pr.state === 'open' && <MergeBox pr={pr} busy={busy} onMerge={(method) => act('merge', pullPath(pr.repo, pr.number, 'merge'), { method })} />}
          </>
        )}
        {view === 'files' &&
          (pr.files.length ? (
            pr.files.map((f) => (
              <FileDiff
                key={f.path}
                file={f}
                notes={notes.filter((x) => x.path === f.path)}
                onNote={(note) => setNotes((all) => [...all, note])}
                onDrop={(note) => setNotes((all) => all.filter((x) => x !== note))}
              />
            ))
          ) : (
            <div className="dim">{t('No files.')}</div>
          ))}
        {view === 'conversation' && (
          <>
            {pr.timeline.length === 0 && <div className="dim">{t('No comments or reviews yet.')}</div>}
            {pr.timeline.map((e, i) => (
              <TimelineCard key={i} e={e} refs={refs} onOpen={(url) => void bridge.openUrl(url).catch(() => {})} />
            ))}
          </>
        )}
      </div>
      {view === 'files' && notes.length > 0 && (
        <div className="sub-foot pr-notes-foot">
          <button
            className="pr-btn primary"
            onClick={async () => {
              if (await tell(notesMessage(pr.repo, pr.number, notes), 'notes')) setNotes([])
            }}
          >
            {tn(notes.length, 'Send {n} note to {name}', 'Send {n} notes to {name}', { name: to.name })}
          </button>
          <button className="link" onClick={() => setNotes([])}>
            {t('discard')}
          </button>
        </div>
      )}
      {sent === 'notes' && <div className="sub-foot dim">{t('Notes sent to {name}.', { name: to.name })}</div>}
      {actError && <div className="sub-foot sub-error">{actError}</div>}
      {view === 'conversation' &&
        (pr.can_act ? (
          <ReviewBox
            busy={busy}
            open={pr.state === 'open' || pr.state === 'draft'}
            onComment={(body) => act('comment', pullPath(pr.repo, pr.number, 'comment'), { body })}
            onReview={(event, body) => act(event, pullPath(pr.repo, pr.number, 'review'), { event, body })}
          />
        ) : (
          <SignInHint bridge={bridge} />
        ))}
      {view === 'summary' && !pr.can_act && pr.state === 'open' && <SignInHint bridge={bridge} />}
    </>
  )
}

function SignInHint({ bridge }: { bridge: Bridge }) {
  return (
    <div className="sub-foot dim pr-hint">
      {t('Sign in to GitHub to comment, review or merge here.')}{' '}
      <button className="link" onClick={() => void bridge.showManage('workspaces').catch(() => {})}>
        {t('Sign in')}
      </button>
    </div>
  )
}

function MergeBox({ pr, busy, onMerge }: { pr: PullDetail; busy: string | null; onMerge(method: string): Promise<boolean> }) {
  const [method, setMethod] = useState('merge')
  const [sure, setSure] = useState(false)
  if (!pr.can_act) return null
  const blocked = pr.mergeable === false || pr.mergeable_state === 'dirty' || pr.mergeable_state === 'blocked'
  return (
    <div className="pr-merge">
      <select value={method} onChange={(e) => setMethod(e.target.value)} aria-label={t('Merge method')}>
        <option value="merge">{t('Merge commit')}</option>
        <option value="squash">{t('Squash and merge')}</option>
        <option value="rebase">{t('Rebase and merge')}</option>
      </select>
      {sure ? (
        <>
          <button className="pr-btn primary" disabled={busy != null} onClick={async () => (await onMerge(method), setSure(false))}>
            {busy === 'merge' ? t('Merging…') : t('Merge into {base}', { base: pr.base })}
          </button>
          <button className="link" onClick={() => setSure(false)}>
            {t('cancel')}
          </button>
        </>
      ) : (
        <button className="pr-btn" disabled={blocked} title={blocked ? t('GitHub says it can’t merge yet') : undefined} onClick={() => setSure(true)}>
          {t('Merge…')}
        </button>
      )}
    </div>
  )
}

function ReviewBox({
  busy,
  open,
  onComment,
  onReview,
}: {
  busy: string | null
  open: boolean
  onComment(body: string): Promise<boolean>
  onReview(event: 'approve' | 'request_changes', body: string): Promise<boolean>
}) {
  const [text, setText] = useState('')
  const run = async (f: () => Promise<boolean>) => {
    if (await f()) setText('')
  }
  return (
    <div className="sub-foot">
      <div className="sub-input">
        <textarea
          rows={2}
          value={text}
          placeholder={t('Comment on GitHub as you…')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (modDown(e) || e.ctrlKey) && text.trim()) (e.preventDefault(), void run(() => onComment(text)))
          }}
        />
      </div>
      <div className="pr-row">
        <button className="pr-btn" disabled={!text.trim() || busy != null} onClick={() => void run(() => onComment(text))} title={keyLabel('Mod+Enter')}>
          {busy === 'comment' ? t('Sending…') : t('Comment')}
        </button>
        {open && (
          <>
            <span style={{ flex: 1 }} />
            <button className="pr-btn" disabled={!text.trim() || busy != null} onClick={() => void run(() => onReview('request_changes', text))}>
              {t('Request changes')}
            </button>
            <button className="pr-btn ok" disabled={busy != null} onClick={() => void run(() => onReview('approve', text))}>
              {busy === 'approve' ? t('Approving…') : t('Approve')}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

const VERDICT: Record<string, string> = {
  approved: t('approved'),
  changes_requested: t('asked for changes'),
  commented: t('reviewed'),
  dismissed: t('review dismissed'),
}

function TimelineCard({ e, refs, onOpen }: { e: PullEvent; refs?: Refs; onOpen(url: string): void }) {
  const what = e.kind === 'review' ? VERDICT[e.state ?? ''] ?? t('reviewed') : e.kind === 'line' ? t('on') : t('commented')
  return (
    <div className={`sub-card pr-event pr-ev-${e.kind} pr-ev-${e.state ?? "none"}`}>
      <div className="pr-event-head">
        <span className="pr-author">{e.author ?? t('someone')}</span>
        <span className="dim">{what}</span>
        {e.kind === 'line' && e.path && (
          <span className="mono pr-where">
            {e.path}
            {e.line ? `:${e.line}` : ''}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {e.url ? (
          <button className="link dim" title={t('Open on GitHub')} onClick={() => onOpen(e.url!)}>
            {ago(e.created_at)}
          </button>
        ) : (
          <span className="dim">{ago(e.created_at)}</span>
        )}
      </div>
      {e.body.trim() && (
        <div className="sub-reply">
          <Reply text={e.body} html={e.body_html} github fresh={false} refs={refs} />
        </div>
      )}
    </div>
  )
}

const FILE_WORD: Record<string, string> = { added: 'A', removed: 'D', renamed: 'R', copied: 'C', modified: 'M', changed: 'M' }

/** One file's diff. Click a line to leave the mate a note on it. */
function FileDiff({
  file,
  notes,
  onNote,
  onDrop,
}: {
  file: PullFile
  notes: LineNote[]
  onNote(n: LineNote): void
  onDrop(n: LineNote): void
}) {
  // Big diffs start folded, like GitHub.
  const [open, setOpen] = useState(file.additions + file.deletions <= 400)
  const [at, setAt] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const rows = file.patch ? diffRows(file.patch) : []
  const slash = file.path.lastIndexOf('/')
  return (
    <div className="pr-file">
      <button className="pr-file-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="pr-chev">{open ? '▾' : '▸'}</span>
        <span className={`pr-fstat ${file.status}`}>{FILE_WORD[file.status] ?? 'M'}</span>
        <span className="mono pr-path" title={file.previous_path ? `${file.previous_path} → ${file.path}` : file.path}>
          {slash >= 0 && <span className="dim">{file.path.slice(0, slash + 1)}</span>}
          {file.path.slice(slash + 1)}
        </span>
        <span className="mono pr-delta">
          {file.additions > 0 && <span className="add">+{file.additions}</span>} {file.deletions > 0 && <span className="del">−{file.deletions}</span>}
        </span>
      </button>
      {open &&
        (file.patch ? (
          <div className="pr-diff mono" role="table">
            {rows.map((r, i) => {
              if (r.t === 'hunk') return <div key={i} className="pr-hunk">{r.text}</div>
              if (r.t === 'note') return <div key={i} className="pr-hunk">{r.text}</div>
              const line = r.t === 'del' ? r.old! : r.new!
              const side = r.t === 'del' ? 'old' : 'new'
              const here = notes.filter((x) => x.line === line && x.side === side)
              return (
                <div key={i}>
                  <button
                    className={`pr-line ${r.t}${at === i ? ' picked' : ''}`}
                    title={t('Leave a note on this line')}
                    onClick={() => (setAt(at === i ? null : i), setDraft(''))}
                  >
                    <span className="pr-ln">{r.old ?? ''}</span>
                    <span className="pr-ln">{r.new ?? ''}</span>
                    <span className="pr-sign">{r.t === 'add' ? '+' : r.t === 'del' ? '−' : ' '}</span>
                    <span className="pr-code">{r.text || ' '}</span>
                  </button>
                  {here.map((x, k) => (
                    <div key={k} className="pr-note">
                      <span>{x.text}</span>
                      <button className="sub-tab-x" aria-label={t('Remove note')} onClick={() => onDrop(x)}>
                        ×
                      </button>
                    </div>
                  ))}
                  {at === i && (
                    <div className="pr-note-input">
                      <textarea
                        autoFocus
                        rows={2}
                        value={draft}
                        placeholder={t('Note on line {line} for the mate. Enter adds it.', { line })}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setAt(null)
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault()
                            if (!draft.trim()) return
                            onNote({ path: file.path, line, side, code: r.text, text: draft })
                            setDraft('')
                            setAt(null)
                          }
                        }}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="dim pr-nodiff">{file.status === 'removed' ? t('Deleted.') : t('No diff to show (binary or too large).')}</div>
        ))}
    </div>
  )
}
