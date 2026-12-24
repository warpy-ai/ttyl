// The Board's Channels view (H7, frames B1 and B5): a channel per stage of
// the crew map, the Captain's asks, each mate's talk and mentions of you on
// the left; the channel's threads in the middle; the picked thread on the
// right, with its claim, its path through the map, what was said on it and
// a reply that lands in the holder's box at its next turn.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { agentOf, agentView } from '../lib/agents.ts'
import { boardThreads, channelKey, doneThreads, inChannel, runPath, useWorkspaceTalks, type Channel, type Post, type Thread, type ThreadState } from '../lib/board.ts'
import { useCrewBoard, useCrewEvents, waitWords, type CrewBoard } from '../lib/crew.ts'
import { hint, keyIndex } from '../lib/keys.ts'
import { useLiveTalks } from '../lib/talks.ts'
import type { MateView } from '../lib/types.ts'
import type { DaemonState } from '../lib/store.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { codeSpans, Unreachable } from './Crew.tsx'
import { holding } from './CrewRail.tsx'
import { RouterMark, TalkIcon, type TalkKind, type TalkState } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'
import './board.css'

const two = (n: number) => String(n).padStart(2, '0')
/** 14:52, as the log's lines read. */
export const hm = (at: number) => {
  const d = new Date(at)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}
/** m:ss left on a lease. */
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${two(s % 60)}`
}
/** 3m, 18m, 2h. */
const span = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000))
  return m < 60 ? t('{n}m', { n: m }) : t('{n}h', { n: Math.round(m / 60) })
}

/** The agent a mate runs, as a post names it: Claude, Codex, or the ACP agent's name. */
export function agentWord(m: MateView | undefined): string {
  const id = agentOf(m?.model_running || m?.model).id
  if (id === 'claude') return 'Claude'
  if (id === 'codex') return 'Codex'
  const a = agentView(id)
  return t('{agent} · ACP', { agent: a?.models[0]?.label ?? a?.label ?? id })
}

function stateWord(s: ThreadState): string {
  switch (s) {
    case 'claimed':
      return t('Claimed')
    case 'blocked':
      return t('Blocked')
    case 'failed':
      return t('Failed')
    case 'ready':
      return t('Ready')
    case 'waiting':
      return t('Waiting')
    case 'done':
      return t('Done')
  }
}

/** A thread's state as a pill: its dot, its word. */
export function StatePill({ state }: { state: ThreadState }) {
  return <span className={`bd-st ${state}`}>{stateWord(state)}</span>
}

/** The clock every second, for the lease. */
function useSeconds(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

/** What a thread's pills do, in the order of their keys (`board-action`). */
type Action = { id: string; words: string; run(): Promise<unknown> | void }

/** `focus`: a run to show first, as Talk opens it. */
export function BoardChannels({ bridge, state, workspace, focus = null }: { bridge: Bridge; state: DaemonState; workspace: number; focus?: string | null }) {
  const { board, error, at, retry } = useCrewBoard(bridge, workspace)
  const { events } = useCrewEvents(bridge, workspace)
  const talks = useWorkspaceTalks(bridge, workspace)
  const live = useLiveTalks(bridge, workspace)
  const now = useSeconds()
  const [channel, setChannel] = useState<Channel>({ kind: 'all' })
  const [which, setWhich] = useState<'open' | 'done'>('open')
  const [picked, setPicked] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const mates = state.mates.filter((m) => (m.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
  const byId = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  const name = (id: string) => (id === 'router' ? t('Captain') : byId.get(id)?.name || byId.get(id)?.role || id)
  const face = (id: string, size: number): ReactNode => {
    if (id === 'router') return <RouterMark size={size} />
    const m = byId.get(id)
    return m ? <span className="bd-face" style={{ '--size': `${size}px` } as React.CSSProperties}><Tile mate={m} n={workspace} emoji={false} /></span> : null
  }
  const log = events
  const open = useMemo(() => (board ? boardThreads(board, log, talks, live) : []), [board, log, talks, live])
  const done = useMemo(() => (board ? doneThreads(board, log, talks) : []), [board, log, talks])
  if (!board) return <div className="bd-channels">{error && <Unreachable at={at} retry={retry} />}</div>

  const list = inChannel(channel, open, done, which)
  const thread = list.find((x) => x.id === picked) ?? (focus ? list.find((x) => x.run === focus) : undefined) ?? list[0] ?? null
  const actions = thread ? threadActions(thread, bridge, name, setFailed) : []
  const onKeyDown = (e: ReactKeyboardEvent) => {
    // ⌥1–3 on the picked thread's row run its pills, in place of the home's tabs.
    const i = keyIndex(e.nativeEvent, 'board-action')
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')
    if (i < 0 || !row || row.dataset.thread !== thread?.id || !actions[i]) return
    e.preventDefault()
    e.stopPropagation()
    void actions[i]!.run()
  }
  const pick = (c: Channel) => (setChannel(c), setPicked(null))
  const on = (c: Channel) => channelKey(c) === channelKey(channel)
  const count = (c: Channel) => inChannel(c, open, done, 'open').length
  const asks = count({ kind: 'asks' })
  return (
    <div className="bd-channels" onKeyDown={onKeyDown}>
      <nav className="bd-side" aria-label={t('Channels')}>
        <h3>{t('Channels · one per stage')}</h3>
        <ChannelRow on={on({ kind: 'all' })} pick={() => pick({ kind: 'all' })} mark={<span className="bd-hash">#</span>} label={t('all runs')} n={count({ kind: 'all' })} />
        {board.stages.map((s) => (
          <ChannelRow key={s.stage} on={on({ kind: 'stage', stage: s.stage })} pick={() => pick({ kind: 'stage', stage: s.stage })} mark={<span className="bd-hash">#</span>} label={s.stage} n={count({ kind: 'stage', stage: s.stage })} />
        ))}
        <h3>{t('Captain')}</h3>
        <ChannelRow on={on({ kind: 'asks' })} pick={() => pick({ kind: 'asks' })} mark={<RouterMark size={16} />} label={t('your asks')} n={asks} ask={asks > 0} />
        <h3>{t('Mates · direct talk')}</h3>
        {mates.map((m) => {
          const held = holding(board, m.id)
          return (
            <ChannelRow
              key={m.id}
              on={on({ kind: 'mate', id: m.id })}
              pick={() => pick({ kind: 'mate', id: m.id })}
              mark={face(m.id, 16)}
              label={name(m.id)}
              end={held ? <span className="bd-ch-run"><i aria-hidden />{held.tag || held.run || held.stage}</span> : <span className="bd-ch-run">{t('idle')}</span>}
            />
          )
        })}
        <h3>{t('Following')}</h3>
        <ChannelRow on={on({ kind: 'mentions' })} pick={() => pick({ kind: 'mentions' })} mark={<span className="bd-hash">@</span>} label={t('mentions of you')} n={count({ kind: 'mentions' })} />
      </nav>
      <section className="bd-list" aria-label={t('Threads')}>
        <header className="bd-list-head">
          <b>
            <ChannelTitle channel={channel} board={board} name={name} />
          </b>
          <span className="dim bd-list-sub">{channelSub(channel, board, name)}</span>
          <span className="bd-seg" role="group" aria-label={t('Open or done')}>
            {(['open', 'done'] as const).map((w) => (
              <button key={w} type="button" className={which === w ? 'on' : ''} aria-pressed={which === w} onClick={() => (setWhich(w), setPicked(null))}>
                {w === 'open' ? t('Open') : t('Done')}
              </button>
            ))}
          </span>
        </header>
        {list.length ? (
          <ol>
            {list.map((x) => (
              <ThreadRow key={x.id} x={x} on={x.id === thread?.id} pick={() => setPicked(x.id)} face={face} name={name} />
            ))}
          </ol>
        ) : (
          <p className="dim bd-none">{which === 'open' ? t('Nothing open here.') : t('Nothing done here yet.')}</p>
        )}
      </section>
      <section className="bd-thread" aria-label={thread ? thread.title : t('Thread')}>
        {error && <Unreachable at={at} retry={retry} />}
        {failed && (
          <p className="bd-error" role="alert">
            {failed}
          </p>
        )}
        {thread ? (
          <ThreadView key={thread.id} x={thread} board={board} bridge={bridge} actions={actions} now={now} face={face} name={name} byId={byId} />
        ) : (
          <p className="dim bd-none">{t('Pick a thread to read it.')}</p>
        )}
      </section>
    </div>
  )
}

function ChannelRow({ on, pick, mark, label, n, ask, end }: { on: boolean; pick(): void; mark: ReactNode; label: string; n?: number; ask?: boolean; end?: ReactNode }) {
  return (
    <button type="button" className={`bd-ch${on ? ' on' : ''}`} aria-current={on || undefined} onClick={pick}>
      {mark}
      <span className="bd-ch-name">{label}</span>
      {end ?? <span className={`bd-ch-n${ask ? ' ask' : ''}`}>{n}</span>}
    </button>
  )
}

function ChannelTitle({ channel, name }: { channel: Channel; board: CrewBoard; name: (id: string) => string }) {
  switch (channel.kind) {
    case 'all':
      return <><span className="bd-hash">#</span> {t('all runs')}</>
    case 'stage':
      return <><span className="bd-hash">#</span> {channel.stage}</>
    case 'asks':
      return <>{t('your asks')}</>
    case 'mate':
      return <>{name(channel.id)}</>
    case 'mentions':
      return <><span className="bd-hash">@</span> {t('mentions of you')}</>
  }
}

/** Under a stage's name: its role and how many mates work it. */
function channelSub(c: Channel, board: CrewBoard, name: (id: string) => string): string {
  if (c.kind === 'stage') {
    const s = board.stages.find((x) => x.stage === c.stage)
    return s ? `${s.role} · ${tn(s.mates.length, '{n} mate', '{n} mates')}` : ''
  }
  if (c.kind === 'all') return tn(board.stages.length, '{n} stage', '{n} stages')
  if (c.kind === 'asks') return t('held for you')
  if (c.kind === 'mate') return t('what {mate} is part of', { mate: name(c.id) })
  return t('asks of you')
}

function flagChip(x: Thread): ReactNode {
  const f = x.flag
  if (!f) return null
  if (f.kind === 'ask') return <span className="bd-tag amber">{t('ask')}</span>
  if (f.kind === 'rework') return <span className="bd-tag amber">{t('rework')}</span>
  return <span className="bd-tag">{f.tags.length ? t('needs {runs}', { runs: f.tags.join(', ') }) : t('needs')}</span>
}

/** The newest thing said on it, as its row's last line. */
function lastLine(x: Thread, name: (id: string) => string): ReactNode {
  if (x.state === 'blocked' || x.state === 'failed') return x.task?.block_reason ?? (x.state === 'failed' ? t('It failed. It waits until you pick.') : t('Needs you.'))
  if (x.state === 'waiting' && x.flag?.kind === 'needs') return t('Needs {runs}. Ready the moment it is done', { runs: x.flag.tags.join(', ') })
  const p = [...x.posts].reverse().find((p) => p.type === 'said' || p.type === 'talk' || p.type === 'handoff' || p.type === 'routed')
  if (!p) return x.queued?.prefer ? t('Offered first to {mate}', { mate: name(x.queued.prefer) }) : t('Queued')
  if (p.type === 'routed') return t('The Captain queued it in #{stage}', { stage: p.stage })
  const who = <b className="ink">{name(p.by)}</b>
  if (p.type === 'talk') return tx('{who} asked {mate}: {text}', { who, mate: name(p.to), text: p.text })
  if (p.type === 'handoff') return tx('{who} handed it to #{stage}', { who, stage: p.stage })
  return <>{who} {p.text}</>
}

function ThreadRow({ x, on, pick, face, name }: { x: Thread; on: boolean; pick(): void; face: (id: string, size: number) => ReactNode; name: (id: string) => string }) {
  const people = x.holder && !x.faces.includes(x.holder) ? [...x.faces, x.holder] : x.faces
  return (
    <li>
      <button type="button" className={`bd-row${on ? ' on' : ''}`} data-row data-thread={x.id} aria-current={on || undefined} onClick={pick} onFocus={pick}>
        <span className="bd-row-top">
          <StatePill state={x.state} />
          <span className="mono dim bd-small">{x.tag}</span>
          {flagChip(x)}
          {x.at > 0 && <span className="mono dim bd-small bd-at">{hm(x.at)}</span>}
        </span>
        <b className="bd-row-title">{x.title}</b>
        <span className="bd-row-foot">
          <span className="dim bd-row-line">{lastLine(x, name)}</span>
          <span className="bd-faces">{people.slice(-3).map((id) => <span key={id}>{face(id, 16)}</span>)}</span>
          <span className="mono dim bd-small bd-count">{x.posts.length}</span>
        </span>
      </button>
    </li>
  )
}

/** The pills a thread offers: a claim's Peek and Release, a blocked task's decisions. */
function threadActions(x: Thread, bridge: Bridge, name: (id: string) => string, failed: (e: string | null) => void): Action[] {
  const act = (f: () => Promise<unknown>) => async () => {
    try {
      failed(null)
      await f()
    } catch (e) {
      failed(String((e as Error).message ?? e))
    }
  }
  if (x.state === 'claimed' && x.holder) {
    const holder = x.holder
    return [
      {
        id: 'peek',
        words: t('Peek {mate}', { mate: name(holder) }),
        run: act(async () => {
          if (holder === 'router') return bridge.showRouter()
          await bridge.hideCrew()
          await bridge.openBox(holder, { focus: true })
        }),
      },
      { id: 'release', words: t('Release'), run: act(() => bridge.api('POST', `/v1/runs/${encodeURIComponent(x.run)}/release`)) },
    ]
  }
  if (x.task && x.task.block_kind === 'needs_failed') {
    const decide = (decision: string) => act(() => bridge.api('POST', `/v1/crew/tasks/${encodeURIComponent(x.task!.id)}/decide`, { decision }))
    return [
      { id: 'retry', words: t('Retry'), run: decide('retry') },
      { id: 'continue', words: t('Continue without it'), run: decide('continue') },
      { id: 'cancel', words: t('Cancel the run'), run: decide('cancel') },
    ]
  }
  return []
}

function ThreadView({ x, board, bridge, actions, now, face, name, byId }: { x: Thread; board: CrewBoard; bridge: Bridge; actions: Action[]; now: number; face: (id: string, size: number) => ReactNode; name: (id: string) => string; byId: Map<string, MateView> }) {
  const path = runPath(x, board, now)
  const stream = useRef<HTMLOListElement>(null)
  // New posts arrive at the foot: keep the newest in view.
  useEffect(() => {
    const el = stream.current
    if (el) el.scrollTop = el.scrollHeight
  }, [x.posts.length])
  return (
    <>
      <header className="bd-th-head">
        <p className="bd-th-title">
          <span className="mono dim">{x.tag}</span>
          <b>{x.title}</b>
          <StatePill state={x.state} />
        </p>
        <p className="bd-th-meta">
          {x.holder && (
            <span>
              {face(x.holder, 16)}
              {tx('{mate} holds it · {agent}', { mate: <b className="ink">{name(x.holder)}</b>, agent: x.holder === 'router' ? t('Captain') : agentWord(byId.get(x.holder)) })}
            </span>
          )}
          {x.lease?.wait && <span title={x.lease.wait.note}>{waitWords(x.lease.wait.on)}</span>}
          {!x.lease?.wait && x.lease?.lease_until !== undefined && (
            <span>
              <TalkIcon kind="stuck" size={12} title={t('Lease')} />
              {tx('lease renews in {left}', { left: <span className="mono ink">{clock(x.lease.lease_until - now)}</span> })}
            </span>
          )}
          {x.lease?.epoch !== undefined && <span className="mono">{t('epoch {n}', { n: x.lease.epoch })}</span>}
          {x.unblocks.length > 0 && <span>{tx('unblocks {runs}', { runs: <span className="mono ink">{x.unblocks.join(', ')}</span> })}</span>}
          {x.queued && <span>{x.queued.prefer ? t('offered first to {mate}', { mate: name(x.queued.prefer) }) : t('queued {when}', { when: span(now - x.queued.enqueued_at) })}</span>}
          {actions.length > 0 && (
            <span className="bd-pills">
              {actions.map((a, i) => (
                <button key={a.id} type="button" className="router-pill" title={hint('board-action', i)} onClick={() => void a.run()}>
                  <kbd className="key">{hint('board-action', i)}</kbd>
                  {a.words}
                </button>
              ))}
            </span>
          )}
        </p>
      </header>
      {path.length > 0 && (
        <div className="bd-path">
          {path.map((s) => (
            <div key={s.stage} className={`bd-stop ${s.state}`}>
              <span className="bd-stop-top">
                <span className="bd-hash">#</span>
                <b>{s.stage}</b>
                <span className="mono dim bd-small bd-at">{s.ms !== null ? span(s.ms) : ''}</span>
              </span>
              <span className="bd-stop-who">
                {s.state === 'next' ? (
                  <>
                    <TalkIcon kind="done" size={12} title={t('Guard')} />
                    {s.guard ?? t('no guard')}
                  </>
                ) : (
                  <>
                    {s.by && face(s.by, 14)}
                    <span className={s.state === 'now' ? 'bd-now' : ''}>{s.state === 'now' ? t('{mate} · now', { mate: s.by ? name(s.by) : t('queued') }) : t('{mate} · done', { mate: s.by ? name(s.by) : '' })}</span>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
      <ol className="bd-posts" ref={stream}>
        {x.posts.map((p) => (
          <PostRow key={p.id} p={p} face={face} name={name} byId={byId} />
        ))}
      </ol>
      <Reply bridge={bridge} x={x} name={name} mates={[...byId.values()]} />
    </>
  )
}

/** A talk chip on a post: the kind's glyph, the arrow, and where it went. */
function Chip({ kind, state, back, to }: { kind: TalkKind; state: TalkState; back?: boolean; to: ReactNode }) {
  return (
    <span className="bd-chip">
      <TalkIcon kind={kind} state={state} size={12} />
      <span className="bd-chip-arrow" aria-hidden>
        {back ? '←' : '→'}
      </span>
      {to}
    </span>
  )
}

function PostRow({ p, face, name, byId }: { p: Post; face: (id: string, size: number) => ReactNode; name: (id: string) => string; byId: Map<string, MateView> }) {
  const time = <span className="mono dim bd-small bd-at">{hm(p.at)}</span>
  const say = (by: string, sub: ReactNode, chip: ReactNode, body: ReactNode, foot?: ReactNode) => (
    <li className="bd-post">
      {face(by, 28)}
      <div>
        <p className="bd-post-head">
          <b>{name(by)}</b>
          <span className="dim">{sub}</span>
          {chip}
          {time}
        </p>
        <p className="bd-post-body">{body}</p>
        {foot && <p className="dim bd-post-foot">{foot}</p>}
      </div>
    </li>
  )
  const via = (id: string) => (id === 'router' ? t('the Captain') : t('via {agent}', { agent: agentWord(byId.get(id)) }))
  const note = (kind: TalkKind, state: TalkState, body: ReactNode, tone = '') => (
    <li className={`bd-note${tone ? ` ${tone}` : ''}`}>
      <TalkIcon kind={kind} state={state} size={12} />
      <span>{body}</span>
      {time}
    </li>
  )
  const who = (id: string | null) => (id ? <b className="ink">{name(id)}</b> : <b className="ink">{t('ttyld')}</b>)
  switch (p.type) {
    case 'routed':
      return say('router', t('from your ask in the Captain chat'), <Chip kind="delegate" state="done" to={<span>{p.stage}</span>} />, tx('Queued in {stage}: “{task}”', { stage: <b className="ink">#{p.stage}</b>, task: p.task }))
    case 'handoff':
      return say(
        p.by,
        via(p.by),
        <Chip kind={p.back ? 'bounce' : 'handoff'} state={p.back ? 'waiting' : 'done'} back={p.back} to={<span>{p.stage}</span>} />,
        codeSpans(p.task),
        p.edge ? [t('edge {n} of {of}', { n: p.edge.n, of: p.edge.of }), p.edge.when ? t('when “{rule}”', { rule: p.edge.when }) : null, p.edge.guard ? t('guard {guard}', { guard: p.edge.guard }) : t('no guard')].filter(Boolean).join(' · ') : undefined,
      )
    case 'claim':
      return note(
        'fanout',
        'live',
        p.waited !== null
          ? tx('{mate} took it in #{stage} · it waited {wait} in the queue', { mate: who(p.by), stage: p.stage, wait: span(p.waited) })
          : tx('{mate} took it in #{stage}', { mate: who(p.by), stage: p.stage }),
      )
    case 'said':
      return say(p.by, via(p.by), null, codeSpans(p.text))
    case 'talk':
      return say(
        p.by,
        via(p.by),
        <Chip kind={p.kind} state={p.live ? 'live' : p.ok ? 'done' : 'failed'} to={<>{face(p.to, 14)}<span>{name(p.to)}</span></>} />,
        p.kind === 'read_box' ? t('Read {mate}’s box', { mate: name(p.to) }) : codeSpans(p.text),
      )
    case 'clash':
      return note('ask', 'waiting', tx('{clash} · {text}', { clash: <b className="bd-amber">{t('File clash')}</b>, text: <>{codeSpans(p.text)}</> }), 'clash')
    case 'event':
      return note(p.kind === 'merge' ? 'merge' : p.kind === 'claim_done' ? 'done' : p.kind === 'ask' ? 'ask' : 'helper', p.kind === 'claim_lost' || p.kind === 'guard_failed' ? 'failed' : 'done', <>{who(p.by)} {codeSpans(p.text)}</>)
  }
}

/** The thread's reply: to the mate that holds it, at its next turn; @name brings in another. */
function Reply({ bridge, x, name, mates }: { bridge: Bridge; x: Thread; name: (id: string) => string; mates: MateView[] }) {
  const [text, setText] = useState('')
  const [said, setSaid] = useState<string | null>(null)
  const holder = x.holder && x.holder !== 'router' ? x.holder : null
  const send = async () => {
    const words = text.trim()
    if (!words || !holder) return
    const named = [...words.matchAll(/@([\w-]+)/g)].flatMap((m) => mates.find((c) => c.name?.toLowerCase() === m[1]!.toLowerCase())?.id ?? [])
    try {
      await bridge.api('POST', '/v1/messages', { targets: { ids: [...new Set([holder, ...named])] }, text: words, via: 'box' })
      setText('')
      setSaid(t('Sent to {mate}', { mate: name(holder) }))
    } catch (e) {
      setSaid(String((e as Error).message ?? e))
    }
  }
  return (
    <label className="bd-reply">
      <input
        value={text}
        disabled={!holder}
        placeholder={holder ? t('Reply in the thread · it lands in {mate}’s box at its next turn · @ to bring in a mate', { mate: name(holder) }) : t('No mate holds it now · ask the Captain about it')}
        aria-label={t('Reply in the thread')}
        onChange={(e) => (setText(e.target.value), setSaid(null))}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          void send()
        }}
      />
      {said && <span className="dim bd-small">{said}</span>}
      <kbd className="bd-kbd">↵</kbd>
    </label>
  )
}
