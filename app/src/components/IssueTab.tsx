// An issue in the box's side panel (docs/DESIGN.md, "Pull request tab"):
// the pull request tab shows this when the number turns out to be an
// issue. Read it, give it to the mate as a task, comment, close or reopen.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { Refs } from '../lib/refs.ts'
import type { IssueDetail } from '../lib/types.ts'
import { ago, issuePath, issueTask } from '../lib/pulls.ts'
import { Reply } from './Reply.tsx'
import { t } from '../lib/i18n/index.ts'

export function IssueTab({
  bridge,
  repo,
  n,
  mateId,
  mateName,
  refs,
}: {
  bridge: Bridge
  repo: string
  n: number
  mateId: string
  mateName: string
  refs?: Refs
}) {
  const [issue, setIssue] = useState<IssueDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [given, setGiven] = useState(false)
  const [text, setText] = useState('')
  const load = async () => {
    try {
      setIssue(await bridge.api<IssueDetail>('GET', issuePath(repo, n)))
      setError(null)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }
  useEffect(() => {
    setIssue(null)
    void load()
  }, [repo, n])
  const ghUrl = issue?.url ?? `https://github.com/${repo}/issues/${n}`
  const act = async (what: string, path: string, body: unknown) => {
    setBusy(what)
    setError(null)
    try {
      setIssue(await bridge.api<IssueDetail>('POST', path, body))
      return true
    } catch (e) {
      setError(String((e as Error).message ?? e))
      return false
    } finally {
      setBusy(null)
    }
  }

  if (!issue) {
    return (
      <div className="sub-body pr-empty">
        {error ? (
          <>
            <div className="sub-error">{/isn't an issue|not found|404/i.test(error) ? t("ttyl can't see {ref}. It may be in a private repository the ttyl app isn't installed on.", { ref: `${repo}#${n}` }) : error}</div>
            <div className="pr-row">
              <button className="pr-btn" onClick={() => void bridge.openUrl(ghUrl).catch(() => {})}>
                {t('Open on GitHub ↗')}
              </button>
            </div>
          </>
        ) : (
          <div className="sub-live">{t('Reading {ref} from GitHub…', { ref: `${repo}#${n}` })}</div>
        )}
      </div>
    )
  }

  const open = issue.state === 'open'
  return (
    <>
      <div className="sub-meta pr-meta">
        <span className={`pr-state ${open ? 'open' : issue.state_reason === 'not_planned' ? 'draft' : 'merged'}`}>
          {open ? t('Open issue') : issue.state_reason === 'not_planned' ? t('Not planned') : t('Closed')}
        </span>
        {issue.labels.map((l) => (
          <span key={l} className="pr-label">
            {l}
          </span>
        ))}
        <span style={{ flex: 1 }} />
        <button className="link" onClick={() => void load()}>
          {t('refresh')}
        </button>
        <button className="link" title={ghUrl} onClick={() => void bridge.openUrl(ghUrl).catch(() => {})}>
          GitHub ↗
        </button>
      </div>
      <div className="sub-body pr-body">
        <div className="pr-title">
          {issue.title} <span className="dim mono">#{issue.number}</span>
        </div>
        <div className="pr-by dim">
          {issue.author ? `${issue.author} · ` : ''}
          {t('opened {time} ago', { time: ago(issue.created_at) })}
          {issue.assignees.length ? ` · ${t('assigned to {names}', { names: issue.assignees.join(', ') })}` : ''}
        </div>
        {open && (
          <div className="pr-row">
            <button
              className="pr-btn primary"
              title={t('Send {name} this issue as its next task', { name: mateName })}
              onClick={async () => {
                setError(null)
                try {
                  await bridge.api('POST', '/v1/messages', { targets: { ids: [mateId] }, text: issueTask(issue), via: 'box' })
                  setGiven(true)
                } catch (e) {
                  setError(String((e as Error).message ?? e))
                }
              }}
            >
              {given ? t('Given to {name}', { name: mateName }) : t('Give to {name}', { name: mateName })}
            </button>
          </div>
        )}
        {issue.body.trim() ? (
          <div className="sub-reply pr-desc">
            <Reply text={issue.body} html={issue.body_html} github fresh={false} refs={refs} />
          </div>
        ) : (
          <div className="dim">{t('No description.')}</div>
        )}
        {issue.comments.map((c, i) => (
          <div key={i} className="sub-card pr-event">
            <div className="pr-event-head">
              <span className="pr-author">{c.author ?? t('someone')}</span>
              <span className="dim">{t('commented')}</span>
              <span style={{ flex: 1 }} />
              <span className="dim">{ago(c.created_at)}</span>
            </div>
            {c.body.trim() && (
              <div className="sub-reply">
                <Reply text={c.body} html={c.body_html} github fresh={false} refs={refs} />
              </div>
            )}
          </div>
        ))}
      </div>
      {error && <div className="sub-foot sub-error">{error}</div>}
      {issue.can_act ? (
        <div className="sub-foot">
          <div className="sub-input">
            <textarea rows={2} value={text} placeholder={t('Comment on GitHub as you…')} onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="pr-row">
            <button
              className="pr-btn"
              disabled={!text.trim() || busy != null}
              onClick={async () => {
                if (await act('comment', issuePath(repo, n, 'comment'), { body: text })) setText('')
              }}
            >
              {busy === 'comment' ? t('Sending…') : t('Comment')}
            </button>
            <span style={{ flex: 1 }} />
            {open ? (
              <>
                <button className="pr-btn" disabled={busy != null} onClick={() => void act('state', issuePath(repo, n, 'state'), { state: 'closed', reason: 'not_planned' })}>
                  {t('Close as not planned')}
                </button>
                <button className="pr-btn" disabled={busy != null} onClick={() => void act('state', issuePath(repo, n, 'state'), { state: 'closed' })}>
                  {t('Close')}
                </button>
              </>
            ) : (
              <button className="pr-btn" disabled={busy != null} onClick={() => void act('state', issuePath(repo, n, 'state'), { state: 'open' })}>
                {t('Reopen')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="sub-foot dim pr-hint">
          {t('Sign in to GitHub to comment or close it here.')}{' '}
          <button className="link" onClick={() => void bridge.showManage('workspaces').catch(() => {})}>
            {t('Sign in')}
          </button>
        </div>
      )}
    </>
  )
}
