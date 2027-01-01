// Whose side panel it is: a mate's id, or `router.<n>` for the Captain of
// workspace `n`. ttyld files the Captain's terminals under the same name.

export const captainScope = (n: number) => `router.${n}`

/** The workspace whose Captain `scope` is, or null for a mate. */
export function captainOf(scope: string): number | null {
  const n = /^router\.(\d+)$/.exec(scope)?.[1]
  return n ? Number(n) : null
}

/** Where ttyld answers for its terminals and folders. */
export function scopePath(scope: string): string {
  const n = captainOf(scope)
  return n === null ? `/v1/mates/${encodeURIComponent(scope)}` : `/v1/workspaces/${n}`
}
