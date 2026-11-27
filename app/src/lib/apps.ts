// The Marketplace's Apps tab (docs/SPEC.md, "Integrations"): groups,
// search, the connected strip and the "who can use it" line. Kept apart
// from the view so it can be tested.

import type { IntegrationView } from './types.ts'
import { t } from './i18n/index.ts'

/** The scope of a connection every profile (or a chosen few) shares. */
export const SHARED = '*'

export const CATEGORIES: { id: string; label: string }[] = [
  { id: 'custom', label: t('Added by you') },
  { id: 'coding', label: t('Coding') },
  { id: 'docs', label: t('Docs & files') },
  { id: 'work', label: t('Work & meetings') },
  { id: 'design', label: t('Design') },
  { id: 'research', label: t('Research') },
  { id: 'data', label: t('Data') },
  { id: 'business', label: t('Business') },
  { id: 'automation', label: t('Automation') },
]

/** Rows shown in a group before "See all". */
export const GROUP_PREVIEW = 6

export interface AppGroup {
  id: string
  label: string
  apps: IntegrationView[]
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')

/** Apps matching a search, by name first, then by what they do. */
export function searchApps(list: IntegrationView[], query: string): IntegrationView[] {
  const q = norm(query.trim())
  if (!q) return list
  const byName = list.filter((a) => norm(a.name).includes(q) || a.id.includes(q))
  const byBlurb = list.filter((a) => !byName.includes(a) && norm(a.blurb).includes(q))
  return [...byName, ...byBlurb]
}

/** The groups in their fixed order, empty ones left out; unknown groups go last as "Other". */
export function groupApps(list: IntegrationView[]): AppGroup[] {
  const known = new Set(CATEGORIES.map((c) => c.id))
  const groups: AppGroup[] = CATEGORIES.map((c) => ({ ...c, apps: list.filter((a) => a.category === c.id) }))
  const other = list.filter((a) => !a.category || !known.has(a.category))
  if (other.length) groups.push({ id: 'other', label: t('Other'), apps: other })
  return groups.filter((g) => g.apps.length > 0)
}

/** Apps worth a chip above the groups: connected, signing in, or needing attention. */
export function connectedApps(list: IntegrationView[]): IntegrationView[] {
  const rank = { expired: 0, error: 1, connecting: 2, connected: 3, disconnected: 4 } as const
  return list
    .filter((a) => a.state !== 'disconnected' && !(a.state === 'error' && !a.connected_at))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name))
}

/** "Every profile", "code and eng", "code, eng and pm". */
export function whoText(profiles: string[] | undefined): string {
  if (!profiles) return t('Every profile')
  if (profiles.length === 1) return t('Only {name}', { name: profiles[0]! })
  return t('{some} and {last}', { some: profiles.slice(0, -1).join(', '), last: profiles[profiles.length - 1]! })
}

/** What the sheet says about signing in. */
export function signInText(a: IntegrationView): string {
  switch (a.sign_in) {
    case 'none':
      return a.custom
        ? t('Needs no sign-in. Mates reach it on their next start.')
        : t('Needs no sign-in. Mates reach it as soon as you add it.')
    case 'github_app':
      return t(
        'Uses the ttyl GitHub App: sign in once with a code, then pick the accounts, organizations and repositories it can use. Nothing to register, no secret.',
      )
    case 'key':
      return t('Uses the key you pasted. It stays in your macOS Keychain and never reaches a file.')
    case 'app':
      return a.needs_app
        ? t('{app} needs an app of your own first (a one-time setup), then you sign in in your browser.', { app: a.name })
        : t('You sign in with {app} in your browser. Tokens stay in your macOS Keychain.', { app: a.name })
    default:
      return t('You sign in with {app} in your browser. Tokens stay in your macOS Keychain.', { app: a.name })
  }
}

/** Up to two letters for the app's tile: "GitHub" → "Gh", "Google Drive" → "GD". */
export function monogram(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean)
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  const w = words[0] ?? '?'
  return w[0]!.toUpperCase() + (w[1] ?? '').toLowerCase()
}

/** A steady hue per app id, so a tile keeps its colour. */
export function tileHue(id: string): number {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}

/** The list for profiles picked in the sheet: `undefined` for every profile. */
export function toggleProfile(current: string[] | undefined, name: string, all: string[]): string[] | undefined {
  const base = current ?? all
  const next = base.includes(name) ? base.filter((p) => p !== name) : [...base, name].sort()
  return next
}
