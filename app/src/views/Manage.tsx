// Settings (docs/DESIGN.md): a sidebar with search, ttyld's status and the
// pages, and the page beside it. The app shows it in its own window
// (views/SettingsWindow.tsx); the browser demo, as a sheet in the window.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { isTauri, type Bridge, type ManageTab } from '../lib/bridge.ts'
import type { MateView, ProfileMode, ProfileView } from '../lib/types.ts'
import { RoutinesOverview } from './Routines.tsx'
import { AppsTab } from './Apps.tsx'
import { About } from './About.tsx'
import { General } from './General.tsx'
import { VoiceSettings } from './VoiceSettings.tsx'
import { RouterSettings } from './RouterSettings.tsx'
import { LookAndFeel } from './LookAndFeel.tsx'
import { WorkspaceSettings } from './WorkspaceSettings.tsx'
import { SkillsTab } from './Skills.tsx'
import { PhoneTab } from './Phone.tsx'
import { matches } from '../lib/keys.ts'
import { ArtifactsTab } from './Artifacts.tsx'
import { Mark } from '../components/Mark.tsx'
import { t, tn, tx } from '../lib/i18n/index.ts'

export type { ManageTab }

const line = (shape: ReactNode) => (
  <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {shape}
  </svg>
)

/** The pages, in the sidebar's order; `words` are what search finds a page by besides its name. */
const TABS: { tab: ManageTab; label: string; icon: ReactNode; words: string[] }[] = [
  {
    tab: 'general',
    label: t('General'),
    icon: line(
      <>
        <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
        <circle cx="16" cy="7" r="2.5" />
        <circle cx="8" cy="17" r="2.5" />
      </>,
    ),
    words: [t('Language'), t('Open ttyl when you log in'), t('Default agent'), t('Keyboard shortcuts')],
  },
  {
    tab: 'workspaces',
    label: t('Workspaces'),
    icon: line(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />),
    words: [t('Directory'), t('Worktrees'), t('Context'), t('Environment')],
  },
  {
    tab: 'apps',
    label: t('Apps'),
    icon: line(
      <>
        <rect x="4" y="4" width="7" height="7" rx="2" />
        <rect x="13" y="4" width="7" height="7" rx="2" />
        <rect x="4" y="13" width="7" height="7" rx="2" />
        <circle cx="16.5" cy="16.5" r="3.5" />
      </>,
    ),
    words: ['GitHub', 'MCP', t('Add a custom app')],
  },
  { tab: 'skills', label: t('Skills'), icon: line(<path d="M13 3 5 13h6l-1 8 8-10h-6z" />), words: [t('Plugins')] },
  {
    tab: 'routines',
    label: t('Routines'),
    icon: line(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>,
    ),
    words: [t('Schedule'), t('New routine')],
  },
  { tab: 'artifacts', label: t('Artifacts'), icon: line(<path d="M6 3h8l4 4v14H6zM14 3v4h4" />), words: [] },
  {
    tab: 'profiles',
    label: t('Profiles'),
    icon: line(
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </>,
    ),
    words: [t('API key'), t('Plan')],
  },
  {
    tab: 'look',
    label: t('Look & feel'),
    icon: line(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" />
      </>,
    ),
    words: [t('Theme'), t('Dark'), t('Light'), t('Panels')],
  },
  {
    tab: 'voice',
    label: t('Voice & alerts'),
    icon: line(
      <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>,
    ),
    words: [t('Notifications'), t('Sound'), t('Speak replies')],
  },
  {
    tab: 'router',
    label: t('Router'),
    icon: line(
      <>
        <circle cx="6" cy="6" r="2" />
        <circle cx="6" cy="18" r="2" />
        <circle cx="18" cy="12" r="2" />
        <path d="M8 6c5 0 4 6 8 6M8 18c5 0 4-6 8-6" />
      </>,
    ),
    words: [t('Model')],
  },
  {
    tab: 'phone',
    label: t('Phone'),
    icon: line(
      <>
        <rect x="7" y="2" width="10" height="20" rx="2.5" />
        <path d="M11 18h2" />
      </>,
    ),
    words: ['Tailscale', t('Pair a phone')],
  },
  {
    tab: 'about',
    label: t('About'),
    icon: line(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v6M12 7.5v.5" />
      </>,
    ),
    words: [t('Version'), t('Updates')],
  },
]

/** The pages a search finds, by name first. */
export function searchTabs(q: string): ManageTab[] {
  const s = q.trim().toLowerCase()
  if (!s) return TABS.map((x) => x.tab)
  const named = TABS.filter((x) => x.label.toLowerCase().includes(s))
  const worded = TABS.filter((x) => !named.includes(x) && x.words.some((w) => w.toLowerCase().includes(s)))
  return [...named, ...worded].map((x) => x.tab)
}

export function SettingsNav({ tab, setTab, connected }: { tab: ManageTab; setTab(t: ManageTab): void; connected: boolean }) {
  const [q, setQ] = useState('')
  const found = useMemo(() => searchTabs(q), [q])
  return (
    <nav className="set-side" aria-label={t('Settings')}>
      {/* The app's traffic lights sit here (src-tauri windows.rs); the browser draws them. */}
      <div className="set-lights" data-tauri-drag-region aria-hidden>
        {!isTauri() && (
          <>
            <span />
            <span />
            <span />
          </>
        )}
      </div>
      <input
        type="search"
        className="set-search"
        value={q}
        placeholder={t('Search settings')}
        aria-label={t('Search settings')}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && found[0]) setTab(found[0])
          if (e.key === 'Escape' && q) (e.stopPropagation(), setQ(''))
        }}
      />
      <button type="button" className="set-daemon" onClick={() => setTab('about')}>
        <span className="set-logo">
          <Mark size={28} />
          {connected && <span className="set-up" />}
        </span>
        <span className="set-daemon-text">
          <span className="mono">ttyld</span>
          <span className="dim" role="status">
            {connected ? t('Running') : t('Not running')}
          </span>
        </span>
      </button>
      {TABS.filter((x) => found.includes(x.tab)).map((x) => (
        <button
          key={x.tab}
          type="button"
          className={`set-nav${x.tab === tab ? ' on' : ''}`}
          aria-current={x.tab === tab ? 'page' : undefined}
          onClick={() => setTab(x.tab)}
        >
          {x.icon}
          {x.label}
        </button>
      ))}
      {!found.length && <p className="dim set-none">{t('Nothing matches')}</p>}
    </nav>
  )
}

function useList<T extends { id?: string; name?: string }>(bridge: Bridge, path: string, deps: unknown[] = []) {
  const [items, setItems] = useState<T[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = () =>
    bridge
      .api<T[]>('GET', path)
      .then((x) => {
        setItems(x)
        setError(null)
      })
      .catch((e) => setError(String((e as Error).message ?? e)))
  useEffect(() => {
    void reload()
  }, [bridge, path, ...deps])
  return { items, setItems, error, reload }
}

export function Manage({
  bridge,
  tab,
  setTab,
  workspace = 1,
  active = workspace,
  mates = [],
  schedule = null,
  setWorkspace = () => {},
  connected,
}: {
  bridge: Bridge
  tab: ManageTab
  setTab(t: ManageTab): void
  /** The workspace the Workspaces tab shows. */
  workspace?: number
  /** The workspace on screen: where a new routine from the overview goes. */
  active?: number
  /** Open mates, live (`useDaemon`). */
  mates?: MateView[]
  /** "New routine…" from a mate's or a workspace's menu: open that workspace's routine form. */
  schedule?: { mate?: string; at: number } | null
  setWorkspace?(n: number): void
  /** Whether ttyld answers (`useDaemon`). */
  connected: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'manage-close') && !(e.target as HTMLElement).closest('input, textarea, select')) bridge.hideManage()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
  const [profilesVersion, setProfilesVersion] = useState(0)
  const profiles = useList<ProfileView>(bridge, '/v1/profiles', [profilesVersion])

  return (
    <div className="settings" role="dialog" aria-label={t('Settings')}>
      <SettingsNav tab={tab} setTab={setTab} connected={connected} />
      <main className="set-main" key={tab}>
        {tab === 'general' ? (
          <General bridge={bridge} />
        ) : tab === 'workspaces' ? (
          <WorkspaceSettings bridge={bridge} workspace={workspace} setWorkspace={setWorkspace} schedule={schedule} />
        ) : tab === 'skills' ? (
          <SkillsTab bridge={bridge} />
        ) : tab === 'routines' ? (
          <RoutinesOverview bridge={bridge} mates={mates} workspace={active} onChange={() => setProfilesVersion((v) => v + 1)} />
        ) : tab === 'artifacts' ? (
          <ArtifactsTab bridge={bridge} />
        ) : tab === 'profiles' ? (
          <Profiles bridge={bridge} list={profiles} />
        ) : tab === 'apps' ? (
          <AppsTab bridge={bridge} />
        ) : tab === 'look' ? (
          <LookAndFeel bridge={bridge} />
        ) : tab === 'voice' ? (
          <VoiceSettings bridge={bridge} />
        ) : tab === 'router' ? (
          <RouterSettings bridge={bridge} />
        ) : tab === 'phone' ? (
          <PhoneTab bridge={bridge} />
        ) : (
          <About bridge={bridge} />
        )}
      </main>
    </div>
  )
}

// ---- profiles -----------------------------------------------------------

const MODES: { mode: ProfileMode; label: string; title: string }[] = [
  { mode: 'subscription', label: t('Plan'), title: t('Runs Claude Code on your Pro or Max plan') },
  { mode: 'api_key', label: t('API key'), title: t('Runs the Agent SDK on a Console API key: instant, billed per token') },
]

function Profiles({ bridge, list }: { bridge: Bridge; list: ReturnType<typeof useList<ProfileView>> }) {
  const [name, setName] = useState('')
  const [from, setFrom] = useState('default')
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      await list.reload()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  return (
    <div className="manage-body">
      <p className="dim intro">
        {t(
          'A profile is a folder with a persona, memory, skills and connectors. Mates in the same profile share its memory.',
        )}
      </p>
      {list.error && <div className="manage-error">{list.error}</div>}
      <ul className="profiles">
        {(list.items ?? []).map((p) => {
          const busy = p.open + p.routines > 0
          return (
            <li key={p.name}>
              <div className="main">
                <div className="line1">
                  <span className="who">{p.name}</span>
                  <span className="dim">
                    {t('{n} open', { n: p.open })} · {tn(p.routines, '{n} routine', '{n} routines')}
                  </span>
                </div>
                <div className="mono dim path">{p.path}</div>
                {p.mode === 'api_key' && !p.key_set && (
                  <div className="key-hint">
                    {tx('Add {key} to {file} and make it private ({chmod}). ttyl never reads or stores it.', {
                      key: <span className="mono">ANTHROPIC_API_KEY=…</span>,
                      file: <span className="mono">{p.key_file}</span>,
                      chmod: <span className="mono">chmod 600</span>,
                    })}
                  </div>
                )}
              </div>
              <div className="row-actions">
                <div className="seg" role="radiogroup" aria-label={t('How {name} runs', { name: p.name })}>
                  {MODES.map((m) => (
                    <button
                      key={m.mode}
                      role="radio"
                      aria-checked={p.mode === m.mode}
                      className={p.mode === m.mode ? 'on' : ''}
                      title={m.title}
                      onClick={() =>
                        p.mode !== m.mode && act(() => bridge.api('PATCH', `/v1/profiles/${p.name}`, { mode: m.mode }))
                      }
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {p.name !== 'default' &&
                  (confirm === p.name ? (
                    <button className="btn danger" onClick={() => act(() => bridge.api('DELETE', `/v1/profiles/${p.name}`))}>
                      {t('Move to trash')}
                    </button>
                  ) : (
                    <button
                      className="btn"
                      disabled={busy}
                      title={busy ? t('Close its mates and move its routines first') : t('Moves the folder to profiles/.trash')}
                      onClick={() => setConfirm(p.name)}
                    >
                      {t('Remove…')}
                    </button>
                  ))}
              </div>
            </li>
          )
        })}
      </ul>
      {error && <div className="manage-error">{error}</div>}
      <form
        className="new-profile"
        onSubmit={(e) => {
          e.preventDefault()
          void act(() => bridge.api('POST', '/v1/profiles', { name, from })).then(() => setName(''))
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value.toLowerCase())}
          placeholder={t('new profile name')}
          aria-label={t('New profile name')}
          maxLength={32}
          required
        />
        <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t('Copy from')}>
          {(list.items ?? []).map((p) => (
            <option key={p.name} value={p.name}>
              {t('copy from {name}', { name: p.name })}
            </option>
          ))}
        </select>
        <button className="btn primary" type="submit">
          {t('Create')}
        </button>
      </form>
      <small className="dim">
        {t(
          'Copies the persona, skills, connectors, settings and mode. Memory and keys stay behind. A mode change applies to mates started after it.',
        )}
      </small>
    </div>
  )
}
