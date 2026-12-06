// How the owner rated each reply, kept on this Mac by message id. The
// newest 500 stay.

export type Rating = 'up' | 'down'

const KEY = 'ttyl.ratings'
const KEEP = 500

function load(): [string, Rating][] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((e): e is [string, Rating] => Array.isArray(e) && typeof e[0] === 'string' && (e[1] === 'up' || e[1] === 'down')) : []
  } catch {
    return []
  }
}

export function ratingOf(id: string): Rating | null {
  return load().find(([k]) => k === id)?.[1] ?? null
}

export function rate(id: string, rating: Rating | null) {
  const rest = load().filter(([k]) => k !== id)
  const next = rating ? [...rest, [id, rating] as [string, Rating]] : rest
  try {
    localStorage.setItem(KEY, JSON.stringify(next.slice(-KEEP)))
  } catch {}
}
