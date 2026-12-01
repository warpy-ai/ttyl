// A mate's memory is its own state, not the owner's repository, so touching
// it never asks the owner (docs/PROJECTS-PHASE-3.md, "Memory needs no
// approval"). One rule for every agent: it writes its own memory and its
// project's, and reads its teammates', without a card. Anything else goes
// through the agent's usual approval.

import { lstatSync, realpathSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, sep } from 'node:path'

/** What a tool call does to a path. */
export type FileOp = 'read' | 'write'

/** `allow` runs the call with no card; `ask` leaves it to the usual approval. */
export type Access = 'allow' | 'ask'

/** A tool call on files: what it does, and every path it touches. */
export interface FileCall {
  op: FileOp
  paths: string[]
}

/** The memory folders as real paths, resolved once when the worker starts. */
export interface MemoryRoots {
  /** The mate's own and its project's (`TTYL_MATE_MEMORY`, `TTYL_PROJECT_MEMORY`). */
  readonly write: readonly string[]
  /** Those, plus its teammates' (`TTYL_TEAM_MEMORY`), which it only reads. */
  readonly read: readonly string[]
}

export const NO_MEMORY: MemoryRoots = { write: [], read: [] }

/** The folders ttyld gave the worker, with every symlink resolved. */
export function memoryRoots(env: Record<string, string | undefined>): MemoryRoots {
  const real = (dirs: (string | undefined)[]) =>
    dirs.flatMap((d) => {
      const p = d ? realPath(d) : null
      return p ? [p] : []
    })
  const write = real([env.TTYL_MATE_MEMORY, env.TTYL_PROJECT_MEMORY])
  return { write, read: [...write, ...real((env.TTYL_TEAM_MEMORY ?? '').split(delimiter))] }
}

/**
 * Whether `call` stays inside the memory folders its op may touch without
 * asking. A relative path is taken from `cwd`. Every path must be inside;
 * no call, or no path, asks.
 */
export function memoryAccess(roots: MemoryRoots, call: FileCall | null, cwd: string): Access {
  if (!call?.paths.length) return 'ask'
  const allowed = call.op === 'write' ? roots.write : roots.read
  return call.paths.every((p) => within(allowed, p, cwd)) ? 'allow' : 'ask'
}

function within(roots: readonly string[], path: string, cwd: string): boolean {
  // A tool that tidies the path first and the kernel can read `..` after a
  // symlink differently, so a path with `..` never counts as memory.
  if (path.split('/').includes('..')) return false
  const real = realPath(isAbsolute(path) ? path : join(cwd, path))
  return !!real && roots.some((r) => real === r || real.startsWith(r + sep))
}

/**
 * `path` with every symlink resolved. A path that doesn't exist yet is its
 * folder's real path plus its name. Null when that can't be told: a symlink
 * that points nowhere could land anywhere once written through.
 */
export function realPath(path: string): string | null {
  try {
    return realpathSync.native(path)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null
  }
  try {
    lstatSync(path)
    return null
  } catch {}
  const parent = dirname(path)
  if (parent === path) return null
  const dir = realPath(parent)
  return dir && join(dir, basename(path))
}
