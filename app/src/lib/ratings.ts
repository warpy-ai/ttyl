// ttyld keeps how the owner rated each reply (`PUT /v1/messages/{id}/rating`),
// so the phone and other Macs see it. Builds before that kept ratings in this
// Mac's localStorage: those go to ttyld once, then the key goes.

import type { Bridge } from './bridge.ts'
import type { Rating } from './types.ts'

const KEY = 'ttyl.ratings'

type Api = Pick<Bridge, 'api'>

export function rateMessage(api: Api, id: string, rating: Rating | null) {
  return api.api('PUT', `/v1/messages/${encodeURIComponent(id)}/rating`, { rating })
}

/** Moves the ratings this Mac kept to ttyld. One ttyld refuses for good (its reply is gone, or isn't a reply) is dropped; one that failed otherwise waits for the next start. */
export async function moveLocalRatings(api: Api) {
  let raw: unknown
  try {
    raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
  } catch {
    raw = []
  }
  if (raw == null) return
  const kept = Array.isArray(raw) ? raw.filter((e): e is [string, Rating] => Array.isArray(e) && typeof e[0] === 'string' && (e[1] === 'up' || e[1] === 'down')) : []
  const left: [string, Rating][] = []
  for (const [id, rating] of kept) {
    await rateMessage(api, id, rating).catch((e) => {
      if (!/no message|only a mate's reply/.test(String((e as Error)?.message ?? e))) left.push([id, rating])
    })
  }
  // Storage that refuses the write keeps the old list: the next start sends it again, which ttyld takes as the same rating.
  try {
    if (left.length) localStorage.setItem(KEY, JSON.stringify(left))
    else localStorage.removeItem(KEY)
  } catch {}
}
