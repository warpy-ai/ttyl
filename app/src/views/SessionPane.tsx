// One mate as a session in the one window: its stream first (the mate's
// box), then the terminals the session owns, picked from one header button.
// Mates can open tabs too (a dev server in Run, a file in nvim); those
// never take the keyboard from you, they just show up with a dot.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge, PaneView } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { MateView, TermView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { keyIndex, keyLabel, matches, terminalKeeps } from '../lib/keys.ts'
import { SignIn } from '../components/SignIn.tsx'
import { Box } from './Box.tsx'
import { TerminalView } from './TerminalView.tsx'
import { HeaderMenu } from './HeaderMenu.tsx'
import { setShownView } from '../lib/pane-view.ts'
import { onMateEvent } from '../lib/mateEvents.ts'

export type SessionTab = 'stream' | string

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
    const off = onMateEvent(bridge, mateId, (ev) => {
      if (ev.type === 'term') {
        setTerms((ts) => ts && (ts.some((x) => x.id === ev.term.id) ? ts.map((x) => (x.id === ev.term.id ? ev.term : x)) : [...ts, ev.term]))
      } else if (ev.type === 'term_closed') {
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

/** The view icons of the header's switch and its menu (design canvas, Views). */
function KindIcon({ kind, size = 16 }: { kind: TermView['kind'] | 'stream'; size?: number }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (kind === 'stream')
    return (
      <svg {...p}>
        <path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4a2 2 0 0 1-2-2z" />
      </svg>
    )
  if (kind === 'run')
    return (
      <svg {...p}>
        <path d="M7 4.5v15l12-7.5z" />
      </svg>
    )
  if (kind === 'nvim')
    return (
      <svg {...p}>
        <path d="M4 6h10M4 12h6M4 18h10M18 5v14M16 5h4M16 19h4" />
      </svg>
    )
  return (
    <svg {...p}>
      <path d="M5 7l5 5-5 5M12 18h7" />
    </svg>
  )
}

interface Props {
  bridge: Bridge
  state: DaemonState
  mate: MateView
  focused: boolean
  /** The stage's count of asks to put the keyboard on a box (stage.ts `focusAsks`). */
  focusAsks: number
  /** Wears the focus ring: the box the input bar addresses, else the focused one. */
  ringed: boolean
  /** Its mate's Mod key in the current project, if it has one. */
  mateKey: number | null
  /** Expanded over the other tiles (Mod+Shift+E). */
  expanded: boolean
  /** Focus mode (Mod+Shift+F). */
  focusMode: boolean
}

export function SessionPane({ bridge, state, mate, focused, focusAsks, ringed, mateKey, expanded, focusMode }: Props) {
  const listed = useTerms(bridge, mate.id)
  // An agent's sign-in shows in the chat, not as a tab (components/SignIn.tsx).
  const terms = useMemo(() => listed?.filter((x) => x.kind !== 'login') ?? NO_TERMS, [listed])
  const login = listed?.filter((x) => x.kind === 'login').at(-1)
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

  // False after `/view` from the input bar, which keeps the keyboard: the
  // terminal it shows doesn't take it until you pick a tab or focus the box,
  // even the box already focused.
  const [takesKeys, setTakesKeys] = useState(true)
  useEffect(() => setTakesKeys(true), [focused, focusAsks])

  const pick = (id: SessionTab) => {
    setTab(id)
    setTakesKeys(true)
    if (fresh.has(id)) setFresh((f) => new Set([...f].filter((x) => x !== id)))
  }
  const open = async (kind: 'shell' | 'run' | 'nvim', command?: string) => {
    setTakesKeys(true)
    await bridge.api('POST', `/v1/mates/${mate.id}/terms`, { kind, ...(command ? { command } : {}) }).catch(() => {})
  }
  const closeTab = (id: string) => void bridge.api('DELETE', `/v1/terms/${id}`).catch(() => {})

  // Mod+K's panel views. An ask waits until the terminals are listed, so
  // "Show terminal" finds a shell that is already open instead of opening one.
  useEffect(() => {
    if (!listed) return
    const show = (view: PaneView) => {
      if (view === 'stream') return pick('stream')
      if (view === 'new-terminal') return void open('shell')
      if (view === 'nvim') return void open('nvim')
      const current = terms.find((x) => x.id === tab)
      const shell = current?.kind === 'shell' ? current : [...terms].reverse().find((x) => x.kind === 'shell')
      if (shell) pick(shell.id)
      else void open('shell')
    }
    return bridge.onAskView(mate.id, (view, keep) => {
      show(view)
      if (keep) setTakesKeys(false)
    })
  })

  // Mod+T a terminal, ⌃Tab / ⌃⇧Tab walk the tabs, Mod+Shift+W on a terminal closes it.
  const order = useMemo(() => ['stream', ...terms.map((x) => x.id)], [terms])
  useEffect(() => {
    if (!focused) return
    const onKey = (e: KeyboardEvent) => {
      if (terminalKeeps(e)) return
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

  // Stream, Terminal and Neovim are one control: a button that shows where
  // you are, and a short menu of the session's views (the stream, each open
  // terminal) and what you can open. ⌃Tab still walks them without the menu.
  const [menu, setMenu] = useState(false)
  // Run a command… and Neovim… ask in the menu itself before they open.
  const [asking, setAsking] = useState<null | 'run' | 'nvim'>(null)
  const [draft, setDraft] = useState('')
  const setMenuOpen = (o: boolean) => {
    setMenu(o)
    if (!o) (setAsking(null), setDraft(''))
  }
  const here = terms.find((x) => x.id === tab)
  const choose = (act: () => void) => () => {
    setMenuOpen(false)
    act()
  }
  const viewName = here ? (here.kind === 'shell' ? t('Terminal') : here.kind === 'nvim' ? t('nvim') : here.title) : t('Chat')
  const shellTab = here?.kind === 'shell' ? here : [...terms].reverse().find((x) => x.kind === 'shell')
  const nvimTab = here?.kind === 'nvim' ? here : [...terms].reverse().find((x) => x.kind === 'nvim')
  const views: { kind: 'stream' | 'shell' | 'nvim'; name: string; command: string; on: boolean; go(): void }[] = [
    { kind: 'stream', name: t('Chat'), command: '/view chat', on: tab === 'stream', go: () => pick('stream') },
    { kind: 'shell', name: t('Terminal'), command: '/view term', on: here?.kind === 'shell', go: () => (shellTab ? pick(shellTab.id) : void open('shell')) },
    { kind: 'nvim', name: t('nvim'), command: '/view nvim', on: here?.kind === 'nvim', go: () => (nvimTab ? pick(nvimTab.id) : void open('nvim')) },
  ]
  const tabs = (
    <HeaderMenu
      open={menu}
      setOpen={setMenuOpen}
      className="session-switch"
      label={t('Main view: {view}. Change view', { view: viewName })}
      title={t('Main view: chat, terminal or nvim ({ctrl}Tab walks them)', { ctrl: keyLabel('Ctrl+') })}
      button={
        <>
          <KindIcon kind={here ? here.kind : 'stream'} size={15} />
          {fresh.size > 0 && <span className="tab-dot" aria-label={t('new')} />}
        </>
      }
    >
      {asking ? (
        <form
          className="session-ask"
          onSubmit={(e) => {
            e.preventDefault()
            const command = draft.trim() || undefined
            if (asking === 'run' && !command) return
            const kind = asking
            setMenuOpen(false)
            void open(kind, command)
          }}
        >
          <KindIcon kind={asking} />
          <input
            autoFocus
            className="mono"
            value={draft}
            placeholder={asking === 'run' ? t('bun run dev') : t('a file, or empty for the folder')}
            aria-label={asking === 'run' ? t('Command to run') : t('File to open in Neovim')}
            onChange={(e) => setDraft(e.target.value)}
          />
        </form>
      ) : (
        <>
          {views.map((v) => (
            <button key={v.kind} role="menuitemradio" className="view-row" aria-checked={v.on} onClick={choose(v.go)}>
              <KindIcon kind={v.kind} /> <span className="view-name">{v.name}</span>
              <span className="view-cmd">{v.command}</span>
            </button>
          ))}
          {terms.length > 0 && <hr />}
          {terms.map((x) => (
            <button
              key={x.id}
              role="menuitemradio"
              aria-checked={tab === x.id}
              className={x.exited != null ? 'exited' : undefined}
              title={`${x.command.join(' ')}\n${x.cwd}${x.opened_by !== 'owner' ? `\n${t('Opened by the mate')}` : ''}`}
              onClick={choose(() => pick(x.id))}
            >
              <KindIcon kind={x.kind} /> <span className="mono">{x.title}</span>
              {fresh.has(x.id) && <span className="tab-dot" aria-label={t('new')} />}
            </button>
          ))}
          {terms.length > 0 && (
            <button role="menuitem" onClick={choose(() => void open('shell'))}>
              <KindIcon kind="shell" /> {t('New terminal')} <kbd className="key">{keyLabel('Mod+T')}</kbd>
            </button>
          )}
          <button role="menuitem" onClick={() => setAsking('run')}>
            <KindIcon kind="run" /> {t('Run a command…')}
          </button>
          {here && (
            <button role="menuitem" onClick={choose(() => closeTab(here.id))}>
              <span className="menu-ico" aria-hidden>×</span> {t('Close {name}', { name: here.title })} <kbd className="key">{keyLabel('Mod+Shift+W')}</kbd>
            </button>
          )}
        </>
      )}
    </HeaderMenu>
  )

  const shownKind = here?.kind
  useEffect(() => {
    setShownView(mate.id, shownKind === 'nvim' ? 'nvim' : shownKind ? 'terminal' : 'chat')
    return () => setShownView(mate.id, null)
  }, [mate.id, shownKind])

  // Terminals stay mounted while the stream shows, so their screens keep.
  const body =
    terms.length === 0 ? null : (
      <div className="session-body" style={{ display: tab === 'stream' ? 'none' : undefined }}>
        {terms.map((x) => (
          <TerminalView key={x.id} bridge={bridge} term={x} visible={tab === x.id} focus={focused && takesKeys} />
        ))}
      </div>
    )

  return (
    <Box
      bridge={bridge}
      state={state}
      mateId={mate.id}
      focused={focused}
      ringed={ringed}
      mateKey={mateKey}
      expanded={expanded}
      focusMode={focusMode}
      pane={{ tabs, body, stream: tab === 'stream', showStream: () => pick('stream'), signIn: (mate.sign_in || (login && login.exited == null)) && <SignIn bridge={bridge} mate={mate} term={login} /> }}
    />
  )
}
