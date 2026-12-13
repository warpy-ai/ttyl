// The router chat (#578): one chat per workspace with the router, the
// crew's foreman (API #574). The owner asks for work or where something is;
// the router answers, and the work it queued shows under its answer as
// tasks in the map's first stage. It is the Crew tab's first view, so only
// a workspace with Crew on has one.

import { useEffect, useRef, useState } from 'react'
import type { Shell } from '../lib/bridge.ts'
import { useRouterChat, type RouterChatLine } from '../lib/routerChat.ts'
import { t } from '../lib/i18n/index.ts'

const two = (n: number) => String(n).padStart(2, '0')
const hm = (ms: number) => {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

function Line({ line }: { line: RouterChatLine }) {
  const owner = line.role === 'owner'
  const pending = line.id.startsWith('pending:')
  return (
    <li className={`router-line ${owner ? 'owner' : 'router'}${pending ? ' pending' : ''}`}>
      <span className="router-who dim">
        {owner ? t('You') : t('Router')} <span className="mono" title={new Date(line.created_at).toLocaleString()}>{hm(line.created_at)}</span>
      </span>
      <p className="router-text">{line.text}</p>
      {line.tasks.length > 0 && (
        <ul className="router-tasks">
          {line.tasks.map((k) => (
            <li key={k.id}>
              <span className="crew-tag new">{t('Queued in {stage}', { stage: k.stage })}</span> {k.task}
              <span className="dim mono"> {k.run}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

export function RouterChat({ bridge, workspace }: { bridge: Shell; workspace: number }) {
  const { lines, error, busy, say } = useRouterChat(bridge, workspace)
  const [draft, setDraft] = useState('')
  const end = useRef<HTMLLIElement>(null)
  const count = lines?.length ?? 0
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'nearest' })
  }, [count, busy])

  const send = async () => {
    const text = draft.trim()
    if (!text || busy) return
    setDraft('')
    // A failed call gives the words back, so nothing typed is lost.
    if (!(await say(text))) setDraft((d) => d || text)
  }

  return (
    <div className="router-chat">
      {lines === null ? (
        <p className="dim crew-empty">{error ? t("Can't reach ttyld.") : ''}</p>
      ) : (
        <ol className="router-lines" aria-live="polite">
          {lines.length === 0 && <li className="dim crew-empty">{t('Ask the router for work, or where something is. It queues work for the crew and never touches the code itself.')}</li>}
          {lines.map((l) => (
            <Line key={l.id} line={l} />
          ))}
          {busy && <li className="router-line router pending dim">{t('The router is thinking…')}</li>}
          <li ref={end} aria-hidden className="router-end" />
        </ol>
      )}
      {error && lines !== null && <p className="router-error">{error}</p>}
      <form
        className="router-compose"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <textarea
          value={draft}
          rows={2}
          placeholder={t('Message the router')}
          aria-label={t('Message the router')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <button type="submit" disabled={busy || !draft.trim()}>
          {t('Send')}
        </button>
      </form>
    </div>
  )
}
