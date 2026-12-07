// A mate's status in the app's language (docs/I18N.md, glossary).

import { t } from './i18n/index.ts'
import type { Status } from './types.ts'

export function statusLabel(s: Status | string): string {
  switch (s) {
    case 'running':
      return t('running')
    case 'waiting':
      return t('waiting')
    case 'ask':
      return t('ask')
    case 'stalled':
      return t('stalled')
    case 'error':
      return t('error')
    case 'unreachable':
      return t('offline')
    default:
      return s
  }
}
