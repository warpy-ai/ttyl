// The onboarding window's pages and the macOS permissions it walks through.
// Other features add to these lists instead of editing the flow:
//
// - A page: add a `PageSpec` with a `Component` (it gets the bridge, the
//   latest setup status and `next()`). Built-in pages have no Component.
// - A permission: add a `PermissionSpec`, then a match arm for its id in
//   `permission_status`, `request_permission` and `settings_url` in
//   app/src-tauri/src/setup.rs.

import type { ComponentType } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { SetupStatus } from '../lib/setup.ts'
import { ConnectTools } from '../views/Integrations.tsx'

export interface PageProps {
  bridge: Bridge
  status: SetupStatus | null
  refresh(): Promise<void>
  next(): void
}

export interface PageSpec {
  id: string
  /** Shown in the step row at the top. */
  title: string
  /** Shows "Skip for now". */
  optional?: boolean
  Component?: ComponentType<PageProps>
}

export const PAGES: PageSpec[] = [
  { id: 'welcome', title: 'Welcome' },
  { id: 'tools', title: 'Tools' },
  { id: 'permissions', title: 'Permissions' },
  { id: 'claude', title: 'Claude' },
  { id: 'integrations', title: 'Your apps', optional: true, Component: ConnectTools },
  { id: 'first', title: 'First clippy' },
]

export interface PermissionSpec {
  id: string
  title: string
  /** One sentence on what Clippy uses it for. */
  why: string
  /** Optional ones say so, and never block anything. */
  optional?: boolean
  /** No system prompt exists; the action sends a test instead. */
  test?: boolean
}

export const PERMISSIONS: PermissionSpec[] = [
  {
    id: 'notifications',
    title: 'Notifications',
    why: 'So a clippy can tell you it replied, needs a yes, or hit a problem while its box is hidden.',
    test: true,
  },
  {
    id: 'terminal',
    title: 'Terminal',
    why: 'Clippy opens Terminal for installs, Claude Code sign-in and each new clippy’s one-time channel prompt.',
  },
  {
    id: 'microphone',
    title: 'Microphone',
    why: 'For push-to-talk and open mic. Speech is transcribed on this Mac and never recorded.',
    optional: true,
  },
  {
    id: 'input-monitoring',
    title: 'Input Monitoring',
    why: 'Only for holding Fn to talk. ⌃⌥Space works without it.',
    optional: true,
  },
]
