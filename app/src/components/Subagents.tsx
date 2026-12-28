// A mate's subagents and helpers in its box (docs/DESIGN.md, "Helpers and
// side panels"): chips in the box's footer, and a side panel that grows out
// of the box's right edge, in the same window, so the two read as one
// panel. Quick agents (Claude Code's own subagents) are steered through
// their parent; helpers are mates of their own and take messages directly.
// An extra worker (`second_worker`) is this mate on another task: it shows
// where a helper does, under its own words.
// Everything shown here comes from the model and is plain text.

import { useEffect, useRef, useState, type ReactNode, type SetStateAction, type UIEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { agentOf, modelLabel } from '../lib/agents.ts'
import { label, useMessages } from '../lib/store.ts'
import type { ApprovalView, ArtifactComment, ArtifactKind, ArtifactView, MateView, Status, SubagentDetail, SubagentStatus } from '../lib/types.ts'
import { AgentIcon } from './AgentIcon.tsx'
import { Reply } from './Reply.tsx'
import type { Refs } from '../lib/refs.ts'
import { isIssue, onIssueMarked, parsePullTab } from '../lib/pulls.ts'
import { PullTab } from './PullTab.tsx'
import { ChangesTab } from './ChangesTab.tsx'
import { parseChangesTab } from '../lib/changes.ts'
import { ArtifactGlyph, ArtifactTab } from './ArtifactTab.tsx'
import type { ArtifactDraft } from '../lib/artifactDraft.ts'
import { imageType, parseArtifactTab, type ArtifactTab as ArtTab } from '../lib/artifacts.ts'
import { JOURNAL_TAB, JournalGlyph } from './Journal.tsx'
import { SIM_TAB } from './Simulator.tsx'
import { DETAILS_TAB } from '../lib/details.ts'
import { CREW_TAB } from '../lib/crew.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { keyLabel, modDown } from '../lib/keys.ts'
import { HeaderMenu } from '../views/HeaderMenu.tsx'
import { SURFACES, parseSurfaceTab, type Dock, type SurfaceBackends, type SurfaceKind } from '../lib/surfaces.ts'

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

/** A tab in the side panel: a helper or a quick agent. */
/** A pull request's glyph: two branches joining. */
function PrGlyph() {
  return (
    <svg className="pr-glyph" width="12" height="12" viewBox="0 0 16 16" aria-hidden>
      <path
        fill="currentColor"
        d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"
      />
    </svg>
  )
}

/** A terminal's glyph: a prompt and a line, as the header switch draws it. */
function TermGlyph() {
  return (
    <svg className="pr-glyph" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 7l5 5-5 5M12 18h7" />
    </svg>
  )
}

/** An issue's glyph: a dot in a ring. */
function IssueGlyph() {
  return (
    <svg className="pr-glyph" width="12" height="12" viewBox="0 0 16 16" aria-hidden>
      <path fill="currentColor" d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />
      <path fill="currentColor" d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z" />
    </svg>
  )
}

/** The side panel's Artifacts tab: everything the mate has made, opened from the "+" menu. */
export const ARTIFACTS_TAB = 'artifacts'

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
function ArtifactsList({ bridge, artifacts, mateName, onOpen }: { bridge: Bridge; artifacts: ArtifactView[]; mateName: string; onOpen(a: ArtifactView): void }) {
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
        <p className="dim side-art-empty">{t('Nothing yet. What {name} publishes shows here.', { name: mateName })}</p>
      )}
      {rest.map((a) => (
        <button key={a.id} className="side-art-item" onClick={() => onOpen(a)}>
          <b>{a.title}</b>
          <span className="dim">{line(a)}</span>
        </button>
      ))}
      {first && <p className="dim side-art-foot">{t('Everything {name} has made in this project.', { name: mateName })}</p>}
    </div>
  )
}

/** A surface's name in the "+" menu and on its tab. */
export function surfaceName(k: SurfaceKind): string {
  return { browser: t('Browser'), terminal: t('Terminal'), files: t('Files'), diff: t('Diff'), pr: t('Issue or pull request'), linked: t('Linked items') }[k]
}

function tabOf(
  id: string,
  agents: SubagentDetail[],
  helpers: MateView[],
  artifacts: Map<string, ArtifactView>,
): { name: string; title: string; icon: string; kind?: ArtifactKind; count?: number; dot: SubagentStatus | 'ask' | null } | null {
  if (id === SIM_TAB) return { name: t('Simulator'), title: t('The booted iOS Simulator'), icon: 'list', dot: null }
  if (id === ARTIFACTS_TAB) return { name: t('Artifacts'), title: t('Everything this mate has made'), icon: 'list', count: artifacts.size, dot: null }
  if (id === DETAILS_TAB) return { name: t('Details'), title: t('Status, issues and pull requests, artifacts and background tasks'), icon: 'list', dot: null }
  if (id === CREW_TAB) return { name: t('Crew'), title: t('How the team is working: its events as they happen'), icon: 'list', dot: null }
  const surf = parseSurfaceTab(id)
  if (surf) {
    const name = surfaceName(surf.kind)
    return { name: surf.n > 1 ? `${name} ${surf.n}` : name, title: name, icon: surf.kind === 'terminal' ? 'terminal' : 'list', dot: null }
  }
  if (id === JOURNAL_TAB) return { name: t('Journal'), title: t('One line per session it wrapped up'), icon: 'journal', dot: null }
  const art = parseArtifactTab(id)
  if (art) {
    const a = artifacts.get(art)
    return { name: a?.title ?? t('Artifact'), title: a?.title ?? t('Artifact'), icon: 'artifact', kind: a?.kind ?? 'doc', dot: null }
  }
  if (parseChangesTab(id)) return { name: t('Changes'), title: t('What this turn changed'), icon: 'list', dot: null }
  const pr = parsePullTab(id)
  if (pr) return { name: `#${pr.n}`, title: `${pr.repo}#${pr.n}`, icon: isIssue(`${pr.repo}#${pr.n}`) ? 'issue' : 'pr', dot: null }
  const h = helpers.find((x) => x.id === id)
  if (h) return { name: label(h), title: h.second_worker ? t('Extra worker {name}', { name: label(h) }) : t('Helper {name}', { name: label(h) }), icon: agentOf(h.model).id, dot: helperDot(h.status) }
  const sub = agents.find((x) => x.id === id)
  if (sub) return { name: subagentName(sub), title: sub.description, icon: 'claude', dot: sub.status }
  return null
}

export function SubagentPanel({
  bridge,
  mateId,
  mateName,
  agents,
  helpers,
  approvals,
  renderApproval,
  tabs,
  active,
  dots,
  onPick,
  onCloseTab,
  onClose,
  width,
  refs,
  artifacts,
  artTabs,
  drafts,
  onArtTab,
  comments,
  journal,
  details,
  crew,
  onOpenArtifact,
  simulator,
  surfaces,
  onOpenSurface,
  onOpenTab,
  dock,
  onDock,
  wide,
  onWide,
  overflow,
}: {
  /** What backs each surface of the "+" menu; a kind without one is greyed out. */
  surfaces: SurfaceBackends
  /** The "+" menu picked a surface. */
  onOpenSurface(kind: SurfaceKind): void
  /** The "+" menu opens a built-in tab (Details, Artifacts, Crew, Journal) that isn't open. */
  onOpenTab(id: string): void
  dock: Dock
  onDock(d: Dock): void
  /** The panel is over the whole box. */
  wide: boolean
  onWide(w: boolean): void
  /** The box's commands that used to sit in its header, as the "…" menu's items. */
  overflow(close: () => void): ReactNode
  /** The Simulator tab's content, while a simulator is booted (components/Simulator.tsx). */
  simulator: ReactNode
  /** Opens one of the mate's artifacts in its own tab. */
  onOpenArtifact(a: ArtifactView): void
  /** The journal tab's content (components/Journal.tsx). */
  journal: ReactNode
  /** The Details tab's content (components/Details.tsx). */
  details?: ReactNode
  /** The Crew tab's content (components/Crew.tsx), where Crew is on. */
  crew?: ReactNode
  /** The mate's artifacts at their newest, and what each artifact tab shows. */
  artifacts: Map<string, ArtifactView>
  artTabs: Record<string, ArtTab>
  /** What the mate is writing now, by the artifact tab's id (lib/artifactDraft.ts). */
  drafts: Record<string, ArtifactDraft>
  onArtTab(id: string, tab: SetStateAction<ArtTab>): void
  /** The comments on the mate's docs, by artifact id. */
  comments: Map<string, ArtifactComment[]>
  /** Set by the divider beside it. */
  width: number
  /** Links and #N references in the helper's words. */
  refs?: Refs
  bridge: Bridge
  mateId: string
  mateName: string
  agents: SubagentDetail[]
  helpers: MateView[]
  approvals: ApprovalView[]
  /** The box's approval card, for a helper that needs a yes. */
  renderApproval(a: ApprovalView, name: string): ReactNode
  /** The subagents and helpers open as tabs, in the order they were opened. */
  tabs: string[]
  active: string
  /** Tabs that came up on their own and haven't been looked at: a terminal a mate opened (#1086). */
  dots?: Set<string>
  onPick(id: string): void
  onCloseTab(id: string): void
  onClose(): void
}) {
  // A #N tab that turns out to be an issue swaps its glyph.
  const [, bump] = useState(0)
  useEffect(() => onIssueMarked(() => bump((x) => x + 1)), [])
  const [plus, setPlus] = useState(false)
  const [more, setMore] = useState(false)
  // The tab in front stays in view when the strip scrolls.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('.sub-tab.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.length])
  // With the "+" menu open, a surface's letter opens it (the key shown beside it).
  useEffect(() => {
    if (!plus) return
    const down = (e: KeyboardEvent) => {
      if (modDown(e) || e.altKey) return
      const hit = SURFACES.find((s) => s.key.toLowerCase() === e.key.toLowerCase())
      if (!hit || !surfaces[hit.kind]) return
      e.preventDefault()
      e.stopPropagation()
      setPlus(false)
      onOpenSurface(hit.kind)
    }
    window.addEventListener('keydown', down, true)
    return () => window.removeEventListener('keydown', down, true)
  }, [plus, surfaces, onOpenSurface])
  const pull = parsePullTab(active)
  const changesTurn = parseChangesTab(active)
  const art = parseArtifactTab(active)
  const artTab = art ? artTabs[art] : undefined
  const helper = helpers.find((x) => x.id === active)
  const a = agents.find((x) => x.id === active)
  const journalOn = active === JOURNAL_TAB
  const listOn = active === ARTIFACTS_TAB
  const detailsOn = active === DETAILS_TAB && details != null
  const crewOn = active === CREW_TAB && crew != null
  const simOn = active === SIM_TAB && simulator != null
  const surf = parseSurfaceTab(active)
  // Every open surface tab is drawn, and all but the one in front are
  // hidden (#1086): a terminal's shell or a browser's page would otherwise
  // be torn down on each tab switch. The other tabs keep today's behaviour.
  const surfTabs = tabs.flatMap((id) => {
    const kind = parseSurfaceTab(id)?.kind
    const render = kind && surfaces[kind]?.render
    return render ? [{ id, body: render(id, id === active) }] : []
  })
  const surfOn = surf != null && surfaces[surf.kind]?.render != null
  const surfBody = surf && !surfOn ? <div className="sub-body"><div className="sub-live">{t('Not available yet')}</div></div> : undefined
  if (!a && !helper && !pull && !changesTurn && !artTab && !journalOn && !listOn && !simOn && !detailsOn && !crewOn && !surfOn && surfBody == null) return null
  const running = pull || changesTurn || artTab || journalOn || listOn || simOn || detailsOn || crewOn || surf != null ? false : helper ? helper.status === 'running' || helper.status === 'stalled' : a!.status === 'running'
  const stop = () =>
    void bridge.api('POST', helper ? `/v1/mates/${helper.id}/stop` : `/v1/mates/${mateId}/subagents/${a!.id}/stop`).catch(() => {})
  // One view open (#800, the Quiet frame's side panel): its name and a close
  // at the far right, no pills. Two or more: the strip of tabs.
  // Details is the base view, never a tab (#850): it shows when no tab is in front.
  const shown = tabs.flatMap((id) => {
    const tab = id === DETAILS_TAB ? null : tabOf(id, agents, helpers, artifacts)
    return tab ? [{ id, tab }] : []
  })
  const builtins = [DETAILS_TAB, ARTIFACTS_TAB, ...(crew != null ? [CREW_TAB] : []), JOURNAL_TAB].filter((id) => (id === DETAILS_TAB ? active !== DETAILS_TAB : !tabs.includes(id)))

  return (
    <aside
      className={`sub-panel${wide ? ' wide' : ''}`}
      data-dock={dock}
      style={{ width }}
      aria-label={surf ? surfaceName(surf.kind) : simOn ? t('Simulator') : crewOn ? t('Crew') : detailsOn ? t('Details') : listOn ? t('Artifacts') : journalOn ? t('Journal') : artTab ? t('Artifact {name}', { name: artifacts.get(art!)?.title ?? '' }) : changesTurn ? t('Changes') : pull ? t('Pull request {ref}', { ref: `${pull.repo}#${pull.n}` }) : helper ? t('Helper {name}', { name: label(helper) }) : t('Subagent {name}', { name: subagentName(a!) })}
    >
      <div className="sub-tabs">
        <div className="sub-tab-list" ref={list}>
        {detailsOn && <span className="sub-base">{t('Details')}</span>}
        {shown.map(({ id, tab }) => (
          <span key={id} className={`sub-tab${id === active ? ' on' : ''}`}>
            <button className="sub-tab-pick" onClick={() => onPick(id)} title={tab.title}>
              {tab.icon === 'list' ? null : tab.kind ? <ArtifactGlyph kind={tab.kind} size={12} /> : tab.icon === 'journal' ? <JournalGlyph /> : tab.icon === 'terminal' ? <TermGlyph /> : tab.icon === 'pr' ? <PrGlyph /> : tab.icon === 'issue' ? <IssueGlyph /> : <AgentIcon agent={tab.icon} size={12} />}
              <span className="sub-name">{tab.name}</span>
              {tab.count != null && <span className="sub-count">{tab.count}</span>}
              {tab.dot && <Dot status={tab.dot} />}
              {dots?.has(id) && <span className="tab-dot" aria-label={t('new')} />}
            </button>
            <button className="sub-tab-x" aria-label={t('Close {name}', { name: tab.name })} onClick={() => (id === SIM_TAB ? onClose() : onCloseTab(id))}>
              ×
            </button>
          </span>
        ))}
        </div>
        <HeaderMenu
          open={plus}
          setOpen={setPlus}
          className="sub-plus sub-tool"
          label={t('Open a surface')}
          title={t('Open a surface')}
          button={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <path d="M12 5v14M5 12h14" />
            </svg>
          }
        >
          <div className="menu-head">{t('Open a surface')}</div>
          {SURFACES.map(({ kind, key }) => {
            const on = surfaces[kind] != null
            return (
              <button
                key={kind}
                role="menuitem"
                disabled={!on}
                title={on ? undefined : t('Not available yet')}
                onClick={() => (setPlus(false), onOpenSurface(kind))}
              >
                {surfaceName(kind)} <kbd className="key">{key}</kbd>
              </button>
            )
          })}
          {builtins.length > 0 && <hr />}
          {builtins.map((id) => (
            <button key={id} role="menuitem" onClick={() => (setPlus(false), onOpenTab(id))}>
              {tabOf(id, agents, helpers, artifacts)!.name}
            </button>
          ))}
        </HeaderMenu>
        <span style={{ flex: 1 }} />
        {running && (
          <button className="icon-btn" title={helper?.second_worker ? t('Stop what this worker is doing') : helper ? t('Stop what this helper is doing') : t('Stop this subagent')} aria-label={t('Stop')} onClick={stop}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" />
            </svg>
          </button>
        )}
        <button
          className={`icon-btn sub-tool${dock === 'bottom' ? ' on' : ''}`}
          title={dock === 'bottom' ? t('Dock to the side') : t('Dock to the bottom')}
          aria-label={dock === 'bottom' ? t('Dock to the side') : t('Dock to the bottom')}
          onClick={() => onDock(dock === 'bottom' ? 'side' : 'bottom')}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d={dock === 'bottom' ? 'M15 4v16' : 'M3 14h18'} />
          </svg>
        </button>
        <button
          className={`icon-btn sub-tool${wide ? ' on' : ''}`}
          title={wide ? t('Shrink the panel') : t('Expand the panel')}
          aria-label={wide ? t('Shrink the panel') : t('Expand the panel')}
          aria-pressed={wide}
          onClick={() => onWide(!wide)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d={wide ? 'M20 10h-6V4M4 14h6v6M14 10l7-7M3 21l7-7' : 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7'} />
          </svg>
        </button>
        <HeaderMenu
          open={more}
          setOpen={setMore}
          className="sub-more sub-tool"
          label={t('More')}
          title={t('More')}
          button={
            <svg width="15" height="15" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
              <circle cx="2.5" cy="6" r="1.1" />
              <circle cx="6" cy="6" r="1.1" />
              <circle cx="9.5" cy="6" r="1.1" />
            </svg>
          }
        >
          {surf && active && surfaces[surf.kind]?.menu?.(active, () => setMore(false))}
          {overflow(() => setMore(false))}
          <hr />
          <button role="menuitem" onClick={() => (setMore(false), onClose())}>
            {t('Close panel')} <kbd className="key">{keyLabel('Mod+[')}</kbd>
          </button>
        </HeaderMenu>
        {detailsOn && (
          <button className="icon-btn sub-close" aria-label={t('Close panel')} title={t('Close panel')} onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </div>
      {surfTabs.map(({ id, body }) => (
        <div key={id} className={`sub-surface${id === active ? ' on' : ''}`} style={{ display: id === active ? undefined : 'none' }}>
          {body}
        </div>
      ))}
      {surf ? (
        // Its body is up above, kept mounted; `surfBody` is the note for a
        // surface kind nothing backs yet.
        surfBody
      ) : simOn ? (
        simulator
      ) : detailsOn ? (
        details
      ) : crewOn ? (
        crew
      ) : listOn ? (
        <ArtifactsList bridge={bridge} artifacts={[...artifacts.values()]} mateName={mateName} onOpen={onOpenArtifact} />
      ) : journalOn ? (
        journal
      ) : art && artTab ? (
        <ArtifactTab key={active} bridge={bridge} id={art} view={artifacts.get(art)} tab={artTab} onTab={(next) => onArtTab(art, next)} comments={comments.get(art)} draft={drafts[art]} />
      ) : changesTurn ? (
        <ChangesTab key={active} bridge={bridge} mateId={mateId} turn={changesTurn} />
      ) : pull ? (
        <PullTab key={active} bridge={bridge} repo={pull.repo} n={pull.n} mateId={mateId} mateName={mateName} refs={refs} />
      ) : helper ? (
        <HelperBody
          key={helper.id}
          bridge={bridge}
          helper={helper}
          mateName={mateName}
          approval={approvals.find((x) => x.mate_id === helper.id)}
          renderApproval={renderApproval}
          refs={refs}
        />
      ) : (
        <SubagentBody key={a!.id} bridge={bridge} mateId={mateId} mateName={mateName} a={a!} refs={refs} />
      )}
    </aside>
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
