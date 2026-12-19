// The first screen: the promise and Download on the left, a live ttyl window
// on the right, on the dithered field of the iPhone's Full moon splash. The
// moon plays once on load and opens into the window; under Reduce Motion the
// window and the settled field are simply there.

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AGENTS } from '@/components/agents.tsx'
import { Mark } from '@/components/brand.tsx'
import { DOWNLOAD } from '@/components/chrome.tsx'
import { href, t, tx } from '@/i18n.ts'
import { Ai, ICONS, useOnScreen } from './kit.tsx'
import { REDUCED, useLook } from './look.ts'
import { END, FINAL, SPEED, frame, palette, type Stage } from './moon.ts'
import { Window } from './window.tsx'

export function Hero() {
  const id = useId().replace(/[^\w-]/g, '')
  const hero = useRef<HTMLElement>(null)
  const vis = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLCanvasElement>(null)
  const fx = useRef<HTMLCanvasElement>(null)
  const mark = useRef<SVGSVGElement>(null)
  const shade = useRef<SVGCircleElement>(null)
  const orb = useRef<SVGCircleElement>(null)
  const win = useRef<HTMLDivElement>(null)
  const look = useLook()
  const live = useOnScreen(hero)
  const [streaming, setStreaming] = useState(REDUCED)
  const moonT = useRef(REDUCED ? FINAL : 0)
  const pal = useRef<ReturnType<typeof palette> | null>(null)

  const draw = () => {
    const stage = { vis: vis.current, field: field.current, fx: fx.current, mark: mark.current, shade: shade.current, orb: orb.current, win: win.current }
    if (Object.values(stage).every(Boolean) && pal.current) frame(stage as Stage, pal.current, moonT.current)
  }

  // A new theme or scheme recolours the field.
  useLayoutEffect(() => {
    pal.current = palette(look.scheme === 'dark')
    draw()
  }, [look])

  useEffect(() => {
    const ro = new ResizeObserver(draw)
    ro.observe(vis.current!)
    if (REDUCED) return () => ro.disconnect()
    let raf = 0
    let stopped = false
    document.fonts.ready.then(() => {
      if (stopped) return
      const t0 = performance.now() + 250
      const tick = (now: number) => {
        const t = Math.max(0, (now - t0) / 1000 / SPEED)
        moonT.current = Math.min(t, FINAL)
        draw()
        if (t >= END) setStreaming(true)
        if (t < FINAL) raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    })
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return (
    <section className="hero" ref={hero}>
      <div className="sec copy">
        <Mark size={60} className="icon" />
        <h1>
          {t('Hand it off.')}
          <br />
          <span>{t('Hear back later.')}</span>
        </h1>
        <p className="lede">
          {tx('ttyl puts your coding agents side by side in one window on your desktop. {agents} run as mates on your own subscriptions, and a mate that needs you outlines its tab in amber.', {
            agents: <b>{t('Claude Code, Codex, Gemini CLI, Cursor and six more')}</b>,
          })}
        </p>
        <p className="lede">
          {t('A crew, not a cockpit: a crew map shows each run moving between mates, and the router picks who hears a message you did not address.')}
        </p>
        <div className="ctas">
          <a className="btn-a" href={href(DOWNLOAD)}>
            {ICONS.download}
            {t('Download ttyl')}
          </a>
          <a className="btn-b" href={href('/docs/')}>
            {t('Read the docs')}
          </a>
        </div>
        <p className="meta">{t('Beta · Apple silicon and Intel · Apache 2.0')}</p>
        <div className="agentrow">
          {AGENTS.map((a) => (
            <Ai key={a.id} id={a.id} />
          ))}
        </div>
      </div>
      <div className="vis" ref={vis}>
        <canvas ref={field} />
        <div className="winwrap" ref={win} style={REDUCED ? undefined : { opacity: 0 }}>
          <Window streaming={streaming} live={live} />
        </div>
        <canvas ref={fx} className="fx" />
        <svg ref={mark} className="moonmark" viewBox="0 0 64 64" aria-hidden style={{ opacity: 0 }}>
          <defs>
            <linearGradient id={`${id}mm`} x1="14" y1="11" x2="53" y2="53" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#fff3d6" />
              <stop offset="1" stopColor="#d9bf86" />
            </linearGradient>
            <radialGradient id={`${id}mo`} cx="39" cy="28.8" r="9.9" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#a9d3ff" />
              <stop offset="1" stopColor="#3f8fe6" />
            </radialGradient>
            <mask id={`${id}mk`} maskUnits="userSpaceOnUse" x="-64" y="-64" width="192" height="192">
              <rect x="-64" y="-64" width="192" height="192" fill="#fff" />
              <circle ref={shade} cx="44.5" cy="27.5" r="18.56" fill="#000" />
            </mask>
          </defs>
          <circle cx="35.77" cy="32" r="21" fill={`url(#${id}mm)`} mask={`url(#${id}mk)`} />
          <circle ref={orb} cx="41" cy="31" r="6.2" fill={`url(#${id}mo)`} />
        </svg>
      </div>
    </section>
  )
}
