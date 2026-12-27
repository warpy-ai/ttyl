// The import sheet: Mod+K "Import projects…"
// and Setup's Projects step list the projects ttyl found in other agents'
// sessions, newest first. The session files' candidates paint at once; each
// ACP agent's sessions fold in as its list returns. ↑↓ move, space ticks,
// Mod+A ticks all, ⏎ imports the ticked, and each row shows its import as it
// goes. Esc closes the sheet; an import keeps going in ttyld.

import { Fragment, useEffect, useRef, useState } from 'react'
import { AgentIcon } from '../components/AgentIcon.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { useAgents } from '../lib/agents.ts'
import {
  agentsLine,
  alreadyLabel,
  bringInLabel,
  flip,
  importing,
  importLabel,
  isTicked,
  progressLine,
  rowMeta,
  scanNotes,
  scopedAlreadyLabel,
  scopedGroups,
  startImport,
  tickAll,
  tickedKeys,
  useImports,
  useScan,
  type ImportGroup,
  type ImportScope,
} from '../lib/import.ts'
import { useWorkspaceList } from '../lib/store.ts'
import type { PageProps } from '../onboarding/steps.ts'
import { keyIndex, keyLabel, matches } from '../lib/keys.ts'
import type { Candidate } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

/** Mod+K "Import projects…": the list as a sheet over the sessions. */
export function ImportSheet({ bridge }: { bridge: Bridge }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'import-close') && !(e.target as HTMLElement).closest('input, textarea, select')) void bridge.hideImport()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
  return (
    <div className="import-sheet glass" role="dialog" aria-label={t('Import projects')}>
      <header>
        <span className="manage-title">{t('Import projects')}</span>
        <button className="icon" aria-label={t('Close')} title={t('Close (Esc)')} onClick={() => void bridge.hideImport()}>
          ×
        </button>
      </header>
      <div className="import-body">
        <div className="column">
          <Intro />
          <ImportList bridge={bridge} />
        </div>
      </div>
    </div>
  )
}

/** Setup's Projects step: the same list, once the background service runs. */
export function ImportStep({ bridge, state }: PageProps) {
  return state.status?.daemon ? <ImportList bridge={bridge} /> : <p className="dim center">{t('Waiting for the background service. Set it up under This Mac.')}</p>
}

function Intro() {
  return (
    <div className="title">
      <h1>{t('Bring in your sessions')}</h1>
      <p className="sub">
        {t('ttyl found these folders in your agents’ sessions. Each one you tick brings its sessions from the last 30 days into a project’s backlog: the project that already covers the folder, or a new one.')}
      </p>
    </div>
  )
}

const rowId = (key: string) => `import-${key.replace(/[^\w-]/g, '_')}`

/**
 * The found folders and their sessions. Without `scope` this is the whole
 * scan, as the Mod+K sheet and Setup show it; with one it is a single
 * project's view, grouped and imported into that project (#1081).
 */
export function ImportList({ bridge, scope }: { bridge: Bridge; scope?: ImportScope }) {
  useAgents()
  const { view, error } = useScan(bridge)
  const imports = useImports(bridge)
  const workspaces = useWorkspaceList(bridge)
  const names = new Map([...workspaces.values()].map((w) => [w.n, w.name]))
  /** The owner's own ticks; the rest keep ttyld's. */
  const [own, setOwn] = useState<ReadonlyMap<string, boolean>>(new Map())
  /** The cursor's row: a newer project an agent adds above it doesn't move it. */
  const [at, setAt] = useState<string | null>(null)
  /** Sent from this list: their rows say how it ended, while a reopened sheet shows what ttyld found. */
  const [sentHere, setSentHere] = useState<ReadonlySet<string>>(new Set())
  const [sendError, setSendError] = useState<string | null>(null)
  // Ages read the clock as they render; this redraws them every 30 s.
  const [, redraw] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    const timer = setInterval(() => redraw((n) => n + 1), 30_000)
    // After the sheet takes the keyboard (Window.tsx), the list takes it.
    const frame = requestAnimationFrame(() => list.current?.focus())
    return () => (clearInterval(timer), cancelAnimationFrame(frame))
  }, [])

  const found = view?.candidates ?? []
  const groups: ImportGroup[] = scope ? scopedGroups(found, scope) : []
  // The cursor and Mod+A run over the rows as they read, down the groups.
  const candidates = scope ? groups.flatMap((g) => g.rows) : found
  const first = candidates[0]?.key
  useEffect(() => {
    if (first) setAt((a) => a ?? first)
  }, [first])
  const cursor = Math.max(0, candidates.findIndex((c) => c.key === at))
  const current = candidates[cursor]
  useEffect(() => {
    if (current) document.getElementById(rowId(current.key))?.scrollIntoView({ block: 'nearest' })
  }, [current?.key])

  const sendable = tickedKeys(candidates, own, imports)
  const toggle = (c: Candidate) => setOwn((o) => flip(c, o, imports))
  // A row is unticked once ttyld takes its import; a refused one stays ticked.
  const send = () => {
    if (!sendable.length) return
    setSendError(null)
    // Sent from the button, which then goes quiet: the keyboard goes back to the list.
    list.current?.focus()
    const taken = (keys: string[]) => {
      setSentHere((s) => new Set([...s, ...keys]))
      setOwn((o) => new Map([...o, ...keys.map((k) => [k, false] as const)]))
    }
    startImport(bridge, sendable, taken, scope ? () => scope.workspace : undefined).catch((e) => setSendError(String((e as Error).message ?? e)))
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const move = keyIndex(e, 'import-move')
    if (move >= 0) {
      const next = candidates[Math.min(candidates.length - 1, Math.max(0, cursor + (move === 1 ? 1 : -1)))]
      if (next) setAt(next.key)
    } else if (matches(e, 'import-tick') && current) toggle(current)
    else if (matches(e, 'import-all')) setOwn((o) => tickAll(candidates, o, imports))
    else if (matches(e, 'import-send')) send()
    else return
    e.preventDefault()
  }

  const now = Date.now()
  const notes = view ? scanNotes(view) : []
  /** Each row's place in the flat order, so a grouped row knows where the cursor is. */
  const order = new Map(candidates.map((c, i) => [c.key, i] as const))

  const row = (c: Candidate, i: number) => {
    const ticked = isTicked(c, own, imports)
    // An import still going, or one sent from here.
    const sent = importing(imports, c.key) || (sentHere.has(c.key) && imports.has(c.key))
    const already = scope ? scopedAlreadyLabel(c, scope, names) : alreadyLabel(c, names)
    return (
      <li
        key={c.key}
        id={rowId(c.key)}
        role="option"
        aria-selected={ticked}
        className={`import-row${i === cursor ? ' cursor' : ''}${ticked ? ' on' : ''}`}
        onClick={() => (setAt(c.key), toggle(c), list.current?.focus())}
      >
        <span className="check" aria-hidden="true" />
        <span className="main">
          <span className="line1">
            <b>{c.name}</b>
            {c.repo && <span className="mono dim repo">{c.repo}</span>}
          </span>
          <span className="dim sub-line">{rowMeta(c, now)}</span>
          {(already || sent) && (
            <span className={`state ${sent ? (imports.get(c.key)?.state ?? 'waiting') : 'already'}`}>
              {sent ? progressLine(imports.get(c.key) ?? undefined, names) : already}
            </span>
          )}
        </span>
        <span className="agents" title={agentsLine(c)}>
          {c.agents.map((a) => (
            <span key={a.agent} className="agent-count">
              <AgentIcon agent={a.agent} size={14} />
              <span className="mono">{a.sessions}</span>
            </span>
          ))}
        </span>
      </li>
    )
  }

  return (
    <div className="import-list">
      {!view && !error && <p className="dim center">{t('Looking at your agents’ sessions…')}</p>}
      {error && <div className="manage-error">{error}</div>}
      {notes.length > 0 && (
        <ul className="import-notes" aria-live="polite">
          {notes.map((n, i) => (
            <li key={n} className={i === 0 && view?.asking?.length ? 'asking' : undefined}>
              {n}
            </li>
          ))}
        </ul>
      )}
      {view && !candidates.length && !view.asking?.length && (
        <p className="dim center">{scope ? t('Nothing from other agents in this project’s folders.') : t('No projects turned up in your agents’ sessions.')}</p>
      )}
      {/* There from the start, empty until candidates come, so it has the keyboard when they do. */}
      <ul
        className="import-rows"
        ref={list}
        tabIndex={0}
        onKeyDown={onKeyDown}
        role="listbox"
        aria-label={scope ? t('Sessions ttyl found in this project’s folders') : t('Projects ttyl found')}
        aria-multiselectable="true"
        aria-activedescendant={current ? rowId(current.key) : undefined}
      >
        {scope
          ? groups.map((g) => (
              <Fragment key={g.id}>
                <li className="import-group" role="presentation">
                  <b>{g.title}</b>
                  <small className="dim">{g.note}</small>
                </li>
                {g.rows.map((c) => row(c, order.get(c.key) ?? 0))}
              </Fragment>
            ))
          : candidates.map(row)}
      </ul>
      {sendError && <div className="manage-error">{sendError}</div>}
      <div className="import-foot">
        <span className="dim keys">{t('↑↓ move · space ticks · {key} all · ⏎ imports', { key: keyLabel('Mod+A') })}</span>
        <button className="btn primary" disabled={!sendable.length} onClick={send}>
          {scope ? bringInLabel(sendable.length) : importLabel(sendable.length)}
          <kbd>⏎</kbd>
        </button>
      </div>
    </div>
  )
}
