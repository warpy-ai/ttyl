import { AGENT_ICONS } from '@/lib/agent-icons.ts'
import { cn } from '@/lib/utils.ts'
import { t, tx } from '@/i18n.ts'

// The coding agents a mate can run on, in the order the site lists them
// (README.md, "Supported agents"): how to sign in once (`login`, then the
// agent's own `then` command), and the route ttyl drives it through.
export const AGENTS = [
  { id: 'claude', name: 'Claude Code', maker: 'Anthropic', login: 'claude auth login', via: 'Agent SDK' },
  { id: 'codex', name: 'Codex', maker: 'OpenAI', login: 'codex login', via: 'app-server' },
  { id: 'antigravity', name: 'Antigravity', maker: 'Google', login: 'agy acp --login', via: 'ACP' },
  { id: 'gemini', name: 'Gemini CLI', maker: 'Google', login: 'gemini', via: 'ACP' },
  { id: 'cursor', name: 'Cursor', maker: 'Anysphere', login: 'cursor-agent login', via: 'ACP' },
  { id: 'opencode', name: 'OpenCode', maker: 'SST', login: 'opencode auth login', via: 'ACP' },
  { id: 'copilot', name: 'GitHub Copilot', maker: 'GitHub', login: 'copilot', then: '/login', via: 'ACP' },
  { id: 'goose', name: 'Goose', maker: 'Block', login: 'goose configure', via: 'ACP' },
  { id: 'qwen', name: 'Qwen Code', maker: 'Alibaba', login: 'qwen', via: 'ACP' },
  { id: 'kimi', name: 'Kimi Code', maker: 'Moonshot AI', login: 'kimi', then: '/login', via: 'ACP' },
] as const

export function AgentIcon({ id, className }: { id: string; className?: string }) {
  return <span className={cn('inline-block [&>svg]:size-full', className)} dangerouslySetInnerHTML={{ __html: AGENT_ICONS[id] ?? '' }} />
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
