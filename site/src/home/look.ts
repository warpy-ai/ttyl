// The page's look: the app's theme engine on the system's light or dark. The
// Default theme's tokens are already in the HTML (vite.config.ts); picking
// another theme on the Themes tile sets that theme's tokens on <html>.

import { useSyncExternalStore } from 'react'
import { THEMES, themeOf, tokens, type Scheme } from '@/lib/app-theme/theme.ts'

export type Look = { theme: string; scheme: Scheme }

const DARK = matchMedia('(prefers-color-scheme: dark)')
export const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches

let look: Look = { theme: THEMES[0]!.id, scheme: DARK.matches ? 'dark' : 'light' }
let painted: string[] = []
const listeners = new Set<() => void>()

function update(next: Partial<Look>) {
  look = { ...look, ...next }
  const style = document.documentElement.style
  for (const k of painted) style.removeProperty(k)
  // A theme without the system's scheme leaves the page in Default.
  const p = themeOf(look.theme)[look.scheme]
  const set = look.theme === THEMES[0]!.id || !p ? {} : tokens(p, look.scheme)
  for (const [k, v] of Object.entries(set) as [string, string][]) style.setProperty(k, v)
  painted = Object.keys(set)
  for (const f of listeners) f()
}

DARK.addEventListener('change', () => update({ scheme: DARK.matches ? 'dark' : 'light' }))

export const pickTheme = (theme: string) => update({ theme })

export function useLook(): Look {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    () => look,
  )
}
