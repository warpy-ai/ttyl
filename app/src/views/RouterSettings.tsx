// "Router" in settings: which agent and model pick the mate for a message
// with no target (docs/PROJECTS-PHASE-4.md, 4.4). Auto, or any installed
// agent's model; an agent whose quick calls stay in its own history says
// so, and one whose calls run close to the router's 10-second wait shows
// its time.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { loadAgents, offeredAgents, say, useAgents, type AgentView } from '../lib/agents.ts'
import type { RouterPick, RouterView } from '../lib/types.ts'
import { AgentIcon } from '../components/AgentIcon.tsx'
import { t } from '../lib/i18n/index.ts'

/** The router waits this long for its answer. */
const WAIT_MS = 10_000
/** An agent's time shows from here: half the wait and up. */
const SLOW_MS = WAIT_MS / 2

const same = (a: RouterPick | null, b: RouterPick | null) => a?.agent === b?.agent && (a?.model ?? null) === (b?.model ?? null)

/** "Claude Code · Haiku 5.5", or the lead's agent. */
export function pickLabel(p: RouterPick | null, agents: AgentView[]): string {
  if (!p) return t("each project's lead's agent, on its fastest model")
  const a = agents.find((x) => x.id === p.agent)
  const model = p.model ? say(a?.models.find((m) => m.id === p.model)?.label ?? p.model) : t('its default model')
  return `${a?.label ?? p.agent} · ${model}`
}

export function RouterSettings({ bridge }: { bridge: Bridge }) {
  const agents = useAgents()
  const [view, setView] = useState<RouterView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    void loadAgents(bridge)
    bridge.api<RouterView>('GET', '/v1/router').then(setView, (e) => setError(String((e as Error).message ?? e)))
  }, [bridge])

  if (!view) return <div className="manage-body">{error && <div className="manage-error">{error}</div>}</div>

  const choose = (pick: RouterPick | null) => {
    setError(null)
    bridge.api<RouterView>('PATCH', '/v1/router', { pick }).then(setView, (e) => setError(String((e as Error).message ?? e)))
  }
  // ↑ and ↓ walk the choices.
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>('button[role=radio]') ?? [])]
    const i = rows.indexOf(document.activeElement as HTMLButtonElement)
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next) {
      e.preventDefault()
      next.focus()
    }
  }
  const row = (key: string, pick: RouterPick | null, title: string, detail: React.ReactNode) => {
    const on = same(view.pick, pick)
    return (
      <li key={key} className={on ? 'on' : ''}>
        <button role="radio" aria-checked={on} className="main" onClick={() => choose(pick)}>
          <span className="name">{title}</span>
          {detail && <small className="dim">{detail}</small>}
        </button>
      </li>
    )
  }

  return (
    <div className="manage-body voice-settings router-settings">
      <section>
        <small className="dim">
          {t("A message with no mate named goes to the router: one quick call with no tools that picks a mate in the project and whether it continues, goes back to an earlier session or starts a new one. If it can't decide within 10 seconds, the project's lead gets the message.")}
        </small>
      </section>
      <section>
        <ul className="alert-list router-list" role="radiogroup" aria-label={t('Router model')} ref={list} onKeyDown={onKey}>
          {row('auto', null, t('Auto'), t('Now: {pick}', { pick: pickLabel(view.auto, agents) }))}
          {offeredAgents(agents)
            .filter((a) => a.installed)
            .flatMap((a) => {
              const ms = view.answer_ms[a.id]
              const notes = [
                a.keeps_history ? t("each call stays in {agent}'s own history", { agent: a.label }) : null,
                ms != null && ms >= SLOW_MS ? t('answers in about {s} s, close to the 10-second wait', { s: (ms / 1000).toFixed(1) }) : null,
              ].filter(Boolean)
              return [
                <li key={`h:${a.id}`} className="agent-head" aria-hidden>
                  <AgentIcon agent={a.id} size={14} />
                  <span>{a.label}</span>
                  {notes.length > 0 && <small className={a.keeps_history ? 'keeps' : 'dim'}>{notes.join(' · ')}</small>}
                </li>,
                ...a.models.map((m) => {
                  const pick = { agent: a.id, model: m.id }
                  return row(`${a.id}:${m.id ?? ''}`, pick, say(m.label), m.hint ? say(m.hint) : null)
                }),
              ]
            })}
        </ul>
      </section>
      {error && <div className="manage-error">{error}</div>}
    </div>
  )
}
