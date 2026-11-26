// A mate's subagents in its box (docs/DESIGN.md, "Helpers and side
// panels"): chips in the box's footer, and a side panel that grows out of
// the box's right edge, in the same window, so the two read as one panel.
// Everything shown here comes from the model and is plain text.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { SubagentDetail, SubagentStatus } from '../lib/types.ts'
import { AgentIcon } from './AgentIcon.tsx'

const STATUS_WORD: Record<SubagentStatus, string> = {
  running: 'running',
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
}

/** The subagent's short name: what the mate called it, else its description. */
export function subagentName(a: Pick<SubagentDetail, 'name' | 'description'>): string {
  return a.name || a.description
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

/** What the panel header says after the name: status, time, tool calls. */
export function subagentLine(a: SubagentDetail, now: number): string {
  const took = a.ended_at ? a.ended_at - a.started_at : now - a.started_at
  const parts = [a.status === 'completed' ? `done in ${duration(took)}` : `${STATUS_WORD[a.status]} ${duration(took)}`]
  if (a.tool_uses) parts.push(`${a.tool_uses} tool call${a.tool_uses === 1 ? '' : 's'}`)
  return parts.join(' · ')
}

/**
 * Which chips the footer shows: running ones always, finished ones from
 * the last ten minutes, newest last, at most `max` (the rest fold into
 * "+N").
 */
export function visibleSubagents(list: SubagentDetail[], now: number, max = 4): { shown: SubagentDetail[]; more: number } {
  const recent = list.filter((a) => a.status === 'running' || (a.ended_at ?? now) > now - 10 * 60_000)
  return { shown: recent.slice(-max), more: Math.max(0, recent.length - max) }
}

function Dot({ status }: { status: SubagentStatus }) {
  return <span className={`sub-dot ${status}`} aria-hidden />
}

export function SubagentStrip({
  agents,
  open,
  onOpen,
}: {
  agents: SubagentDetail[]
  /** The subagent the panel shows, if it is open. */
  open: string | null
  onOpen(id: string): void
}) {
  const now = useNow(agents.some((a) => a.status === 'running'))
  const { shown, more } = visibleSubagents(agents, now)
  if (!shown.length) return null
  return (
    <div className="sub-strip" role="list" aria-label="Subagents">
      {shown.map((a) => (
        <button
          key={a.id}
          role="listitem"
          className={`sub-chip${open === a.id ? ' open' : ''}`}
          title={`${a.description}: ${STATUS_WORD[a.status]}. Click to ${open === a.id ? 'close' : 'open'} its panel.`}
          onClick={() => onOpen(a.id)}
        >
          <AgentIcon agent="claude" size={12} />
          <span className="sub-name">{subagentName(a)}</span>
          <Dot status={a.status} />
          {a.status !== 'running' && <span className="sub-word">{STATUS_WORD[a.status]}</span>}
        </button>
      ))}
      {more > 0 && (
        <button className="sub-chip more" onClick={() => onOpen(agents[0]!.id)} title="Open the panel to see them all">
          +{more}
        </button>
      )}
    </div>
  )
}

/** Ticks once a second while something runs, for the live timers. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [live])
  return now
}

export function SubagentPanel({
  bridge,
  mateId,
  mateName,
  agents,
  tabs,
  active,
  onPick,
  onCloseTab,
  onClose,
}: {
  bridge: Bridge
  mateId: string
  mateName: string
  agents: SubagentDetail[]
  /** The subagents open as tabs, in the order they were opened. */
  tabs: string[]
  active: string
  onPick(id: string): void
  onCloseTab(id: string): void
  onClose(): void
}) {
  const a = agents.find((x) => x.id === active)
  const now = useNow(a?.status === 'running')
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)

  useEffect(() => {
    const el = list.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [a?.entries.length, a?.status, active])

  if (!a) return null

  const send = async () => {
    const text = note.trim()
    if (!text || sending) return
    setSending(true)
    setError(null)
    try {
      await bridge.api('POST', `/v1/mates/${mateId}/subagents/${a.id}/note`, { text })
      setNote('')
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setSending(false)
    }
  }
  const stop = () =>
    void bridge.api('POST', `/v1/mates/${mateId}/subagents/${a.id}/stop`).catch((e) => setError(String((e as Error).message ?? e)))

  return (
    <aside className="sub-panel" aria-label={`Subagent ${subagentName(a)}`}>
      <div className="sub-tabs">
        {tabs.map((id) => {
          const t = agents.find((x) => x.id === id)
          if (!t) return null
          return (
            <span key={id} className={`sub-tab${id === active ? ' on' : ''}`}>
              <button className="sub-tab-pick" onClick={() => onPick(id)} title={t.description}>
                <AgentIcon agent="claude" size={12} />
                <span className="sub-name">{subagentName(t)}</span>
                <Dot status={t.status} />
              </button>
              {tabs.length > 1 && (
                <button className="sub-tab-x" aria-label={`Close ${subagentName(t)}`} onClick={() => onCloseTab(id)}>
                  ×
                </button>
              )}
            </span>
          )
        })}
        <span style={{ flex: 1 }} />
        {a.status === 'running' && (
          <button className="icon-btn" title="Stop this subagent" aria-label="Stop subagent" onClick={stop}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" />
            </svg>
          </button>
        )}
        <button className="icon-btn" title="Close the panel (⌘[)" aria-label="Close panel" onClick={onClose}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="sub-meta">
        {a.agent_type && <span className="mono">{a.agent_type}</span>}
        <span>{subagentLine(a, now)}</span>
        {a.tokens > 0 && <span>{a.tokens.toLocaleString()} tokens</span>}
      </div>
      <div
        className="sub-body"
        ref={list}
        tabIndex={-1}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
      >
        {a.prompt && (
          <div className="sub-card">
            <div className="sub-label">asked by {mateName}</div>
            <div className="sub-text">{a.prompt}</div>
          </div>
        )}
        {a.entries.map((e, i) =>
          e.kind === 'tool' ? (
            <div key={i} className="sub-tool mono">
              {e.text}
            </div>
          ) : (
            <div key={i} className={e.kind === 'error' ? 'sub-error' : 'sub-text'}>
              {e.text}
            </div>
          ),
        )}
        {a.status === 'running' && (
          <div className="sub-live">
            <Dot status="running" /> {a.summary ?? (a.last_tool ? `using ${a.last_tool}` : 'working')}
          </div>
        )}
        {a.status !== 'running' && a.result && (
          <div className={`sub-card${a.status === 'completed' ? '' : ' bad'}`}>
            <div className="sub-label">{a.status === 'completed' ? `handed back to ${mateName}` : STATUS_WORD[a.status]}</div>
            <div className="sub-text">{a.result}</div>
          </div>
        )}
      </div>
      <div className="sub-foot">
        {error && <div className="sub-error">{error}</div>}
        <div className="sub-input">
          <textarea
            id={`sub-note-${a.id}`}
            rows={1}
            value={note}
            placeholder={a.status === 'running' ? `Note for ${subagentName(a)}, passed on by ${mateName}…` : `Tell ${mateName} about it…`}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <span className="sub-via mono" title={`Claude Code's own subagents take messages only from ${mateName}, which passes yours on.`}>
            via {mateName}
          </span>
        </div>
      </div>
    </aside>
  )
}
