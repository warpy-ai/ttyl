// First-run setup on the UI side: the shapes the shell's checks come back
// in (src-tauri/src/setup.rs, crates/clippy-setup) and the pure decisions the
// onboarding window makes from them. Pure, so they are tested.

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

export interface SetupStatus {
  tools: Check[]
  agent: Check
  daemon: boolean
  model: Check
  auth: Auth
}

export type PermissionState = 'granted' | 'denied' | 'not_determined' | 'restricted' | 'unknown'

/** Tools every clippy needs; the speech model is optional. */
export const REQUIRED_TOOLS = ['claude', 'tmux', 'bun'] as const

/** Is everything a clippy needs to start in place? */
export function toolsReady(s: SetupStatus | null): boolean {
  if (!s) return false
  const tools = REQUIRED_TOOLS.every((id) => s.tools.find((t) => t.id === id)?.state === 'ok')
  return tools && s.daemon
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
        return 'Signed in to Claude Code with your Claude account.'
      case 'api_key':
      case 'api_key_helper':
        return 'Claude Code is set up with an API key, not your plan. Sign in again to use your plan.'
      case undefined:
        return 'Claude Code is signed in.'
      default:
        return `Claude Code is signed in (${auth.method}).`
    }
  }
  if (auth.state === 'missing') return auth.detail ?? 'Claude Code isn’t signed in yet.'
  return auth.detail ?? 'Couldn’t tell whether Claude Code is signed in.'
}

/** A plan sign-in is one Claude Code made with a Claude account. */
export function planSignedIn(auth: Auth): boolean {
  return auth.state === 'ok' && auth.method !== 'api_key' && auth.method !== 'api_key_helper'
}

/** Words for a permission state, and whether it needs the person. */
export function permissionLabel(p: PermissionState): { text: string; tone: 'ok' | 'todo' | 'warn' | 'dim' } {
  switch (p) {
    case 'granted':
      return { text: 'Allowed', tone: 'ok' }
    case 'not_determined':
      return { text: 'Not asked yet', tone: 'todo' }
    case 'denied':
      return { text: 'Turned off', tone: 'warn' }
    case 'restricted':
      return { text: 'Blocked by your Mac’s settings', tone: 'warn' }
    default:
      return { text: 'Check it works', tone: 'dim' }
  }
}

/** Clippy names: a letter, then letters, digits or dashes, up to 16. */
export function validName(name: string): boolean {
  return name === '' || /^[a-z][a-z0-9-]{0,15}$/i.test(name)
}

/** Short versions: "2.1.300 (Claude Code)" → "2.1.300", "tmux 3.4" → "3.4". */
export function shortVersion(v: string | undefined): string | undefined {
  return v?.match(/\d+(\.\d+)+[a-z]?/)?.[0] ?? v
}
