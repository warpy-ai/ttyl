// The Project home's Board tab (H7; frames B1–B5): Channels, Tasks, Talk
// and For You, switched from the right of the home's tab row. Tasks lays every run out by its claim state from
// `GET /v1/crew/debug`: Waiting (tasks that need another), Ready (the queue
// in drain order), Claimed (the leases, ticking down) and Blocked, then the
// crew log below. A Claimed card opens the mate that holds it. Channels,
// Talk and For You say what comes next until they land.

import { useEffect, useState, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useCrewBoard, useCrewEvents, type CrewBoard, type CrewLease, type CrewQueued, type CrewTask } from '../lib/crew.ts'
import { label, type DaemonState } from '../lib/store.ts'
import { BoardChannels } from './BoardChannels.tsx'
import { BoardTalk } from './BoardTalk.tsx'
import { t, tn } from '../lib/i18n/index.ts'
import { CrewOff, Stream, Unreachable } from './Crew.tsx'
import { RouterMark } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'

export const BOARD_VIEWS = ['channels', 'tasks', 'talk', 'you'] as const
export type BoardView = (typeof BOARD_VIEWS)[number]
const BOARD_KEY = 'ttyl.home.board'

const viewName = (v: BoardView) => (v === 'channels' ? t('Channels') : v === 'tasks' ? t('Tasks') : v === 'talk' ? t('Talk') : t('For You'))
const viewNext = (v: BoardView) =>
  v === 'channels' ? t('A channel per stage, with what its mates post there.') : v === 'talk' ? t('Who talks to whom, as it happens.') : t('What waits on you: asks, merges and blocked work.')

const HOUR = 3_600_000
const mins = (ms: number) => Math.max(1, Math.round(ms / 60_000))
const two = (n: number) => String(n).padStart(2, '0')
/** m:ss left on a lease. */
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${two(s % 60)}`
}
const hours = (ms: number) => `${Math.floor(ms / HOUR)}h ${two(Math.floor((ms % HOUR) / 60_000))}m`

/** The Board's view, kept across visits: Channels the first time. */
export function useBoardView(): [BoardView, (v: BoardView) => void] {
  const [view, setView] = useState<BoardView>(() => {
    try {
      const v = localStorage.getItem(BOARD_KEY)
      return (BOARD_VIEWS as readonly string[]).includes(v ?? '') ? (v as BoardView) : 'channels'
    } catch {
      return 'channels'
    }
  })
  return [
    view,
    (v) => {
      setView(v)
      try {
        localStorage.setItem(BOARD_KEY, v)
      } catch {
        // No storage: the pick lasts until the home closes.
      }
    },
  ]
}

/** The Board's views, at the right of the home's tab row (B1–B5). */
export function BoardSwitch({ view, onView }: { view: BoardView; onView(v: BoardView): void }) {
  return (
    <span className="crew-seg home-board-seg" role="group" aria-label={t('Board views')}>
      {BOARD_VIEWS.map((v) => (
        <button key={v} type="button" aria-pressed={v === view} className={v === view ? 'on' : ''} onClick={() => onView(v)}>
          {viewName(v)}
        </button>
      ))}
    </span>
  )
}

export function HomeBoard({ bridge, state, workspace, crewOn, view, onView }: { bridge: Bridge; state: DaemonState; workspace: number; crewOn: boolean; view: BoardView; onView?(v: BoardView): void }) {
  // A run opened from Talk (an edge's row): Channels shows its thread.
  const [focus, setFocus] = useState<string | null>(null)
  return (
    <div className={`home-board${crewOn && view !== 'tasks' ? ' full' : ''}`}>
      {!crewOn ? (
        <CrewOff bridge={bridge} workspace={workspace} on={() => {}} />
      ) : view === 'tasks' ? (
        <Tasks bridge={bridge} state={state} workspace={workspace} />
      ) : view === 'channels' ? (
        <BoardChannels bridge={bridge} state={state} workspace={workspace} focus={focus} />
      ) : view === 'talk' ? (
        <BoardTalk bridge={bridge} state={state} workspace={workspace} onOpen={(run) => (setFocus(run), onView?.('channels'))} />
      ) : (
        <div className="home-board-next">
          <b>{t('Coming next')}</b>
          <p className="dim">{viewNext(view)}</p>
        </div>
      )}
    </div>
  )
}

/** The clock, every second, for the leases' countdowns. */
function useSeconds(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function Tasks({ bridge, state, workspace }: { bridge: Bridge; state: DaemonState; workspace: number }) {
  const { board, error, at, retry } = useCrewBoard(bridge, workspace)
  const { events, error: logDown } = useCrewEvents(bridge, workspace)
  const [stage, setStage] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const now = useSeconds()
  const byId = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  const name = (id: string) => (id === 'router' ? t('Captain') : byId.get(id) ? label(byId.get(id)!) : id)
  const face = (id: string): ReactNode => {
    if (id === 'router') return <RouterMark size={18} />
    const m = byId.get(id)
    return m ? <Tile mate={m} n={workspace} emoji={false} /> : null
  }
  const openMate = async (id: string) => {
    try {
      if (id === 'router') return bridge.showRouter()
      await bridge.hideCrew()
      bridge.setTarget([{ kind: 'mate', id }])
      await bridge.openBox(id, { focus: true })
    } catch (e) {
      setFailed(String((e as Error).message ?? e))
    }
  }

  if (!board) return <div className="home-board-tasks">{error && <Unreachable at={at} retry={retry} />}</div>
  const cols = columns(board, stage)
  const tags = runTags(board)
  const tag = (run: string) => tags.get(run) ?? run
  const where = (run: string, s: string) => (
    <span className="home-board-where">
      <span className="home-board-run">{tag(run)}</span>
      <span className="dim"># {s}</span>
    </span>
  )
  const taskText = new Map((board.tasks ?? []).map((x) => [x.id, x.task]))
  return (
    <div className="home-board-tasks">
      {error && <Unreachable at={at} retry={retry} />}
      {failed && (
        <p className="home-board-error" role="alert">
          {failed}
        </p>
      )}
      <div className="home-board-head">
        <h3>
          {t('Tasks')} <span className="dim">{t('every run, by its claim state')}</span>
        </h3>
        <div className="home-board-chips" role="group" aria-label={t('Filter by stage')}>
          {[null, ...board.stages.map((s) => s.stage)].map((s) => (
            <button key={s ?? ''} type="button" className={`home-board-chip${s === stage ? ' on' : ''}`} aria-pressed={s === stage} onClick={() => setStage(s)}>
              {s ?? t('All stages')}
            </button>
          ))}
        </div>
      </div>
      <div className="home-board-cols">
        <Column title={t('Waiting')} why={t('A task it needs isn’t done yet.')} n={cols.waiting.length}>
          {cols.waiting.map((x) => {
            const needs = x.needs.flatMap((id) => taskText.get(id) ?? [])
            return (
              <li key={x.id} className="home-board-card" data-row tabIndex={-1}>
                {where(x.run, x.stage)}
                <span className="home-board-chipline">
                  <span className="home-board-tag">{tn(x.needs.length, 'needs 1 task', 'needs {n} tasks')}</span>
                </span>
                <span className="home-board-task">{x.task}</span>
                <span className="dim home-board-line">{needs.length ? t('Ready when {tasks} is done', { tasks: needs.join(', ') }) : t('Ready when what it needs is done')}</span>
              </li>
            )
          })}
        </Column>
        <Column title={t('Ready')} why={t('In drain order: rework, then needs, then new.')} n={cols.ready.length}>
          {cols.ready.map((q) => (
            <li key={`${q.stage} ${q.run} ${q.enqueued_at}`} className="home-board-card" data-row tabIndex={-1}>
              {where(q.run, q.stage)}
              <span className="home-board-chipline">
                <span className={`home-board-tag ${q.kind}`}>{kindWord(q.kind)}</span>
              </span>
              <span className="home-board-task">{q.task}</span>
              <span className="dim home-board-line">{readyLine(q, name, now)}</span>
            </li>
          ))}
        </Column>
        <Column title={t('Claimed')} why={t('Each claim is a lease. ttyld renews it during a turn.')} n={cols.claimed.length}>
          {cols.claimed.map((l) => (
            <li key={`${l.stage} ${l.run} ${l.mate_id}`}>
              <button type="button" className="home-board-card home-board-claim" data-row title={t('Open {mate}', { mate: name(l.mate_id) })} onClick={() => void openMate(l.mate_id)}>
                {where(l.run, l.stage)}
                {l.task && <span className="home-board-task">{l.task}</span>}
                <span className="home-board-holder">
                  {face(l.mate_id)}
                  <span className="home-board-mate">{name(l.mate_id)}</span>
                  {l.lease_until !== undefined && <span className="dim home-board-lease">{t('{left} · ep {epoch}', { left: clock(l.lease_until - now), epoch: l.epoch ?? 0 })}</span>}
                </span>
                {!!l.claimed_at && now - l.claimed_at >= HOUR && <span className="dim home-board-line">{t('Held {time}', { time: hours(now - l.claimed_at) })}</span>}
              </button>
            </li>
          ))}
        </Column>
        <Column title={t('Blocked')} why={t('Held for a person. The Captain brings it to you.')} n={cols.blocked.length}>
          {cols.blocked.map((x) => (
            <li key={x.id} className="home-board-card" data-row tabIndex={-1}>
              {where(x.run, x.stage)}
              <span className="home-board-chipline">
                <span className="home-board-tag bad">{x.block_kind ?? x.state}</span>
              </span>
              <span className="home-board-task">{x.task}</span>
              {x.block_reason && <span className="dim home-board-line">{x.block_reason}</span>}
            </li>
          ))}
        </Column>
      </div>
      <section className="home-board-log" aria-label={t('In the background')}>
        <h3 className="home-board-sub">
          {t('In the background')} <span className="dim">· {t('what ttyld does for the crew')}</span>
        </h3>
        <Stream events={events} who={name} live={!logDown} mateOf={(id) => byId.get(id)} tag={tag} />
      </section>
    </div>
  )
}

function Column({ title, why, n, children }: { title: string; why: string; n: number; children: ReactNode }) {
  return (
    <section className="home-board-col" aria-label={title}>
      <header>
        <b>{title}</b>
        <span className="dim home-board-count">{n}</span>
      </header>
      <p className="dim home-board-why">{why}</p>
      {n ? <ol>{children}</ol> : <p className="dim home-board-none">{t('None')}</p>}
    </section>
  )
}

/** The board's work by claim state, in `stage` alone when one is picked. */
function columns(board: CrewBoard, stage: string | null): { waiting: CrewTask[]; ready: CrewQueued[]; claimed: CrewLease[]; blocked: CrewTask[] } {
  const keep = <T extends { stage: string }>(xs: T[]) => (stage === null ? xs : xs.filter((x) => x.stage === stage))
  const tasks = keep(board.tasks ?? [])
  return {
    waiting: tasks.filter((x) => x.state === 'waiting'),
    ready: keep(board.queue),
    claimed: keep(board.leases ?? []),
    blocked: tasks.filter((x) => x.state === 'blocked' || x.state === 'failed'),
  }
}

/** Each run's tag, as the queue and the leases carry it; tasks carry only the run. */
function runTags(board: CrewBoard): Map<string, string> {
  return new Map([...board.queue, ...(board.leases ?? [])].flatMap((x) => (x.run_tag ? [[x.run, x.run_tag] as const] : [])))
}

function kindWord(kind: string): string {
  return kind === 'rework' ? t('rework') : kind === 'needs' ? t('needs') : t('new')
}

/** Who it is offered to first while that lasts, else how long it has waited. */
function readyLine(q: CrewQueued, name: (id: string) => string, now: number): string {
  if (q.prefer && q.prefer_until && q.prefer_until > now) return t('Offered to {mate} first, {n} min left', { mate: name(q.prefer), n: mins(q.prefer_until - now) })
  return t('Waiting {n} min', { n: mins(Math.max(0, now - q.enqueued_at)) })
}
