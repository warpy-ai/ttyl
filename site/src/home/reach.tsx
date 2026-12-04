// The iPhone beside the CLI: answering an ask from anywhere, and scripting
// the same daemon from the shell. The phone is ios.html's home screen with
// the dithered honeycomb; the terminal prints the output formats of
// crates/ttyld/src/bin/ttyl.rs.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Glyph } from '@/lib/glyphs.tsx'
import { t, tx } from '@/i18n.ts'
import { ICONS, STATUS, Tile, tint, useOnScreen, type Status, type TileMate } from './kit.tsx'
import { REDUCED, useLook } from './look.ts'

type PhoneMate = TileMate & { id: string }

/** The honeycomb, centre out: who needs you first. */
const COMB: PhoneMate[] = [
  { n: 2, id: 'code', s: 1, st: 'ask' }, { n: 6, id: 'pages', s: 7, st: 'error' }, { n: 3, id: 'web', s: 2, st: 'stalled' },
  { n: 1, id: 'eng', s: 0, st: 'running' }, { n: 10, id: 'ops', s: 4, st: 'ask' }, { n: 5, id: 'ios', s: 4, st: 'running' },
  { n: 4, id: 'docs', s: 3, st: 'waiting', later: '18:00' }, { n: 7, id: 'seo', s: 8, st: 'waiting', unread: true }, { n: 8, id: 'billing', s: 5, st: 'running' },
]
const HEX = [[0, 0], [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1], [2, -1], [-2, 1]]
const GHOSTS = [[2, 0], [-2, 0], [1, -2], [-1, 2], [0, 2], [-2, 2]]
const at = ([q, r]: number[]) => [196 + 74 * (q! + r! / 2), 120 + 74 * 0.866 * r!] as const
const ring = (st: Status) => {
  const c = { cx: 29, cy: 29, r: 27.5, fill: 'none' }
  if (st === 'ask') return <circle {...c} className="breathe" style={{ stroke: 'var(--ask)', strokeWidth: 3 }} />
  if (st === 'error') return <circle {...c} style={{ stroke: 'var(--error)', strokeWidth: 3 }} />
  if (st === 'stalled') return <circle {...c} style={{ stroke: 'var(--text-dim)', strokeWidth: 2, strokeDasharray: '5 4.5' }} />
  if (st === 'running')
    return (
      <>
        <circle {...c} style={{ stroke: 'var(--fill)', strokeWidth: 3 }} />
        <g className="spin">
          <circle {...c} transform="rotate(-90 29 29)" style={{ stroke: 'var(--ring)', strokeWidth: 3, strokeLinecap: 'round', strokeDasharray: '52 200' }} />
        </g>
      </>
    )
  return null
}

function Bubble({ m, x, y }: { m: PhoneMate; x: number; y: number }) {
  return (
    <div className="bub" style={{ left: x, top: y, ...tint(m.s) }}>
      <Glyph slot={m.s} className="gl" />
      <svg className="rg" viewBox="0 0 58 58" aria-hidden>
        {ring(m.st)}
      </svg>
      {m.st === 'ask' && <b className="bd2" style={{ background: 'var(--ask)' }}>?</b>}
      {m.st === 'error' && <b className="bd2" style={{ background: 'var(--error)', color: '#fff' }}>!</b>}
      {m.unread && <b className="ud" />}
      {m.later && <b className="cr">{ICONS.moon}</b>}
    </div>
  )
}

/** Dithered halos, as Dither.metal: a 4×4 Bayer threshold on a soft falloff, 3 pt cells. */
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16)
const HALOS = COMB.map((m, i) => [...at(HEX[i]!), m.st] as const).filter(([, , st]) => st === 'ask' || st === 'error' || st === 'running')

function halos(cv: HTMLCanvasElement, time: number) {
  const cs = getComputedStyle(document.documentElement), ctx = cv.getContext('2d')!, cell = 3
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.clearRect(0, 0, 393, 250)
  const col: Record<string, string> = { ask: cs.getPropertyValue('--ask').trim(), error: cs.getPropertyValue('--error').trim(), running: cs.getPropertyValue('--text').trim() }
  for (const [x, y, st] of HALOS) {
    const R = 52, k = st === 'ask' ? 0.75 + 0.25 * Math.sin(time / 190) : 0.85
    ctx.fillStyle = col[st]!
    for (let gy = Math.floor((y - R) / cell); gy <= (y + R) / cell; gy++)
      for (let gx = Math.floor((x - R) / cell); gx <= (x + R) / cell; gx++) {
        const px = gx * cell + cell / 2, py = gy * cell + cell / 2, dd = Math.hypot(px - x, py - y)
        if (dd < 30 || dd > R) continue
        let v = (1 - (dd - 30) / (R - 30)) * k
        if (st === 'running') {
          const a = Math.atan2(py - y, px - x), head = ((time / 1600) * Math.PI * 2) % (Math.PI * 2)
          const da = ((((a - head) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI
          v *= 0.35 + 0.65 * Math.max(0, Math.cos(da))
        }
        if (v > BAYER4[(((gy % 4) + 4) % 4) * 4 + (((gx % 4) + 4) % 4)]!) {
          ctx.globalAlpha = st === 'running' ? 0.3 : 0.55
          ctx.fillRect(gx * cell + 0.5, gy * cell + 0.5, cell - 1, cell - 1)
        }
      }
  }
  ctx.globalAlpha = 1
}

function Row({ m, project, age, title, detail, extra }: { m: PhoneMate; project: string; age: string; title: string; detail: string; extra?: ReactNode }) {
  return (
    <div className="prow2">
      <Tile m={m} bare />
      <div className="tx">
        <div className="l1">
          <span className="n">#{m.n}</span>
          <b>{m.id}</b>
          <span className="p">{project}</span>
          <span className="age">{age}</span>
        </div>
        <div className="l2">{title}</div>
        <div className="l3">
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{detail}</span>
          <span className={`pill ${m.st}`}>{STATUS[m.st]}</span>
        </div>
        {extra}
      </div>
    </div>
  )
}

function Phone({ live }: { live: boolean }) {
  const cv = useRef<HTMLCanvasElement>(null)
  const look = useLook()
  useEffect(() => {
    if (REDUCED || !live) return void halos(cv.current!, 600)
    let raf = requestAnimationFrame(function loop(time) {
      halos(cv.current!, time)
      raf = requestAnimationFrame(loop)
    })
    return () => cancelAnimationFrame(raf)
  }, [live, look])
  const counts = (['ask', 'error', 'stalled', 'waiting'] as const).map((st) => `${COMB.filter((m) => m.st === st && (st !== 'waiting' || m.unread)).length} ${STATUS[st]}`)
  return (
    <div className="phone" aria-hidden>
      <div className="island" />
      <div className="sb">
        <span>9:41</span>
        <span className="bat">
          <i />
        </span>
      </div>
      <div className="scr">
        <div className="topbar">
          <span className="mac">
            <i />
            studio-mac
          </span>
        </div>
        <div className="comb">
          <canvas ref={cv} width={786} height={500} />
          {GHOSTS.map((p) => {
            const [x, y] = at(p)
            return <div key={p.join()} className="bub ghost" style={{ left: x, top: y }} />
          })}
          {COMB.map((m, i) => {
            const [x, y] = at(HEX[i]!)
            return <Bubble key={m.id} m={m} x={x} y={y} />
          })}
        </div>
        <div className="needs">
          <div className="big">
            5<span>{t('need you')}</span>
          </div>
          <div className="sub">{counts.join(' · ')}</div>
        </div>
        <div className="prows">
          <Row m={COMB[0]!} project="ttyl" age="1m" title={t('Fix the flaky refs test')} detail="git push origin fix/refs-flake" />
          <Row
            m={COMB[1]!}
            project="site"
            age="6m"
            title={t('Blog index pagination')}
            detail={t('Session ended unexpectedly')}
            extra={
              <div className="pbtns">
                <span>{t('Open')}</span>
                <span className="pr">{t('Restart')}</span>
              </div>
            }
          />
          <Row m={COMB[4]!} project="infra" age="5m" title={t('Draft the release')} detail={t('wants to use GitHub')} />
        </div>
        <div className="pbar">
          <span className="sw2">
            <b className="on">{ICONS.home}</b>
            <b>{ICONS.grid4}</b>
          </span>
          <span className="fld">{t('Start a mate…')}</span>
        </div>
      </div>
      <div className="home-ind" />
    </div>
  )
}

function IPhone() {
  const ref = useRef<HTMLElement>(null)
  const live = useOnScreen(ref)
  return (
    <section className="sec" id="iphone" style={tint(5)} ref={ref}>
      <p className="claim">
        {tx('{lead} The iPhone app pairs with your Mac over Tailscale. The mates keep running on the Mac.', { lead: <b>{t('Answer an ask from anywhere.')}</b> })}
      </p>
      <div className="phonewrap">
        <Phone live={live} />
        <div>
          <p className="note">{t('Approve a push, start a mate on any agent the Mac has, or read an artifact. Setup stays on the Mac.')}</p>
          <ol className="pair">
            <li>
              <span>{tx('Turn on phone access in {where} on the Mac.', { where: <b>{t('Settings › Phone')}</b> })}</span>
            </li>
            <li>
              <span>{tx('Sign in to {tailscale} with the same account on both.', { tailscale: <b>Tailscale</b> })}</span>
            </li>
            <li>
              <span>{t('Scan the code on the Mac. It works once and expires in five minutes.')}</span>
            </li>
          </ol>
          <p className="fine">{tx("{match} is on by default, so the phone wears the Mac's theme.", { match: t('Match the Mac') })}</p>
        </div>
      </div>
    </section>
  )
}

const MATES: [n: number, id: string, st: Status, note: string][] = [
  [1, 'eng', 'running', 'writing a reply'],
  [2, 'code', 'ask', 'wants to run a command'],
  [3, 'web', 'stalled', 'quiet for 12 min'],
  [4, 'docs', 'waiting', ''],
  [5, 'ios', 'running', 'building the app'],
]
const stateCls: Partial<Record<Status, string>> = { ask: 'ak', error: 'er' }

/** Each step: what it's for, the command, and what the command prints. */
const STEPS: [string, string, () => ReactNode][] = [
  [
    t('See every mate'),
    'ttyl ls',
    () =>
      MATES.map(([n, id, st, note], i) => (
        <span key={id}>
          {i > 0 && '\n'}
          {`#${String(n).padEnd(2)} ${id.padEnd(16)} `}
          <span className={stateCls[st]}>{st}</span>
          {`${' '.repeat(9 - st.length)}${note}`.trimEnd()}
        </span>
      )),
  ],
  [t('Talk to all of them'), 'ttyl send @all "wrap up, going for lunch"', () => 'Sent to 5 mate(s).'],
  [
    t('Ask about code and wait for the answer'),
    'ttyl ask code --file src/lib/refs.ts --lines 44-51 --wait "why does this leak?"',
    () => 'findRefs builds one global regex, so lastIndex carries over\nfrom one call into the next. Make a fresh RegExp per call.',
  ],
  [t('Put the crew in your statusline'), 'ttyl status --line', () => MATES.map(([n, id, st]) => `${n} ${id}:${st}`).join(' · ')],
  [
    t('Give another app or agent your mates'),
    'ttyl mcp',
    () => (
      <>
        <span className="cm">{t('# in any MCP client, add the command `ttyl mcp`')}</span>
        {'\n{ "mcpServers": { "ttyl": { "command": "ttyl", "args": ["mcp"] } } }\n\n'}
        <span className="cm"># tools: list_mates · needs_you · read_mate · send_message · stop_mate · settle_mate</span>
      </>
    ),
  ],
  [t('Hand off, from inside a mate'), 'ttyl handoff eng "fix LIN-12" --context -', () => 'handed to eng; now reply to the person with one line'],
]

function Cli() {
  const [on, setOn] = useState(0)
  const [, cmd, out] = STEPS[on]!
  return (
    <section className="sec" id="cli" style={tint(7)}>
      <p className="claim">
        {tx('{lead} The window and the {ttyl} command talk to the same local daemon. Close the window and your mates keep working.', {
          lead: <b>{t('Script it from the shell.')}</b>,
          ttyl: <code>ttyl</code>,
        })}
      </p>
      <div className="cliwrap">
        <div className="steps">
          {STEPS.map(([title, c], i) => (
            <button key={c} type="button" className={i === on ? 'on' : ''} onClick={() => setOn(i)}>
              <span className="n">{i + 1}</span>
              <span>
                {title}
                <code>$ {c}</code>
              </span>
            </button>
          ))}
        </div>
        <div className="term">
          <div className="tbar">
            <span className="lights">
              <i />
              <i />
              <i />
            </span>
            <span>zsh</span>
          </div>
          <pre key={on}>
            <span className="pr">{cmd}</span>
            {'\n'}
            {out()}
            {'\n'}
            <span className="st">$ </span>
          </pre>
        </div>
      </div>
      <p className="fine" style={{ marginTop: 18 }}>
        {t('ttyl.nvim asks a mate about the code under your cursor, through the same CLI.')}
      </p>
    </section>
  )
}

export function IPhoneAndCli() {
  return (
    <div className="duo">
      <IPhone />
      <Cli />
    </div>
  )
}
