// A chat box: one mate's conversation in a borderless, semi-transparent
// window (docs/DESIGN.md, "Chat box" and "Ask moments").

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import { label, useMessages, type DaemonState } from '../lib/store.ts'
import type { ApprovalView, MateView, MessageView } from '../lib/types.ts'
import { Reply } from '../components/Reply.tsx'
import { Search } from '../components/Search.tsx'
import { MergeCard } from '../components/MergeCard.tsx'
import { MateStatus } from '../components/MateStatus.tsx'

const TEN_MIN = 10 * 60_000

interface Props {
  bridge: Bridge
  state: DaemonState
  mateId: string
  focused: boolean
  expanded?: boolean
}

/** The first line of the card is written by ttyl from the tool category,
 * never from model text. */
export function askLine(tool: string): string {
  const t = tool.toLowerCase()
  if (t === 'bash') return 'wants to run a command'
  if (['write', 'edit', 'multiedit', 'notebookedit'].includes(t)) return 'wants to edit a file outside its workspace'
  if (t === 'webfetch' || t === 'websearch') return 'wants to send data to the internet'
  if (t.startsWith('mcp__')) {
    const server = t.split('__')[1] ?? 'a connector'
    return `wants to use ${server.charAt(0).toUpperCase()}${server.slice(1)}`
  }
  return `wants to use ${tool}`
}

function ApprovalCard({ bridge, approval, name }: { bridge: Bridge; approval: ApprovalView; name: string }) {
  const [details, setDetails] = useState(false)
  const [busy, setBusy] = useState(false)
  const answer = async (behavior: 'allow' | 'deny') => {
    if (busy) return
    setBusy(true)
    try {
      await bridge.api('POST', `/v1/approvals/${approval.id}`, { behavior })
      if (behavior === 'deny') {
        bridge.setTarget([{ kind: 'mate', id: approval.mate_id }])
        bridge.focusBar()
      }
    } catch (e) {
      alert(String((e as Error).message ?? e))
      setBusy(false)
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey) return
      if (e.key === 'Enter') (e.preventDefault(), answer('allow'))
      if (e.key === 'Backspace') (e.preventDefault(), answer('deny'))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  return (
    <div className="card" role="alertdialog" aria-label={`${name} ${askLine(approval.tool_name)}`}>
      <div className="head">
        <span className="q">?</span>
        {name} {askLine(approval.tool_name)}
      </div>
      {/* Plain text only: these fields come from the session and are untrusted. */}
      <div className="call">
        <span className="mono">{approval.tool_name}</span> <span className="mono">{approval.input_preview}</span>
      </div>
      {approval.description && <div className="why">The mate says: {approval.description}</div>}
      {details && <div className="details mono">{approval.input_preview}</div>}
      <div className="actions">
        <button className="btn" disabled={busy} onClick={() => answer('deny')}>
          Deny<kbd>⌘⌫</kbd>
        </button>
        <button className="link" onClick={() => setDetails(!details)}>
          {details ? 'hide details' : 'details'}
        </button>
        <button className="btn primary" disabled={busy} onClick={() => answer('allow')}>
          Allow<kbd>⌘⏎</kbd>
        </button>
      </div>
    </div>
  )
}

function Message({
  m,
  prev,
  onFile,
  speaking,
  onSpeak,
  accent,
  fresh,
  onOpen,
}: {
  m: MessageView
  prev?: MessageView
  onFile(id: string, name: string, reveal: boolean): void
  speaking: boolean
  onSpeak(m: MessageView): void
  accent?: string
  /** Arrived while the box was open, so it plays in. */
  fresh: boolean
  onOpen(url: string): void
}) {
  const gap = !prev || m.created_at - prev.created_at > TEN_MIN
  const time = new Date(m.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return (
    <>
      {gap && <div className="msg system">{time}</div>}
      {m.search ? (
        <div className="msg search-note" title={time}>
          <Search search={m.search} onOpen={onOpen} />
        </div>
      ) : m.role === 'system' && m.run ? (
        // A handoff this mate made, or a merge it asked for.
        <div className="msg handoff-note" title={time}>
          <span className="arrow" aria-hidden>
            →
          </span>
          {m.text}
        </div>
      ) : (
      <div className={`msg ${m.role}${m.from ? ' from-mate' : ''}`} title={time}>
        {m.role === 'user' && m.from && <div className="to">from {m.from}</div>}
        {m.role === 'user' && m.recipients && <div className="to">to {m.recipients}</div>}
        {m.role === 'user' && m.routine && <div className="to">routine</div>}
        {m.file ? (
          <button className="file-chip" onClick={(e) => onFile(m.file!.id, m.file!.name, e.altKey)} title="Click to open, ⌥-click to show in Finder">
            <span>📄</span>
            {m.file.name}
            <span className="dim">{(m.file.size / 1024).toFixed(m.file.size < 10240 ? 1 : 0)} KB</span>
          </button>
        ) : m.role === 'mate' ? (
          <>
            <Reply text={m.text} accent={accent} fresh={fresh} />
            <button
              className={`speak-btn ${speaking ? 'on' : ''}`}
              aria-label={speaking ? 'Stop reading' : 'Read aloud'}
              title={speaking ? 'Stop reading' : 'Read aloud'}
              onClick={() => onSpeak(m)}
            >
              {speaking ? '■' : '▶'}
            </button>
          </>
        ) : (
          m.text
        )}
      </div>
      )}
    </>
  )
}

export function Box({ bridge, state, mateId, focused, expanded }: Props) {
  const mate = state.mates.find((c) => c.id === mateId)
  const messages = useMessages(bridge, mateId)
  // The message being read aloud from this box, if any.
  const [reading, setReading] = useState<string | null>(null)
  useEffect(
    () =>
      bridge.onSpeech((ev) => {
        if (ev.kind === 'idle' || (ev.kind === 'speaking' && ev.mate_id !== mateId)) setReading(null)
      }),
    [bridge, mateId],
  )
  const onSpeak = (m: MessageView) => {
    if (reading === m.id) {
      setReading(null)
      void bridge.speechStop()
    } else {
      setReading(m.id)
      void bridge.speechRead(mateId, m.text, m.speak)
    }
  }
  const list = useRef<HTMLDivElement>(null)
  // Replies newer than the box play in; older ones are history.
  const [openedAt] = useState(Date.now)
  const [hovered, setHovered] = useState(false)
  const [editing, setEditing] = useState(false)
  // window.confirm() never shows in the app's webview, so closing the mate
  // asks with a card in the box instead.
  const [closing, setClosing] = useState(false)
  const approval = state.approvals.find((a) => a.mate_id === mateId)
  const merges = state.merges.filter((m) => m.mate_id === mateId && (m.state === 'open' || m.state === 'merging'))

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [messages.length, approval?.id, merges.length])

  // A reply plays in over a second or so, and search results open below
  // their pill: keep the latest in view while the reader is at the bottom.
  useEffect(() => {
    const el = list.current
    if (!el) return
    let pinned = true
    const onScroll = () => (pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 40)
    const ro = new ResizeObserver(() => pinned && el.scrollTo({ top: el.scrollHeight }))
    for (const c of Array.from(el.children)) ro.observe(c)
    const mo = new MutationObserver(() => {
      ro.disconnect()
      for (const c of Array.from(el.children)) ro.observe(c)
    })
    mo.observe(el, { childList: true })
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => (ro.disconnect(), mo.disconnect(), el.removeEventListener('scroll', onScroll))
  }, [mate != null])

  // Reading the box marks replies read.
  useEffect(() => {
    if (mate && mate.unread > 0 && (focused || hovered)) {
      bridge.api('PATCH', `/v1/mates/${mateId}`, { read: true }).catch(() => {})
    }
  }, [mate?.unread, focused, hovered])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && closing) return setClosing(false)
      if (!e.metaKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'm') (e.preventDefault(), bridge.hideBox(mateId))
      if (k === 'w' && !e.shiftKey) (e.preventDefault(), bridge.hideBox(mateId))
      if (k === 'w' && e.shiftKey) (e.preventDefault(), close())
      if (k === 'e' && e.shiftKey) (e.preventDefault(), bridge.toggleExpand(mateId))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function close() {
    if (mate) setClosing(true)
  }
  async function closeNow() {
    setClosing(false)
    await bridge.api('DELETE', `/v1/mates/${mateId}`).catch(() => {})
    bridge.hideBox(mateId)
  }

  if (!mate) {
    return (
      <div className="box glass">
        <div className="empty">This mate has closed.</div>
      </div>
    )
  }

  const name = mate.name ?? `#${mate.number}`
  // The code block builds its theme from a hex colour, so read the tint's value.
  const accent = getComputedStyle(document.documentElement).getPropertyValue(`--tint-${(mate.slot % 9) + 1}`).trim() || undefined
  // Running and stalled notes live in the activity line under the header.
  const live = mate.status === 'running' || mate.status === 'stalled'
  const stateText = mate.status_note && !live ? `${mate.status} · ${mate.status_note}` : mate.status

  return (
    <div
      className={`box glass${focused ? ' focused' : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-expanded={expanded ? 'true' : undefined}
    >
      <div className="hairline" style={{ background: tintVar(mate.slot) }} />
      <div
        className="box-header"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button, input')) return
          if (e.detail === 2) return bridge.toggleExpand(mateId)
          bridge.startDrag()
        }}
      >
        <Glyph slot={mate.slot} size={18} />
        {editing ? (
          <input
            autoFocus
            className="mono"
            defaultValue={mate.name ?? ''}
            maxLength={16}
            style={{ width: 120, border: 0, outline: 'none', background: 'var(--fill)', color: 'var(--text)', borderRadius: 6, padding: '2px 6px' }}
            onKeyDown={async (e) => {
              if (e.key === 'Escape') setEditing(false)
              if (e.key === 'Enter') {
                const v = (e.target as HTMLInputElement).value.trim()
                setEditing(false)
                await bridge.api('PATCH', `/v1/mates/${mateId}`, { name: v }).catch((err) => alert(String(err.message ?? err)))
              }
            }}
            onBlur={() => setEditing(false)}
          />
        ) : (
          <span className="title" onDoubleClick={(e) => (e.stopPropagation(), setEditing(true))} title="Double-click to rename">
            <span className="mono">#{mate.number}</span> {mate.name}
          </span>
        )}
        <span className="state">{stateText}</span>
        {mate.suggested_name && !mate.name && (
          <span style={{ display: 'flex', gap: 2 }}>
            <button
              className="suggest"
              onClick={() => bridge.api('PATCH', `/v1/mates/${mateId}`, { name: mate.suggested_name })}
              title="Accept this name"
            >
              call me <span className="mono">{mate.suggested_name}</span>?
            </button>
            <button
              className="icon-btn"
              aria-label="Dismiss name"
              onClick={() => bridge.api('PATCH', `/v1/mates/${mateId}`, { dismiss_suggestion: true })}
            >
              ×
            </button>
          </span>
        )}
        <button className="icon-btn" title="Minimize (⌘M)" onClick={() => bridge.hideBox(mateId)}>
          <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 6h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </button>
        <button className="icon-btn" title="Expand (⌘⇧E)" onClick={() => bridge.toggleExpand(mateId)}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            {expanded ? <path d="M5 2v3H2M7 10V7h3" /> : <path d="M7 2h3v3M5 10H2V7" />}
          </svg>
        </button>
        <button
          className="icon-btn"
          title="Hide box (⌘W). ⌥-click to close the mate (⌘⇧W)."
          onClick={(e) => (e.altKey ? close() : bridge.hideBox(mateId))}
        >
          <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </button>
      </div>

      {live && (
        <div className="status-line">
          <MateStatus mate={mate} className="mate-status" />
        </div>
      )}

      <div className="messages" ref={list}>
        {messages.length === 0 && <div className="empty">Say something to {name}.</div>}
        {messages.map((m, i) => (
          <Message
            key={m.id}
            m={m}
            prev={messages[i - 1]}
            onFile={(id, name, reveal) => bridge.openFile(id, name, reveal)}
            speaking={reading === m.id}
            onSpeak={onSpeak}
            accent={accent}
            fresh={m.created_at > openedAt}
            onOpen={(url) => void bridge.openUrl(url).catch(() => {})}
          />
        ))}
        {(() => {
          // Suggested answers show under the latest message while it is
          // still the mate's question.
          const last = messages[messages.length - 1]
          if (!last || last.role !== 'mate' || !last.options?.length) return null
          return (
            <div className="answers">
              {last.options.map((o) => (
                <button
                  key={o}
                  className="chip answer"
                  onClick={() =>
                    bridge.api('POST', '/v1/messages', { targets: { ids: [mateId] }, text: o }).catch((e) => alert(String(e.message ?? e)))
                  }
                >
                  {o}
                </button>
              ))}
            </div>
          )
        })()}
      </div>

      {closing && (
        <div className="card">
          <div className="head">Close {label(mate)}?</div>
          <div className="why">It saves its memory, then its session ends.</div>
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setClosing(false)}>
              Cancel
            </button>
            <button className="btn primary" autoFocus onClick={() => void closeNow()}>
              Close mate
            </button>
          </div>
        </div>
      )}
      {mate.status === 'error' && <ErrorCard bridge={bridge} mate={mate} />}
      {mate.status === 'ask' && !approval && mate.status_note?.startsWith('accept the channel') && (
        <div className="card">
          <div className="head">
            <span className="q">?</span>
            {name} needs you to accept the channel
          </div>
          <div className="why">Claude Code asks once whether to load ttyl's channel. Accept it in the terminal.</div>
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button className="btn primary" onClick={() => bridge.openTerminal(mateId)}>
              Open terminal
            </button>
          </div>
        </div>
      )}
      {merges.map((m) => (
        <MergeCard key={m.id} bridge={bridge} merge={m} name={name} />
      ))}
      {approval && <ApprovalCard bridge={bridge} approval={approval} name={name} />}
    </div>
  )
}

function ErrorCard({ bridge, mate }: { bridge: Bridge; mate: MateView }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="card error-card">
      <span className="bang">!</span>
      <span style={{ flex: 1, fontSize: 13 }}>{mate.status_note ?? 'Something went wrong.'}</span>
      <button
        className="btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          await bridge.api('POST', `/v1/mates/${mate.id}/restart`, {}).catch(() => {})
          setBusy(false)
        }}
      >
        Restart
      </button>
    </div>
  )
}
