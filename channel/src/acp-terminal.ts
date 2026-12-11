// The terminals an ACP agent asks its client for (`terminal/*`, offered as
// `clientCapabilities.terminal`). ttyl runs the shell, so it sees a command
// that outlives the turn that started it and when it ends, which an agent
// running its own shells never tells it (warpy-ai/ttyl#526, #455 item 3).

import { agentEnv } from './agent-env.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import type { BackgroundSink } from './background.ts'
import type { Rpc } from './rpc.ts'

const DEFAULT_LIMIT = 1024 * 1024

interface Term {
  proc: ChildProcess
  command: string
  startedAt: number
  output: string
  limit: number
  truncated: boolean
  exit: { exitCode: number | null; signal: string | null } | null
  done: Promise<void>
  /** Started in the running turn; its end is still the turn's own. */
  inTurn: boolean
  /** The turn ended with it running: its end is told to `background`. */
  outlived: boolean
  released: boolean
}

/** Ends the command and what it started: each terminal leads its own process group. */
function stop(proc: ChildProcess) {
  try {
    if (process.platform !== 'win32' && proc.pid) process.kill(-proc.pid)
    else proc.kill()
  } catch {
    proc.kill()
  }
}

export function acpTerminals(o: { rpc: Rpc; cwd: string; env?: Record<string, string | undefined>; background?: BackgroundSink; log?(m: string): void }) {
  const terms = new Map<string, Term>()
  let next = 1

  const get = (p: any): Term => {
    const t = terms.get(p?.terminalId)
    if (!t) throw new Error(`no terminal ${p?.terminalId}`)
    return t
  }
  const status = (t: Term) => (t.exit ? { exitCode: t.exit.exitCode, signal: t.exit.signal } : undefined)

  o.rpc.handle('terminal/create', (p: any) => {
    const args: string[] = Array.isArray(p?.args) ? p.args.map(String) : []
    const env = { ...(o.env ?? agentEnv(process.env)) }
    for (const e of Array.isArray(p?.env) ? p.env : []) if (typeof e?.name === 'string') env[e.name] = String(e.value ?? '')
    const proc = spawn(String(p.command), args, { cwd: typeof p?.cwd === 'string' ? p.cwd : o.cwd, env: env as NodeJS.ProcessEnv, detached: process.platform !== 'win32' })
    const id = `term_${next++}`
    const t: Term = {
      proc,
      command: [String(p.command), ...args].join(' '),
      startedAt: Date.now(),
      output: '',
      limit: Number.isInteger(p?.outputByteLimit) && p.outputByteLimit > 0 ? p.outputByteLimit : DEFAULT_LIMIT,
      truncated: false,
      exit: null,
      done: Promise.resolve(),
      inTurn: true,
      outlived: false,
      released: false,
    }
    const add = (b: Buffer) => {
      t.output += b.toString('utf8')
      if (Buffer.byteLength(t.output) > t.limit) {
        t.output = Buffer.from(t.output).subarray(-t.limit).toString('utf8')
        t.truncated = true
      }
    }
    proc.stdout?.on('data', add)
    proc.stderr?.on('data', add)
    t.done = new Promise<void>((resolve) => {
      const finish = (exitCode: number | null, signal: string | null) => {
        if (t.exit) return
        t.exit = { exitCode, signal }
        resolve()
        if (t.outlived && !t.released) {
          t.outlived = false
          o.background?.ended(id, { status: exitCode === 0 ? 'completed' : 'failed', ...(exitCode !== null ? { exit_code: exitCode } : {}), tail: t.output })
        }
      }
      proc.on('error', (e) => {
        add(Buffer.from(`${e.message}\n`))
        finish(127, null)
      })
      proc.on('close', finish)
    })
    terms.set(id, t)
    return { terminalId: id }
  })
  o.rpc.handle('terminal/output', (p: any) => {
    const t = get(p)
    return { output: t.output, truncated: t.truncated, ...(t.exit ? { exitStatus: status(t) } : {}) }
  })
  o.rpc.handle('terminal/wait_for_exit', async (p: any) => {
    const t = get(p)
    await t.done
    return status(t)
  })
  o.rpc.handle('terminal/kill', (p: any) => {
    stop(get(p).proc)
    return {}
  })
  o.rpc.handle('terminal/release', (p: any) => {
    const t = get(p)
    t.released = true
    terms.delete(p.terminalId)
    // Released while it ran: the agent is done with it, so it stops, and no ending follows.
    if (!t.exit) stop(t.proc)
    if (t.outlived) {
      t.outlived = false
      o.background?.ended(p.terminalId, { status: 'stopped', tail: '' })
    }
    return {}
  })

  return {
    /** A turn starts: what ran before is no part of it. */
    begin() {
      for (const t of terms.values()) t.inTurn = false
    },
    /** A turn ended well: the terminals it left running now outlive it. */
    outlived() {
      for (const [id, t] of terms) {
        if (t.exit || t.released || t.outlived || !t.inTurn) continue
        t.outlived = true
        o.background?.outlived({ id, command: t.command, started_at: t.startedAt })
      }
    },
    /** The agent is gone: its terminals end with it, and nobody hears how. */
    close() {
      for (const [id, t] of terms) {
        if (t.outlived) o.background?.ended(id, { status: 'stopped', tail: '' })
        t.outlived = false
        if (!t.exit) stop(t.proc)
      }
      terms.clear()
    },
  }
}
