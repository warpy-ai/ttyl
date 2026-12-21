// The model the addressed mate runs on, as a chip under the composer, and
// the list it opens to switch it: Claude, Codex and the ACP agents in one
// list, a search over them, and under it the highlighted model's speed and
// intelligence and the mate's effort and permissions. Setting those leaves
// the list open; picking a model closes it.

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { agentOf, agentView, modelLabel, runningLabel, offeredAgents, say, type AgentView } from '../lib/agents.ts'
import { EFFORTS, MODES } from '../lib/commands-builtin.ts'
import { t } from '../lib/i18n/index.ts'
import type { MateView, PermissionMode } from '../lib/types.ts'
import { SteerGlyph } from './SteerWheel.tsx'

/** A model's row id: Claude on the profile's model is `null` to ttyld. */
const DEFAULT_ROW = '__ttyl_default__'

/** The list's three groups: the two agents ttyl speaks to directly, and every ACP agent. */
export type Family = 'claude' | 'codex' | 'acp'
const FAMILIES: { id: Family; label: string }[] = [
  { id: 'claude', label: 'CLAUDE' },
  { id: 'codex', label: 'CODEX' },
  { id: 'acp', label: 'ACP' },
]
export const familyOf = (agent: string): Family => (agent === 'claude' ? 'claude' : agent === 'codex' ? 'codex' : 'acp')

export interface Row {
  id: string
  name: string
  family: Family
  /** The agent's label, for an ACP row: there are several. */
  agent?: string
  description: string
  speed?: number
  intelligence?: number
  /** More words the search matches. */
  keywords: string
}

/** Every model to offer, grouped Claude, Codex, ACP, keeping ttyld's order inside each. */
export function rowsOf(agents: AgentView[], current: string | null): Row[] {
  const on = agentOf(current).id
  const shown = [...offeredAgents(agents), ...agents.filter((a) => a.id === on && !a.installed)]
  const rows = shown.flatMap((a) => {
    const family = familyOf(a.id)
    const list: Row[] = a.models.map((m) => ({
      id: m.id ?? DEFAULT_ROW,
      name: say(m.label),
      family,
      agent: family === 'acp' ? a.label : undefined,
      description: say(m.hint) || say(m.label),
      speed: m.speed,
      intelligence: m.intelligence,
      keywords: `${a.label} ${a.maker} ${m.id ?? ''}`.toLowerCase(),
    }))
    // A model set with /model that the agent doesn't list still shows, checked.
    if (a.id === on && current && !a.models.some((m) => m.id === current))
      list.push({ id: current, name: modelLabel(current), family, agent: family === 'acp' ? a.label : undefined, description: t('set with /model'), keywords: current })
    return list
  })
  return FAMILIES.flatMap((f) => rows.filter((r) => r.family === f.id))
}

/** The chip's quieter words: the mate's effort, when set, and its permissions. */
export function settingsDetail(effort: string | null, mode: PermissionMode, applied?: PermissionMode | null): string {
  return [EFFORTS.find((e) => e.id === effort && e.id !== null)?.label, modeLabel(mode, applied)].filter(Boolean).join(' · ')
}

/** The permissions word: the mode the agent is really in when it isn't the chosen one, so the chip never claims more. */
export function modeLabel(mode: PermissionMode, applied?: PermissionMode | null): string | undefined {
  const label = (m: PermissionMode) => MODES.find((x) => x.id === m)?.label
  return applied && applied !== mode ? t('{running} (not {chosen})', { running: label(applied) ?? applied, chosen: label(mode) ?? mode }) : label(mode)
}

/** A pinned mate's lock (S4): the owner steered it, so the Captain leaves it alone. */
function LockGlyph() {
  return (
    <svg className="mp-lock" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  )
}

const SHORT: Record<string, string> = { medium: t('Med'), xhigh: 'XHigh' }

/** Always drawn, rated or not, so the card keeps one height while the pointer moves down the list. */
function Meter({ label, value }: { label: string; value: number | null | undefined }) {
  const said = value == null ? t('Not rated') : t('{n} of {max}', { n: value, max: 5 })
  return (
    <span className="mp-meter">
      <span className="mp-meter-label">{label}</span>
      <span className="mp-bars" role="img" aria-label={said}>
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className={value != null && i < value ? 'on' : ''} />
        ))}
      </span>
      <span className="mp-meter-value">{value == null ? '–' : said}</span>
    </span>
  )
}

export function ModelPick({
  agents,
  current,
  mate,
  forNew,
  onOpenChange,
  onPick,
  onSettings,
  returnFocus,
  defaultName,
  notice,
  chip,
}: {
  /** What the no-model row is called: the router's is Auto. */
  defaultName?: string
  /** Explains why some installed agents are unavailable to this picker. */
  notice?: string
  /** The chip's own face in place of the dot and the name (the Project home's, H1). */
  chip?: ReactNode
  /** What ttyld lists: every agent, whether this Mac has it, and its models. */
  agents: AgentView[]
  current: string | null
  /** The addressed mate, when exactly one is: its effort and mode show too. */
  mate: MateView | null
  forNew: boolean
  onOpenChange(open: boolean): void
  onPick(model: string | null): void
  onSettings(patch: { effort?: string; permission_mode?: PermissionMode; pinned?: boolean }): void
  returnFocus(): void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const value = current ?? DEFAULT_ROW
  const rows = useMemo(() => rowsOf(agents, current).map((r) => (defaultName && r.id === DEFAULT_ROW ? { ...r, name: defaultName } : r)), [agents, current, defaultName])
  const q = query.trim().toLowerCase()
  const found = q ? rows.filter((r) => `${r.name} ${r.agent ?? ''} ${r.keywords}`.toLowerCase().includes(q)) : rows
  const [active, setActive] = useState(value)
  const root = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listId = useId()
  const on = agentOf(current).id
  const effortReaches = agentView(on)?.effort ?? on === 'claude'
  const effort = mate?.effort ?? null
  const mode = mate?.permission_mode ?? 'ask'
  const missing = agents.filter((a) => !a.installed && a.id !== 'claude' && a.id !== on)
  const shown = found.find((r) => r.id === active) ?? found[0]

  /** Closing hands the keyboard back to the bar, unless a click outside put it somewhere else. */
  const toggle = (next: boolean, refocus = true) => {
    setOpen(next)
    onOpenChange(next)
    if (next) {
      setQuery('')
      setActive(value)
    } else if (refocus) returnFocus()
  }
  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && toggle(false, false)
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  // The card grows upward from the chip: cap it to the room above, so a short panel scrolls the
  // list instead of letting the details draw over it or off the top.
  const [room, setRoom] = useState<number | undefined>()
  useLayoutEffect(() => {
    if (!open) return
    const fit = () => {
      const chip = root.current
      if (!chip) return
      let top = 0
      for (let el = chip.parentElement; el; el = el.parentElement) {
        const o = getComputedStyle(el)
        if (o.overflowY !== 'visible' || o.overflowX !== 'visible') {
          top = el.getBoundingClientRect().top
          break
        }
      }
      setRoom(Math.max(280, chip.getBoundingClientRect().top - top - 34 - 8))
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open])
  useEffect(() => {
    if (open) root.current?.querySelector(`[data-id="${CSS.escape(shown?.id ?? '')}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, shown?.id])

  const pick = (id: string) => {
    toggle(false)
    if (id !== value) onPick(id === DEFAULT_ROW ? null : id)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') return void (e.preventDefault(), e.stopPropagation(), toggle(false))
    // The list keys belong to the search field; the effort and permissions buttons keep theirs.
    if (e.target !== search.current) return
    const i = found.findIndex((r) => r.id === shown?.id)
    const go = (j: number) => (e.preventDefault(), found.length && setActive(found[(j + found.length) % found.length]!.id))
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(found.length - 1)
    else if (e.key === 'Enter' && shown) (e.preventDefault(), pick(shown.id))
  }
  const pinned = !!mate?.steer?.pinned
  const byCaptain = !pinned && mate?.steer?.by === 'captain'
  const detail = mate ? settingsDetail(effortReaches ? effort : null, mode, mate.mode_applied) : ''
  // With no pick, the footer names the model the session says it runs.
  const shownName = !current && defaultName ? defaultName : !current && mate?.model_running ? runningLabel(mate.model_running) : modelLabel(current)
  const nextMode = MODES[(MODES.findIndex((m) => m.id === mode) + 1) % MODES.length]!
  return (
    <div className="model-pick" ref={root} data-family={familyOf(on)}>
      <button
        type="button"
        className="mp-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('Model: {model}', { model: shownName })}
        title={forNew ? t('Model for the next new mate (/model)') : defaultName ? t('Captain model') : t('Model for this mate (/model). An idle mate restarts on it.')}
        onClick={() => toggle(!open)}
      >
        {chip ?? (
          <>
            {pinned ? <LockGlyph /> : <span className="mp-dot" data-family={familyOf(on)} aria-hidden />}
            <span className="mp-name">{shownName}</span>
            {detail && <span className="mp-detail">{detail}</span>}
            {pinned && <span className="mp-pinned-by">{t('pinned by you')}</span>}
            {byCaptain && (
              <span className="mp-captain-tag" title={t('The Captain last changed this mate. Steer it to take it back.')}>
                <SteerGlyph size={11} />
                {t('Captain')}
              </span>
            )}
          </>
        )}
      </button>
      {open && (
        <div className="mp-panel" onKeyDown={onKey} style={room ? { maxHeight: room } : undefined}>
          <label className="mp-search">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4.5 4.5" />
            </svg>
            <input
              ref={search}
              value={query}
              placeholder={t('Search models')}
              aria-label={t('Search models')}
              aria-controls={listId}
              aria-activedescendant={shown ? `${listId}-${shown.id}` : undefined}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="mp-list" role="listbox" id={listId} aria-label={t('Models')}>
            {FAMILIES.map((f) => {
              const group = found.filter((r) => r.family === f.id)
              if (!group.length) return null
              return [
                <span key={f.id} className="mp-group" role="presentation">
                  {f.label}
                </span>,
                ...group.map((r) => (
                  <div
                    key={r.id}
                    id={`${listId}-${r.id}`}
                    role="option"
                    data-id={r.id}
                    aria-selected={r.id === value}
                    className={`mp-row${r.id === shown?.id ? ' active' : ''}`}
                    onPointerMove={() => r.id !== active && setActive(r.id)}
                    onClick={() => pick(r.id)}
                  >
                    <span className="mp-dot" data-family={r.family} aria-hidden />
                    <span className="mp-row-name">{r.name}</span>
                    {r.agent && <span className="mp-row-agent">{r.agent}</span>}
                    {r.id === value && (
                      <svg className="mp-check" width="14" height="14" viewBox="0 0 24 24" aria-hidden>
                        <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </div>
                )),
              ]
            })}
            {!found.length && (
              <span className="mp-empty">
                {t('No model matches “{query}”.', { query: query.trim() })}
                {missing.length > 0 &&
                  ` ${t('Not on this Mac: {names}. Install one and sign in to it, and it shows here.', { names: missing.map((a) => a.label).join(', ') })}`}
              </span>
            )}
          </div>
          {notice && <span className="mp-empty">{notice}</span>}
          {/* Every row always drawn, so the card keeps one height while the picker is open:
              through a search that finds nothing, and when ttyld's agents arrive and the
              effort row would come or go. */}
          <div className="mp-detail-card" data-slot="model-picker-footer">
            <span className="mp-about" title={shown?.description}>
              {shown?.description ?? '\u00a0'}
            </span>
            <Meter label={t('Speed')} value={shown?.speed} />
            <Meter label={t('Intelligence')} value={shown?.intelligence} />
            {mate && (
              <span className="mp-settings">
                {/* An agent with no effort keeps the row's room, unseen, so the card holds its height. */}
                <span
                  className={`mp-seg${effortReaches ? '' : ' off'}`}
                  role={effortReaches ? 'radiogroup' : undefined}
                  aria-label={effortReaches ? t('Effort') : undefined}
                  aria-hidden={!effortReaches || undefined}
                >
                  {EFFORTS.filter((e) => e.id !== null).map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      role="radio"
                      aria-checked={e.id === effort}
                      className={e.id === effort ? 'on' : ''}
                      tabIndex={effortReaches ? undefined : -1}
                      title={e.id === effort ? t("Click again for the model's own") : e.hint || e.label}
                      onClick={() => onSettings({ effort: e.id === effort ? '' : e.id! })}
                    >
                      {SHORT[e.id!] ?? e.label}
                    </button>
                  ))}
                </span>
                <button
                  type="button"
                  className="mp-mode"
                  aria-label={t('Permissions: {mode}', { mode: modeLabel(mode, mate?.mode_applied) ?? mode })}
                  title={
                    mate?.mode_applied && mate.mode_applied !== mode
                      ? t("This agent has no {chosen} mode of its own: it runs in {running}. Click for {next}.", {
                          chosen: MODES.find((m) => m.id === mode)?.label ?? mode,
                          running: MODES.find((m) => m.id === mate.mode_applied)?.label ?? mate.mode_applied,
                          next: nextMode.label,
                        })
                      : t('{hint}. Click for {next}.', { hint: MODES.find((m) => m.id === mode)?.hint ?? '', next: nextMode.label })
                  }
                  onClick={() => onSettings({ permission_mode: nextMode.id })}
                >
                  {modeLabel(mode, mate?.mode_applied)}
                </button>
                {pinned && (
                  <button type="button" className="mp-unpin" title={t('The Captain may steer it again, inside the crew’s bounds')} onClick={() => onSettings({ pinned: false })}>
                    <LockGlyph />
                    {t('Unpin')}
                  </button>
                )}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
