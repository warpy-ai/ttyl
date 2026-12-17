// One step of an opened group (components/TurnSteps.tsx): its title, then
// how it failed when it did. A step that carries its command or what it
// printed opens like a terminal: the whole command after a `$`, then the
// output, each with a copy button, and "Running…" until it prints.
//
// The command and its output come from the session and are untrusted: they
// render as text, never as markup.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { SubagentEntry } from '../lib/types.ts'
import { kindOf, title } from '../lib/steps.ts'
import { editOf, useStepEdits } from '../lib/stepEdit.ts'
import { EditCard, editTotals } from './EditCard.tsx'
import { t } from '../lib/i18n/index.ts'

/** How a step ended badly: its exit code, else that it failed. */
function failure(e: SubagentEntry): string | null {
  if (e.exit_code) return t('Exited with code {code}', { code: e.exit_code })
  return e.status === 'failed' ? t('Failed') : null
}

function CopyButton({ text, label, onCopy }: { text: string; label: string; onCopy?: (text: string) => Promise<void> }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const shown = copied ? t('Copied') : label
  return (
    <button
      type="button"
      className="turn-cmd-copy"
      aria-label={shown}
      title={shown}
      onClick={() => {
        // "Copied" only once the clipboard took it; in Tauri, bridge.copyText uses pbcopy.
        const write = onCopy ? onCopy(text) : navigator.clipboard?.writeText(text)
        write
          ?.then(() => {
            setCopied(true)
            window.clearTimeout(timer.current)
            timer.current = window.setTimeout(() => setCopied(false), 1600)
          })
          .catch(() => {})
      }}
    >
      {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
    </button>
  )
}

/** What the command printed, kept scrolled to its end while you haven't scrolled up. */
function Output({ text }: { text: string }) {
  const ref = useRef<HTMLPreElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [text])
  return (
    <pre
      ref={ref}
      className="turn-cmd-text"
      tabIndex={0}
      onScroll={(ev) => {
        const el = ev.currentTarget
        atEnd.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 4
      }}
    >
      {text}
    </pre>
  )
}

/** An edit step: its title, and under it the change as a small diff, open while it is still being written. */
function EditStep({ e, live }: { e: SubagentEntry; live?: boolean }) {
  const streams = useStepEdits().live
  const edit = editOf(e.edit, e.id ? streams[e.id] : undefined)
  const writing = !!live && e.status === 'running' && !e.edit
  const [open, setOpen] = useState<boolean | null>(null)
  const failed = failure(e)
  const line = (
    <>
      <span className="turn-row-title">{title(e)}</span>
      {edit && <EditStat edit={edit} />}
      {failed && <span className="turn-row-failed">· {failed}</span>}
    </>
  )
  if (!edit)
    return (
      <div className="turn-row" title={e.text}>
        {line}
      </div>
    )
  const shown = open ?? writing
  return (
    <div className="turn-cmd">
      <button type="button" className={`turn-row-toggle${shown ? ' open' : ''}`} aria-expanded={shown} title={e.text} onClick={() => setOpen(!shown)}>
        {line}
        <svg className="chev" width="8" height="8" viewBox="0 0 8 8" aria-hidden>
          <path d="M2.5 1.5 5.5 4l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {shown && <EditCard edit={edit} streaming={writing} />}
    </div>
  )
}

function EditStat({ edit }: { edit: NonNullable<SubagentEntry['edit']> }) {
  const { add, del } = editTotals(edit)
  return (
    <span className="turn-row-stat mono">
      {add > 0 && <span className="add">+{add}</span>} {del > 0 && <span className="del">−{del}</span>}
    </span>
  )
}

export function StepRow({ e, live, onCopy }: { e: SubagentEntry; live?: boolean; onCopy?: (text: string) => Promise<void> }) {
  if (e.kind === 'tool' && (e.edit || kindOf(e) === 'edit')) return <EditStep e={e} live={live} />
  return <CommandRow e={e} live={live} onCopy={onCopy} />
}

function CommandRow({ e, live, onCopy }: { e: SubagentEntry; live?: boolean; onCopy?: (text: string) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const failed = failure(e)
  const running = !!live && e.status === 'running'
  const line = (
    <>
      <span className="turn-row-title">{title(e)}</span>
      {failed && <span className="turn-row-failed">· {failed}</span>}
    </>
  )
  // `input` also carries an edit step's exact path (for session touches), which
  // isn't a command to show after a "$": only a run step's input counts here.
  const isCommand = e.kind === 'tool' && (!!e.output || kindOf(e) === 'run')
  if (!isCommand)
    return (
      <div className={`turn-row${e.kind === 'error' ? ' error' : ''}`} title={e.text}>
        {line}
      </div>
    )
  const cmd = e.input ?? (kindOf(e) === 'run' ? title(e) : undefined)
  return (
    <div className="turn-cmd">
      <button type="button" className={`turn-row-toggle${open ? ' open' : ''}`} aria-expanded={open} title={e.text} onClick={() => setOpen(!open)}>
        {line}
        <svg className="chev" width="8" height="8" viewBox="0 0 8 8" aria-hidden>
          <path d="M2.5 1.5 5.5 4l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="turn-cmd-body">
          {cmd && (
            <div className="turn-cmd-part">
              <span className="turn-cmd-prompt" aria-hidden>
                $
              </span>
              <pre className="turn-cmd-text">{cmd}</pre>
              <CopyButton text={cmd} label={t('Copy command')} onCopy={onCopy} />
            </div>
          )}
          {e.output ? (
            <div className="turn-cmd-part out">
              <Output text={e.output} />
              <CopyButton text={e.output} label={t('Copy output')} onCopy={onCopy} />
            </div>
          ) : (
            running && <div className="turn-cmd-part running">{t('Running…')}</div>
          )}
        </div>
      )}
    </div>
  )
}
