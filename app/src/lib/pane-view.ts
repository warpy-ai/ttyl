// Which view each box shows (design canvas, Views): the chat, a terminal or
// nvim. The box's switch sets it and the input bar reads it, to say that a
// terminal takes your keys once you click into it.

import { useSyncExternalStore } from 'react'

export type ShownView = 'chat' | 'terminal' | 'nvim'

const shown = new Map<string, ShownView>()
const listeners = new Set<() => void>()

export function setShownView(mateId: string, view: ShownView | null) {
  if ((view ?? 'chat') === (shown.get(mateId) ?? 'chat')) return
  if (view && view !== 'chat') shown.set(mateId, view)
  else shown.delete(mateId)
  for (const l of listeners) l()
}

export function useShownView(mateId: string | null): ShownView {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => (mateId ? (shown.get(mateId) ?? 'chat') : 'chat'),
  )
}
