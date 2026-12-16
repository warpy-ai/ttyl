// Settings › Workspaces › Crew map (C8, was the Crew tab's Map view, #581): the workspace's crew map as written,
// every stage with its role, what goes in and out, its `to` rules in order
// and its split rules; and an editor for it, as a form or as the raw file.
// ttyld checks each draft as it changes and refuses to save a broken one.
// Each stage carries its live counts (#580): runs being worked, runs queued,
// rework marked, from the same board the Graph polls.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { END, stageCounts, type CrewBoard, type StageCount } from '../lib/crew.ts'
import { MAP_MODES, SPLITS, STUCK_AFTER, STUCK_DEFAULT, hasComments, lineDiff, mapText, move, newStage, renameStage, useCrewMap, useCrewMapPlan, type CrewMapFile, type CrewMapPin, type CrewMapStage, type MapMode } from '../lib/crewMap.ts'
import type { MateView } from '../lib/types.ts'
import { Tile } from './Tile.tsx'
import { t, tn } from '../lib/i18n/index.ts'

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

/** The pin on a line the owner wrote: scans keep it; a click lets it go. */
function Pinned({ keys, unpin }: { keys: string[]; unpin: (keys: string[]) => void }) {
  return (
    <button className="crew-pin" title={t('Pinned: scans keep this line. Click to let it go.')} aria-label={t('Unpin {line}', { line: keys[0]! })} onClick={() => unpin(keys)}>
      <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden>
        <path d="M6 1.5h4l-.6 4 2.1 2.2v1H8.6V14h-1.2V8.7H4.5v-1l2.1-2.2z" fill="currentColor" />
      </svg>
    </button>
  )
}

/** The map as written, stage by stage (C8), with live counts when the board has them. */
function MapRead({
  stages,
  board,
  mates,
  pins,
  reasons,
  unpin,
}: {
  stages: CrewMapStage[]
  board: CrewBoard | null
  mates: Map<string, MateView>
  pins: Map<string, CrewMapPin>
  reasons: Map<string, string>
  unpin: (keys: string[]) => void
}) {
  const counts = stageCounts(board)
  const pin = (...keys: string[]) => {
    const held = keys.filter((k) => pins.has(k))
    return held.length ? <Pinned keys={held} unpin={unpin} /> : null
  }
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
                <div className="dim">
                  {t('role {role}', { role: s.role })}
                  {pin(`${s.stage}.role`)}
                </div>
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
            {reasons.get(s.stage) && <div className="dim crew-map-reason">{reasons.get(s.stage)}</div>}
            {s.in && (
              <div className="dim">
                {t('In: {text}', { text: s.in })}
                {pin(`${s.stage}.in`)}
              </div>
            )}
            {s.out && (
              <div className="dim">
                {t('Out: {text}', { text: s.out })}
                {pin(`${s.stage}.out`)}
              </div>
            )}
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
                  {pin(`${s.stage}.to.${e.stage}.when`, `${s.stage}.to.${e.stage}.guard`, `${s.stage}.to.${e.stage}.bounces`)}
                </li>
              ))}
            </ol>
            {SPLITS.filter((k) => s.split[k]).map((k) => (
              <div key={k} className="dim">
                {t('Split to {kind}: {text}', { kind: splitName(k), text: s.split[k]! })}
                {pin(`${s.stage}.split.${k}`)}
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
  card,
}: {
  file: CrewMapFile
  check: (text: string) => Promise<CrewMapFile>
  save: (text: string, card?: string) => Promise<CrewMapFile>
  done: () => void
  /** Open on the raw file ("Raw file"), not the form. */
  raw?: boolean
  /** The proposal card this draft began as (its Edit): its lines are counted against the proposal, and `file` is the proposal. */
  card?: string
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
  const changed = text !== file.text || !!card
  const canSave = changed && !checking && !saving && !result.error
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

const modeName = (m: MapMode) => (m === 'auto' ? t('Auto') : m === 'propose' ? t('Propose') : t('Manual'))
const modeHint = (m: MapMode) =>
  m === 'auto'
    ? t('A scan that finds a better map applies it and says so in the router chat, with an undo.')
    : m === 'propose'
      ? t('A scan that finds a better map shows you the change: Accept, Edit or Not now.')
      : t('Nothing scans on its own. Rescan still does.')

/** Where the map came from, in one line: the scan and its date, or a default that is still provisional. */
function sourceLine(file: CrewMapFile, scannedAt: number | undefined, pins: number): string {
  const kept = pins > 0 ? ` · ${tn(pins, '{n} pinned line', '{n} pinned lines')}` : ''
  if (!file.stored) return t('Default, provisional') + kept
  if (scannedAt) return t('From scan, {date}', { date: new Date(scannedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) }) + kept
  return t("This project's own map.") + kept
}

/** A proposal's change: the lines it drops and adds against the map in use. */
function ProposalCard({ from, to, kept, busy, answer }: { from: string; to: string; kept: number; busy: boolean; answer: (a: 'accept' | 'edit' | 'not_now') => void }) {
  const diff = lineDiff(from, to)
  return (
    <div className="crew-proposal" role="group" aria-label={t('Proposed map')}>
      <div className="crew-proposal-head">
        <b>{t('A better map')}</b>
        {kept > 0 && <span className="dim">{tn(kept, '{n} pinned line kept', '{n} pinned lines kept')}</span>}
      </div>
      {diff.length > 0 && (
        <pre className="crew-diff mono" aria-label={t('The change')}>
          {diff.map((d, i) => (
            <span key={i} className={d.op === '+' ? 'add' : 'del'}>
              {d.op} {d.text}
              {'\n'}
            </span>
          ))}
        </pre>
      )}
      <div className="crew-map-row">
        <button className="btn pri" disabled={busy} onClick={() => answer('accept')}>
          {t('Accept')}
        </button>
        <button className="btn" disabled={busy} onClick={() => answer('edit')}>
          {t('Edit')}
        </button>
        <button className="btn" disabled={busy} onClick={() => answer('not_now')}>
          {t('Not now')}
        </button>
      </div>
    </div>
  )
}

/** The … menu: what is rare or heavy sits behind it, not beside Rescan. */
function MoreMenu({ items, onClose }: { items: { label: string; run: () => void; stay?: boolean }[]; onClose: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    document.addEventListener('pointerdown', away)
    // Closing the menu, however it closes, disarms what it left armed.
    return () => {
      document.removeEventListener('pointerdown', away)
      onClose()
    }
  }, [open])
  return (
    <span className="crew-more" ref={ref}>
      <button className="btn" aria-haspopup="menu" aria-expanded={open} aria-label={t('More')} onClick={() => setOpen(!open)}>
        …
      </button>
      {open && (
        <div className="menu glass" role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className="menu-item"
              onClick={() => {
                if (!it.stay) setOpen(false)
                it.run()
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}

/**
 * Settings › Workspaces › Crew map (C8, #785): the map's mode and source,
 * Rescan, the pending proposal, and the map as written with each stage's
 * mates, live counts, the scan's reason and the lines the owner pinned; and
 * its editor, as a form or the raw file.
 */
export function CrewMap({ bridge, workspace, board = null, mates = [] }: { bridge: Bridge; workspace: number; board?: CrewBoard | null; mates?: MateView[] }) {
  const { file, error, check, save, reset, reload, setFile } = useCrewMap(bridge, workspace)
  const plan = useCrewMapPlan(bridge, workspace)
  const [editing, setEditing] = useState<{ kind: 'form' | 'raw'; file?: CrewMapFile; card?: string } | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [failed, setFailed] = useState(false)
  // What is in flight: a Rescan says so on its own button; anything else only holds the controls.
  const [busy, setBusy] = useState<'scan' | 'other' | null>(null)
  const [note, setNote] = useState<string | null>(null)
  if (error && !file) return <p className="dim crew-empty">{t("Can't reach ttyld.")}</p>
  if (!file) return null
  const stop = () => {
    setEditing(null)
    void plan.refresh()
  }
  if (editing) return <MapEdit file={editing.file ?? file} check={check} save={save} raw={editing.kind === 'raw'} card={editing.card} done={stop} />
  const run = async (f: () => Promise<void>, as: 'scan' | 'other' = 'other') => {
    setBusy(as)
    setFailed(false)
    try {
      await f()
    } catch {
      setFailed(true)
    } finally {
      setBusy(null)
    }
  }
  const rescan = () =>
    run(async () => {
      const r = await plan.rescan()
      setNote(
        r.outcome === 'applied'
          ? t('Scanned: the map is updated.')
          : r.outcome === 'proposed'
            ? t('Scanned: a better map is waiting below.')
            : r.outcome === 'invalid'
              ? t("Scanned, but the draft isn't a valid map, so nothing changed. The router chat says why.")
              : t('Scanned: the map is already right.'),
      )
      await reload()
      await plan.refresh()
    }, 'scan')
  const proposal = plan.proposal
  const answer = (a: 'accept' | 'edit' | 'not_now') =>
    run(async () => {
      if (!proposal) return
      // Edit opens the editor on the proposal and leaves the card open: a Cancel keeps it, a save settles it.
      if (a === 'edit') return setEditing({ kind: 'form', file: await check(proposal.text), card: proposal.card })
      const r = await plan.answer(proposal.card, a)
      setNote(a === 'accept' ? t('Map updated.') : null)
      if (a === 'accept') setFile(r.map)
      await plan.refresh()
    })
  const onReset = () => {
    if (!confirmReset) return setConfirmReset(true)
    setConfirmReset(false)
    void run(async () => {
      await reset()
      await plan.refresh()
    })
  }
  const pins = new Map((plan.settings?.pins ?? []).map((p) => [p.key, p]))
  const reasons = new Map((plan.scan?.reasons ?? []).map((r) => [r.stage, r.reason]))
  const mode = plan.settings?.mode ?? 'propose'
  const menu = [
    { label: t('Raw file'), run: () => setEditing({ kind: 'raw' }) },
    ...(plan.canUndo
      ? [
          {
            label: t('Undo the last automatic change'),
            run: () =>
              void run(async () => {
                setFile(await plan.undo())
                setNote(t('Put back the map from before the last automatic change.'))
                await plan.refresh()
              }),
          },
        ]
      : []),
    ...(file.stored ? [{ label: confirmReset ? t('Click again to reset') : t('Reset to default'), run: onReset, stay: !confirmReset }] : []),
  ]
  return (
    <div className="crew-map">
      <div className="crew-map-row crew-map-top">
        <span className="dim">
          {sourceLine(file, plan.settings?.scanned_at, plan.settings?.pins.length ?? 0)}
          {board?.crew && ` · ${t('live')}`}
        </span>
        <button className="btn pri" disabled={busy !== null} onClick={() => void rescan()}>
          {busy === 'scan' ? t('Scanning…') : t('Rescan')}
        </button>
        <button className="btn" onClick={() => setEditing({ kind: 'form' })}>
          {t('Edit map')}
        </button>
        <MoreMenu items={menu} onClose={() => setConfirmReset(false)} />
      </div>
      <div className="crew-map-row crew-mode">
        <div className="crew-seg" role="radiogroup" aria-label={t('When a scan finds a better map')}>
          {MAP_MODES.map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} disabled={busy !== null} onClick={() => void run(() => plan.putSettings({ mode: m }))}>
              {modeName(m)}
            </button>
          ))}
        </div>
        <span className="dim">{modeHint(mode)}</span>
      </div>
      {note && (
        <p className="dim crew-empty" role="status">
          {note}
        </p>
      )}
      {proposal && <ProposalCard from={file.text} to={proposal.text} kept={plan.settings?.pins.length ?? 0} busy={busy !== null} answer={(a) => void answer(a)} />}
      {file.error && <p className="crew-map-error">{t('The saved map is broken, so the default map runs instead: {error}', { error: file.error })}</p>}
      {file.warnings.length > 0 && <Problems error={null} warnings={file.warnings} />}
      {failed && <p className="crew-map-error">{t("Can't reach ttyld.")}</p>}
      {file.stages.length > 0 && (
        <MapRead stages={file.stages} board={board} mates={new Map(mates.map((m) => [m.id, m]))} pins={pins} reasons={reasons} unpin={(keys) => void run(() => plan.putSettings({ unpin: keys }))} />
      )}
    </div>
  )
}
