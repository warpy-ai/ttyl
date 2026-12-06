// What new mates and workspaces start with (GET/PUT /v1/defaults), set on
// Settings → General. The bar reads it to show the model a new mate gets.

import { useSyncExternalStore } from 'react'
import type { Defaults } from './types.ts'

type Ttyld = { api<T>(method: string, path: string, body?: unknown): Promise<T> }

let defaults: Defaults | null = null
const listeners = new Set<() => void>()

function keep(d: Defaults) {
  defaults = d
  for (const l of listeners) l()
}

/** Asks ttyld; when it can't answer, the last answer stays. */
export const loadDefaults = (ttyld: Ttyld): Promise<void> => ttyld.api<Defaults>('GET', '/v1/defaults').then(keep, () => {})

/** Shows `next` at once, and the last saved defaults again if ttyld refuses it. */
export function saveDefaults(ttyld: Ttyld, next: Defaults): Promise<void> {
  const was = defaults
  keep(next)
  return ttyld.api<Defaults>('PUT', '/v1/defaults', next).then(keep, (e) => {
    if (was) keep(was)
    throw e
  })
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** ttyld's defaults, `null` until it answers. */
export const useDefaults = (): Defaults | null => useSyncExternalStore(subscribe, () => defaults)

/** The model a new mate starts on when none is picked: the default agent's own default, or `null` for Claude Code on the profile's model. */
export const defaultModel = (d: Defaults | null): string | null => (d && d.agent !== 'claude' ? d.agent : null)
