import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AGENT_ICONS } from '../lib/agent-icons.ts'
import { AgentIcon } from './AgentIcon.tsx'

test('two icons of one agent share no gradient, and each finds its own', () => {
  for (const agent of Object.keys(AGENT_ICONS)) {
    const html = renderToStaticMarkup(createElement('p', null, createElement(AgentIcon, { agent }), createElement(AgentIcon, { agent })))
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!)
    const used = [...html.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!)
    expect(new Set(ids).size).toBe(ids.length)
    expect(used.filter((id) => !ids.includes(id))).toEqual([])
  }
})
