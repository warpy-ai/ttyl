import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryRoots } from '../src/memory-access.ts'

/** A memory folder as ttyld lays it out, under /tmp so its real path differs (/private/tmp on macOS). */
export function memoryLayout() {
  const root = mkdtempSync(join(tmpdir(), 'ttyl-memory-'))
  const dir = (p: string) => {
    mkdirSync(join(root, p), { recursive: true })
    return join(root, p)
  }
  const m = {
    root,
    project: dir('m/projects/1'),
    other: dir('m/projects/2'),
    own: dir('m/mates/c_1'),
    teammate: dir('m/mates/c_2'),
    stranger: dir('m/mates/c_9'),
    repo: dir('repo'),
  }
  for (const d of [m.project, m.other, m.own, m.teammate, m.stranger]) dir(join(d.slice(root.length), 'memory'))
  writeFileSync(join(m.teammate, 'memory/stripe.md'), 'billing uses Stripe webhooks\n')
  writeFileSync(join(m.other, 'memory/secret.md'), "another project's fact\n")
  const env = { TTYL_MATE_MEMORY: m.own, TTYL_PROJECT_MEMORY: m.project, TTYL_TEAM_MEMORY: [m.teammate, join(root, 'm/mates/c_new')].join(':') }
  return { ...m, env, roots: memoryRoots(env) }
}
