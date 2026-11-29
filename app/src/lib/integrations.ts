// How the app shows an integration: status label, tone and the one action
// its row offers. Kept apart from the view so it can be tested.

import type { ConnectStarted, IntegrationView } from './types.ts'
import { t } from './i18n/index.ts'

export type IntegrationAction = 'setup' | 'connect' | 'cancel' | 'reconnect' | 'disconnect'
export type Tone = 'ok' | 'warn' | 'error' | 'idle'

export interface IntegrationLook {
  label: string
  tone: Tone
  action: IntegrationAction
  actionLabel: string
}

export function look(i: IntegrationView): IntegrationLook {
  switch (i.state) {
    case 'connected':
      return { label: t('Connected'), tone: 'ok', action: 'disconnect', actionLabel: t('Disconnect') }
    case 'connecting':
      if (i.sign_in === 'github_app') return { label: t('Enter the code on GitHub'), tone: 'warn', action: 'cancel', actionLabel: t('Cancel') }
      return { label: t('Finish signing in in your browser…'), tone: 'warn', action: 'cancel', actionLabel: t('Cancel') }
    case 'expired':
      return { label: t('Sign in again'), tone: 'warn', action: 'reconnect', actionLabel: t('Sign in') }
    case 'error':
      return { label: t('Couldn’t connect'), tone: 'error', action: 'connect', actionLabel: t('Try again') }
    case 'disconnected':
      return i.needs_app
        ? { label: t('Needs a one-time app setup'), tone: 'idle', action: 'setup', actionLabel: t('Set up…') }
        : { label: t('Not connected'), tone: 'idle', action: 'connect', actionLabel: t('Connect') }
  }
}

/**
 * After a connect call: a browser sign-in opens its page; a GitHub App
 * device sign-in shows its code in the row first (GithubDeviceCode), so
 * nothing opens yet.
 */
export function afterConnect(r: ConnectStarted, open: (url: string) => unknown): void {
  if (r.done || r.user_code) return
  void open(r.auth_url)
}

/** Merges a stream event into a list for one profile. */
export function applyIntegration(list: IntegrationView[], ev: IntegrationView, profile: string): IntegrationView[] {
  if (ev.profile !== profile) {
    // App credentials are shared: an app saved anywhere clears needs_app here.
    return ev.needs_app ? list : list.map((i) => (i.id === ev.id ? { ...i, needs_app: false } : i))
  }
  return list.some((i) => i.id === ev.id) ? list.map((i) => (i.id === ev.id ? ev : i)) : [...list, ev]
}

/** Which providers share one OAuth app (Gmail and Drive share Google's). */
export function appName(id: string): string {
  if (id === 'gmail' || id === 'drive') return 'Google'
  if (id === 'outlook') return 'Microsoft'
  return id === 'slack' ? 'Slack' : id === 'github' ? 'GitHub' : id
}

/** Apps that sign in as a public client: a client ID and no secret. */
export function publicClient(id: string): boolean {
  return id === 'outlook'
}

/** Short setup steps for a provider without dynamic client registration. */
export function setupSteps(i: IntegrationView): string[] {
  const redirect = i.redirect_uri ?? 'http://localhost:47615/callback'
  if (appName(i.id) === 'Google') {
    return [
      t('In Google Cloud, pick or create a project, then enable the Gmail API and the Google Drive API.'),
      t('Set up the OAuth consent screen (External, add yourself as a test user).'),
      t('Create an OAuth client ID of type Desktop app. ttyl signs in at {redirect}.', { redirect }),
      t('Paste the client ID and secret below. One Google app covers Gmail and Drive.'),
    ]
  }
  if (appName(i.id) === 'Microsoft') {
    return [
      t('In Microsoft Entra, register a new app for accounts in any organization and personal Microsoft accounts.'),
      t('Add the platform Mobile and desktop applications with the redirect URI {redirect}, and turn on Allow public client flows.', { redirect }),
      t('Paste the Application (client) ID below. Outlook needs no secret.'),
    ]
  }
  return [
    t('Create a Slack app from scratch in your workspace.'),
    t('Under OAuth & Permissions, add the redirect URL {redirect}.', { redirect }),
    t('Paste the app’s client ID and secret from Basic Information below.'),
  ]
}
