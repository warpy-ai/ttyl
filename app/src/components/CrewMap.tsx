// Settings › Workspaces › Crew map (C8, was the Crew tab's Map view, #581): the workspace's crew map as written,
// every stage with its role, what goes in and out, its `to` rules in order
// and its split rules; and an editor for it, as a form or as the raw file.
// ttyld checks each draft as it changes and refuses to save a broken one.
// Each stage carries its live counts (#580): runs being worked, runs queued,
// rework marked, from the same board the Graph polls.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { END, stageCounts, type CrewBoard, type StageCount } from '../lib/crew.ts'
import { SPLITS, STUCK_AFTER, STUCK_DEFAULT, hasComments, mapText, move, newStage, renameStage, useCrewMap, type CrewMapFile, type CrewMapStage } from '../lib/crewMap.ts'
import type { MateView } from '../lib/types.ts'
import { Tile } from './Tile.tsx'
import { t } from '../lib/i18n/index.ts'

const CHECK_MS = 300

const splitName = (k: (typeof SPLITS)[number]) => (k === 'subagent' ? t('Subagent') : k === 'helper' ? t('Helper') : t('Another mate'))

function Problems({ error, warnings }: { error: string | null; warnings: string[] }) {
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

/** The words for a queued run's kind, for its square's tooltip and the legend. */
function kindName(kind: string): string {
  return kind === 'rework' ? t('rework, goes first') : kind === 'needs' ? t('needed by another run') : t('new')
}

/** A stage's live counts (C8): running with a dot, then a square per queued run by kind, or "none". */
function Counts({ c }: { c: StageCount | undefined }) {
  if (!c) return null
  const runs = (ids: string[]) => (ids.length ? ids.join(', ') : undefined)
  return (
    <div className="crew-map-live" aria-live="polite">
      <span className={c.running.length ? 'on' : 'dim'} title={runs(c.running)}>
        {c.running.length ? t('{n} running', { n: c.running.length }) : t('idle')}
      </span>
      <span className="crew-map-squares" aria-label={t('{n} queued', { n: c.queued.length })}>
        {c.kinds.length === 0 && c.running.length > 0 && <span className="dim">{t('none')}</span>}
        {c.kinds.map((q) => (
          <i key={q.run} className={`crew-sq ${q.kind}`} title={`${q.run} · ${kindName(q.kind)}`} />
        ))}
      </span>
    </div>
  )
}

/** A rule's guard as its checks, each in mono: `pr_open, ci_green` → two. */
const guards = (g: string) => g.split(/[\s,]+/).filter(Boolean)

/** The map as written, stage by stage (C8), with live counts when the board has them. */
function MapRead({ stages, board, mates }: { stages: CrewMapStage[]; board: CrewBoard | null; mates: Map<string, MateView> }) {
  const counts = stageCounts(board)
  const who = new Map((board?.stages ?? []).map((s) => [s.stage, s.mates]))
  return (
    <>
      <p className="crew-map-legend dim">
        {(['rework', 'needs', 'new'] as const).map((k) => (
          <span key={k}>
            <i className={`crew-sq ${k}`} /> {kindName(k)}
          </span>
        ))}
      </p>
      <ol className="crew-map-stages">
        {stages.map((s) => (
          <li key={s.stage} className="crew-map-stage">
            <div className="crew-map-head">
              <div>
                <b>{s.stage}</b>
                <div className="dim">{t('role {role}', { role: s.role })}</div>
              </div>
              <span className="crew-map-mates">
                {(who.get(s.stage) ?? []).map((m) => {
                  const mate = mates.get(m.mate_id)
                  return mate ? (
                    <span key={m.mate_id} title={m.label}>
                      <Tile mate={mate} emoji={false} />
                    </span>
                  ) : (
                    <span key={m.mate_id} className="dim">
                      {m.label}
                    </span>
                  )
                })}
              </span>
              <Counts c={counts.get(s.stage)} />
            </div>
            {s.in && <div className="dim">{t('In: {text}', { text: s.in })}</div>}
            {s.out && <div className="dim">{t('Out: {text}', { text: s.out })}</div>}
            <ol className="crew-map-edges">
              {s.to.map((e, i) => (
                <li key={i} className="dim">
                  → {e.stage === END ? t('Done') : e.stage}
                  {e.when && t(', when {text}', { text: e.when })}
                  {e.guard && (
                    <>
                      {' · '}
                      {t('guard')}{' '}
                      {guards(e.guard).map((g) => (
                        <code key={g}>{g}</code>
                      ))}
                    </>
                  )}
                </li>
              ))}
            </ol>
            {SPLITS.filter((k) => s.split[k]).map((k) => (
              <div key={k} className="dim">
                {t('Split to {kind}: {text}', { kind: splitName(k), text: s.split[k]! })}
              </div>
            ))}
          </li>
        ))}
      </ol>
      <p className="dim crew-map-foot">{t('Every mate here reads this map. Edges read top to bottom and the first match wins; a guard is a check ttyld runs before a run may enter.')}</p>
    </>
  )
}

/** One stage's fields in the form. */
function StageForm({
  s,
  i,
  stages,
  roles,
  set,
}: {
  s: CrewMapStage
  i: number
  stages: CrewMapStage[]
  roles: string[]
  set: (next: CrewMapStage[]) => void
}) {
  const put = (patch: Partial<CrewMapStage>) => set(stages.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const edges = (to: CrewMapStage['to']) => put({ to })
  const targets = [...stages.filter((x) => x.stage !== s.stage).map((x) => x.stage), END]
  const roleList = roles.includes(s.role) || !s.role ? roles : [s.role, ...roles]
  return (
    <fieldset className="crew-map-form-stage">
      <legend>{i === 0 ? t('Stage {n}, where runs start', { n: i + 1 }) : t('Stage {n}', { n: i + 1 })}</legend>
      <div className="crew-map-row">
        <input aria-label={t('Stage name')} value={s.stage} onChange={(e) => set(renameStage(stages, i, e.target.value.replace(/[^\p{L}\p{N}_-]/gu, '')))} />
        <select aria-label={t('Role')} value={s.role} onChange={(e) => put({ role: e.target.value })}>
          {roleList.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <button className="btn" aria-label={t('Move up')} disabled={i === 0} onClick={() => set(move(stages, i, -1))}>
          ↑
        </button>
        <button className="btn" aria-label={t('Move down')} disabled={i === stages.length - 1} onClick={() => set(move(stages, i, 1))}>
          ↓
        </button>
        <button className="btn" aria-label={t('Remove stage')} disabled={stages.length === 1} onClick={() => set(stages.filter((_, j) => j !== i))}>
          ×
        </button>
      </div>
      <input aria-label={t('In')} placeholder={t('What comes in')} value={s.in ?? ''} onChange={(e) => put({ in: e.target.value || null })} />
      <input aria-label={t('Out')} placeholder={t('What goes out')} value={s.out ?? ''} onChange={(e) => put({ out: e.target.value || null })} />
      <div className="dim crew-map-label">{t('Next, the first rule that holds wins')}</div>
      {s.to.map((e, k) => (
        <div key={k} className="crew-map-edge">
          <div className="crew-map-row">
            <select aria-label={t('Next stage')} value={e.stage} onChange={(ev) => edges(s.to.map((x, j) => (j === k ? { ...x, stage: ev.target.value } : x)))}>
              {(targets.includes(e.stage) ? targets : [e.stage, ...targets]).map((n) => (
                <option key={n} value={n}>
                  {n === END ? t('Done') : n}
                </option>
              ))}
            </select>
            <button className="btn" aria-label={t('Move up')} disabled={k === 0} onClick={() => edges(move(s.to, k, -1))}>
              ↑
            </button>
            <button className="btn" aria-label={t('Remove rule')} disabled={s.to.length === 1} onClick={() => edges(s.to.filter((_, j) => j !== k))}>
              ×
            </button>
          </div>
          <input aria-label={t('When')} placeholder={t('When')} value={e.when ?? ''} onChange={(ev) => edges(s.to.map((x, j) => (j === k ? { ...x, when: ev.target.value || null } : x)))} />
          <input aria-label={t('Guard')} placeholder={t('Guard (optional)')} value={e.guard ?? ''} onChange={(ev) => edges(s.to.map((x, j) => (j === k ? { ...x, guard: ev.target.value || null } : x)))} />
          <input
            type="number"
            min={0}
            step={1}
            aria-label={t('Bounces')}
            placeholder={t('Bounces (no limit)')}
            value={e.bounces ?? ''}
            onChange={(ev) => edges(s.to.map((x, j) => (j === k ? { ...x, bounces: ev.target.value === '' ? null : Math.max(0, Math.floor(Number(ev.target.value))) } : x)))}
          />
        </div>
      ))}
      <button className="btn" onClick={() => edges([...s.to, { stage: END, when: null, guard: null }])}>
        {t('Add rule')}
      </button>
      <div className="dim crew-map-label">{t('Split work off when')}</div>
      {SPLITS.map((k) => (
        <input key={k} aria-label={splitName(k)} placeholder={splitName(k)} value={s.split[k] ?? ''} onChange={(e) => put({ split: { ...s.split, [k]: e.target.value || null } })} />
      ))}
    </fieldset>
  )
}

/** The editor: a draft checked by ttyld as it changes, saved when valid. */
function MapEdit({
  file,
  check,
  save,
  done,
  raw = false,
}: {
  file: CrewMapFile
  check: (text: string) => Promise<CrewMapFile>
  save: (text: string) => Promise<CrewMapFile>
  done: () => void
  /** Open on the raw file ("Raw file"), not the form. */
  raw?: boolean
}) {
  const [text, setText] = useState(file.text)
  const [result, setResult] = useState<CrewMapFile>(file)
  // The form's own stages: kept while it edits, so a half-typed field that
  // breaks the map doesn't wipe the form; rebuilt from a check otherwise.
  const [form, setForm] = useState<CrewMapStage[] | null>(file.error ? null : file.stages)
  const [mode, setMode] = useState<'form' | 'raw'>(file.error || raw ? 'raw' : 'form')
  const [stuck, setStuck] = useState(file.stuck_after || STUCK_DEFAULT)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    const mine = ++seq.current
    if (text === result.text) return setChecking(false)
    setChecking(true)
    const timer = setTimeout(() => {
      check(text).then(
        (r) => {
          if (mine !== seq.current) return
          setResult(r)
          setChecking(false)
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
    setForm(stages)
    setStuck(stuckAfter)
    setText(mapText(stages, stuckAfter))
    setSaveError(null)
  }
  const toRaw = () => setMode('raw')
  const toForm = () => {
    if (result.error || checking) return
    setForm(result.stages)
    setStuck(result.stuck_after || STUCK_DEFAULT)
    setMode('form')
  }
  const changed = text !== file.text
  const canSave = changed && !checking && !saving && !result.error
  const onSave = async () => {
    setSaving(true)
    setSaveError(null)
    try {
      await save(text)
      done()
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  const formOff = !!result.error || checking
  return (
    <div className="crew-map-edit">
      <div className="crew-map-row">
        <div className="crew-seg" role="tablist" aria-label={t('Edit as')}>
          <button role="tab" aria-selected={mode === 'form'} className={mode === 'form' ? 'on' : ''} disabled={mode === 'raw' && formOff} title={mode === 'raw' && result.error ? t('Fix the file to edit it as a form.') : undefined} onClick={toForm}>
            {t('Form')}
          </button>
          <button role="tab" aria-selected={mode === 'raw'} className={mode === 'raw' ? 'on' : ''} onClick={toRaw}>
            {t('Raw file')}
          </button>
        </div>
      </div>
      {mode === 'form' && form ? (
        <>
          {hasComments(file.text) && <p className="dim crew-empty">{t('Saving from the form drops the comments in the file.')}</p>}
          <div className="crew-map-row">
            <label className="dim crew-map-label" htmlFor="crew-stuck-after">
              {t('Stuck after')}
            </label>
            <select id="crew-stuck-after" value={stuck} onChange={(ev) => fromForm(form, ev.target.value)}>
              {STUCK_AFTER.map((v) => (
                <option key={v} value={v}>
                  {v === 'off' ? t('Off') : v}
                </option>
              ))}
            </select>
          </div>
          {form.map((s, i) => (
            <StageForm key={i} s={s} i={i} stages={form} roles={file.roles} set={fromForm} />
          ))}
          <button className="btn" onClick={() => fromForm([...form, newStage(form, file.roles.includes('eng') ? 'eng' : (file.roles[0] ?? ''))])}>
            {t('Add stage')}
          </button>
        </>
      ) : (
        <textarea
          className="crew-map-raw mono"
          aria-label={t('Crew map file')}
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setSaveError(null)
          }}
        />
      )}
      <Problems error={saveError ?? result.error} warnings={result.warnings} />
      <div className="crew-map-row">
        <button className="btn primary" disabled={!canSave} onClick={onSave}>
          {saving ? t('Saving…') : t('Save')}
        </button>
        <button className="btn" onClick={done}>
          {t('Cancel')}
        </button>
        <span className="dim">{checking ? t('Checking…') : !result.error && changed ? t('Looks good.') : ''}</span>
      </div>
    </div>
  )
}

/**
 * Settings › Workspaces › Crew map (C8): the map as written with each
 * stage's live counts, and its editor, as a form or the raw file.
 */
export function CrewMap({ bridge, workspace, board = null, mates = [] }: { bridge: Bridge; workspace: number; board?: CrewBoard | null; mates?: MateView[] }) {
  const { file, error, check, save, reset } = useCrewMap(bridge, workspace)
  const [editing, setEditing] = useState<'form' | 'raw' | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [resetError, setResetError] = useState(false)
  if (error && !file) return <p className="dim crew-empty">{t("Can't reach ttyld.")}</p>
  if (!file) return null
  if (editing) return <MapEdit file={file} check={check} save={save} raw={editing === 'raw'} done={() => setEditing(null)} />
  const onReset = async () => {
    if (!confirmReset) return setConfirmReset(true)
    setConfirmReset(false)
    try {
      await reset()
      setResetError(false)
    } catch {
      setResetError(true)
    }
  }
  return (
    <div className="crew-map">
      <div className="crew-map-row crew-map-top">
        <span className="dim">
          {file.stored ? t("This project's own map.") : t('The default map: pm, eng, review.')}
          {board?.crew && ` · ${t('live')}`}
        </span>
        {file.stored && (
          <button className="btn" onClick={onReset} onBlur={() => setConfirmReset(false)}>
            {confirmReset ? t('Click again to reset') : t('Reset to default')}
          </button>
        )}
        <button className="btn" onClick={() => setEditing('raw')}>
          {t('Raw file')}
        </button>
        <button className="btn pri" onClick={() => setEditing('form')}>
          {t('Edit map')}
        </button>
      </div>
      {file.error && <p className="crew-map-error">{t('The saved map is broken, so the default map runs instead: {error}', { error: file.error })}</p>}
      {file.warnings.length > 0 && <Problems error={null} warnings={file.warnings} />}
      {resetError && <p className="crew-map-error">{t("Can't reach ttyld.")}</p>}
      {file.stages.length > 0 && <MapRead stages={file.stages} board={board} mates={new Map(mates.map((m) => [m.id, m]))} />}
    </div>
  )
}
