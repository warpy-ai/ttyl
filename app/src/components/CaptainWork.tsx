// The Captain's work strip: a line under its header that says, in the owner's
// words, who is doing what, what has finished today, and what is waiting on
// them. Every number comes from `GET /v1/crew/debug` (lib/captainWork.ts), so
// it moves when the crew moves, not when the Captain says something.
//
// Shut, it is one phrase ("3 working · 5 waiting · 2 need you") with the
// working dot a running mate's status uses, amber while anything waits on the
// owner. Open, it lists each line, the rows that need the owner first and the
// oldest claim next — clicking one opens the mate holding it. It starts shut,
// so the chat keeps the panel, and remembers whichever the owner leaves it on:
// a busy crew's full list is most of a 452px panel, and the headline already
// carries the signal.

import { useEffect, useState } from 'react'
import { captainWork, finishedLine, workDetail, workHeadline, type AttentionRow, type CaptainWork as Work } from '../lib/captainWork.ts'
import type { CrewBoard } from '../lib/crew.ts'
import { t, tn } from '../lib/i18n/index.ts'
import type { ApprovalView, MateView, MergeView } from '../lib/types.ts'

// Whether the owner left the strip open, kept the way the panel's width is.
const OPEN_KEY = 'ttyl.captain-work-open'
const loadOpen = () => {
  try {
    return localStorage.getItem(OPEN_KEY) === '1'
  } catch {
    return false
  }
}
const saveOpen = (open: boolean) => {
  try {
    localStorage.setItem(OPEN_KEY, open ? '1' : '0')
  } catch {}
}

const KIND_WORD: Record<AttentionRow['kind'], () => string> = {
  blocked: () => t('Blocked'),
  ask: () => t('Asks'),
  merge: () => t('Merge'),
  problem: () => t('Problem'),
  held: () => t('Held'),
}

export function CaptainWork({ board, mates, approvals, merges, onOpen }: {
  board: CrewBoard | null
  mates: MateView[]
  approvals?: ApprovalView[]
  merges?: MergeView[]
  /** Opens the mate a row is about, as the rest of the panel does. */
  onOpen?(id: string): void
}) {
  const work: Work = captainWork({ board, mates, approvals, merges })
  const needs = work.attention.length
  const [open, setOpen] = useState(loadOpen)
  const toggle = () => {
    setOpen(!open)
    saveOpen(!open)
  }
  // The claims' ages tick while anything is running.
  const [now, setNow] = useState(Date.now)
  const running = work.working.length > 0
  useEffect(() => {
    if (!running) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [running])

  if (!work.any) return null
  const finished = finishedLine(work.finished)
  const tone = needs > 0 ? 'needs' : running ? 'working' : 'idle'
  return (
    <div className={`captain-work ${tone}${open ? ' open' : ''}`}>
      <button
        type="button"
        className="captain-work-head"
        aria-expanded={open}
        title={finished ? `${t('What the crew is doing now, from the crew board')} \u00b7 ${finished}` : t('What the crew is doing now, from the crew board')}
        onClick={toggle}
      >
        <span className={`captain-work-dot ${tone}`} aria-hidden />
        <span className="captain-work-sum" role="status">{workHeadline(work)}</span>
        <svg className="captain-work-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="captain-work-body">
          {work.attention.length > 0 && (
            <section className="captain-work-group needs">
              <h4>{t('Needs you')}</h4>
              <ul>
                {work.attention.map((row) => (
                  <li key={row.key}>
                    <span className="captain-work-tag">{KIND_WORD[row.kind]()}</span>
                    {row.run && <span className="captain-work-run mono dim">{row.run}</span>}
                    {row.mate_id && onOpen ? (
                      <button type="button" className="captain-work-who ref-link" onClick={() => onOpen(row.mate_id!)}>{row.who}</button>
                    ) : row.who ? (
                      <span className="captain-work-who">{row.who}</span>
                    ) : null}
                    <span className="captain-work-what">{row.what}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {work.working.length > 0 && (
            <section className="captain-work-group">
              <h4>{tn(work.working.length, '{n} mate is working', '{n} mates are working')}</h4>
              <ul>
                {work.working.map((row) => (
                  <li key={row.key} title={t('In {stage}', { stage: row.stage })}>
                    {row.mate_id && onOpen ? (
                      <button type="button" className="captain-work-who ref-link" onClick={() => onOpen(row.mate_id!)}>{row.who}</button>
                    ) : (
                      <span className="captain-work-who">{row.who}</span>
                    )}
                    <span className="captain-work-what">{workDetail(row, now)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {work.queued.length > 0 && (
            <section className="captain-work-group">
              <h4>{tn(work.queued.length, '{n} run is waiting for a free mate', '{n} runs are waiting for a free mate')}</h4>
              <ul>
                {work.queued.map((row) => (
                  <li key={row.key} title={t('In {stage}', { stage: row.stage })}>
                    {row.run && <span className="captain-work-run mono dim">{row.run}</span>}
                    <span className="captain-work-what">{row.task}</span>
                    {row.rework && <span className="captain-work-tag back">{t('sent back')}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {finished && (
            <section className="captain-work-group">
              <h4>{t('Finished today')}</h4>
              <p className="dim">{finished}</p>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
