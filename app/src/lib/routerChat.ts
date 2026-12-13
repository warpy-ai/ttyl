// The workspace's router chat (#578, API #574): `GET /v1/workspaces/{n}/router/chat`
// for the latest lines, `POST` the same path with `{text}` to say something.
// The POST returns once the router has answered (up to ttyld's 45 s
// deadline), so the owner's line shows at once and the answer replaces it.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Shell } from './bridge.ts'

export type RouterChatTask = { id: string; run: string; stage: string; task: string }
export type RouterChatLine = { id: string; role: 'owner' | 'router' | string; text: string; tasks: RouterChatTask[]; created_at: number; kind?: 'text' | 'task' | 'handoff' | 'status' | 'answer' }

/** Until the router panel (R3) draws the typed rows, only the words show: a queued task is already in its reply. */
export const wordsOnly = (lines: RouterChatLine[]): RouterChatLine[] => lines.filter((l) => !l.kind || l.kind === 'text')
export type RouterChat = { workspace: number; messages: RouterChatLine[] }

const path = (workspace: number) => `/v1/workspaces/${workspace}/router/chat`

/** The line the owner just sent, shown until the router's answer replaces the chat. */
export const pendingLine = (text: string, at = Date.now()): RouterChatLine => ({ id: `pending:${at}`, role: 'owner', text, tasks: [], created_at: at })

/** The chat with the owner's unanswered line, if any, after it. */
export function withPending(lines: RouterChatLine[], pending: RouterChatLine | null): RouterChatLine[] {
  return pending ? [...lines, pending] : lines
}

export function useRouterChat(bridge: Shell, workspace: number) {
  const [lines, setLines] = useState<RouterChatLine[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<RouterChatLine | null>(null)
  const ws = useRef(workspace)
  ws.current = workspace
  // Set once a POST has answered: a slower first GET must not overwrite it.
  const answered = useRef(false)

  useEffect(() => {
    let live = true
    setLines(null)
    setError(null)
    setPending(null)
    answered.current = false
    bridge
      .api<RouterChat>('GET', path(workspace))
      .then((c) => live && !answered.current && setLines(wordsOnly(c.messages ?? [])))
      .catch((e) => live && setError(String((e as Error).message ?? e)))
    return () => {
      live = false
    }
  }, [bridge, workspace])

  /** Says `text`; resolves true once the router answered, false if the call failed. */
  const say = useCallback(
    async (text: string): Promise<boolean> => {
      const said = text.trim()
      if (!said) return false
      const n = workspace
      setError(null)
      const mine = pendingLine(said)
      setPending(mine)
      // Only this call's own line is cleared: a later call's stays.
      const clear = () => setPending((p) => (p?.id === mine.id ? null : p))
      try {
        const c = await bridge.api<RouterChat>('POST', path(n), { text: said })
        if (ws.current !== n) return true
        answered.current = true
        setLines(wordsOnly(c.messages ?? []))
        return true
      } catch (e) {
        if (ws.current === n) setError(String((e as Error).message ?? e))
        return false
      } finally {
        clear()
      }
    },
    [bridge, workspace],
  )

  return { lines: lines === null && !pending ? null : withPending(lines ?? [], pending), error, busy: pending !== null, say }
}
