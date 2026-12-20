// The appearance the window paints (docs/DESIGN.md, "Theming"). ttyld
// keeps it (`/v1/appearance`) so the phone can follow it; a copy in
// localStorage lets the first paint use it before ttyld answers. Painting
// sets the theme's tokens on <html>, its class to `dark` or `light` (and
// `translucent` while the window lets the desktop through), and the style
// density and input as `data-style`, `data-density` and `data-input`.

import { useSyncExternalStore } from 'react'
import type { Shell } from './bridge.ts'
import { platform } from './keys.ts'
import { parseAppearance, pickOf, schemeOf, shown, terminalColours, themeOf, tokens, type Appearance, type Scheme } from './theme.ts'

const KEY = 'ttyl.appearance'

type Ttyld = Pick<Shell, 'api'>

const system = () => matchMedia('(prefers-color-scheme: dark)')

let current = parseAppearance(undefined)
/** What ttyld last confirmed: where a refused save goes back to. */
let saved = current
/** Counts saves, so only the latest one settles what the window paints. */
let saving = 0
const listeners = new Set<() => void>()

const askedScheme = (): Scheme => schemeOf(current, system().matches)

const painting = () => {
  const asked = askedScheme()
  return shown(themeOf(pickOf(current, asked), current.themes), asked)
}

/** The scheme the window paints now: the asked one, or the theme's own when it has only the other. */
export const paintedScheme = (): Scheme => painting().scheme

/** The colours the terminal draws in now (TerminalView). */
export const paintedTerminal = () => {
  const { scheme, palette } = painting()
  return terminalColours(palette, scheme, current.accent, current.terminal_colours)
}

/** Only the Mac's window is see-through (app/src-tauri/src/windows.rs). */
export const canBeTranslucent = (): boolean => platform === 'mac'

function paint() {
  const { scheme, palette } = painting()
  const root = document.documentElement
  for (const [name, value] of Object.entries(tokens(palette, scheme, current.accent))) root.style.setProperty(name, value)
  root.classList.toggle('dark', scheme === 'dark')
  root.classList.toggle('light', scheme === 'light')
  root.classList.toggle('translucent', current.translucent && canBeTranslucent())
  root.style.colorScheme = scheme
  root.dataset.style = current.style
  root.dataset.density = current.density
  root.dataset.input = current.input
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
    current = saved = parseAppearance(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    // Nothing saved, or not JSON: the default.
  }
  paint()
  system().addEventListener('change', () => current.scheme === 'auto' && paint())
}

/** Saves this window has sent and ttyld hasn't answered yet. */
let inFlight = 0

/**
 * Paints ttyld's appearance once it answers, again after each reconnect, and
 * whenever any window (Settings is its own), the phone or `ttyl` saves one.
 * While this window's own save is out, its answer decides instead.
 */
export function followAppearance(ttyld: Pick<Shell, 'api' | 'onConnection' | 'onEvent'>) {
  const load = () =>
    ttyld.api<unknown>('GET', '/v1/appearance').then(
      (a) => adopt((saved = parseAppearance(a))),
      () => {},
    )
  void load()
  ttyld.onConnection((up) => void (up && load()))
  ttyld.onEvent((ev) => {
    if (ev.type === 'appearance' && !inFlight) adopt((saved = parseAppearance(ev.appearance)))
  })
}

/**
 * Paints `a` at once and saves it in ttyld; if ttyld refuses, the last saved
 * one comes back and this throws. A save overtaken by a newer one settles
 * nothing: the newer one decides.
 */
export async function setAppearance(ttyld: Ttyld, a: Appearance): Promise<void> {
  const seq = ++saving
  // `theme` says what the window paints, for a phone that reads only it.
  adopt({ ...a, theme: pickOf(a, schemeOf(a, system().matches)) })
  inFlight++
  try {
    const got = parseAppearance(await ttyld.api<unknown>('PUT', '/v1/appearance', current))
    if (seq === saving) adopt((saved = got))
  } catch (e) {
    if (seq !== saving) return
    adopt(saved)
    throw e
  } finally {
    inFlight--
  }
}

/** Calls `l` after every repaint: a new appearance, or the system's scheme under Auto. */
export function onRepaint(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The appearance, re-rendering when it changes. */
export const useAppearance = (): Appearance => useSyncExternalStore(onRepaint, () => current)

/** The panel style, re-rendering only when it changes. */
export const usePanelStyle = (): Appearance['style'] => useSyncExternalStore(onRepaint, () => current.style)

/** The painted scheme, re-rendering when it changes, the system's flips under Auto included. */
export const usePaintedScheme = (): Scheme => useSyncExternalStore(onRepaint, paintedScheme)

/** The asked scheme, re-rendering when it changes. */
export const useAskedScheme = (): Scheme => useSyncExternalStore(onRepaint, askedScheme)
