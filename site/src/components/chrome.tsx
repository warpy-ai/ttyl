// The nav bar and footer shared by the home page and the blog.

import { Mark } from '@/components/brand.tsx'
import { href, locale, LOCALES, switchTo, t } from '@/i18n.ts'

export const REPO = 'https://github.com/warpy-ai/ttyl'
/** Where Download leads: the download page, which links on to the installation guide. */
export const DOWNLOAD = '/download/'

export function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.3 4.7 18.3 5 18.3 5c.7 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.1 0 4.7-2.8 5.7-5.5 6 .4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5z" />
    </svg>
  )
}

/** `base` is '/' on pages other than the home page, so the anchors lead back to it. */
export function Nav({ base = '' }: { base?: string }) {
  const home = base ? href(base) : ''
  const links = [
    [t('Agents'), `${home}#agents`],
    [t('Projects'), `${home}#projects`],
    ['iPhone', `${home}#iphone`],
    ['CLI', `${home}#cli`],
    [t('Docs'), href('/docs/')],
    [t('Blog'), href('/blog/')],
  ]
  return (
    <header className="site-top">
      <nav className="site-nav">
        <a className="site-brand" href={`${home}#top`} aria-label={t('ttyl home')}>
          <Mark size={26} />
          ttyl
        </a>
        <div className="site-links">
          {links.map(([l, h]) => (
            <a key={h} href={h}>
              {l}
            </a>
          ))}
        </div>
        <div className="site-end">
          <a className="btn-b sm gh" href={REPO}>
            GitHub
          </a>
          <a className="btn-a sm" href={href(DOWNLOAD)}>
            {t('Download')}
          </a>
          <LanguageSwitch />
        </div>
      </nav>
    </header>
  )
}

/** English or Português: opens this page in the other language and remembers the pick. */
export function LanguageSwitch({ className = '' }: { className?: string }) {
  return (
    <div className={`flex items-center rounded-full bg-fill p-0.5 font-mono text-[11.5px] ${className}`} role="group" aria-label={t('Language')}>
      {LOCALES.map((l) => (
        <button
          key={l.tag}
          type="button"
          lang={l.tag}
          title={l.name}
          aria-pressed={l.tag === locale}
          onClick={() => l.tag !== locale && switchTo(l.tag)}
          className={`cursor-pointer rounded-full px-2 py-1 transition-colors ${l.tag === locale ? 'bg-bg text-ink' : 'text-dim hover:text-ink'}`}
        >
          {l.short}
        </button>
      ))}
    </div>
  )
}

export function Footer() {
  return (
    <footer className="site-foot">
      <span className="site-brand">
        <Mark size={20} />
        ttyl
      </span>
      <p>
        {t('ttyl runs Claude Code, Codex, Gemini CLI and other coding agents, unmodified and signed in by you. It is not affiliated with Anthropic, OpenAI, Google or any other agent maker. Agent marks from LobeHub Icons (MIT).')}
      </p>
      <div className="site-links">
        <a href={REPO}>GitHub</a>
        <a href={href('/docs/')}>{t('Docs')}</a>
        <a href={href('/blog/')}>{t('Blog')}</a>
        <a href={href('/blog/claude-code-desktop-app/')}>{t('Claude Code desktop app')}</a>
        <a href={href('/blog/herdr-alternative/')}>{t('herdr alternative')}</a>
        <a href="https://rareui.com">{t('Components by Rare UI')}</a>
      </div>
    </footer>
  )
}
