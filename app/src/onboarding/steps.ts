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
import { ImportStep } from '../views/Import.tsx'
import { t } from '../lib/i18n/index.ts'

export interface PageProps {
  bridge: Bridge
  status: SetupStatus | null
  refresh(): Promise<void>
  next(): void
  /** The agent the first mate runs on, picked on the agents page. */
  agent: string
  setAgent(id: string): void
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
  { id: 'welcome', title: t('Welcome') },
  { id: 'agents', title: t('Agents') },
  { id: 'tools', title: t('This Mac') },
  { id: 'import', title: t('Projects'), optional: true, Component: ImportStep },
  { id: 'permissions', title: t('Permissions') },
  { id: 'phone', title: t('Phone'), optional: true },
  { id: 'integrations', title: t('Your apps'), optional: true, Component: ConnectTools },
  { id: 'first', title: t('First mate') },
]

export interface PermissionSpec {
  id: string
  title: string
  /** One sentence on what ttyl uses it for. */
  why: string
  /** Optional ones say so, and never block anything. */
  optional?: boolean
  /** No system prompt exists; the action sends a test instead. */
  test?: boolean
}

export const PERMISSIONS: PermissionSpec[] = [
  {
    id: 'notifications',
    title: t('Notifications'),
    why: t('So a mate can tell you it replied, needs a yes, or hit a problem while its box is hidden.'),
    test: true,
  },
  {
    id: 'terminal',
    title: t('Terminal'),
    why: t('ttyl opens Terminal for installs and agent sign-ins, so you see every step.'),
  },
  {
    id: 'microphone',
    title: t('Microphone'),
    why: t('For push-to-talk and open mic. Speech is transcribed on this Mac and never recorded.'),
    optional: true,
  },
  {
    id: 'input-monitoring',
    title: t('Input Monitoring'),
    why: t('Only for holding Fn to talk. ⌃⌥Space works without it.'),
    optional: true,
  },
  {
    id: 'screen-recording',
    title: t('Screen Recording'),
    why: t('For snapshots: press both ⇧ keys in any app, drag over what a mate should see, and it lands in the bar.'),
    optional: true,
  },
]
