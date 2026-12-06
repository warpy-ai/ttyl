// The settings window (src-tauri windows.rs, label `settings`): Settings on
// its own, like a Mac app's settings window. ⌘, the gear, the menu bar and
// every "open settings" turn it to a page (`ttyl://settings`). What a page
// does to the main window (show a mate's box, a workspace) is handed to it
// (`toMain`); ⌘W and Esc close it.

import { useEffect, useMemo, useState } from 'react'
import type { Bridge, SettingsAsk, Shell } from '../lib/bridge.ts'
import { settingsPage } from '../lib/stage.ts'
import { useDaemon } from '../lib/store.ts'
import { matches } from '../lib/keys.ts'
import { Manage } from './Manage.tsx'

interface Shown {
  tab: ReturnType<typeof settingsPage>['tab']
  workspace: number
  schedule: { mate?: string; at: number } | null
}

/** An ask applied to what shows: an empty tab keeps the page. */
export function turn(prev: Shown | null, ask: SettingsAsk): Shown {
  const page = ask.tab ? settingsPage(ask.tab) : { tab: prev?.tab ?? ('general' as const) }
  return {
    tab: page.tab,
    workspace: page.workspace ?? ask.workspace ?? prev?.workspace ?? 1,
    schedule: ask.schedule ? { ...ask.schedule, at: Date.now() } : null,
  }
}

/**
 * The shell, plus the main window's stage reached through `toMain`: a call
 * that shows something brings the main window forward, `on…` listeners hear
 * nothing here.
 */
function settingsBridge(shell: Shell, go: (ask: SettingsAsk) => void): Bridge {
  const own: Partial<Bridge> = {
    ...shell,
    showManage: async (tab, workspace, schedule) => go({ tab: workspace ? 'workspaces' : (tab ?? ''), workspace, schedule }),
    hideManage: () => shell.windowControl('close'),
  }
  return new Proxy(own, {
    get: (o, k) =>
      k in o || typeof k !== 'string'
        ? o[k as keyof Bridge]
        : k.startsWith('on')
          ? () => () => {}
          : (...args: unknown[]) => shell.toMain({ method: k, args }, !k.startsWith('hide')),
  }) as Bridge
}

export function SettingsWindow({ shell, first }: { shell: Shell; first: SettingsAsk }) {
  const [shown, setShown] = useState(() => turn(null, first))
  const go = (ask: SettingsAsk) => setShown((prev) => turn(prev, ask))
  const bridge = useMemo(() => settingsBridge(shell, go), [shell])
  const state = useDaemon(shell)
  useEffect(() => shell.onSettings(go), [shell])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'settings-close')) {
        e.preventDefault()
        void bridge.hideManage()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
  return (
    <div className="settings-window">
      <Manage
        bridge={bridge}
        tab={shown.tab}
        setTab={(tab) => go({ tab })}
        workspace={shown.workspace}
        active={shown.workspace}
        mates={state.mates}
        schedule={shown.schedule}
        setWorkspace={(n) => go({ tab: 'workspaces', workspace: n })}
        connected={state.connected}
      />
    </div>
  )
}
