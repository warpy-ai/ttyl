// How long a live event takes from the agent to ttyld (#474): the time a
// change waits for its throttle slot, plus ttyld's answer to the frame. ttyld
// pushes it on to the app over the local event stream as it takes it, so
// this is the part of worker-to-screen the worker can see and tune.
//
// Budget: p95 under LATENCY_BUDGET_MS per turn. Each turn's summary is
// logged when it ends (`activity latency: ...`), and warns past the budget.

/** p95 of a turn's live events, worker to ttyld, must stay under this. */
export const LATENCY_BUDGET_MS = 250

/** When a frame's content first changed in the worker, for the sender to measure from. */
export const queuedAt = new WeakMap<object, number>()

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!
}

export function latencyMeter() {
  let samples: number[] = []
  return {
    add(ms: number) {
      samples.push(Math.max(0, ms))
    },
    /** The turn's numbers; resets the meter. */
    take() {
      const s = samples.sort((a, b) => a - b)
      samples = []
      return { n: s.length, p50: percentile(s, 0.5), p95: percentile(s, 0.95), max: s.at(-1) ?? 0 }
    },
  }
}

export type LatencySummary = ReturnType<ReturnType<typeof latencyMeter>['take']>

export const latencyLine = (s: LatencySummary) =>
  `activity latency: n=${s.n} p50=${s.p50}ms p95=${s.p95}ms max=${s.max}ms budget=${LATENCY_BUDGET_MS}ms${s.p95 > LATENCY_BUDGET_MS ? ' OVER BUDGET' : ''}`
