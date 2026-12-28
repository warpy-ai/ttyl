// The mark of the agent a mate runs on: Claude, Codex, Gemini and others.

import { useId, useMemo } from 'react'
import { AGENT_ICONS } from '../lib/agent-icons.ts'
import { agentView } from '../lib/agents.ts'

export function AgentIcon({ agent, size = 14, className }: { agent: string; size?: number; className?: string }) {
  // Gradients are found by id: two icons sharing one lose their colour when the first leaves the page.
  const own = useId().replace(/\W/g, '')
  const svg = useMemo(() => AGENT_ICONS[agent]?.replaceAll('_R_0_', own), [agent, own])
  const v = agentView(agent)
  const title = v ? `${v.label} by ${v.maker}` : agent
  if (!svg) return null
  return (
    <span
      className={`agent-icon${className ? ` ${className}` : ''}`}
      role="img"
      aria-label={title}
      title={title}
      style={{ width: size, height: size }}
      // Static markup from agent-icons.ts, never from a mate or the network.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
