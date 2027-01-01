// A mate's subagents and helpers in its box (docs/DESIGN.md, "Helpers and
// side panels"): chips in the box's footer, and a side panel that grows out
// of the box's right edge, in the same window, so the two read as one
// panel. Quick agents (Claude Code's own subagents) are steered through
// their parent; helpers are mates of their own and take messages directly.
// An extra worker (`second_worker`) is this mate on another task: it shows
// where a helper does, under its own words.
// Everything shown here comes from the model and is plain text.

import { useEffect, useRef, useState, type ReactNode, type UIEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { agentOf, modelLabel } from '../lib/agents.ts'
import { label, useMessages } from '../lib/store.ts'
import type { ApprovalView, ArtifactKind, ArtifactView, MateView, Status, SubagentDetail, SubagentStatus } from '../lib/types.ts'
import { AgentIcon } from './AgentIcon.tsx'
import { Reply } from './Reply.tsx'
import type { Refs } from '../lib/refs.ts'
import { onIssueMarked, parsePullTab } from '../lib/pulls.ts'
import { PullTab } from './PullTab.tsx'
import { ChangesTab } from './ChangesTab.tsx'
import { parseChangesTab } from '../lib/changes.ts'
import { ArtifactGlyph, ArtifactTab } from './ArtifactTab.tsx'
import { imageType, parseArtifactTab } from '../lib/artifacts.ts'
import { JOURNAL_TAB } from './Journal.tsx'
import { SIM_TAB } from './Simulator.tsx'
import { DETAILS_TAB } from '../lib/details.ts'
import { CREW_TAB } from '../lib/crew.ts'
import { t, tn } from '../lib/i18n/index.ts'
import type { PanelArtifacts, PanelControl } from '../lib/panelHooks.ts'
import type { SurfaceBackends } from '../lib/surfaces.ts'
import type { PanelTab } from './PanelStrip.tsx'
import { SidePanelShell } from './SidePanelShell.tsx'
import { ARTIFACTS_TAB, commonTab, panelView } from './panelTabs.tsx'

const STATUS_WORD: Record<SubagentStatus, string> = {
  running: t('running'),
  completed: t('done'),
  failed: t('failed'),
  stopped: t('stopped'),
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
  const parts = [a.status === 'completed' ? t('done in {time}', { time: duration(took) }) : `${STATUS_WORD[a.status]} ${duration(took)}`]
  if (a.tool_uses) parts.push(tn(a.tool_uses, '{n} tool call', '{n} tool calls'))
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

function Dot({ status }: { status: SubagentStatus | 'ask' }) {
  return <span className={`sub-dot ${status}`} aria-hidden />
}

/** A helper's dot: working, needs you, hit a problem, or done for now. */
export function helperDot(s: Status): SubagentStatus | 'ask' {
  if (s === 'running' || s === 'stalled') return 'running'
  if (s === 'ask') return 'ask'
  if (s === 'error') return 'failed'
  return 'completed'
}

const HELPER_WORD: Record<Status, string> = { running: t('working'), stalled: t('stalled'), ask: t('needs you'), error: t('problem'), waiting: t('idle'), unreachable: t('offline') }

/** A helper's chip, or an extra worker's, in words. */
function chipTitle(h: MateView, open: boolean): string {
  const v = { name: label(h), status: HELPER_WORD[h.status] }
  if (h.second_worker) return open ? t('Extra worker {name}: {status}. Click to close its panel.', v) : t('Extra worker {name}: {status}. Click to open its panel.', v)
  return open ? t('Helper {name}: {status}. Click to close its panel.', v) : t('Helper {name}: {status}. Click to open its panel.', v)
}

export function SubagentStrip({
  bridge,
  agents,
  helpers,
  open,
  onOpen,
}: {
  bridge: Bridge
  agents: SubagentDetail[]
  /** This mate's helpers, shown while open: ttyld closes finished ones, and × closes one now. */
  helpers: MateView[]
  /** The subagent or helper the panel shows, if it is open. */
  open: string | null
  onOpen(id: string): void
}) {
  const now = useNow(agents.some((a) => a.status === 'running'))
  const { shown, more } = visibleSubagents(agents, now)
  if (!shown.length && !helpers.length) return null
  return (
    <div className="sub-strip" role="list" aria-label={t('Helpers and subagents')}>
      {helpers.map((h) => (
        <span key={h.id} role="listitem" className={`sub-chip helper${open === h.id ? ' open' : ''}${h.status === 'ask' ? ' asking' : ''}`}>
          <button
            className="sub-chip-pick"
            title={chipTitle(h, open === h.id)}
            onClick={() => onOpen(h.id)}
          >
            <AgentIcon agent={agentOf(h.model).id} size={12} />
            <span className="sub-name">{label(h)}</span>
            <Dot status={helperDot(h.status)} />
            {h.status !== 'running' && <span className="sub-word">{HELPER_WORD[h.status]}</span>}
          </button>
          <button
            className="sub-chip-x"
            title={t('Close {name}', { name: label(h) })}
            aria-label={t('Close {name}', { name: label(h) })}
            onClick={() => void bridge.api('POST', `/v1/mates/${h.id}/archive`).catch(() => {})}
          >
            ×
          </button>
        </span>
      ))}
      {shown.map((a) => (
        <button
          key={a.id}
          role="listitem"
          className={`sub-chip${open === a.id ? ' open' : ''}`}
          title={open === a.id ? t('{name}: {status}. Click to close its panel.', { name: a.description, status: STATUS_WORD[a.status] }) : t('{name}: {status}. Click to open its panel.', { name: a.description, status: STATUS_WORD[a.status] })}
          onClick={() => onOpen(a.id)}
        >
          <AgentIcon agent="claude" size={12} />
          <span className="sub-name">{subagentName(a)}</span>
          <Dot status={a.status} />
          {a.status !== 'running' && <span className="sub-word">{STATUS_WORD[a.status]}</span>}
        </button>
      ))}
      {more > 0 && (
        <button className="sub-chip more" onClick={() => onOpen(agents[0]!.id)} title={t('Open the panel to see them all')}>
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

const KIND_WORD: Record<ArtifactKind, string> = {
  doc: t('Doc'),
  code: t('Code'),
  table: t('Table'),
  image: t('Image'),
  page: t('Page'),
  diagram: t('Diagram'),
}

const two = (n: number) => String(n).padStart(2, '0')
function updated(ms: number, now: number): string {
  const d = new Date(ms)
  const day = new Date(now)
  if (d.toDateString() === day.toDateString()) return t('updated {time}', { time: `${two(d.getHours())}:${two(d.getMinutes())}` })
  day.setDate(day.getDate() - 1)
  if (d.toDateString() === day.toDateString()) return t('updated yesterday')
  return t('updated {date}', { date: d.toLocaleDateString() })
}

/** The Artifacts tab: the newest first, as a card you can open, the rest as rows. */
export function ArtifactsList({ bridge, artifacts, empty, foot, onOpen }: { bridge: Bridge; artifacts: ArtifactView[]; empty: string; foot: string; onOpen(a: ArtifactView): void }) {
  const now = Date.now()
  const [first, ...rest] = [...artifacts].sort((a, b) => b.updated_at - a.updated_at)
  const image = first?.kind === 'image' ? first : null
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    setSrc(null)
    if (!image) return
    let url: string | null = null
    let live = true
    bridge.artifactBytes(image.id, image.latest).then(
      (bytes) => live && setSrc((url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: imageType(image.name) })))),
      () => {},
    )
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [bridge, image?.id, image?.latest])
  const line = (a: ArtifactView) => `${KIND_WORD[a.kind]} · ${updated(a.updated_at, now)}`
  return (
    <div className="side-artifacts">
      {first ? (
        <div className="side-art-card">
          <button className="side-art-preview" aria-label={t('Open {name}', { name: first.title })} onClick={() => onOpen(first)}>
            {src ? <img src={src} alt="" /> : <ArtifactGlyph kind={first.kind} size={28} />}
          </button>
          <div className="side-art-row">
            <span className="side-art-text">
              <b>{first.title}</b>
              <span className="dim">{line(first)}</span>
            </span>
            <button className="btn" onClick={() => onOpen(first)}>
              {t('verb|Open')}
            </button>
          </div>
        </div>
      ) : (
        <p className="dim side-art-empty">{empty}</p>
      )}
      {rest.map((a) => (
        <button key={a.id} className="side-art-item" onClick={() => onOpen(a)}>
          <b>{a.title}</b>
          <span className="dim">{line(a)}</span>
        </button>
      ))}
      {first && <p className="dim side-art-foot">{foot}</p>}
    </div>
  )
}

/** A mate's own tabs: a helper, or a quick agent. */
function agentTab(id: string, agents: SubagentDetail[], helpers: MateView[]): PanelTab | null {
  const h = helpers.find((x) => x.id === id)
  if (h)
    return {
      id,
      name: label(h),
      title: h.second_worker ? t('Extra worker {name}', { name: label(h) }) : t('Helper {name}', { name: label(h) }),
      label: t('Helper {name}', { name: label(h) }),
      glyph: <AgentIcon agent={agentOf(h.model).id} size={12} />,
      dot: <Dot status={helperDot(h.status)} />,
    }
  const a = agents.find((x) => x.id === id)
  if (a) return { id, name: subagentName(a), title: a.description, label: t('Subagent {name}', { name: subagentName(a) }), glyph: <AgentIcon agent="claude" size={12} />, dot: <Dot status={a.status} /> }
  return null
}

interface PanelProps {
  panel: PanelControl
  bridge: Bridge
  mateId: string
  mateName: string
  agents: SubagentDetail[]
  helpers: MateView[]
  approvals: ApprovalView[]
  /** The box's approval card, for a helper that needs a yes. */
  renderApproval(a: ApprovalView, name: string): ReactNode
  /** Links and #N references in the helper's words. */
  refs?: Refs
  /** What backs each surface of the "+" menu (components/PanelSurfaces.tsx). */
  surfaces: SurfaceBackends
  /** The mate's artifacts at their newest, and what each artifact tab shows. */
  artifacts: Map<string, ArtifactView>
  arts: PanelArtifacts
  /** Each built-in tab's content. */
  details: ReactNode
  crew: ReactNode
  journal: ReactNode
  /** While a simulator this mate used is booted (components/Simulator.tsx). */
  simulator: ReactNode
  /** The box's commands that used to sit in its header, as the "…" menu's items. */
  overflow(close: () => void): ReactNode
}

/** A mate's side panel: the shared one (components/SidePanelShell.tsx), with its helpers, subagents and Simulator. */
export function SubagentPanel({ panel, bridge, mateId, mateName, agents, helpers, approvals, renderApproval, refs, surfaces, artifacts, arts, details, crew, journal, simulator, overflow }: PanelProps) {
  // A #N tab that turns out to be an issue swaps its glyph.
  const [, bump] = useState(0)
  useEffect(() => onIssueMarked(() => bump((x) => x + 1)), [])
  const active = panel.showing
  const helper = helpers.find((x) => x.id === active)
  const a = agents.find((x) => x.id === active)
  const running = helper ? helper.status === 'running' || helper.status === 'stalled' : a?.status === 'running'
  const stop = () => void bridge.api('POST', helper ? `/v1/mates/${helper.id}/stop` : `/v1/mates/${mateId}/subagents/${a!.id}/stop`).catch(() => {})
  const titles = {
    [DETAILS_TAB]: t('Status, issues and pull requests, artifacts and background tasks'),
    [ARTIFACTS_TAB]: t('Everything this mate has made'),
    [CREW_TAB]: t('How the team is working: its events as they happen'),
    [JOURNAL_TAB]: t('One line per session it wrapped up'),
    [SIM_TAB]: t('The booted iOS Simulator'),
  }
  const tabs = panel.state.tabs.flatMap((id) => commonTab(id, artifacts, titles) ?? agentTab(id, agents, helpers) ?? [])
  const openArtifact = (x: ArtifactView) => arts.open({ id: x.id, version: x.latest })
  const body = (id: string): ReactNode => {
    if (id === SIM_TAB) return simulator
    if (id === DETAILS_TAB) return details
    if (id === CREW_TAB) return crew
    if (id === JOURNAL_TAB) return journal
    if (id === ARTIFACTS_TAB)
      return (
        <ArtifactsList
          bridge={bridge}
          artifacts={[...artifacts.values()]}
          empty={t('Nothing yet. What {name} publishes shows here.', { name: mateName })}
          foot={t('Everything {name} has made in this project.', { name: mateName })}
          onOpen={openArtifact}
        />
      )
    const art = parseArtifactTab(id)
    if (art) return <ArtifactTab key={id} bridge={bridge} id={art} view={artifacts.get(art)} tab={arts.tabOf(art)} onTab={(next) => arts.setTab(art, next)} comments={arts.comments.get(art)} draft={arts.drafts[art]} />
    const turn = parseChangesTab(id)
    if (turn) return <ChangesTab key={id} bridge={bridge} mateId={mateId} turn={turn} />
    const pull = parsePullTab(id)
    if (pull) return <PullTab key={id} bridge={bridge} repo={pull.repo} n={pull.n} to={{ name: mateName, send: (text) => bridge.api('POST', '/v1/messages', { targets: { ids: [mateId] }, text, via: 'box' }) }} refs={refs} />
    if (helper) return <HelperBody key={id} bridge={bridge} helper={helper} mateName={mateName} approval={approvals.find((x) => x.mate_id === id)} renderApproval={renderApproval} refs={refs} />
    return a ? <SubagentBody key={id} bridge={bridge} mateId={mateId} mateName={mateName} a={a} refs={refs} /> : null
  }
  return (
    <SidePanelShell
      panel={panel}
      tabs={tabs}
      surfaces={surfaces}
      views={[panelView(DETAILS_TAB), panelView(ARTIFACTS_TAB), panelView(CREW_TAB), panelView(JOURNAL_TAB), panelView(SIM_TAB, simulator ? undefined : t('None this mate used is running'))]}
      body={body}
      overflow={overflow}
      tools={
        running && (
          <button className="icon-btn" title={helper?.second_worker ? t('Stop what this worker is doing') : helper ? t('Stop what this helper is doing') : t('Stop this subagent')} aria-label={t('Stop')} onClick={stop}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" />
            </svg>
          </button>
        )
      }
    />
  )
}

/** Keeps a list scrolled to its end unless the reader scrolled up. */
function useFollow(deps: unknown[]) {
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    const el = list.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, deps)
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }
  return { list, onScroll }
}

/** The panel's input: Enter sends, Shift-Enter makes a new line. */
function NoteInput({ id, placeholder, via, viaTitle, send }: { id: string; placeholder: string; via: string; viaTitle: string; send(text: string): Promise<void> }) {
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    const text = note.trim()
    if (!text || sending) return
    setSending(true)
    setError(null)
    try {
      await send(text)
      setNote('')
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="sub-foot">
      {error && <div className="sub-error">{error}</div>}
      <div className="sub-input">
        <textarea
          id={id}
          rows={1}
          value={note}
          placeholder={placeholder}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void go()
            }
          }}
        />
        <span className="sub-via mono" title={viaTitle}>
          {via}
        </span>
      </div>
    </div>
  )
}

function SubagentBody({ bridge, mateId, mateName, a, refs }: { bridge: Bridge; mateId: string; mateName: string; a: SubagentDetail; refs?: Refs }) {
  const now = useNow(a.status === 'running')
  const { list, onScroll } = useFollow([a.entries.length, a.status])
  return (
    <>
      <div className="sub-meta">
        {a.agent_type && <span className="mono">{a.agent_type}</span>}
        <span>{subagentLine(a, now)}</span>
        {a.tokens > 0 && <span>{a.tokens.toLocaleString()} tokens</span>}
      </div>
      <div className="sub-body" ref={list} tabIndex={-1} onScroll={onScroll}>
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
          ) : e.kind === 'error' ? (
            <div key={i} className="sub-error">
              {e.text}
            </div>
          ) : (
            <div key={i} className="sub-reply">
              <Reply text={e.text} fresh={false} refs={refs} />
            </div>
          ),
        )}
        {a.status === 'running' && (
          <div className="sub-live">
            <Dot status="running" /> {a.summary ?? (a.last_tool ? t('using {tool}', { tool: a.last_tool }) : t('working'))}
          </div>
        )}
        {a.status !== 'running' && a.result && (
          <div className={`sub-card${a.status === 'completed' ? '' : ' bad'}`}>
            <div className="sub-label">{a.status === 'completed' ? t('handed back to {name}', { name: mateName }) : STATUS_WORD[a.status]}</div>
            <div className="sub-reply">
              <Reply text={a.result} fresh={false} refs={refs} />
            </div>
          </div>
        )}
      </div>
      <NoteInput
        id={`sub-note-${a.id}`}
        placeholder={a.status === 'running' ? t('Note for {sub}, passed on by {name}…', { sub: subagentName(a), name: mateName }) : t('Tell {name} about it…', { name: mateName })}
        via={t('via {name}', { name: mateName })}
        viaTitle={t("Claude Code's own subagents take messages only from {name}, which passes yours on.", { name: mateName })}
        send={async (text) => void (await bridge.api('POST', `/v1/mates/${mateId}/subagents/${a.id}/note`, { text }))}
      />
    </>
  )
}

/** A helper's conversation: the task its parent gave it, its replies, and
 * whatever you say to it. It takes your messages directly. */
function HelperBody({
  bridge,
  helper,
  mateName,
  approval,
  renderApproval,
  refs,
}: {
  refs?: Refs
  bridge: Bridge
  helper: MateView
  mateName: string
  approval?: ApprovalView
  renderApproval(a: ApprovalView, name: string): ReactNode
}) {
  const messages = useMessages(bridge, helper.id)
  const [openedAt] = useState(Date.now)
  const { list, onScroll } = useFollow([messages.length, helper.status, approval?.id])
  const name = label(helper)
  const working = helper.status === 'running' || helper.status === 'stalled'
  // Reading the panel marks its replies read.
  useEffect(() => {
    if (helper.unread > 0) void bridge.api('PATCH', `/v1/mates/${helper.id}`, { read: true }).catch(() => {})
  }, [helper.unread])
  return (
    <>
      <div className="sub-meta">
        <span className="mono">{modelLabel(helper.model)}</span>
        {helper.agent_type && <span className="mono">{helper.agent_type}</span>}
        <span>{HELPER_WORD[helper.status]}</span>
        <span style={{ flex: 1 }} />
        <button
          className="link"
          title={helper.second_worker ? t('Close {name}. The task it is on ends with it.', { name }) : t('Close {name}. {parent} hears nothing more from it.', { name, parent: mateName })}
          onClick={() => void bridge.api('POST', `/v1/mates/${helper.id}/archive`).catch(() => {})}
        >
          {helper.second_worker ? t('close worker') : t('close helper')}
        </button>
      </div>
      <div className="sub-body" ref={list} tabIndex={-1} onScroll={onScroll}>
        {messages.map((m, i) =>
          m.role === 'mate' ? (
            <div key={m.id} className="sub-reply">
              <Reply text={m.text} fresh={m.created_at > openedAt} refs={refs} />
            </div>
          ) : m.role === 'user' && m.from ? (
            <div key={m.id} className="sub-card">
              <div className="sub-label">{i === 0 ? t('asked by {name}', { name: m.from }) : t('from {name}', { name: m.from })}</div>
              <div className="sub-reply">
                <Reply text={m.text} fresh={false} refs={refs} />
              </div>
            </div>
          ) : m.role === 'user' ? (
            <div key={m.id} className="sub-text sub-you">
              {m.text}
            </div>
          ) : (
            <div key={m.id} className="sub-tool mono">
              {m.text}
            </div>
          ),
        )}
        {working && (
          <div className="sub-live">
            <Dot status="running" /> {helper.status_note ?? t('working')}
          </div>
        )}
        {helper.status === 'error' && <div className="sub-error">{helper.status_note ?? t('Something went wrong.')}</div>}
        {approval && renderApproval(approval, name)}
      </div>
      <NoteInput
        id={`helper-note-${helper.id}`}
        placeholder={working ? t('Steer {name}…', { name }) : t('Message {name}…', { name })}
        via={t('direct')}
        viaTitle={
          helper.second_worker
            ? t('{name} is {parent} on another task: it gets your message as is and replies here.', { name, parent: mateName })
            : t('{name} is a mate of its own: it gets your message as is. {parent} sees its replies.', { name, parent: mateName })
        }
        send={async (text) => void (await bridge.api('POST', '/v1/messages', { targets: { ids: [helper.id] }, text, steer: working, via: 'box' }))}
      />
    </>
  )
}
