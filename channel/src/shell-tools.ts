// The ttyl tools a mate's agent reaches from its shell (docs/MATE-CLI.md).
// The worker listens on a Unix socket next to the mate's env file; `ttyl
// handoff`, `ttyl read-box`, `ttyl show-box`, `ttyl studio` and `ttyl crew` send one JSON line and read
// one back. Each request goes through callTool on the worker's own hub
// connection, so ttyld sees it exactly like a Claude mate's tool call.

import { chmodSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createServer, type Server } from 'node:net'
import { z } from 'zod'
import { answerText, callTool, type Hub } from './tools.ts'

export const SHELL_TOOLS = ['handoff', 'read_box', 'show_box', 'studio', 'crew'] as const

const RequestSchema = z.object({ tool: z.enum(SHELL_TOOLS), args: z.unknown() })

export type ShellAnswer = { ok: true; text: string } | { ok: false; error: string }

/** macOS refuses Unix socket paths longer than this (sun_path is 104 bytes). */
const MAX_PATH = 103
const MAX_LINE = 64 * 1024

/** One request line in, one answer out. Never throws. */
export async function answer(hub: Hub, workspace: string, line: string): Promise<ShellAnswer> {
  let req: z.infer<typeof RequestSchema>
  try {
    req = RequestSchema.parse(JSON.parse(line))
  } catch {
    return { ok: false, error: `expected {"tool": ${SHELL_TOOLS.map((t) => `"${t}"`).join(' | ')}, "args": {...}}` }
  }
  try {
    return { ok: true, text: answerText(await callTool(hub, workspace, req.tool, req.args)) }
  } catch (e) {
    const msg = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : (e as Error).message
    return { ok: false, error: msg }
  }
}

/** Deletes `tools-<pid>.sock` files in `dir` whose worker is gone (a crash skips close). */
export function removeStaleSockets(dir: string): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    const pid = Number(/^tools-(\d+)\.sock$/.exec(name)?.[1])
    if (!pid || pid === process.pid) continue
    try {
      process.kill(pid, 0)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(dir, name), { force: true })
    }
  }
}

/**
 * Listens on `path` (replacing a stale socket from an earlier worker) and
 * answers each connection's first line. Resolves with the server, or with
 * null when the path is too long for a Unix socket.
 */
export async function serveShellTools(
  path: string,
  hub: Hub,
  workspace: string,
  log: (msg: string) => void,
): Promise<Server | null> {
  if (Buffer.byteLength(path) > MAX_PATH) {
    log(`shell tools off: ${path} is too long for a Unix socket`)
    return null
  }
  rmSync(path, { force: true })
  const server = createServer((sock) => {
    let buf = ''
    let done = false
    sock.setEncoding('utf8')
    sock.on('error', () => {})
    sock.on('data', async (chunk: string) => {
      if (done) return
      buf += chunk
      const nl = buf.indexOf('\n')
      if (nl < 0 && buf.length <= MAX_LINE) return
      done = true
      const reply = nl < 0 ? { ok: false, error: 'request too long' } : await answer(hub, workspace, buf.slice(0, nl))
      sock.end(JSON.stringify(reply) + '\n')
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => resolve())
  })
  chmodSync(path, 0o600)
  return server
}

/**
 * Points `name` (a symlink beside it) at the socket at `path`, swapped in
 * whole. A mate's instructions name it, and they outlive any one worker:
 * each new worker points it at its own socket.
 */
export function nameSocket(name: string, path: string, log: (msg: string) => void): void {
  const tmp = `${name}.${process.pid}`
  try {
    rmSync(tmp, { force: true })
    symlinkSync(basename(path), tmp)
    renameSync(tmp, name)
  } catch (e) {
    rmSync(tmp, { force: true })
    log(`shell tools socket name off: ${(e as Error).message}`)
  }
}

const SHELLS = new Set(['sh', 'bash', 'zsh', '/bin/sh', '/bin/bash', '/bin/zsh'])

/**
 * Splits a shell command into words, or returns null if it does anything
 * besides run one program: chaining, pipes, redirects, substitution,
 * globs, variables or an unclosed quote.
 */
export function shellWords(cmd: string): string[] | null {
  const words: string[] = []
  let cur: string | null = null
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1)
      if (end < 0) return null
      cur = (cur ?? '') + cmd.slice(i + 1, end)
      i = end
    } else if (c === '"') {
      let j = i + 1
      let s = ''
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        const d = cmd[j]!
        if (d === '$' || d === '`') return null
        if (d === '\\' && j + 1 < cmd.length && '"\\'.includes(cmd[j + 1]!)) s += cmd[++j]
        else s += d
      }
      if (j >= cmd.length) return null
      cur = (cur ?? '') + s
      i = j
    } else if (c === ' ' || c === '\t') {
      if (cur !== null) words.push(cur)
      cur = null
    } else if (/[A-Za-z0-9_\-./:=@#,+%]/.test(c)) {
      cur = (cur ?? '') + c
    } else {
      return null
    }
  }
  if (cur !== null) words.push(cur)
  return words
}

const COMMANDS = new Set(['handoff', 'read-box', 'show-box'])

/**
 * Drops what agents habitually append to a command and that only trims its
 * output: `2>&1`, then at most one `| head` or `| tail` with a line count.
 * Anything else stays, so the word check below refuses it.
 */
function readOnlyTail(cmd: string): string {
  return cmd
    .trim()
    .replace(/\s*\|\s*(?:head|tail)(?:\s+-n)?\s+-?\d+$/, '')
    .replace(/\s+2>&1$/, '')
}

/**
 * True when an approval request is for exactly one `ttyl handoff`,
 * `ttyl read-box` or `ttyl show-box` and nothing else, so the worker can
 * allow it the way a Claude mate's ttyl tools need no card. `command` is
 * the agent's command: a string, an argv, or either wrapped in `sh -c`.
 * With `socket`, the command may start `TTYL_TOOLS_SOCKET=<socket>`, that
 * socket and no other (agentInstructions).
 */
export function isShellToolCommand(command: unknown, socket?: string): boolean {
  let argv: string[] | null =
    typeof command === 'string' ? shellWords(readOnlyTail(command)) : Array.isArray(command) && command.every((w) => typeof w === 'string') ? command : null
  if (argv && argv.length === 3 && SHELLS.has(argv[0]!) && (argv[1] === '-c' || argv[1] === '-lc')) argv = shellWords(readOnlyTail(argv[2]!))
  if (argv && socket && argv[0] === `TTYL_TOOLS_SOCKET=${socket}`) argv = argv.slice(1)
  if (argv?.[0] === 'ttyl' && argv[1] === 'crew') return argv.length === 2 // `crew debug` and `baseline` are owner commands
  return !!argv && argv[0] === 'ttyl' && COMMANDS.has(argv[1] ?? '')
}
