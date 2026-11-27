// Slash commands from the plugins every mate shares (docs/SPEC.md,
// "Plugins"): each plugin command and skill as /<plugin>:<name>, handed to
// the addressed mates as typed, plus /plugin to add, remove and list them.

import type { Bridge } from './bridge.ts'
import { commandsChanged, passthrough, registerSource, type ArgSuggestion, type SlashCommand } from './commands.ts'
import { parsePluginArgs, pluginCommands, pluginSummary } from './plugins.ts'
import type { PluginView } from './types.ts'
import { t } from './i18n/index.ts'

let plugins: PluginView[] = []

function set(list: PluginView[]) {
  plugins = list
  commandsChanged()
}

/** The /plugin command, against the given list of installed plugins. */
export function pluginCommand(list: () => PluginView[]): SlashCommand {
  return {
    name: 'plugin',
    description: t('Add, remove or list plugins every mate can use'),
    usage: 'add <folder|zip|git url> [plugin] | remove <name> | list',
    source: 'plugins',
    complete(args) {
      const [verb = ''] = args.split(/\s+/, 1)
      if (!args.includes(' ')) {
        const out: ArgSuggestion[] = [
          { value: 'add ', label: 'add', hint: t('a folder, .zip, git URL or owner/repo') },
          ...list().map((p) => ({ value: `remove ${p.name}`, label: `remove ${p.name}`, hint: t('for every mate') })),
          { value: 'list', label: 'list', hint: `${list().length} added` },
        ]
        return out.filter((o) => o.value.startsWith(verb.toLowerCase()))
      }
      if (verb === 'remove' || verb === 'rm') {
        const typed = args.slice(verb.length).trim()
        return list()
          .filter((p) => p.name.startsWith(typed))
          .map((p) => ({ value: `remove ${p.name}`, label: p.name, hint: pluginSummary(p) }))
      }
      return []
    },
    async run(args, ctx) {
      const a = parsePluginArgs(args)
      try {
        if (a.action === 'error') return { error: a.error }
        if (a.action === 'list') {
          const all = await ctx.bridge.api<PluginView[]>('GET', '/v1/plugins')
          if (!all.length) return { note: t('No plugins yet. Add one with /plugin add <folder, .zip, git URL or owner/repo>.') }
          return { note: all.map((p) => `${p.name}: ${pluginSummary(p)}`).join(' · ') }
        }
        if (a.action === 'add') {
          const p = await ctx.bridge.api<PluginView>('POST', '/v1/plugins', {
            source: a.source,
            ...(a.plugin ? { plugin: a.plugin } : {}),
          })
          set([...plugins.filter((x) => x.name !== p.name), p])
          const first = p.commands[0]
          return {
            note: [
              t('Added {name} for every mate ({summary}).', { name: p.name, summary: pluginSummary(p) }),
              ...(first ? [t('Try /{command}.', { command: first.name })] : []),
              ...(p.hooks ? [t('It has hooks, which run commands on your Mac.')] : []),
            ].join(' '),
          }
        }
        await ctx.bridge.api('DELETE', `/v1/plugins/${encodeURIComponent(a.name)}`)
        set(plugins.filter((x) => x.name !== a.name))
        return { note: t('Removed {name} from every mate.', { name: a.name }) }
      } catch (e) {
        return { error: String((e as Error).message ?? e) }
      }
    },
  }
}

const plugin = pluginCommand(() => plugins)

registerSource('plugins', () => [
  plugin,
  ...pluginCommands(plugins).map((c) =>
    passthrough(c.name, c.description || (c.kind === 'skill' ? `${c.plugin} skill` : `${c.plugin} command`), 'plugins'),
  ),
])

/** Loads the plugin list and keeps it current. Call once per window. */
export function watchPlugins(bridge: Bridge): () => void {
  bridge.api<PluginView[]>('GET', '/v1/plugins').then(set, () => {})
  return bridge.onEvent((ev) => {
    if (ev && ev.type === 'plugins') set(ev.plugins)
  })
}
