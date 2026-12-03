// First-run setup: one glass window that walks through the agents mates run
// on, what this Mac needs, the macOS permissions ttyl uses, phone access
// over Tailscale and the first mate. Shown on first launch and from
// "Setup…" in the menu bar menu.
//
// ttyl never sees an agent's credentials (docs/SPEC.md, rule 2). Sign-in
// opens the agent's own login in Terminal (`claude auth login`,
// `codex login`, …); afterwards the window only asks the agent whether it
// is signed in. Installs run visibly in Terminal too, so every step shows.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, Check as CheckIcon, Keyboard, Laptop, Mic, Monitor, RefreshCw, Smartphone, SquareTerminal } from 'lucide-react'
import { AgentIcon } from '../components/AgentIcon.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph } from '../lib/glyphs.tsx'
import {
  agentStep,
  agentsReady,
  defaultAgent,
  permissionLabel,
  serviceState,
  shortVersion,
  signInLine,
  sortAgents,
  tailscaleStep,
  toolsReady,
  validName,
  type AgentCheck,
  type Check,
  type CheckState,
  type PermissionState,
  type SetupStatus,
} from '../lib/setup.ts'
import type { ProfileMode, ProfileView, RemoteView, SendResult } from '../lib/types.ts'
import { matches } from '../lib/keys.ts'
import { PAGES, PERMISSIONS, type PageProps } from '../onboarding/steps.ts'
import { t, tx } from '../lib/i18n/index.ts'

/** How often to re-check while something installs or signs in in Terminal. */
const POLL_MS = 2500
/** How long to keep checking for Tailscale after opening it. */
const WAIT_LIMIT_MS = 120_000

function useSetup(bridge: Bridge) {
  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    try {
      setStatus(await bridge.setupStatus())
      setError(null)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }, [bridge])
  useEffect(() => {
    void refresh()
    // Coming back from Terminal or System Settings: look again.
    return bridge.onFocusChange((f) => f && void refresh())
  }, [bridge, refresh])
  return { status, error, refresh }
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
  const [page, setPage] = useState(0)
  const { status, error, refresh } = useSetup(bridge)
  const [picked, setPicked] = useState<string | null>(null)
  const agent = picked ?? defaultAgent(status)
  const spec = PAGES[page]!
  const last = page === PAGES.length - 1
  const next = useCallback(() => setPage((p) => Math.min(p + 1, PAGES.length - 1)), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'setup-close') && !(e.target as HTMLElement).closest('input, textarea')) void bridge.hideOnboarding()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])

  const props: PageProps = { bridge, status, refresh, next, agent, setAgent: setPicked }
  const Custom = spec.Component
  let body: React.ReactNode
  switch (spec.id) {
    case 'welcome':
      body = <Welcome />
      break
    case 'agents':
      body = <Agents {...props} />
      break
    case 'tools':
      body = <Tools {...props} />
      break
    case 'permissions':
      body = <Permissions bridge={bridge} />
      break
    case 'phone':
      body = <Phone {...props} />
      break
    case 'first':
      body = <FirstMate {...props} />
      break
    default:
      body = Custom ? <Custom {...props} /> : null
  }

  const blocked = (spec.id === 'tools' && !toolsReady(status)) || (spec.id === 'agents' && !!status && !agentsReady(status))

  return (
    <div className={`onboarding glass page-${spec.id}`} role="dialog" aria-label={t('Set up ttyl')}>
      <header>
        <ol className="dots" aria-label={t('Setup steps')}>
          {PAGES.map((p, i) => (
            <li key={p.id} className={i === page ? 'on' : i < page ? 'done' : ''}>
              <button onClick={() => setPage(i)} aria-current={i === page ? 'step' : undefined} aria-label={`${i + 1}. ${p.title}`} title={p.title} />
            </li>
          ))}
        </ol>
        <button className="icon close" aria-label={t('Close')} title={t('Close (Esc). Setup opens again from the menu bar.')} onClick={() => bridge.hideOnboarding()}>
          ×
        </button>
      </header>
      <main className="onboarding-body" key={spec.id}>
        <div className="column">
          {body}
          {error && <div className="manage-error">{error}</div>}
        </div>
      </main>
      <footer>
        <div className="buttons">
          {page > 0 && (
            <button className="pill" onClick={() => setPage(page - 1)}>
              {t('Back')}
            </button>
          )}
          {last ? (
            <button className="pill primary" onClick={() => void bridge.setupFinish().then(() => bridge.hideOnboarding())}>
              {t('Finish')}
            </button>
          ) : (
            <button
              className={blocked ? 'pill' : 'pill primary'}
              onClick={next}
              title={blocked ? t('Mates won’t start until this is in place') : undefined}
            >
              {page === 0 ? t('Get started') : blocked ? t('Continue anyway') : t('Continue')}
            </button>
          )}
        </div>
        {spec.optional && !last && (
          <button className="skip" onClick={next}>
            {t('Skip for now')}
          </button>
        )}
      </footer>
    </div>
  )
}

// ---- pieces ---------------------------------------------------------------

function Mark({ state, busy }: { state: CheckState | 'busy'; busy?: boolean }) {
  const s = busy ? 'busy' : state
  const text = { ok: '✓', missing: '', problem: '!', unknown: '?', busy: '' }[s]
  const label = {
    ok: t('done'),
    missing: t('not set up'),
    problem: t('needs attention'),
    unknown: t('unknown'),
    busy: t('working'),
  }[s]
  return (
    <span className={`mark ${s}`} role="img" aria-label={label}>
      {text}
    </span>
  )
}

function Row({
  state,
  busy,
  icon,
  title,
  meta,
  why,
  detail,
  children,
}: {
  state: CheckState
  busy?: boolean
  /** Shown instead of the status mark; the badge or button says the state. */
  icon?: React.ReactNode
  title: React.ReactNode
  meta?: string
  why?: React.ReactNode
  detail?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <li className={`setup-row ${state}`}>
      {icon ? <span className="row-icon">{icon}</span> : <Mark state={state} busy={busy} />}
      <div className="main">
        <div className="line1">
          <span className="who">{title}</span>
          {meta && <span className="mono dim meta">{meta}</span>}
        </div>
        {why && <div className="why dim">{why}</div>}
        {detail && <div className="detail">{detail}</div>}
      </div>
      <div className="row-actions">{children}</div>
    </li>
  )
}

function Badge({ tone, children }: { tone: 'ok' | 'warn' | 'dim'; children: React.ReactNode }) {
  return <span className={`ob-badge ${tone}`}>{children}</span>
}

/** Runs an action, showing its error under the list. */
function useAct() {
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const act = async (key: string, f: () => Promise<unknown>) => {
    setRunning((s) => new Set(s).add(key))
    setError(null)
    try {
      await f()
    } catch (e) {
      setError(String((e as Error).message ?? e))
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

function Title({ children, sub }: { children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="title">
      <h1>{children}</h1>
      {sub && <p className="sub">{sub}</p>}
    </div>
  )
}

// ---- welcome --------------------------------------------------------------

const WELCOME_AGENTS = ['claude', 'codex', 'gemini', 'cursor', 'opencode', 'copilot']

function Welcome() {
  return (
    <div className="welcome">
      <div className="hero" aria-hidden="true">
        {[3, 1, 5, 2, 4].map((slot, i) => (
          <span key={slot} className={`glass tile t${i}`}>
            <Glyph slot={slot} size={i === 2 ? 40 : 28} />
          </span>
        ))}
      </div>
      <h1 className="big">{t('Build your crew.')}</h1>
      <p className="sub">
        {t('ttyl runs your coding agents as mates on this Mac. Talk to them, line them up, answer them from your phone. Bring the plans you already pay for.')}
      </p>
      <div className="works-with">
        <span className="icons" aria-hidden="true">
          {WELCOME_AGENTS.map((id) => (
            <AgentIcon key={id} agent={id} size={18} />
          ))}
        </span>
        <span className="dim">{t('Claude Code, Codex, Gemini CLI, Cursor, OpenCode, Copilot and more')}</span>
      </div>
    </div>
  )
}

// ---- agents -----------------------------------------------------------------

function Agents({ bridge, status, refresh, agent, setAgent }: PageProps) {
  const { busy, error, act } = useAct()
  const [waiting, setWaiting] = useState<Set<string>>(new Set())
  const [more, setMore] = useState(false)
  const [claudeKey, setClaudeKey] = useState(false)
  usePoll(waiting.size > 0, refresh)
  // Stop waiting once a row reaches the step it was waiting for.
  useEffect(() => {
    if (!status) return
    const done = [...waiting].filter((w) => {
      const [kind, id] = w.split(':')
      const a = status.agents.find((x) => x.id === id)
      return a && (kind === 'install' ? a.installed === 'ok' : a.signed_in === 'ok')
    })
    if (done.length) setWaiting((s) => new Set([...s].filter((w) => !done.includes(w))))
  }, [status, waiting])

  if (!status) return <p className="dim center">{t('Looking for agents on this Mac…')}</p>

  const list = sortAgents(status.agents)
  const installed = list.filter((a) => a.installed === 'ok')
  const others = list.filter((a) => a.installed !== 'ok')
  const shown = installed.length && !more ? installed : list

  const run = (key: string, action: string) =>
    act(key, async () => {
      await bridge.setupRun(action)
      setWaiting((s) => new Set(s).add(key))
    })

  const row = (a: AgentCheck) => {
    const step = agentStep(a)
    const installing = waiting.has(`install:${a.id}`)
    const signing = waiting.has(`login:${a.id}`)
    const usable = a.installed === 'ok'
    const sub =
      installing ? t('Installing in Terminal…')
      : signing ? t('Finish signing in, in Terminal…')
      : a.id === 'claude' && step === 'connected' ? signInLine({ state: 'ok', method: a.method })
      : step === 'install' ? a.maker
      : a.detail ?? a.maker
    return (
      <li key={a.id} className={`agent-row ${usable ? '' : 'absent'} ${agent === a.id ? 'on' : ''}`}>
        <button
          className="radio-hit"
          role="radio"
          aria-checked={agent === a.id}
          aria-label={t('Use {agent} for your first mate', { agent: a.label })}
          disabled={!usable}
          onClick={() => setAgent(a.id)}
        >
          <span className="radio" aria-hidden="true" />
        </button>
        <span className="agent-mark">
          <AgentIcon agent={a.id} size={20} />
        </span>
        <span className="main">
          <b>{a.label}</b>
          <span className="dim sub-line">{sub}</span>
        </span>
        <span className="row-actions">
          {step === 'connected' && <Badge tone="ok">{t('Connected')}</Badge>}
          {step === 'installed' && <Badge tone="dim">{t('Installed')}</Badge>}
          {step === 'sign-in' && (
            <button className="btn primary" disabled={busy(`login:${a.id}`)} onClick={() => run(`login:${a.id}`, `login:${a.id}`)}>
              {signing ? t('Open again') : t('Sign in')}
            </button>
          )}
          {step === 'installed' && (
            <button className="btn" title={t('Runs {command} in Terminal', { command: a.login ?? '' })} onClick={() => run(`login:${a.id}`, `login:${a.id}`)}>
              {t('Sign in')}
            </button>
          )}
          {step === 'install' && (
            <button className="btn" title={t('Runs {command} in Terminal', { command: a.install ?? '' })} disabled={busy(`install:${a.id}`)} onClick={() => run(`install:${a.id}`, `install-agent:${a.id}`)}>
              {installing ? t('Open again') : t('Install')}
            </button>
          )}
        </span>
      </li>
    )
  }

  return (
    <>
      <Title sub={t('Sign in once, in each agent’s own app. Your mates use your plans, and ttyl never sees a password or token.')}>
        {t('Connect your agents')}
      </Title>
      <div className="list-head">
        <span>{t('Pick one for your first mate')}</span>
        <button className="btn link" onClick={() => refresh()}>
          <RefreshCw size={12} aria-hidden="true" /> {t('Check again')}
        </button>
      </div>
      <ul className="agent-list" role="radiogroup" aria-label={t('Agent for your first mate')}>
        {shown.map(row)}
      </ul>
      <div className="list-foot">
        <span className="dim">{t('Each mate can run on a different agent. Switch any time with /model.')}</span>
        {installed.length > 0 && others.length > 0 && (
          <button className="btn link" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? t('Fewer agents') : t('More agents ({n})', { n: others.length })}
          </button>
        )}
      </div>
      {!installed.length && <div className="heads-up">{t('Install at least one agent so your mates have something to run on.')}</div>}
      {status.agents.some((a) => a.id === 'claude' && a.installed === 'ok') && (
        <>
          <button className="btn link key-link" onClick={() => setClaudeKey(!claudeKey)} aria-expanded={claudeKey}>
            {claudeKey ? t('Hide Console API key') : t('Claude with a Console API key instead of your plan…')}
          </button>
          {claudeKey && <ClaudeKey bridge={bridge} />}
        </>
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
    <ul className="setup-list">
      <Row
        state={mode === 'api_key' ? (profile?.key_set ? 'ok' : 'missing') : 'unknown'}
        title={mode === 'api_key' ? t('Claude uses your API key') : t('Use a Console API key')}
        why={
          mode === 'api_key'
            ? t(
                'Billed per token to your Console organization. Paste the key after ANTHROPIC_API_KEY= in the file and save. ttyl never reads it.',
              )
            : t('Billed per token instead of your Claude plan. You can switch back here or in Profiles….')
        }
        detail={!profile ? t('Waiting for the background service…') : mode === 'api_key' && profile.key_file ? <code className="mono">{profile.key_file}</code> : undefined}
      >
        {mode === 'api_key' ? (
          <span className="row-buttons">
            <button className="btn primary" disabled={busy('key')} onClick={() => act('key', () => bridge.setupRun(`key-file:${PROFILE}`).then(load))}>
              {t('Open key file')}
            </button>
            <button className="btn" disabled={busy('mode')} onClick={() => setMode('subscription')}>
              {t('Use my plan')}
            </button>
          </span>
        ) : (
          <button className="btn" disabled={!profile || busy('mode')} onClick={() => setMode('api_key')}>
            {t('Switch')}
          </button>
        )}
      </Row>
      {error && <div className="manage-error">{error}</div>}
    </ul>
  )
}

// ---- this Mac -------------------------------------------------------------

const TOOL_TEXT: Record<string, { title: string; why: string }> = {
  tmux: { title: 'tmux', why: t('Keeps each mate’s session running in the background.') },
  bun: { title: 'Bun', why: t('Runs the small worker that connects each agent to ttyl.') },
}

function Tools({ bridge, status, refresh }: PageProps) {
  const { busy, error, act } = useAct()
  const [installing, setInstalling] = useState<Set<string>>(new Set())
  const [model, setModel] = useState<number | null>(null)

  usePoll(installing.size > 0, refresh)
  useEffect(() => {
    if (!status) return
    const done = [...installing].filter((id) => status.tools.find((x) => x.id === id)?.state === 'ok')
    if (done.length) setInstalling((s) => new Set([...s].filter((id) => !done.includes(id))))
  }, [status, installing])
  useEffect(
    () =>
      bridge.onVoice((ev) => {
        if (ev.kind === 'model') setModel(ev.progress >= 1 ? null : ev.progress)
      }),
    [bridge],
  )

  if (!status) return <p className="dim center">{t('Checking this Mac…')}</p>

  const install = (tool: Check) =>
    act(tool.id, async () => {
      await bridge.setupRun(`install:${tool.id}`)
      setInstalling((s) => new Set(s).add(tool.id))
    })
  const service = serviceState(status)
  // Claude Code is one agent among many now; it lives on the agents page.
  const tools = status.tools.filter((x) => x.id !== 'claude')

  return (
    <>
      <Title sub={t('Installs open in Terminal so you can see every step and answer any password prompt. This page checks again on its own.')}>
        {t('Get this Mac ready')}
      </Title>
      <ul className="setup-list">
        {tools.map((tool) => {
          const text = TOOL_TEXT[tool.id] ?? { title: tool.id, why: '' }
          const waiting = installing.has(tool.id)
          return (
            <Row
              key={tool.id}
              state={tool.state}
              busy={waiting}
              title={text.title}
              meta={shortVersion(tool.version)}
              why={text.why}
              detail={
                waiting ? t('Installing in Terminal…') : tool.state !== 'ok' && tool.install ? <code className="mono">{tool.install}</code> : tool.detail
              }
            >
              {tool.state !== 'ok' && tool.install && (
                <button className="btn primary" disabled={busy(tool.id)} onClick={() => install(tool)}>
                  {waiting ? t('Open again') : tool.state === 'problem' ? t('Reinstall') : t('Install')}
                </button>
              )}
            </Row>
          )
        })}
        <Row
          state={service}
          title={t('Background service')}
          meta={service === 'ok' ? t('running') : undefined}
          why={t('ttyld keeps mates and routines going after you close the app. Starts at login.')}
          detail={service !== 'ok' ? (status.agent.detail ?? (status.daemon ? undefined : t('Not running.'))) : undefined}
        >
          {service !== 'ok' && (
            <button className="btn primary" disabled={busy('agent')} onClick={() => act('agent', () => bridge.setupRun('agent').then(refresh))}>
              {busy('agent') ? t('Setting up…') : status.agent.state === 'missing' ? t('Set up') : t('Fix')}
            </button>
          )}
        </Row>
        <Row
          state={status.model.state}
          busy={model !== null}
          title={t('Speech model')}
          meta={status.model.state === 'ok' ? 'base.en' : t('optional')}
          why={t('Local Whisper, for talking to mates. You can also get it later by turning voice on.')}
          detail={
            model !== null ? (
              <span className="progress" role="progressbar" aria-valuenow={Math.round(model * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${Math.round(model * 100)}%` }} />
              </span>
            ) : (
              status.model.detail
            )
          }
        >
          {status.model.state !== 'ok' && model === null && (
            <button className="btn" disabled={busy('model')} onClick={() => act('model', () => bridge.setupRun('model').then(refresh))}>
              {busy('model') ? t('Downloading…') : t('Download')}
            </button>
          )}
        </Row>
      </ul>
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}

// ---- permissions ------------------------------------------------------------

const PERMISSION_ICONS: Record<string, React.ReactNode> = {
  notifications: <Bell size={16} />,
  terminal: <SquareTerminal size={16} />,
  microphone: <Mic size={16} />,
  'input-monitoring': <Keyboard size={16} />,
  'screen-recording': <Monitor size={16} />,
}

function Permissions({ bridge }: { bridge: Bridge }) {
  const [states, setStates] = useState<Record<string, PermissionState>>({})
  const [tested, setTested] = useState<Set<string>>(new Set())
  const { busy, error, act } = useAct()
  const load = useCallback(async () => {
    const entries = await Promise.all(PERMISSIONS.map(async (p) => [p.id, await bridge.permissionStatus(p.id)] as const))
    setStates(Object.fromEntries(entries))
  }, [bridge])
  useEffect(() => {
    void load()
    return bridge.onFocusChange((f) => f && void load())
  }, [bridge, load])

  return (
    <>
      <Title sub={t('macOS asks you about each of these once. Only the first two matter to get going; change any of them later in System Settings.')}>
        {t('ttyl asks your Mac for a few things')}
      </Title>
      <div className="list-head">
        <span>{t('Permissions')}</span>
        <button className="btn link" onClick={() => void load()}>
          <RefreshCw size={12} aria-hidden="true" /> {t('Check again')}
        </button>
      </div>
      <ul className="setup-list grouped">
        {PERMISSIONS.map((p) => {
          const s = states[p.id] ?? 'unknown'
          const label = p.test && tested.has(p.id) ? { text: t('Test sent: did it show up?'), tone: 'dim' as const } : permissionLabel(s)
          const mark: CheckState = s === 'granted' ? 'ok' : s === 'denied' || s === 'restricted' ? 'problem' : s === 'unknown' ? 'unknown' : 'missing'
          return (
            <Row
              key={p.id}
              state={mark}
              icon={PERMISSION_ICONS[p.id]}
              title={p.title}
              meta={p.optional ? t('optional') : undefined}
              why={p.why}
              detail={s !== 'granted' ? <span className={`tone ${label.tone}`}>{label.text}</span> : undefined}
            >
              {s === 'granted' && (
                <Badge tone="ok">
                  <CheckIcon size={12} aria-hidden="true" /> {t('Allowed')}
                </Badge>
              )}
              {s !== 'granted' && s !== 'denied' && s !== 'restricted' && (
                <button
                  className={p.optional ? 'btn' : 'btn primary'}
                  disabled={busy(p.id)}
                  onClick={() =>
                    act(p.id, async () => {
                      const next = await bridge.requestPermission(p.id)
                      setStates((x) => ({ ...x, [p.id]: next }))
                      if (p.test) setTested((x) => new Set(x).add(p.id))
                    })
                  }
                >
                  {p.test ? (tested.has(p.id) ? t('Send again') : t('Send a test')) : s === 'unknown' ? t('Check') : t('Grant')}
                </button>
              )}
              {(s === 'denied' || s === 'restricted' || (p.test && tested.has(p.id))) && (
                <button className={s === 'denied' ? 'btn primary' : 'btn'} onClick={() => act(p.id, () => bridge.openPermissionSettings(p.id))}>
                  {t('Open Settings')}
                </button>
              )}
            </Row>
          )
        })}
      </ul>
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}

// ---- phone (Tailscale) --------------------------------------------------------

function Phone({ bridge, status, refresh }: PageProps) {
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

  const run = (action: string) =>
    act(action, async () => {
      await bridge.setupRun(action)
      setWaiting(true)
    })
  const signedIn = step === 'ready'
  // The command-line install (Homebrew's formula) has no app to open.
  const cli = ts?.kind === 'cli'

  return (
    <>
      <div className="phone-hero" aria-hidden="true">
        <span className="device mac glass">
          <Laptop size={26} strokeWidth={1.6} />
        </span>
        <span className="wire" />
        <span className="device phone glass">
          <Smartphone size={20} strokeWidth={1.6} />
        </span>
      </div>
      <Title
        sub={t(
          'Answer asks and keep an eye on your mates from your iPhone. They keep running on this Mac; the phone reaches it over Tailscale, a private network only your own devices join.',
        )}
      >
        {t('Take your mates with you')}
      </Title>
      {!status ? (
        <p className="dim center">{t('Looking for Tailscale…')}</p>
      ) : (
        <ol className="setup-list steps-list">
          <Row
            state={ts?.installed ? 'ok' : 'missing'}
            busy={waiting && step === 'install'}
            title={t('Install Tailscale')}
            meta={ts?.installed ? t('installed') : undefined}
            why={
              ts?.installed ? undefined : ts?.install ? (
                tx('Runs {command} in Terminal. macOS asks for your password once.', {
                  command: <code className="mono">{ts.install}</code>,
                })
              ) : (
                t('Opens Tailscale in the Mac App Store.')
              )
            }
            detail={waiting && step === 'install' ? t('Installing… this page checks again on its own.') : undefined}
          >
            {!ts?.installed && (
              <button className="btn primary" disabled={busy('tailscale:install')} onClick={() => run('tailscale:install')}>
                {waiting ? t('Open again') : t('Install')}
              </button>
            )}
          </Row>
          <Row
            state={signedIn ? 'ok' : ts?.installed ? 'problem' : 'missing'}
            busy={waiting && ts?.installed && !signedIn}
            title={signedIn ? (ts?.login ? t('Signed in as {login}', { login: ts.login }) : t('Signed in')) : t('Sign in to Tailscale')}
            meta={signedIn ? ts?.dns_name : undefined}
            why={
              signedIn ? (
                t('This Mac is on your tailnet.')
              ) : cli && ts?.start ? (
                tx('Runs {command} in Terminal. It asks for your password, then shows a link to sign in. Use the same account on your iPhone.', {
                  command: <code className="mono">{ts.start}</code>,
                })
              ) : (
                t('Use the same account on your iPhone. Google, Apple, GitHub and Microsoft sign-ins all work.')
              )
            }
            detail={ts?.installed && !signedIn ? ts.detail : undefined}
          >
            {ts?.installed && !signedIn && (
              <button className="btn primary" disabled={busy('tailscale:open')} onClick={() => run('tailscale:open')}>
                {step === 'sign-in' ? t('Sign in') : cli ? t('Start Tailscale') : t('Open Tailscale')}
              </button>
            )}
          </Row>
          <Row
            state={remote?.enabled ? 'ok' : 'missing'}
            title={t('Let your phone in')}
            why={t('ttyl listens on this Mac’s Tailscale address only, and only for phones you pair with a one-time code.')}
            detail={remote?.enabled ? t('On. Pair your iPhone from Settings › Phone whenever you like.') : undefined}
          >
            {signedIn && (
              <label className="switch">
                <input
                  type="checkbox"
                  aria-label={t('Let your phone reach this Mac')}
                  checked={!!remote?.enabled}
                  disabled={!remote || busy('remote')}
                  onChange={(e) =>
                    act('remote', async () => setRemote(await bridge.api<RemoteView>('PUT', '/v1/remote', { enabled: e.target.checked })))
                  }
                />
                <span aria-hidden="true" />
              </label>
            )}
          </Row>
        </ol>
      )}
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}

// ---- first mate -------------------------------------------------------------

function FirstMate({ bridge, status, agent, setAgent }: PageProps) {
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
        // Claude is the default; any other agent is named by its id.
        new_model: chosen && chosen.id !== 'claude' ? chosen.id : null,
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
      <div className="first-done">
        <Title sub={t('Its box is open. Press ⌥Space any time to talk to your mates.')}>
          {name ? t('{name} is on its way', { name }) : t('Your first mate is on its way')}
        </Title>
      </div>
    )
  }

  return (
    <>
      <Title sub={t('Give it a name if you like, or leave it blank and it will suggest one.')}>{t('Say hello to your first mate')}</Title>
      <form
        className="first-form"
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
          <button className="btn primary" type="submit" disabled={!nameOk || !text.trim() || busy('send') || !status?.daemon}>
            {busy('send') ? t('Starting…') : chosen ? t('Start mate on {agent}', { agent: chosen.label }) : t('Start mate')}
          </button>
          {!status?.daemon && <small className="dim">{t('Waiting for the background service. Set it up under This Mac.')}</small>}
        </div>
      </form>
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}
