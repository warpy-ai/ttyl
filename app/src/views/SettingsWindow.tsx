// The settings window (src-tauri windows.rs, label `settings`): Settings on
// its own, like a Mac app's settings window. Mod+, the gear, the menu bar and
// every "open settings" turn it to a page (`ttyl://settings`). What a page
// does to the main window (show a mate's box, a workspace) is handed to it
// (`toMain`); Mod+W and Esc close it (Manage.tsx). On a Mac the window draws
// the sidebar and the form pages itself (lib/nativeSettings.ts).

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge, SettingsAsk, Shell, WorkspaceSection } from '../lib/bridge.ts'
import { settingsPage } from '../lib/stage.ts'
import { useDaemon } from '../lib/store.ts'
import { useAppearance } from '../lib/appearance.ts'
import { followPage, NATIVE_TABS, type NativePage } from '../lib/nativeSettings.ts'
import { t } from '../lib/i18n/index.ts'
import { Manage, NAV } from './Manage.tsx'

interface Shown {
  tab: ReturnType<typeof settingsPage>['tab']
  workspace: number
  schedule: { mate?: string; at: number } | null
  section: { name: WorkspaceSection; at: number } | null
}

/** An ask applied to what shows: an empty tab keeps the page. */
export function turn(prev: Shown | null, ask: SettingsAsk): Shown {
  const page = ask.tab ? settingsPage(ask.tab) : { tab: prev?.tab ?? ('general' as const) }
  return {
    tab: page.tab,
    workspace: page.workspace ?? ask.workspace ?? prev?.workspace ?? 1,
    schedule: ask.schedule ? { ...ask.schedule, at: Date.now() } : null,
    section: 'section' in page && page.section ? { name: page.section, at: Date.now() } : null,
  }
}

/**
 * The shell, plus the main window's stage reached through `toMain`: a call
 * that shows something brings the main window forward, `on…` listeners hear
 * nothing here.
 */
export function settingsBridge(shell: Shell, go: (ask: SettingsAsk) => void): Bridge {
  const own: Partial<Bridge> = {
    ...shell,
    showManage: async (tab, workspace, schedule, section) =>
      go({ tab: workspace ? (section === 'crew' ? `crew-map:${workspace}` : 'workspaces') : (tab ?? ''), workspace, schedule }),
    hideManage: () => shell.windowControl('close'),
  }
  return new Proxy(own, {
    get: (o, k) =>
      k in o || typeof k !== 'string'
        ? o[k as keyof Bridge]
        : k.startsWith('on')
          ? () => () => {}
          : (...args: unknown[]) => Promise.resolve(shell.toMain({ method: k, args }, !k.startsWith('hide'))),
  }) as Bridge
}

/** Keeps the Mac's own window on what the page under the returned ref shows. */
function useNative(shell: Shell, tab: Shown['tab'], connected: boolean, go: (tab: Shown['tab']) => void) {
  const root = useRef<HTMLDivElement>(null)
  const native = shell.nativeSettings
  const { scheme } = useAppearance()
  const [page, setPage] = useState<{ tab: Shown['tab']; page: NativePage } | null>(null)
  const now = useRef(tab)
  now.current = tab
  useEffect(() => {
    if (!native || !root.current) return
    document.documentElement.classList.add('native-settings')
    const follow = followPage(root.current, () => NATIVE_TABS.has(now.current), (page) => setPage({ tab: now.current, page }))
    const off = native.onAct((a) => (a.act === 'tab' ? go(a.tab) : follow.play(a)))
    return () => (off(), follow.stop())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native])
  useEffect(() => {
    // A page read before the turn to this tab is the one before it.
    if (!native || page?.tab !== tab) return
    const words = { search: t('Search settings'), nothing: t('Nothing matches'), back: t('Back'), forward: t('Forward'), daemon: connected ? t('Running') : t('Not running') }
    native.show({ tab, tabs: NAV, words, connected, scheme, page: page.page })
  }, [native, tab, page, connected, scheme])
  return root
}

export function SettingsWindow({ shell, first }: { shell: Shell; first: SettingsAsk }) {
  const [shown, setShown] = useState(() => turn(null, first))
  const go = (ask: SettingsAsk) => setShown((prev) => turn(prev, ask))
  const bridge = useMemo(() => settingsBridge(shell, go), [shell])
  const state = useDaemon(shell)
  useEffect(() => shell.onSettings(go), [shell])
  const root = useNative(shell, shown.tab, state.connected, (tab) => go({ tab }))
  return (
    <div className="settings-window" ref={root}>
      <Manage
        nav={!shell.nativeSettings}
        bridge={bridge}
        tab={shown.tab}
        setTab={(tab) => go({ tab })}
        workspace={shown.workspace}
        active={shown.workspace}
        mates={state.mates}
        schedule={shown.schedule}
        section={shown.section}
        setWorkspace={(n) => go({ tab: 'workspaces', workspace: n })}
        connected={state.connected}
      />
    </div>
  )
}
