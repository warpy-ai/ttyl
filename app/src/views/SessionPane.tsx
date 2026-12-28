// One mate as a session in the one window: its conversation (the mate's
// box) and, in its header, the switch that says where your keys are.
//
// The session's terminals live in the box's side panel, one Terminal tab
// each (#1086, views/TerminalSurface.tsx): the switch opens and picks them
// through `askView`, and views/Box.tsx answers.

import { useMemo, useState } from 'react'
import type { Bridge, PaneView } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { MateView, TermView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { keyLabel } from '../lib/keys.ts'
import { SignIn } from '../components/SignIn.tsx'
import { Box } from './Box.tsx'
import { HeaderMenu } from './HeaderMenu.tsx'
import { useShownView } from '../lib/pane-view.ts'
import { useTerms } from '../lib/terms.ts'

const NO_TERMS: TermView[] = []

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
  /** Wears the focus ring: the box the input bar addresses, else the focused one. */
  ringed: boolean
  /** Its mate's Mod key in the current project, if it has one. */
  mateKey: number | null
  /** Expanded over the other tiles (Mod+Shift+E). */
  expanded: boolean
  /** Focus mode (Mod+Shift+F). */
  focusMode: boolean
}

export function SessionPane({ bridge, state, mate, focused, ringed, mateKey, expanded, focusMode }: Props) {
  const listed = useTerms(bridge, mate.id)
  // An agent's sign-in shows in the chat, not as a tab (components/SignIn.tsx).
  const terms = useMemo(() => listed?.filter((x) => x.kind !== 'login') ?? NO_TERMS, [listed])
  const login = listed?.filter((x) => x.kind === 'login').at(-1)
  // Where your keys are, as the side panel has it (lib/pane-view.ts).
  const shown = useShownView(mate.id)

  // Chat, Terminal and Neovim are one control: a button that shows where you
  // are, and a short menu of the session's views and what you can open. Each
  // row asks the box for a view; its side panel answers (views/Box.tsx).
  const [menu, setMenu] = useState(false)
  // Run a command… and Neovim… ask in the menu itself before they open.
  const [asking, setAsking] = useState<null | 'run' | 'nvim'>(null)
  const [draft, setDraft] = useState('')
  const setMenuOpen = (o: boolean) => {
    setMenu(o)
    if (!o) (setAsking(null), setDraft(''))
  }
  const ask = (view: PaneView, term?: string) => void bridge.askView(mate.id, view, term ? { term } : undefined).catch(() => {})
  // A command to run, or a file for nvim: ttyld opens the term and the side
  // panel picks it up as a Terminal tab of its own (lib/term-tabs.ts).
  const open = async (kind: 'shell' | 'run' | 'nvim', command?: string) => {
    if (!command) return ask(kind === 'nvim' ? 'nvim' : 'new-terminal')
    await bridge.api('POST', `/v1/mates/${mate.id}/terms`, { kind, command }).catch(() => {})
  }
  const choose = (act: () => void) => () => {
    setMenuOpen(false)
    act()
  }
  const viewName = shown === 'terminal' ? t('Terminal') : t('Chat')
  const views: { kind: 'stream' | 'shell' | 'nvim'; name: string; command: string; on: boolean; go(): void }[] = [
    { kind: 'stream', name: t('Chat'), command: '/view chat', on: shown === 'chat', go: () => ask('stream') },
    { kind: 'shell', name: t('Terminal'), command: '/view term', on: shown === 'terminal', go: () => ask('terminal') },
    { kind: 'nvim', name: t('nvim'), command: '/view nvim', on: false, go: () => ask('nvim') },
  ]
  const tabs = (
    <HeaderMenu
      open={menu}
      setOpen={setMenuOpen}
      className="session-switch"
      label={t('Main view: {view}. Change view', { view: viewName })}
      title={t('Where your keys are: the chat, or a terminal in the side panel')}
      button={<KindIcon kind={shown === 'terminal' ? 'shell' : 'stream'} size={15} />}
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
              role="menuitem"
              className={x.exited != null ? 'exited' : undefined}
              title={`${x.command.join(' ')}\n${x.cwd}${x.opened_by !== 'owner' ? `\n${t('Opened by the mate')}` : ''}`}
              onClick={choose(() => ask('terminal', x.id))}
            >
              <KindIcon kind={x.kind} /> <span className="mono">{x.title}</span>
            </button>
          ))}
          {terms.length > 0 && (
            <button role="menuitem" onClick={choose(() => ask('new-terminal'))}>
              <KindIcon kind="shell" /> {t('New terminal')} <kbd className="key">{keyLabel('Mod+T')}</kbd>
            </button>
          )}
          <button role="menuitem" onClick={() => setAsking('run')}>
            <KindIcon kind="run" /> {t('Run a command…')}
          </button>
        </>
      )}
    </HeaderMenu>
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
      pane={{ tabs, signIn: (mate.sign_in || (login && login.exited == null)) && <SignIn bridge={bridge} mate={mate} term={login} /> }}
    />
  )
}
