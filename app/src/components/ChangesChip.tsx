// "3 files +40 −12" under a finished turn that changed files (#840): the
// way into its Changes tab, which only opens when you ask for it.

import { totalsLine } from '../lib/changes.ts'
import { useStepEdits } from '../lib/stepEdit.ts'
import { t } from '../lib/i18n/index.ts'

export function ChangesChip({ turn }: { turn: string }) {
  const { changes, openChanges } = useStepEdits()
  const c = changes[turn]
  if (!c) return null
  return (
    <button type="button" className="changes-chip" title={t('What this turn changed')} onClick={() => openChanges(turn)}>
      <span>{t('Changes')}</span>
      <span className="mono dim">{totalsLine(c.files, c.additions, c.deletions)}</span>
    </button>
  )
}
