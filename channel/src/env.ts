// Reads the mate's 0600 env file and the folder lists that ttyld passes the worker.

import { readFileSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'

export interface ChannelEnv {
  mateId: string
  secret: string
  hubUrl: string
  /** The owner's language (docs/I18N.md), such as `en` or `pt-BR`. */
  locale?: string
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return out
}

/**
 * Splits a folder list that ttyld joined with `std::env::join_paths`, which
 * puts `;` between folders on Windows and `:` elsewhere.
 */
export function splitPaths(list: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  return (list ?? '').split(platform === 'win32' ? win32.delimiter : posix.delimiter).filter(Boolean)
}

/**
 * The file's mode when more than its owner may read it, else null. Windows
 * has no POSIX mode bits: stat reports 0o666 for every file the user can
 * write. There ttyld's files sit in the user's profile, whose ACL keeps
 * other users out (`private_file` in crates/ttyld/src/util.rs).
 */
export function looseMode(path: string, platform: NodeJS.Platform = process.platform): number | null {
  if (platform === 'win32') return null
  const mode = statSync(path).mode & 0o777
  return mode & 0o077 ? mode : null
}

export function readEnvFile(path: string, platform: NodeJS.Platform = process.platform): ChannelEnv {
  const mode = looseMode(path, platform)
  if (mode !== null) {
    throw new Error(`${path} must be readable only by its owner (mode ${mode.toString(8)})`)
  }
  const vars = parseEnv(readFileSync(path, 'utf8'))
  const mateId = vars.TTYL_ID
  const secret = vars.TTYL_SECRET
  const hubUrl = vars.TTYL_HUB_URL
  if (!mateId || !secret || !hubUrl) {
    throw new Error(`${path} needs TTYL_ID, TTYL_SECRET and TTYL_HUB_URL`)
  }
  const url = new URL(hubUrl)
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('the hub must be a ws:// URL on the loopback interface')
  }
  return { mateId, secret, hubUrl, ...(vars.TTYL_LOCALE ? { locale: vars.TTYL_LOCALE } : {}) }
}
