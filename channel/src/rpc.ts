// JSON-RPC over newline-delimited JSON on a child's stdio: the transport
// both Codex's app server and Agent Client Protocol agents use.

import { spawn } from 'node:child_process'

/** One line in, one line out. Fakes in tests. */
export interface Transport {
  write(line: string): void
  onLine(cb: (line: string) => void): void
  /** Called once when the other side goes away. */
  onClose(cb: (why: string) => void): void
  close(): void
}

/** How long a closed agent gets to exit on SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 3_000

/**
 * Windows runs `.cmd` and `.bat` shims (how npm installs an agent) only
 * through a shell, and Node refuses to spawn them without one.
 */
export function needsShell(command: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(command)
}

/** Starts `command args` and talks to it over stdin and stdout. */
export function processTransport(
  command: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string>; log?: (m: string) => void },
): Transport {
  const shell = needsShell(command)
  const child = spawn(shell ? `"${command}"` : command, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], shell })
  let lineCb: (l: string) => void = () => {}
  let closeCb: (why: string) => void = () => {}
  let closed = false
  const end = (why: string) => {
    if (closed) return
    closed = true
    closeCb(why)
  }
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d: string) => {
    buf += d
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (line) lineCb(line)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (d: string) => opts.log?.(d.trimEnd()))
  child.on('error', (e) => end(`couldn't start ${command}: ${e.message}`))
  child.on('exit', (code, signal) => end(`${command} exited (${signal ?? code})`))
  return {
    write: (line) => {
      if (!closed) child.stdin.write(`${line}\n`)
    },
    onLine: (cb) => (lineCb = cb),
    onClose: (cb) => (closeCb = cb),
    close: () => {
      closed = true
      child.kill('SIGTERM')
      // An agent wedged mid-turn may ignore SIGTERM; it doesn't outlive us.
      const hard = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, KILL_GRACE_MS)
      hard.unref?.()
    },
  }
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

type Handler = (params: any) => Promise<unknown> | unknown

export class Rpc {
  private next = 1
  private pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>()
  private requests = new Map<string, Handler>()
  private notes = new Map<string, Handler>()
  private gone: string | null = null
  /** Called once when the other side goes away. */
  onClose: (why: string) => void = () => {}

  constructor(
    private t: Transport,
    private opts: { jsonrpc?: boolean; log?: (m: string) => void } = {},
  ) {
    t.onLine((l) => this.receive(l))
    t.onClose((why) => this.end(why))
  }

  /** Whether the other side has gone away, or the session was closed. */
  get closed(): boolean {
    return this.gone !== null
  }

  /** Fails every request still waiting, once, whichever side hung up. */
  private end(why: string) {
    if (this.gone) return
    this.gone = why
    for (const [, p] of this.pending) p.reject(new Error(why))
    this.pending.clear()
    this.onClose(why)
  }

  private frame(o: Record<string, unknown>): string {
    return JSON.stringify(this.opts.jsonrpc ? { jsonrpc: '2.0', ...o } : o)
  }

  request<T = any>(method: string, params?: unknown): Promise<T> {
    if (this.gone) return Promise.reject(new Error(this.gone))
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.t.write(this.frame({ id, method, ...(params === undefined ? {} : { params }) }))
    })
  }

  notify(method: string, params?: unknown): void {
    if (!this.gone) this.t.write(this.frame({ method, ...(params === undefined ? {} : { params }) }))
  }

  /** Answers requests the other side sends; anything unhandled gets "method not found". */
  handle(method: string, h: Handler): void {
    this.requests.set(method, h)
  }

  on(method: string, h: Handler): void {
    this.notes.set(method, h)
  }

  /** Ends the session; a request still waiting (a wedged turn) fails now. */
  close(): void {
    this.t.close()
    this.end('session closed')
  }

  private receive(line: string) {
    let m: any
    try {
      m = JSON.parse(line)
    } catch {
      this.opts.log?.(`not JSON: ${line.slice(0, 200)}`)
      return
    }
    if (m.method && m.id !== undefined && m.id !== null) return void this.answer(m.id, m.method, m.params)
    if (m.method) {
      try {
        void Promise.resolve(this.notes.get(m.method)?.(m.params)).catch((e) => this.opts.log?.(`${m.method}: ${e}`))
      } catch (e) {
        this.opts.log?.(`${m.method}: ${e}`)
      }
      return
    }
    const p = this.pending.get(m.id)
    if (!p) return
    this.pending.delete(m.id)
    if (m.error) p.reject(new RpcError(m.error.message ?? 'request failed', m.error.code ?? -32000, m.error.data))
    else p.resolve(m.result)
  }

  private async answer(id: unknown, method: string, params: unknown) {
    const h = this.requests.get(method)
    if (!h) {
      this.t.write(this.frame({ id, error: { code: -32601, message: `ttyl doesn't handle ${method}` } }))
      return
    }
    try {
      const result = await h(params)
      this.t.write(this.frame({ id, result: result ?? null }))
    } catch (e) {
      this.t.write(this.frame({ id, error: { code: -32000, message: (e as Error).message } }))
    }
  }
}
