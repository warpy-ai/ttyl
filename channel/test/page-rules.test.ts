import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentInstructions } from '../src/agent-env.ts'
import { INSTRUCTIONS, PAGE_RULES, TOOLS } from '../src/tools.ts'

// What mates are told about pages must be what the frames do, on both platforms.
const root = join(import.meta.dir, '..', '..')
const mac = readFileSync(join(root, 'crates/ttyl-api/src/frame.rs'), 'utf8')
const prelude = readFileSync(join(root, 'crates/ttyl-api/src/frame_prelude.html'), 'utf8')
const phone = readFileSync(join(root, 'ios/TtylKit/Sources/TtylKit/ArtifactFrame.swift'), 'utf8')
const csp = (src: string, from: string) => src.slice(src.indexOf(from), src.indexOf('sandbox allow-scripts', src.indexOf(from)) + 21)
// The app's bridge host and the preview's stub of it.
const host = readFileSync(join(root, 'app/src/lib/frameHost.ts'), 'utf8')
const stub = readFileSync(join(root, 'crates/ttyl-preview/main.swift'), 'utf8')

/** Each method the app's host answers, with the grant it needs. */
function hostMethods(): Map<string, string> {
  const initialize = /const INITIALIZE = '([^']+)'/.exec(host)![1]
  const rows = [...host.matchAll(/\[\s*(INITIALIZE|'[^']+'),\s*\{\s*grant: (null|'[a-z]+')/g)]
  return new Map(rows.map(([, m, g]) => [m === 'INITIALIZE' ? initialize : m.slice(1, -1), g]))
}

/** Each method the preview's stub answers, with the grant it needs. */
function stubMethods(): Map<string, string> {
  return new Map([...stub.matchAll(/\['((?:ui|ttyl)\/[a-z/]+)', \[(null|'[a-z]+')/g)].map(([, m, g]) => [m, g]))
}

const codes = (src: string) => new Set(src.match(/-320\d\d/g))

describe('mates know how to make a page or a diagram', () => {
  test('every colour and font variable named is one both frames define', () => {
    const named = PAGE_RULES.match(/--[a-z-]+/g) ?? []
    expect(named.length).toBe(12)
    for (const v of named) {
      expect(prelude).toContain(`${v}:`)
      expect(phone).toContain(`${v}:`)
    }
    expect(PAGE_RULES).toContain('data-theme="light|dark"')
    expect(prelude).toContain("setAttribute('data-theme', dark.matches ? 'dark' : 'light')")
    expect(phone).toContain('data-theme="\\(appearance.rawValue)"')
  })

  test('the CDN hosts and the Mermaid version are the ones the frames allow', () => {
    for (const host of ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'unpkg.com']) {
      expect(PAGE_RULES).toContain(host)
      expect(mac).toContain(`https://${host}`)
      expect(phone).toContain(`"${host}"`)
    }
    expect(PAGE_RULES).toContain('Mermaid 10.9.1')
    expect(mac).toContain('mermaid@10.9.1')
    expect(phone).toContain('mermaid@10.9.1')
  })

  test('what the CSP blocks is what mates are told to avoid', () => {
    for (const policy of [csp(mac, 'pub const CSP'), csp(phone, 'static let csp')]) {
      for (const blocked of ["connect-src 'none'", "form-action 'none'", 'img-src data: blob:;', "worker-src 'none'", 'sandbox allow-scripts']) {
        expect(policy).toContain(blocked)
      }
      expect(policy).not.toContain('unsafe-eval')
      expect(policy).not.toContain('allow-same-origin')
    }
    for (const told of ['No fetch', 'no eval or new Function', 'localStorage', 'no forms', 'data: URLs', 'no 100vh', '375px']) {
      expect(PAGE_RULES).toContain(told)
    }
  })

  test('mates are told to preview before they publish', () => {
    expect(PAGE_RULES).toContain('check it with preview')
    expect(TOOLS.find((t) => t.name === 'preview')!.inputSchema.required).toEqual(['path'])
  })

  test('preview answers the bridge the way the app does', () => {
    const methods = hostMethods()
    expect([...methods.keys()]).toEqual(['ui/initialize', 'ui/message', 'ttyl/state/get', 'ttyl/state/set'])
    expect(stubMethods()).toEqual(methods)
    // Every code but "not granted": the preview gives every grant.
    const refusals = codes(/export const ERROR = \{[^}]*\}/.exec(host)![0])
    expect(refusals.delete('-32001')).toBe(true)
    expect(codes(stub)).toEqual(refusals)
    expect(stub).toContain(`protocolVersion: '${/PROTOCOL_VERSION = '([^']+)'/.exec(host)![1]}'`)
    expect(host).toContain('MAX_CALL_BYTES = 64 * 1024')
    expect(host).toContain('MAX_STATE_BYTES = 64 * 1024')
    expect(stub).toContain('MAX = 65536')
  })

  test('Claude, Codex and ACP mates all get it', () => {
    const artifact = TOOLS.find((t) => t.name === 'artifact')!
    expect(artifact.description).toContain(PAGE_RULES)
    for (const text of [INSTRUCTIONS, agentInstructions('/nonexistent-profile', undefined, { TTYL_ARTIFACTS: '/d/artifacts' })]) {
      expect(text).toContain('.mmd')
      expect(text).toContain('one .html file')
    }
  })
})
