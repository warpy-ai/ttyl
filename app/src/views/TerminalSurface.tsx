// The side panel's Terminal surface (#1086): one tab, one shell, with the
// term's working directory and the screen's size on a foot row.
//
// The term itself is opened by views/Box.tsx, which owns the mate's terms
// and binds each one to a tab (lib/term-tabs.ts); this view draws the one
// its tab holds. It stays mounted while another tab is in front, so the
// shell's screen, scrollback and cursor keep (views/TerminalView.tsx).

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { TermView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { TerminalView } from './TerminalView.tsx'

interface Props {
  bridge: Bridge
  /** The term this tab holds, until ttyld has opened it. */
  term: TermView | null
  /** Its tab is the one in front. */
  visible: boolean
  /** Take the keyboard once it shows. */
  focus: boolean
}

/** The program on the foot row: `zsh`, `nvim`, the command a Run tab runs. */
export function programName(term: TermView): string {
  const argv = term.command
  const first = argv[0]?.split('/').pop() ?? ''
  // A command the owner's shell runs (`zsh -lc "bun run dev"`) reads as itself.
  const run = argv.length > 2 && /^-{0,2}[a-z]*c$/.test(argv[1] ?? '') ? argv[argv.length - 1] : null
  return (run ?? first).trim() || term.title
}

export function TerminalSurface({ bridge, term, visible, focus }: Props) {
  const [size, setSize] = useState<{ cols: number; rows: number } | null>(null)
  return (
    <div className="tsurf">
      {term ? (
        <TerminalView bridge={bridge} term={term} visible={visible} focus={focus} onSize={(cols, rows) => setSize({ cols, rows })} />
      ) : (
        <div className="tsurf-wait dim">{t('Starting a shell…')}</div>
      )}
      <div className="tsurf-foot">
        <span className="tsurf-cwd mono">{term?.cwd ?? ''}</span>
        <span className="dim mono">{term ? [programName(term), size && `${size.cols}×${size.rows}`].filter(Boolean).join(' · ') : ''}</span>
      </div>
    </div>
  )
}
