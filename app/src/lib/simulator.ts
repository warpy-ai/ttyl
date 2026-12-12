// The booted iOS Simulator, shared by every box's side panel: one poll of
// `simctl` every few seconds while any panel listens.

import { useEffect, useState } from 'react'
import type { Bridge, SimDevice } from './bridge.ts'
import type { TurnView } from './types.ts'

const EVERY = 5000

let device: SimDevice | null = null
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<(d: SimDevice | null) => void>()

const same = (a: SimDevice | null, b: SimDevice | null) => a?.udid === b?.udid && a?.name === b?.name

function poll(bridge: Pick<Bridge, 'simulatorState'>) {
  bridge.simulatorState().then(
    (d) => {
      if (same(d, device)) return
      device = d
      for (const l of listeners) l(d)
    },
    () => {},
  )
}

export function useSimulator(bridge: Pick<Bridge, 'simulatorState'>): SimDevice | null {
  const [d, setD] = useState(device)
  useEffect(() => {
    listeners.add(setD)
    if (!timer) {
      poll(bridge)
      timer = setInterval(() => poll(bridge), EVERY)
    }
    return () => {
      listeners.delete(setD)
      if (!listeners.size && timer) (clearInterval(timer), (timer = null))
    }
  }, [bridge])
  return d
}

const SIM_CMD = /\b(simctl|xcodebuild|xcrun)\b/

/** Whether a mate has driven the Simulator: one of its recent steps ran
 * `simctl`, `xcrun` or `xcodebuild`. The booted device is the Mac's, so only
 * a mate that used it gets the Simulator tab. */
export function usesSimulator(turns: TurnView[]): boolean {
  return turns.some((t) => t.entries.some((e) => e.kind === 'tool' && SIM_CMD.test(e.input ?? e.text)))
}
