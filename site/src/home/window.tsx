// The hero's ttyl window (docs/designs/tabs.html on example data): projects
// as tabs that wear their most urgent mate's outline, mate boxes with their
// strips and streams, the approval card and the input bar. Allow and Deny
// work, ⌘⏎ and ⌘⌫ answer the card while the hero is on screen, and a tab shows
// its roster on hover.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t, tn, tx } from '@/i18n.ts'
import { tintVar } from '@/lib/glyphs.tsx'
import { Ai, ICONS, Outline, STATUS, Tile, tint, worst, type Status, type TileMate } from './kit.tsx'
import { Reply } from './reply.tsx'

type Term = [icon: 'shell' | 'nvim' | 'run', title: string, dot?: boolean]

export type Mate = {
  n: number
  id: string
  /** Glyph and tint slot. */
  s: number
  st: Status
  note?: string
  sess: string
  agent: string
  model?: string
  lead?: boolean
  later?: string
  unread?: boolean
  terms?: Term[]
  queue?: string
}

export type Project = { n: number; name: string; mates: Mate[]; backlog?: number }

export const PROJECTS: Project[] = [
  {
    n: 1,
    name: 'ttyl',
    mates: [
      { n: 1, id: 'eng', s: 0, st: 'running', note: t('writing a reply'), sess: t('Push the receipts branch'), agent: 'claude', model: 'Opus · high', lead: true,
        terms: [['shell', 'zsh'], ['nvim', 'nvim refs.ts']], queue: t('Also bump the version in Cargo.toml') },
      { n: 2, id: 'code', s: 1, st: 'ask', note: t('wants to run a command'), sess: t('Fix the flaky refs test'), agent: 'codex', terms: [['shell', 'zsh'], ['run', 'bun run dev', true]] },
      { n: 3, id: 'web', s: 2, st: 'stalled', note: t('quiet for 12 min'), sess: t('Landing page hero'), agent: 'cursor' },
      { n: 4, id: 'docs', s: 3, st: 'waiting', later: '18:00', sess: t('Token refresh plan'), agent: 'gemini' },
      { n: 5, id: 'ios', s: 4, st: 'running', note: t('building the app'), sess: t('Comb halo on iPad'), agent: 'claude' },
    ],
  },
  {
    n: 2,
    name: 'site',
    mates: [
      { n: 6, id: 'pages', s: 7, st: 'error', note: t('session ended unexpectedly'), sess: t('Blog index pagination'), agent: 'opencode' },
      { n: 7, id: 'seo', s: 8, st: 'waiting', unread: true, sess: t('Sitemap for the docs'), agent: 'claude' },
    ],
  },
  { n: 3, name: 'api', mates: [{ n: 8, id: 'billing', s: 5, st: 'running', note: t('editing 3 files'), sess: t('Invoice webhooks'), agent: 'codex' }] },
  { n: 4, name: 'mobile', mates: [{ n: 9, id: 'build', s: 6, st: 'waiting', sess: t('Release build size'), agent: 'claude' }] },
  { n: 5, name: 'notes', backlog: 38, mates: [] },
  { n: 6, name: 'infra', mates: [{ n: 10, id: 'ops', s: 4, st: 'ask', note: t('wants to use GitHub'), sess: t('Draft the release'), agent: 'claude' }] },
  { n: 7, name: 'dotfiles', backlog: 12, mates: [] },
]

export const mateOf = (id: string) => PROJECTS.flatMap((p) => p.mates).find((m) => m.id === id)!

/** Where code's request stands: waiting on you, pushing after Allow, done, or denied. */
type Answer = 'ask' | 'pushing' | 'pushed' | 'denied'

function withAnswer(a: Answer): Project[] {
  const code: Partial<Mate> =
    a === 'ask' ? { st: 'ask', note: t('wants to run a command') } : a === 'pushing' ? { st: 'running', note: t('pushing the branch') } : { st: 'waiting', note: undefined }
  return PROJECTS.map((p) => ({ ...p, mates: p.mates.map((m) => (m.id === 'code' ? { ...m, ...code } : m)) }))
}

export const Bubble = ({ children, queued }: { children: ReactNode; queued?: boolean }) => (
  <div className={queued ? 'me queued' : 'me'}>
    {children}
    {queued && <small>{t('queued')}</small>}
  </div>
)

const Step = ({ tool, arg, after }: { tool: string; arg: string; after?: string }) => (
  <p className="step">
    <b>{tool}</b> {arg}
    {after && ` · ${after}`}
  </p>
)

export const Md = ({ children }: { children: ReactNode }) => (
  <div className="md">
    <p>{children}</p>
  </div>
)

function ArtCard({ m, v, open }: { m: Mate; v: 1 | 2; open?: boolean }) {
  const old = v < 2
  return (
    <div className={`art ${old ? 'old' : ''} ${open ? 'open' : ''}`} style={tint(m.s)}>
      <span className="ag">{ICONS.doc}</span>
      <span className="at">
        <b>{t('Token refresh plan')}</b>
        <span className="v">v{v}</span>
        <div>{old ? t('First draft: steps, callers, open questions.') : t('Refresh 120 s early, and wait for the network after sleep.')}</div>
      </span>
    </div>
  )
}

/** docs's thread: a doc, a change asked for, and its second version. */
export function DocsThread({ open }: { open?: boolean }) {
  const m = mateOf('docs')
  return (
    <>
      <Bubble>{t('Write up the token refresh plan as a doc.')}</Bubble>
      <Md>{t('Here is a first draft.')}</Md>
      <ArtCard m={m} v={1} />
      <Bubble>{t('Make it 120 s; the phone sleeps.')}</Bubble>
      <p className="worked">{t('Worked for 1m 04s · 12 steps ›')}</p>
      <Md>{t('Done in v2. Refresh also waits for the network after sleep.')}</Md>
      <ArtCard m={m} v={2} open={open} />
    </>
  )
}

const Code = ({ children }: { children: string }) => <code>{children}</code>

function Stream({ m, answer, streaming }: { m: Mate; answer: Answer; streaming: boolean }) {
  if (m.id === 'eng')
    return (
      <>
        <Bubble>{t('Push the receipts branch so you can open the PR.')}</Bubble>
        <Step tool="Bash" arg="git rebase main" />
        <Step tool="Bash" arg="bun test" after="412 passed" />
        <Step tool="Edit" arg="lib/receipts.ts" />
        <Reply active={streaming} ink={tintVar(m.s)} />
        <Bubble queued>{m.queue}</Bubble>
      </>
    )
  if (m.id === 'code')
    return (
      <>
        <Bubble>{t('The refs test flakes on CI. Fix it, then push.')}</Bubble>
        <Step tool="Read" arg="app/src/lib/refs.ts" />
        <Step tool="Edit" arg="app/src/lib/refs.ts" />
        <Step tool="Bash" arg="bun test refs --rerun-each 50" after="900 passed" />
        <Md>
          {tx('Found it: {fn} reused one global regex, so {li} leaked from one call into the next. It makes a fresh one per call now, and the test passed 50 runs in a row.', {
            fn: <Code>findRefs</Code>,
            li: <Code>lastIndex</Code>,
          })}
        </Md>
        {(answer === 'pushing' || answer === 'pushed') && <Step tool="Bash" arg="git push origin fix/refs-flake" />}
        {answer === 'pushed' && <Md>{tx('Pushed {branch}. CI is running on it.', { branch: <Code>fix/refs-flake</Code> })}</Md>}
        {answer === 'denied' && <Md>{tx("Okay, I won't push. The fix stays committed on {branch}.", { branch: <Code>fix/refs-flake</Code> })}</Md>}
      </>
    )
  if (m.id === 'docs') return <DocsThread />
  return null
}

function What({ m }: { m: Mate }) {
  const note = m.st === 'waiting' ? (m.later ? t('Later until {time}', { time: m.later }) : '') : (m.note ?? '')
  return (
    <span className={`what ${m.st}`}>
      <b>{STATUS[m.st]}</b>
      {note && ` · ${note}`}
    </span>
  )
}

function Approval({ onAnswer }: { onAnswer: (allow: boolean) => void }) {
  return (
    <div className="acard" role="alertdialog" aria-label={t('{name} wants to run a command', { name: 'code' })}>
      <div className="hd">
        <span className="q">?</span>
        <span>{tx('{name} wants to run a command', { name: <b>code</b> })}</span>
      </div>
      <div className="call">
        <b>Bash</b>git push origin fix/refs-flake
      </div>
      <div className="why">{t('The mate says: Push the fix so CI runs on it.')}</div>
      <div className="acts">
        <button type="button" className="btn" onClick={() => onAnswer(false)}>
          {t('Deny')} <kbd>⌘⌫</kbd>
        </button>
        <span className="lnk">{t('Details')}</span>
        <span className="sp" />
        <button type="button" className="btn primary" onClick={() => onAnswer(true)}>
          {t('Allow')} <kbd>⌘⏎</kbd>
        </button>
      </div>
    </div>
  )
}

/** A mate's box: header, session strip, stream, and its ask if it has one. */
export function Pane({ m, focus, pri = 1, side, onAnswer, children }: { m: Mate; focus?: boolean; pri?: number; side?: ReactNode; onAnswer?: (allow: boolean) => void; children: ReactNode }) {
  return (
    <section className={focus ? 'pane focus' : 'pane'} data-pri={pri} style={tint(m.s)}>
      {!focus && <Outline st={m.st} r={10} />}
      <div className="pmain">
        <div className="ph">
          <Tile m={m} bare />
          <Ai id={m.agent} />
          <span className="who">
            <span>#{m.n}</span>
            {m.id}
            {m.lead && <span className="lead">{t('lead')}</span>}
          </span>
          <span className="sess">
            <span>{m.sess}</span>
            {ICONS.chev}
          </span>
          <What m={m} />
        </div>
        <div className="strip">
          <span className="stab on">
            {ICONS.stream}
            {t('Stream')}
          </span>
          {(m.terms ?? []).map(([icon, title, dot]) => (
            <span key={title} className="stab">
              {ICONS[icon]}
              <span className="t">{title}</span>
              {dot && <i className="tabdot" />}
            </span>
          ))}
          <span className="addtab">+</span>
        </div>
        <div className="body stream">{children}</div>
        {m.id === 'code' && m.st === 'ask' && onAnswer && <Approval onAnswer={onAnswer} />}
      </div>
      {side}
    </section>
  )
}

/** A project's tab: number, its first mates' tiles and its name, in its most urgent mate's outline. */
export function Tab({ p, on, onHover }: { p: { n: number; name: string; mates: TileMate[]; backlog?: number }; on?: boolean; onHover?: (n: number | null, el?: HTMLElement) => void }) {
  const shown = p.mates.slice(0, 3)
  return (
    <span
      className={`tab ${on ? 'on' : ''} ${p.mates.length ? '' : 'empty'}`}
      onMouseEnter={onHover && ((e) => onHover(p.n, e.currentTarget))}
      onMouseLeave={onHover && (() => onHover(null))}
    >
      <Outline st={worst(p.mates.map((m) => m.st))} r={9} />
      <span className="wn">{p.n}</span>
      {p.mates.length > 0 ? (
        <span className="stack">
          {shown.map((m) => (
            <Tile key={m.n} m={m} num />
          ))}
          {p.mates.length > 3 && <span className="more">+{p.mates.length - 3}</span>}
        </span>
      ) : (
        p.backlog && (
          <span className="blog">
            {ICONS.tray}
            {p.backlog}
          </span>
        )
      )}
      <span className="nm">{p.name}</span>
    </span>
  )
}

/** A tab's roster at a glance (TabCard.tsx). */
function TabCard({ p, x, y }: { p: Project; x: number; y: number }) {
  return createPortal(
    <div className="hov" style={{ left: x, top: y }}>
      <div className="h">
        <span className="wn">{p.n}</span>
        {p.name}
        <span className="sub">{tn(p.mates.length, '{n} mate', '{n} mates')}</span>
      </div>
      {p.mates.length ? (
        p.mates.map((m) => (
          <div key={m.n} className="r">
            <Tile m={m} bare />
            <div>
              <div className="l1">
                <span className="n">#{m.n}</span> {m.id}
                {m.lead && <span className="lead">{t('lead')}</span>} · <span className={`s ${m.st}`}>{STATUS[m.st]}</span>
              </div>
              <div className="l2">{m.note ?? m.sess}</div>
            </div>
          </div>
        ))
      ) : (
        <div className="r" style={{ color: 'var(--text-dim)' }}>
          {t('No mates yet. {n} sessions wait in its backlog.', { n: p.backlog ?? 0 })}
        </div>
      )}
      <div className="f">{t('⌥⌘{n} switches here · ⌘K finds any project', { n: p.n })}</div>
    </div>,
    document.body,
  )
}

export function Window({ streaming, live }: { streaming: boolean; live: boolean }) {
  const [answer, setAnswer] = useState<Answer>('ask')
  const [hover, setHover] = useState<{ p: Project; x: number; y: number } | null>(null)
  const projects = useMemo(() => withAnswer(answer), [answer])
  const mates = projects.flatMap((p) => p.mates)
  const byId = (id: string) => mates.find((m) => m.id === id)!

  const decide = (allow: boolean) => setAnswer((a) => (a !== 'ask' ? a : allow ? 'pushing' : 'denied'))
  useEffect(() => {
    if (answer !== 'pushing') return
    const id = setTimeout(() => setAnswer('pushed'), 1800)
    return () => clearTimeout(id)
  }, [answer])
  useEffect(() => {
    if (!live) return
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      if (e.key === 'Enter' || e.key === 'Backspace') {
        e.preventDefault()
        decide(e.key === 'Enter')
      }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [live])

  const focus = byId('eng')
  const need = mates.filter((m) => m.st === 'ask' || m.st === 'error' || (m.st === 'waiting' && m.unread)).length
  const onHover = (n: number | null, el?: HTMLElement) => {
    const p = projects.find((x) => x.n === n)
    if (!p || !el) return setHover(null)
    const r = el.getBoundingClientRect()
    setHover({ p, x: Math.min(r.left, innerWidth - 330), y: r.bottom + 8 })
  }
  // The boxes in view, the one that asks first: narrower windows drop the others (home.css).
  const open: [string, number][] = [['eng', 2], ['code', 1], ['docs', 3]]
  return (
    <div className="win">
      <div className="title">
        <div className="lights">
          <i />
          <i />
          <i />
        </div>
        <div className="tabs">
          {projects.map((p) => (
            <Tab key={p.n} p={p} on={p.n === 1} onHover={onHover} />
          ))}
        </div>
      </div>
      <div className="panes">
        {open.map(([id, pri]) => {
          const m = byId(id)
          return (
            <Pane key={id} m={m} focus={m === focus} pri={pri} onAnswer={decide}>
              <Stream m={m} answer={answer} streaming={streaming && live} />
            </Pane>
          )
        })}
      </div>
      <div className="dock">
        <div className="bar frost">
          {need > 0 && (
            <span className="needchip">
              <span className="q">?</span>
              {need}
              <span className="lbl">&nbsp;{t('need you')}</span> <kbd>⌘0</kbd>
            </span>
          )}
          <span className="tgt">
            <Tile m={focus} bare />
            <span className="n">#{focus.n}</span>
            {focus.id}
          </span>
          <span className="field">{t('⏎ queues, ⌥⏎ steers the current turn')}</span>
          <span className="stop">
            <i />
          </span>
          <span className="model">{focus.model}</span>
          <span className="mic">{ICONS.mic}</span>
        </div>
      </div>
      {hover && <TabCard {...hover} />}
    </div>
  )
}
