// What a merge card can offer when its pull request is one of a set
// (docs/DESIGN.md, "The merge card"): the mate opened one pull request per
// repository from the same branch, and they merge together.

import type { MergeView, SetPr } from './types.ts'
import { t } from './i18n/index.ts'

/**
 * `lone`: no set, merge as before. `ready`: every open one is green.
 * `mixed`: some are green and some aren't, so the owner chooses.
 * `none`: none is green yet: wait, or merge them all anyway.
 * `waiting`: the owner already said to wait for all of them.
 */
export type SetChoice = 'lone' | 'ready' | 'mixed' | 'none' | 'waiting'

export function setChoice(m: MergeView): SetChoice {
  const set = m.set ?? []
  if (set.length === 0) return 'lone'
  if (m.waiting) return 'waiting'
  const open = set.filter(live)
  const green = open.filter((p) => p.green === true).length
  if (green === open.length) return 'ready'
  return green === 0 ? 'none' : 'mixed'
}

export function live(p: SetPr): boolean {
  return p.state === 'open' || p.state === 'draft'
}

/** The dot beside a set row. */
export function setMark(p: SetPr): { glyph: string; label: string; tone: 'ok' | 'bad' | 'dim' } {
  if (p.state === 'merged') return { glyph: '✓', label: t('merged'), tone: 'dim' }
  if (p.state === 'draft') return { glyph: '◌', label: t('draft'), tone: 'dim' }
  if (p.green === true) return { glyph: '●', label: t('green'), tone: 'ok' }
  if (p.green === false) return { glyph: '●', label: t('not green'), tone: 'bad' }
  return { glyph: '○', label: t('not checked yet'), tone: 'dim' }
}
