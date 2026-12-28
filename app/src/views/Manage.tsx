// Settings (docs/DESIGN.md): a sidebar with search, ttyld's status and the
// pages, and the page beside it. The app shows it in its own window
// (views/SettingsWindow.tsx); the browser demo, as a sheet in the window.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { isTauri, type Bridge, type ManageTab, type WorkspaceSection } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'
import { Profiles } from './Profiles.tsx'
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
import { HostsTab } from './Hosts.tsx'
import { matches } from '../lib/keys.ts'
import { ArtifactsTab } from './Artifacts.tsx'
import { Mark } from '../components/Mark.tsx'
import { CAPTAIN_PATH } from '../components/TalkIcon.tsx'
import { t } from '../lib/i18n/index.ts'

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
    words: [t('Notifications'), t('Sound'), t('Speak replies'), t('Dictation')],
  },
  {
    tab: 'router',
    label: t('Captain'),
    // The Captain's own mark everywhere it shows (components/TalkIcon.tsx).
    icon: line(<path d={CAPTAIN_PATH} />),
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
    tab: 'hosts',
    label: t('Hosts'),
    icon: line(
      <>
        <rect x="3" y="4" width="18" height="6" rx="1.5" />
        <rect x="3" y="14" width="18" height="6" rx="1.5" />
        <path d="M7 7h.01M7 17h.01" />
      </>,
    ),
    words: [t('Machines'), t('Add host'), 'Tailscale'],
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

/** The sidebar's pages, for a window that draws its own. */
export const NAV = TABS.map(({ tab, label, words }) => ({
  tab,
  label,
  words,
  // The Captain's mark is ttyl's own; the rest have a system symbol.
  ...(tab === 'router' && {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${CAPTAIN_PATH}"/></svg>`,
  }),
}))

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

/** Mod+W closes settings from anywhere; Esc only outside a field, where it edits. */
export function closesSettings(e: KeyboardEvent): boolean {
  if (matches(e, 'settings-close')) return true
  return matches(e, 'manage-close') && !(e.target as HTMLElement | null)?.closest?.('input, textarea, select')
}

export function Manage({
  bridge,
  tab,
  setTab,
  workspace = 1,
  active = workspace,
  mates = [],
  schedule = null,
  section = null,
  setWorkspace = () => {},
  connected,
  nav = true,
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
  /** A tab of the workspace's settings to open (the Crew tab's "Crew map" link). */
  section?: { name: WorkspaceSection; at: number } | null
  setWorkspace?(n: number): void
  /** Whether ttyld answers (`useDaemon`). */
  connected: boolean
  /** Off where the window has its own sidebar. */
  nav?: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (closesSettings(e)) bridge.hideManage()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
  const [profilesVersion, setProfilesVersion] = useState(0)

  return (
    <div className="settings" role="dialog" aria-label={t('Settings')}>
      {nav && <SettingsNav tab={tab} setTab={setTab} connected={connected} />}
      <main className="set-main" key={tab}>
        {tab === 'general' ? (
          <General bridge={bridge} />
        ) : tab === 'workspaces' ? (
          <WorkspaceSettings bridge={bridge} workspace={workspace} setWorkspace={setWorkspace} schedule={schedule} section={section} />
        ) : tab === 'skills' ? (
          <SkillsTab bridge={bridge} />
        ) : tab === 'routines' ? (
          <RoutinesOverview bridge={bridge} mates={mates} workspace={active} onChange={() => setProfilesVersion((v) => v + 1)} />
        ) : tab === 'artifacts' ? (
          <ArtifactsTab bridge={bridge} />
        ) : tab === 'profiles' ? (
          <Profiles bridge={bridge} version={profilesVersion} />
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
        ) : tab === 'hosts' ? (
          <HostsTab bridge={bridge} mates={mates} />
        ) : (
          <About bridge={bridge} />
        )}
      </main>
    </div>
  )
}
