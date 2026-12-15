// Skills (docs/SPEC.md, "Skills"): the bits the Skills tab and the demo
// daemon share. A skill is a SKILL.md folder ttyld copies into the profiles
// picked; a plugin brings several skills and commands for every mate.

import type { PluginView, SkillListing, SkillPreview, SkillView } from './types.ts'
import { t, tn } from './i18n/index.ts'

/** Plugins ttyl ships in its own repo's marketplace; Settings → Skills → From ttyl offers them next to the starter skills (#781). */
export const SHIPPED_PLUGINS = [
  {
    name: 'huddle',
    source: 'warpy-ai/ttyl',
    // The one-line description from plugins/huddle/.claude-plugin/plugin.json (a test keeps them equal).
    description:
      'Team workflows for ttyl mates: route a task to a playbook, split it across subagents, helpers and other mates in parallel, hand work along pm -> eng -> review, and verify before anyone calls it done.',
  },
] as const

/** Whether what was typed is somewhere to fetch from rather than a search. */
export function looksLikeSource(text: string): boolean {
  const s = text.trim()
  if (!s || /\s/.test(s)) return false
  return (
    s.startsWith('/') ||
    s.startsWith('~/') ||
    s.startsWith('https://') ||
    s.startsWith('git@') ||
    s.startsWith('github.com/') ||
    /\.zip$/i.test(s) ||
    /^[\w.-]+\/[\w.-]+$/.test(s)
  )
}

const hit = (q: string, ...texts: (string | null | undefined)[]) =>
  !q || texts.some((t) => (t ?? '').toLowerCase().includes(q))

/** Starter skills matching a search, in the catalog's order. */
export function searchListings(list: SkillListing[], query: string): SkillListing[] {
  const q = query.trim().toLowerCase()
  return list.filter((l) => hit(q, l.name, l.description))
}

/** Shipped plugins matching a search. */
export function searchShipped(query: string) {
  const q = query.trim().toLowerCase()
  return SHIPPED_PLUGINS.filter((p) => hit(q, p.name, p.description))
}

/** Added skills and plugins matching a search. */
export function searchAdded(skills: SkillView[], plugins: PluginView[], query: string) {
  const q = query.trim().toLowerCase()
  return {
    skills: skills.filter((s) => hit(q, s.name, s.description)),
    plugins: plugins.filter((p) => hit(q, p.name, p.description, ...p.commands.map((c) => c.name))),
  }
}

/** "Plugin · 58 skills, 2 commands". */
export function pluginLine(p: PluginView): string {
  const skills = p.commands.filter((c) => c.kind === 'skill').length
  const commands = p.commands.length - skills
  const parts = [
    skills && tn(skills, '{n} skill', '{n} skills'),
    commands && tn(commands, '{n} command', '{n} commands'),
  ].filter(Boolean)
  return parts.length ? `${t('Plugin')} · ${parts.join(', ')}` : t('Plugin')
}

/** Where a skill came from, in words. */
export function sourceText(source: string): string {
  if (source.startsWith('ttyl:')) return t('From ttyl')
  const gh = source.match(/^(?:https:\/\/)?github\.com\/([^/]+\/[^/]+)/)
  if (gh) return t('From {source}', { source: gh[1]!.replace(/\.git$/, '') })
  if (/^[\w.-]+\/[\w.-]+$/.test(source)) return t('From {source}', { source })
  return t('From {source}', { source: source.split('/').filter(Boolean).pop() ?? source })
}

// ---- demo daemon -----------------------------------------------------------

const STARTERS: Omit<SkillListing, 'added'>[] = [
  { id: 'change-review', name: 'change-review', category: 'coding', description: 'Find the bugs in a diff before it merges. Use when asked to review a pull request, a branch or uncommitted changes.' },
  { id: 'release-notes', name: 'release-notes', category: 'coding', description: 'Write release notes from merged work since the last release.' },
  { id: 'standup', name: 'standup', category: 'work', description: 'Write a short standup from recent work.' },
  { id: 'plain-edit', name: 'plain-edit', category: 'writing', description: 'Make a draft read like a person wrote it.' },
]

/** What the demo finds at a source: a few known shapes, else one skill named after it. */
function demoPreview(source: string, plugin: (s: string) => PluginView): SkillPreview {
  const s = source.trim()
  const id = s.startsWith('ttyl:') ? s.slice(5) : null
  if (id) {
    const l = STARTERS.find((x) => x.id === id)
    if (!l) throw new Error(`ttyl has no skill \`${s}\``)
    return { kind: 'skills', skills: [{ name: l.name, description: l.description }] }
  }
  if (/plugin|huddle|\.zip$/i.test(s)) return { kind: 'plugin', plugin: plugin(s), skills: [] }
  if (/anthropics\/skills\/?$/.test(s))
    return {
      kind: 'skills',
      skills: [
        { name: 'frontend-design', description: 'Build distinctive, production-grade web interfaces.' },
        { name: 'pdf', description: 'Read, fill and merge PDF files.' },
        { name: 'docx', description: 'Create and edit Word documents.' },
        { name: 'webapp-testing', description: 'Test local web apps with a browser.' },
      ],
    }
  const name = (s.split('/').filter(Boolean).pop() ?? 'skill').toLowerCase().replace(/[^a-z0-9._-]/g, '-')
  return { kind: 'skills', skills: [{ name, description: 'A skill from your link.' }] }
}

/** The demo daemon's `/v1/skills`. */
export function createDemoSkills(emit: (skills: SkillView[]) => void, plugin: (s: string) => PluginView) {
  const list: SkillView[] = [
    { name: 'change-review', description: STARTERS[0]!.description, source: 'ttyl:change-review', profiles: null, installed_at: Date.now() - 86_400_000 },
    { name: 'deploy-check', description: 'Check a Vercel preview before it ships.', source: 'https://github.com/acme/skills/tree/main/deploy-check', profiles: ['code'], installed_at: Date.now() - 7_200_000 },
  ]
  const changed = () => emit(list.map((s) => ({ ...s })))
  return (method: string, rid: string | undefined, sub: string | undefined, body: unknown): unknown => {
    if (method === 'GET' && rid === 'catalog') return STARTERS.map((l) => ({ ...l, added: list.some((s) => s.source === `ttyl:${l.id}`) }))
    if (method === 'GET' && !rid) return list.map((s) => ({ ...s }))
    if (method === 'POST' && rid === 'preview') return demoPreview((body as { source?: string })?.source ?? '', plugin)
    if (method === 'POST' && !rid) {
      const b = (body ?? {}) as { source?: string; skills?: string[]; profiles?: string[] | null }
      const found = demoPreview(b.source ?? '', plugin)
      if (found.kind !== 'skills') throw new Error('that is a plugin; add it as one')
      const pick = b.skills?.length ? found.skills.filter((f) => b.skills!.includes(f.name)) : found.skills
      const added = pick.map((f): SkillView => {
        const old = list.find((s) => s.name === f.name)
        return { name: f.name, description: f.description, source: b.source!.trim(), profiles: b.profiles === undefined ? (old?.profiles ?? null) : b.profiles, installed_at: Date.now() }
      })
      for (const a of added) {
        const i = list.findIndex((s) => s.name === a.name)
        if (i >= 0) list.splice(i, 1, a)
        else list.push(a)
      }
      changed()
      return added
    }
    const i = list.findIndex((s) => s.name === rid)
    if (i < 0) throw new Error(`no skill named \`${rid}\``)
    if (method === 'PUT' && sub === 'profiles') {
      const p = (body as { profiles?: string[] | null })?.profiles ?? null
      if (p && !p.length) throw new Error('pick at least one profile, or every profile')
      list[i] = { ...list[i]!, profiles: p }
      changed()
      return { ...list[i]! }
    }
    if (method === 'DELETE') {
      list.splice(i, 1)
      changed()
      return null
    }
    throw new Error('not found')
  }
}
