// The warm spare worker (issue #491). ttyld keeps one SDK worker started
// ahead of time for the next Claude mate that wakes: it has paid for Bun's
// boot and for loading the Agent SDK, and waits on stdin. Waking a mate
// then costs only what Claude itself needs, which binds the folder, the
// resume id, the MCP config and the plugins when it starts, so nothing of
// that can be done ahead.
//
// ttyld hands the spare to a mate with one line on stdin:
//   {"cwd": "/the/mate/folder", "env": {"TTYL_ENV_FILE": "...", ...}}
// The worker takes that environment and folder, and carries on exactly as
// one started for the mate would have. If stdin closes first (ttyld
// dropped the spare, or died), it exits.

export interface Claim {
  cwd: string
  env: Record<string, string>
}

/**
 * Reads the first line of input as a claim; `null` when the input ends first
 * or the line isn't one. `read` fills the buffer and returns how many bytes,
 * 0 at the end. It blocks: a spare has nothing else to do while it waits,
 * and Bun 1.1's async stdin only delivers a pipe's data once it closes.
 */
export function readClaim(read: (buf: Uint8Array) => number): Claim | null {
  const decoder = new TextDecoder()
  const buf = new Uint8Array(65536)
  let text = ''
  try {
    for (;;) {
      const n = read(buf)
      if (n <= 0) return null
      text += decoder.decode(buf.subarray(0, n), { stream: true })
      const nl = text.indexOf('\n')
      if (nl < 0) continue
      const claim = JSON.parse(text.slice(0, nl)) as Partial<Claim>
      if (typeof claim.cwd !== 'string' || !claim.env || typeof claim.env !== 'object') return null
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(claim.env)) if (typeof v === 'string') env[k] = v
      return { cwd: claim.cwd, env }
    }
  } catch {
    return null
  }
}

/**
 * Waits to be handed a mate, then becomes its worker: the environment goes
 * into `env` and `chdir` moves to the mate's folder. Exits the process when
 * no mate ever comes.
 */
export function claimSpare(
  read: (buf: Uint8Array) => number,
  env: Record<string, string | undefined>,
  chdir: (dir: string) => void,
  log: (msg: string) => void,
  exit: (code: number) => never = process.exit,
): void {
  const waited = performance.now()
  const claim = readClaim(read)
  if (!claim) return exit(0)
  Object.assign(env, claim.env)
  chdir(claim.cwd)
  delete env.TTYL_SPARE_WORKER
  log(`spare handed to a mate after ${Math.round(performance.now() - waited)}ms idle`)
}
