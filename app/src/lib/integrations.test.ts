import { describe, expect, test } from 'bun:test'
import { appName, applyIntegration, look, setupSteps } from './integrations.ts'
import type { IntegrationView } from './types.ts'

const view = (over: Partial<IntegrationView> = {}): IntegrationView => ({
  id: 'linear',
  name: 'Linear',
  blurb: 'Issues',
  profile: 'default',
  state: 'disconnected',
  needs_app: false,
  ...over,
})

describe('look', () => {
  test('each state offers one action', () => {
    expect(look(view()).action).toBe('connect')
    expect(look(view({ needs_app: true })).action).toBe('setup')
    expect(look(view({ state: 'connecting' })).action).toBe('cancel')
    expect(look(view({ state: 'connected' })).tone).toBe('ok')
    expect(look(view({ state: 'expired' })).action).toBe('reconnect')
    expect(look(view({ state: 'error' })).actionLabel).toBe('Try again')
  })
})

describe('applyIntegration', () => {
  test('replaces the row for the same profile', () => {
    const list = [view(), view({ id: 'jira', name: 'Jira' })]
    const out = applyIntegration(list, view({ state: 'connected' }), 'default')
    expect(out[0]!.state).toBe('connected')
    expect(out[1]!.state).toBe('disconnected')
  })

  test('another profile only clears needs_app', () => {
    const list = [view({ id: 'gmail', needs_app: true })]
    const out = applyIntegration(list, view({ id: 'gmail', profile: 'work', state: 'connected' }), 'default')
    expect(out[0]).toEqual({ ...list[0]!, needs_app: false })
  })
})

describe('setup', () => {
  test('Gmail and Drive share the Google app', () => {
    expect(appName('gmail')).toBe('Google')
    expect(appName('drive')).toBe('Google')
    expect(appName('slack')).toBe('Slack')
    expect(setupSteps(view({ id: 'drive', redirect_uri: 'http://localhost:1/callback' })).join(' ')).toContain(
      'http://localhost:1/callback',
    )
  })

  test('GitHub has its own OAuth app steps', () => {
    expect(appName('github')).toBe('GitHub')
    const steps = setupSteps(view({ id: 'github', redirect_uri: 'http://localhost:47615/callback' })).join(' ')
    expect(steps).toContain('OAuth Apps')
    expect(steps).toContain('http://localhost:47615/callback')
  })
})
