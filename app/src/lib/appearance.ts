// The appearance the window paints (docs/DESIGN.md, "Theming"). ttyld
// keeps it (`/v1/appearance`) so the phone can follow it; a copy in
// localStorage lets the first paint use it before ttyld answers. Painting
// sets the theme's tokens on <html>, its class to `dark` or `light`, and
// the style and density as `data-style` and `data-density`.

import { useSyncExternalStore } from 'react'
import type { Shell } from './bridge.ts'
import { parseAppearance, schemeOf, themeOf, tokens, type Appearance, type Scheme } from './theme.ts'

const KEY = 'ttyl.appearance'

type Ttyld = Pick<Shell, 'api'>

const system = () => matchMedia('(prefers-color-scheme: dark)')

let current = parseAppearance(undefined)
const listeners = new Set<() => void>()

/** The scheme the window paints now: the appearance's, or the system's for Auto. */
export const paintedScheme = (): Scheme => schemeOf(current, system().matches)

function paint() {
  const scheme = paintedScheme()
  const root = document.documentElement
  for (const [name, value] of Object.entries(tokens(themeOf(current.theme)[scheme], scheme, current.accent)))
    root.style.setProperty(name, value)
  root.classList.toggle('dark', scheme === 'dark')
  root.classList.toggle('light', scheme === 'light')
  root.style.colorScheme = scheme
  root.dataset.style = current.style
  root.dataset.density = current.density
  for (const l of listeners) l()
}

function adopt(a: Appearance) {
  current = a
  try {
    localStorage.setItem(KEY, JSON.stringify(a))
  } catch {
    // No storage: ttyld's copy still paints on the next start.
  }
  paint()
}

/** Paints the last appearance this window saw. Call once, before the first render. */
export function startAppearance() {
  try {
    current = parseAppearance(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    // Nothing saved, or not JSON: the default.
  }
  paint()
  system().addEventListener('change', () => current.scheme === 'auto' && paint())
}

/** Paints ttyld's appearance once it answers, and again after each reconnect. */
export function followAppearance(ttyld: Pick<Shell, 'api' | 'onConnection'>) {
  const load = () =>
    ttyld.api<unknown>('GET', '/v1/appearance').then(
      (a) => adopt(parseAppearance(a)),
      () => {},
    )
  void load()
  ttyld.onConnection((up) => void (up && load()))
}

/** Paints `a` at once and saves it in ttyld; if ttyld refuses, the old one comes back and this throws. */
export async function setAppearance(ttyld: Ttyld, a: Appearance): Promise<void> {
  const before = current
  adopt(a)
  try {
    adopt(parseAppearance(await ttyld.api<unknown>('PUT', '/v1/appearance', a)))
  } catch (e) {
    adopt(before)
    throw e
  }
}

/** Calls `l` after every repaint: a new appearance, or the system's scheme under Auto. */
export function onRepaint(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The appearance, re-rendering when it changes. */
export const useAppearance = (): Appearance => useSyncExternalStore(onRepaint, () => current)
