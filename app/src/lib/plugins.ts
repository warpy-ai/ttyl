// Plugins every mate shares (docs/SPEC.md, "Plugins"): the bits the
// Plugins tab, the /plugin command and the demo daemon have in common.

import type { PluginCommand, PluginView } from './types.ts'
import { t, tn } from './i18n/index.ts'

/** Every command and skill of the plugins switched on, sorted by name, for the slash menu. */
export function pluginCommands(plugins: PluginView[]): (PluginCommand & { plugin: string })[] {
  return plugins
    .filter((p) => p.enabled !== false)
    .flatMap((p) => p.commands.map((c) => ({ ...c, plugin: p.name })))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export type PluginAction =
  | { action: 'list' }
  | { action: 'add'; source: string; plugin?: string }
  | { action: 'remove'; name: string }
  | { action: 'error'; error: string }

/** `/plugin` arguments: `add <source> [plugin]`, `remove <name>`, or nothing. */
export function parsePluginArgs(args: string): PluginAction {
  const words = args.trim().split(/\s+/).filter(Boolean)
  const [verb, ...rest] = words
  if (!verb || verb === 'list' || verb === 'ls') return { action: 'list' }
  if (verb === 'add' || verb === 'install') {
    const [source, plugin] = rest
    if (!source) return { action: 'error', error: t('Say where it is: /plugin add <folder, .zip, git URL or owner/repo>') }
    return plugin ? { action: 'add', source, plugin } : { action: 'add', source }
  }
  if (verb === 'remove' || verb === 'rm' || verb === 'uninstall') {
    const [name] = rest
    if (!name) return { action: 'error', error: t('Say which one: /plugin remove <name>') }
    return { action: 'remove', name }
  }
  return { action: 'error', error: t('/plugin {verb}: use add, remove or list', { verb }) }
}

/** "3 commands, 2 skills, 1 agent" for a plugin's row. */
export function pluginSummary(p: PluginView): string {
  const commands = p.commands.filter((c) => c.kind === 'command').length
  const skills = p.commands.length - commands
  return (
    [
      commands ? tn(commands, '{n} command', '{n} commands') : null,
      skills ? tn(skills, '{n} skill', '{n} skills') : null,
      p.agents.length ? tn(p.agents.length, '{n} agent', '{n} agents') : null,
      p.mcp_servers.length ? tn(p.mcp_servers.length, '{n} MCP server', '{n} MCP servers') : null,
      p.hooks ? t('hooks') : null,
    ]
      .filter(Boolean)
      .join(', ') || t('nothing to call yet')
  )
}

const PSTACK: PluginView = {
  name: 'pstack',
  version: '0.15.48',
  description: 'If you want to go fast, go deep first. Rigorous agent workflows you can parallelize with confidence.',
  source: '~/Downloads/pstack-claude-0.15.48.zip',
  path: '~/Library/Application Support/ttyl/plugins/pstack',
  installed_at: Date.now() - 3_600_000,
  commands: [
    { name: 'pstack:poteto-mode', description: 'Go deep first: understand, design, build, verify', kind: 'skill' },
    { name: 'pstack:recall', description: 'Pull what was learned before into this task', kind: 'skill' },
    { name: 'pstack:reflect', description: 'Write down what this task taught you', kind: 'skill' },
    { name: 'pstack:unslop', description: 'Strip filler and slop from prose and code comments', kind: 'skill' },
  ],
  agents: ['comment-sicko', 'poteto-agent'],
  mcp_servers: [],
  hooks: false,
}

/** The plugin the demo daemon finds at a source. */
export function demoPluginView(s: string, plugin?: string): PluginView {
  if (/pstack/i.test(s)) return { ...PSTACK, source: s, installed_at: Date.now() }
  const base = (plugin ?? s.split('/').filter(Boolean).pop() ?? 'plugin')
    .replace(/\.(zip|git)$/, '')
    .replace(/-claude.*$/, '')
    .toLowerCase()
  return {
    name: base,
    version: '1.0.0',
    description: null,
    source: s,
    path: `~/Library/Application Support/ttyl/plugins/${base}`,
    installed_at: Date.now(),
    commands: [{ name: `${base}:hello`, description: 'Says hello', kind: 'command' }],
    agents: [],
    mcp_servers: [],
    hooks: false,
  }
}

/** The demo daemon's `/v1/plugins`. */
export function createDemoPlugins(emit: (plugins: PluginView[]) => void) {
  const list: PluginView[] = [PSTACK]
  return (method: string, name: string | undefined, body: unknown): unknown => {
    if (method === 'GET') return [...list]
    if (method === 'DELETE' && name) {
      const i = list.findIndex((p) => p.name === name)
      if (i < 0) throw new Error(`no plugin named \`${name}\``)
      list.splice(i, 1)
      emit([...list])
      return null
    }
    if (method === 'PATCH' && name) {
      const i = list.findIndex((p) => p.name === name)
      if (i < 0) throw new Error(`no plugin named \`${name}\``)
      const { enabled } = (body ?? {}) as { enabled?: boolean }
      if (typeof enabled !== 'boolean') throw new Error('say whether it is enabled')
      list[i] = { ...list[i]!, enabled }
      emit([...list])
      return list[i]
    }
    if (method === 'POST') {
      const { source, plugin } = (body ?? {}) as { source?: string; plugin?: string }
      const s = (source ?? '').trim()
      if (!s) throw new Error('say where the plugin is')
      const base = demoPluginView(s, plugin).name
      const i = list.findIndex((p) => p.name === base)
      // An update keeps the owner's switch.
      const view = { ...demoPluginView(s, plugin), ...(list[i]?.enabled === false ? { enabled: false } : {}) }
      if (i >= 0) list.splice(i, 1, view)
      else list.push(view)
      emit([...list])
      return view
    }
    throw new Error('not found')
  }
}
