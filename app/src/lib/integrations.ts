// How the app shows an integration: status label, tone and the one action
// its row offers. Kept apart from the view so it can be tested.

import type { IntegrationView } from './types.ts'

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
      return { label: 'Connected', tone: 'ok', action: 'disconnect', actionLabel: 'Disconnect' }
    case 'connecting':
      return { label: 'Finish signing in in your browser…', tone: 'warn', action: 'cancel', actionLabel: 'Cancel' }
    case 'expired':
      return { label: 'Sign in again', tone: 'warn', action: 'reconnect', actionLabel: 'Sign in' }
    case 'error':
      return { label: 'Couldn’t connect', tone: 'error', action: 'connect', actionLabel: 'Try again' }
    case 'disconnected':
      return i.needs_app
        ? { label: 'Needs a one-time app setup', tone: 'idle', action: 'setup', actionLabel: 'Set up…' }
        : { label: 'Not connected', tone: 'idle', action: 'connect', actionLabel: 'Connect' }
  }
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
  return id === 'gmail' || id === 'drive' ? 'Google' : id === 'slack' ? 'Slack' : id === 'github' ? 'GitHub' : id
}

/** Short setup steps for a provider without dynamic client registration. */
export function setupSteps(i: IntegrationView): string[] {
  const redirect = i.redirect_uri ?? 'http://localhost:47615/callback'
  if (appName(i.id) === 'Google') {
    return [
      'In Google Cloud, pick or create a project, then enable the Gmail API and the Google Drive API.',
      'Set up the OAuth consent screen (External, add yourself as a test user).',
      `Create an OAuth client ID of type Desktop app. Clippy signs in at ${redirect}.`,
      'Paste the client ID and secret below. One Google app covers Gmail and Drive.',
    ]
  }
  if (i.id === 'github') {
    return [
      'On GitHub, open Settings, Developer settings, OAuth Apps, and register a new app named ttyl.',
      `Use any homepage URL and set the callback URL to ${redirect}.`,
      'Generate a client secret, then paste the client ID and secret below. One app covers every profile.',
    ]
  }
  return [
    'Create a Slack app from scratch in your workspace.',
    `Under OAuth & Permissions, add the redirect URL ${redirect}.`,
    'Paste the app’s client ID and secret from Basic Information below.',
  ]
}
