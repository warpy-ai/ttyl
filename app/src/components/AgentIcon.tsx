// The mark of the agent a mate runs on: Claude, Codex, Gemini and others.

import { AGENT_ICONS } from '../lib/agent-icons.ts'
import { agentView } from '../lib/agents.ts'

export function AgentIcon({ agent, size = 14, className }: { agent: string; size?: number; className?: string }) {
  const svg = AGENT_ICONS[agent]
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
