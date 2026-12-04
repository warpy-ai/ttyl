// One mate as a session in the one window: its stream first (the mate's
// box), then the terminals the session owns, picked by a row of mode symbols.
// Mates can open tabs too (a dev server in Run, a file in nvim); those
// never take the keyboard from you, they just show up with a dot.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { MateView, TermView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { keyIndex, matches } from '../lib/keys.ts'
import { Box } from './Box.tsx'
import { TerminalView } from './TerminalView.tsx'

export type SessionTab = 'stream' | string
type Mode = 'stream' | 'shell' | 'nvim' | 'run'

const NO_TERMS: TermView[] = []

/** The session's terminals, live; null until the first list arrives. */
export function useTerms(bridge: Bridge, mateId: string): TermView[] | null {
  const [terms, setTerms] = useState<TermView[] | null>(null)
  useEffect(() => {
    let live = true
    bridge.api<TermView[]>('GET', `/v1/mates/${mateId}/terms`).then(
      (ts) => live && setTerms(ts ?? []),
      () => live && setTerms([]),
    )
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'term' && ev.term.mate_id === mateId) {
        setTerms((ts) => ts && (ts.some((x) => x.id === ev.term.id) ? ts.map((x) => (x.id === ev.term.id ? ev.term : x)) : [...ts, ev.term]))
      } else if (ev.type === 'term_closed' && ev.mate_id === mateId) {
        setTerms((ts) => ts && ts.filter((x) => x.id !== ev.id))
      }
    })
    return () => {
      live = false
      off()
    }
  }, [bridge, mateId])
  return terms
}

function KindIcon({ kind }: { kind: TermView['kind'] | 'stream' }) {
  const p = { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (kind === 'stream')
    return (
      <svg {...p}>
        <path d="M2 3h8M2 6h6M2 9h4" />
      </svg>
    )
  if (kind === 'run')
    return (
      <svg {...p}>
        <path d="M3.5 2.2v7.6L9.6 6z" />
      </svg>
    )
  if (kind === 'nvim')
    return (
      <svg {...p}>
        <path d="M2.5 9.8V2.2l7 7.6V2.2" />
      </svg>
    )
  return (
    <svg {...p}>
      <path d="M2.5 3.5 5 6 2.5 8.5M6.5 9h3" />
    </svg>
  )
}

interface Props {
  bridge: Bridge
  state: DaemonState
  mate: MateView
  focused: boolean
  /** Expanded over the other tiles (⌘⇧E). */
  expanded: boolean
  /** Focus mode (⌘⇧F). */
  focusMode: boolean
}

export function SessionPane({ bridge, state, mate, focused, expanded, focusMode }: Props) {
  const listed = useTerms(bridge, mate.id)
  const terms = listed ?? NO_TERMS
  const [tab, setTab] = useState<SessionTab>('stream')
  // Tabs a mate opened that you haven't looked at yet.
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const seen = useRef<Set<string> | null>(null)

  useEffect(() => {
    if (!listed) return
    // The first list is what was already there; only later ones are new.
    if (seen.current === null) {
      seen.current = new Set(terms.map((x) => x.id))
      return
    }
    const added = terms.filter((x) => !seen.current!.has(x.id))
    for (const x of added) seen.current.add(x.id)
    const byMate = added.filter((x) => x.opened_by !== 'owner').map((x) => x.id)
    if (byMate.length) setFresh((f) => new Set([...f, ...byMate]))
    const mine = added.find((x) => x.opened_by === 'owner')
    if (mine) setTab(mine.id)
  }, [terms])
  useEffect(() => {
    if (tab !== 'stream' && !terms.some((x) => x.id === tab)) setTab('stream')
  }, [terms, tab])

  const pick = (id: SessionTab) => {
    setTab(id)
    if (fresh.has(id)) setFresh((f) => new Set([...f].filter((x) => x !== id)))
  }
  const open = async (kind: 'shell' | 'run' | 'nvim', command?: string) => {
    await bridge.api('POST', `/v1/mates/${mate.id}/terms`, { kind, ...(command ? { command } : {}) }).catch(() => {})
  }
  const closeTab = (id: string) => void bridge.api('DELETE', `/v1/terms/${id}`).catch(() => {})

  // ⌘T a terminal, ⌃Tab / ⌃⇧Tab walk the tabs, ⌘⇧W on a terminal closes it.
  const order = useMemo(() => ['stream', ...terms.map((x) => x.id)], [terms])
  useEffect(() => {
    if (!focused) return
    const onKey = (e: KeyboardEvent) => {
      const step = keyIndex(e, 'box-tab')
      if (step >= 0) {
        e.preventDefault()
        const at = order.indexOf(tab)
        pick(order[(at + (step === 1 ? order.length - 1 : 1)) % order.length]!)
      } else if (matches(e, 'box-terminal')) {
        e.preventDefault()
        void open('shell')
      } else if (matches(e, 'terminal-close') && tab !== 'stream') {
        e.preventDefault()
        e.stopImmediatePropagation()
        closeTab(tab)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // Stream, Terminal and Neovim are modes of one session, not tabs to add:
  // a fixed row of symbols that marks where you are. Picking a mode with
  // nothing behind it opens it; picking the mode you are in again walks its
  // terminals. Run shows only while a command runs.
  const ofKind = (k: Mode) => terms.filter((x) => (k === 'shell' ? x.kind !== 'run' && x.kind !== 'nvim' : x.kind === k))
  const current: Mode = tab === 'stream' ? 'stream' : (terms.find((x) => x.id === tab)?.kind as Mode | undefined) ?? 'shell'
  const pickMode = (k: Mode) => {
    if (k === 'stream') return pick('stream')
    const list = ofKind(k)
    if (!list.length) return void open(k === 'run' ? 'shell' : k)
    const at = list.findIndex((x) => x.id === tab)
    pick(list[(at + 1) % list.length]!.id)
  }
  const modes: Mode[] = ['stream', 'shell', 'nvim', ...(ofKind('run').length ? (['run'] as const) : [])]
  const label: Record<Mode, string> = { stream: t('Stream'), shell: t('Terminal'), nvim: t('Neovim'), run: t('Run') }
  const key: Partial<Record<Mode, string>> = { shell: '⌘T' }
  const tabs = (
    <div className="session-tabs" role="tablist" aria-label={t('Session tabs')}>
      {modes.map((k) => {
        const list = k === 'stream' ? [] : ofKind(k)
        const on = current === k
        const here = list.find((x) => x.id === tab)
        const tip = [
          key[k] ? `${label[k]} (${key[k]})` : label[k],
          here ? `${here.command.join(' ')}\n${here.cwd}` : '',
          list.length > 1 ? t('{n} open: click again for the next', { n: list.length }) : '',
          k !== 'stream' && !list.length ? t('Opens one in the workspace') : '',
          on && k !== 'stream' ? t('⌘⇧W closes it') : '',
        ].filter(Boolean).join('\n')
        return (
          <button
            key={k}
            role="tab"
            aria-selected={on}
            aria-label={label[k]}
            title={tip}
            className={`session-tab mode-${k}${on ? ' on' : ''}${list.length ? ' open' : ''}${here?.exited != null ? ' exited' : ''}`}
            onClick={() => pickMode(k)}
          >
            <KindIcon kind={k} />
            {list.length > 1 && <span className="tab-count">{list.length}</span>}
            {list.some((x) => fresh.has(x.id)) && <span className="tab-dot" aria-label={t('new')} />}
          </button>
        )
      })}
    </div>
  )

  // Terminals stay mounted while the stream shows, so their screens keep.
  const body =
    terms.length === 0 ? null : (
      <div className="session-body" style={{ display: tab === 'stream' ? 'none' : undefined }}>
        {terms.map((x) => (
          <TerminalView key={x.id} bridge={bridge} term={x} visible={tab === x.id} focus={focused} />
        ))}
      </div>
    )

  return (
    <Box
      bridge={bridge}
      state={state}
      mateId={mate.id}
      focused={focused}
      expanded={expanded}
      focusMode={focusMode}
      pane={{ tabs, body, stream: tab === 'stream', showStream: () => pick('stream') }}
    />
  )
}
