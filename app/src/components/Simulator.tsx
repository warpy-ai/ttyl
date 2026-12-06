// The side panel's Simulator tab (design canvas, Views): the booted
// iPhone's screen, refreshed every second while the tab shows, and Home,
// Screenshot and Rotate under it.

import { useEffect, useState } from 'react'
import type { Bridge, SimDevice } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'
import { label } from '../lib/store.ts'
import { rowLine } from '../lib/inbox.ts'
import { t } from '../lib/i18n/index.ts'
import { Tile } from './Tile.tsx'

export const SIM_TAB = 'simulator'

const FRAME_EVERY = 1000

export function Simulator({ bridge, device, branch, mates }: { bridge: Bridge; device: SimDevice; branch?: string; mates: MateView[] }) {
  const [src, setSrc] = useState<string | null>(null)
  // A frame that failed shows until one comes through; a button's error until the next press.
  const [frameError, setFrameError] = useState<string | null>(null)
  const [actError, setActError] = useState<string | null>(null)
  useEffect(() => {
    if (bridge.demo) return
    let live = true
    let url: string | null = null
    let tick: ReturnType<typeof setTimeout> | undefined
    // The next frame waits for this one, so a slow `simctl` never piles up calls.
    const grab = () =>
      bridge
        .simulatorFrame(device.udid)
        .then(
          (bytes) => {
            if (!live) return
            const next = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }))
            if (url) URL.revokeObjectURL(url)
            setSrc((url = next))
            setFrameError(null)
          },
          (e) => live && setFrameError(String((e as Error).message ?? e)),
        )
        .finally(() => {
          if (live) tick = setTimeout(grab, FRAME_EVERY)
        })
    void grab()
    return () => {
      live = false
      clearTimeout(tick)
      if (url) URL.revokeObjectURL(url)
    }
  }, [bridge, device.udid])
  const act = (action: 'home' | 'rotate' | 'screenshot') =>
    void bridge.simulatorAct(device.udid, action).then(
      () => setActError(null),
      (e) => setActError(action === 'screenshot' ? String((e as Error).message ?? e) : t('macOS needs ttyl allowed under Accessibility to press the Simulator’s buttons.')),
    )
  return (
    <div className="sim">
      <p className="sim-line">
        <span className="sim-dot" aria-hidden />
        <span>
          <b>{device.name}</b>
          {branch && (
            <>
              {' · '}
              <span className="mono">{branch}</span>
            </>
          )}
        </span>
      </p>
      <div className="sim-phone">{src ? <img src={src} alt={t('{device} screen', { device: device.name })} /> : bridge.demo ? <DemoScreen mates={mates} /> : null}</div>
      <div className="sim-ctl">
        <button aria-label={t('Home')} title={t('Home')} onClick={() => act('home')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M4 11l8-7 8 7v9H4z" />
          </svg>
        </button>
        <button aria-label={t('Screenshot')} title={t('Screenshot to the Desktop')} onClick={() => act('screenshot')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="3" y="7" width="18" height="13" rx="3" />
            <circle cx="12" cy="13.5" r="3.5" />
            <path d="M9 7l1.5-3h3L15 7" />
          </svg>
        </button>
        <button aria-label={t('Rotate')} title={t('Rotate')} onClick={() => act('rotate')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M20 12a8 8 0 1 1-2.5-5.8M20 4v5h-5" />
          </svg>
        </button>
      </div>
      {(actError ?? frameError) && <p className="sim-error">{actError ?? frameError}</p>}
    </div>
  )
}

/** The browser demo has no simulator: it draws ttyl's iPhone home instead. */
function DemoScreen({ mates }: { mates: MateView[] }) {
  const now = Date.now()
  const d = new Date(now)
  return (
    <div className="sim-demo">
      <div className="sim-demo-bar">
        <span>{`${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`}</span>
        <span className="island" aria-hidden />
        <span className="battery" aria-hidden />
      </div>
      <div className="sim-demo-comb" aria-hidden />
      <b className="sim-demo-title">ttyl</b>
      {mates.slice(0, 3).map((m) => (
        <div key={m.id} className={`sim-demo-row${m.status === 'waiting' && !m.unread ? ' quiet' : ''}`}>
          <Tile mate={m} emoji={false} />
          <span>
            <b>{m.name ?? label(m)}</b>
            <span className="dim">{rowLine(m, now)}</span>
          </span>
        </div>
      ))}
      <span className="sim-demo-home" aria-hidden />
    </div>
  )
}
