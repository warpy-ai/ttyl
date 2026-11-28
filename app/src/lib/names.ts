// Renaming a mate (docs/BEHAVIOR.md, "Names"): the same rules as ttyld's
// `validate_name` (crates/ttyl-api/src/name.rs), checked here first so the
// reason shows in your language, right where you typed the name.

import type { Bridge } from './bridge.ts'
import type { MateView } from './types.ts'
import { t } from './i18n/index.ts'

export const MAX_NAME_LEN = 16
/** Words the input bar gives a meaning (`@all`, `@new`, …). */
export const RESERVED_NAMES = ['all', 'new', 'everyone', 'mate', 'ttyl', 'mates']

type Named = Pick<MateView, 'id' | 'name' | 'workspace'>

/**
 * Why `raw` can't be this mate's name, or null when it can. An empty name
 * is fine: it clears the name and the mate goes back to its number.
 */
export function nameProblem(raw: string, mate: Named, mates: Named[] = []): string | null {
  const name = raw.trim()
  if (!name) return null
  if ([...name].length > MAX_NAME_LEN) return t('A name needs 1 to 16 characters.')
  if (!/^[a-z]/i.test(name)) return t('A name must start with a letter.')
  if (!/^[a-z][a-z0-9-]*$/i.test(name)) return t('A name can only use letters, digits and dashes.')
  const lower = name.toLowerCase()
  if (RESERVED_NAMES.includes(lower)) return t('`{name}` is reserved: the input bar uses it.', { name: lower })
  const ws = mate.workspace ?? 1
  if (mates.some((m) => m.id !== mate.id && (m.workspace ?? 1) === ws && m.name === lower))
    return t('Another mate in this workspace is already called {name}.', { name: lower })
  return null
}

/**
 * Renames a mate, or clears its name with an empty string. Resolves to an
 * error to show, or null once ttyld took it. Names are stored lowercased.
 */
export async function renameMate(bridge: Bridge, mate: Named, raw: string, mates: Named[] = []): Promise<string | null> {
  const name = raw.trim()
  if ((mate.name ?? '') === name.toLowerCase()) return null
  const problem = nameProblem(name, mate, mates)
  if (problem) return problem
  try {
    await bridge.api('PATCH', `/v1/mates/${mate.id}`, { name })
    return null
  } catch (e) {
    return serverProblem(String((e as Error)?.message ?? e), name.toLowerCase())
  }
}

/** ttyld's reason, in your language when it's one we know. */
function serverProblem(msg: string, name: string): string {
  if (/already|is open in workspace/i.test(msg)) return t('Another mate in this workspace is already called {name}.', { name })
  return t("Couldn't rename it: {reason}", { reason: msg })
}
