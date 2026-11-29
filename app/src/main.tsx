import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { getShell, type Show } from './lib/bridge.ts'
import { Window } from './views/Window.tsx'
import './rare.css'
import './styles.css'

// ttyl has one window. The Tauri shell sets __TTYL__ before the page loads
// with what to show first (first run: Setup); a browser runs the demo and
// takes `?sheet=setup` or `?sheet=<settings tab>` instead.
declare global {
  interface Window {
    __TTYL__?: { show?: Show }
  }
}
const sheet = new URLSearchParams(location.search).get('sheet')
const first: Show | null =
  window.__TTYL__?.show ?? (sheet === 'setup' ? { kind: 'setup' } : sheet ? { kind: 'settings', tab: sheet } : null)

getShell().then((shell) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Window shell={shell} first={first} />
    </StrictMode>,
  )
})
