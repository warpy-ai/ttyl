// Reads the clippy's 0600 env file written by clippyd.

import { readFileSync, statSync } from 'node:fs'

export interface ChannelEnv {
  clippyId: string
  secret: string
  hubUrl: string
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
  const clippyId = vars.CLIPPY_ID
  const secret = vars.CLIPPY_SECRET
  const hubUrl = vars.CLIPPY_HUB_URL
  if (!clippyId || !secret || !hubUrl) {
    throw new Error(`${path} needs CLIPPY_ID, CLIPPY_SECRET and CLIPPY_HUB_URL`)
  }
  const url = new URL(hubUrl)
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('the hub must be a ws:// URL on the loopback interface')
  }
  return { clippyId, secret, hubUrl }
}
