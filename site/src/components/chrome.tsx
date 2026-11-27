// The nav bar and footer shared by the home page and other pages.

import { useEffect, useState } from 'react'
import { Mark, Wordmark } from '@/components/brand.tsx'

export const REPO = 'https://github.com/warpy-ai/clippy'

export function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.3 4.7 18.3 5 18.3 5c.7 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.1 0 4.7-2.8 5.7-5.5 6 .4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5z" />
    </svg>
  )
}


/** `base` is '/' on pages other than the home page, so the anchors lead back to it. */
export function Nav({ base = '' }: { base?: string }) {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8)
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  const links = [
    ['Mates', '#glance'],
    ['Agents', '#agents'],
    ['Talk', '#talk'],
    ['Voice', '#voice'],
    ['Safety', '#asks'],
    ['Gallery', '#gallery'],
    ['FAQ', '#faq'],
  ].map(([l, h]) => [l, `${base}${h}`])
  links.push(['Docs', '/docs/'])
  return (
    <header className="sticky top-0 z-50 px-3 pt-3">
      <div
        className={`mx-auto flex h-12 max-w-6xl items-center gap-6 rounded-2xl pr-2 pl-3 transition-all duration-300 ${scrolled ? 'glass glass-shadow' : ''}`}
      >
        <a href={`${base}#top`} className="flex items-center gap-2" aria-label="ttyl home">
          <Mark size={28} />
          <Wordmark dots={false} className="text-[21px]" />
        </a>
        <nav className="hidden flex-1 justify-center gap-1 font-mono text-[12.5px] text-dim md:flex">
          {links.map(([l, h]) => (
            <a key={h} href={h} className="rounded-full px-3 py-1.5 transition-colors hover:bg-fill hover:text-ink">
              {l}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          <a href={REPO} className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-[14px] text-dim hover:text-ink sm:flex">
            <GitHubIcon /> GitHub
          </a>
          <a href={`${base}#start`} className="rounded-full bg-cta px-4 py-2 text-[14px] font-medium text-cta-text transition-transform hover:-translate-y-px">
            Get ttyl
          </a>
        </div>
      </div>
    </header>
  )
}

/* Glass "stickers" floating over the hero: real moments from the app. */

export function Footer() {
  return (
    <footer className="overflow-hidden border-t border-line">
      <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 pt-12 text-[13px] text-dim sm:flex-row sm:items-start sm:justify-between sm:px-6">
        <div className="max-w-sm">
          <div className="flex items-center gap-2 text-ink">
            <Mark size={22} />
            <Wordmark dots={false} className="text-[18px]" />
          </div>
          <p className="mt-3 leading-5">
            ttyl runs Claude Code, Codex, Gemini CLI and other coding agents, unmodified and signed in by you. Not affiliated with Anthropic, OpenAI, Google or any agent maker; their marks belong to them.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-10 gap-y-2 font-mono text-[12.5px]">
          <a className="hover:text-ink" href={REPO}>GitHub</a>
          <a className="hover:text-ink" href="/docs/">Docs</a>
          <a className="hover:text-ink" href={`${REPO}/blob/main/docs/DESIGN.md`}>Design</a>
          <a className="hover:text-ink" href={`${REPO}/blob/main/docs/BEHAVIOR.md`}>Behaviour</a>
          <a className="hover:text-ink" href={`${REPO}/blob/main/LICENSE`}>Apache 2.0</a>
          <a className="hover:text-ink" href="https://rareui.com">Components by Rare UI</a>
        </div>
      </div>
      <div className="pointer-events-none mt-8 px-3 select-none sm:px-6" aria-hidden>
        <Wordmark className="text-[27vw] leading-[0.85] text-fill-strong min-[1400px]:text-[380px]" />
      </div>
    </footer>
  )
}
