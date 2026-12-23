// A mate whose agent is signed out: says so where the reply would have come,
// and runs that agent's own sign-in in a terminal right there. ttyld picks
// the command and the agent keeps the credential; ttyl only shows its screen.

import { useEffect, useState } from 'react'
import { agentOf, agentView } from '../lib/agents.ts'
import type { Bridge } from '../lib/bridge.ts'
import { t, tx } from '../lib/i18n/index.ts'
import type { MateView, TermView } from '../lib/types.ts'
import { TerminalView } from '../views/TerminalView.tsx'

/** ttyld asks the agent again as the sign-in ends; past this, offer it anew. */
const CHECKING_MS = 15_000

interface Props {
  bridge: Bridge
  mate: MateView
  /** The sign-in's terminal, while there is one. */
  term?: TermView
}

export function SignIn({ bridge, mate, term }: Props) {
  const { id } = agentOf(mate.model)
  const agent = agentView(id)?.label ?? id
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  // ttyld closes a sign-in that worked, then the card waits for the agent's word.
  const [checking, setChecking] = useState(false)
  const worked = term?.exited === 0
  useEffect(() => void (worked && setChecking(true)), [worked])
  useEffect(() => {
    if (!checking) return
    const timer = setTimeout(() => setChecking(false), CHECKING_MS)
    return () => clearTimeout(timer)
  }, [checking])

  const running = term && term.exited == null
  const open = async () => {
    setError(null)
    setOpening(true)
    await bridge.api('POST', `/v1/mates/${mate.id}/terms`, { kind: 'login', cols: 90, rows: 12 }).catch((e) => setError(e instanceof Error ? e.message : String(e)))
    setOpening(false)
  }
  const close = () => void bridge.api('DELETE', `/v1/terms/${term!.id}`).catch(() => {})

  return (
    <section className="card sign-in" aria-label={t('{agent} is signed out', { agent })}>
      <div className="sign-in-row">
        <div className="sign-in-text" role="status">
          <strong>{t('{agent} is signed out', { agent })}</strong>
          <span>
            {checking
              ? t('Checking the sign-in…')
              : running
                ? t('Finish in your browser. If it gives you a code, paste it below.')
                : tx('Sign in to go on. This runs {command} here.', { command: <code>{mate.sign_in}</code> })}
          </span>
        </div>
        {running ? (
          <button type="button" className="btn" onClick={close}>
            {t('Cancel')}
          </button>
        ) : (
          <button type="button" className="btn primary" disabled={opening || checking} onClick={() => void open()}>
            {term && !worked ? t('Try again') : t('Sign in')}
          </button>
        )}
      </div>
      {error && (
        <span className="inline-error" role="alert">
          {error}
        </span>
      )}
      {term && !worked && (
        <div className="sign-in-term">
          <TerminalView key={term.id} bridge={bridge} term={term} visible focus />
        </div>
      )}
    </section>
  )
}
