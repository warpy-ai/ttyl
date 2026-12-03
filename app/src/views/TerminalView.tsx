// One session terminal (a shell, a Run tab or nvim), drawn with xterm.js and
// attached to ttyld's terminal through the bridge. It stays mounted while
// its tab is hidden, so switching tabs keeps the screen and scrollback.

import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { Bridge } from '../lib/bridge.ts'
import type { TermView } from '../lib/types.ts'

function css(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function theme() {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches
  return {
    background: css('--solid', dark ? '#221a17' : '#fcfaf8'),
    foreground: css('--text', dark ? '#efe6df' : '#1c1714'),
    cursor: css('--text', dark ? '#efe6df' : '#1c1714'),
    selectionBackground: dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.14)',
    ...(dark
      ? {}
      : {
          // Readable on the light glass: xterm's defaults are for dark backgrounds.
          black: '#17171a',
          red: '#c4313b',
          green: '#1a7f37',
          yellow: '#9a6700',
          blue: '#2f6bd3',
          magenta: '#8250df',
          cyan: '#1b7c83',
          white: '#5b5b66',
          brightBlack: '#8a8a94',
        }),
  }
}

interface Props {
  bridge: Bridge
  term: TermView
  /** Its tab is the one showing. */
  visible: boolean
  /** Take the keyboard when it shows. */
  focus?: boolean
}

export function TerminalView({ bridge, term, visible, focus }: Props) {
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
      scrollback: 5000,
      theme: theme(),
      macOptionIsMeta: true,
    })
    const fit = new FitAddon()
    t.loadAddon(fit)
    t.open(el)
    xterm.current = { t, fit }
    // ⌘ shortcuts belong to the window (⌘1–9, ⌘T…), not the program.
    t.attachCustomKeyEventHandler((e) => !e.metaKey)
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
      clearTimeout(timer)
      timer = setTimeout(() => {
        void bridge.api('POST', `/v1/terms/${term.id}/resize`, { cols: t.cols, rows: t.rows }).catch(() => {})
      }, 80)
    }
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    const recolor = () => (t.options.theme = theme())
    scheme.addEventListener('change', recolor)
    return () => {
      clearTimeout(timer)
      ro.disconnect()
      scheme.removeEventListener('change', recolor)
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
      // by ⌘K as the box took focus, keeps it.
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
