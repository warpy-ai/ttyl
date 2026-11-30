import { AGENT_ICONS } from '@/lib/agent-icons.ts'
import { cn } from '@/lib/utils.ts'
import { t, tx } from '@/i18n.ts'

// The coding agents a mate can run on, in the order the site lists them.
// Mirrors app/src/lib/agents.ts.
export const AGENTS = [
  { id: 'claude', name: 'Claude Code', maker: 'Anthropic', model: 'opus', login: 'claude auth login' },
  { id: 'codex', name: 'Codex', maker: 'OpenAI', model: 'codex', login: 'codex login' },
  { id: 'antigravity', name: 'Antigravity', maker: 'Google', model: 'antigravity', login: 'agy acp --login' },
  { id: 'gemini', name: 'Gemini CLI', maker: 'Google', model: 'gemini', login: 'gemini' },
  { id: 'cursor', name: 'Cursor', maker: 'Anysphere', model: 'cursor', login: 'cursor-agent login' },
  { id: 'opencode', name: 'OpenCode', maker: 'SST', model: 'opencode', login: 'opencode auth login' },
  { id: 'copilot', name: 'GitHub Copilot', maker: 'GitHub', model: 'copilot', login: 'copilot' },
  { id: 'goose', name: 'Goose', maker: 'Block', model: 'goose', login: 'goose configure' },
  { id: 'qwen', name: 'Qwen Code', maker: 'Alibaba', model: 'qwen', login: 'qwen' },
  { id: 'kimi', name: 'Kimi Code', maker: 'Moonshot AI', model: 'kimi', login: 'kimi' },
] as const

export function AgentIcon({ id, className }: { id: string; className?: string }) {
  return <span className={cn('inline-block [&>svg]:size-full', className)} dangerouslySetInnerHTML={{ __html: AGENT_ICONS[id] ?? '' }} />
}

/** A row of glass tiles, one per agent, with the name on hover. */
export function AgentRow({ className, size = 'md' }: { className?: string; size?: 'sm' | 'md' }) {
  const tile = size === 'sm' ? 'size-[30px] rounded-lg p-1.5 sm:size-9 sm:rounded-xl sm:p-2' : 'size-11 rounded-2xl p-2.5'
  return (
    <ul className={cn('flex flex-wrap items-center gap-1.5 sm:gap-2', className)} aria-label={t('Coding agents ttyl runs')}>
      {AGENTS.map((a) => (
        <li key={a.id} className="group relative">
          <span className={cn('glass glass-shadow grid place-items-center text-ink transition-transform group-hover:-translate-y-0.5', tile)} title={`${a.name} · ${a.maker}`}>
            <AgentIcon id={a.id} className="size-full" />
          </span>
          <span className="sr-only">{a.name}</span>
        </li>
      ))}
    </ul>
  )
}

/** One card per agent: mark, name, maker, and the command that signs it in. */
export function AgentGrid() {
  return (
    <div>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-3">
        {AGENTS.map((a) => (
          <div key={a.id} className="flex flex-col gap-3 bg-bg p-4 sm:p-5">
            <div className="flex items-center gap-3">
              <span className="glass grid size-10 shrink-0 place-items-center rounded-xl p-2 text-ink">
                <AgentIcon id={a.id} className="size-full" />
              </span>
              <div className="min-w-0">
                <div className="truncate text-[15px] font-medium text-ink">{a.name}</div>
                <div className="truncate text-[12.5px] text-dim">{a.maker}</div>
              </div>
            </div>
            <div className="truncate font-mono text-[12px] text-faint">
              <span className="text-dim">$</span> {a.login}
            </div>
          </div>
        ))}
      </div>
      <p className="mt-4 text-[14px] leading-6 text-dim">
        {tx("Pick one per mate with {cmd} or from the model menu. Every agent uses its own sign-in and your own plan; ttyl never passes one agent's login to another.", {
          cmd: <span className="font-mono text-ink">/model codex</span>,
        })}
      </p>
    </div>
  )
}
