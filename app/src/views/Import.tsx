// The import sheet (docs/PROJECTS-PHASE-5.md, 5.5): Mod+K "Import projects…"
// and Setup's Projects step list the projects ttyl found in other agents'
// sessions, newest first. The session files' candidates paint at once; each
// ACP agent's sessions fold in as its list returns. ↑↓ move, space ticks,
// Mod+A ticks all, ⏎ imports the ticked, and each row shows its import as it
// goes. Esc closes the sheet; an import keeps going in ttyld.

import { useEffect, useRef, useState } from 'react'
import { AgentIcon } from '../components/AgentIcon.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { useAgents } from '../lib/agents.ts'
import {
  agentsLine,
  alreadyLabel,
  flip,
  importing,
  importLabel,
  isTicked,
  progressLine,
  rowMeta,
  scanNotes,
  startImport,
  tickAll,
  tickedKeys,
  useImports,
  useScan,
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
      <h1>{t('Bring in your projects')}</h1>
      <p className="sub">
        {t('ttyl found these in your agents’ sessions. Each one you tick becomes a project, with its sessions from the last 30 days waiting in its backlog.')}
      </p>
    </div>
  )
}

const rowId = (key: string) => `import-${key.replace(/[^\w-]/g, '_')}`

export function ImportList({ bridge }: { bridge: Bridge }) {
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

  const candidates = view?.candidates ?? []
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
    startImport(bridge, sendable, taken).catch((e) => setSendError(String((e as Error).message ?? e)))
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
      {view && !candidates.length && !view.asking?.length && <p className="dim center">{t('No projects turned up in your agents’ sessions.')}</p>}
      {/* There from the start, empty until candidates come, so it has the keyboard when they do. */}
      <ul
        className="import-rows"
        ref={list}
        tabIndex={0}
        onKeyDown={onKeyDown}
        role="listbox"
        aria-label={t('Projects ttyl found')}
        aria-multiselectable="true"
        aria-activedescendant={current ? rowId(current.key) : undefined}
      >
        {candidates.map((c, i) => {
          const ticked = isTicked(c, own, imports)
          // An import still going, or one sent from here.
          const sent = importing(imports, c.key) || (sentHere.has(c.key) && imports.has(c.key))
          const already = alreadyLabel(c, names)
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
        })}
      </ul>
      {sendError && <div className="manage-error">{sendError}</div>}
      <div className="import-foot">
        <span className="dim keys">{t('↑↓ move · space ticks · {key} all · ⏎ imports', { key: keyLabel('Mod+A') })}</span>
        <button className="btn primary" disabled={!sendable.length} onClick={send}>
          {importLabel(sendable.length)}
          <kbd>⏎</kbd>
        </button>
      </div>
    </div>
  )
}
