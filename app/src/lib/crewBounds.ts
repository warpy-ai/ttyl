// Crew bounds (docs/CREW-STEERING.md, "Crew bounds in the Captain chat"):
// the range a workspace's Captain may move its mates within. `GET`/`PUT
// /v1/workspaces/{n}/crew/bounds`, `POST .../crew/bounds/undo`, and the
// stream's `crew_bounds` event when they change.

import { useCallback, useEffect, useState } from 'react'
import type { Shell } from './bridge.ts'
import type { Bounds } from './steer.ts'

/** `GET /v1/workspaces/{n}/crew/bounds`. `bounds: null`: none set, the Captain changes no mate. */
export type CrewBounds = { workspace: number; bounds: Bounds | null; can_undo: boolean }

export const boundsPath = (workspace: number) => `/v1/workspaces/${workspace}/crew/bounds`
/** Where a proposed bounds card is answered: `POST` it `{answer: 'set' | 'not_now'}`. */
export const boundsCardPath = (workspace: number, id: string) => `/v1/workspaces/${workspace}/router/bounds/${encodeURIComponent(id)}`
/** Where one Captain change is undone: `POST` it; the line comes back `undone` and the mate pinned. */
export const steerUndoPath = (workspace: number, id: string) => `/v1/workspaces/${workspace}/router/steer/${encodeURIComponent(id)}/undo`

/** A workspace's bounds, kept fresh by the stream; `set` and `undo` answer with the new state. */
export function useCrewBounds(bridge: Shell, workspace: number) {
  const [view, setView] = useState<CrewBounds | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setView(null)
    const load = () =>
      bridge
        .api<CrewBounds>('GET', boundsPath(workspace))
        .then((v) => live && setView(v))
        .catch((e) => live && setError(String((e as Error).message ?? e)))
    void load()
    const off = bridge.onEvent?.((ev) => {
      if (!ev) return
      if (ev.type === 'hello' || (ev.type === 'crew_bounds' && ev.workspace === workspace)) void load()
    })
    return () => {
      live = false
      off?.()
    }
  }, [bridge, workspace])
  const act = useCallback(
    async (call: () => Promise<CrewBounds>) => {
      setError(null)
      try {
        setView(await call())
        return true
      } catch (e) {
        setError(String((e as Error).message ?? e))
        return false
      }
    },
    [],
  )
  return {
    view,
    error,
    set: (bounds: Bounds | null) => act(() => bridge.api<CrewBounds>('PUT', boundsPath(workspace), { bounds })),
    undo: () => act(() => bridge.api<CrewBounds>('POST', `${boundsPath(workspace)}/undo`)),
  }
}
