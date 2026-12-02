// The blog's posts. Each post is a Markdown file in ./posts/<slug>.md with a
// front matter block:
//
//   ---
//   title: Why ttyl
//   description: One line for the index, search engines and link previews.
//   date: 2026-12-02
//   author: Lucas Oliveira
//   ---
//
// A translation lives at ./posts/<locale>/<slug>.md with the same keys; a post
// without one shows the English post. The newest post comes first.
// vite.config.ts reads the same files to write each post's own HTML (so link
// previews show the post) and /blog/rss.xml.

import type { Token } from 'marked'
import { headings, lex, type Heading } from '@/docs/markdown.tsx'
import { href, locale, stripLocale } from '@/i18n.ts'
import { frontMatter } from './front-matter.ts'

export type Post = {
  slug: string
  href: string
  title: string
  description: string
  date: string
  author: string
  tokens: Token[]
  headings: Heading[]
  minutes: number
  source: string
}

const files = import.meta.glob(['./posts/*.md', './posts/*/*.md'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const slugs = Object.keys(files)
  .map((f) => /^\.\/posts\/([^/]+)\.md$/.exec(f)?.[1])
  .filter((s): s is string => !!s)

export const POSTS: Post[] = slugs
  .map((slug) => {
    const own = locale === 'en' ? undefined : `posts/${locale}/${slug}.md`
    const file = own && files[`./${own}`] !== undefined ? own : `posts/${slug}.md`
    const { meta, body } = frontMatter(files[`./${file}`]!)
    const tokens = lex(body)
    return {
      slug,
      href: href(`/blog/${slug}/`),
      title: meta.title ?? slug,
      description: meta.description ?? '',
      date: meta.date ?? '',
      author: meta.author ?? '',
      tokens,
      headings: headings(tokens),
      minutes: Math.max(1, Math.round(body.split(/\s+/).length / 220)),
      source: `site/src/blog/${file}`,
    }
  })
  .sort((a, b) => b.date.localeCompare(a.date))

/** The post at a path, `null` for the index, `undefined` when there is none. */
export function postFor(path: string): Post | null | undefined {
  const slug = stripLocale(path).replace(/^\/blog\/?/, '').replace(/\/$/, '')
  if (!slug) return null
  return POSTS.find((p) => p.slug === slug)
}

/** `2026-12-02` as "December 2, 2026" (or "2 de dezembro de 2026"). */
export function longDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
}
