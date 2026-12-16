import type { Request } from './protocol.ts'

/**
 * Heavy builds take a machine-wide slot from ttyld before they run (#825):
 * ten mates each running `cargo test` or `xcodebuild` throttled a 16 GB Mac.
 * The Bash hook asks here; ttyld holds the limit (`TTYL_MAX_BUILDS`, default 2).
 */

/**
 * What may come before the program: `VAR=x` assignments and wrappers like
 * `env`, `time`, `nice -n 10`, `sudo`, `nohup`.
 */
const WRAP = String.raw`(?:(?:[A-Za-z_]\w*=\S*|(?:env|time|nice|ionice|nohup|exec|command|sudo|caffeinate)(?:\s+-\S+(?:\s+\d+)?)*)\s+)*`
/** `cargo` or `xcodebuild`, bare or by path (`~/.cargo/bin/cargo`, `$HOME/.cargo/bin/cargo`), except cheap subcommands; or `tauri build`. */
const PROG = String.raw`(?:["']?(?:[^\s;&|"']*/)?(?:cargo|xcodebuild)["']?\b(?!\s+(?:fmt|--version|-V|version|help|metadata|tree|locate-project|verify-project)\b)|(?:(?:bun|npm|pnpm|yarn|npx)\s+(?:run\s+)?)?tauri\s+build\b)`
const HEAVY = new RegExp(String.raw`(?:^|[;&|(\n]\s*)${WRAP}${PROG}`)

export const isHeavyBuild = (cmd: unknown): boolean => typeof cmd === 'string' && HEAVY.test(cmd)

export interface SlotHub {
  request(req: Request): Promise<string | void>
}

export interface SlotOptions {
  /** How long to wait between asks while the machine is full. */
  pollMs?: number
  /** Past this the build runs anyway: a lock must never be what stops work. */
  maxWaitMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Told once when the build has to wait, and with how many run. */
  onWait?: (running: string) => void
  signal?: AbortSignal
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * Waits for a slot. Resolves with its token, or `undefined` when ttyld can't
 * say, the wait ran out or the call was aborted: the build then runs without
 * one rather than not at all.
 */
export async function acquireBuildSlot(hub: SlotHub, command: string, o: SlotOptions = {}): Promise<string | undefined> {
  const { pollMs = 3000, maxWaitMs = 20 * 60_000, sleep = sleepMs } = o
  let waited = 0
  let told = false
  while (!o.signal?.aborted) {
    let answer: string | void
    try {
      answer = await hub.request({ type: 'build_slot', action: 'acquire', command })
    } catch {
      return undefined
    }
    if (typeof answer !== 'string') return undefined
    if (answer.startsWith('granted:')) return answer.slice('granted:'.length)
    if (!answer.startsWith('wait:')) return undefined
    if (!told) {
      told = true
      o.onWait?.(answer.slice('wait:'.length))
    }
    if (waited >= maxWaitMs) return undefined
    await sleep(pollMs)
    waited += pollMs
  }
  return undefined
}

export async function releaseBuildSlot(hub: SlotHub, token: string): Promise<void> {
  try {
    await hub.request({ type: 'build_slot', action: 'release', token })
  } catch {
    // ttyld drops a slot nobody gave back after a while.
  }
}
