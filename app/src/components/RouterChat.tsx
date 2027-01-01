import { CaptainWorking } from './CaptainTurnStatus.tsx'
import { AiStatus } from './rare/ai-status.tsx'
// The router panel (brief #644 R1/R3/R7, #663): the workspace's chat with
// the router, the crew's foreman (#578, API #574), pinned as the leftmost
// panel while Crew is on. The owner asks for work or where something is;
// the router answers and queues the work. Its typed lines (#649) draw as:
// - delegation rows, one per run, whose status follows the run in place
//   (the router never posts about progress);
// - one-line notes when a run ends or changes hands;
// - answers that say whose they are ("Per review").
// Mod+0 opens it and puts the caret in its field; again closes it.

import { Pin, PinOff } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { ENDED, askPath, authored, codingTurnPath, consultCancelPath, fanoutPath, giveTo, holdPath, reassignPath, refArtifacts, routerRows, routerHistory, runTagOf, sentArtifacts, turnConsult, useRouterChat, watching, withMerges, type BounceStage, type RouterChatAttachment, type RouterChatLine } from '../lib/routerChat.ts'
import { shortLabel, talkingNow, useLiveTalks } from '../lib/talks.ts'
import type { ApprovalView, ArtifactView, Attachment, LiveTalk, MateView, MergeView, WorkspaceView } from '../lib/types.ts'
import { fromPath, preview, sizeLabel } from '../lib/attach.ts'
import { Thumb } from './Thumb.tsx'
import { ImageViewer, type ViewerImage } from './ImageViewer.tsx'
import type { DaemonState } from '../lib/store.ts'
import { label } from '../lib/store.ts'
import { hint, keyIndex, keyLabel, matches } from '../lib/keys.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { steerSound } from '../lib/sound.ts'
import { MergeCard } from './MergeCard.tsx'
import { Reply } from './Reply.tsx'
import { RouterMark, TalkChip, TalkIcon, type TalkState } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'
import { CaptainArtifacts, CaptainText, captainRefs, captainReplyArtifacts, useCaptainArtifacts, type ReplyArtifacts } from './CaptainReferences.tsx'
import { InlineComposer, PanelCorner } from '../views/InlineComposer.tsx'
import { useCrewBounds } from '../lib/crewBounds.ts'
import { useCrewBoard } from '../lib/crew.ts'
import { DETAILS_TAB } from '../lib/details.ts'
import { isPanelView } from './panelTabs.tsx'
import { canReopen, releaseSurface, usePanelArtifacts, usePanelKeys, usePanelTerms, useSidePanel } from '../lib/panelHooks.ts'
import { parsePullTab, pullTabId } from '../lib/pulls.ts'
import { captainScope } from '../lib/scope.ts'
import { parseSurfaceTab } from '../lib/surfaces.ts'
import { CaptainWork } from './CaptainWork.tsx'
import { MODES } from '../lib/commands-builtin.ts'
import { BoundsBar, BoundsCard, BoundsLine, SteerCard, steerCardMs } from './CrewBounds.tsx'
import { CaptainPanel } from './RouterSide.tsx'
import { panelSurfaces, useHiddenFiles } from './PanelSurfaces.tsx'
import { InlinePeek, ProposalCard, Roster, crewOf } from './RouterCards.tsx'
import { TurnRail, type RailTurn } from '../views/TurnRail.tsx'
import { HeaderMenu } from '../views/HeaderMenu.tsx'
import { ApprovalCard } from '../views/Box.tsx'
import { ChangesTab } from './ChangesTab.tsx'
import { followBottom, newBelow, type Follow } from '../lib/follow.ts'
import { waitWords } from '../lib/crew.ts'

const two = (n: number) => String(n).padStart(2, '0')
const hm = (ms: number) => {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** "4m", "1h 05m": how long a state has lasted. */
export function lasted(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${two(m % 60)}m`
}

/** A run as a line shows it: ttyld's readable tag (`#613`, `LIN-73`), else the id without its `r_` prefix. */
const tagOf = (l: Pick<RouterChatLine, 'run' | 'run_tag'>) => runTagOf(l.run, l.run_tag)

/** The talk icon state a task's state reads as. */
export function talkState(state?: string): TalkState {
  switch (state) {
    case 'running':
      return 'live'
    case 'failed':
    case 'canceled':
      return 'failed'
    case 'done':
      return 'done'
    default:
      return 'waiting'
  }
}

/** The words after a delegation row's dot; `tagOf` reads a needed run as people do (R2, R3: "After LIN-73", "Needs 74, 75"). */
export function stateWords(line: RouterChatLine, now: number, tagOf: (run: string) => string = (r) => runTagOf(r)): string {
  const since = line.since ?? line.created_at
  if (line.state?.startsWith('waiting_')) return waitWords(line.state.slice('waiting_'.length))
  switch (line.state) {
    case 'running':
      return t('Working · {time}', { time: lasted(now - since) })
    case 'blocked': {
      // The stage it sits in and for how long (#720); the limit it crossed needs ttyld.
      const stage = line.tasks[0]?.stage
      const how = lasted(now - since)
      return stage ? t('Blocked · {stage} · {time}', { stage, time: how }) : t('Blocked · {time}', { time: how })
    }
    case 'done':
      return t('Done')
    case 'failed':
      return t('Failed')
    case 'canceled':
      return t('Canceled')
    default:
      if (line.needs?.length === 1) return t('After {run}', { run: tagOf(line.needs[0]!) })
      return line.needs?.length ? t('Needs {runs}', { runs: line.needs.map((r) => tagOf(r).replace(/^\D+-/, '')).join(', ') }) : t('Queued')
  }
}

/** What a card draws under itself when the owner peeks into a mate from it. */
type PeekFor = (at: string, mate: MateView | undefined, task?: string, words?: string, tag?: string) => ReactNode

function Delegation({ lines, mates, now, tags, peekAt, peekFor, onHover }: { lines: RouterChatLine[]; mates: Map<string, MateView>; now: number; tags: (run: string) => string; peekAt(at: string, mate: string | null): void; peekFor: PeekFor; onHover(row: { at: string; mate: string } | null): void }) {
  // A peek opens under the card, not inside it (R3 7).
  const peeks = lines.flatMap((l) => {
    const peek = peekFor(l.id, l.mate_id ? mates.get(l.mate_id) : undefined, l.text, stateWords(l, now, tags), tagOf(l))
    return peek ? [<Fragment key={l.id}>{peek}</Fragment>] : []
  })
  return (
    <>
    <li className="router-card router-delegation">
      {lines.map((l) => {
        const mate = l.mate_id ? mates.get(l.mate_id) : undefined
        const st = talkState(l.state)
        const stage = l.tasks[0]?.stage
        return (
          <div key={l.id}>
            <div className={`router-row ${l.state ?? 'ready'}`} title={l.text} onMouseEnter={() => mate && onHover({ at: l.id, mate: mate.id })} onMouseLeave={() => onHover(null)}>
              <TalkIcon kind="delegate" state={st} size={14} />
              {mate ? (
                <>
                  <Tile mate={mate} emoji={false} />
                  <span className="router-who-name" title={label(mate)}>{mate.name || label(mate)}</span>
                </>
              ) : (
                <span className="router-who-name dim">{stage ? t('{stage} queue', { stage }) : t('Queued')}</span>
              )}
              <span className="router-run mono dim">{tagOf(l)}</span>
              <span className="router-task">{l.text}</span>
              {mate && (
                <button type="button" className="router-peek-btn" title={t('Peek into {name}', { name: label(mate) })} onClick={() => peekAt(l.id, mate.id)}>
                  {t('Peek')}
                </button>
              )}
              <span className={`router-state ${st}`}>
                <i className="router-dot" aria-hidden />
                {stateWords(l, now, tags)}
              </span>
            </div>
          </div>
        )
      })}
    </li>
    {peeks.length > 0 && <li className="router-peek-at">{peeks}</li>}
    </>
  )
}

/**
 * A run stuck past its limit (R3, 9): an amber card with the router's own
 * words. Peek opens the mate that holds the run's claim; Nudge pings the
 * holders, Release puts the run back at the front of the queue (ttyld
 * re-sends the card as `released`, which drops the buttons).
 */
function Alert({ bridge, line, holder, onPeek }: { bridge: Bridge; line: RouterChatLine; holder?: MateView; onPeek?(id: string): void }) {
  // ttyld writes the stuck note as "<task> in <stage> for 2h 05m · limit 1h",
  // then the holder on the next line: the first line is the card's title.
  const [head, ...rest] = line.text.split('\n')
  const body = rest.join('\n').trim()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const act = async (action: 'nudge' | 'release') => {
    if (!line.run || busy) return
    setBusy(true)
    try {
      const r = await bridge.api<{ nudged?: string[]; released?: { mate: string; stage: string }[] }>('POST', `/v1/runs/${line.run}/${action}`, {})
      setResult({
        ok: true,
        text: action === 'nudge' ? t('Nudged {who}', { who: (r?.nudged ?? []).join(', ') }) : t('Released'),
      })
    } catch (e) {
      // 409: nothing is held any more.
      setResult({ ok: false, text: String((e as Error).message ?? e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="router-card router-alert stuck">
      <div className="router-card-head">
        <TalkIcon kind="stuck" state="waiting" size={14} />
        {line.run && <span className="router-run mono">{tagOf(line)}</span>}
        <span>{head || t('stuck in one stage')}</span>
        <span className="router-time mono dim" title={new Date(line.created_at).toLocaleString()}>
          {hm(line.created_at)}
        </span>
      </div>
      {body && <p className="router-text">{body}</p>}
      <div className="router-actions">
        {holder && onPeek && (
          <button type="button" className="router-pill" onClick={() => onPeek(holder.id)}>
            {t('Peek')}
          </button>
        )}
        {line.run && (
          <>
            <button type="button" className="router-pill" disabled={busy} onClick={() => void act('nudge')}>
              {holder ? t('Nudge {who}', { who: holder.name ?? `#${holder.number}` }) : t('Nudge')}
            </button>
            <button type="button" className="router-pill" disabled={busy} onClick={() => void act('release')}>
              {t('Release to the queue')}
            </button>
          </>
        )}
        {result && <span className={`router-result ${result.ok ? 'dim' : 'err'}`}>{result.text}</span>}
      </div>
    </li>
  )
}

/**
 * Who a line is from: the mate ttyld named, by the name the rest of the panel
 * uses for it, else the label ttyld sent with the line.
 */
export function whoName(line: Pick<RouterChatLine, 'from_label'>, who?: MateView): string {
  return who ? who.name || label(who) : (line.from_label ?? '')
}

/**
 * What a mate said it was doing on its run (#1041), in one line under its own
 * name: ttyld keeps one line per change of status, so the run reads as work
 * in progress rather than silence between its delegation and its finish.
 */
function Progress({ line, who }: { line: RouterChatLine; who?: MateView }) {
  return (
    <li id={lineId(line.id)} className="router-note router-progress">
      <TalkIcon kind="delegate" state="live" size={14} />
      <span className="router-note-text">
        {line.run && <span className="router-run mono">{tagOf(line)} </span>}
        <span className="router-who-name">{whoName(line, who)}</span>
        {' '}
        {line.text}
      </span>
      <span className="router-time mono dim" title={new Date(line.created_at).toLocaleString()}>
        {hm(line.created_at)}
      </span>
    </li>
  )
}

/** A run's finish or a handoff in one line; `who` is the mate that closed it. */
function Note({ line, who }: { line: RouterChatLine; who?: MateView }) {
  // A graded run's line (#592) sits under its finish note with the done icon.
  const ended = line.kind === 'status' && (ENDED.has(line.state ?? '') || line.state === 'scored')
  const handoff = line.kind === 'handoff'
  // The owner stopped a consult (K2): ttyld names the mate, the words are ours.
  const stopped = line.kind === 'status' && line.state === 'stopped'
  const failed = !handoff && line.state !== undefined && ENDED.has(line.state) && line.state !== 'done'
  const text = handoff
    ? t('{from} handed {run} to {stage}', { from: line.from_label ?? '', run: tagOf(line), stage: line.to_label ?? '' })
    : stopped
      ? t('You stopped asking {mate}', { mate: shortLabel(line.to_label ?? '') })
      : line.text
  return (
    <li className={`router-note${failed ? ' failed' : ended && !handoff && !stopped ? ' done' : ''}`}>
      <TalkIcon kind={stopped ? 'consult' : handoff || !ended ? 'handoff' : 'done'} state={failed ? 'failed' : 'done'} size={14} />
      <span className="router-note-text">
        {!handoff && line.run && <span className="router-run mono">{tagOf(line)} </span>}
        {/* The delegation row goes once the run ends, so its outcome says who closed it. */}
        {ended && !handoff && !stopped && who && <span className="router-who-name">{whoName(line, who)} </span>}
        {text}
      </span>
      <span className="router-time mono dim" title={new Date(line.created_at).toLocaleString()}>
        {hm(line.created_at)}
      </span>
    </li>
  )
}

/** What a bounce card's pills do, in the order of their keys (`bounce-action`). */
export const BOUNCE_ACTIONS = ['open', 'give', 'pause'] as const
export type BounceAction = (typeof BOUNCE_ACTIONS)[number] | 'resume'

/** The bounce card's sentence: the loop the run is in, the map's limit and what sent it back (C7). */
export function bounceSentence(line: RouterChatLine): string {
  const b = line.bounce
  if (!b) return line.text
  const run = tagOf(line)
  const stage = line.to_label ?? ''
  const loop = b.left
    ? tn(b.rounds, '{run} has gone {stage} → {left} → {stage} once.', '{run} has gone {stage} → {left} → {stage} {n} times.', { run, stage, left: b.left })
    : tn(b.rounds, '{run} has been in {stage} once.', '{run} has been in {stage} {n} times.', { run, stage })
  const limit = b.limit !== undefined ? tn(b.limit, 'The limit is 1 round.', 'The limit is {n} rounds.') : ''
  const who = line.from_label || b.left
  const note = b.note && who ? t('{who}’s last note: {note}', { who, note: b.note }) : ''
  return [loop, limit, note].filter(Boolean).join(' ')
}

/** What the owner did with a bounce, as its one line says it. */
function bounceDone(line: RouterChatLine): string {
  switch (line.state) {
    case 'held':
      return t('Paused')
    case 'resumed':
      return t('Resumed')
    case 'reassigned':
      return line.answer ? t('Gave it to {mate}', { mate: line.answer }) : t('Gave it away')
    default:
      return ''
  }
}

/**
 * A run sent back to a stage it left (C7): while the owner can still act on
 * it, a card with the loop it is in and three ways on, each on a key: open
 * the run, give it to another mate of that stage, or pause it. Once acted
 * on, or superseded by a newer bounce of the run, it is one amber line
 * saying what was done; a paused run's line has Resume.
 */
function Bounce({ line, live, give, busy, error, onAct }: { line: RouterChatLine; live: boolean; give: { label: string } | null; busy: boolean; error: string | null; onAct(a: BounceAction): void }) {
  const done = bounceDone(line)
  if (!live || line.state) {
    return (
      <li className="router-note bounce">
        <TalkIcon kind="bounce" state="waiting" size={14} />
        <span className="router-note-text">
          {line.text}
          {done && <span className="dim"> · {done}</span>}
        </span>
        {live && line.state === 'held' ? (
          <button type="button" className="router-link" disabled={busy} onClick={() => onAct('resume')}>
            {t('Resume')}
          </button>
        ) : (
          line.run && (
            <button type="button" className="router-link" onClick={() => onAct('open')}>
              {t('Open the run')}
            </button>
          )
        )}
        {error && <span className="router-result err">{error}</span>}
        <span className="router-time mono dim" title={new Date(line.created_at).toLocaleString()}>
          {hm(line.created_at)}
        </span>
      </li>
    )
  }
  const pill = (a: (typeof BOUNCE_ACTIONS)[number], words: string) => (
    <button type="button" className="router-pill" disabled={busy && a !== 'open'} title={hint('bounce-action', BOUNCE_ACTIONS.indexOf(a))} onClick={() => onAct(a)}>
      <kbd className="key">{hint('bounce-action', BOUNCE_ACTIONS.indexOf(a))}</kbd>
      {words}
    </button>
  )
  return (
    <li className="router-bounce">
      <p className="router-bounce-head">
        <i className="router-bounce-dot" aria-hidden />
        {t('Bouncing · {run}', { run: tagOf(line) })}
      </p>
      <p className="router-bounce-text">{bounceSentence(line)}</p>
      <p className="router-bounce-pills">
        {pill('open', t('Open the run'))}
        {give && pill('give', t('Give it to {mate}', { mate: give.label }))}
        {pill('pause', t('Pause it'))}
      </p>
      {error && <span className="router-result err">{error}</span>}
    </li>
  )
}

/** The mate a card names by its label ("review", "#3 review"), if the roster has it. */
const mateNamed = (mates: Map<string, MateView>, named: string): MateView | undefined => {
  const want = shortLabel(named)
  return [...mates.values()].find((m) => !m.parent && (shortLabel(label(m)) === want || m.name === want || label(m) === named))
}

/**
 * The router passing on what a mate said, naming it (R1): the asked and
 * answered chips, then a card with the mate's tile and where the words came
 * from, and two ways on: the mate's box, or asking it directly.
 */
function Answer({ line, mates, talks, onOpen, peekAt, peekFor }: { line: RouterChatLine; mates: Map<string, MateView>; talks: LiveTalk[]; onOpen(id: string): void; peekAt(at: string, mate: string | null): void; peekFor: PeekFor }) {
  const from = line.from_label ?? ''
  const mate = mateNamed(mates, from)
  const name = mate?.name || shortLabel(from)
  // The consult's start dates the "asked" chip; ttyld keeps the live talk for a while after it ends.
  const asked = line.talk_id ? talks.find((x) => x.talk_id === line.talk_id)?.started_at : undefined
  const tag = line.run_tag
  return (
    <li className="router-answer">
      <div className="router-chips">
        {asked !== undefined && (
          <TalkChip
            kind="consult"
            dir="out"
            party={
              <>
                {mate && <Tile mate={mate} emoji={false} />}
                {t('asked {time}', { time: hm(asked) })}
              </>
            }
          />
        )}
        <TalkChip
          kind="answer"
          dir="in"
          party={
            <>
              {mate && <Tile mate={mate} emoji={false} />}
              {hm(line.created_at)}
            </>
          }
        />
      </div>
      <p className="router-per">{t('Per {mate}:', { mate: from })}</p>
      <div className="router-card">
        <div className="router-card-head">
          <TalkIcon kind="answer" size={14} />
          {mate && <Tile mate={mate} emoji={false} />}
          <span>
            <b>{name}</b> {t('answered')}
            {' · '}
            {tag ? t('from its box on {run}', { run: tag }) : t('from its box')}
          </span>
          <span className="router-time mono dim">{hm(line.created_at)}</span>
        </div>
        <p className="router-text">{line.text}</p>
        {mate && (
          <div className="router-links">
            <button type="button" className="router-link" onClick={() => onOpen(mate.id)}>
              {t("Open {name}'s box", { name })}
            </button>
            <button type="button" className="router-link" onClick={() => peekAt(line.id, mate.id)}>
              {t('Ask {name} directly', { name })}
            </button>
          </div>
        )}
      </div>
      {peekFor(line.id, mate)}
    </li>
  )
}

/**
 * A mate's question, relayed by the router (R3, 3): an amber card with the
 * mate's name and run, the question, and up to three options as buttons plus
 * "Answer…" for free text. The answer goes to the asking mate (`POST
 * /router/asks/{id}`); ttyld re-sends the line as `answered`, which turns
 * the buttons into the answer.
 */
function Ask({ bridge, workspace, line, mate }: { bridge: Bridge; workspace: number; line: RouterChatLine; mate?: MateView }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  // Set once the POST lands, before ttyld's re-sent line does.
  const [given, setGiven] = useState<string | null>(null)
  const answer = line.answer ?? given
  const answered = line.state === 'answered' || answer !== null
  const from = line.from_label ?? ''
  const send = async (text: string) => {
    const said = text.trim()
    if (!said || busy) return
    setBusy(true)
    setError(null)
    try {
      await bridge.api('POST', askPath(workspace, line.id), { text: said })
      setGiven(said)
    } catch (e) {
      // 409: answered elsewhere, or the mate is gone.
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="router-card router-alert router-ask">
      <div className="router-card-head">
        <TalkIcon kind="ask" state={answered ? 'done' : 'waiting'} size={14} />
        {mate && <Tile mate={mate} emoji={false} />}
        {line.steer ? (
          // The Captain asks, as the mate, for what the crew's bounds keep from it (S4): Auto, for one run.
          <span title={new Date(line.created_at).toLocaleString()}>
            <b>{from}</b> {t('needs {mode} · outside the crew’s bounds', { mode: MODES.find((m) => m.id === line.steer!.to)?.label ?? line.steer.to })}
          </span>
        ) : (
          <span title={new Date(line.created_at).toLocaleString()}>
            <b>{from}</b> {t('asks')}
            {line.run && ` · ${tagOf(line)}`} · {t('nobody in the crew knew')}
          </span>
        )}
      </div>
      <p className="router-text">{line.text}</p>
      {answered ? (
        answer && <p className="router-result dim">{t('You answered: {answer}', { answer })}</p>
      ) : typing ? (
        <form
          className="router-actions"
          onSubmit={(e) => {
            e.preventDefault()
            void send(draft)
          }}
        >
          <input className="router-ask-field" value={draft} autoFocus placeholder={t('Your answer')} aria-label={t('Your answer')} onChange={(e) => setDraft(e.target.value)} />
          <button type="submit" className="btn primary" disabled={busy || !draft.trim()}>
            {t('Send')}
          </button>
          <button type="button" className="btn" onClick={() => setTyping(false)}>
            {t('Cancel')}
          </button>
        </form>
      ) : (
        <div className="router-actions">
          {(line.options ?? []).slice(0, 3).map((o, i) => (
            <button key={o} type="button" className={`router-pill${i === 0 ? ' primary' : ''}`} disabled={busy} onClick={() => void send(o)}>
              {o}
            </button>
          ))}
          {!line.steer && (
            <button type="button" className="router-pill" disabled={busy} onClick={() => setTyping(true)}>
              {t('Answer…')}
            </button>
          )}
        </div>
      )}
      {error && <span className="router-result err">{error}</span>}
    </li>
  )
}

const DECISIONS = ['retry', 'continue', 'cancel'] as const
type Decision = (typeof DECISIONS)[number]

/**
 * A task blocked by a need that ended badly (#719, ttyld #772): an amber card
 * with the reason, the runs it waits on and their states, and Retry / Continue
 * / Cancel. The decision goes to ttyld (`POST /router/fanouts/{id}`); it
 * re-sends the line as `decided` (or `resolved` when the task moved on from
 * the CLI), which turns the buttons into the outcome.
 */
function Fanout({ bridge, workspace, line, mates }: { bridge: Bridge; workspace: number; line: RouterChatLine; mates: Map<string, MateView> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Set once the POST lands, before ttyld's re-sent line does.
  const [given, setGiven] = useState<Decision | null>(null)
  const decision = line.answer ?? given
  const closed = line.state === 'decided' || line.state === 'resolved' || decision !== null
  const decide = async (d: Decision) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await bridge.api('POST', fanoutPath(workspace, line.id), { decision: d })
      setGiven(d)
    } catch (e) {
      // 409: decided elsewhere; 404: the card is gone.
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  const waits = line.waits ?? []
  return (
    <li className="router-card router-alert router-fanout">
      <div className="router-card-head">
        <TalkIcon kind="fanout" state={closed ? 'done' : 'failed'} size={14} />
        <span title={new Date(line.created_at).toLocaleString()}>
          <b>{t('Blocked fanout')}</b>
          {line.run && ` · ${tagOf(line)}`} · {tn(waits.length, 'blocked on {n} run', 'blocked on {n} runs')}
        </span>
      </div>
      <p className="router-text">{line.text}</p>
      {waits.length > 0 && (
        <ul className="router-waits">
          {waits.map((w, i) => (
            <li key={w.task_id} className={`router-wait ${w.state}`} title={w.task}>
              <TalkIcon kind="delegate" state={w.state === 'failed' || w.state === 'canceled' ? 'failed' : w.state === 'completed' ? 'done' : 'waiting'} size={14} />
              <span className="router-run mono dim">{i + 1}/{waits.length}</span>
              <span className="router-task" title={runTagOf(w.run, w.run_tag)}>{w.task}</span>
              {w.mate_id && mates.get(w.mate_id) && <Tile mate={mates.get(w.mate_id)!} emoji={false} />}
              <span className="router-wait-state">{waitState(w.state)}</span>
            </li>
          ))}
        </ul>
      )}
      {closed ? (
        <p className="router-result dim">
          {line.state === 'resolved' && !decision ? t('Moved on without a decision') : t('You decided: {decision}', { decision: decisionWord(decision ?? '') })}
        </p>
      ) : (
        <div className="router-actions">
          {DECISIONS.map((d) => (
            <button key={d} type="button" className="router-pill" disabled={busy} onClick={() => void decide(d)}>
              {decisionAction(d)}
            </button>
          ))}
        </div>
      )}
      {error && <span className="router-result err">{error}</span>}
    </li>
  )
}

/** The fanout card's buttons say what they do to the run. */
const decisionAction = (d: Decision) => (d === 'retry' ? t('Retry the slice') : d === 'continue' ? t('Continue without it') : t('Cancel the run'))

const decisionWord = (d: string) => (d === 'retry' ? t('Retry') : d === 'continue' ? t('Continue') : d === 'cancel' ? t('Cancel') : d)

/** A needed task's crew state in a word. */
function waitState(state: string) {
  switch (state) {
    case 'completed':
      return t('Done')
    case 'failed':
      return t('Failed')
    case 'canceled':
      return t('Canceled')
    case 'blocked':
      return t('Blocked')
    case 'claimed':
      return t('Working')
    default:
      return t('Queued')
  }
}

/** What an owner line carried (#914), as chips: an image opens in the viewer, a file shows its name. */
function Attached({ bridge, files }: { bridge: Bridge; files: RouterChatAttachment[] }) {
  const list = useMemo<Attachment[]>(() => files.map((f) => ({ ...fromPath(f.path), ...(f.name ? { name: f.name } : {}), ...(f.kind ? { kind: f.kind } : {}), ...(f.size != null ? { size: f.size } : {}) })), [files])
  const images = useMemo(() => list.filter((a) => a.kind === 'image'), [list])
  const viewable = useMemo<ViewerImage[]>(() => images.map((a) => ({ name: a.name, title: a.path, load: () => preview(bridge, a.path) })), [bridge, images])
  const [viewing, setViewing] = useState<number | null>(null)
  return (
    <div className="inline-chips router-attached" aria-label={t('Attached')}>
      {list.map((a) => {
        const at = a.kind === 'image' ? images.indexOf(a) : -1
        return (
          <span key={a.path} className={`inline-chip ${a.kind}`} title={a.path}>
            <button type="button" className="inline-chip-open" disabled={at < 0} aria-label={t('Open {name}', { name: a.name })} onClick={() => setViewing(at)}>
              <Thumb bridge={bridge} a={a} />
              {a.kind !== 'image' && (
                <span className="inline-chip-name">
                  {a.name}
                  {sizeLabel(a) && <span className="dim"> {sizeLabel(a)}</span>}
                </span>
              )}
            </button>
          </span>
        )
      })}
      {viewing !== null && viewing >= 0 && <ImageViewer images={viewable} start={viewing} onClose={() => setViewing(null)} />}
    </div>
  )
}

function Words({ line, bridge, worked, mates, who, replyArtifacts, onOpen, onPull }: {
  worked?: number
  line: RouterChatLine
  bridge: Bridge
  mates: ReadonlyMap<number, MateView>
  /** The mate a delegated line is from, when ttyld named one this workspace knows. */
  who?: MateView
  replyArtifacts: ReplyArtifacts
  onOpen?: (id: string) => void
  onPull?: (repo: string, n: number) => void
}) {
  const owner = line.role === 'owner'
  // A mate's own words on a run it was handed (#1041): not the owner's, not the Captain's.
  const mate = authored(line)
  const pending = line.id.startsWith('pending:')
  const artifacts = owner ? sentArtifacts(line.attachments) : refArtifacts(line)
  const files = line.attachments?.filter((a) => !a.artifact || a.artifact_version == null) ?? []
  const from = mate ? whoName(line, who) : owner ? t('You') : t('Captain')
  return (
    <li id={lineId(line.id)} className={`router-line ${owner ? 'owner' : mate ? 'mate' : 'router'}${pending ? ' pending' : ''}`} title={`${from} ${new Date(line.created_at).toLocaleString()}`}>
      {mate && (
        <p className="router-from">
          {who && <Tile mate={who} emoji={false} />}
          <span className="router-who-name">{from}</span>
          {line.run && <span className="router-run mono dim">{tagOf(line)}</span>}
          <span className="router-time mono dim" title={new Date(line.created_at).toLocaleString()}>{hm(line.created_at)}</span>
        </p>
      )}
      {line.text && (owner ? (
        <p className="router-text">
          <CaptainText bridge={bridge} text={line.text} />
        </p>
      ) : (
        <div className="router-text router-text-md">
          <Reply text={line.text} fresh={false} refs={captainRefs({ bridge, mates, artifacts: replyArtifacts, refs: line.refs, onOpen, onPull })} className="router-md" />
        </div>
      ))}
      {owner && line.state === 'model_held' && (
        <p className="router-held" role="alert">
          {line.answer || t("This model isn't available on the current login.")}{' '}
          {t('This message waits here with its files and sends itself once you pick a model the Captain can use, or the provider is back.')}
        </p>
      )}
      {owner && files.length > 0 && <Attached bridge={bridge} files={files} />}
      <CaptainArtifacts bridge={bridge} artifacts={artifacts} />
      {worked !== undefined && <AiStatus state="done" elapsed={worked} className="mate-status" />}
    </li>
  )
}

function CodingTurn({ bridge, workspace, line, approvals, onOpen, reply }: {
  bridge: Bridge
  workspace: number
  line: RouterChatLine
  approvals: ApprovalView[]
  onOpen?: (id: string) => void
  reply: ReactNode
}) {
  const [changes, setChanges] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = line.state === 'running'
  const path = codingTurnPath(workspace, line.coding_turn!)
  const stop = async () => {
    setStopping(true)
    setError(null)
    try {
      await bridge.api('POST', `${path}/cancel`)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setStopping(false)
    }
  }
  return (
    <li id={lineId(line.id)} className="router-line router">
      {line.text && <div className="router-text router-text-md">{reply}</div>}
      <div className="router-tools-row">
        {active && <span className="dim">{t('The Captain is coding…')}</span>}
        {active && <button className="btn" disabled={stopping} onClick={() => void stop()}>{t('Stop')}</button>}
        <button className="btn" aria-expanded={changes} onClick={() => setChanges(!changes)}>{t('Changes')}</button>
        {line.mate_id && <button className="btn" onClick={() => onOpen ? onOpen(line.mate_id!) : void bridge.openBox(line.mate_id!)}>{t('Open coding session')}</button>}
      </div>
      {active && approvals.filter((approval) => approval.mate_id === line.mate_id).map((approval) => (
        <ApprovalCard key={approval.id} bridge={bridge} approval={approval} name={t('Captain')} keys={false} onDeny={() => {}} brief />
      ))}
      {changes && <ChangesTab bridge={bridge} readPath={`${path}/changes`} live={active} />}
      {error && <p className="router-error">{error}</p>}
    </li>
  )
}

/** The clock "Working · 4m" reads: read again when the lines change, ticking while a run works. */
function useNow(on: boolean, changed: string, every = 30_000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => setNow(Date.now()), [changed])
  useEffect(() => {
    if (!on) return
    const tick = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(tick)
  }, [on, every])
  return now
}

/** "12s" under a minute, then "4m": how long a consult has been out. */
const waited = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.floor(ms / 1000))}s` : lasted(ms))

/**
 * R2: the router searched the mates' memory for what you said. A chip with
 * the recall glyph, the mate the best hit is from, the query and the number
 * of hits: "🔍 → [pm] “queued writes” · 1 hit".
 */
function Recall({ line, mates }: { line: RouterChatLine; mates: Map<string, MateView> }) {
  const hits = Number(line.state) || 0
  const mate = line.to_label ? mateNamed(mates, line.to_label) : undefined
  return (
    <li className="router-recall">
      <span className="router-chip" title={new Date(line.created_at).toLocaleString()}>
        <TalkIcon kind="recall" state="done" size={12} />
        <span aria-hidden>→</span>
        {mate && <Tile mate={mate} emoji={false} />}
        <span>
          {'\u201c'}
          {line.text}
          {'\u201d'} · {tn(hits, '1 hit', '{n} hits')}
        </span>
      </span>
    </li>
  )
}

/**
 * R2: the router waiting on a mate it asked, in the chat itself: "Asking
 * review, <the question> · 12s  Stop · esc". ttyld sends the question, not a
 * reason (R2 shows a reason). Stop (K2) ends the asked mate's call and the
 * Captain goes on without its answer. It keeps its own clock so the panel
 * doesn't render each second.
 */
function Asking({ talk, mates, onStop }: { talk: LiveTalk; mates: Map<string, MateView>; onStop(): void }) {
  const mate = mates.get(talk.to_id)
  const now = useNow(true, talk.id, 1000)
  return (
    <li className="router-asking" aria-live="polite">
      <TalkIcon kind="consult" state="live" size={14} />
      <span className="router-asking-why">
        {t('Asking')}{' '}
        <span className="router-asking-who">
          {mate && <Tile mate={mate} emoji={false} />}
          <b>{shortLabel(talk.to_label)}</b>
        </span>
        {talk.summary ? `, ${talk.summary}` : ''} · {waited(now - talk.started_at)}
      </span>
      <button type="button" className="working-stop" onClick={onStop}>
        {t('Stop')} <span className="dim">· esc</span>
      </button>
    </li>
  )
}

/** The element id of a chat line, for the rail to scroll to. */
export const lineId = (id: string) => `router-line-${id}`

const flat = (s: string) => s.replace(/\s+/g, ' ').trim()

/** The router chat's turns for the rail: each thing the owner said, with the start of what came back before they spoke again. */
export function routerTurns(lines: RouterChatLine[]): RailTurn[] {
  const out: RailTurn[] = []
  lines.forEach((l, index) => {
    if (l.role === 'owner') out.push({ id: lineId(l.id), index, title: flat(l.text).slice(0, 160), summary: '', weight: 500 })
    else if (out.length && l.role === 'router' && l.kind !== 'task' && l.text.trim()) {
      const open = out[out.length - 1]!
      if (!open.summary) open.summary = flat(l.text).slice(0, 400)
      open.weight += l.text.length
    }
  })
  return out
}

/** The mate that holds (or last held) a run's claim, from its task line. */
export function holderOf(lines: RouterChatLine[], run: string | undefined, mates: Map<string, MateView>): MateView | undefined {
  if (!run) return undefined
  const task = [...lines].reverse().find((l) => l.kind === 'task' && l.run === run && l.mate_id)
  return task?.mate_id ? mates.get(task.mate_id) : undefined
}

/** A mate's name as a card says it. */
const mateName = (mates: Map<string, MateView>, id: string) => {
  const m = mates.get(id)
  return m ? label(m) : 'review'
}

const NO_ARTIFACTS: Map<string, ArtifactView> = new Map()

export function RouterPanel({
  bridge,
  workspace,
  name,
  mates = [],
  merges = [],
  focus = false,
  onFocused,
  onPeek,
  routerOnly = false,
  state,
  project,
  expanded = false,
  fill = expanded,
  pinned = true,
  focusMode = false,
  onKeys,
  onChatWith,
}: {
  bridge: Bridge
  workspace: number
  /** The workspace's name, after "router" in the header. */
  name?: string
  mates?: MateView[]
  /** The workspace's merge asks: each draws as the merge card, in time order. */
  merges?: MergeView[]
  /** Mod+0 asked for the caret in the field: one shot, so a remount (another workspace) leaves the caret where it is. */
  focus?: boolean
  onFocused?(): void
  /** Peek on a stuck run opens the mate holding its claim. */
  onPeek?(id: string): void
  /** Chat with is Router only (R2): the header says so, and the rail beside the chat lists the mates. */
  routerOnly?: boolean
  /** The daemon's state: with it the header opens the side panel (#767), the one a mate's box has (#1089). */
  state?: DaemonState
  /** The project it runs: its folders and repositories back the side panel's surfaces. */
  project?: WorkspaceView
  /** Expanded over the other panels (Mod+Shift+E, #915). */
  expanded?: boolean
  /** The panel has the whole window (expanded, or no boxes open): its lines sit in a centred column. */
  fill?: boolean
  /** In its own column, left of the boxes; else a panel among them, that hides and focuses with their keys (#1089). */
  pinned?: boolean
  /** Focus mode has it alone, in the middle. */
  focusMode?: boolean
  /** Whether the panel has the keyboard, so the window rings it and not a box. */
  onKeys?(keys: boolean): void
  /** Switches Chat with the other way for this workspace, as Mod+Shift+0 does (R6). */
  onChatWith?(): void
}) {
  const { lines, error, busy, pending, worked, say } = useRouterChat(bridge, workspace)
  const workspaceArtifacts = useCaptainArtifacts(bridge, workspace)
  const replyArtifacts = useMemo(() => captainReplyArtifacts(workspaceArtifacts?.values() ?? []), [workspaceArtifacts])
  const crewBounds = useCrewBounds(bridge, workspace)
  // The crew board behind the work strip: the same poll the Crew tab uses.
  const { board } = useCrewBoard(bridge, workspace)
  // Undo sits on the newest set, while ttyld can still put the previous bounds back.
  // Each mate's newest Captain change: it alone is a card, while it is new.
  const newestSteer = new Map((lines ?? []).filter((l) => l.kind === 'steer' && l.mate_id).map((l) => [l.mate_id!, l.id]))
  const lastSet = crewBounds.view?.can_undo ? [...(lines ?? [])].reverse().find((l) => l.kind === 'bounds' && l.state === 'set')?.id : undefined
  const end = useRef<HTMLLIElement>(null)
  const panel = useRef<HTMLElement>(null)
  // A Captain change arriving while the chat is open hands off with a sound; the history a load brings stays silent.
  const steersSeen = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!lines) return void (steersSeen.current = null)
    const ids = lines.filter((l) => l.kind === 'steer').map((l) => l.id)
    const seen = steersSeen.current
    steersSeen.current = new Set(ids)
    if (seen && ids.some((id) => !seen.has(id))) {
      const r = panel.current?.getBoundingClientRect()
      steerSound('handOff', r ? r.left + r.width / 2 : window.innerWidth / 2)
    }
  }, [lines])
  const field = () => panel.current?.querySelector<HTMLElement>('.inline-composer textarea')
  // The panel has the keyboard: it wears the focus ring, as a focused box does, and a drop with no known place lands here.
  const [keys, setKeys] = useState(false)
  useEffect(() => void onKeys?.(keys), [keys, onKeys])
  useEffect(() => () => void onKeys?.(false), [onKeys])
  const count = lines?.length ?? 0
  const runs = lines ? watching(lines) : 0
  // A line's state changing reads the clock again (the list is a new array each render).
  const byId = new Map(mates.map((m) => [m.id, m]))
  // Who the router is talking to this second: ttyld's own state (#874), not a guess (R2).
  const live = useLiveTalks(bridge, workspace)
  // The Captain's own talks (R1, R2): a mate asking a mate is not the Captain talking or waiting.
  const talking = talkingNow(live, workspace).filter((x) => x.from_id === 'router')
  const asking = talking.filter((x) => x.kind === 'consult')
  const consult = turnConsult(asking, pending?.id)
  // Stop (K2): ttyld ends the call, the talk and says so in the chat; a second stop is nothing.
  const stopAsking = (talk: LiveTalk) => void bridge.api('POST', consultCancelPath(workspace, talk.id)).catch(() => {})
  const now = useNow(runs > 0, lines ? lines.map((l) => `${l.id}:${l.state ?? ''}`).join() : '')
  // A run's tag as the chat names it (`LIN-73`), for the runs a row waits on.
  const tagged = useMemo(() => new Map((lines ?? []).filter((l) => l.run && l.run_tag).map((l) => [l.run!, l.run_tag!])), [lines])
  const tags = (run: string) => tagged.get(run) ?? runTagOf(run)
  // The mate peeked into from a card, and the row the mouse is over (Space peeks it).
  const [peek, setPeek] = useState<{ at: string; mate: string } | null>(null)
  const hover = useRef<{ at: string; mate: string } | null>(null)
  const peekAt = (at: string, mate: string | null) => setPeek((p) => (mate === null || (p?.at === at && p.mate === mate) ? null : { at, mate }))
  const peekFor: PeekFor = (at, mate, task, words = '', tag) =>
    peek?.at === at && mate && peek.mate === mate.id ? <InlinePeek bridge={bridge} mate={mate} tag={tag} task={task} words={words} onClose={() => setPeek(null)} onOpen={(id) => onPeek?.(id)} /> : null
  // The chat sticks to its newest line while you are at the bottom and lets go
  // when you scroll up, as a mate's box does (lib/follow.ts, #409).
  const list = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLOListElement>(null)
  const follow = useRef<Follow | null>(null)
  const [following, setFollowing] = useState(true)
  const ready = lines !== null
  useEffect(() => {
    const el = list.current
    if (!el) return
    const f = followBottom(el, inner.current, setFollowing)
    follow.current = f
    f.follow()
    return () => {
      f.dispose()
      follow.current = null
    }
  }, [ready])
  // "↓ N new below": what came in since you let go of the bottom.
  const [lastSeen, setLastSeen] = useState<string | null>(null)
  useEffect(() => setLastSeen(following ? null : (lines?.at(-1)?.id ?? null)), [following])
  const below = following || !lines ? 0 : newBelow(lines, lastSeen)
  const turns = useMemo(() => routerTurns(lines ?? []), [lines])
  const jump = (turn: RailTurn) => {
    follow.current?.release()
    const el = document.getElementById(turn.id)
    const scroller = list.current
    if (!el || !scroller) return
    scroller.scrollTo?.({ top: scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top, behavior: 'smooth' })
  }
  // What the owner did with a bounce, until ttyld's re-sent line says so itself.
  const [acted, setActed] = useState<Record<string, Pick<RouterChatLine, 'state' | 'answer'>>>({})
  const [bounceBusy, setBounceBusy] = useState(false)
  const [bounceError, setBounceError] = useState<{ id: string; text: string } | null>(null)
  const rows = useMemo(() => routerRows((lines ?? []).map((l) => (acted[l.id] && !l.state ? { ...l, ...acted[l.id] } : l))), [lines, acted])
  // The newest bounce the owner can act on: the keys and the Give pill are its.
  const bouncing = [...rows].reverse().find((r): r is Extract<typeof r, { kind: 'bounce' }> => r.kind === 'bounce' && r.live && !r.line.state)?.line
  const liveId = bouncing?.id
  const [stages, setStages] = useState<BounceStage[]>([])
  useEffect(() => {
    if (!liveId) return
    let on = true
    bridge
      .api<{ stages?: BounceStage[] }>('GET', `/v1/crew/debug?workspace=${workspace}&tail=1`)
      .then((d) => on && setStages(d?.stages ?? []))
      .catch(() => on && setStages([]))
    return () => void (on = false)
  }, [bridge, workspace, liveId])
  const give = bouncing ? giveTo(stages, bouncing.to_label, bouncing.run, bouncing.mate_id) : null
  const actBounce = async (line: RouterChatLine, a: BounceAction) => {
    if (!line.run) return
    if (a === 'open') return void bridge.showCrew(line.run)
    if (bounceBusy) return
    const to = a === 'give' ? give : null
    if (a === 'give' && !to) return
    setBounceBusy(true)
    setBounceError(null)
    try {
      if (to) await bridge.api('POST', reassignPath(line.run), { mate_id: to.mate_id })
      else await bridge.api('POST', holdPath(line.run), { held: a === 'pause' })
      setActed((m) => ({ ...m, [line.id]: to ? { state: 'reassigned', answer: to.label } : { state: a === 'pause' ? 'held' : 'resumed' } }))
    } catch (e) {
      setBounceError({ id: line.id, text: String((e as Error).message ?? e) })
    } finally {
      setBounceBusy(false)
    }
  }
  const owned = lines?.filter((l) => l.role === 'owner').length ?? 0
  // Saying something follows the chat again.
  useEffect(() => follow.current?.follow(), [owned])
  useEffect(() => {
    if (!focus) return
    field()?.focus()
    onFocused?.()
  }, [focus, onFocused])

  // What the owner said here, newest first, for ↑ in the empty line.
  const said = routerHistory(lines)
  const contextMates = mates.filter((m) => (m.workspace ?? 1) === workspace)
  const matesByNumber = new Map(contextMates.map((m) => [m.number, m]))
  // An approval belongs to this workspace when the mate waiting on it does.
  const contextIds = new Set(contextMates.map((m) => m.id))
  const contextApprovals = (state?.approvals ?? []).filter((a) => contextIds.has(a.mate_id))

  // The side panel (lib/panelHooks.ts): a mate's, with the project's own shells, folders and browser.
  const scope = captainScope(workspace)
  const artifacts = workspaceArtifacts ?? NO_ARTIFACTS
  const side = useSidePanel(bridge, scope, {
    runs: (id) => terms.termOf(id)?.exited === undefined && terms.termOf(id) !== null,
    release: (id) => releaseSurface(bridge, scope, terms, id),
    shown: () => terms.setTakesKeys(true),
  })
  const terms = usePanelTerms(bridge, scope, side.store, side.state)
  const arts = usePanelArtifacts(bridge, state ? contextMates.map((m) => m.id) : [], artifacts, side.store, false)
  const hiddenFiles = useHiddenFiles(`${scope}:${(project?.dirs ?? []).join(':')}`)
  const openPull = (repo: string, n: number) => side.show(pullTabId(repo, n))
  const onPull = state ? openPull : undefined
  const surfaces = panelSurfaces({
    bridge,
    panel: side,
    terms,
    workspace,
    mates: state?.mates ?? [],
    repo: project?.github?.[0] ?? contextMates.flatMap((m) => m.prs ?? []).at(-1)?.repo ?? null,
    files: hiddenFiles,
    to: {
      name: t('Captain'),
      send: async (text) => {
        if (!(await say(text))) throw new Error(t("Can't reach ttyld."))
      },
    },
    onLinked: () => side.show(DETAILS_TAB),
  })
  usePanelKeys(side, keys && !!state, {
    openTerm: terms.openTerm,
    canReopen: (id) => canReopen(id, artifacts, (x) => isPanelView(x) || parseSurfaceTab(x) != null || parsePullTab(x) != null),
  })
  // An artifact in the chat opens in the panel beside it, as one does in a mate's box.
  const openArt = useRef(arts.open)
  openArt.current = arts.open
  const inSide = !!state
  const chat = useMemo<Bridge>(() => (inSide ? { ...bridge, openArtifact: async (_mate, a) => openArt.current(a) } : bridge), [bridge, inSide])

  const [moreOpen, setMoreOpen] = useState(false)
  // Router only gives the chat the whole window already: nothing to expand over.
  const expandLabel = expanded ? t('Back to its place') : t('Expand over the others')
  const expandBtn = !routerOnly && (
    <button className={`icon-btn router-expand${expanded ? ' on' : ''}`} aria-label={expandLabel} aria-pressed={expanded} title={`${expandLabel} (${keyLabel('Mod+Shift+E')})`} onClick={() => bridge.toggleRouterExpand()}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
      </svg>
    </button>
  )
  const pinLabel = pinned ? t('Unpin the Captain') : t('Pin the Captain')
  const pinBtn = !routerOnly && (
    <button className="icon-btn router-pin" aria-label={pinLabel} title={pinLabel} onClick={() => bridge.toggleRouterPin()}>
      {pinned ? <PinOff size={14} strokeWidth={1.8} aria-hidden /> : <Pin size={14} strokeWidth={1.8} aria-hidden />}
    </button>
  )
  // The header's "…" and the side panel's hold the same commands.
  const commands = (close: () => void) => (
    <>
      {onChatWith && (
        <button role="menuitem" onClick={() => (close(), onChatWith())}>
          {routerOnly ? t('Mates and Captain') : t('Captain only')} <kbd className="key">{keyLabel('Mod+Shift+0')}</kbd>
        </button>
      )}
      {!routerOnly && (
        <button role="menuitem" onClick={() => (close(), bridge.toggleRouterExpand())}>
          {expandLabel} <kbd className="key">{keyLabel('Mod+Shift+E')}</kbd>
        </button>
      )}
      {!routerOnly && !pinned && (
        <button role="menuitem" onClick={() => (close(), void bridge.toggleFocus(captainScope(workspace)))}>
          {focusMode ? t('Leave focus mode') : t('Focus')} <kbd className="key">{keyLabel('Mod+Shift+F')}</kbd>
        </button>
      )}
      {!routerOnly && (
        <button role="menuitem" onClick={() => (close(), bridge.toggleRouterPin())}>
          {pinLabel}
        </button>
      )}
      {!routerOnly && (
        <button role="menuitem" onClick={() => (close(), bridge.hideRouter())}>
          {t('Hide the Captain')} <kbd className="key">{keyLabel('Mod+0')}</kbd>
        </button>
      )}
    </>
  )
  const moreMenu = (!routerOnly || onChatWith) && (
    <HeaderMenu
      open={moreOpen}
      setOpen={setMoreOpen}
      label={t('More')}
      title={t('More')}
      button={
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <circle cx="5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="19" cy="12" r="1.6" />
        </svg>
      }
    >
      {commands(() => setMoreOpen(false))}
    </HeaderMenu>
  )
  const sideOpen = side.state.open
  const sideBtn = state && (
    <button className={`icon-btn side-btn${sideOpen ? ' on' : ''}`} aria-label={t('Side panel')} aria-pressed={sideOpen} title={t('Side panel ({key})', { key: hint('panel-toggle')! })} onClick={side.toggle}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M12 4v16" />
      </svg>
    </button>
  )
  return (
    <section
      ref={panel}
      className={`router-panel${keys ? ' focused' : ''}${routerOnly ? ' only' : ''}${fill || !pinned ? ' expanded' : ''}${state ? side.hostClass : ''}`}
      style={{ '--panel-w': `${side.frame.width}px` } as CSSProperties}
      aria-label={t('Captain')}
      // A click anywhere in the panel gives it the keyboard, as a click in a box focuses the box:
      // WebKit leaves the keyboard where it was on plain text. A control keeps its own click,
      // and a drag still selects text.
      tabIndex={-1}
      onMouseDown={(e) => {
        const el = e.target as Element
        if (e.button === 0 && !el.closest?.('button, a[href], input, textarea, select, [contenteditable], [role=menu], [role=menuitem], [role=dialog], [role=alertdialog]') && !e.currentTarget.contains(document.activeElement)) e.currentTarget.focus({ preventScroll: true })
      }}
      // Esc stops a consult in flight before anything else in the panel uses it (K2).
      onKeyDownCapture={(e) => {
        const live = consult ?? asking.at(-1)
        if (live && matches(e, 'consult-stop')) {
          e.preventDefault()
          e.stopPropagation()
          stopAsking(live)
        }
      }}
      onFocus={() => setKeys(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setKeys(false)}
      onKeyDown={(e) => {
        if (!routerOnly && matches(e, 'box-expand')) return (e.preventDefault(), bridge.toggleRouterExpand())
        // Among the boxes, it goes by a box's keys.
        if (!pinned && (matches(e, 'box-hide') || matches(e, 'box-minimize'))) return (e.preventDefault(), bridge.hideRouter())
        if (!pinned && matches(e, 'box-focus')) return (e.preventDefault(), void bridge.toggleFocus(captainScope(workspace)))
        // Mod+] and Mod+[ open and close the side panel, as in a mate's box.
        if (state && !sideOpen && matches(e, 'box-side-next')) return (e.preventDefault(), side.toggle())
        if (state && sideOpen && matches(e, 'box-side-close')) return (e.preventDefault(), side.hide())
        // ⌥1–3 act on the newest bounce card: open the run, give it away, pause it.
        const pick = bouncing ? keyIndex(e, 'bounce-action') : -1
        if (bouncing && pick >= 0) {
          e.preventDefault()
          const a = BOUNCE_ACTIONS[pick]!
          if (a !== 'give' || give) void actBounce(bouncing, a)
          return
        }
        // Space peeks the delegation row under the cursor, unless a field has the caret; Esc closes the peek (R3).
        const el = e.target as HTMLElement
        if (e.key === ' ' && hover.current && !el.closest?.('textarea, input, button, [contenteditable]')) {
          e.preventDefault()
          peekAt(hover.current.at, hover.current.mate)
        } else if (e.key === 'Escape' && peek) {
          e.stopPropagation()
          setPeek(null)
        }
      }}
    >
      <div className={`box-row${side.frame.dragging ? ' splitting' : ''}`} ref={side.frame.row}>
      <div className="router-main">
      <header
        className="router-head"
        onMouseDown={(e) => {
          // A double-click on the header expands it, as a mate's box does.
          if (!routerOnly && e.detail === 2 && !(e.target as HTMLElement).closest('button, input')) bridge.toggleRouterExpand()
        }}
      >
        <RouterMark size={18} />
        <b>{t('Captain')}</b>
        <span className="router-sub dim">{name ? (routerOnly ? t('{name} · Captain only', { name }) : t('{name} · runs the crew', { name })) : routerOnly ? t('Captain only') : t('runs the crew')}</span>
        {talking.length > 0 ? (
          <span className="router-watch router-talking" aria-live="polite">
            {t('Talking to {who}', { who: [...new Set(talking.map((x) => shortLabel(x.to_label)))].join(', ') })}
          </span>
        ) : (
          <span className="router-watch dim">{runs > 0 ? tn(runs, 'Watching {n} run', 'Watching {n} runs') : ''}</span>
        )}
        <kbd className="router-key">{keyLabel('Mod+0')}</kbd>
        {/* R1 and R2 draw a bare header: its buttons show on hover, on focus, or while a menu is open. */}
        <span className="router-tools">
          {sideBtn}
          {pinBtn}
          {expandBtn}
          {moreMenu}
        </span>
      </header>
      {crewBounds.view?.bounds && <BoundsBar bounds={crewBounds.view.bounds} />}
      {/* This workspace's crew only: `mates` is every workspace's, and the
          daemon's approvals are app-wide, so both are narrowed here or the
          strip counts another project's work as this Captain's. */}
      <CaptainWork board={board} mates={contextMates} approvals={contextApprovals} merges={merges} onOpen={onPeek} />
      {lines === null ? (
        <p className="dim router-empty">{error ? t("Can't reach ttyld.") : ''}</p>
      ) : (
        <div className="router-body">
        <div className="router-scroll" ref={list}>
        {!routerOnly && <Roster bridge={bridge} workspace={workspace} mates={mates} lines={lines ?? []} onOpen={(id) => onPeek?.(id)} />}
        <ol className="router-lines" aria-live="polite" ref={inner}>
          {lines.length === 0 && <li className="dim router-empty">{t('Ask the Captain for work or an update. It codes what it can in this workspace itself and hands the rest to the crew.')}</li>}
          {withMerges(rows, merges).map((r) =>
            r.kind === 'merge' ? (
              <li key={r.id} className="router-merge">
                <MergeCard bridge={bridge} merge={r.merge} name={mateName(byId, r.merge.mate_id)} slim />
              </li>
            ) : r.kind === 'delegation' ? (
              <Delegation key={r.id} lines={r.lines} mates={byId} now={now} tags={tags} peekAt={peekAt} peekFor={peekFor} onHover={(row) => (hover.current = row)} />
            ) : r.kind === 'note' && r.line.kind === 'status' && r.line.state === 'proposal' ? (
              <ProposalCard key={r.line.id} bridge={bridge} workspace={workspace} line={r.line} mates={mates} onTime={hm} />
            ) : r.kind === 'note' && r.line.kind === 'status' && r.line.state === 'stuck' ? (
              <Alert key={r.line.id} bridge={bridge} line={r.line} holder={holderOf(lines, r.line.run, byId)} onPeek={onPeek} />
            ) : r.kind === 'note' ? (
              <Note key={r.line.id} line={r.line} who={holderOf(lines, r.line.run, byId)} />
            ) : r.kind === 'progress' ? (
              <Progress key={r.line.id} line={r.line} who={r.line.mate_id ? byId.get(r.line.mate_id) : holderOf(lines, r.line.run, byId)} />
            ) : r.kind === 'bounce' ? (
              <Bounce key={r.line.id} line={r.line} live={r.live} give={r.line.id === liveId ? give : null} busy={bounceBusy} error={bounceError?.id === r.line.id ? bounceError.text : null} onAct={(a) => void actBounce(r.line, a)} />
            ) : r.kind === 'answer' ? (
              <Answer key={r.line.id} line={r.line} mates={byId} talks={live} onOpen={(id) => onPeek?.(id)} peekAt={peekAt} peekFor={peekFor} />
            ) : r.kind === 'recall' ? (
              <Recall key={r.line.id} line={r.line} mates={byId} />
            ) : r.kind === 'ask' ? (
              <Ask key={r.line.id} bridge={bridge} workspace={workspace} line={r.line} mate={mateNamed(byId, r.line.from_label ?? '')} />
            ) : r.kind === 'bounds' && r.line.bounds && r.line.options?.length ? (
              <BoundsCard key={r.line.id} bridge={bridge} workspace={workspace} line={r.line} />
            ) : r.kind === 'bounds' ? (
              <BoundsLine key={r.line.id} line={r.line} time={hm(r.line.created_at)} undo={r.line.id === lastSet ? crewBounds.undo : undefined} />
            ) : r.kind === 'steer' ? (
              <SteerCard key={r.line.id} bridge={bridge} workspace={workspace} line={r.line} mate={r.line.mate_id ? byId.get(r.line.mate_id) : undefined} card={r.line.id === newestSteer.get(r.line.mate_id ?? '') && now - r.line.created_at < steerCardMs(r.line)} time={hm(r.line.created_at)} />
            ) : r.kind === 'fanout' ? (
              <Fanout key={r.line.id} bridge={bridge} workspace={workspace} line={r.line} mates={byId} />
            ) : r.line.coding_turn ? (
              <CodingTurn
                key={`${workspace}:${r.line.id}`}
                bridge={bridge}
                workspace={workspace}
                line={r.line}
                approvals={state?.approvals ?? []}
                onOpen={onPeek}
                reply={<Reply text={r.line.text} fresh={false} refs={captainRefs({ bridge: chat, mates: matesByNumber, artifacts: replyArtifacts, refs: r.line.refs, onOpen: onPeek, onPull })} className="router-md" />}
              />
            ) : (
              <Words worked={worked.get(r.line.id)} key={r.line.id} line={r.line} bridge={chat} mates={matesByNumber} who={r.line.mate_id ? byId.get(r.line.mate_id) : undefined} replyArtifacts={replyArtifacts} onOpen={onPeek} onPull={onPull} />
            ),
          )}
          {asking.filter((x) => x !== consult).map((x) => (
            <Asking key={x.id} talk={x} mates={byId} onStop={() => stopAsking(x)} />
          ))}
          {pending && (
            <li className="router-line router">
              <CaptainWorking key={pending.id} started={pending.line.created_at} consult={consult} onStop={() => consult && stopAsking(consult)} />
            </li>
          )}
          <li ref={end} aria-hidden className="router-end" />
        </ol>
        </div>
        <TurnRail turns={turns} scroller={list} onJump={jump} onScrub={() => follow.current?.release()} running={busy || runs > 0} />
        {below > 0 && (
          <button type="button" className="new-below" onClick={() => follow.current?.follow()}>
            <span aria-hidden>↓</span> {tn(below, '1 new below', '{n} new below')}
          </button>
        )}
        </div>
      )}
      {error && lines !== null && <p className="router-error">{error}</p>}
      <InlineComposer
        bridge={chat}
        captain={{ workspace, busy, mates: contextMates, history: said, say }}
        focused={keys}
      />
      {/* The bottom-right corner, as a box's: the Captain's model. */}
      <div className="box-meta">
        <PanelCorner bridge={bridge} mate={null} returnFocus={() => field()?.focus()} crew={{ bounds: crewBounds.view?.bounds ?? null, set: crewBounds.set }} />
      </div>
      </div>
      {sideOpen && state && (
        <CaptainPanel
          panel={side}
          bridge={bridge}
          state={state}
          workspace={workspace}
          name={name}
          runs={runs}
          mates={crewOf(contextMates, workspace)}
          artifacts={artifacts}
          arts={arts}
          surfaces={surfaces}
          refs={captainRefs({ bridge: chat, mates: matesByNumber, artifacts: replyArtifacts, onOpen: onPeek, onPull: openPull })}
          crewOn={project?.crew === true}
          say={(text) => say(text)}
          onOpenMate={onPeek}
          onOpenRef={(r) => openPull(r.repo, r.n)}
          overflow={commands}
        />
      )}
      </div>
    </section>
  )
}
