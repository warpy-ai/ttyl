// First-run setup on the UI side: the shapes the shell's checks come back
// in (src-tauri/src/setup.rs, crates/ttyl-setup) and the pure decisions the
// onboarding window makes from them. Pure, so they are tested.

import { t } from './i18n/index.ts'

export type CheckState = 'ok' | 'missing' | 'problem' | 'unknown'

export interface Check {
  id: string
  state: CheckState
  path?: string
  version?: string
  detail?: string
  /** A shell command that fixes it; the shell runs it visibly in Terminal. */
  install?: string
}

export interface Auth {
  state: CheckState
  /** `claude.ai`, `api_key`, `oauth_token`, … as Claude Code reports it. */
  method?: string
  detail?: string
}

/** A coding agent a mate can run on, as setup sees it. */
export interface AgentCheck {
  id: string
  label: string
  maker: string
  installed: CheckState
  path?: string
  /** `ok` signed in, `missing` signed out, `unknown` the agent can't say. */
  signed_in: CheckState
  /** How it's signed in, when the agent says (`claude.ai`, `api_key`). */
  method?: string
  detail?: string
  /** What Install runs, visibly, in Terminal; none where ttyl knows no way on this system. */
  install?: string
  /** What Sign in runs, visibly, in Terminal. */
  login: string
}

/** Tailscale, which phone access runs over. */
export interface TailscaleCheck {
  state: CheckState
  installed: boolean
  /** Tailscale's own state: `Running`, `NeedsLogin`, `Stopped`, … */
  backend?: string
  dns_name?: string
  login?: string
  detail?: string
  /** What Install runs in Terminal; none means the App Store page opens. */
  install?: string
  /** `app` (Tailscale.app) or `cli` (the command line and daemon, no app). */
  kind?: 'app' | 'cli'
  /** For `cli`: what Start / Sign in runs in Terminal. */
  start?: string
}

export interface SetupStatus {
  tools: Check[]
  agent: Check
  daemon: boolean
  model: Check
  auth: Auth
  agents: AgentCheck[]
  tailscale: TailscaleCheck
}

/** `not_applicable`: nothing to grant on this system (Linux has no such switch), so setup hides it. */
export type PermissionState = 'granted' | 'denied' | 'not_determined' | 'restricted' | 'unknown' | 'not_applicable'

/**
 * Is everything a mate needs to start in place? The app carries its own
 * worker, so that is ttyld answering; the speech model is optional, and the
 * agents themselves are their own page.
 */
export function toolsReady(s: SetupStatus | null): boolean {
  return !!s?.daemon
}

/** Is at least one agent installed, so a mate has something to run on? */
export function agentsReady(s: SetupStatus | null): boolean {
  return !!s?.agents?.some((a) => a.installed === 'ok')
}

/** What an agent's row offers next. */
export type AgentStep = 'install' | 'sign-in' | 'connected' | 'installed'

export function agentStep(a: AgentCheck): AgentStep {
  if (a.installed !== 'ok') return 'install'
  if (a.signed_in === 'ok') return 'connected'
  if (a.signed_in === 'missing') return 'sign-in'
  return 'installed'
}

/**
 * The agent a first mate runs on: one that's installed and signed in,
 * Claude first, else any installed one, else Claude.
 */
export function defaultAgent(s: SetupStatus | null): string {
  const list = s?.agents ?? []
  const ready = list.find((a) => agentStep(a) === 'connected') ?? list.find((a) => a.installed === 'ok')
  return ready?.id ?? 'claude'
}

/** Installed agents first, ready ones before the rest, else in list order. */
export function sortAgents(list: AgentCheck[]): AgentCheck[] {
  const rank = (a: AgentCheck) => ({ connected: 0, installed: 1, 'sign-in': 1, install: 2 })[agentStep(a)]
  return list
    .map((a, i) => [a, i] as const)
    .sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j)
    .map(([a]) => a)
}

/** What the Tailscale row offers next. */
export type TailscaleStep = 'install' | 'sign-in' | 'turn-on' | 'open' | 'ready'

export function tailscaleStep(t: TailscaleCheck | undefined): TailscaleStep {
  if (!t || !t.installed) return 'install'
  if (t.state === 'ok') return 'ready'
  if (t.backend === 'NeedsLogin' || t.backend === 'NoState') return 'sign-in'
  if (t.backend === 'Stopped') return 'turn-on'
  return 'open'
}

/** The background service is fine if launchd runs it, or if it answers. */
export function serviceState(s: SetupStatus): CheckState {
  if (s.agent.state === 'ok') return s.daemon ? 'ok' : 'problem'
  return s.agent.state
}

/** What `claude auth status` means for the chosen mode. */
export function signInLine(auth: Auth): string {
  if (auth.state === 'ok') {
    switch (auth.method) {
      case 'claude.ai':
        return t('Signed in to Claude Code with your Claude account.')
      case 'api_key':
      case 'api_key_helper':
        return t('Claude Code is set up with an API key, not your plan. Sign in again to use your plan.')
      case undefined:
        return t('Claude Code is signed in.')
      default:
        return t('Claude Code is signed in ({method}).', { method: auth.method })
    }
  }
  if (auth.state === 'missing') return auth.detail ?? t('Claude Code isn’t signed in yet.')
  return auth.detail ?? t('Couldn’t tell whether Claude Code is signed in.')
}

/** A plan sign-in is one Claude Code made with a Claude account. */
export function planSignedIn(auth: Auth): boolean {
  return auth.state === 'ok' && auth.method !== 'api_key' && auth.method !== 'api_key_helper'
}

/** Words for a permission state, and whether it needs the person. */
export function permissionLabel(p: PermissionState): { text: string; tone: 'ok' | 'todo' | 'warn' | 'dim' } {
  switch (p) {
    case 'granted':
      return { text: t('Allowed'), tone: 'ok' }
    case 'not_determined':
      return { text: t('Not asked yet'), tone: 'todo' }
    case 'denied':
      return { text: t('Turned off'), tone: 'warn' }
    case 'restricted':
      return { text: t('Blocked by your Mac’s settings'), tone: 'warn' }
    default:
      return { text: t('Check it works'), tone: 'dim' }
  }
}

/** Mate names: a letter, then letters, digits or dashes, up to 16. */
export function validName(name: string): boolean {
  return name === '' || /^[a-z][a-z0-9-]{0,15}$/i.test(name)
}

/** Short versions: "2.1.300 (Claude Code)" → "2.1.300", "tmux 3.4" → "3.4". */
export function shortVersion(v: string | undefined): string | undefined {
  return v?.match(/\d+(\.\d+)+[a-z]?/)?.[0] ?? v
}
