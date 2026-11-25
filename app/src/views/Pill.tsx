// The closed input bar: a small ⌥Space pill just above the macOS Dock.
// Clicking it opens the bar. A dot per mate keeps their statuses in view
// while the bar is away (docs/DESIGN.md, "Pill").

import { useRef } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useHitRegions } from '../lib/hit.ts'
import type { DaemonState } from '../lib/store.ts'

export function Pill({ bridge, state }: { bridge: Bridge; state: DaemonState }) {
  const root = useRef<HTMLDivElement>(null)
  useHitRegions(bridge, root, '.pill')
  const needs = state.mates.filter((c) => c.status === 'ask' || c.status === 'error').length
  return (
    <div className="pill-wrap" ref={root}>
      <button
        className="pill glass"
        title="Open the input bar (⌥Space)"
        aria-label={`Open the input bar, ⌥Space${needs ? `. ${needs} mate${needs > 1 ? 's' : ''} need${needs > 1 ? '' : 's'} you` : ''}`}
        onClick={() => bridge.showBar()}
      >
        <kbd>⌥</kbd>
        <span className="pill-key">space</span>
        {state.mates.length > 0 && (
          <span className="pill-dots" aria-hidden>
            {[...state.mates]
              .sort((a, b) => a.number - b.number)
              .map((c) => (
                <span key={c.id} className={`pill-dot ${c.status}`} />
              ))}
          </span>
        )}
      </button>
    </div>
  )
}
