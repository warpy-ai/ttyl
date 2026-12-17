// An edit step's change as a small inline diff (#840): the rows the call
// removed and added, drawn as the model streams them, then as the step's
// capped `edit`. Quiet: muted until opened; open by itself only while the
// text is still arriving. The strings are the session's: rows are text.

import { useState } from 'react'
import type { StepEdit } from '../lib/types.ts'
import { editRows, editStat } from '../lib/stepEdit.ts'
import { t, tn } from '../lib/i18n/index.ts'

/** Rows shown of one edit before "N more lines"; a card never takes the turn over. */
const MAX_ROWS = 40

export function EditCard({ edit, streaming }: { edit: StepEdit; streaming?: boolean }) {
  const [more, setMore] = useState(false)
  return (
    <div className="edit-card art-diff mono" data-streaming={streaming ? '' : undefined}>
      {edit.edits.map((pair, i) => {
        const all = editRows(pair)
        const rows = more ? all : all.slice(0, MAX_ROWS)
        return (
          <div key={i} className="edit-pair">
            {i > 0 && <div className="pr-hunk">…</div>}
            {rows.map((r, j) => (
              <div key={j} className={`pr-line ${r.t}`}>
                <span className="pr-sign">{r.t === 'add' ? '+' : r.t === 'del' ? '−' : ' '}</span>
                <span className="pr-code">{r.text || ' '}</span>
              </div>
            ))}
            {all.length > rows.length && (
              <button type="button" className="edit-more" onClick={() => setMore(true)}>
                {tn(all.length - rows.length, '1 more line', '{n} more lines')}
              </button>
            )}
          </div>
        )
      })}
      {edit.cut && !streaming && <div className="pr-hunk">{t('Cut to fit; the file has the rest')}</div>}
    </div>
  )
}

/** "+12 −3" of a step's whole change. */
export function editTotals(edit: StepEdit): { add: number; del: number } {
  return edit.edits.reduce(
    (n, p) => {
      const s = editStat(editRows(p, 0))
      return { add: n.add + s.add, del: n.del + s.del }
    },
    { add: 0, del: 0 },
  )
}
