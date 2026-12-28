// Where a box's keys are (design canvas, Views): its chat, or a terminal in
// its side panel. The box's side panel sets it (#1086) and the header's view
// switch and the input bar read it, to say that a terminal has your keys.

import { useSyncExternalStore } from 'react'

export type ShownView = 'chat' | 'terminal'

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
