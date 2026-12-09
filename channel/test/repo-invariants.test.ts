// Mechanically enforced repo invariants that replace prose rules in docs/.
// Runs in CI under the `core` job alongside `page-rules.test.ts`.

import { describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentEnv, agentInstructions } from '../src/agent-env.ts'
import { AGENTS } from '../src/agents.ts'
import { TOOLS } from '../src/tools.ts'

const root = join(import.meta.dir, '..', '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

function walkFiles(dir: string, exts: RegExp, skip: RegExp): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (skip.test(p)) continue
    if (statSync(p).isDirectory()) out.push(...walkFiles(p, exts, skip))
    else if (exts.test(name)) out.push(p)
  }
  return out
}

function stripRustCommentsAndTests(src: string): string {
  const prod = src.split('#[cfg(test)]')[0] ?? src
  return prod
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
}

function stripTsComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

function toSnake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

function parseRustEnumVariants(src: string, enumName: string): string[] {
  const start = src.indexOf(`pub enum ${enumName} {`)
  if (start < 0) throw new Error(`enum ${enumName} not found`)
  let depth = 0
  let bodyStart = -1
  let bodyEnd = -1
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') {
      if (depth === 0) bodyStart = i + 1
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        bodyEnd = i
        break
      }
    }
  }
  const body = src.slice(bodyStart, bodyEnd)
  const variants: string[] = []
  let nested = 0
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (nested === 0 && !line.startsWith('//') && !line.startsWith('#[')) {
      const m = /^([A-Z][A-Za-z0-9_]*)\s*(?:\{|,|$)/.exec(line)
      if (m) variants.push(toSnake(m[1]!))
    }
    for (const c of line) {
      if (c === '{') nested++
      else if (c === '}') nested--
    }
  }
  return variants
}

function parseTsUnionTypes(src: string, typeName: string): string[] {
  const start = src.indexOf(`export type ${typeName} =`)
  if (start < 0) throw new Error(`type ${typeName} not found`)
  const rest = src.slice(start)
  const end = rest.search(/\n\n(?:\/\*\*|export )/)
  const block = end >= 0 ? rest.slice(0, end) : rest
  return [...block.matchAll(/\btype:\s*'([a-z_]+)'/g)].map((m) => m[1]!)
}

describe('coding-agent catalog parity', () => {
  const ttyldAgents = read('crates/ttyld/src/agents.rs')
  const setupAgents = read('crates/ttyl-setup/src/coding.rs')

  function parseRustAgents(src: string, structName: string): Array<{ id: string; command: string }> {
    // Cursor and Grok Bot share one family table. Their Agent rows point at
    // CURSOR_FAMILY[n] instead of repeating the id and command strings.
    const family = [...src.matchAll(
      /FamilySource\s*\{[\s\S]*?id:\s*"([^"]+)"[\s\S]*?command:\s*"([^"]+)"/g,
    )].map((m) => ({ id: m[1]!, command: m[2]! }))

    const constName = structName === 'Agent' ? 'AGENTS' : 'CODING_AGENTS'
    const at = src.indexOf(`pub const ${constName}:`)
    if (at < 0) throw new Error(`pub const ${constName} not found`)
    const re = new RegExp(
      `${structName}\\s*\\{[\\s\\S]*?id:\\s*(?:"([^"]+)"|CURSOR_FAMILY\\[(\\d+)\\]\\.id)[\\s\\S]*?command:\\s*(?:"([^"]+)"|CURSOR_FAMILY\\[(\\d+)\\]\\.command)`,
      'g',
    )
    return [...src.slice(at).matchAll(re)].map((m) => {
      const id = m[1] ?? family[Number(m[2])]?.id
      const command = m[3] ?? family[Number(m[4])]?.command
      if (!id || !command) throw new Error(`unresolved ${structName} id or command`)
      return { id, command }
    })
  }

  test('ttyld, ttyl-setup, and channel agree on agent ids and commands', () => {
    const rustTtyld = parseRustAgents(ttyldAgents, 'Agent')
    const rustSetup = parseRustAgents(setupAgents, 'CodingAgent')
    const tsChannel = AGENTS.map((a) => ({ id: a.id, command: a.command }))

    expect(rustTtyld.length).toBeGreaterThanOrEqual(10)
    expect(rustSetup).toEqual(rustTtyld)
    expect(tsChannel).toEqual(rustTtyld)
  })
})

describe('channel wire-contract parity', () => {
  const rustChannel = read('crates/ttyl-api/src/channel.rs')
  const tsProtocol = read('channel/src/protocol.ts')

  test('every Rust ChannelFrame variant exists in channel/src/protocol.ts', () => {
    const rustVariants = new Set(parseRustEnumVariants(rustChannel, 'ChannelFrame'))
    const tsVariants = new Set([
      ...parseTsUnionTypes(tsProtocol, 'ChannelFrame'),
      ...parseTsUnionTypes(tsProtocol, 'Request'),
    ])
    expect(rustVariants.size).toBeGreaterThanOrEqual(25)
    expect([...tsVariants].sort()).toEqual([...rustVariants].sort())
  })

  test('every Rust DaemonFrame variant exists in channel/src/protocol.ts', () => {
    const rustVariants = new Set(parseRustEnumVariants(rustChannel, 'DaemonFrame'))
    const tsVariants = new Set(parseTsUnionTypes(tsProtocol, 'DaemonFrame'))
    expect(rustVariants.size).toBeGreaterThanOrEqual(12)
    expect([...tsVariants].sort()).toEqual([...rustVariants].sort())
  })
})

describe('compliance and env boundary invariants', () => {
  test('production code never bypasses permissions, calls api.anthropic.com directly, or reads Claude credentials', () => {
    const dirs = ['crates', 'app/src', 'app/src-tauri/src', 'channel/src']
    const skip = /(?:^|\/)(?:tests|test|node_modules|target)(?:\/|$)|\.test\.tsx?$|\/tests\.rs$/
    const forbidden: Array<{ name: string; re: RegExp }> = [
      { name: 'dangerously-skip-permissions', re: /--dangerously-skip-permissions/ },
      { name: 'bypassPermissions', re: /\bbypassPermissions\b/ },
      { name: 'direct api.anthropic.com', re: /https?:\/\/api\.anthropic\.com/ },
      { name: 'direct Claude credentials read', re: /\.claude\/\.credentials/ },
    ]
    const hits: string[] = []
    for (const d of dirs) {
      for (const f of walkFiles(join(root, d), /\.(?:rs|ts|tsx)$/, skip)) {
        const raw = readFileSync(f, 'utf8')
        const src = f.endsWith('.rs') ? stripRustCommentsAndTests(raw) : stripTsComments(raw)
        for (const rule of forbidden) {
          if (rule.re.test(src)) hits.push(`${f.slice(root.length + 1)}: ${rule.name}`)
        }
      }
    }
    expect(hits).toEqual([])
  })

  test('workspace and agent env denylists agree on reserved prefixes', () => {
    const workspacesRs = read('crates/ttyld/src/core/workspaces.rs')
    expect(workspacesRs).toContain('["TTYL_", "ANTHROPIC_", "CLAUDE_"]')
    const env = agentEnv({
      HOME: '/tmp/home',
      PATH: '/usr/bin',
      TTYL_SECRET: 'nope',
      TTYL_ARTIFACTS: '/tmp/art',
      ANTHROPIC_API_KEY: 'sk-ant-nope',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-nope',
      MY_APP_KEY: 'ok',
    })
    expect(env.TTYL_SECRET).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(env.TTYL_ARTIFACTS).toBe('/tmp/art')
    expect(env.MY_APP_KEY).toBe('ok')
  })

  test('Tauri main-window CSP locks frame-src to ttyl-artifact: and connect-src to local IPC', () => {
    const conf = JSON.parse(read('app/src-tauri/tauri.conf.json')) as {
      app?: { security?: { csp?: string } }
    }
    const csp = conf.app?.security?.csp ?? ''
    const directives = new Map(
      csp
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const idx = s.indexOf(' ')
          return [s.slice(0, idx), s.slice(idx + 1).trim()] as const
        }),
    )
    expect(directives.get('frame-src')).toBe('ttyl-artifact:')
    expect(directives.get('connect-src')).toBe('ipc: http://ipc.localhost')
  })
})

describe('embedded profile settings and tool sync', () => {
  const requiredTeamDenies = [
    'mcp__github__merge_pull_request',
    'Bash(gh pr merge:*)',
    'Bash(git push --force:*)',
    'Bash(git push -f:*)',
    'Bash(git push --force-with-lease:*)',
    'Bash(git push --delete:*)',
    'Bash(git branch -D:*)',
  ]

  test('every profile settings.json parses and enforces role deny rules', () => {
    for (const role of ['code', 'eng', 'pm', 'review']) {
      const cfg = JSON.parse(read(`profiles/${role}/.claude/settings.json`)) as {
        sandbox?: { enabled?: boolean }
        permissions?: { deny?: string[] }
      }
      expect(cfg.sandbox?.enabled).toBe(true)
      if (role !== 'code') {
        const deny = cfg.permissions?.deny ?? []
        for (const rule of requiredTeamDenies) expect(deny).toContain(rule)
      }
      if (role === 'eng') {
        const deny = cfg.permissions?.deny ?? []
        expect(deny).toContain('Bash(git push origin main:*)')
        expect(deny).toContain('Bash(git push origin master:*)')
      }
      if (role === 'pm' || role === 'review') {
        const deny = cfg.permissions?.deny ?? []
        expect(deny).toContain('Bash(git push:*)')
        expect(deny).toContain('Bash(git commit:*)')
      }
    }
  })

  test('every ttyl MCP tool referenced in profiles/*/CLAUDE.md exists in channel/src/tools.ts', () => {
    const realTools = new Set<string>(TOOLS.map((t) => t.name))
    const candidateTools = [
      'reply',
      'set_status',
      'pass',
      'suggest_name',
      'send_file',
      'artifact',
      'preview',
      'notify',
      'show_box',
      'read_box',
      'recall',
      'consult',
      'handoff',
      'start_helper',
      'message_helper',
      'close_helper',
      'start_branch',
      'request_merge',
    ]
    for (const name of candidateTools) expect(realTools.has(name)).toBe(true)
    for (const role of ['default', 'code', 'eng', 'pm', 'review']) {
      const md = read(`profiles/${role}/CLAUDE.md`)
      expect(md).toContain('### Memory index')
      for (const m of md.matchAll(/`([a-z]+_[a-z]+)`/g)) {
        const token = m[1]!
        if (token.startsWith('msg_') || token === 'agent_type' || token === 'merge_pull') continue
        expect(realTools.has(token), `${role}/CLAUDE.md references unknown tool ${token}`).toBe(true)
      }
    }
  })
})

describe('Codex/ACP instruction overhead budget', () => {
  test('memory-folder overhead stays within 8 KB with 20+20 subjects, 5 see-also lines, and a 1 KB journal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-budget-'))
    try {
      const profileDir = join(dir, 'profile')
      const projMem = join(dir, 'project-mem')
      const mateMem = join(dir, 'mate-mem')
      mkdirSync(profileDir, { recursive: true })
      mkdirSync(projMem, { recursive: true })
      mkdirSync(mateMem, { recursive: true })

      const persona = '# Persona\n\nShort test persona.\n'
      writeFileSync(join(profileDir, 'CLAUDE.md'), persona)

      const projLines = [
        '# Project memory',
        '',
        '## Index',
        '',
        ...Array.from({ length: 20 }, (_, i) => `- memory/subject-${i}.md: Short one-line summary for project subject ${i}.`),
      ]
      writeFileSync(join(projMem, 'CLAUDE.md'), projLines.join('\n') + '\n')

      const mateLines = [
        '# Your memory',
        '',
        '## Index',
        '',
        ...Array.from({ length: 20 }, (_, i) =>
          i < 5
            ? `- memory/note-${i}.md: Role convention ${i}.\n  See also: eng knows memory/related-${i}.md`
            : `- memory/note-${i}.md: Role convention ${i}.`,
        ),
      ]
      writeFileSync(join(mateMem, 'CLAUDE.md'), mateLines.join('\n') + '\n')

      // Match memory.rs JOURNAL_BYTES = 1024 cap.
      const journalLines = ['## Journal', '']
      let bytes = 0
      for (let i = 0; i < 30; i++) {
        const line = `- 2026-12-04 · Task ${i} · done · Shipped fix #${100 + i}`
        if (bytes + line.length + 1 > 1024) break
        journalLines.push(line)
        bytes += line.length + 1
      }
      writeFileSync(join(mateMem, 'JOURNAL.md'), journalLines.join('\n') + '\n')

      const artifacts = join(dir, 'artifacts')
      const withoutMemory = agentInstructions(profileDir, 'en', { TTYL_ARTIFACTS: artifacts })
      const withMemory = agentInstructions(profileDir, 'en', {
        TTYL_ARTIFACTS: artifacts,
        TTYL_PROJECT_MEMORY: projMem,
        TTYL_MATE_MEMORY: mateMem,
      })
      const delta = Buffer.byteLength(withMemory, 'utf8') - Buffer.byteLength(withoutMemory, 'utf8')
      expect(delta).toBeLessThanOrEqual(8192)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
