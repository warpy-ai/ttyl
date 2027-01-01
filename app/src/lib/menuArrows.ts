/** ↑ and ↓ (Home and End) walk a menu's rows, skipping what can't be picked. True when the key was one of them. */
export function menuArrows(e: KeyboardEvent, root: HTMLElement | null): boolean {
  const by = { ArrowDown: 1, ArrowUp: -1, Home: 0, End: 0 }[e.key]
  if (by === undefined || !root) return false
  const rows = [...root.querySelectorAll<HTMLElement>('button:not(:disabled)')]
  if (!rows.length) return false
  e.preventDefault()
  e.stopPropagation()
  const at = rows.indexOf(document.activeElement as HTMLElement)
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : at < 0 ? (by === 1 ? 0 : rows.length - 1) : (at + by + rows.length) % rows.length
  rows[to]!.focus()
  return true
}
