import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { followAppearance, startAppearance } from './lib/appearance.ts'
import { getShell, type SettingsAsk } from './lib/bridge.ts'
import { settingsSheet, type Sheet } from './lib/stage.ts'
import { Window } from './views/Window.tsx'
import { SettingsWindow } from './views/SettingsWindow.tsx'
import './rare.css'
import './styles.css'
import './settings.css'

// The main window, or the settings window: the shell names its first page
// (src-tauri windows.rs); in a browser (the demo) `?window=settings&tab=<page>`.
// The demo's main window opens on a sheet with `?sheet=setup`, `?sheet=import`
// or `?sheet=<settings page>`.
const params = new URLSearchParams(location.search)
const settings: SettingsAsk | null =
  (window as { __TTYL_SETTINGS__?: SettingsAsk }).__TTYL_SETTINGS__ ??
  (params.get('window') === 'settings' ? { tab: params.get('tab') ?? 'general' } : null)
const sheet = params.get('sheet')
const first: Sheet | null = sheet === 'setup' || sheet === 'import' ? { kind: sheet } : sheet ? settingsSheet(sheet) : null

startAppearance()

getShell().then((shell) => {
  followAppearance(shell)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>{settings ? <SettingsWindow shell={shell} first={settings} /> : <Window shell={shell} sheet={first} />}</StrictMode>,
  )
})
