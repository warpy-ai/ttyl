import { describe, expect, test } from 'bun:test'
import {
  permissionLabel,
  planSignedIn,
  serviceState,
  shortVersion,
  signInLine,
  toolsReady,
  validName,
  agentStep,
  agentsReady,
  defaultAgent,
  sortAgents,
  tailscaleStep,
  type AgentCheck,
  type CheckState,
  type SetupStatus,
} from './setup.ts'

const base = (): SetupStatus => ({
  tools: [
    { id: 'claude', state: 'ok', version: '2.1.300 (Claude Code)' },
    { id: 'tmux', state: 'ok', version: 'tmux 3.4' },
    { id: 'bun', state: 'ok', version: '1.3.2' },
  ],
  agent: { id: 'ttyld', state: 'ok' },
  daemon: true,
  model: { id: 'model', state: 'missing' },
  auth: { state: 'ok', method: 'claude.ai' },
  agents: [
    agent('claude', 'ok', 'ok'),
    agent('codex', 'ok', 'missing'),
    agent('gemini', 'missing', 'missing'),
    agent('goose', 'ok', 'unknown'),
  ],
  tailscale: { state: 'missing', installed: false },
})

function agent(id: string, installed: CheckState, signed_in: CheckState): AgentCheck {
  return { id, label: id, maker: 'x', installed, signed_in, install: `install ${id}`, login: `${id} login` }
}

describe('agents and Tailscale', () => {
  test('each agent row offers its next step', () => {
    const [claude, codex, gemini, goose] = base().agents
    expect(agentStep(claude!)).toBe('connected')
    expect(agentStep(codex!)).toBe('sign-in')
    expect(agentStep(gemini!)).toBe('install')
    expect(agentStep(goose!)).toBe('installed')
  })

  test('any installed agent is enough; Claude Code is no longer required', () => {
    const s = base()
    s.tools = s.tools.filter((t) => t.id !== 'claude')
    expect(toolsReady(s)).toBe(true)
    expect(agentsReady(s)).toBe(true)
    s.agents = s.agents.map((a) => ({ ...a, installed: 'missing' as const }))
    expect(agentsReady(s)).toBe(false)
    expect(agentsReady(null)).toBe(false)
  })

  test('the first mate runs on a connected agent, Claude first', () => {
    expect(defaultAgent(base())).toBe('claude')
    const s = base()
    s.agents[0]!.signed_in = 'missing'
    expect(defaultAgent(s)).toBe('claude')
    s.agents[1]!.signed_in = 'ok'
    expect(defaultAgent(s)).toBe('codex')
    s.agents = []
    expect(defaultAgent(s)).toBe('claude')
  })

  test('connected agents sort first, missing ones last', () => {
    expect(sortAgents(base().agents).map((a) => a.id)).toEqual(['claude', 'codex', 'goose', 'gemini'])
  })

  test('Tailscale steps follow its own state', () => {
    expect(tailscaleStep(undefined)).toBe('install')
    expect(tailscaleStep({ state: 'missing', installed: false })).toBe('install')
    expect(tailscaleStep({ state: 'problem', installed: true, backend: 'NeedsLogin' })).toBe('sign-in')
    expect(tailscaleStep({ state: 'problem', installed: true, backend: 'Stopped' })).toBe('turn-on')
    expect(tailscaleStep({ state: 'problem', installed: true })).toBe('open')
    expect(tailscaleStep({ state: 'ok', installed: true, backend: 'Running' })).toBe('ready')
  })
})

describe('setup', () => {
  test('tools are ready when every required tool works and ttyld answers', () => {
    expect(toolsReady(base())).toBe(true)
    const s = base()
    s.tools.find((t) => t.id === 'bun')!.state = 'missing'
    expect(toolsReady(s)).toBe(false)
    // tmux is only for the opt-in terminal engine.
    const t = base()
    t.tools.find((x) => x.id === 'tmux')!.state = 'missing'
    expect(toolsReady(t)).toBe(true)
    const d = base()
    d.daemon = false
    expect(toolsReady(d)).toBe(false)
    expect(toolsReady(null)).toBe(false)
  })

  test('the speech model is optional', () => {
    const s = base()
    s.model.state = 'missing'
    expect(toolsReady(s)).toBe(true)
  })

  test('an installed service that does not answer is a problem', () => {
    const s = base()
    s.daemon = false
    expect(serviceState(s)).toBe('problem')
    s.agent.state = 'missing'
    expect(serviceState(s)).toBe('missing')
  })

  test('sign-in reads Claude Code’s own report', () => {
    expect(planSignedIn({ state: 'ok', method: 'claude.ai' })).toBe(true)
    expect(planSignedIn({ state: 'ok', method: 'api_key' })).toBe(false)
    expect(planSignedIn({ state: 'missing' })).toBe(false)
    expect(signInLine({ state: 'ok', method: 'claude.ai' })).toContain('Claude account')
    expect(signInLine({ state: 'ok', method: 'api_key' })).toContain('API key')
    expect(signInLine({ state: 'unknown', detail: 'update it' })).toBe('update it')
  })

  test('permission words', () => {
    expect(permissionLabel('granted').tone).toBe('ok')
    expect(permissionLabel('denied').tone).toBe('warn')
    expect(permissionLabel('not_determined').text).toBe('Not asked yet')
  })

  test('names and versions', () => {
    expect(validName('')).toBe(true)
    expect(validName('research')).toBe(true)
    expect(validName('3d')).toBe(false)
    expect(validName('a-very-long-name-indeed')).toBe(false)
    expect(shortVersion('2.1.300 (Claude Code)')).toBe('2.1.300')
    expect(shortVersion('tmux 3.4')).toBe('3.4')
    expect(shortVersion('tmux 3.5a')).toBe('3.5a')
  })
})
