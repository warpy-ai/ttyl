// The crew map editor (C9, #873): a stage at a time as a form, and the file
// it writes beside it with line numbers, the bad line marked. Either side
// edits the same draft; ttyld checks it as it changes and refuses to save a
// broken one. A guard that is one slip from a real check (`ci_pass`) is
// flagged on its field, since ttyld would read it as prose and enforce nothing.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { railModel } from '../lib/agents.ts'
import { END, type CrewBoard } from '../lib/crew.ts'
import {
  SPLITS,
  STUCK_AFTER,
  STUCK_DEFAULT,
  backEdges,
  errorLine,
  guardProblems,
  hasComments,
  mapText,
  move,
  newStage,
  renameStage,
  setStageBounces,
  stageBounces,
  type CrewMapFile,
  type CrewMapStage,
  type GuardProblem,
} from '../lib/crewMap.ts'
import type { MateView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'

const CHECK_MS = 300
const BOUNCES = [1, 2, 3] as const
/** The raw file's line height, in px: the gutter and the marked line follow it. */
const LINE = 20

const splitName = (k: (typeof SPLITS)[number]) => (k === 'subagent' ? t('Subagent') : k === 'helper' ? t('Helper') : t('Another mate'))

export function Problems({ error, warnings }: { error: string | null; warnings: string[] }) {
  return (
    <>
      {error && (
        <p className="crew-map-error" role="alert">
          {error}
        </p>
      )}
      {warnings.map((w) => (
        <p key={w} className="dim crew-empty">
          {w}
        </p>
      ))}
    </>
  )
}

/** A row of choices where one holds: bounces 1/2/3, stuck after 30m/1h/4h/Off. */
function Choice<T extends string | number>({ label, value, options, name, disabled, pick }: { label: string; value: T | null; options: readonly T[]; name: (v: T) => string; disabled?: boolean; pick: (v: T) => void }) {
  return (
    <div className="crew-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o)} type="button" role="radio" aria-checked={value === o} className={value === o ? 'on' : ''} disabled={disabled} onClick={() => pick(o)}>
          {name(o)}
        </button>
      ))}
    </div>
  )
}

/** One labelled row of the form: the label on the left, the field on the right. */
function Row({ label, children, top = false, inline = false }: { label: string; children: ReactNode; top?: boolean; inline?: boolean }) {
  return (
    <div className={`crew-fr${top ? ' top' : ''}`}>
      <span className="crew-fr-label">{label}</span>
      <div className={`crew-fr-field${inline ? ' inline' : ''}`}>{children}</div>
    </div>
  )
}

/** What a role has behind it: how many mates and the model the first runs. */
function roleLine(role: string, board: CrewBoard | null, mates: Map<string, MateView>): string {
  const ids = [...new Set((board?.stages ?? []).filter((s) => s.role === role).flatMap((s) => s.mates.map((m) => m.mate_id)))]
  if (ids.length === 0) return t('no mate yet')
  const model = railModel(mates.get(ids[0]!) ?? {})?.name
  return [tn(ids.length, '{n} mate', '{n} mates'), model].filter(Boolean).join(' · ')
}

/** The role field: the role with its mates and model, over a native picker. */
function RolePick({ s, roles, board, mates, set }: { s: CrewMapStage; roles: string[]; board: CrewBoard | null; mates: Map<string, MateView>; set: (role: string) => void }) {
  const list = roles.includes(s.role) || !s.role ? roles : [s.role, ...roles]
  return (
    <label className="crew-role">
      <i className="crew-role-badge" aria-hidden>
        {s.role.slice(0, 1)}
      </i>
      <b>{s.role}</b>
      <span className="dim">{roleLine(s.role, board, mates)}</span>
      <select aria-label={t('Role')} value={s.role} onChange={(e) => set(e.target.value)}>
        {list.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="m6 9 6 6 6-6" />
      </svg>
    </label>
  )
}

/** One stage at a time: its labelled fields, numbered rules, split rules, bounces and stuck-after. */
function StageForm({
  s,
  i,
  stages,
  roles,
  board,
  mates,
  problems,
  stuck,
  set,
}: {
  s: CrewMapStage
  i: number
  stages: CrewMapStage[]
  roles: string[]
  board: CrewBoard | null
  mates: Map<string, MateView>
  problems: GuardProblem[]
  stuck: string
  set: (next: CrewMapStage[], stuckAfter?: string) => void
}) {
  const put = (patch: Partial<CrewMapStage>) => set(stages.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const edges = (to: CrewMapStage['to']) => put({ to })
  // A rule sent forward is no rework loop: it drops the bounce limit it had.
  const patchEdge = (k: number, patch: Partial<CrewMapStage['to'][number]>) =>
    edges(s.to.map((x, j) => (j === k ? { ...x, ...patch, ...(patch.stage !== undefined && !stages.slice(0, i + 1).some((y) => y.stage === patch.stage) ? { bounces: undefined } : {}) } : x)))
  const targets = [...stages.filter((x) => x.stage !== s.stage).map((x) => x.stage), END]
  const [drag, setDrag] = useState<number | null>(null)
  // Cards are keyed by index, so after a keyboard move the focus goes to where the rule went.
  const grips = useRef<HTMLDivElement>(null)
  const refocus = useRef<number | null>(null)
  useEffect(() => {
    if (refocus.current === null) return
    grips.current?.querySelectorAll<HTMLElement>('.crew-grip')[refocus.current]?.focus()
    refocus.current = null
  })
  const back = backEdges(stages, i)
  const backTo = back.length > 0 ? s.to[back[0]!]!.stage : null
  return (
    <div className="crew-edit-stage">
      <Row label={t('Name')}>
        <input className="mono" aria-label={t('Stage name')} value={s.stage} onChange={(e) => set(renameStage(stages, i, e.target.value.replace(/[^\p{L}\p{N}_-]/gu, '')))} />
      </Row>
      <Row label={t('Role')}>
        <RolePick s={s} roles={roles} board={board} mates={mates} set={(role) => put({ role })} />
      </Row>
      <Row label={t('Takes in')}>
        <input aria-label={t('Takes in')} value={s.in ?? ''} onChange={(e) => put({ in: e.target.value || null })} />
      </Row>
      <Row label={t('Hands out')}>
        <input aria-label={t('Hands out')} value={s.out ?? ''} onChange={(e) => put({ out: e.target.value || null })} />
      </Row>
      <Row label={t('Next')} top>
        <div ref={grips} style={{ display: 'contents' }}>
        <p className="dim crew-edit-hint">{t('Read top to bottom. The first match wins. Drag to reorder.')}</p>
        {s.to.map((e, k) => {
          const bad = problems.find((p) => p.stage === s.stage && p.edge === k)
          return (
            <div
              key={k}
              className={`crew-edge-card${drag === k ? ' drag' : ''}`}
              draggable
              onDragStart={() => setDrag(k)}
              onDragEnd={() => setDrag(null)}
              onDragOver={(ev) => drag !== null && ev.preventDefault()}
              onDrop={() => {
                if (drag !== null && drag !== k) edges(move(s.to, drag, k - drag))
                setDrag(null)
              }}
            >
              <div className="crew-edge-head">
                <button
                  type="button"
                  className="crew-grip"
                  aria-label={t('Move rule {n}: arrow keys', { n: k + 1 })}
                  onKeyDown={(ev) => {
                    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
                      ev.preventDefault()
                      const by = ev.key === 'ArrowUp' ? -1 : 1
                      refocus.current = Math.max(0, Math.min(s.to.length - 1, k + by))
                      edges(move(s.to, k, by))
                    }
                  }}
                >
                  ⋮⋮
                </button>
                <span className="dim">{k + 1}</span>
                <span className="dim">{t('to')}</span>
                <label className="crew-edge-pill">
                  {e.stage === END ? t('Done') : e.stage}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                  <select aria-label={t('Next stage')} value={e.stage} onChange={(ev) => patchEdge(k, { stage: ev.target.value })}>
                    {(targets.includes(e.stage) ? targets : [e.stage, ...targets]).map((n) => (
                      <option key={n} value={n}>
                        {n === END ? t('Done') : n}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="crew-x" aria-label={t('Remove rule')} disabled={s.to.length === 1} onClick={() => edges(s.to.filter((_, j) => j !== k))}>
                  ×
                </button>
              </div>
              <div className="crew-fr small">
                <span className="crew-fr-label">{t('when')}</span>
                <input aria-label={t('When')} value={e.when ?? ''} onChange={(ev) => patchEdge(k, { when: ev.target.value || null })} />
              </div>
              <div className="crew-fr small">
                <span className="crew-fr-label">{t('guard')}</span>
                <input className={`mono${bad ? ' bad' : ''}`} aria-label={t('Guard')} aria-invalid={!!bad} placeholder={t('none, prose only')} value={e.guard ?? ''} onChange={(ev) => patchEdge(k, { guard: ev.target.value || null })} />
              </div>
              {bad && (
                <p className="crew-guard-error" role="alert">
                  <span aria-hidden>⚠ </span>
                  {t("{word} isn't a guard. Did you mean", { word: bad.word })}{' '}
                  <button type="button" className="link" onClick={() => patchEdge(k, { guard: bad.fix ?? (e.guard ?? '').split(/([\s,]+)/).map((w) => (w === bad.word ? bad.suggest : w)).join('') })}>
                    {bad.suggest}
                  </button>
                  {t('? Guards: pr_open, ci_green, needs_done, or a command. Leave it to keep it as prose.')}
                </p>
              )}
            </div>
          )
        })}
        <button type="button" className="btn" onClick={() => edges([...s.to, { stage: END, when: null, guard: null }])}>
          {t('Add an edge')}
        </button>
        </div>
      </Row>
      <Row label={t('Split')} top>
        {SPLITS.map((k) => (
          <div key={k} className="crew-fr small">
            <span className="crew-fr-label">{k === 'subagent' ? t('subagent') : k === 'helper' ? t('helper') : t('mate')}</span>
            <input aria-label={splitName(k)} value={s.split[k] ?? ''} onChange={(e) => put({ split: { ...s.split, [k]: e.target.value || null } })} />
          </div>
        ))}
      </Row>
      <Row label={t('Bounces')} inline>
        <Choice label={t('Bounces')} value={stageBounces(stages, i)} options={BOUNCES} name={String} disabled={back.length === 0} pick={(n) => set(setStageBounces(stages, i, n === stageBounces(stages, i) ? null : n))} />
        <span className="dim">{backTo ? t('rounds back to {stage}, then the Captain asks you', { stage: backTo === END ? t('Done') : backTo }) : t('No rule sends work back from here.')}</span>
      </Row>
      <Row label={t('Stuck after')} inline>
        <Choice label={t('Stuck after')} value={stuck} options={STUCK_AFTER} name={(v) => (v === 'off' ? t('Off') : v)} pick={(v) => set(stages, v)} />
        <span className="dim">{t('In any stage, then the Captain tells you')}</span>
      </Row>
    </div>
  )
}

/** The raw file with line numbers; the line ttyld names (or a near-miss guard sits on) is marked. */
function RawFile({ text, bad, onChange, focus }: { text: string; bad: number | null; onChange: (v: string) => void; focus: boolean }) {
  const [top, setTop] = useState(0)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (focus) area.current?.focus()
  }, [focus])
  const n = text.split('\n').length
  return (
    <div className="crew-raw" style={{ height: Math.min(n * LINE + 16, 680) }}>
      <div className="crew-raw-lines" aria-hidden style={{ transform: `translateY(${-top}px)` }}>
        {bad && <span className="crew-raw-hl" style={{ top: 8 + (bad - 1) * LINE, height: LINE }} />}
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className={bad === i + 1 ? 'bad' : ''}>
            {bad === i + 1 && <i />}
            {i + 1}
          </div>
        ))}
      </div>
      <textarea ref={area} className="mono" aria-label={t('Crew map file')} spellCheck={false} wrap="off" value={text} onScroll={(e) => setTop(e.currentTarget.scrollTop)} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

/**
 * The editor: a draft checked by ttyld as it changes, saved when valid. The
 * head's controls (what is wrong, Discard, Save) go to `slot` when the page
 * has one beside its title, else above the editor.
 */
export function MapEdit({
  file,
  check,
  save,
  done,
  raw = false,
  card,
  board = null,
  mates = new Map(),
  slot = null,
  onDirty,
}: {
  file: CrewMapFile
  check: (text: string) => Promise<CrewMapFile>
  save: (text: string, card?: string) => Promise<CrewMapFile>
  done: () => void
  /** Opened from "Raw file": the file has the caret. */
  raw?: boolean
  /** The proposal card this draft began as (its Edit): its lines are counted against the proposal, and `file` is the proposal. */
  card?: string
  board?: CrewBoard | null
  mates?: Map<string, MateView>
  slot?: HTMLElement | null
  /** Whether the draft differs from the file, so the page can ask before dropping it. */
  onDirty?: (dirty: boolean) => void
}) {
  const [text, setText] = useState(file.text)
  const [result, setResult] = useState<CrewMapFile>(file)
  // The form's own stages: kept while it edits, so a half-typed field that
  // breaks the map doesn't wipe the form; rebuilt from the file when the file is what changed.
  const [form, setForm] = useState<CrewMapStage[] | null>(file.error ? null : file.stages)
  const [sel, setSel] = useState(0)
  const [showRaw, setShowRaw] = useState(true)
  const [stuck, setStuck] = useState(file.stuck_after || STUCK_DEFAULT)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const seq = useRef(0)
  // The last edit was typed in the file, so a good check rebuilds the form from it.
  const fromRaw = useRef(false)
  // The file is ahead of the form (typed, not yet read back): the form waits, or a form edit would rewrite the file from old stages.
  const [ahead, setAhead] = useState(false)

  useEffect(() => {
    const mine = ++seq.current
    if (text === result.text) {
      setChecking(false)
      if (fromRaw.current && !result.error) {
        fromRaw.current = false
        setAhead(false)
        setForm(result.stages)
        setStuck(result.stuck_after || STUCK_DEFAULT)
      }
      return
    }
    setChecking(true)
    const timer = setTimeout(() => {
      check(text).then(
        (r) => {
          if (mine !== seq.current) return
          setResult(r)
          setChecking(false)
          if (fromRaw.current && !r.error) {
            fromRaw.current = false
            setAhead(false)
            setForm(r.stages)
            setStuck(r.stuck_after || STUCK_DEFAULT)
          }
        },
        () => {
          if (mine !== seq.current) return
          setResult({ ...result, text, stages: [], warnings: [], error: t("Can't reach ttyld.") })
          setChecking(false)
        },
      )
    }, CHECK_MS)
    return () => clearTimeout(timer)
  }, [text]) // result is read for its text only; checks key off text

  const fromForm = (stages: CrewMapStage[], stuckAfter: string = stuck) => {
    fromRaw.current = false
    setAhead(false)
    setForm(stages)
    setStuck(stuckAfter)
    setText(mapText(stages, stuckAfter))
    setSaveError(null)
  }
  const stages = form ?? []
  const at = Math.min(sel, Math.max(0, stages.length - 1))
  const lint = guardProblems(form ?? result.stages, text)
  const changed = text !== file.text || !!card
  // A guard that looks like a typo is a warning: ttyld reads it as prose and saves it, and it may be meant.
  const problems = result.error ? 1 : 0
  const dirty = text !== file.text
  useEffect(() => {
    onDirty?.(dirty)
    return () => onDirty?.(false)
  }, [dirty])
  const canSave = changed && !checking && !saving && problems === 0
  const onSave = async () => {
    setSaving(true)
    setSaveError(null)
    try {
      await save(text, card)
      done()
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  const head = (
    <div className="crew-edit-actions">
      {problems > 0 ? (
        <span className="crew-edit-problems" role="status">
          {tn(problems, '{n} problem to fix before saving', '{n} problems to fix before saving')}
        </span>
      ) : lint.length > 0 ? (
        <span className="crew-edit-warn" role="status">
          {tn(lint.length, '{n} guard reads as prose', '{n} guards read as prose')}
        </span>
      ) : (
        <span className="dim">{checking ? t('Checking…') : changed ? t('Looks good.') : ''}</span>
      )}
      <button type="button" className="btn" onClick={done}>
        {t('Discard')}
      </button>
      <button type="button" className="btn pri" disabled={!canSave} onClick={onSave}>
        {saving ? t('Saving…') : t('Save')}
      </button>
    </div>
  )
  return (
    <div className="crew-map-edit crew-edit">
      {slot ? createPortal(head, slot) : head}
      <div className={`crew-edit-grid${showRaw ? '' : ' one'}`}>
        <section className="set-card crew-edit-form" aria-label={t('Edit as a form')}>
          {(hasComments(file.text) || hasComments(text)) && <p className="dim crew-empty">{t('Saving from the form drops the comments in the file.')}</p>}
          {form ? (
            <>
              <div className="crew-edit-tabs" role="tablist" aria-label={t('Stages')}>
                <span className="crew-edit-cap">{t('Stages')}</span>
                {stages.map((s, i) => (
                  <button key={i} type="button" role="tab" aria-selected={i === at} className={i === at ? 'on' : ''} onClick={() => setSel(i)}>
                    {s.stage || '…'}
                  </button>
                ))}
                <button
                  type="button"
                  className="crew-edit-add"
                  disabled={ahead}
                  onClick={() => {
                    fromForm([...stages, newStage(stages, file.roles.includes('eng') ? 'eng' : (file.roles[0] ?? ''))])
                    setSel(stages.length)
                  }}
                >
                  + {t('Stage')}
                </button>
              </div>
              {ahead && <p className="dim crew-empty">{t('The form waits while the file is checked.')}</p>}
              {stages[at] && (
                <fieldset className="crew-edit-lock" disabled={ahead}>
                <StageForm
                  key={at}
                  s={stages[at]!}
                  i={at}
                  stages={stages}
                  roles={file.roles}
                  board={board}
                  mates={mates}
                  problems={lint}
                  stuck={stuck}
                  set={fromForm}
                />
                </fieldset>
              )}
              {stages.length > 1 && (
                <div className="crew-edit-foot">
                  <button type="button" className="btn" aria-label={t('Remove stage')} disabled={ahead} onClick={() => (fromForm(stages.filter((_, j) => j !== at)), setSel(Math.max(0, at - 1)))}>
                    {t('Remove stage')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="dim crew-empty">{t('Fix the file to edit it as a form.')}</p>
          )}
        </section>
        {showRaw && (
          <section className="set-card crew-edit-raw" aria-label={t('Raw file')}>
            <div className="crew-edit-rawhead">
              <code>crew-map.md</code>
              <span className="dim">· {t('the file mates read')}</span>
              <label className="crew-edit-toggle">
                <input type="checkbox" role="switch" checked aria-label={t('Raw file')} onChange={() => setShowRaw(false)} />
                <span className="sw" aria-hidden />
                {t('Raw file')}
              </label>
            </div>
            <RawFile
              text={text}
              bad={errorLine(result.error) ?? lint.find((p) => p.line)?.line ?? null}
              focus={raw}
              onChange={(v) => {
                fromRaw.current = true
                setAhead(true)
                setText(v)
                setSaveError(null)
              }}
            />
          </section>
        )}
      </div>
      {!showRaw && (
        <button type="button" className="btn crew-edit-showraw" onClick={() => setShowRaw(true)}>
          {t('Raw file')}
        </button>
      )}
      <Problems error={saveError ?? result.error} warnings={result.warnings} />
    </div>
  )
}
