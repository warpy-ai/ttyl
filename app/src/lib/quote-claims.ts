// A quote or note on selected text belongs to the panel it was selected in: that
// panel's own input picks it up (#787). While one is mounted, the workspace bar leaves it alone.
const claimed = new Map<string, number>()

export function claimQuotes(mateId: string): () => void {
  claimed.set(mateId, (claimed.get(mateId) ?? 0) + 1)
  return () => {
    const n = (claimed.get(mateId) ?? 1) - 1
    if (n > 0) claimed.set(mateId, n)
    else claimed.delete(mateId)
  }
}

export const quoteClaimed = (mateId: string): boolean => claimed.has(mateId)
