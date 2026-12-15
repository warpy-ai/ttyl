// A quote or note on selected text belongs to the panel it was selected in: that
// panel's own input picks it up (#787). While one is mounted, the workspace bar leaves it alone.
// With two inputs for one mate, only the newest takes it.
const claims = new Map<string, symbol[]>()

/** Claims a mate's quotes; `mine()` says whether this claim is the one to take them. */
export function claimQuotes(mateId: string): { mine(): boolean; release(): void } {
  const token = Symbol(mateId)
  claims.set(mateId, [...(claims.get(mateId) ?? []), token])
  return {
    mine: () => claims.get(mateId)?.at(-1) === token,
    release: () => {
      const rest = (claims.get(mateId) ?? []).filter((x) => x !== token)
      if (rest.length) claims.set(mateId, rest)
      else claims.delete(mateId)
    },
  }
}

export const quoteClaimed = (mateId: string): boolean => claims.has(mateId)
