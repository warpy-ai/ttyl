// First-run setup (docs/DESIGN.md, "Setup"): a sheet of pages, each one
// centred column: the dots, a hero, a heading and a line of why, the page's
// card, then ← and Continue →. The pages are the table in
// onboarding/steps.ts; this file draws the shell and each page's card.
// Shown on first launch and from "Setup…" in the menu bar menu.
//
// ttyl never sees an agent's credentials (docs/SPEC.md, rule 2). Sign-in
// opens the agent's own login in Terminal (`claude auth login`,
// `codex login`, …); afterwards the page only asks the agent whether it
// is signed in. Installs run visibly in Terminal too, so every step shows.

import { useCallback, useEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Bell, Check as CheckIcon, Hand, Keyboard, Mic, Monitor, RefreshCw, Server, SquareTerminal } from 'lucide-react'
import { AgentIcon } from '../components/AgentIcon.tsx'
import { APP_ICONS } from '../lib/app-icons.ts'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import { look as appLook } from '../lib/integrations.ts'
import { DENSITIES, SCHEMES, STYLES, type Appearance } from '../lib/theme.ts'
import {
  agentStep,
  defaultAgent,
  serviceState,
  signInLine,
  sortAgents,
  tailscaleStep,
  validName,
  type AgentCheck,
  type CheckState,
  type PermissionState,
  type SetupStatus,
} from '../lib/setup.ts'
import type { ProfileMode, ProfileView, RemoteView, SendResult } from '../lib/types.ts'
import { keyIndex, keyLabel, matches } from '../lib/keys.ts'
import { MARK, PERMISSIONS, STEPS, applicable, permissionSummary, type Hero as HeroSpec, type PageProps, type PermissionSpec, type StepId } from '../onboarding/steps.ts'
import { t, tx } from '../lib/i18n/index.ts'
import { ImportStep } from './Import.tsx'
import { IntegrationExtras, useIntegrations } from './Integrations.tsx'
import { AccentSwatches, ThemeTiles, optionLabel, useLook } from './LookAndFeel.tsx'

/** How often to re-check while something installs, signs in or waits on System Settings. */
const POLL_MS = 2500
/** How long to keep checking for Tailscale after opening it. */
const WAIT_LIMIT_MS = 120_000
/** The page Setup is on, so a reopen (Screen Recording needs one) comes back to it. */
const PAGE_KEY = 'ttyl.setup.page'

declare global {
  interface Window {
    /** Set by the Tauri shell on Wayland, where the desktop binds `ttyl app …` instead of ttyl's global keys. */
    __TTYL_BIND__?: boolean
  }
}

const errText = (e: unknown) => String((e as Error).message ?? e)
const clamp = (page: number) => Math.min(Math.max(page, 0), STEPS.length - 1)

/** Each page's card, by the page's id in onboarding/steps.ts. */
const CARDS: Record<StepId, ComponentType<PageProps>> = {
  welcome: Welcome,
  look: Look,
  agents: Agents,
  mac: ThisMac,
  phone: Phone,
  apps: Apps,
  projects: ImportStep,
  first: FirstMate,
}

function savedPage(): number {
  try {
    return Math.max(0, STEPS.findIndex((s) => s.id === localStorage.getItem(PAGE_KEY)))
  } catch {
    return 0
  }
}

function savePage(id: StepId | null) {
  try {
    if (id) localStorage.setItem(PAGE_KEY, id)
    else localStorage.removeItem(PAGE_KEY)
  } catch {
    // No storage: Setup starts at Welcome next time.
  }
}

/** The shell's checks and the permissions, checked again whenever the window comes back. */
function useSetup(bridge: Bridge) {
  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [permissions, setPermissions] = useState<Record<string, PermissionState>>({})
  const [tested, setTested] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    try {
      setStatus(await bridge.setupStatus())
      setError(null)
    } catch (e) {
      setError(errText(e))
    }
  }, [bridge])
  const recheck = useCallback(async () => {
    try {
      setPermissions(Object.fromEntries(await Promise.all(PERMISSIONS.map(async (p) => [p.id, await bridge.permissionStatus(p.id)] as const))))
    } catch (e) {
      setError(errText(e))
    }
  }, [bridge])
  useEffect(() => {
    void refresh()
    void recheck()
    // Coming back from Terminal or System Settings: look again.
    return bridge.onFocusChange((f) => f && (void refresh(), void recheck()))
  }, [bridge, refresh, recheck])
  const note = useCallback((id: string, s: PermissionState | 'tested') => {
    if (s === 'tested') setTested((x) => new Set(x).add(id))
    else setPermissions((x) => ({ ...x, [id]: s }))
  }, [])
  return { state: { status, permissions, tested }, error, refresh, recheck, note }
}

/** Keeps checking while `on`, for an install or sign-in in Terminal. */
function usePoll(on: boolean, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [on, refresh])
}

export function Onboarding({ bridge }: { bridge: Bridge }) {
  const { state, error, refresh, recheck, note } = useSetup(bridge)
  const [page, setPage] = useState(savedPage)
  const [seen, setSeen] = useState(page)
  const [picked, setPicked] = useState<string | null>(null)
  const step = STEPS[page]!
  const last = page === STEPS.length - 1
  const go = (i: number) => setPage(clamp(i))

  useEffect(() => {
    savePage(STEPS[page]!.id)
    setSeen((s) => Math.max(s, page))
  }, [page])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return
      if (matches(e, 'setup-close')) return void bridge.hideOnboarding()
      if ((e.target as HTMLElement).closest('[role="radiogroup"]')) return
      const turn = keyIndex(e, 'setup-page')
      if (turn < 0) return
      e.preventDefault()
      setPage((p) => clamp(p + (turn === 0 ? -1 : 1)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])

  const finish = () => {
    savePage(null)
    void bridge.setupFinish().then(() => bridge.hideOnboarding())
  }
  const Card = CARDS[step.id]
  const ready = step.done(state)

  return (
    <div className={`onboarding glass page-${step.id}`} role="dialog" aria-label={t('Set up ttyl')}>
      <header>
        <span className="ob-title">
          <Hero hero={MARK} size={18} /> {t('Set up ttyl')}
        </span>
        <ol className="dots" aria-label={t('Setup steps')}>
          {STEPS.map((s, i) => (
            <li key={s.id} className={i === page ? 'on' : i <= seen ? 'seen' : ''}>
              <button onClick={() => go(i)} aria-current={i === page ? 'step' : undefined} aria-label={`${i + 1}. ${s.title}`} title={s.title} />
            </li>
          ))}
        </ol>
        <button className="icon close" aria-label={t('Close')} title={t('Close (Esc). Setup opens again from the menu bar.')} onClick={() => bridge.hideOnboarding()}>
          ×
        </button>
      </header>
      <main className="onboarding-body" key={step.id}>
        <div className="column">
          <Hero hero={step.hero} glow />
          <h1>{step.heading}</h1>
          <p className="sub">{step.why}</p>
          <Card bridge={bridge} state={state} refresh={refresh} recheck={recheck} note={note} agent={picked ?? defaultAgent(state.status)} setAgent={setPicked} />
          {error && <div className="manage-error">{error}</div>}
        </div>
      </main>
      <footer>
        <button className="ob-back" disabled={page === 0} aria-label={t('Back')} title={t('Back')} onClick={() => go(page - 1)}>
          <ArrowLeft size={15} aria-hidden="true" />
        </button>
        <button className="ob-next" title={ready ? undefined : t('Mates won’t start until this is in place')} onClick={last ? finish : () => go(page + 1)}>
          {page === 0 ? t('Get started') : last ? t('Finish') : ready ? t('Continue') : t('Continue anyway')}
          {!last && <ArrowRight size={15} aria-hidden="true" />}
        </button>
        {step.canSkip && (
          <button className="skip" onClick={() => go(page + 1)}>
            {t('Skip for now')}
          </button>
        )}
      </footer>
    </div>
  )
}

// ---- pieces ---------------------------------------------------------------

/** A clip glyph on its gradient tile; the page's hero sits in a dithered glow. */
function Hero({ hero, size, glow }: { hero: HeroSpec; size?: number; glow?: boolean }) {
  const [a, b, c] = hero.colors
  const style = { '--a': a, '--b': b, '--c': c, ...(size ? { '--size': `${size}px` } : {}) } as CSSProperties
  return (
    <span className={`ob-hero${glow ? ' glow' : ''}`} style={style} aria-hidden="true">
      <Glyph slot={hero.slot} color="#fff" />
    </span>
  )
}

function Mark({ state, busy }: { state: CheckState; busy?: boolean }) {
  const s = busy ? 'busy' : state
  const label = { ok: t('done'), missing: t('not set up'), problem: t('needs attention'), unknown: t('unknown'), busy: t('working') }[s]
  return (
    <span className={`mark ${s}`} role="img" aria-label={label}>
      {s === 'ok' ? <CheckIcon size={10} strokeWidth={3.5} aria-hidden="true" /> : s === 'problem' ? '!' : s === 'unknown' ? '?' : null}
    </span>
  )
}

function Badge({ tone, children }: { tone: 'ok' | 'dim'; children: ReactNode }) {
  return <span className={`ob-badge ${tone}`}>{children}</span>
}

/** A row in a card: a mark or an icon, what it is, and its one action. */
function Row({
  lead,
  title,
  tag,
  sub,
  detail,
  hint,
  className,
  children,
}: {
  lead: ReactNode
  title: ReactNode
  tag?: string
  sub?: ReactNode
  detail?: ReactNode
  hint?: string
  className?: string
  children?: ReactNode
}) {
  return (
    <li className={`ob-row${className ? ` ${className}` : ''}`} title={hint}>
      {lead}
      <div className="t">
        <b>{title}</b>
        {tag && <small>{tag}</small>}
        {sub && <p>{sub}</p>}
        {detail}
      </div>
      {children && <div className="acts">{children}</div>}
    </li>
  )
}

/** Runs an action, showing its error under the card. */
function useAct() {
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const act = async (key: string, f: () => Promise<unknown>) => {
    setRunning((s) => new Set(s).add(key))
    setError(null)
    try {
      await f()
    } catch (e) {
      setError(errText(e))
    } finally {
      setRunning((s) => {
        const n = new Set(s)
        n.delete(key)
        return n
      })
    }
  }
  return { busy: (key: string) => running.has(key), error, act }
}

// ---- welcome --------------------------------------------------------------

const WELCOME_AGENTS = ['claude', 'codex', 'gemini', 'cursor', 'opencode', 'copilot']

function Welcome() {
  return (
    <div className="ob-welcome">
      <div className="crew" aria-hidden="true">
        {Array.from({ length: 9 }, (_, slot) => (
          <span key={slot} style={{ '--tint': tintVar(slot), animationDelay: `${-slot * 0.35}s` } as CSSProperties}>
            <Glyph slot={slot} size={19} />
          </span>
        ))}
      </div>
      <div className="works-with">
        <span className="icons" aria-hidden="true">
          {WELCOME_AGENTS.map((id) => (
            <AgentIcon key={id} agent={id} size={20} />
          ))}
        </span>
        {t('Claude Code, Codex, Gemini CLI, Cursor, OpenCode, Copilot and more')}
      </div>
    </div>
  )
}

// ---- look & feel ----------------------------------------------------------

type Choice = 'scheme' | 'style' | 'density'

/** The picture on a scheme, style or density tile. */
function Thumb({ kind, value }: { kind: Choice; value: string }) {
  if (kind === 'scheme')
    return (
      <span className="mwin" data-v={value}>
        <i className="tl" />
        <i />
        <i />
      </span>
    )
  if (kind === 'style')
    return (
      <svg className="panes-thumb" viewBox="0 0 24 24" aria-hidden>
        {value === 'seamless' ? (
          <>
            <rect x="3" y="4" width="18" height="16" />
            <path d="M12 4v16M12 12h9" />
          </>
        ) : (
          <>
            <rect x="3" y="4" width="7.5" height="16" rx="2.5" />
            <rect x="13.5" y="4" width="7.5" height="7" rx="2.5" />
            <rect x="13.5" y="13" width="7.5" height="7" rx="2.5" />
          </>
        )}
      </svg>
    )
  return (
    <span className="lay" data-v={value}>
      {Array.from({ length: value === 'compact' ? 6 : 4 }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  )
}

function Look({ bridge }: PageProps) {
  const look = useLook(bridge)
  const { a, set, error } = look
  const group = <K extends Choice>(key: K, title: string, options: readonly Appearance[K][]) => (
    <section>
      <h3>{title}</h3>
      <div className="ob-tiles" role="radiogroup" aria-label={title}>
        {options.map((o) => (
          <button key={o} role="radio" aria-checked={a[key] === o} className={`ob-tile ${key}${a[key] === o ? ' on' : ''}`} onClick={() => set({ [key]: o })}>
            <span className="th">
              <Thumb kind={key} value={o} />
            </span>
            {optionLabel(o)}
          </button>
        ))}
      </div>
    </section>
  )
  return (
    <div className="ob-card ob-look">
      <div className="ob-cols">
        {group('scheme', t('Color scheme'), SCHEMES)}
        <span className="rule" />
        {group('style', t('Panel style'), STYLES)}
      </div>
      {group('density', t('Density'), DENSITIES)}
      <section>
        <h3>{t('Theme')}</h3>
        <ThemeTiles look={look} />
      </section>
      <section className="accent">
        <h3>{t('Accent')}</h3>
        <AccentSwatches look={look} />
      </section>
      {error && <div className="manage-error">{error}</div>}
    </div>
  )
}

// ---- agents -----------------------------------------------------------------

function Agents({ bridge, state: { status }, refresh, agent, setAgent }: PageProps) {
  const { busy, error, act } = useAct()
  const [waiting, setWaiting] = useState<Set<string>>(new Set())
  const [more, setMore] = useState(false)
  const [claudeKey, setClaudeKey] = useState(false)
  usePoll(waiting.size > 0, refresh)
  // Stop waiting once a card reaches the step it was waiting for.
  useEffect(() => {
    if (!status) return
    const done = [...waiting].filter((w) => {
      const [kind, id] = w.split(':')
      const a = status.agents.find((x) => x.id === id)
      // A sign-in the agent can't report never flips to ok: stop waiting and let the owner carry on.
      return a && (kind === 'install' ? a.installed === 'ok' : a.signed_in === 'ok' || a.signed_in === 'unknown')
    })
    if (done.length) setWaiting((s) => new Set([...s].filter((w) => !done.includes(w))))
  }, [status, waiting])

  if (!status) return <p className="dim center">{t('Looking for agents on this Mac…')}</p>

  const list = sortAgents(status.agents)
  const installed = list.filter((a) => a.installed === 'ok')
  const others = list.filter((a) => a.installed !== 'ok')
  const chosen = installed.find((a) => a.id === agent) ?? installed[0]

  const run = (key: string, action: string) =>
    act(key, async () => {
      await bridge.setupRun(action)
      setWaiting((s) => new Set(s).add(key))
    })

  const actions = (a: AgentCheck) => {
    const again = (kind: string) => (waiting.has(`${kind}:${a.id}`) ? t('Open again') : null)
    switch (agentStep(a)) {
      case 'connected':
        return <Badge tone="ok">{t('Connected')}</Badge>
      case 'sign-in':
        return (
          <button className="ob-btn sm" title={t('Runs {command} in Terminal', { command: a.login })} disabled={busy(`login:${a.id}`)} onClick={() => run(`login:${a.id}`, `login:${a.id}`)}>
            {again('login') ?? t('Sign in')}
          </button>
        )
      case 'installed':
        return (
          <>
            <Badge tone="dim">{t('Installed')}</Badge>
            <button className="ob-btn sm grey" title={t('Runs {command} in Terminal', { command: a.login })} onClick={() => run(`login:${a.id}`, `login:${a.id}`)}>
              {again('login') ?? t('Sign in')}
            </button>
          </>
        )
      case 'install':
        return (
          <button className="ob-btn sm grey" title={a.install && t('Runs {command} in Terminal', { command: a.install })} disabled={busy(`install:${a.id}`)} onClick={() => run(`install:${a.id}`, `install-agent:${a.id}`)}>
            {again('install') ?? t('Install')}
          </button>
        )
    }
  }
  const sub = (a: AgentCheck) =>
    waiting.has(`install:${a.id}`) ? t('Installing in Terminal…') : waiting.has(`login:${a.id}`) ? t('Finish signing in, in Terminal…') : agentStep(a) === 'installed' && a.detail ? a.detail : a.maker
  const hint = (a: AgentCheck) => (a.id === 'claude' && agentStep(a) === 'connected' ? signInLine({ state: 'ok', method: a.method }) : a.detail)

  return (
    <>
      {installed.length > 0 && (
        <ul className="ob-agents" role="radiogroup" aria-label={t('Agent for your first mate')}>
          {installed.map((a) => (
            <li key={a.id} className={`ob-agent${chosen?.id === a.id ? ' on' : ''}`} title={hint(a)}>
              <button className="pick" role="radio" aria-checked={chosen?.id === a.id} aria-label={t('Use {agent} for your first mate', { agent: a.label })} onClick={() => setAgent(a.id)} />
              {chosen?.id === a.id && <span className="first">{t('First mate')}</span>}
              <span className="mk">
                <AgentIcon agent={a.id} size={21} />
              </span>
              <b>{a.label}</b>
              <small>{sub(a)}</small>
              <span className="st">{actions(a)}</span>
            </li>
          ))}
        </ul>
      )}
      {(more || !installed.length) && others.length > 0 && (
        <ul className="ob-more">
          {others.map((a) => (
            <li key={a.id} title={hint(a) ?? a.maker}>
              <span className="name">
                <AgentIcon agent={a.id} size={18} />
                <span>{a.label}</span>
              </span>
              {actions(a)}
            </li>
          ))}
        </ul>
      )}
      <div className="ob-links">
        {installed.length > 0 && others.length > 0 && (
          <button className="btn link" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? t('Fewer agents') : t('More agents ({n})', { n: others.length })}
          </button>
        )}
        {status.agents.some((a) => a.id === 'claude' && a.installed === 'ok') && (
          <button className="btn link" onClick={() => setClaudeKey(!claudeKey)} aria-expanded={claudeKey}>
            {claudeKey ? t('Hide Console API key') : t('Claude with a Console API key instead of your plan…')}
          </button>
        )}
      </div>
      {claudeKey && <ClaudeKey bridge={bridge} />}
      {chosen ? (
        <p className="ob-note">{tx('Your first mate runs on {agent}. Each mate can run on a different agent.', { agent: <b>{chosen.label}</b> })}</p>
      ) : (
        <div className="heads-up">{t('Install at least one agent so your mates have something to run on.')}</div>
      )}
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}

/** Claude Code with a Console API key: the default profile's mode. */
const PROFILE = 'default'

function ClaudeKey({ bridge }: { bridge: Bridge }) {
  const [profile, setProfile] = useState<ProfileView | null>(null)
  const { busy, error, act } = useAct()
  const load = useCallback(async () => {
    try {
      const list = await bridge.api<ProfileView[]>('GET', '/v1/profiles')
      setProfile(list.find((p) => p.name === PROFILE) ?? null)
    } catch {
      setProfile(null)
    }
  }, [bridge])
  useEffect(() => {
    void load()
    return bridge.onFocusChange((f) => f && void load())
  }, [bridge, load])
  const mode: ProfileMode = profile?.mode ?? 'subscription'
  const setMode = (m: ProfileMode) =>
    act('mode', async () => setProfile(await bridge.api<ProfileView>('PATCH', `/v1/profiles/${PROFILE}`, { mode: m })))
  return (
    <ul className="ob-card ob-rows">
      <Row
        lead={<Mark state={mode === 'api_key' ? (profile?.key_set ? 'ok' : 'missing') : 'unknown'} />}
        title={mode === 'api_key' ? t('Claude uses your API key') : t('Use a Console API key')}
        sub={
          mode === 'api_key'
            ? t('Billed per token to your Console organization. Paste the key after ANTHROPIC_API_KEY= in the file and save. ttyl never reads it.')
            : t('Billed per token instead of your Claude plan. You can switch back here or in Profiles….')
        }
        detail={!profile ? <p>{t('Waiting for the background service…')}</p> : mode === 'api_key' && profile.key_file ? <code className="mono">{profile.key_file}</code> : undefined}
      >
        {mode === 'api_key' ? (
          <>
            <button className="ob-btn sm" disabled={busy('key')} onClick={() => act('key', () => bridge.setupRun(`key-file:${PROFILE}`).then(load))}>
              {t('Open key file')}
            </button>
            <button className="ob-btn sm grey" disabled={busy('mode')} onClick={() => setMode('subscription')}>
              {t('Use my plan')}
            </button>
          </>
        ) : (
          <button className="ob-btn sm grey" disabled={!profile || busy('mode')} onClick={() => setMode('api_key')}>
            {t('Switch')}
          </button>
        )}
      </Row>
      {error && <div className="manage-error">{error}</div>}
    </ul>
  )
}

// ---- this Mac -------------------------------------------------------------

function ThisMac(props: PageProps) {
  const { bridge, state, refresh } = props
  const { status } = state
  const { busy, error, act } = useAct()
  const [model, setModel] = useState<number | null>(null)
  const [panel, setPanel] = useState(false)
  const close = useCallback(() => setPanel(false), [])

  useEffect(
    () =>
      bridge.onVoice((ev) => {
        if (ev.kind === 'model') setModel(ev.progress >= 1 ? null : ev.progress)
      }),
    [bridge],
  )

  if (!status) return <p className="dim center">{t('Checking this Mac…')}</p>

  const service = serviceState(status)
  const summary = permissionSummary(state)

  return (
    <>
      <div className="ob-card ob-duo">
        <section>
          <span className="ic" style={{ '--a': '#4fd47f', '--b': '#1f9e8a' } as CSSProperties} aria-hidden="true">
            <Server size={22} />
          </span>
          <h3>{t('This Mac')}</h3>
          <Badge tone={service === 'ok' ? 'ok' : 'dim'}>{service === 'ok' ? t('Ready') : t('Not ready yet')}</Badge>
          <ul className="ob-rows">
            <Row
              lead={<Mark state={service} busy={busy('agent')} />}
              title={t('Background service')}
              hint={t('ttyld keeps mates and routines going after you close the app. Starts at login.')}
              sub={service === 'ok' ? t('running · starts at login') : (status.agent.detail ?? (status.daemon ? undefined : t('Not running.')))}
            >
              {service !== 'ok' && (
                <button className="ob-btn sm" disabled={busy('agent')} onClick={() => act('agent', () => bridge.setupRun('agent').then(refresh))}>
                  {busy('agent') ? t('Setting up…') : status.agent.state === 'missing' ? t('Set up') : t('Fix')}
                </button>
              )}
            </Row>
            <Row
              lead={<Mark state={status.model.state} busy={model !== null} />}
              title={t('Speech model')}
              hint={[t('Local Whisper, for talking to mates. You can also get it later by turning voice on.'), status.model.detail].filter(Boolean).join(' ')}
              sub={status.model.state === 'ok' ? 'base.en' : t('optional')}
              detail={
                model !== null && (
                  <span className="progress" role="progressbar" aria-valuenow={Math.round(model * 100)} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${Math.round(model * 100)}%` }} />
                  </span>
                )
              }
            >
              {status.model.state !== 'ok' && model === null && (
                <button className="ob-btn sm grey" disabled={busy('model')} onClick={() => act('model', () => bridge.setupRun('model').then(refresh))}>
                  {busy('model') ? t('Downloading…') : t('Download')}
                </button>
              )}
            </Row>
          </ul>
        </section>
        <span className="rule" />
        <section>
          <span className="ic" style={{ '--a': '#6aa8ff', '--b': '#3d6ef5' } as CSSProperties} aria-hidden="true">
            <Hand size={22} />
          </span>
          <h3>{t('Permissions')}</h3>
          <Badge tone={summary.tone}>{summary.text}</Badge>
          <p>{t('So mates can reach you, and see what you show them.')}</p>
          <button className="ob-btn" onClick={() => setPanel(true)}>
            {t('Grant…')}
          </button>
        </section>
      </div>
      {panel && <Permissions {...props} close={close} />}
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}

const PERMISSION_ICONS: Record<string, ReactNode> = {
  notifications: <Bell size={17} />,
  terminal: <SquareTerminal size={17} />,
  microphone: <Mic size={17} />,
  'input-monitoring': <Keyboard size={17} />,
  'screen-recording': <Monitor size={17} />,
}

/**
 * The permissions panel over the sheet. Granting one shows macOS's own
 * prompt where there is one; otherwise System Settings opens at the right
 * pane, the row waits, and a line says what to do there.
 */
function Permissions({ bridge, state, recheck, note, close }: PageProps & { close(): void }) {
  /** The permission System Settings was opened for. */
  const [granting, setGranting] = useState<string | null>(null)
  const { busy, error, act } = useAct()
  const ref = useRef<HTMLDivElement>(null)
  const cur = PERMISSIONS.find((p) => p.id === granting)
  const curOn = cur && state.permissions[cur.id] === 'granted'
  const shown = applicable(state)
  // macOS can't report Notifications, so there's nothing to wait for there.
  usePoll(cur !== undefined && cur.how !== 'test' && !curOn, recheck)
  useEffect(() => ref.current?.focus(), [])
  useEffect(() => {
    // Esc closes the panel, not Setup, and ← → don't turn the page under it.
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'setup-close')) close()
      else if (keyIndex(e, 'setup-page') < 0) return
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])

  const openSettings = (p: PermissionSpec) =>
    act(p.id, async () => {
      await bridge.openPermissionSettings(p.id)
      setGranting(p.id)
    })
  const grant = (p: PermissionSpec) =>
    act(p.id, async () => {
      if (p.how === 'test') {
        await bridge.requestPermission(p.id)
        return note(p.id, 'tested')
      }
      const now = await bridge.requestPermission(p.id)
      if (p.how === 'prompt' || now === 'granted') return note(p.id, now)
      // A list in System Settings: asking put ttyl in it, switched off.
      await bridge.openPermissionSettings(p.id)
      setGranting(p.id)
    })

  return (
    <div className="ob-scrim" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className={`ob-panel${granting ? ' granting' : ''}`} role="dialog" aria-modal="true" aria-label={t('Manage permissions')} tabIndex={-1} ref={ref}>
        <button className="icon close" aria-label={t('Close')} title={t('Close (Esc)')} onClick={close}>
          ×
        </button>
        <Hero hero={MARK} size={64} />
        <h2>{t('Manage permissions')}</h2>
        {cur && !curOn && (
          <div className="ob-howto" role="status">
            <span className="arrow" aria-hidden="true">
              ←
            </span>
            <span>
              <b>{cur.how === 'test' ? t('Switch on Allow notifications for ttyl in System Settings.') : t('Switch on ttyl in System Settings.')}</b>{' '}
              {cur.how === 'test'
                ? t('Then send a test again.')
                : `${cur.how === 'list' ? `${t('Not in the list? Press + and pick ttyl in Applications.')} ` : ''}${t('This row turns green when you do.')}`}
            </span>
          </div>
        )}
        <div className="ob-phead">
          <span>{shown.some((p) => p.optional) && t('Only the first two matter to get going.')}</span>
          <button className={`btn link${busy('check') ? ' spinning' : ''}`} onClick={() => act('check', recheck)}>
            <RefreshCw size={12} aria-hidden="true" /> {t('Check again')}
          </button>
        </div>
        <ul className="ob-card ob-plist">
          {shown.map((p) => {
            const s = state.permissions[p.id] ?? 'unknown'
            const tested = p.how === 'test' && state.tested.has(p.id)
            const refused = p.how === 'prompt' && (s === 'denied' || s === 'restricted')
            return (
              <Row
                key={p.id}
                className={granting === p.id ? 'cur' : undefined}
                lead={<span className="pi">{PERMISSION_ICONS[p.id]}</span>}
                title={p.title}
                tag={p.optional ? t('optional') : undefined}
                sub={
                  refused
                    ? s === 'restricted'
                      ? t('Blocked by your Mac’s settings')
                      : t('You said no. Switch it on in System Settings if you change your mind.')
                    : tested
                      ? t('Test sent: did it show up?')
                      : p.why
                }
              >
                {s === 'granted' ? (
                  <Badge tone="ok">
                    <CheckIcon size={12} aria-hidden="true" /> {t('Allowed')}
                  </Badge>
                ) : granting === p.id && p.how !== 'test' ? (
                  <Badge tone="dim">{t('Waiting…')}</Badge>
                ) : refused ? (
                  <button className="ob-btn sm" disabled={busy(p.id)} onClick={() => openSettings(p)}>
                    {t('Open Settings')}
                  </button>
                ) : (
                  <>
                    <button className="ob-btn sm grey" disabled={busy(p.id)} onClick={() => grant(p)}>
                      {tested ? t('Send again') : t('Grant…')}
                    </button>
                    {tested && (
                      <button className="btn link" onClick={() => openSettings(p)}>
                        {t('Open Settings')}
                      </button>
                    )}
                  </>
                )}
              </Row>
            )
          })}
        </ul>
        {cur?.reopen && curOn && (
          <p className="ob-reopen">{t('macOS needs ttyl to reopen before it can record the screen. Quit ttyl ({key}) and open it again: Setup comes back to this page.', { key: keyLabel('Mod+Q') })}</p>
        )}
        {error && <div className="manage-error">{error}</div>}
        <div className="ob-pfoot">
          <span>{t('Optional ones can wait. Change any of them later in System Settings.')}</span>
          <button className="ob-next" onClick={close}>
            {t('Done')}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---- phone (Tailscale) --------------------------------------------------------

function Step({ n, ok, busy, title, sub, detail, children }: { n: number; ok: boolean; busy?: boolean; title: ReactNode; sub: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <li>
      <span className={`num${ok ? ' ok' : ''}${busy ? ' busy' : ''}`}>{ok ? <CheckIcon size={11} strokeWidth={3.5} aria-label={t('done')} /> : n}</span>
      <b>{title}</b>
      <p>{sub}</p>
      {detail && <p className="detail">{detail}</p>}
      {children}
    </li>
  )
}

function Phone({ bridge, state: { status }, refresh }: PageProps) {
  const { busy, error, act } = useAct()
  const [waiting, setWaiting] = useState(false)
  const [remote, setRemote] = useState<RemoteView | null>(null)
  const ts = status?.tailscale
  const step = tailscaleStep(ts)
  usePoll(waiting && step !== 'ready', refresh)
  useEffect(() => {
    if (step === 'ready') setWaiting(false)
  }, [step])
  // Don't spin forever: after two minutes stop checking and let the button
  // be pressed again. Coming back to the window still checks.
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setWaiting(false), WAIT_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [waiting])
  useEffect(() => {
    let live = true
    bridge
      .api<RemoteView>('GET', '/v1/remote')
      .then((r) => live && setRemote(r))
      .catch(() => {})
    const off = bridge.onEvent((ev) => {
      if (ev && ev.type === 'remote') setRemote(ev.remote)
    })
    return () => {
      live = false
      off()
    }
  }, [bridge])

  if (!status) return <p className="dim center">{t('Looking for Tailscale…')}</p>

  const run = (action: string) =>
    act(action, async () => {
      await bridge.setupRun(action)
      setWaiting(true)
    })
  const installed = !!ts?.installed
  const signedIn = step === 'ready'
  // The command-line install (Homebrew's formula) has no app to open.
  const cli = ts?.kind === 'cli'
  const code = (command: string) => <code className="mono">{command}</code>

  return (
    <>
      <ol className="ob-card ob-steps">
        <Step
          n={1}
          ok={installed}
          busy={waiting && step === 'install'}
          title={installed ? t('Tailscale installed') : t('Install Tailscale')}
          sub={
            installed
              ? t('A private network only your own devices join.')
              : ts?.install
                ? tx('Runs {command} in Terminal. macOS asks for your password once.', { command: code(ts.install) })
                : t('Opens Tailscale in the Mac App Store.')
          }
          detail={waiting && step === 'install' ? t('Installing… this page checks again on its own.') : undefined}
        >
          {!installed && (
            <button className="ob-btn sm" disabled={busy('tailscale:install')} onClick={() => run('tailscale:install')}>
              {waiting ? t('Open again') : t('Install')}
            </button>
          )}
        </Step>
        <Step
          n={2}
          ok={signedIn}
          busy={waiting && installed && !signedIn}
          title={signedIn ? (ts?.login ? t('Signed in as {login}', { login: ts.login }) : t('Signed in')) : t('Sign in to Tailscale')}
          sub={
            signedIn
              ? ts?.dns_name
                ? tx('This Mac is {name} on your tailnet.', { name: <span className="mono">{ts.dns_name}</span> })
                : t('This Mac is on your tailnet.')
              : cli && ts?.start
                ? tx('Runs {command} in Terminal. It asks for your password, then shows a link to sign in. Use the same account on your iPhone.', { command: code(ts.start) })
                : t('Use the same account on your iPhone.')
          }
          detail={installed && !signedIn ? ts?.detail : undefined}
        >
          {installed && !signedIn && (
            <button className="ob-btn sm" disabled={busy('tailscale:open')} onClick={() => run('tailscale:open')}>
              {step === 'sign-in' ? t('Sign in') : cli ? t('Start Tailscale') : t('Open Tailscale')}
            </button>
          )}
        </Step>
        <Step
          n={3}
          ok={!!remote?.enabled}
          title={t('Let your phone in')}
          sub={remote?.enabled ? t('On. Pair your iPhone from Settings › Phone whenever you like.') : t('Only phones you pair with a one-time code.')}
        >
          {signedIn && (
            <label className="switch">
              <input
                type="checkbox"
                aria-label={t('Let your phone reach this Mac')}
                checked={!!remote?.enabled}
                disabled={!remote || busy('remote')}
                onChange={(e) => act('remote', async () => setRemote(await bridge.api<RemoteView>('PUT', '/v1/remote', { enabled: e.target.checked })))}
              />
              <span aria-hidden="true" />
            </label>
          )}
        </Step>
      </ol>
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}

// ---- your apps ----------------------------------------------------------------

/** The apps Setup offers; the rest wait in Settings › Apps. */
const SETUP_APPS = ['slack', 'gmail', 'github', 'linear', 'notion']

function Apps({ bridge }: PageProps) {
  const apps = useIntegrations(bridge, PROFILE)
  const shown = SETUP_APPS.flatMap((id) => apps.items?.find((i) => i.id === id) ?? [])
  return (
    <>
      {apps.items === null && !apps.error && <p className="ob-note">{t('Loading apps…')}</p>}
      <ul className="ob-apps">
        {shown.map((i) => {
          const l = appLook(i)
          const icon = APP_ICONS[i.id]
          return (
            <li key={i.id} title={`${i.blurb} · ${l.label}`}>
              <span
                className="ic"
                style={icon && { backgroundColor: icon.bg, backgroundImage: `url("${icon.src}")`, backgroundSize: `${100 - 2 * icon.pad}%` }}
                aria-hidden="true"
              />
              {i.name}
              {i.state === 'connected' || i.shared ? (
                <Badge tone={i.state === 'connected' ? 'ok' : 'dim'}>{l.label}</Badge>
              ) : (
                <button className={`ob-btn sm${l.action === 'connect' || l.action === 'setup' ? ' grey' : ''}`} onClick={() => void apps.act(i)}>
                  {l.actionLabel}
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {shown.map((i) => (
        <IntegrationExtras key={i.id} bridge={bridge} apps={apps} integration={i} />
      ))}
      <p className="ob-note">{t('Google Drive, Jira, Sentry and more are in Settings › Apps.')}</p>
      {apps.error && <div className="manage-error">{apps.error}</div>}
    </>
  )
}

// ---- first mate -------------------------------------------------------------

function FirstMate({ bridge, state: { status }, agent, setAgent }: PageProps) {
  const [name, setName] = useState('')
  const [text, setText] = useState(t('Hi! What can you help me with?'))
  const [created, setCreated] = useState<string | null>(null)
  const { busy, error, act } = useAct()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  const usable = (status?.agents ?? []).filter((a) => a.installed === 'ok')
  const chosen = usable.find((a) => a.id === agent) ?? usable[0]
  const nameOk = validName(name)
  const send = () =>
    act('send', async () => {
      const res = await bridge.api<SendResult>('POST', '/v1/messages', {
        targets: { all: false, ids: [], names: [] },
        text: text.trim(),
        new_name: name ? name.toLowerCase() : null,
        // An agent by its id, and Claude as '' (its profile's model) over a default agent.
        new_model: chosen ? (chosen.id === 'claude' ? '' : chosen.id) : null,
        via: 'new',
      })
      const id = res.created[0] ?? res.deliveries[0]?.mate_id
      if (id) {
        setCreated(id)
        await bridge.openBox(id, { focus: false })
      }
    })

  if (created) {
    return (
      <div className="ob-card first-done">
        <b>{name ? t('{name} is on its way', { name }) : t('Your first mate is on its way')}</b>
        <p className="dim">
          {window.__TTYL_BIND__
            ? tx('Its box is open. To talk to your mates from any app, bind a key to {command} in your desktop’s settings.', { command: <code>ttyl app toggle</code> })
            : t('Its box is open. Press {key} any time to talk to your mates.', { key: keyLabel('Alt+Space') })}
        </p>
      </div>
    )
  }

  return (
    <>
      <form
        className="ob-card first-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (nameOk && text.trim()) void send()
        }}
      >
        {usable.length > 1 && (
          <div className="field">
            <span>{t('Runs on')}</span>
            <div className="agent-chips" role="radiogroup" aria-label={t('Agent')}>
              {usable.map((a) => (
                <button
                  type="button"
                  key={a.id}
                  role="radio"
                  aria-checked={chosen?.id === a.id}
                  className={`agent-chip ${chosen?.id === a.id ? 'on' : ''}`}
                  onClick={() => setAgent(a.id)}
                >
                  <AgentIcon agent={a.id} size={14} /> {a.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <label>
          <span>{t('Name')}</span>
          <input
            ref={input}
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase())}
            placeholder="research"
            maxLength={16}
            aria-invalid={!nameOk}
          />
          {!nameOk && <small className="warn">{t('A letter first, then letters, digits or dashes.')}</small>}
        </label>
        <label>
          <span>{t('First message')}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} />
        </label>
        <div className="first-actions">
          <button className="ob-btn" type="submit" disabled={!nameOk || !text.trim() || busy('send') || !status?.daemon}>
            {busy('send') ? t('Starting…') : chosen ? t('Start mate on {agent}', { agent: chosen.label }) : t('Start mate')}
          </button>
          {!status?.daemon && <small className="dim">{t('Waiting for the background service. Set it up under This Mac.')}</small>}
        </div>
      </form>
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}
