// The GitHub row's extras when GitHub connects through the ttyl GitHub App
// (docs/SPEC.md, "Integrations"): the device code while signing in, and the
// link that installs ttyl on an account or organization. Nothing to
// register and no secret; the app is warpy-ai's.

import { useEffect, useRef } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { GithubRepo, IntegrationView } from '../lib/types.ts'
import { GithubDeviceCode, GithubMark, useGithub } from './WorkspaceFields.tsx'
import { t } from '../lib/i18n/index.ts'
import { keyLabel } from '../lib/keys.ts'

export function GithubAppExtras({
  bridge,
  integration: i,
  onCancel,
}: {
  bridge: Bridge
  integration: IntegrationView
  onCancel(): void
}) {
  const [gh] = useGithub(bridge)
  const prev = useRef(i.state)
  useEffect(() => {
    const was = prev.current
    prev.current = i.state
    // Just signed in and ttyl can't see a repository yet: the install
    // page is the next step, so open it.
    if (was === 'connecting' && i.state === 'connected' && i.install_url) {
      bridge.api<GithubRepo[]>('GET', '/v1/github/repos').then(
        (rs) => {
          if (!rs.length) void bridge.openUrl(i.install_url!)
        },
        () => {},
      )
    }
  }, [bridge, i.state, i.install_url])

  if (i.state === 'connecting' && gh?.pending) {
    return (
      <GithubDeviceCode
        bridge={bridge}
        device={gh.pending}
        help={t('Paste it ({key}) on GitHub\'s "Authorize your device" page. GitHub connects here once you say yes.', { key: keyLabel('Mod+V') })}
        onCancel={onCancel}
      />
    )
  }
  if (!i.install_url || i.state === 'connecting') return null
  const live = i.state === 'connected'
  return (
    <div className="gh-install">
      <GithubMark size={12} />
      <small className="dim">
        {live && gh?.login ? `${t('Signed in as {login}.', { login: gh.login })} ` : ''}
        <button type="button" className="btn link" onClick={() => void bridge.openUrl(i.install_url!)}>
          {live ? t('Choose accounts and repositories ↗') : t('Install ttyl on your account or orgs ↗')}
        </button>
      </small>
    </div>
  )
}
