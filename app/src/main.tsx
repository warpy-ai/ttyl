import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { getShell } from './lib/bridge.ts'
import { settingsSheet, type Sheet } from './lib/stage.ts'
import { Window } from './views/Window.tsx'
import './rare.css'
import './styles.css'

// ttyl has one window. In a browser (the demo) `?sheet=setup`,
// `?sheet=import` or `?sheet=<settings tab>` opens it on a sheet.
const sheet = new URLSearchParams(location.search).get('sheet')
const first: Sheet | null = sheet === 'setup' || sheet === 'import' ? { kind: sheet } : sheet ? settingsSheet(sheet) : null

getShell().then((shell) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Window shell={shell} sheet={first} />
    </StrictMode>,
  )
})
