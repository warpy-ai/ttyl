// First-run setup: one glass window that walks through the tools Clippy
// needs, the macOS permissions it uses, how clippys reach Claude, and the
// first clippy. Shown on first launch and from "Setup…" in the menu bar menu.
//
// Clippy never sees Claude credentials (docs/SPEC.md, rule 2). Sign-in opens
// Claude Code's own `claude auth login` in Terminal; afterwards the window
// only reads `claude auth status`.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph } from '../lib/glyphs.tsx'
import {
  permissionLabel,
  planSignedIn,
  serviceState,
  shortVersion,
  signInLine,
  toolsReady,
  validName,
  type Check,
  type CheckState,
  type PermissionState,
  type SetupStatus,
} from '../lib/setup.ts'
import type { ProfileMode, ProfileView, SendResult } from '../lib/types.ts'
import { PAGES, PERMISSIONS, type PageProps } from '../onboarding/steps.ts'

/** How often to re-check while something is installing in Terminal. */
const POLL_MS = 2500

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

export function Onboarding({ bridge }: { bridge: Bridge }) {
  const [page, setPage] = useState(0)
  const { status, error, refresh } = useSetup(bridge)
  const spec = PAGES[page]!
  const last = page === PAGES.length - 1
  const next = useCallback(() => setPage((p) => Math.min(p + 1, PAGES.length - 1)), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input, textarea')) void bridge.hideOnboarding()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])

  const props: PageProps = { bridge, status, refresh, next }
  const Custom = spec.Component
  let body: React.ReactNode
  switch (spec.id) {
    case 'welcome':
      body = <Welcome />
      break
    case 'tools':
      body = <Tools {...props} />
      break
    case 'permissions':
      body = <Permissions bridge={bridge} />
      break
    case 'claude':
      body = <Claude {...props} />
      break
    case 'first':
      body = <FirstClippy {...props} />
      break
    default:
      body = Custom ? <Custom {...props} /> : null
  }

  const blocked = spec.id === 'tools' && !toolsReady(status)

  return (
    <div className="onboarding glass" role="dialog" aria-label="Set up Clippy">
      <header onMouseDown={(e) => !(e.target as HTMLElement).closest('button') && bridge.startDrag()}>
        <ol className="steps" aria-label="Setup steps">
          {PAGES.map((p, i) => (
            <li key={p.id} className={i === page ? 'on' : i < page ? 'done' : ''}>
              <button onClick={() => setPage(i)} aria-current={i === page ? 'step' : undefined}>
                <span className="n mono">{i < page ? '✓' : i + 1}</span>
                {p.title}
              </button>
            </li>
          ))}
        </ol>
        <button className="icon" aria-label="Close" title="Close (Esc). Setup opens again from the menu bar." onClick={() => bridge.hideOnboarding()}>
          ×
        </button>
      </header>
      <main className="onboarding-body" key={spec.id}>
        {body}
        {error && <div className="manage-error">{error}</div>}
      </main>
      <footer>
        {page > 0 && (
          <button className="btn" onClick={() => setPage(page - 1)}>
            Back
          </button>
        )}
        <span className="spacer" />
        {spec.optional && !last && (
          <button className="btn" onClick={next}>
            Skip for now
          </button>
        )}
        {last ? (
          <button className="btn primary" onClick={() => bridge.setupFinish()}>
            Finish
          </button>
        ) : (
          <button className={blocked ? 'btn' : 'btn primary'} onClick={next} title={blocked ? 'Clippys won’t start until the required tools are in place' : undefined}>
            {page === 0 ? 'Get started' : blocked ? 'Continue anyway' : 'Continue'}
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
  const label = { ok: 'done', missing: 'not set up', problem: 'needs attention', unknown: 'unknown', busy: 'working' }[s]
  return (
    <span className={`mark ${s}`} role="img" aria-label={label}>
      {text}
    </span>
  )
}

function Row({
  state,
  busy,
  title,
  meta,
  why,
  detail,
  children,
}: {
  state: CheckState
  busy?: boolean
  title: string
  meta?: string
  why: string
  detail?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <li className={`setup-row ${state}`}>
      <Mark state={state} busy={busy} />
      <div className="main">
        <div className="line1">
          <span className="who">{title}</span>
          {meta && <span className="mono dim meta">{meta}</span>}
        </div>
        <div className="why dim">{why}</div>
        {detail && <div className="detail">{detail}</div>}
      </div>
      <div className="row-actions">{children}</div>
    </li>
  )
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

// ---- welcome --------------------------------------------------------------

function Welcome() {
  return (
    <div className="welcome">
      <div className="hero" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((slot) => (
          <span key={slot} className="glass tile" style={{ animationDelay: `${slot * 60}ms` }}>
            <Glyph slot={slot} size={26} />
          </span>
        ))}
      </div>
      <h1>Let’s get your clippys a place to live</h1>
      <p className="lede">
        Each clippy is a Claude Code session on this Mac, parked in the corner of your screen. Setup takes a few minutes.
      </p>
      <ul className="promises">
        <li>
          <b>Tools.</b> Claude Code, tmux and Bun, plus Clippy’s background service so routines run with the app closed.
        </li>
        <li>
          <b>Permissions.</b> Notifications, Terminal, and the microphone if you want voice. Each one says why.
        </li>
        <li>
          <b>Claude.</b> Use your Claude plan or a Console API key. You sign in through Claude Code itself, so Clippy never
          sees your password or tokens.
        </li>
      </ul>
      <p className="dim small">Clippy, powered by Claude.</p>
    </div>
  )
}

// ---- tools ----------------------------------------------------------------

const TOOL_TEXT: Record<string, { title: string; why: string }> = {
  claude: { title: 'Claude Code', why: 'Every clippy is a Claude Code session. Installed with Anthropic’s own installer.' },
  tmux: { title: 'tmux', why: 'Keeps each clippy’s session running in the background.' },
  bun: { title: 'Bun', why: 'Runs the small channel that connects a session to Clippy.' },
}

function Tools({ bridge, status, refresh }: PageProps) {
  const { busy, error, act } = useAct()
  const [installing, setInstalling] = useState<Set<string>>(new Set())
  const [model, setModel] = useState<number | null>(null)

  // While something installs in Terminal, keep checking.
  useEffect(() => {
    if (!installing.size) return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [installing, refresh])
  useEffect(() => {
    if (!status) return
    const done = [...installing].filter((id) => status.tools.find((t) => t.id === id)?.state === 'ok')
    if (done.length) setInstalling((s) => new Set([...s].filter((id) => !done.includes(id))))
  }, [status, installing])
  useEffect(
    () =>
      bridge.onVoice((ev) => {
        if (ev.kind === 'model') setModel(ev.progress >= 1 ? null : ev.progress)
      }),
    [bridge],
  )

  if (!status) return <p className="dim">Checking this Mac…</p>

  const install = (t: Check) =>
    act(t.id, async () => {
      await bridge.setupRun(`install:${t.id}`)
      setInstalling((s) => new Set(s).add(t.id))
    })
  const service = serviceState(status)

  return (
    <>
      <h2>Tools</h2>
      <p className="intro dim">
        Installs open in Terminal so you can see every step and answer any password prompt. This page checks again on
        its own.
      </p>
      <ul className="setup-list">
        {status.tools.map((t) => {
          const text = TOOL_TEXT[t.id] ?? { title: t.id, why: '' }
          const waiting = installing.has(t.id)
          return (
            <Row
              key={t.id}
              state={t.state}
              busy={waiting}
              title={text.title}
              meta={shortVersion(t.version)}
              why={text.why}
              detail={
                waiting ? 'Installing in Terminal…' : t.state !== 'ok' && t.install ? <code className="mono">{t.install}</code> : t.detail
              }
            >
              {t.state !== 'ok' && t.install && (
                <button className="btn primary" disabled={busy(t.id)} onClick={() => install(t)}>
                  {waiting ? 'Open again' : t.state === 'problem' ? 'Reinstall' : 'Install'}
                </button>
              )}
            </Row>
          )
        })}
        <Row
          state={service}
          title="Background service"
          meta={service === 'ok' ? 'running' : undefined}
          why="clippyd keeps clippys and routines going after you close the app. Starts at login."
          detail={service !== 'ok' ? (status.agent.detail ?? (status.daemon ? undefined : 'Not running.')) : undefined}
        >
          {service !== 'ok' && (
            <button className="btn primary" disabled={busy('agent')} onClick={() => act('agent', () => bridge.setupRun('agent').then(refresh))}>
              {busy('agent') ? 'Setting up…' : status.agent.state === 'missing' ? 'Set up' : 'Fix'}
            </button>
          )}
        </Row>
        <Row
          state={status.model.state}
          busy={model !== null}
          title="Speech model"
          meta={status.model.state === 'ok' ? 'base.en' : 'optional'}
          why="Local Whisper, for talking to clippys. You can also get it later by turning voice on."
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
              {busy('model') ? 'Downloading…' : 'Download'}
            </button>
          )}
        </Row>
      </ul>
      {error && <div className="manage-error">{error}</div>}
      <button className="link" onClick={() => refresh()}>
        Check again
      </button>
    </>
  )
}

// ---- permissions ------------------------------------------------------------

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
      <h2>Permissions</h2>
      <p className="intro dim">macOS asks you about each of these once. You can change them any time in System Settings.</p>
      <ul className="setup-list">
        {PERMISSIONS.map((p) => {
          const s = states[p.id] ?? 'unknown'
          const label = p.test && tested.has(p.id) ? { text: 'Test sent: did it show up?', tone: 'dim' as const } : permissionLabel(s)
          const mark: CheckState = s === 'granted' ? 'ok' : s === 'denied' || s === 'restricted' ? 'problem' : s === 'unknown' ? 'unknown' : 'missing'
          return (
            <Row key={p.id} state={mark} title={p.title} meta={p.optional ? 'optional' : undefined} why={p.why} detail={<span className={`tone ${label.tone}`}>{label.text}</span>}>
              {s !== 'granted' && s !== 'denied' && s !== 'restricted' && (
                <button
                  className={p.optional ? 'btn' : 'btn primary'}
                  disabled={busy(p.id)}
                  onClick={() =>
                    act(p.id, async () => {
                      const next = await bridge.requestPermission(p.id)
                      setStates((x) => ({ ...x, [p.id]: next }))
                      if (p.test) setTested((t) => new Set(t).add(p.id))
                    })
                  }
                >
                  {p.test ? (tested.has(p.id) ? 'Send again' : 'Send a test') : s === 'unknown' ? 'Check' : 'Allow'}
                </button>
              )}
              {(s === 'denied' || s === 'restricted' || (p.test && tested.has(p.id))) && (
                <button className={s === 'denied' ? 'btn primary' : 'btn'} onClick={() => act(p.id, () => bridge.openPermissionSettings(p.id))}>
                  Open Settings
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

// ---- Claude -----------------------------------------------------------------

const PROFILE = 'default'

function Claude({ bridge, status, refresh }: PageProps) {
  const [profile, setProfile] = useState<ProfileView | null>(null)
  const [waiting, setWaiting] = useState(false)
  const { busy, error, act } = useAct()
  const loadProfile = useCallback(async () => {
    try {
      const list = await bridge.api<ProfileView[]>('GET', '/v1/profiles')
      setProfile(list.find((p) => p.name === PROFILE) ?? null)
    } catch {
      setProfile(null)
    }
  }, [bridge])
  useEffect(() => {
    void loadProfile()
    return bridge.onFocusChange((f) => f && void loadProfile())
  }, [bridge, loadProfile, status?.daemon])

  // After opening sign-in, check until Claude Code reports it.
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [waiting, refresh])
  useEffect(() => {
    if (waiting && status && planSignedIn(status.auth)) setWaiting(false)
  }, [waiting, status])

  const mode: ProfileMode = profile?.mode ?? 'subscription'
  const setMode = (m: ProfileMode) =>
    act('mode', async () => {
      const p = await bridge.api<ProfileView>('PATCH', `/v1/profiles/${PROFILE}`, { mode: m })
      setProfile(p)
    })

  const choices: { mode: ProfileMode; title: string; body: string; tag?: string }[] = [
    {
      mode: 'subscription',
      title: 'Your Claude plan',
      tag: 'Recommended',
      body: 'Pro or Max. Each clippy is an interactive Claude Code session and uses your plan’s normal limits.',
    },
    {
      mode: 'api_key',
      title: 'A Console API key',
      body: 'Billed per token to your Console organization. Clippys start instantly and run headless.',
    },
  ]

  return (
    <>
      <h2>How clippys reach Claude</h2>
      <p className="intro dim">This sets the default profile. Each profile can use either, in Profiles… later.</p>
      {!profile && <p className="dim small">Waiting for the background service to answer…</p>}
      <div className="choices" role="radiogroup" aria-label="How clippys reach Claude">
        {choices.map((c) => (
          <button
            key={c.mode}
            role="radio"
            aria-checked={mode === c.mode}
            className={`choice ${mode === c.mode ? 'on' : ''}`}
            disabled={!profile || busy('mode')}
            onClick={() => mode !== c.mode && setMode(c.mode)}
          >
            <span className="line1">
              <span className="radio" aria-hidden="true" />
              <b>{c.title}</b>
              {c.tag && <span className="tag">{c.tag}</span>}
            </span>
            <span className="dim">{c.body}</span>
          </button>
        ))}
      </div>

      {mode === 'subscription' ? (
        <ul className="setup-list">
          <Row
            state={status ? (planSignedIn(status.auth) ? 'ok' : status.auth.state === 'ok' ? 'problem' : status.auth.state) : 'unknown'}
            busy={waiting}
            title="Sign in to Claude Code"
            why="Opens Claude Code’s own sign-in in Terminal. You finish it in your browser with Anthropic. Clippy only asks Claude Code whether it’s signed in."
            detail={waiting ? 'Waiting for you to finish in Terminal…' : status ? signInLine(status.auth) : undefined}
          >
            {status && !planSignedIn(status.auth) && (
              <button
                className="btn primary"
                disabled={busy('sign-in') || status.tools.find((t) => t.id === 'claude')?.state !== 'ok'}
                onClick={() =>
                  act('sign-in', async () => {
                    await bridge.setupRun('sign-in')
                    setWaiting(true)
                  })
                }
              >
                {waiting ? 'Open again' : 'Sign in'}
              </button>
            )}
          </Row>
        </ul>
      ) : (
        <ul className="setup-list">
          <Row
            state={profile?.key_set ? 'ok' : 'missing'}
            title="Add your API key"
            why="Opens the profile’s private key file in TextEdit. Paste the key after ANTHROPIC_API_KEY= and save. Clippy never reads or stores it."
            detail={profile?.key_file ? <code className="mono">{profile.key_file}</code> : undefined}
          >
            <button className="btn primary" disabled={busy('key')} onClick={() => act('key', () => bridge.setupRun(`key-file:${PROFILE}`).then(loadProfile))}>
              Open key file
            </button>
          </Row>
        </ul>
      )}
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}

// ---- first clippy -------------------------------------------------------------

function FirstClippy({ bridge, status }: PageProps) {
  const [name, setName] = useState('')
  const [text, setText] = useState('Hi! What can you help me with?')
  const [created, setCreated] = useState<string | null>(null)
  const [mode, setMode] = useState<ProfileMode>('subscription')
  const { busy, error, act } = useAct()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    bridge
      .api<ProfileView[]>('GET', '/v1/profiles')
      .then((l) => setMode(l.find((p) => p.name === PROFILE)?.mode ?? 'subscription'))
      .catch(() => {})
    input.current?.focus()
  }, [bridge])

  const nameOk = validName(name)
  const send = () =>
    act('send', async () => {
      const res = await bridge.api<SendResult>('POST', '/v1/messages', {
        targets: { all: false, ids: [], names: [] },
        text: text.trim(),
        new_name: name ? name.toLowerCase() : null,
      })
      const id = res.created[0] ?? res.deliveries[0]?.clippy_id
      if (id) {
        setCreated(id)
        await bridge.openBox(id, { focus: false })
      }
    })

  if (created) {
    return (
      <div className="first-done">
        <h2>{name ? `${name} is on its way` : 'Your first clippy is on its way'}</h2>
        <p className="lede">Its icon is in the top-left corner and its box is open. Press ⌥Space any time to talk to your clippys.</p>
        {mode === 'subscription' && (
          <div className="heads-up">
            <b>One click left.</b> While Claude Code channels are in preview, it asks once per clippy whether to load Clippy’s
            channel. Choose to load it in the Terminal window, by hand. Clippy never answers that prompt for you.
            <div className="actions">
              <button className="btn primary" onClick={() => act('term', () => bridge.openTerminal(created))}>
                Open its terminal
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <h2>Say hello to your first clippy</h2>
      <p className="intro dim">Give it a name if you like, or leave it blank and it will suggest one.</p>
      <form
        className="first-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (nameOk && text.trim()) void send()
        }}
      >
        <label>
          <span>Name</span>
          <input
            ref={input}
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase())}
            placeholder="research"
            maxLength={16}
            aria-invalid={!nameOk}
          />
          {!nameOk && <small className="warn">A letter first, then letters, digits or dashes.</small>}
        </label>
        <label>
          <span>First message</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} />
        </label>
        <div className="first-actions">
          <button className="btn primary" type="submit" disabled={!nameOk || !text.trim() || busy('send') || !status?.daemon}>
            {busy('send') ? 'Starting…' : 'Start clippy'}
          </button>
          {!status?.daemon && <small className="dim">Waiting for the background service. Set it up under Tools.</small>}
        </div>
      </form>
      {error && <div className="manage-error">{error}</div>}
    </>
  )
}
