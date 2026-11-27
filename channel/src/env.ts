// Reads the mate's 0600 env file written by ttyld.

import { readFileSync, statSync } from 'node:fs'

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

export function readEnvFile(path: string): ChannelEnv {
  const mode = statSync(path).mode & 0o777
  if (mode & 0o077) {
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
