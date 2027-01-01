// The docs' pages, in sidebar order. Each page is a Markdown file in
// ./content/<slug>.md with a small front matter block:
//
//   ---
//   title: Inbox
//   description: One line for search results and the page's meta description.
//   ---
//
// Add a page by writing the file and listing its slug in GROUPS below.
// A translation lives at ./content/<locale>/<slug>.md with the same
// front matter keys; a page without one shows the English page.

import type { Token } from 'marked'
import { headings, lex, type Heading } from './markdown.tsx'
import { href, locale, stripLocale, t } from '@/i18n.ts'

export const GROUPS: { label: string; slugs: string[] }[] = [
  { label: t('Get started'), slugs: ['introduction', 'installation', 'quick-start'] },
  {
    label: t('Using ttyl'),
    slugs: ['desktop', 'talking-to-mates', 'input-bar', 'inbox', 'answering-asks', 'boxes-and-tiling', 'studio', 'focus-mode', 'helpers', 'voice'],
  },
  { label: t('Workspaces'), slugs: ['workspaces', 'github'] },
  {
    label: t('Customize'),
    slugs: ['keyboard-shortcuts', 'commands', 'models-and-agents', 'profiles', 'routines', 'plugins', 'integrations', 'notifications', 'settings'],
  },
  { label: t('Coding team'), slugs: ['coding-team'] },
  { label: t('Connect'), slugs: ['phone', 'hosts', 'headless', 'mcp-server', 'cli', 'neovim'] },
  { label: t('Reference'), slugs: ['how-it-works', 'privacy-and-safety', 'releases', 'troubleshooting'] },
]

export type DocPage = {
  slug: string
  href: string
  title: string
  description: string
  group: string
  tokens: Token[]
  headings: Heading[]
  source: string
}

const files = import.meta.glob(['./content/*.md', './content/*/*.md'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

function frontMatter(src: string) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src)
  const meta: Record<string, string> = {}
  if (!m) return { meta, body: src }
  for (const line of m[1]!.split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return { meta, body: src.slice(m[0].length) }
}

export const PAGES: DocPage[] = GROUPS.flatMap((g) =>
  g.slugs.map((slug) => {
    const own = locale === 'en' ? undefined : `content/${locale}/${slug}.md`
    const file = own && files[`./${own}`] !== undefined ? own : `content/${slug}.md`
    const src = files[`./${file}`]
    if (src === undefined) throw new Error(`docs: no content/${slug}.md`)
    const { meta, body } = frontMatter(src)
    const tokens = lex(body)
    return {
      slug,
      href: href(`/docs/${slug}/`),
      title: meta.title ?? slug,
      description: meta.description ?? '',
      group: g.label,
      tokens,
      headings: headings(tokens),
      source: `site/src/docs/${file}`,
    }
  }),
)

export function pageFor(path: string): DocPage | undefined {
  const slug = stripLocale(path).replace(/^\/docs\/?/, '').replace(/\/$/, '')
  if (!slug) return PAGES[0]
  return PAGES.find((p) => p.slug === slug)
}
