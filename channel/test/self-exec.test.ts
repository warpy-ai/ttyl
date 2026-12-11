// When `bun <file>` can't open the file, Bun runs the file as a program
// instead. A source whose shebang names Bun then starts `bun <file>` again,
// which fails the same way: a chain of processes that grows until the
// machine runs out of them. ttyld starts the worker from source this way
// in development, and on the exFAT drive the repo lives on every file is
// executable. So no source may start Bun when run as a program.

import { expect, test } from 'bun:test'
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const src = join(import.meta.dir, '..', 'src')

test.skipIf(process.platform === 'win32')('no source starts Bun when run as a program', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttyl-self-exec-'))
  try {
    const ran: string[] = []
    for (const name of readdirSync(src).filter((n) => n.endsWith('.ts'))) {
      // Alone in its folder, a copy that does start Bun fails on its first import.
      const copy = join(dir, name)
      copyFileSync(join(src, name), copy)
      chmodSync(copy, 0o755)
      try {
        Bun.spawnSync([copy], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', env: { PATH: process.env.PATH ?? '' }, timeout: 10_000 })
        ran.push(name)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOEXEC') throw e
      } finally {
        rmSync(copy)
      }
    }
    expect(ran).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
