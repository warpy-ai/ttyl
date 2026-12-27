// Shared warm process pool for Codex (`codex app-server`) and Agent Client
// Protocol agents (`agy acp`, `gemini`, `opencode`, `cursor`, etc.).
//
// Like Orca's AcpSharedServerPool and T3Code's makeCodexAppServerHelper,
// concurrent and waking mates multiplex onto one already-initialized child
// process per (protocol, command, args, env) instead of cold-spawning a new
// agent process and running `initialize` on every wake.
//
// The pool broker listens on a Unix domain socket in the data dir (`poolSocketIn`).
// Each client opens a connection, sends one `{ type: 'open', ... }` JSON line,
// receives `{ type: 'opened' }`, and then speaks raw newline-delimited JSON-RPC
// identical to `processTransport`.

import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { processTransport, type Transport } from './rpc.ts'

export type PoolProtocol = 'codex' | 'acp'

/**
 * A mate asking for its agent. Mates whose protocol, command, args and env
 * match share one process, so the env holds nothing of one mate's
 * (agentEnv): each thread or session carries the mate's folder and settings.
 */
export interface PoolOpenRequest {
  type: 'open'
  protocol: PoolProtocol
  command: string
  args: string[]
  /** The mate's folder, for a process of its own when there is no pool; a shared one runs in the pool's. */
  cwd: string
  env: Record<string, string>
}

export interface PoolOptions {
  /** Idle TTL before a warm child process with zero leases is stopped. */
  idleMs?: number
  /** Idle TTL before the pool broker itself exits with zero warm servers. */
  brokerIdleMs?: number
  /** Injectable child transport factory (defaults to `processTransport`). */
  spawnTransport?: (command: string, args: string[], opts: { cwd: string; env: Record<string, string>; log?: (m: string) => void }) => Transport
  /** Called when the broker has no servers left and its idle timer fires. */
  onEmpty?: () => void
  /** Where shared processes run: no one mate's folder. Defaults to the broker's own. */
  cwd?: string
  log?: (msg: string) => void
}

/** How long a shared agent outlives its last session: a mate that wakes within it finds it warm. */
export const DEFAULT_POOL_IDLE_MS = 60_000
/** How long a thread's next worker waits for the turn the last one left running. */
const TURN_END_MS = 5_000
const DEFAULT_BROKER_IDLE_MS = 60_000

/**
 * Where the pool of the ttyld with process id `daemon` listens. Each ttyld has
 * its own: a pool ends with its ttyld but takes seconds to notice, and after a
 * quick restart the next one's mates would join it and lose their agent
 * mid-turn. ttyld finds the broker by this name (`pool_socket` in
 * crates/ttyld/src/engine.rs).
 */
export function poolSocketIn(dataDir: string, daemon: string | undefined): string {
  return join(dataDir, daemon ? `agent-pool-${daemon}.sock` : 'agent-pool.sock')
}

/** Removes what the pools of ttylds that are gone left in `dataDir`, when one was killed. */
export function dropDeadPools(dataDir: string): void {
  for (const name of readdirSync(dataDir)) {
    const daemon = Number(/^agent-pool-(\d+)\.sock(\.lock)?$/.exec(name)?.[1])
    if (!daemon || pidAlive(daemon)) continue
    try {
      unlinkSync(join(dataDir, name))
    } catch {
      // its own broker got to it first
    }
  }
}

/** Computes a deterministic key for sharing one warm child process. */
export function poolKey(req: Pick<PoolOpenRequest, 'protocol' | 'command' | 'args' | 'env'>): string {
  const entries = Object.entries(req.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const h = createHash('sha256')
  h.update(JSON.stringify([req.protocol, req.command, req.args, entries]))
  return h.digest('hex').slice(0, 24)
}

interface Lease {
  id: number
  write(line: string): void
  close(why?: string): void
  /** Routing keys (sessionIds or threadIds) owned by this lease. */
  routes: Set<string>
  /** Pending server-initiated requests forwarded to this lease (leaseSrvId -> original server id). */
  serverPending: Map<number, unknown>
  /** Codex: the running turn of each thread of this lease (threadId -> turnId), so a detach can interrupt it. */
  turns: Map<string, string>
}

interface PendingClientReq {
  lease: Lease
  clientId: unknown
  method: string
  /** The thread a `turn/start` was for. */
  threadId?: string
}

/**
 * One warm child process multiplexed across multiple concurrent leases.
 * Caches `initialize`, rewrites JSON-RPC ids, and routes notifications and
 * server-initiated requests by `sessionId` (ACP) or `threadId` (Codex).
 */
export class SharedServer {
  readonly leases = new Set<Lease>()
  private readonly routes = new Map<string, Lease>()
  private readonly pending = new Map<number, PendingClientReq>()
  /** Codex: which lease last started or resumed each thread (threadId -> lease id). */
  private readonly lastLease = new Map<string, number>()
  /** Codex: the threads with a turn running, their worker gone or not. */
  private readonly running = new Set<string>()
  /** What waits for a thread's turn to end (threadId -> calls). */
  private readonly onTurnEnd = new Map<string, Set<() => void>>()
  private nextWireId = 1
  private nextLeaseId = 1
  private nextSrvId = 1
  private initPromise: Promise<unknown> | null = null
  private initializedSent = false
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private dead = false
  private readonly transport: Transport

  constructor(
    readonly key: string,
    readonly protocol: PoolProtocol,
    transport: Transport,
    private readonly idleMs: number,
    private readonly onDead: () => void,
    private readonly log: (m: string) => void,
  ) {
    this.transport = transport
    this.transport.onLine((line) => this.onChildLine(line))
    this.transport.onClose((why) => this.handleChildClose(why))
  }

  get closed(): boolean {
    return this.dead
  }

  attach(write: (line: string) => void, close: (why?: string) => void): {
    send(line: string): void
    detach(): void
  } {
    if (this.dead) {
      close('pooled server closed')
      return { send() {}, detach() {} }
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    const lease: Lease = {
      id: this.nextLeaseId++,
      write,
      close,
      routes: new Set(),
      serverPending: new Map(),
      turns: new Map(),
    }
    this.leases.add(lease)
    return {
      send: (line) => this.onLeaseLine(lease, line),
      detach: () => this.detachLease(lease),
    }
  }

  close(): void {
    if (this.dead) return
    this.dead = true
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.transport.close()
    this.failInternal('pooled server closed')
    this.initPromise = null
    for (const lease of [...this.leases]) lease.close('pooled server closed')
    this.leases.clear()
    this.routes.clear()
    this.pending.clear()
    this.onDead()
  }

  private frame(obj: Record<string, unknown>): string {
    return JSON.stringify(this.protocol === 'acp' ? { jsonrpc: '2.0', ...obj } : obj)
  }

  private routeKeyOf(params: any): string | null {
    if (!params || typeof params !== 'object') return null
    if (this.protocol === 'acp') {
      return typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : null
    }
    const tid = params.threadId ?? params.thread?.id
    return typeof tid === 'string' && tid ? tid : null
  }

  private bindRoute(key: string, lease: Lease) {
    if (!key) return
    this.routes.set(key, lease)
    lease.routes.add(key)
  }

  private detachLease(lease: Lease) {
    if (!this.leases.delete(lease)) return
    // End this lease's work in the shared agent first: the process outlives
    // the mate, so a prompt left running would keep using its folder.
    if (!this.dead) {
      if (this.protocol === 'acp') {
        for (const sessionId of lease.routes) this.transport.write(this.frame({ method: 'session/cancel', params: { sessionId } }))
      } else {
        for (const [threadId, turnId] of lease.turns) {
          this.transport.write(this.frame({ id: this.nextWireId++, method: 'turn/interrupt', params: { threadId, turnId } }))
        }
      }
    }
    lease.turns.clear()
    for (const r of lease.routes) {
      if (this.routes.get(r) === lease) this.routes.delete(r)
    }
    lease.routes.clear()
    // Answer any in-flight server requests waiting on this lease so the shared child doesn't stall.
    for (const [, origId] of lease.serverPending) {
      if (!this.dead) {
        this.transport.write(
          this.frame(
            this.protocol === 'acp'
              ? { id: origId, result: { outcome: { outcome: 'cancelled' } } }
              : { id: origId, error: { code: -32000, message: 'session closed' } },
          ),
        )
      }
    }
    lease.serverPending.clear()
    for (const [wireId, p] of this.pending) {
      if (p.lease === lease) this.pending.delete(wireId)
    }
    if (this.leases.size === 0 && !this.dead && this.idleMs > 0) {
      this.idleTimer = setTimeout(() => {
        if (this.leases.size === 0) {
          this.log(`pool: stopping idle ${this.protocol} server ${this.key}`)
          this.close()
        }
      }, this.idleMs)
      this.idleTimer.unref?.()
    }
  }

  /** Fails what the pool itself is waiting on (the shared `initialize`). */
  private failInternal(why: string) {
    for (const p of this.pending.values()) {
      if (p.lease.id === 0) p.lease.close(why)
    }
  }

  private handleChildClose(why: string) {
    if (this.dead) return
    this.dead = true
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.failInternal(why)
    this.initPromise = null
    for (const lease of [...this.leases]) lease.close(why)
    this.leases.clear()
    this.routes.clear()
    this.pending.clear()
    this.onDead()
  }

  private onLeaseLine(lease: Lease, line: string) {
    if (this.dead || !this.leases.has(lease)) return
    let m: any
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    // 1. Response from lease to a server-initiated request (e.g., approval / permission).
    if (!m.method && m.id !== undefined && m.id !== null) {
      const origId = lease.serverPending.get(Number(m.id))
      if (origId === undefined) return
      lease.serverPending.delete(Number(m.id))
      const out = { ...m, id: origId }
      this.transport.write(JSON.stringify(out))
      return
    }
    // 2. Notification from lease.
    if (m.method && (m.id === undefined || m.id === null)) {
      if (m.method === 'initialized') {
        if (this.initializedSent) return
        this.initializedSent = true
      }
      this.transport.write(line)
      return
    }
    // 3. Request from lease.
    if (m.method && m.id !== undefined && m.id !== null) {
      if (m.method === 'initialize') {
        this.handleInitialize(lease, m.id, m.params)
        return
      }
      // Pre-bind routes for resume/load so early replay notifications reach this lease.
      if (m.method === 'session/load' && typeof m.params?.sessionId === 'string') {
        this.bindRoute(m.params.sessionId, lease)
      } else if (m.method === 'thread/resume' && typeof m.params?.threadId === 'string') {
        this.bindRoute(m.params.threadId, lease)
      }
      const last = m.method === 'thread/resume' ? this.lastLease.get(m.params?.threadId) : undefined
      if (last !== undefined && last !== lease.id) this.release(m.params.threadId, () => this.forward(lease, m))
      else this.forward(lease, m)
    }
  }

  private forward(lease: Lease, m: any) {
    if (this.dead || !this.leases.has(lease)) return
    const wireId = this.nextWireId++
    const threadId = m.method === 'turn/start' && typeof m.params?.threadId === 'string' ? m.params.threadId : undefined
    this.pending.set(wireId, { lease, clientId: m.id, method: m.method, threadId })
    this.transport.write(JSON.stringify({ ...m, id: wireId }))
  }

  /**
   * Lets go of a thread an earlier worker had, then runs `next`. Codex keeps
   * a thread loaded after that worker leaves, and while someone listens to
   * it a resume ignores the new worker's settings: its shell and its ttyl
   * server would go on calling the old worker's sockets. The same goes for a
   * thread whose turn is still ending, interrupted as that worker left, so
   * this waits for it, `TURN_END_MS` at most. A Codex that can't unsubscribe
   * resumes the thread as it is.
   */
  private release(threadId: string, next: () => void) {
    if (!this.running.has(threadId)) return this.unsubscribe(threadId, next)
    const waiting = this.onTurnEnd.get(threadId) ?? new Set()
    this.onTurnEnd.set(threadId, waiting)
    const go = () => {
      clearTimeout(timer)
      waiting.delete(go)
      if (!this.dead) this.unsubscribe(threadId, next)
    }
    const timer = setTimeout(go, TURN_END_MS)
    timer.unref?.()
    waiting.add(go)
  }

  private unsubscribe(threadId: string, next: () => void) {
    const wireId = this.nextWireId++
    this.pending.set(wireId, { lease: this.internalLease(next, () => {}), clientId: wireId, method: 'thread/unsubscribe' })
    this.transport.write(this.frame({ id: wireId, method: 'thread/unsubscribe', params: { threadId } }))
  }

  /** Stands in for a mate on the pool's own requests. */
  private internalLease(write: (raw: string) => void, close: () => void): Lease {
    return { id: 0, write, close, routes: new Set(), serverPending: new Map(), turns: new Map() }
  }

  private handleInitialize(lease: Lease, clientId: unknown, params: unknown) {
    if (!this.initPromise) {
      const wireId = this.nextWireId++
      this.initPromise = new Promise<unknown>((resolve, reject) => {
        const fakeLease = this.internalLease(
          (raw) => {
            try {
              const resp = JSON.parse(raw)
              if (resp.error) reject(resp.error)
              else resolve(resp.result)
            } catch (e) {
              reject({ code: -32000, message: String(e) })
            }
          },
          () => reject({ code: -32000, message: 'server closed during initialize' }),
        )
        this.pending.set(wireId, { lease: fakeLease, clientId: wireId, method: 'initialize' })
        this.transport.write(this.frame({ id: wireId, method: 'initialize', ...(params === undefined ? {} : { params }) }))
      })
      // Codex wants `initialized` before anything else. The pool sends it the
      // moment `initialize` answers, ahead of every lease's follow-up request,
      // so a second mate can never start a thread before it.
      this.initPromise.then(
        () => {
          if (this.protocol === 'codex' && !this.initializedSent && !this.dead) {
            this.initializedSent = true
            this.transport.write(JSON.stringify({ method: 'initialized' }))
          }
        },
        () => {
          this.initPromise = null
        },
      )
    }
    this.initPromise.then(
      (result) => {
        if (!this.leases.has(lease)) return
        lease.write(this.frame({ id: clientId, result: result ?? null }))
      },
      (err) => {
        if (!this.leases.has(lease)) return
        const error = err && typeof err === 'object' && 'message' in err ? err : { code: -32000, message: String(err) }
        lease.write(this.frame({ id: clientId, error }))
      },
    )
  }

  private onChildLine(line: string) {
    if (this.dead) return
    let m: any
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    // 1. Response to a client request.
    if (!m.method && m.id !== undefined && m.id !== null) {
      const p = this.pending.get(Number(m.id))
      if (!p) return
      this.pending.delete(Number(m.id))
      if (!m.error && p.lease.id !== 0) {
        if ((p.method === 'session/new' || p.method === 'session/load') && typeof m.result?.sessionId === 'string') {
          this.bindRoute(m.result.sessionId, p.lease)
        } else if ((p.method === 'thread/start' || p.method === 'thread/resume') && typeof m.result?.thread?.id === 'string') {
          this.bindRoute(m.result.thread.id, p.lease)
          this.lastLease.set(m.result.thread.id, p.lease.id)
        } else if (p.method === 'turn/start' && p.threadId && typeof m.result?.turn?.id === 'string') {
          p.lease.turns.set(p.threadId, m.result.turn.id)
        }
      }
      if (p.lease.id === 0 || this.leases.has(p.lease)) {
        p.lease.write(JSON.stringify({ ...m, id: p.clientId }))
      }
      return
    }
    // 2. Server-initiated request (approval / permission).
    if (m.method && m.id !== undefined && m.id !== null) {
      const target = this.pickTarget(m.params)
      if (!target) {
        this.transport.write(this.frame({ id: m.id, error: { code: -32000, message: 'no active session for request' } }))
        return
      }
      const srvId = this.nextSrvId++
      target.serverPending.set(srvId, m.id)
      target.write(JSON.stringify({ ...m, id: srvId }))
      return
    }
    // 3. Server notification.
    if (m.method) {
      const target = this.pickTarget(m.params)
      if (this.protocol === 'codex') this.trackTurn(m)
      if (target && this.protocol === 'codex') {
        const threadId = this.routeKeyOf(m.params)
        const turnId = m.params?.turn?.id ?? m.params?.turnId
        if (threadId && typeof turnId === 'string') {
          if (m.method === 'turn/started') target.turns.set(threadId, turnId)
          else if (m.method === 'turn/completed' && target.turns.get(threadId) === turnId) target.turns.delete(threadId)
        }
      }
      if (target) target.write(line)
    }
  }

  private trackTurn(m: any) {
    const threadId = this.routeKeyOf(m.params)
    if (!threadId) return
    if (m.method === 'turn/started') this.running.add(threadId)
    else if (m.method === 'turn/completed' || m.method === 'thread/closed') {
      this.running.delete(threadId)
      for (const go of [...(this.onTurnEnd.get(threadId) ?? [])]) go()
      this.onTurnEnd.delete(threadId)
    }
  }

  private pickTarget(params: any): Lease | undefined {
    const key = this.routeKeyOf(params)
    if (key) {
      // A route we no longer hold (a late notice from a mate that left) goes
      // nowhere; it must not land on whichever mate happens to be left.
      const hit = this.routes.get(key)
      return hit && this.leases.has(hit) ? hit : undefined
    }
    if (this.leases.size === 1) return this.leases.values().next().value
    return undefined
  }
}

/** Manages warm SharedServers keyed by (protocol, command, args, env). */
export class AgentPool {
  private readonly servers = new Map<string, SharedServer>()
  private brokerTimer: ReturnType<typeof setTimeout> | null = null
  private readonly idleMs: number
  private readonly brokerIdleMs: number
  private readonly spawnTransport: NonNullable<PoolOptions['spawnTransport']>
  private readonly log: (m: string) => void

  constructor(private readonly opts: PoolOptions = {}) {
    this.idleMs = opts.idleMs ?? DEFAULT_POOL_IDLE_MS
    this.brokerIdleMs = opts.brokerIdleMs ?? DEFAULT_BROKER_IDLE_MS
    this.spawnTransport = opts.spawnTransport ?? processTransport
    this.log = opts.log ?? (() => {})
  }

  get size(): number {
    return this.servers.size
  }

  open(req: PoolOpenRequest, write: (line: string) => void, close: (why?: string) => void) {
    if (this.brokerTimer) {
      clearTimeout(this.brokerTimer)
      this.brokerTimer = null
    }
    const key = poolKey(req)
    let server = this.servers.get(key)
    if (!server || server.closed) {
      this.log(`pool: starting warm ${req.protocol} server (${req.command}) [${key}]`)
      const t = this.spawnTransport(req.command, req.args, {
        cwd: this.opts.cwd ?? process.cwd(),
        env: req.env,
        log: (m) => this.log(`[${req.command}] ${m}`),
      })
      server = new SharedServer(
        key,
        req.protocol,
        t,
        this.idleMs,
        () => {
          if (this.servers.get(key) === server) this.servers.delete(key)
          this.maybeScheduleBrokerExit()
        },
        this.log,
      )
      this.servers.set(key, server)
    } else {
      this.log(`pool: reusing warm ${req.protocol} server (${req.command}) [${key}]`)
    }
    return server.attach(write, close)
  }

  closeAll() {
    if (this.brokerTimer) clearTimeout(this.brokerTimer)
    this.brokerTimer = null
    for (const s of [...this.servers.values()]) s.close()
    this.servers.clear()
  }

  private maybeScheduleBrokerExit() {
    if (this.servers.size > 0 || !this.opts.onEmpty || this.brokerIdleMs <= 0) return
    if (this.brokerTimer) clearTimeout(this.brokerTimer)
    this.brokerTimer = setTimeout(() => {
      if (this.servers.size === 0) this.opts.onEmpty?.()
    }, this.brokerIdleMs)
    this.brokerTimer.unref?.()
  }
}

/** Thrown when another broker already serves this socket. */
export class PoolAlreadyRunning extends Error {
  constructor(socketPath: string) {
    super(`a pool broker already serves ${socketPath}`)
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Takes `<socket>.lock` (exclusive create, holding our pid) so two brokers
 * started at once on a cold boot cannot both unlink and rebind the socket.
 * A lock whose owner is gone is taken over. Returns the release function.
 */
function acquireLock(socketPath: string): () => void {
  const lock = `${socketPath}.lock`
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, 'wx', 0o600)
      writeSync(fd, String(process.pid))
      closeSync(fd)
      return () => {
        try {
          unlinkSync(lock)
        } catch {
          // already gone
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      let owner = 0
      try {
        owner = Number(readFileSync(lock, 'utf8'))
      } catch {
        // unreadable: treat as stale
      }
      if (owner > 0 && owner !== process.pid && pidAlive(owner)) throw new PoolAlreadyRunning(socketPath)
      try {
        unlinkSync(lock)
      } catch {
        // someone else took it over first; the retry sorts it out
      }
    }
  }
  throw new PoolAlreadyRunning(socketPath)
}

/** Whether a live broker answers on the socket. */
function socketAlive(socketPath: string, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection(socketPath)
    const done = (alive: boolean) => {
      clearTimeout(timer)
      sock.destroy()
      resolve(alive)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}

/** Serves an `AgentPool` over a Unix domain socket. */
export async function servePool(socketPath: string, opts: PoolOptions = {}): Promise<{ server: Server; pool: AgentPool; close(): void }> {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 })
  const release = acquireLock(socketPath)
  try {
    // Only a socket nobody answers on is stale; never delete a live broker's.
    if (existsSync(socketPath)) {
      if (await socketAlive(socketPath)) throw new PoolAlreadyRunning(socketPath)
      try {
        unlinkSync(socketPath)
      } catch {
        // ignore
      }
    }
  } catch (e) {
    release()
    throw e
  }
  const pool = new AgentPool(opts)
  const server = createServer((sock: Socket) => {
    let buf = ''
    let attached: { send(line: string): void; detach(): void } | null = null
    sock.setEncoding('utf8')
    const safeWrite = (line: string) => {
      if (!sock.destroyed && sock.writable) sock.write(`${line}\n`)
    }
    const safeClose = () => {
      if (!sock.destroyed) sock.end()
    }
    sock.on('data', (chunk: string) => {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        if (!attached) {
          try {
            const req = JSON.parse(line) as PoolOpenRequest
            if (req.type !== 'open' || !req.command || !Array.isArray(req.args)) {
              safeWrite(JSON.stringify({ type: 'error', message: 'invalid pool open request' }))
              safeClose()
              return
            }
            attached = pool.open(req, safeWrite, safeClose)
            safeWrite(JSON.stringify({ type: 'opened' }))
          } catch (e) {
            safeWrite(JSON.stringify({ type: 'error', message: (e as Error).message }))
            safeClose()
          }
          continue
        }
        attached.send(line)
      }
    })
    const cleanup = () => {
      attached?.detach()
      attached = null
    }
    sock.on('close', cleanup)
    sock.on('error', cleanup)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', (e) => {
      release()
      reject(e)
    })
    server.listen(socketPath, () => {
      try {
        chmodSync(socketPath, 0o600)
      } catch {
        // ignore
      }
      resolve()
    })
  })

  return {
    server,
    pool,
    close() {
      pool.closeAll()
      server.close()
      try {
        unlinkSync(socketPath)
      } catch {
        // ignore
      }
      release()
    },
  }
}

/** Connects a `Transport` to an already-running pool socket. */
export function connectPool(socketPath: string, req: Omit<PoolOpenRequest, 'type'>, timeoutMs = 2_000): Promise<Transport> {
  return new Promise<Transport>((resolve, reject) => {
    const sock = createConnection(socketPath)
    let settled = false
    let closed = false
    let lineCb: ((l: string) => void) | null = null
    let closeCb: ((why: string) => void) | null = null
    // Lines, or a close, that land before the caller has registered its
    // callbacks (it does so a microtask after this resolves) are kept, not lost.
    const early: string[] = []
    let closedWhy: string | null = null
    let buf = ''
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      sock.destroy()
      reject(new Error('pool connect timed out'))
    }, timeoutMs)

    const end = (why: string) => {
      if (closed) return
      closed = true
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(why))
        return
      }
      if (closeCb) closeCb(why)
      else closedWhy = why
    }

    sock.setEncoding('utf8')
    sock.on('connect', () => {
      const open: PoolOpenRequest = { type: 'open', ...req }
      sock.write(`${JSON.stringify(open)}\n`)
    })
    sock.on('data', (chunk: string) => {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        if (!settled) {
          settled = true
          clearTimeout(timer)
          try {
            const ack = JSON.parse(line)
            if (ack.type !== 'opened') {
              sock.destroy()
              reject(new Error(ack.message ?? 'pool refused open'))
              return
            }
            resolve({
              write: (l) => {
                if (!closed && !sock.destroyed) sock.write(`${l}\n`)
              },
              onLine: (cb) => {
                lineCb = cb
                for (const l of early.splice(0)) cb(l)
              },
              onClose: (cb) => {
                closeCb = cb
                if (closedWhy !== null) {
                  const why = closedWhy
                  closedWhy = null
                  queueMicrotask(() => cb(why))
                }
              },
              close: () => {
                closed = true
                sock.end()
              },
            })
          } catch (e) {
            sock.destroy()
            reject(e)
          }
          continue
        }
        if (lineCb) lineCb(line)
        else early.push(line)
      }
    })
    sock.on('error', (e) => end(`pool socket error: ${e.message}`))
    sock.on('close', () => end('pooled agent closed'))
  })
}

/**
 * Returns a `Transport` backed by the shared warm pool at `socketPath`,
 * auto-starting the broker if needed and transparently falling back to a
 * direct `processTransport` if the pool is disabled or unreachable.
 */
export function pooledTransport(
  socketPath: string,
  req: Omit<PoolOpenRequest, 'type'>,
  opts: {
    spawnBroker?: () => void
    log?: (m: string) => void
  } = {},
): Transport {
  // The broker listens on a Unix socket; Windows would pay the connect retries
  // for nothing before falling back, so it goes straight to a direct process.
  if (process.env.TTYL_POOL_IDLE_MS === '0' || process.platform === 'win32') {
    return processTransport(req.command, req.args, { cwd: req.cwd, env: req.env, log: opts.log })
  }
  let inner: Transport | null = null
  const queued: string[] = []
  let lineCb: (l: string) => void = () => {}
  let closeCb: (why: string) => void = () => {}
  let closed = false

  const attach = (t: Transport) => {
    if (closed) {
      t.close()
      return
    }
    inner = t
    t.onLine((l) => lineCb(l))
    t.onClose((why) => {
      closed = true
      closeCb(why)
    })
    for (const l of queued.splice(0)) t.write(l)
  }

  void (async () => {
    try {
      attach(await connectPool(socketPath, req, 800))
      return
    } catch {
      // Broker not running yet: start it and retry briefly.
    }
    try {
      opts.spawnBroker?.()
      for (let attempt = 0; attempt < 10 && !closed; attempt++) {
        await new Promise((r) => setTimeout(r, 80))
        try {
          attach(await connectPool(socketPath, req, 500))
          return
        } catch {
          // keep waiting for socket
        }
      }
    } catch (e) {
      opts.log?.(`pool unavailable (${(e as Error).message}); using direct process`)
    }
    if (!closed) {
      attach(processTransport(req.command, req.args, { cwd: req.cwd, env: req.env, log: opts.log }))
    }
  })()

  return {
    write: (line) => {
      if (closed) return
      if (inner) inner.write(line)
      else queued.push(line)
    },
    onLine: (cb) => (lineCb = cb),
    onClose: (cb) => (closeCb = cb),
    close: () => {
      closed = true
      queued.length = 0
      inner?.close()
    },
  }
}

/** Spawns a detached `ttyl-worker pool <socketPath>` broker process. */
export function spawnPoolBroker(socketPath: string): void {
  if (process.platform === 'win32') return
  const execPath = process.execPath
  // Compiled `ttyl-worker` runs `<exe> pool <socketPath>`; dev Bun runs `bun <pool-main.ts> <socketPath>`.
  const mainEntry = process.argv[1]
  const isSource = !!mainEntry && /\.(ts|js|mjs)$/.test(mainEntry)
  const poolEntry = isSource ? join(dirname(mainEntry), 'pool-main.ts') : ''
  const args = isSource && existsSync(poolEntry) ? [poolEntry, socketPath] : isSource ? [mainEntry, 'pool', socketPath] : ['pool', socketPath]
  // It runs in the data folder, which outlives any mate's worktree.
  const child = spawn(execPath, args, {
    cwd: dirname(socketPath),
    detached: true,
    stdio: 'ignore',
    env: process.env,
  })
  child.unref()
}
