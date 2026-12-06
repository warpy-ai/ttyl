// Setup's pages and the macOS permissions it walks through (docs/DESIGN.md,
// "Setup"). Each page is a row of `STEPS`: its dot's name, its hero, its
// heading and line of why, whether it can be skipped, and whether what it
// asks for is in place. views/Onboarding.tsx draws each page's card by id.
//
// - A page: add a `StepSpec` here and its card to `CARDS` in
//   views/Onboarding.tsx (the compiler asks for it).
// - A permission: add a `PermissionSpec`, then a match arm for its id in
//   `permission_status`, `request_permission` and `settings_url` in
//   app/src-tauri/src/setup.rs.

import type { Bridge } from '../lib/bridge.ts'
import { agentsReady, toolsReady, type PermissionState, type SetupStatus } from '../lib/setup.ts'
import { t } from '../lib/i18n/index.ts'
import { keyLabel } from '../lib/keys.ts'

/** What the pages decide from: the shell's checks and the permissions. */
export interface SetupState {
  status: SetupStatus | null
  permissions: Readonly<Record<string, PermissionState>>
  /** Permissions with no state to read whose test was sent (Notifications). */
  tested: ReadonlySet<string>
}

export interface PageProps {
  bridge: Bridge
  state: SetupState
  /** Checks the setup status again. */
  refresh(): Promise<void>
  /** Checks every permission again. */
  recheck(): Promise<void>
  /** Keeps a permission's new state, or that its test was sent. */
  note(id: string, s: PermissionState | 'tested'): void
  /** The agent the first mate runs on, picked on the agents page. */
  agent: string
  setAgent(id: string): void
}

export type StepId = 'welcome' | 'look' | 'agents' | 'mac' | 'phone' | 'apps' | 'projects' | 'first'

/** A page's hero: a clip glyph on a gradient of three colours. */
export interface Hero {
  slot: number
  colors: readonly [string, string, string]
}

export interface StepSpec {
  id: StepId
  /** The dot's name. */
  title: string
  heading: string
  /** The one line of why under the heading. */
  why: string
  hero: Hero
  /** Shows "Skip for now". */
  canSkip: boolean
  /** What the page asks for is in place. Until it is, Continue reads "Continue anyway". */
  done(s: SetupState): boolean
}

/** ttyl's own mark: the spring clip. */
export const MARK: Hero = { slot: 8, colors: ['#ff6aa8', '#ff9d42', '#4f7cff'] }

const always = () => true

export const STEPS: readonly StepSpec[] = [
  {
    id: 'welcome',
    title: t('Welcome'),
    heading: t('Build your crew.'),
    why: t('ttyl runs your coding agents as mates on this Mac. Talk to them, line them up, answer them from your phone. Bring the plans you already pay for.'),
    hero: MARK,
    canSkip: false,
    done: always,
  },
  {
    id: 'look',
    title: t('Look & feel'),
    heading: t('Customize the look and feel'),
    why: t('Choose a color scheme, window style, density and a theme.'),
    hero: { slot: 3, colors: ['#ff6aa8', '#ff9d42', '#4f7cff'] },
    canSkip: false,
    done: always,
  },
  {
    id: 'agents',
    title: t('Agents'),
    heading: t('Connect your agents'),
    why: t('Sign in once, in each agent’s own app. Mates use the plans you already pay for, and ttyl never sees a password or token.'),
    hero: { slot: 0, colors: ['#59a6ff', '#7a5cff', '#ff6aa8'] },
    canSkip: false,
    // Until the first check answers there is nothing to ask for yet.
    done: (s) => !s.status || agentsReady(s.status),
  },
  {
    id: 'mac',
    title: t('This Mac'),
    heading: t('Get this Mac ready'),
    why: t('A background service keeps mates running, and macOS asks about a few permissions.'),
    hero: { slot: 2, colors: ['#ff5f8f', '#ff8a3d', '#ffc23d'] },
    canSkip: false,
    done: (s) => toolsReady(s.status) && needed(s).length === 0,
  },
  {
    id: 'phone',
    title: t('Phone'),
    heading: t('Take your mates with you'),
    why: t('Answer asks from your iPhone. Mates keep running here, and the phone reaches this Mac over Tailscale.'),
    hero: { slot: 6, colors: ['#3ac2ff', '#4f7cff', '#9b6cf2'] },
    canSkip: true,
    done: always,
  },
  {
    id: 'apps',
    title: t('Your apps'),
    heading: t('Connect your apps'),
    why: t('Mates can read and act in the tools you use. Each one asks before it does anything.'),
    hero: { slot: 5, colors: ['#ffb03d', '#ff5f8f', '#9b6cf2'] },
    canSkip: true,
    done: always,
  },
  {
    id: 'projects',
    title: t('Projects'),
    heading: t('Bring in your projects'),
    why: t('ttyl found these in your agents’ sessions. Each one you tick becomes a project, with its sessions from the last 30 days waiting in its backlog.'),
    hero: { slot: 1, colors: ['#ff6aa8', '#b45cff', '#4f7cff'] },
    canSkip: true,
    done: always,
  },
  {
    id: 'first',
    title: t('First mate'),
    heading: t('Say hello to your first mate'),
    why: t('Give it a name if you like, or leave it blank and it will suggest one.'),
    hero: { slot: 7, colors: ['#5fd3a7', '#3ac2ff', '#4f7cff'] },
    canSkip: false,
    done: always,
  },
]

export interface PermissionSpec {
  id: string
  title: string
  /** One sentence on what ttyl uses it for. */
  why: string
  /** Optional ones say so, and never block anything. */
  optional?: boolean
  /**
   * How macOS grants it: its own prompt, a switch in a list in System
   * Settings, or (no state to read) a test notification the owner looks for.
   */
  how: 'prompt' | 'list' | 'test'
  /** macOS needs ttyl to reopen once it is on. */
  reopen?: boolean
}

export const PERMISSIONS: readonly PermissionSpec[] = [
  {
    id: 'notifications',
    title: t('Notifications'),
    why: t('Tells you when a mate replies, needs a yes, or hits a problem while its box is hidden.'),
    how: 'test',
  },
  {
    id: 'terminal',
    title: t('Terminal'),
    why: t('Installs and agent sign-ins open in Terminal, so you see every step.'),
    how: 'prompt',
  },
  {
    id: 'microphone',
    title: t('Microphone'),
    why: t('For push-to-talk. Speech is transcribed on this Mac and never kept.'),
    optional: true,
    how: 'prompt',
  },
  {
    id: 'input-monitoring',
    title: t('Input Monitoring'),
    why: t('Only for holding Fn to talk. {key} works without it.', { key: keyLabel('Ctrl+Alt+Space') }),
    optional: true,
    how: 'list',
  },
  {
    id: 'screen-recording',
    title: t('Screen Recording'),
    why: t('For snapshots: press both {shift} keys and drag over what a mate should see.', { shift: keyLabel('Shift') }),
    optional: true,
    how: 'list',
    reopen: true,
  },
]

/** The permissions this system has; the shell says which it has nothing to grant for. */
export const applicable = (s: SetupState): PermissionSpec[] => PERMISSIONS.filter((p) => s.permissions[p.id] !== 'not_applicable')

/** Allowed, or for Notifications, which can't say, its test was sent. */
export const allowed = (s: SetupState, p: PermissionSpec): boolean =>
  s.permissions[p.id] === 'granted' || (p.how === 'test' && s.tested.has(p.id))

/** The permissions mates need before they can reach you. */
export const needed = (s: SetupState): PermissionSpec[] => applicable(s).filter((p) => !p.optional && !allowed(s, p))

/** The This Mac card's one line on permissions. */
export function permissionSummary(s: SetupState): { text: string; tone: 'ok' | 'dim' } {
  const n = applicable(s).filter((p) => allowed(s, p)).length
  const total = applicable(s).length
  const [a, b] = needed(s).map((p) => p.title)
  if (n === total) return { text: t('All allowed'), tone: 'ok' }
  if (!a) return { text: t('{n} of {total} allowed', { n, total }), tone: 'ok' }
  if (n === 0) return { text: t('None allowed yet'), tone: 'dim' }
  return {
    text: b ? t('{n} of {total} allowed · {a} and {b} needed', { n, total, a, b }) : t('{n} of {total} allowed · {a} needed', { n, total, a }),
    tone: 'dim',
  }
}
