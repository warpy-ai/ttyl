// The Board's For You view (H7, frame B4): what the crew's events mean to
// one mate, as ttyld's feed scores them. Urgent items reach it as its next
// message, the digest rides its next turn, the rest is held with a reason.
// Beside it: every signal behind the top item's score, and the words that
// last reached the mate. `You` is the owner's own feed, scored on what
// needs a person, which the Captain brings and nothing sends.

import { useState, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { heldLabel, OWNER_FEED, reasonLine, scoreText, useCrewBoard, useCrewFeed } from '../lib/crew.ts'
import type { DaemonState } from '../lib/store.ts'
import type { FeedItem } from '../lib/types.ts'
import { t, tx } from '../lib/i18n/index.ts'
import { agentWord, hm } from './BoardChannels.tsx'
import { codeSpans, Unreachable } from './Crew.tsx'
import { holding } from './CrewRail.tsx'
import { TalkIcon, type TalkKind, type TalkState } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'
import './board.css'

/** How many mates B4's feed picker names; past it, chips go tile-only but the picked one. */
export const NAMED_CHIPS = 5

/** The factors of a score, in the order the breakdown lists them. */
const FACTORS = ['file', 'run', 'mention', 'reference', 'stage', 'words'] as const
const factorWord = (f: string) =>
  ({ file: t('file clash'), run: t('own run'), mention: t('mention'), reference: t('reference'), stage: t('same stage'), words: t('task words'), owner: t('needs the owner') })[f] ?? f

/** An item's glyph, by the event it is. */
function glyph(i: FeedItem): TalkKind {
  if (i.reason_code === 'file_clash' || i.kind === 'lane_clash') return 'ask'
  switch (i.kind) {
    case 'handoff':
      return 'handoff'
    case 'claim':
    case 'claim_done':
      return 'fanout'
    case 'merge':
      return 'merge'
    case 'ci':
      return 'done'
    case 'reply':
      return 'answer'
    case 'status':
      return 'helper'
    case 'needs_ready':
    case 'needs_failed':
      return 'stuck'
    case 'claim_lost':
    case 'guard_failed':
    case 'requeue':
      return 'bounce'
    default:
      return 'ask'
  }
}

/** Amber for what went wrong or clashes, blue for the rest of what is urgent, quiet for the digest. */
function tone(i: FeedItem, urgent: boolean): TalkState {
  const code = i.reason_code ?? ''
  if (['file_clash', 'lane_clash', 'claim_lost', 'guard_failed', 'claim_refused', 'needs_failed', 'asks_you', 'decide', 'ci_red'].includes(code)) return 'waiting'
  return urgent ? 'live' : 'done'
}

export function BoardForYou({ bridge, state, workspace }: { bridge: Bridge; state: DaemonState; workspace: number }) {
  const { board } = useCrewBoard(bridge, workspace)
  const mates = state.mates.filter((m) => (m.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
  const busy = mates.find((m) => holding(board, m.id))
  const [picked, setPicked] = useState<string | null>(null)
  const who = picked ?? busy?.id ?? OWNER_FEED
  const { feed, error, retry } = useCrewFeed(bridge, workspace, who, null, false)
  const byId = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  const name = (id: string) => (id === OWNER_FEED ? t('You') : byId.get(id)?.name || id)
  const tile = (id: string, size: number): ReactNode =>
    byId.get(id) ? (
      <span className="bd-face" style={{ '--size': `${size}px` } as React.CSSProperties}>
        <Tile mate={byId.get(id)!} n={workspace} emoji={false} />
      </span>
    ) : null
  const tag = (run: string) => board?.leases?.find((l) => l.run === run)?.run_tag ?? board?.queue.find((q) => q.run === run)?.run_tag ?? board?.tasks?.find((x) => x.run === run)?.run_tag ?? run
  const owner = who === OWNER_FEED
  const held = owner ? null : holding(board, who)
  const top = feed ? (feed.urgent[0] ?? feed.digest.items[0] ?? null) : null
  const weights = new Map<string, number>()
  for (const s of feed?.why_top ?? []) weights.set(s.factor, Math.max(weights.get(s.factor) ?? 0, s.weight))
  const factors: string[] = owner ? ['owner'] : [...FACTORS]

  const row = (i: FeedItem, urgent: boolean) => (
    <li key={i.seq}>
      <div className={`bf-item${urgent ? ` urgent ${tone(i, true) === 'waiting' ? 'amber' : 'blue'}` : ''}`} data-row tabIndex={-1}>
        <span className="mono bf-score">{scoreText(i.score)}</span>
        <div>
          <p className="bf-line">
            <TalkIcon kind={glyph(i)} state={tone(i, urgent)} size={14} />
            {i.mate_id && tile(i.mate_id, 16)}
            <span className="bf-text">
              {i.mate_id && <>{i.mate_name || name(i.mate_id)} </>}
              {codeSpans(i.detail)}
              {i.run && <> · {tag(i.run)}</>}
              {!!i.folded && t(' ({n} updates folded)', { n: i.folded })}
            </span>
            <span className="mono dim bd-small bd-at">{hm(i.at)}</span>
          </p>
          <p className="dim bf-why">{t('why · {reason}', { reason: reasonLine(i, tag) })}</p>
        </div>
      </div>
    </li>
  )
  return (
    <div className="bf">
      <div className="bf-main">
        <header className="bf-head">
          <b>{t('For You')}</b>
          <span className="bd-seg" role="group" aria-label={t('Whose feed')}>
            {[OWNER_FEED, ...mates.map((m) => m.id)].map((id) => {
              // Past B4's five mates a chip keeps its tile alone, its name on hover; You and the picked one keep theirs.
              const bare = mates.length > NAMED_CHIPS && id !== OWNER_FEED && id !== who
              return (
                <button
                  key={id}
                  type="button"
                  className={(who === id ? 'on' : '') + (bare ? ' bare' : '')}
                  aria-pressed={who === id}
                  aria-label={bare ? name(id) : undefined}
                  title={bare ? name(id) : undefined}
                  onClick={() => setPicked(id)}
                >
                  {id === OWNER_FEED ? <span className="bf-you" aria-hidden /> : tile(id, 14)}
                  {!bare && name(id)}
                </button>
              )
            })}
          </span>
          <span className="dim bf-who">
            {owner
              ? t('You · scored on what needs the owner')
              : [name(who), agentWord(byId.get(who)), held ? t('on {run}', { run: held.tag || held.run || held.stage }) : null].filter(Boolean).join(' · ')}
            {!owner && !!feed?.read_to && <> · {tx('read to {seq}', { seq: <span className="mono">#{feed.read_to}</span> })}</>}
          </span>
        </header>
        {error && <Unreachable at={null} retry={retry} />}
        {feed && (
          <>
            <section className="bf-part">
              <p className="bf-cap">
                <span>{owner ? t('Urgent · the Captain brings it now') : t('Urgent · next message at the turn boundary')}</span>
                <span className="dim">{t('score {n} and up', { n: scoreText(feed.urgent_from) })}</span>
              </p>
              {feed.urgent.length ? <ol>{feed.urgent.map((i) => row(i, true))}</ol> : <p className="dim bf-none">{t('Nothing urgent.')}</p>}
            </section>
            <section className="bf-part">
              <p className="bf-cap">
                <span>{owner ? t('Digest · when you next look') : t('Digest · appended to the next message · {n} slots', { n: feed.digest.of })}</span>
                <span className="dim">{t('{n} and up', { n: scoreText(feed.digest_from) })}</span>
              </p>
              {feed.digest.items.length ? <ol>{feed.digest.items.map((i) => row(i, false))}</ol> : <p className="dim bf-none">{t('Nothing waits for its next turn.')}</p>}
            </section>
            {feed.held.total > 0 && (
              <section className="bf-part">
                <p className="bf-cap">
                  <span>{owner ? t('Held · {n}', { n: feed.held.total }) : t('Held · {n} since your last turn', { n: feed.held.total })}</span>
                  <span className="dim">{t('nothing vanishes: the feed tool with why shows each one')}</span>
                </p>
                <ol className="bf-held">
                  {feed.held.by_reason
                    .filter((c) => c.count > 0)
                    .map((c) => (
                      <li key={c.code}>
                        <code>{c.code}</code>
                        <span className="mono dim bd-small bf-held-n">{c.count}</span>
                        <span className="dim bf-held-text">{heldLabel(c, feed.digest.of)}</span>
                      </li>
                    ))}
                </ol>
              </section>
            )}
          </>
        )}
      </div>
      <aside className="bf-aside">
        <section>
          <h3>{top ? t('Why the top item scored {n}', { n: scoreText(top.score) }) : t('Why an item scores')}</h3>
          <p className="bf-para">{t('Every event is scored for each mate from what that mate holds. No model call: fixed weights in ttyld, tuned with real traffic.')}</p>
          <ol className="bf-factors">
            {factors.map((f) => (
              <Factor key={f} f={f} w={weights.get(f) ?? 0} />
            ))}
          </ol>
        </section>
        <section>
          <h3>{owner ? t('What reaches you') : t('What {mate} actually received', { mate: name(who) })}</h3>
          {owner ? (
            <p className="dim bf-para">{t('Nothing is sent to you: the Captain brings the urgent ones up, the rest wait here.')}</p>
          ) : feed?.sent ? (
            <pre className="bf-sent">{feed.sent.text}</pre>
          ) : (
            <p className="dim bf-para">{t('Nothing has reached {mate} yet.', { mate: name(who) })}</p>
          )}
        </section>
        <p className="dim bf-foot">
          {owner ? t('Pick a mate to see what reaches it at its turns.') : tx('Pick {you} to see your own feed: what the Captain will bring to you, scored on “needs the owner”.', { you: <b className="ink">{t('You')}</b> })}
        </p>
      </aside>
    </div>
  )
}

function Factor({ f, w }: { f: string; w: number }) {
  return (
    <li className={w > 0 ? 'on' : ''}>
      <span className="bf-factor">{factorWord(f)}</span>
      <span className="bt-bar">
        <i style={{ width: `${Math.round(w * 100)}%` }} />
      </span>
      <span className="mono dim bd-small bf-w">{w.toFixed(2)}</span>
    </li>
  )
}

