// The channel's connection to ttyld's hub. Authenticates with the mate's
// secret, reconnects with backoff, and turns acked frames into promises.

import type { ChannelEnv } from './env.ts'
import {
  PROTOCOL_VERSION,
  type ArtifactAck,
  type ChannelFrame,
  type DaemonFrame,
  type EventMeta,
  type Attachment,
  type Behavior,
  type Control,
  type BrowserAnswer,
  type CallAnswer,
  type PreviewAnswer,
  type Request,
} from './protocol.ts'

export interface HubHandlers {
  onEvent(content: string, meta: EventMeta, attachments?: Attachment[]): void
  onVerdict(requestId: string, behavior: Behavior): void
  /** Stop, unqueue and send-now; engines that can't act on them leave it out. */
  onControl?(frame: Control): void
  log?(msg: string): void
}

/** What an ack or answer carries back to the tool. */
interface Reply {
  text?: string
  artifact?: ArtifactAck
  preview?: PreviewAnswer
  browser?: BrowserAnswer
  call?: CallAnswer
}

interface Pending {
  resolve(reply: Reply): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

/** ttyld gives a browser call up to 30 s per step and a page 15 s to load. */
const BROWSER_TIMEOUT_MS = 90_000

/** Longest ttyld may take to check a handoff's guards before the tool gives up. */
const GUARD_TIMEOUT_MS = 120_000

export class HubClient {
  private ws: WebSocket | null = null
  private ready = false
  private closed = false
  private nextReq = 1
  private backoff = 250
  private pending = new Map<number, Pending>()
  /** Frames waiting for the connection, sent in order on welcome. */
  private outbox: ChannelFrame[] = []
  /** The claim epoch ttyld last gave this worker (#561); sent with handoff, request_merge, complete, next and wait. */
  private epoch: number | undefined
  private lost = false
  private catalogGeneration?: number

  constructor(
    private loadEnv: () => ChannelEnv,
    private handlers: HubHandlers,
    private ackTimeoutMs = 15_000,
  ) {}

  get connected(): boolean {
    return this.ready
  }

  /** Whether ttyld refused this worker's claim as lost: `git push` waits for a new one. */
  get claimLost(): boolean {
    return this.lost
  }

  start(): void {
    this.connect()
  }

  close(): void {
    this.closed = true
    this.ws?.close()
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error('channel closed'))
    }
    this.pending.clear()
  }

  /**
   * Sends a frame that ttyld acknowledges; rejects with its error. Resolves
   * with the text of an `answer` (read_box), otherwise with nothing.
   */
  async request(req: Request): Promise<string | void> {
    return (await this.ask(req)).text
  }

  get modelGeneration(): number | undefined {
    return this.catalogGeneration
  }

  async modelDispatch(msgId: string, waiting: string[]): Promise<boolean> {
    if (this.catalogGeneration === undefined) return true
    const socket = this.ws
    if (!this.ready || socket?.readyState !== WebSocket.OPEN) return false
    try {
      const { text } = await this.ask({ type: 'model_dispatch', msg_id: msgId, waiting }, 2_000)
      if (text === 'held') return false
      if (text !== undefined && /^\d+$/.test(text)) this.catalogGeneration = Number(text)
    } catch (e) {
      this.log(`couldn't check model access: ${e}`)
      // The daemon may already have returned the message to its queue.
      // Reconnect so it can redeliver any turns that never started.
      socket.close()
      return false
    }
    return true
  }

  /** Sends an artifact; resolves with the version ttyld published. */
  async publish(req: Extract<Request, { type: 'artifact' }>): Promise<ArtifactAck> {
    const { artifact } = await this.ask(req)
    if (!artifact) throw new Error('ttyld did not say which version it published')
    return artifact
  }

  /** Renders a page or a diagram; resolves with what ttyld saw. */
  async preview(req: Extract<Request, { type: 'preview' }>): Promise<PreviewAnswer> {
    const { preview } = await this.ask(req)
    if (!preview) throw new Error('ttyld did not answer the preview')
    return preview
  }

  /** Drives the workspace's browser; pages may take a while to load. */
  async browser(req: Extract<Request, { type: 'browser' }>): Promise<BrowserAnswer> {
    const { browser } = await this.ask(req, BROWSER_TIMEOUT_MS)
    if (!browser) throw new Error('ttyld did not answer the browser call')
    return browser
  }

  /** Looks at or marks the call in the mate's workspace. */
  async call(req: Extract<Request, { type: 'call' }>): Promise<CallAnswer> {
    const { call } = await this.ask(req)
    if (!call) throw new Error('ttyld did not answer the call action')
    return call
  }

  private ask(req: Request, timeoutMs = this.ackTimeoutMs): Promise<Reply> {
    // A handoff to a stage waits on the map's guard checks, which may run commands (#563).
    if (req.type === 'handoff' || req.type === 'delegate') timeoutMs = Math.max(timeoutMs, GUARD_TIMEOUT_MS)
    const n = this.nextReq++
    const fenced = req.type === 'handoff' || req.type === 'request_merge' || req.type === 'complete' || req.type === 'next' || req.type === 'wait' || req.type === 'delegate'
    // A handoff carries the worker's folder, where the map's guard checks run (#563).
    const sent = fenced ? this.epoch : undefined
    const frame = {
      ...req,
      req: n,
      ...(sent !== undefined ? { epoch: sent } : {}),
      ...(req.type === 'handoff' ? { cwd: process.cwd() } : {}),
    } as ChannelFrame
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(n)
        reject(new Error('the ttyl app did not answer; it may not be running'))
      }, timeoutMs)
      // A finished claim (complete, or a handoff that doesn't keep it) is over: its epoch must not fence the next call (#906).
      const ends = sent !== undefined && (req.type === 'complete' || (req.type === 'handoff' && !req.keep))
      const done = (r: Reply) => {
        if (ends && this.epoch === sent) this.epoch = undefined
        resolve(r)
      }
      this.pending.set(n, { resolve: done, reject, timer })
      this.send(frame)
    })
  }

  /** Sends a frame with no ack, queueing it while disconnected. */
  send(frame: ChannelFrame): void {
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame))
    } else {
      this.outbox.push(frame)
    }
  }

  private log(msg: string): void {
    this.handlers.log?.(msg)
  }

  private connect(): void {
    if (this.closed) return
    let env: ChannelEnv
    try {
      env = this.loadEnv()
    } catch (e) {
      this.log(`can't read the env file: ${(e as Error).message}`)
      this.retry()
      return
    }
    const ws = new WebSocket(env.hubUrl)
    this.ws = ws
    ws.onopen = () => {
      // The ttyld that started this worker. After a restart the env file
      // leads to the next one, which starts its own and refuses this one.
      const daemon = Number(process.env.TTYL_DAEMON_PID)
      const hello: ChannelFrame = {
        type: 'hello',
        mate_id: env.mateId,
        secret: env.secret,
        version: PROTOCOL_VERSION,
        ...(Number.isInteger(daemon) && daemon > 0 ? { daemon_pid: daemon } : {}),
      }
      ws.send(JSON.stringify(hello))
    }
    ws.onmessage = (ev) => {
      let frame: DaemonFrame
      try {
        frame = JSON.parse(String(ev.data))
      } catch {
        return
      }
      this.handle(frame, env.mateId)
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ready = false
      this.ws = null
      this.retry()
    }
    ws.onerror = () => {
      // onclose follows and schedules the retry.
    }
  }

  private retry(): void {
    if (this.closed) return
    const wait = this.backoff
    this.backoff = Math.min(this.backoff * 2, 5_000)
    setTimeout(() => this.connect(), wait)
  }

  private handle(frame: DaemonFrame, mateId: string): void {
    switch (frame.type) {
      case 'welcome': {
        if (frame.mate_id !== mateId) {
          this.log('hub welcomed a different mate; disconnecting')
          this.ws?.close()
          return
        }
        this.catalogGeneration = frame.model_generation
        this.ready = true
        this.backoff = 250
        this.log('connected to ttyld')
        const queued = this.outbox
        this.outbox = []
        for (const f of queued) this.send(f)
        return
      }
      case 'ack': {
        const p = this.pending.get(frame.req)
        if (!p) return
        this.pending.delete(frame.req)
        clearTimeout(p.timer)
        if (frame.ok) p.resolve({ artifact: frame.artifact })
        else {
          if (frame.error?.includes('your claim is lost')) this.lost = true
          p.reject(new Error(frame.error ?? 'refused'))
        }
        return
      }
      case 'answer': {
        const p = this.pending.get(frame.req)
        if (!p) return
        this.pending.delete(frame.req)
        clearTimeout(p.timer)
        p.resolve({ text: frame.text })
        return
      }
      case 'preview': {
        const p = this.pending.get(frame.req)
        if (!p) return
        this.pending.delete(frame.req)
        clearTimeout(p.timer)
        p.resolve({ preview: frame.answer })
        return
      }
      case 'browser': {
        const p = this.pending.get(frame.req)
        if (!p) return
        this.pending.delete(frame.req)
        clearTimeout(p.timer)
        p.resolve({ browser: { text: frame.text, ...(frame.png_b64 ? { png_b64: frame.png_b64 } : {}) } })
        return
      }
      case 'call': {
        const p = this.pending.get(frame.req)
        if (!p) return
        this.pending.delete(frame.req)
        clearTimeout(p.timer)
        p.resolve({ call: { text: frame.text, ...(frame.jpegs?.length ? { jpegs: frame.jpegs } : {}) } })
        return
      }
      case 'event':
        if (!this.ready) return
        if (frame.meta.epoch !== undefined) {
          const e = Number(frame.meta.epoch)
          if (Number.isFinite(e)) {
            this.epoch = e
            this.lost = false
          }
        }
        this.handlers.onEvent(frame.content, frame.meta, frame.attachments)
        return
      case 'claim':
        // The claim held now, sent on connect: adopt it (#910).
        if (Number.isFinite(frame.epoch)) {
          this.epoch = frame.epoch
          this.lost = false
        }
        return
      case 'claim_lost':
        // A newer claim's event already arrived: this one is old news.
        if (frame.epoch === undefined || this.epoch === undefined || frame.epoch >= this.epoch) this.lost = true
        return
      case 'permission_verdict':
        if (!this.ready) return
        this.handlers.onVerdict(frame.request_id, frame.behavior)
        return
      case 'settings':
      case 'stop':
      case 'unqueue':
      case 'send_now':
      case 'steer':
      case 'stop_subagent':
      case 'compact':
        if (!this.ready) return
        this.handlers.onControl?.(frame)
        return
    }
  }
}
