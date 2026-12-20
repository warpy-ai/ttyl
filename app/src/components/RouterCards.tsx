// The router chat's richer cards (brief #644, R1 and R3, #874): the mate roster
// at the top of the panel, the inline peek into a mate's box, and the
// "no free mate" proposal card with its Claude / Codex / ACP picker.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useAgents, type AgentView } from '../lib/agents.ts'
import { useCrewBoard } from '../lib/crew.ts'
import { keyLabel } from '../lib/keys.ts'
import { proposalPath, type RouterChatLine } from '../lib/routerChat.ts'
import { label, useMessages, useTurns } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { holding, mateState } from './CrewRail.tsx'
import { stopMate } from '../views/InlineComposer.tsx'
import { TalkIcon } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'

/** The crew in a workspace: its own mates, not their helpers, in number order. */
export const crewOf = (mates: MateView[], workspace: number): MateView[] =>
  mates.filter((m) => !m.parent && (m.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)

/**
 * R1: who is on the crew and what each is doing, one line a mate, above the
 * chat. A click opens that mate's box. Router only has the rail for this, so
 * the panel leaves it out there.
 */
export function Roster({ bridge, workspace, mates, lines = [], onOpen }: { bridge: Bridge; workspace: number; mates: MateView[]; lines?: RouterChatLine[]; onOpen?(id: string): void }) {
  const { board } = useCrewBoard(bridge, workspace)
  const crew = crewOf(mates, workspace)
  if (crew.length === 0) return null
  // K3, R1: the roster reads as the answer to its question, at the head of the chat.
  return (
    <div className="router-roster">
      <h3 className="router-roster-ask">{t('What is everyone on?')}</h3>
      <ul aria-label={t('Mates')}>
      {crew.map((m) => {
        const held = holding(board, m.id)
        const st = mateState(m, held)
        // The run it holds, as the router's chat named it: "#612 paste images".
        const title = held?.run ? lines.find((l) => l.kind === 'task' && l.run === held.run)?.text : undefined
        const words = held?.tag && title ? `${held.tag} ${title}` : st.words
        return (
          <li key={m.id}>
            <button type="button" className="router-roster-row" title={t('Open {name}', { name: label(m) })} onClick={() => onOpen?.(m.id)}>
              <Tile mate={m} emoji={false} />
              <b>{m.name || label(m)}</b>
              <span className={`router-roster-state ${st.signal}`}>{words}</span>
            </button>
          </li>
        )
      })}
      </ul>
    </div>
  )
}

/** How many of a peek's latest lines show (the mate's and the system's): the frame shows the newest. */
const PEEK_LINES = 1

/**
 * R3 7: a look into a mate's box without leaving the router's chat. Its
 * latest lines, a line to reply to it (a plain message to that mate), and Open
 * box for the real thing. Esc closes it.
 */
export function InlinePeek({ bridge, mate, tag, task, words, onClose, onOpen }: { bridge: Bridge; mate: MateView; tag?: string; task?: string; words: string; onClose(): void; onOpen(id: string): void }) {
  const messages = useMessages(bridge, mate.id)
  // The steps line (R3 7): the tool steps of its last turn that took any, and the one it is on.
  const turns = useTurns(bridge, mate.id)
  const steps = (turns.map((x) => x.entries.filter((e) => e.kind === 'tool')).filter((x) => x.length).pop() ?? [])
  // The frame shows the command, not the tool word ("cargo test…", not "Bash cargo test…").
  const lastStep = steps[steps.length - 1]?.text.split('\n')[0].replace(/^\S+\s+/, '')
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  const lines = messages.filter((m) => m.role !== 'user' && m.text.trim()).slice(-PEEK_LINES)
  const send = async () => {
    const said = text.trim()
    if (!said) return
    setError(null)
    try {
      await bridge.api('POST', '/v1/messages', { targets: { ids: [mate.id] }, text: said, via: 'box' })
      setText('')
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }
  return (
    <>
    <div
      className="router-peek"
      role="group"
      aria-label={t('Peek into {name}', { name: label(mate) })}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="router-peek-head">
        <Tile mate={mate} emoji={false} />
        <b>{mate.name || label(mate)}</b>
        {tag && <span className="router-run mono dim">{tag}</span>}
        {task && <span className="router-task dim">{tag ? `· ${task}` : task}</span>}
        <span className="router-peek-state">{words}</span>
        <button type="button" className="icon-btn router-peek-close" aria-label={t('Close')} onClick={onClose}>
          ×
        </button>
      </div>
      <div className="router-peek-body">
        {steps.length > 0 && (
          <p className="router-peek-steps dim">
            <span aria-hidden>›</span> {tn(steps.length, '1 step', '{n} steps')}
            {lastStep && (
              <>
                {' '}
                · <span className="mono">{lastStep}</span>
              </>
            )}
          </p>
        )}
        {lines.length === 0 ? (
          <p className="dim">{t('Nothing in this box yet.')}</p>
        ) : (
          lines.map((m) => (
            <p key={m.id} className={m.role === 'system' ? 'dim' : undefined}>
              {m.text}
            </p>
          ))
        )}
      </div>
      {(mate.status === 'running' || words.startsWith(t('Working'))) && (
        <div className="inline-stalled">
          <span className="inline-dot" aria-hidden />
          {words || t('Working')}
          <button type="button" className="inline-stop" onClick={() => void stopMate(bridge, mate.id).catch((e) => setError(String((e as Error).message ?? e)))}>
            {t('Stop')} <span className="dim">· esc</span>
          </button>
        </div>
      )}
      <form
        className="router-peek-foot"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <input ref={field} className="router-peek-field" value={text} placeholder={t('Reply to {name}', { name: mate.name || label(mate) })} aria-label={t('Reply to {name}', { name: mate.name || label(mate) })} onChange={(e) => setText(e.target.value)} />
        <button type="button" className="router-pill" onClick={() => onOpen(mate.id)}>
          {t('Open box')}
        </button>
        {mate.number <= 9 && <kbd className="router-key">{keyLabel(`Mod+${mate.number}`)}</kbd>}
      </form>
      {error && <span className="router-result err">{error}</span>}
    </div>
    <p className="router-hint dim">{t('Space peeks the row under the cursor · esc closes · you stay in the Captain chat')}</p>
    </>
  )
}

/**
 * The profile the new mate starts on, as ttyld picks it (#922): the profile of
 * a mate that already serves the role (named for it, numbered under it, or on
 * a profile of that name), else `default`. A role is not a profile.
 */
export function startProfile(role: string, mates: MateView[], workspace: number): string {
  const serves = (m: MateView) => m.name === role || m.profile === role || (m.name ?? '').startsWith(`${role}-`) && /^\d+$/.test((m.name ?? '').slice(role.length + 1))
  return crewOf(mates, workspace).find(serves)?.profile || 'default'
}

/** The proposal card's words, as ttyld wrote them: the stage, how many runs wait and for how long, and the name it would start. */
export function parseProposal(line: Pick<RouterChatLine, 'text' | 'to_label'>): { stage: string; count: number; minutes: number; name: string; role: string } | null {
  const m = /^(.+?) has no free mate: (\d+) waiting, the oldest for (\d+) min\. Start (.+?)\?/.exec(line.text)
  if (!m) return null
  const name = m[4]!
  return { stage: line.to_label || m[1]!, count: Number(m[2]), minutes: Number(m[3]), name, role: name.replace(/-\d+$/, '') }
}

type Kind = 'claude' | 'codex' | 'acp'
const KINDS: Kind[] = ['claude', 'codex', 'acp']
const KIND_WORD: Record<Kind, string> = { claude: 'Claude', codex: 'Codex', acp: 'ACP' }

/** The agent a kind starts: Claude and Codex are themselves, ACP is the first installed agent that is neither. */
export function agentFor(kind: Kind, agents: AgentView[]): string | null {
  if (kind === 'claude') return 'claude'
  if (kind === 'codex') return agents.find((a) => a.id === 'codex' && a.installed)?.id ?? null
  return agents.find((a) => a.id !== 'claude' && a.id !== 'codex' && a.installed)?.id ?? null
}

/**
 * R3 8: a stage with no free mate. The router's words, then what you can do
 * about it: start another mate of the role (on Claude, Codex or an ACP agent,
 * with the profile of the role's mates), give a run to a mate that has room, or leave
 * it. ttyld re-sends the card with its answer, which closes it.
 */
export function ProposalCard({ bridge, workspace, line, mates, onTime }: { bridge: Bridge; workspace: number; line: RouterChatLine; mates: MateView[]; onTime: (ms: number) => string }) {
  const agents = useAgents()
  const info = parseProposal(line)
  const [kind, setKind] = useState<Kind>('claude')
  const [sending, setSending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = async (body: Record<string, unknown>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await bridge.api('POST', proposalPath(workspace, line.id), body)
    } catch (e) {
      // 409: answered elsewhere; 404: the card is gone.
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  const start = () => {
    const agent = agentFor(kind, agents)
    // Claude on the owner's default; Codex and ACP agents by their id.
    void answer({ answer: 'start', ...(agent && agent !== 'claude' ? { model: agent } : {}) })
  }
  const others = crewOf(mates, workspace).filter((m) => m.status !== 'running')
  const stage = info?.stage ?? line.to_label ?? ''
  return (
    <li className="router-card router-alert proposal">
      <div className="router-card-head">
        <TalkIcon kind="propose" state="waiting" size={14} />
        <span title={`${onTime(line.created_at)} · ${new Date(line.created_at).toLocaleString()}`}>
          {stage ? tx('{stage} stage', { stage: <b>{stage}</b> }) : t('no free mate')}
          {info && ` · ${t('{runs} waiting {min} min', { runs: tn(info.count, '{n} run', '{n} runs'), min: info.minutes })}`}
        </span>
      </div>
      <p className="router-text">{line.text}</p>
      <div className="router-actions">
        <span className="router-seg" role="radiogroup" aria-label={t('Agent')}>
          {KINDS.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={`router-seg-opt${kind === k ? ' on' : ''}`} disabled={busy || (k !== 'claude' && !agentFor(k, agents))} onClick={() => setKind(k)}>
              {KIND_WORD[k]}
            </button>
          ))}
        </span>
        {info && (
          <span className="router-sel" title={t('The profile of the mate that already serves this role')}>
            {t('Profile · {profile}', { profile: startProfile(info.role, mates, workspace) })} <span aria-hidden>⌄</span>
          </span>
        )}
      </div>
      <div className="router-actions">
        <button type="button" className="router-pill primary" disabled={busy} onClick={start}>
          {info ? t('Start {name}', { name: info.name }) : t('Start another mate')}
        </button>
        <button type="button" className="router-pill" disabled={busy || others.length === 0} aria-expanded={sending} onClick={() => setSending((s) => !s)}>
          {t('Send to another mate…')}
        </button>
        <button type="button" className="router-pill" disabled={busy} onClick={() => void answer({ answer: 'not_now' })}>
          {t('Not now')}
        </button>
      </div>
      {sending && (
        <div className="router-actions" role="menu" aria-label={t('Send to another mate…')}>
          {others.map((m) => (
            <button key={m.id} type="button" role="menuitem" className="router-pill" disabled={busy} onClick={() => void answer({ answer: 'send', mate_id: m.id })}>
              <Tile mate={m} emoji={false} /> {m.name || label(m)}
            </button>
          ))}
        </div>
      )}
      <p className="router-hint dim">{t('Not now keeps the runs queued. The Captain asks again for this stage only when the wait doubles.')}</p>
      {error && <span className="router-result err">{error}</span>}
    </li>
  )
}
