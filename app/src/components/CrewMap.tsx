// The Project home's Map tab (H8, was Settings › Workspaces › Crew map, C8): the workspace's crew map as written,
// every stage with its role, what goes in and out, its `to` rules in order
// and its split rules; and an editor for it, as a form or as the raw file.
// ttyld checks each draft as it changes and refuses to save a broken one.
// Each stage carries its live counts (#580): runs being worked, runs queued,
// rework marked, from the same board the Graph polls.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { END, stageCounts, type CrewBoard, type StageCount } from '../lib/crew.ts'
import { MAP_MODES, SPLITS, lineDiff, useCrewMap, useCrewMapPlan, type CrewMapFile, type CrewMapPin, type CrewMapStage, type MapMode } from '../lib/crewMap.ts'
import type { MateView } from '../lib/types.ts'
import { MapEdit, Problems } from './CrewMapEdit.tsx'
import { Tile } from './Tile.tsx'
import { RouterMark } from './TalkIcon.tsx'
import { t, tn } from '../lib/i18n/index.ts'

const splitName = (k: (typeof SPLITS)[number]) => (k === 'subagent' ? t('Subagent') : k === 'helper' ? t('Helper') : t('Another mate'))

/** What waits at a stage (H8): "none queued", "2 queued", or by kind once rework or a needed run is among them. */
function queuedLine(c: StageCount): string {
  if (!c.kinds.length) return t('none queued')
  const n = (kind: string) => c.kinds.filter((q) => q.kind === kind).length
  if (n('rework') + n('needs') === 0) return t('{n} queued', { n: c.kinds.length })
  const parts = [n('rework') && t('{n} rework', { n: n('rework') }), n('needs') && t('{n} needed', { n: n('needs') }), n('new') && t('{n} new', { n: n('new') })]
  return parts.filter(Boolean).join(' · ')
}

/** A stage's live counts (H8): running with a dot, or idle; under it what waits, rework first as the queue drains it. */
function Counts({ c }: { c: StageCount | undefined }) {
  if (!c) return <span />
  const runs = (ids: string[]) => (ids.length ? ids.join(', ') : undefined)
  return (
    <div className="crew-map-live" aria-live="polite">
      <span className={c.running.length ? 'on' : 'dim'} title={runs(c.running)}>
        {c.running.length ? t('{n} running', { n: c.running.length }) : t('idle')}
      </span>
      <span className="dim" title={runs(c.kinds.map((q) => q.run))}>
        {queuedLine(c)}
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
    <ol className="crew-map-stages">
      {stages.map((s) => (
        <li key={s.stage} className="crew-map-stage">
          {/* A row reads as H8's: the stage and its role, who works it, what runs and waits there, then where work goes. */}
          <div className="crew-map-head">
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
          <div className="crew-map-flow">
            {reasons.get(s.stage) && <div className="dim crew-map-reason">{reasons.get(s.stage)}</div>}
            {/* What goes in and out shows only where the owner pinned it; the editor has it all. */}
            {s.in && pins.has(`${s.stage}.in`) && (
              <div className="dim">
                {t('In: {text}', { text: s.in })}
                {pin(`${s.stage}.in`)}
              </div>
            )}
            {s.out && pins.has(`${s.stage}.out`) && (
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
            {SPLITS.filter((k) => s.split[k] && pins.has(`${s.stage}.split.${k}`)).map((k) => (
              <div key={k} className="dim">
                {t('Split to {kind}: {text}', { kind: splitName(k), text: s.split[k]! })}
                {pin(`${s.stage}.split.${k}`)}
              </div>
            ))}
          </div>
        </li>
      ))}
    </ol>
  )
}

const modeName = (m: MapMode) => (m === 'auto' ? t('Auto') : m === 'propose' ? t('Propose') : t('Manual'))
const modeHint = (m: MapMode) =>
  m === 'auto'
    ? t('A scan that finds a better map applies it and says so in the Captain chat, with an undo.')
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

/** The Captain's proposal, in one line (H8): why, then its change behind See the diff, where Accept and Edit wait. */
function ProposalCard({ from, to, why, kept, busy, answer }: { from: string; to: string; why: string | null; kept: number; busy: boolean; answer: (a: 'accept' | 'edit' | 'not_now') => void }) {
  const diff = lineDiff(from, to)
  const [open, setOpen] = useState(false)
  return (
    <div className="crew-proposal" role="group" aria-label={t('Proposed map')}>
      <div className="crew-proposal-head">
        <RouterMark size={18} />
        <span className="crew-proposal-why">
          <b>{t('Captain proposes')}</b> <span className="dim">{why ?? t('a better map for this project.')}</span>
          {kept > 0 && <span className="dim"> {tn(kept, '{n} pinned line kept', '{n} pinned lines kept')}</span>}
        </span>
        <button className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('Hide the diff') : t('See the diff')}
        </button>
        <button className="btn" disabled={busy} onClick={() => answer('not_now')}>
          {t('Not now')}
        </button>
      </div>
      {open && diff.length > 0 && (
        <pre className="crew-diff mono" aria-label={t('The change')}>
          {diff.map((d, i) => (
            <span key={i} className={d.op === '+' ? 'add' : 'del'}>
              {d.op} {d.text}
              {'\n'}
            </span>
          ))}
        </pre>
      )}
      {open && (
        <div className="crew-map-row">
          <button className="btn pri" disabled={busy} onClick={() => answer('accept')}>
            {t('Accept')}
          </button>
          <button className="btn" disabled={busy} onClick={() => answer('edit')}>
            {t('Edit')}
          </button>
        </div>
      )}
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
 * The Project home's Map tab (H8, #785): the map's source, Rescan and Edit
 * map, the pending proposal, and the map as written with each stage's mates,
 * live counts, the scan's reason and the lines the owner pinned; its mode
 * under it; and its editor (C9), as a form or the raw file.
 */
export function CrewMap({
  bridge,
  workspace,
  board = null,
  mates = [],
  onEditing,
  onDirty,
}: {
  bridge: Bridge
  workspace: number
  board?: CrewBoard | null
  mates?: MateView[]
  /** The editor opens or closes: the page gives it the width. */
  onEditing?: (on: boolean) => void
  /** The open draft differs from the file. */
  onDirty?: (dirty: boolean) => void
}) {
  const { file, error, check, save, reset, reload, setFile } = useCrewMap(bridge, workspace)
  const plan = useCrewMapPlan(bridge, workspace)
  const [editing, setEditing] = useState<{ kind: 'form' | 'raw'; file?: CrewMapFile; card?: string } | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [failed, setFailed] = useState(false)
  // What is in flight: a Rescan says so on its own button; anything else only holds the controls.
  const [busy, setBusy] = useState<'scan' | 'other' | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const isEditing = editing !== null
  useEffect(() => {
    onEditing?.(isEditing)
    return () => onEditing?.(false)
  }, [isEditing])
  if (error && !file) return <p className="dim crew-empty">{t("Can't reach ttyld.")}</p>
  if (!file) return null
  const stop = () => {
    setEditing(null)
    void plan.refresh()
  }
  if (editing) return <MapEdit file={editing.file ?? file} check={check} save={save} raw={editing.kind === 'raw'} card={editing.card} done={stop} board={board} mates={new Map(mates.map((m) => [m.id, m]))} onDirty={onDirty} />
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
              ? t("Scanned, but the draft isn't a valid map, so nothing changed. The Captain chat says why.")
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
        <span className="crew-map-source">
          <code>crew-map.md</code>
          <span className="dim">
            {' · '}
            {sourceLine(file, plan.settings?.scanned_at, plan.settings?.pins.length ?? 0)}
            {board?.crew && ` · ${t('live')}`}
          </span>
        </span>
        <button className="btn" onClick={() => setEditing({ kind: 'raw' })}>
          {t('Raw file')}
        </button>
        <button className="btn" disabled={busy !== null} onClick={() => void rescan()}>
          {busy === 'scan' ? t('Scanning…') : t('Rescan')}
        </button>
        <button className="btn pri" onClick={() => setEditing({ kind: 'form' })}>
          {t('Edit map')}
        </button>
        {menu.length > 0 && <MoreMenu items={menu} onClose={() => setConfirmReset(false)} />}
      </div>
      {note && (
        <p className="dim crew-empty" role="status">
          {note}
        </p>
      )}
      {proposal && <ProposalCard from={file.text} to={proposal.text} why={plan.scan?.note ?? null} kept={plan.settings?.pins.length ?? 0} busy={busy !== null} answer={(a) => void answer(a)} />}
      {file.error && <p className="crew-map-error">{t('The saved map is broken, so the default map runs instead: {error}', { error: file.error })}</p>}
      {file.warnings.length > 0 && <Problems error={null} warnings={file.warnings} />}
      {failed && <p className="crew-map-error">{t("Can't reach ttyld.")}</p>}
      {file.stages.length > 0 && (
        <MapRead stages={file.stages} board={board} mates={new Map(mates.map((m) => [m.id, m]))} pins={pins} reasons={reasons} unpin={(keys) => void run(() => plan.putSettings({ unpin: keys }))} />
      )}
      <div className="crew-map-row crew-mode">
        <div className="crew-seg" role="radiogroup" aria-label={t('When a scan finds a better map')}>
          {MAP_MODES.map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} disabled={busy !== null} onClick={() => void run(() => plan.putSettings({ mode: m }))}>
              {modeName(m)}
            </button>
          ))}
        </div>
        <span className="dim crew-mode-hint">{modeHint(mode)}</span>
      </div>
      <p className="dim crew-map-foot">{t('Every mate here reads this map. Edges read top to bottom and the first match wins; a guard is a check ttyld runs before a run may enter.')}</p>
    </div>
  )
}
