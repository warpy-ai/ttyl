// The frame every guide page shares: nav, a two-tone headline, tabs between
// the guide pages, Rare UI's rail TOC beside the sections, and the footer.

import type { ReactNode } from 'react'
import { Kbd } from '@/components/desk.tsx'
import { Footer, Nav } from '@/components/chrome.tsx'
import { RailToc } from '@/components/rare/rail-toc.tsx'

export type Row = { keys: ReactNode; what: ReactNode }
export type Shot = { src: string; alt: string; caption?: ReactNode; wide?: boolean }
export type Section = {
  id: string
  title: string
  lede: ReactNode
  rows?: Row[]
  points?: ReactNode[]
  shot?: Shot
}
export type Page = {
  slug: string
  href: string
  tab: string
  eyebrow: string
  title: ReactNode
  accent: ReactNode
  intro: ReactNode
  sections: Section[]
}

export function Keys({ k }: { k: string[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {k.map((x, i) =>
        x === '/' ? (
          <span key={i} className="px-0.5 text-faint">
            or
          </span>
        ) : (
          <Kbd key={i}>{x}</Kbd>
        ),
      )}
    </span>
  )
}

/** A mouse gesture in the keys column. */
export function Act({ children }: { children: ReactNode }) {
  return <span className="text-[13px] text-ink">{children}</span>
}

function Figure({ shot }: { shot: Shot }) {
  return (
    <figure className="mt-6">
      <div className="glass-shadow overflow-hidden rounded-2xl border border-line bg-[#0c0c10]">
        <img src={shot.src} alt={shot.alt} loading="lazy" decoding="async" className="block h-auto w-full" />
      </div>
      {shot.caption && <figcaption className="mt-2.5 font-mono text-[12px] leading-5 text-faint">{shot.caption}</figcaption>}
    </figure>
  )
}

export function GuideShell({ page, pages }: { page: Page; pages: Page[] }) {
  return (
    <div className="min-h-screen overflow-x-clip">
      <Nav base="/" />
      <main className="mx-auto w-full max-w-6xl px-4 pt-14 pb-20 sm:px-6 md:pt-20">
        <div className="font-mono text-[12px] tracking-wide text-dim uppercase">(guide) {page.eyebrow}</div>
        <h1 className="font-display mt-5 text-[48px] leading-[0.92] font-bold tracking-[-0.05em] text-balance sm:text-[80px]">
          {page.title}
          <br />
          <span className="font-serif font-normal tracking-[-0.03em] text-[var(--tint-1)] italic">{page.accent}</span>
        </h1>
        <p className="mt-6 max-w-xl text-[17px] leading-7 text-dim">{page.intro}</p>

        <nav className="mt-8 flex flex-wrap gap-2 font-mono text-[12.5px]" aria-label="Guides">
          {pages.map((p) => (
            <a
              key={p.slug}
              href={p.href}
              aria-current={p.slug === page.slug ? 'page' : undefined}
              className={`rounded-full px-3.5 py-1.5 transition-colors ${
                p.slug === page.slug ? 'bg-cta text-cta-text' : 'glass text-dim hover:text-ink'
              }`}
            >
              {p.tab}
            </a>
          ))}
        </nav>

        <div className="mt-14 lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
          {/* Rare UI's rail TOC: follows the reader down the sections. */}
          <aside className="hidden lg:block">
            <RailToc className="sticky top-24 text-[13.5px]" items={page.sections.map((s) => ({ id: s.id, label: s.title }))} />
          </aside>
          <div className="grid gap-14">
            {page.sections.map((s) => (
              <section key={s.id} id={s.id} className="scroll-mt-20 border-t border-line pt-6">
                <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)] md:gap-10">
                  <div>
                    <h2 className="font-display text-[28px] leading-tight font-semibold tracking-[-0.03em]">{s.title}</h2>
                    <p className="mt-2 text-[15px] leading-6 text-dim">{s.lede}</p>
                  </div>
                  <div className="min-w-0">
                    {s.rows && (
                      <dl className="glass glass-shadow divide-y divide-[var(--line)] rounded-2xl">
                        {s.rows.map((r, i) => (
                          <div key={i} className="grid gap-1.5 px-5 py-3.5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:gap-5">
                            <dt className="min-w-0 break-words">{r.keys}</dt>
                            <dd className="text-[14px] leading-6 text-dim">{r.what}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {s.points && (
                      <ul className={`grid gap-2.5 text-[15px] leading-6 text-dim ${s.rows ? 'mt-6' : ''}`}>
                        {s.points.map((x, i) => (
                          <li key={i} className="flex gap-3">
                            <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tint-1)]" aria-hidden />
                            <span>{x}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {s.shot && !s.shot.wide && <Figure shot={s.shot} />}
                  </div>
                </div>
                {s.shot?.wide && <Figure shot={s.shot} />}
              </section>
            ))}
          </div>
        </div>
      </main>
      <Footer />
    </div>
  )
}
