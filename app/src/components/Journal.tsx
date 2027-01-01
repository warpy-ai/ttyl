// A mate's journal beside its chat (docs/PROJECTS-PHASE-3.md, 3.4): one
// line per session it wrapped up, newest first. ttyld writes the mate's
// JOURNAL.md from the same sessions, so this reads what the mate reads.

import type { SessionState, SessionView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

/** The side panel tab that shows it. */
export const JOURNAL_TAB = 'journal'

/** The journal's sessions: those wrapped up (with an outcome), newest first. */
export function journalOf(sessions: SessionView[]): SessionView[] {
  return sessions.filter((s) => s.outcome).sort((a, b) => b.updated_at - a.updated_at)
}

function stateLabel(s: SessionState): string {
  switch (s) {
    case 'active':
      return t('now')
    case 'waiting':
      return t('waiting')
    case 'done':
      return t('done')
    case 'archived':
      return t('archived')
    case 'backlog':
      return t('backlog')
  }
}

/** `projectOf` names a session's project when it isn't the mate's own, and `mateOf` its mate, where the list holds several mates'. */
export function JournalTab({ sessions, projectOf, mateOf }: { sessions: SessionView[]; projectOf(s: SessionView): string | null; mateOf?(s: SessionView): string | null }) {
  const rows = journalOf(sessions)
  return (
    <div className="journal" role="list" aria-label={t('Journal')}>
      {!rows.length && <div className="empty">{t('Nothing yet. A session gets its line here when it wraps up: on /clear, before sleep, and on archive.')}</div>}
      {rows.map((s) => {
        const project = projectOf(s)
        const mate = mateOf?.(s)
        return (
          // Plain text: titles come from your messages, outcomes from the mate.
          <div key={s.id} className="journal-row" role="listitem">
            <div className="journal-head">
              <span className="mono dim">{new Date(s.updated_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
              {mate && <span className="journal-mate">{mate}</span>}
              <span className="journal-title">{s.title}</span>
              <span className={`journal-state ${s.state}`}>{stateLabel(s.state)}</span>
            </div>
            <div className="journal-outcome">{s.outcome}</div>
            {project && <div className="dim journal-project">{t('in {project}', { project })}</div>}
          </div>
        )
      })}
    </div>
  )
}

/** The journal tab's glyph: an open book. */
export function JournalGlyph() {
  return (
    <svg className="journal-glyph" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" aria-hidden>
      <path d="M6 3.2C4.8 2.3 3.2 2 1.5 2.2v7.2c1.7-.2 3.3.1 4.5 1 1.2-.9 2.8-1.2 4.5-1V2.2C8.8 2 7.2 2.3 6 3.2Z" />
      <path d="M6 3.2v7.2" />
    </svg>
  )
}
