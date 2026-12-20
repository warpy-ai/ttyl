// The keys sheet (docs/DESKTOP-DESIGN-PLAN.md, H9; canvas frame H12): ? in
// the Project home opens it, Esc closes it. Its rows and caps come from
// keySheet() in lib/keys.ts, the one key table.

import { useEffect, useRef } from 'react'
import { keyCaps, keySheet, matches } from '../lib/keys.ts'
import { t } from '../lib/i18n/index.ts'

function Caps({ caps }: { caps: string[] }) {
  return (
    <span className="keys-caps">
      {caps.map((c) => (
        <kbd key={c} className="keys-cap">
          {c}
        </kbd>
      ))}
    </span>
  )
}

export function KeysSheet({ close }: { close(): void }) {
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => dialog.current?.focus(), [])
  const sheet = keySheet()
  return (
    <div className="keys-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="keys-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t('Keys')}
        tabIndex={-1}
        ref={dialog}
        onKeyDown={(e) => {
          if (!matches(e.nativeEvent, 'keys-close')) return
          e.preventDefault()
          e.stopPropagation()
          close()
        }}
      >
        <p className="keys-head">
          <b>{t('Keys')}</b>
          <span className="dim">{sheet.note}</span>
          <Caps caps={keyCaps('keys-close', 1)} />
        </p>
        <div className="keys-grid">
          {sheet.groups.map((g) => (
            <section key={g.title} aria-label={g.title}>
              <h3 className="t-label keys-group">{g.title}</h3>
              <ol>
                {g.rows.map((r) => (
                  <li key={r.id}>
                    <Caps caps={keyCaps(r.id, r.caps)} />
                    <span className="keys-text">
                      {r.text}
                      {r.note && <span className="dim"> · {r.note}</span>}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          <div className="keys-moved">
            <b>{t('What moved')}</b>
            {sheet.moved.map((m) => (
              <span key={m}>{m}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
