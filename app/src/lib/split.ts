// A draggable divider between two columns, as the mate panel's has worked
// since #800 (views/Box.tsx): drag it, step it with the arrow keys, or
// double-click to put it back. The geometry lives here so the Captain panel's
// inner edge (views/Window.tsx) and a box's side panel measure and remember
// their widths the same way, and so both are testable without a browser.

/**
 * `w` kept inside its own minimum and whatever `rest` the column beside it
 * needs, within `room`. A window too narrow for both gives the minimum.
 */
export function clampWidth(w: number, room: number, min: number, rest: number): number {
  return Math.round(Math.max(min, Math.min(w, room - rest)))
}

/** How far an arrow key moves the divider; Shift moves it four times as far. */
export const splitStep = (shift: boolean): number => (shift ? 64 : 16)

/** A width remembered across launches, or `fallback` when none is kept or it is under `min`. */
export function loadWidth(key: string, fallback: number, min: number): number {
  try {
    const n = Number(localStorage.getItem(key))
    return n >= min ? n : fallback
  } catch {
    return fallback
  }
}

/** Keeps `w` for the next launch; a browser that refuses storage just forgets. */
export function saveWidth(key: string, w: number): void {
  try {
    localStorage.setItem(key, String(w))
  } catch {}
}

/**
 * Forgets the width the owner dragged to, so the column goes back to whatever
 * its caller works out for the window it is in. Keeping a number here instead
 * would pin that width and the column would stop following the window.
 */
export function clearWidth(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {}
}
