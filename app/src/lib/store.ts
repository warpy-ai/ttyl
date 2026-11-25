import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from './bridge.ts'
import type { Target } from './routing.ts'
import type { ApprovalView, ClippyView, MergeView, MessageView, StreamEvent } from './types.ts'

export interface DaemonState {
  clippys: ClippyView[]
  approvals: ApprovalView[]
  /** Merge cards: open ones, and those answered in the last day. */
  merges: MergeView[]
  connected: boolean
  /** Clippys that just passed on a group message, for the faint tick. */
  passed: Set<string>
}

/** Live view of every open clippy and pending approval. */
export function useDaemon(bridge: Bridge): DaemonState {
  const [clippys, setClippys] = useState<Map<string, ClippyView>>(new Map())
  const [approvals, setApprovals] = useState<Map<string, ApprovalView>>(new Map())
  const [merges, setMerges] = useState<Map<string, MergeView>>(new Map())
  const [connected, setConnected] = useState(false)
  const [passed, setPassed] = useState<Set<string>>(new Set())

  const reload = useCallback(async () => {
    try {
      const [cs, as] = await Promise.all([
        bridge.api<ClippyView[]>('GET', '/v1/clippys'),
        bridge.api<ApprovalView[]>('GET', '/v1/approvals'),
      ])
      setClippys(new Map(cs.map((c) => [c.id, c])))
      setApprovals(new Map(as.map((a) => [a.id, a])))
      setConnected(true)
      // Older daemons have no merges; that's not a lost connection.
      const ms = await bridge.api<MergeView[]>('GET', '/v1/merges').catch(() => [])
      setMerges(new Map(ms.map((m) => [m.id, m])))
    } catch {
      setConnected(false)
    }
  }, [bridge])

  useEffect(() => {
    reload()
    const offConn = bridge.onConnection((up) => {
      setConnected(up)
      if (up) reload()
    })
    const off = bridge.onEvent((ev: StreamEvent) => {
      switch (ev.type) {
        case 'snapshot':
          setClippys(new Map(ev.clippys.map((c) => [c.id, c])))
          setApprovals(new Map(ev.approvals.map((a) => [a.id, a])))
          break
        case 'clippy':
          setClippys((m) => new Map(m).set(ev.clippy.id, ev.clippy))
          break
        case 'clippy_closed':
          setClippys((m) => {
            const n = new Map(m)
            n.delete(ev.id)
            return n
          })
          break
        case 'approval':
          setApprovals((m) => new Map(m).set(ev.approval.id, ev.approval))
          break
        case 'approval_resolved':
          setApprovals((m) => {
            const n = new Map(m)
            n.delete(ev.id)
            return n
          })
          break
        case 'merge':
          setMerges((m) => new Map(m).set(ev.merge.id, ev.merge))
          break
        case 'passed':
          setPassed((s) => new Set(s).add(ev.clippy_id))
          setTimeout(
            () =>
              setPassed((s) => {
                const n = new Set(s)
                n.delete(ev.clippy_id)
                return n
              }),
            3000,
          )
          break
      }
    })
    return () => {
      off()
      offConn()
    }
  }, [bridge, reload])

  return useMemo(
    () => ({
      clippys: [...clippys.values()].sort((a, b) => a.number - b.number),
      approvals: [...approvals.values()].sort((a, b) => a.created_at - b.created_at),
      merges: [...merges.values()].sort((a, b) => a.created_at - b.created_at),
      connected,
      passed,
    }),
    [clippys, approvals, merges, connected, passed],
  )
}

/** One clippy's conversation, kept current. */
export function useMessages(bridge: Bridge, clippyId: string): MessageView[] {
  const [messages, setMessages] = useState<MessageView[]>([])
  useEffect(() => {
    let live = true
    bridge
      .api<MessageView[]>('GET', `/v1/clippys/${clippyId}/messages?limit=200`)
      .then((ms) => live && setMessages(ms))
      .catch(() => {})
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'message' && ev.message.clippy_id === clippyId) {
        setMessages((ms) => (ms.some((m) => m.id === ev.message.id) ? ms : [...ms, ev.message]))
      }
    })
    return () => {
      live = false
      off()
    }
  }, [bridge, clippyId])
  return messages
}

/** The sticky target, shared by every window. */
export function useTarget(bridge: Bridge): [Target[], (t: Target[]) => void] {
  const [target, setLocal] = useState<Target[]>([])
  const ref = useRef(target)
  ref.current = target
  useEffect(() => bridge.onTarget(setLocal), [bridge])
  const set = useCallback(
    (t: Target[]) => {
      setLocal(t)
      bridge.setTarget(t)
    },
    [bridge],
  )
  return [target, set]
}

export function label(c: Pick<ClippyView, 'number' | 'name'>): string {
  return c.name ? `#${c.number} ${c.name}` : `#${c.number}`
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h`
  return `${Math.round(h / 24)} d`
}
