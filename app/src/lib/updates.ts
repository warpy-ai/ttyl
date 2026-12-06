// About's Updates row: what the GitHub releases feed offers, through the
// shell's updater (app/src-tauri/src/updates.rs). A build without the
// updater's public key reports `unsigned` and the row says so.

import { useEffect, useState } from 'react'
import type { Bridge } from './bridge.ts'

export type UpdateCheck =
  | { state: 'unsigned' }
  | { state: 'current'; version: string }
  | { state: 'available'; version: string; notes?: string | null }

export type UpdateRow =
  | { state: 'checking' }
  | { state: 'installing'; version: string }
  | { state: 'failed'; error: string }
  | UpdateCheck

const CHECKED_KEY = 'ttyl.updates.checked'

function checkedAt(): number | null {
  try {
    const n = Number(localStorage.getItem(CHECKED_KEY))
    return n > 0 ? n : null
  } catch {
    return null
  }
}

/** The row's state, when it last asked the feed, and its two actions. */
export function useUpdates(bridge: Bridge) {
  const [row, setRow] = useState<UpdateRow>({ state: 'checking' })
  const [checked, setChecked] = useState<number | null>(checkedAt)
  const check = () => {
    setRow({ state: 'checking' })
    bridge.updateCheck().then(
      (c) => {
        setRow(c)
        if (c.state === 'unsigned') return
        const now = Date.now()
        setChecked(now)
        try {
          localStorage.setItem(CHECKED_KEY, String(now))
        } catch {
          // No storage: the row just doesn't say when.
        }
      },
      (e) => setRow({ state: 'failed', error: String((e as Error).message ?? e) }),
    )
  }
  const install = (version: string) => {
    setRow({ state: 'installing', version })
    // It restarts into the new version; when it returns, there was nothing
    // newer after all, so the row asks the feed again.
    bridge.updateInstall().then(check, (e) => setRow({ state: 'failed', error: String((e as Error).message ?? e) }))
  }
  useEffect(check, [bridge])
  return { row, checked, check, install }
}
