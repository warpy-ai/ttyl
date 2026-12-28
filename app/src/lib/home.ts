// The Project home (docs/DESKTOP-DESIGN-PLAN.md, H0; canvas frames H1–H12):
// the project's header with the Captain line, then one tab per view of it.

import { t } from './i18n/index.ts'

export const HOME_TABS = ['activity', 'threads', 'graph', 'lanes', 'board', 'map', 'prototypes'] as const
export type HomeTab = (typeof HOME_TABS)[number]

export function homeTabName(tab: HomeTab): string {
  switch (tab) {
    case 'activity':
      return t('Activity')
    case 'threads':
      return t('Threads')
    case 'graph':
      return t('Graph')
    case 'lanes':
      return t('Lanes')
    case 'board':
      return t('Board')
    case 'map':
      return t('Map')
    case 'prototypes':
      return t('Prototypes')
  }
}

/** The tab `step` places along from `tab`, round the ends: ⌃Tab and ⌃⇧Tab. */
export function stepTab(tab: HomeTab, step: 1 | -1): HomeTab {
  const i = HOME_TABS.indexOf(tab)
  return HOME_TABS[(i + step + HOME_TABS.length) % HOME_TABS.length]!
}
