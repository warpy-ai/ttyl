// The blog at /blog/: the index lists every post, newest first, and
// /blog/<slug>/ shows one. It uses the home page's nav and footer, and the
// docs' Markdown renderer.

import { ArrowLeft, Rss } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { Footer, Nav, REPO } from '@/components/chrome.tsx'
import { RailToc } from '@/components/rare/rail-toc.tsx'
import { Markdown } from '@/docs/markdown.tsx'
import { href, t, tn, tx } from '@/i18n.ts'
import { FIGURES } from './figures.tsx'
import { longDate, POSTS, postFor, type Post } from './posts.ts'

function Byline({ post }: { post: Post }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-faint">
      <time dateTime={post.date}>{longDate(post.date)}</time>
      {post.author && (
        <>
          <span aria-hidden>·</span>
          <span>{post.author}</span>
        </>
      )}
      <span aria-hidden>·</span>
      <span>{tn(post.minutes, '{n} min read', '{n} min read')}</span>
    </div>
  )
}

function Index() {
  return (
    <main className="mx-auto max-w-3xl px-5 pt-16 pb-24 sm:px-8 sm:pt-24">
      <div className="flex items-center gap-3 font-mono text-[12px] tracking-wide text-dim uppercase">
        <span>{t('(blog) notes from the crew')}</span>
        <a href="/blog/rss.xml" className="ml-auto flex items-center gap-1.5 normal-case hover:text-ink" title={t('Subscribe with RSS')}>
          <Rss size={13} aria-hidden /> RSS
        </a>
      </div>
      <h1 className="mt-5 font-display text-[44px] leading-[1.02] font-semibold tracking-[-0.04em] sm:text-[64px]">
        {t('Notes from')}{' '}
        <span className="font-serif font-normal tracking-[-0.03em] text-[var(--tint-1)] italic">{t('later.')}</span>
      </h1>
      <p className="mt-5 max-w-xl text-[18px] leading-[1.6] text-dim">{t('Why ttyl exists, how it works, what ships next, and what we change our minds about.')}</p>

      <ul className="mt-14 divide-y divide-line border-y border-line">
        {POSTS.map((p) => (
          <li key={p.slug}>
            <a href={p.href} className="group block py-8">
              <Byline post={p} />
              <h2 className="mt-3 font-display text-[26px] leading-tight font-semibold tracking-[-0.02em] text-ink transition-colors group-hover:text-[var(--tint-1)] sm:text-[30px]">
                {p.title}
              </h2>
              {p.description && <p className="mt-3 text-[16px] leading-[1.6] text-dim">{p.description}</p>}
              <span className="mt-4 inline-block font-mono text-[12.5px] text-faint group-hover:text-ink">{t('Read the post →')}</span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  )
}

function PostPage({ post }: { post: Post }) {
  const toc = useMemo(() => post.headings.filter((h) => h.depth === 2).map((h) => ({ id: h.id, label: h.text, depth: 0 })), [post])
  const others = POSTS.filter((p) => p !== post).slice(0, 2)
  return (
    <div className="mx-auto flex w-full max-w-[1120px] gap-12 px-5 sm:px-8">
      <main className="min-w-0 flex-1 pt-12 pb-24 sm:pt-20">
        <article className="mx-auto max-w-[700px]">
          <a href={href('/blog/')} className="inline-flex items-center gap-1.5 font-mono text-[12px] text-faint hover:text-ink">
            <ArrowLeft size={13} aria-hidden /> {t('All posts')}
          </a>
          <h1 className="mt-6 font-display text-[38px] leading-[1.05] font-semibold tracking-[-0.035em] text-ink sm:text-[52px]">{post.title}</h1>
          {post.description && <p className="mt-5 text-[19px] leading-[1.6] text-dim">{post.description}</p>}
          <div className="mt-6 border-b border-line pb-6">
            <Byline post={post} />
          </div>
          <div className="blog-body mt-8 text-[17px] leading-[1.75]">
            <Markdown tokens={post.tokens} ids={post.headings} figures={FIGURES} />
          </div>
          <div className="mt-14 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-6 font-mono text-[11.5px] text-faint">
            <a href={`${REPO}/blob/main/${post.source}`} className="hover:text-ink">
              {t('Edit this post on GitHub')}
            </a>
            <a href="/blog/rss.xml" className="flex items-center gap-1.5 hover:text-ink">
              <Rss size={12} aria-hidden /> {t('Subscribe with RSS')}
            </a>
          </div>
          {others.length > 0 && (
            <nav className="mt-12" aria-label={t('More posts')}>
              <div className="font-mono text-[12px] tracking-wide text-dim uppercase">{t('More posts')}</div>
              <ul className="mt-4 grid gap-3 sm:grid-cols-2">
                {others.map((p) => (
                  <li key={p.slug}>
                    <a href={p.href} className="block h-full rounded-xl border border-line px-4 py-3 transition-colors hover:border-edge hover:bg-fill/40">
                      <div className="font-mono text-[11.5px] text-faint">{longDate(p.date)}</div>
                      <div className="mt-1 text-[15px] text-ink">{p.title}</div>
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </article>
      </main>
      {toc.length > 2 && (
        <aside className="hidden w-[210px] shrink-0 xl:block">
          <div className="sticky top-24 max-h-[calc(100vh-7rem)] overflow-y-auto pt-24 pb-8">
            <RailToc key={post.slug} items={toc} className="text-[13px]" offset={110} />
          </div>
        </aside>
      )}
    </div>
  )
}

function NotFound() {
  return (
    <main className="mx-auto max-w-3xl px-5 py-28 sm:px-8">
      <h1 className="font-display text-[40px] font-semibold tracking-[-0.03em]">{t('No post here')}</h1>
      <p className="mt-4 text-dim">
        {tx('It may have moved. See {all}.', {
          all: (
            <a href={href('/blog/')} className="text-ink underline">
              {t('all posts')}
            </a>
          ),
        })}
      </p>
    </main>
  )
}

export function BlogApp() {
  const post = postFor(location.pathname)

  useEffect(() => {
    document.title = post ? t('{title} · ttyl blog', { title: post.title }) : post === null ? t('ttyl blog') : t('Not found · ttyl blog')
    if (post) document.querySelector('meta[name="description"]')?.setAttribute('content', post.description)
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', `https://www.ttyl.sh${post ? post.href : href('/blog/')}`)
    if (location.hash) requestAnimationFrame(() => document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView())
  }, [post])

  return (
    <div className="min-h-screen">
      <Nav base="/" />
      {post === null ? <Index /> : post ? <PostPage post={post} /> : <NotFound />}
      <Footer />
    </div>
  )
}
