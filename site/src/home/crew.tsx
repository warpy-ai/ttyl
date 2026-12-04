// Every agent, then status beside keys: which agents a mate can run, how a
// tab says who needs you, and the input bar picking who hears you.

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { AGENTS } from '@/components/agents.tsx'
import { t, tx } from '@/i18n.ts'
import { Ai, ICONS, STATUS, Tile, tint, useOnScreen, type Status, type TileMate } from './kit.tsx'
import { REDUCED } from './look.ts'
import { mateOf, Tab } from './window.tsx'

export function Agents() {
  return (
    <section className="sec" id="agents" style={tint(0)}>
      <div className="head2">
        <p className="claim">
          {tx('{lead} One crew can mix Claude Code, Codex and the agents that speak the Agent Client Protocol, and {all} reaches every mate, whatever it runs on.', {
            lead: <b>{t('Every agent you already pay for.')}</b>,
            all: <code>@all</code>,
          })}
        </p>
        <div className="notes">
          <p className="note">
            {tx("{lead} Each agent is the unmodified CLI, signed in by you. ttyl never reads, copies or passes along an agent's credentials.", {
              lead: <b>{t('Your sign-ins stay yours.')}</b>,
            })}
          </p>
          <p className="note">
            {tx('{lead} A Codex mate can pass the next step to a Claude mate with {cmd}, and the handoff shows in both boxes.', {
              lead: <b>{t('Mates hand work across agents.')}</b>,
              cmd: <code>ttyl handoff</code>,
            })}
          </p>
        </div>
      </div>
      <div className="agents">
        {AGENTS.map((a) => (
          <div key={a.id} className="agent">
            <div className="top">
              <Ai id={a.id} />
              <div>
                <b>{a.name}</b>
                <small>{a.maker}</small>
              </div>
              <span className="via">{a.via}</span>
            </div>
            <code>
              {a.login}
              {'then' in a && `${t(', then')} ${a.then}`}
            </code>
          </div>
        ))}
      </div>
    </section>
  )
}

/** One tab per state. */
const STATUS_TABS: { n: number; name: string; mates: TileMate[] }[] = [
  { n: 1, name: 'ttyl', mates: [{ n: 1, s: 0, st: 'running' }, { n: 2, s: 1, st: 'running' }, { n: 4, s: 3, st: 'waiting' }] },
  { n: 2, name: 'site', mates: [{ n: 6, s: 7, st: 'ask' }, { n: 7, s: 8, st: 'waiting' }] },
  { n: 3, name: 'api', mates: [{ n: 8, s: 5, st: 'error' }] },
  { n: 4, name: 'mobile', mates: [{ n: 9, s: 6, st: 'stalled' }] },
  { n: 5, name: 'notes', mates: [{ n: 11, s: 1, st: 'waiting', unread: true }] },
]

const LEGEND: [Status, string][] = [
  ['running', t('Traced in ink, never in the accent.')],
  ['ask', t('Amber, with a ?. It breathes until you answer.')],
  ['error', t('Red, with a !. It shakes once.')],
  ['stalled', t('Dashed, after 10 minutes with no tool call or reply.')],
  ['waiting', t('No outline. A dot means unread replies.')],
]

function Status() {
  const [grey, setGrey] = useState(false)
  return (
    <section className={grey ? 'sec grey' : 'sec'} id="status" style={tint(2)}>
      <p className="claim">
        {tx("{lead} Each project's tab takes the outline of its most urgent mate. Every state has a shape as well as a colour, so it reads in greyscale.", {
          lead: <b>{t('See who needs you from across the room.')}</b>,
        })}
      </p>
      <div className="demo-tabs">
        {STATUS_TABS.map((p) => (
          <Tab key={p.n} p={p} on={p.n === 1} />
        ))}
      </div>
      <div className="legend">
        {LEGEND.map(([st, text]) => (
          <div key={st} className="lg">
            <span className={`sw ${st}`} />
            <b>{STATUS[st]}</b>
            <span>{text}</span>
          </div>
        ))}
      </div>
      <button type="button" className="btn-b sm greytoggle" onClick={() => setGrey((g) => !g)}>
        {grey ? t('Back to colour') : t('Show it in greyscale')}
      </button>
    </section>
  )
}

const Chip = ({ id }: { id: string }) => {
  const m = mateOf(id)
  return (
    <span className="tgt">
      <Tile m={m} bare />
      <span className="n">#{m.n}</span>
      {m.id}
    </span>
  )
}

/** The input bar types a mention, turns it into a chip, then says where ⏎ sends it. */
const SCENES: { at: string; chip: ReactNode; text: string; route: string }[] = [
  { at: '@code', chip: <Chip id="code" />, text: t('push the fix when CI is green'), route: t('⏎ sends to #2 code') },
  {
    at: '@all',
    chip: (
      <span className="tgt all" style={tint(4)}>
        all
      </span>
    ),
    text: t('wrap up, going for lunch'),
    route: t('⏎ sends to 5 mates · one huddle for the replies'),
  },
  { at: '', chip: <Chip id="eng" />, text: t('use bun, not npm'), route: t("⌥⏎ steers #1 eng's current turn") },
]

/**
 * `step` -1 shows the whole first scene. From 0 a scene types itself: its
 * mention, then the chip and the text, then the route, which holds for 30
 * ticks of 60 ms. The chip is keyed by its scene, so it pops in once.
 */
function KeysBar({ live }: { live: boolean }) {
  const [{ scene, step }, setAt] = useState({ scene: 0, step: -1 })
  useEffect(() => {
    if (!live || REDUCED) return
    const id = setInterval(
      () =>
        setAt(({ scene, step }) => {
          const sc = SCENES[scene]!
          return step + 1 > sc.at.length + sc.text.length + 30 ? { scene: (scene + 1) % SCENES.length, step: 0 } : { scene, step: step + 1 }
        }),
      60,
    )
    return () => clearInterval(id)
  }, [live])
  const sc = SCENES[scene]!
  const typed = step - sc.at.length
  const whole = step < 0 || typed > sc.text.length
  const chip = step !== 0 && (whole || typed > 0)
  const field =
    step === 0 ? null : step <= sc.at.length && !whole ? <span className="mention">{sc.at.slice(0, step)}</span> : whole ? sc.text : sc.text.slice(0, typed)
  return (
    <div className="keysdemo">
      <div className="bar frost">
        {chip && <Fragment key={scene}>{sc.chip}</Fragment>}
        <span className={field ? 'field typed' : 'field'}>{field ?? t('Ask a new mate… @ picks one, / for commands')}</span>
        <span className="mic">{ICONS.mic}</span>
      </div>
      <div className="route">{whole ? sc.route : ''}</div>
    </div>
  )
}

const KEYS: [ReactNode, string][] = [
  [<kbd>⌥Space</kbd>, t('Show or hide the input bar from any app.')],
  [<><kbd>⌘1</kbd>–<kbd>⌘9</kbd></>, t("Talk to the current project's mates, the lead first.")],
  [<kbd>@all</kbd>, t('Ask every mate at once. The replies gather in one huddle.')],
  [<kbd>⌥⏎</kbd>, t("Steer a busy mate's current turn instead of queueing behind it.")],
  [<><kbd>⌘⏎</kbd><kbd>⌘⌫</kbd></>, t('Allow or deny the tool call that is waiting for you.')],
  [<kbd>⌘K</kbd>, t('Find any project, mate or action.')],
  [<kbd>⌃⌥Space</kbd>, t('Hold to talk. whisper.cpp transcribes on your Mac.')],
]

function Keys() {
  const ref = useRef<HTMLElement>(null)
  const live = useOnScreen(ref)
  return (
    <section className="sec" id="keys" style={tint(4)} ref={ref}>
      <p className="claim">
        {tx('{lead} Type, talk or press a number. The mouse is optional.', { lead: <b>{t('Every action has a key.')}</b> })}
      </p>
      <KeysBar live={live} />
      <div className="keys">
        {KEYS.map(([keys, text]) => (
          <div key={text} className="key">
            <span>{keys}</span>
            <span>{text}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

export function StatusAndKeys() {
  return (
    <div className="duo">
      <Status />
      <Keys />
    </div>
  )
}
