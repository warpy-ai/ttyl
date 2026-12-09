// Worker-to-screen latency of live turn events (#474). The worker stamps a
// frame with when its content first changed (`queued_at`, Unix ms); ttyld
// passes it on; here, as the webview takes the event, `now - queued_at` is
// how long the change took to arrive. The worker, ttyld and the app share
// one machine and one clock. React paints within a frame of the event
// (one `setState` per event), so this is the screen number to within ~16 ms.
//
// Budget: p95 under SCREEN_BUDGET_MS per turn, logged when the turn ends.

import type { StreamEvent } from './types.ts'

/** p95 of a turn's live events, worker to webview, must stay under this. */
export const SCREEN_BUDGET_MS = 250

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!
}

export function screenMeter(log: (line: string) => void = (l) => console.info(l), now: () => number = Date.now) {
  const samples = new Map<string, number[]>()
  return (ev: StreamEvent) => {
    if (ev.type !== 'turn') return
    const key = `${ev.mate_id}/${ev.turn}`
    if (ev.queued_at != null) {
      const list = samples.get(key) ?? []
      list.push(Math.max(0, now() - ev.queued_at))
      samples.set(key, list)
    }
    if (ev.ended_at == null) return
    const s = (samples.get(key) ?? []).sort((a, b) => a - b)
    samples.delete(key)
    if (!s.length) return
    const p95 = percentile(s, 0.95)
    log(
      `screen latency: n=${s.length} p50=${percentile(s, 0.5)}ms p95=${p95}ms max=${s.at(-1)}ms budget=${SCREEN_BUDGET_MS}ms${p95 > SCREEN_BUDGET_MS ? ' OVER BUDGET' : ''}`,
    )
  }
}
