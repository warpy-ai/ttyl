// One session terminal (a shell, a Run tab or nvim), drawn with xterm.js and
// attached to ttyld's terminal through the bridge. It stays mounted while
// its tab is hidden, so switching tabs keeps the screen and scrollback.

import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { onRepaint, paintedTerminal } from '../lib/appearance.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { TermView } from '../lib/types.ts'
import { toProgram } from '../lib/keys.ts'

function css(name: string, fallback = ''): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

interface Props {
  bridge: Bridge
  term: TermView
  /** Its tab is the one showing. */
  visible: boolean
  /** Take the keyboard when it shows. */
  focus?: boolean
  /** The screen's size, as it changes: the panel's foot row shows it (#1086). */
  onSize?: (cols: number, rows: number) => void
}

export function TerminalView({ bridge, term, visible, focus, onSize }: Props) {
  const sized = useRef(onSize)
  sized.current = onSize
  const host = useRef<HTMLDivElement>(null)
  const xterm = useRef<{ t: Terminal; fit: FitAddon } | null>(null)

  useEffect(() => {
    const el = host.current
    if (!el) return
    const t = new Terminal({
      fontFamily: css('--mono', 'Menlo, monospace'),
      fontSize: 12.5,
      lineHeight: 1.15,
      cursorBlink: true,
      allowProposedApi: true,
      allowTransparency: true,
      scrollback: 5000,
      theme: paintedTerminal(),
      macOptionIsMeta: true,
    })
    const fit = new FitAddon()
    t.loadAddon(fit)
    t.open(el)
    xterm.current = { t, fit }
    // The window's shortcuts (Mod+1–9, Mod+T…) skip the program; off a Mac
    // it keeps the Ctrl keys a terminal needs (lib/keys.ts, `toProgram`).
    t.attachCustomKeyEventHandler(toProgram)
    const typed = t.onData((d) => bridge.termWrite(term.id, d))
    const off = bridge.termAttach(term.id, (bytes) => {
      if (bytes) t.write(bytes)
      else t.write('\r\n\x1b[2m[disconnected]\x1b[0m\r\n')
    })

    let last = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    const resize = () => {
      if (!el.offsetWidth || !el.offsetHeight) return
      try {
        fit.fit()
      } catch {
        return
      }
      const size = `${t.cols}x${t.rows}`
      if (size === last) return
      last = size
      sized.current?.(t.cols, t.rows)
      clearTimeout(timer)
      timer = setTimeout(() => {
        void bridge.api('POST', `/v1/terms/${term.id}/resize`, { cols: t.cols, rows: t.rows }).catch(() => {})
      }, 80)
    }
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    const offRepaint = onRepaint(() => (t.options.theme = paintedTerminal()))
    return () => {
      clearTimeout(timer)
      ro.disconnect()
      offRepaint()
      typed.dispose()
      off()
      t.dispose()
      xterm.current = null
    }
  }, [bridge, term.id])

  useEffect(() => {
    const x = xterm.current
    if (!visible || !x) return
    requestAnimationFrame(() => {
      try {
        x.fit.fit()
      } catch {}
      // The box header's name or role field, or the session switcher, opened
      // by Mod+K as the box took focus, keeps it.
      if (focus && !document.activeElement?.matches('.box-header input, .switcher input')) x.t.focus()
    })
  }, [visible, focus])

  return (
    <div className="term-view" style={{ display: visible ? undefined : 'none' }}>
      <div className="term-host" ref={host} />
      {term.exited != null && (
        <div className="term-exited">
          {term.exited === 0 ? 'Finished' : `Exited with ${term.exited}`}
        </div>
      )}
    </div>
  )
}
