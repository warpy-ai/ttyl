// The long tail in one grid of small features (the Themes tile re-themes the
// page), the questions people ask first, and Download once more.

import type { ReactNode } from 'react'
import { Mark } from '@/components/brand.tsx'
import { DOWNLOAD, REPO } from '@/components/chrome.tsx'
import { THEMES } from '@/lib/app-theme/theme.ts'
import { href, t, tx } from '@/i18n.ts'
import { ICONS, tint } from './kit.tsx'
import { pickTheme, useLook } from './look.ts'

const ICON: Record<string, ReactNode> = {
  voice: <path d="M7 2.5h4v8a2 2 0 0 1-4 0zM3.5 8.5a5.5 5.5 0 0 0 11 0M9 14v2" />,
  theme: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M9 2.5v13a6.5 6.5 0 0 0 0-13z" fill="currentColor" />
    </>
  ),
  clock: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M9 5.5V9l2.5 1.5" />
    </>
  ),
  person: (
    <>
      <circle cx="9" cy="6.5" r="3" />
      <path d="M3.5 15.5c.8-2.8 3-4.2 5.5-4.2s4.7 1.4 5.5 4.2" />
    </>
  ),
  plug: <path d="M6.5 2.5v3M11.5 2.5v3M4.5 5.5h9v2.5a4.5 4.5 0 0 1-9 0zM9 12.5v3" />,
  term: (
    <>
      <rect x="2" y="3" width="14" height="12" rx="2" />
      <path d="M5 7l2.5 2L5 11M9.5 11.5H13" />
    </>
  ),
  shield: (
    <>
      <path d="M9 2 3.5 4v4.5c0 3.4 2.3 5.9 5.5 7.5 3.2-1.6 5.5-4.1 5.5-7.5V4z" />
      <path d="M6.5 9l1.8 1.8L11.5 7.5" />
    </>
  ),
  code: <path d="M6.5 5 2.5 9l4 4M11.5 5l4 4-4 4" />,
}

/** Theme names as the app shows them. */
const THEME_NAME: Record<string, string> = {
  default: t('Warm ink'),
  cool: t('Cool'),
  ember: t('Ember'),
  moss: t('Moss'),
  plum: t('Plum'),
  graphite: t('Graphite'),
  rose: t('Rose'),
}

/** The app's themes in this scheme; picking one re-themes the page. */
function Swatches() {
  const look = useLook()
  return (
    <div className="swatches">
      {THEMES.map((th) => {
        const p = th[look.scheme]
        return (
          <button
            key={th.id}
            type="button"
            className={look.theme === th.id ? 'on' : ''}
            title={THEME_NAME[th.id] ?? th.name}
            aria-label={THEME_NAME[th.id] ?? th.name}
            aria-pressed={look.theme === th.id}
            style={{ background: p.bg }}
            onClick={() => pickTheme(th.id)}
          >
            <b style={{ background: p.fg }} />
            <i style={{ background: p.accent }} />
          </button>
        )
      })}
    </div>
  )
}

const FEATURES: [icon: string, title: string, text: ReactNode, extra?: ReactNode][] = [
  ['voice', t('Voice'), tx("Hold {key} and talk, or leave the mic open and say a mate's name. Speech is transcribed on your Mac.", { key: <code>⌃⌥Space</code> })],
  ['theme', t('Themes'), t('Seven themes, each made of three colours, in light and dark. Pick one here to see this page wear it.'), <Swatches />],
  ['clock', t('Routines'), t('A prompt on a schedule, sent to a mate by name, while the window is closed.')],
  ['person', t('Profiles'), t('Persona, memory, skills and connectors per profile, on your plan or on an API key.')],
  ['plug', t('Integrations'), t('Linear, Slack, Gmail, Google Drive and Jira. The tokens stay in your Keychain.')],
  ['term', t('Terminals'), t('Each session keeps its terminals in tabs beside the stream, and a mate can open one too.')],
  ['shield', t('Asks first'), tx('Mates ask before they send, delete, push or spend. Allowing takes {key}.', { key: <code>⌘⏎</code> })],
  ['code', t('Open source'), t("Apache 2.0. The spec, the designs and the mates' rules are in the repository.")],
]

export function Features() {
  return (
    <section className="sec" id="more" style={tint(6)}>
      <div className="feats">
        {FEATURES.map(([icon, title, text, extra]) => (
          <div key={icon} className="feat">
            <div className="note-ico">
              <svg className="ico" viewBox="0 0 18 18" strokeWidth="1.5" aria-hidden>
                {ICON[icon]}
              </svg>
            </div>
            <h3>{title}</h3>
            <p>{text}</p>
            {extra}
          </div>
        ))}
      </div>
    </section>
  )
}

const QUESTIONS: [string, string][] = [
  [
    t('What leaves my Mac?'),
    t('What each coding agent sends to its own provider to do the work, and anything you connect, like Slack. Speech is transcribed on your Mac. A paired iPhone reaches the Mac only over your own Tailscale network.'),
  ],
  [
    t('Will it do things without asking?'),
    t("Mates get on with reversible, local work: reading, drafting, running tests. They ask before anything that sends, deletes, pushes or spends, and allowing takes ⌘⏎, so finishing a sentence can't accept one."),
  ],
  [t('What does it cost?'), t("ttyl is free and open source under Apache 2.0. Agent usage is billed to your own plan or API key with each agent's maker.")],
  [t('Windows or Linux?'), t('Not for now. ttyl is a macOS app, and its daemon uses launchd and the Keychain.')],
]

export function Questions() {
  return (
    <section className="sec faq" id="faq" style={tint(8)}>
      <div className="head2" style={{ alignItems: 'start' }}>
        <p className="claim">{tx('{lead} The long answers live in the docs.', { lead: <b>{t('Questions people ask first.')}</b> })}</p>
        <div>
          {QUESTIONS.map(([q, a], i) => (
            <details key={q} open={i === 0}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}

export function Cta() {
  return (
    <section className="sec cta" id="download" style={tint(0)}>
      <Mark size={64} className="icon" />
      <h2>
        {t('Talk to you later.')}
        <br />
        <span>{t('Download ttyl and hand off your first task.')}</span>
      </h2>
      <div className="ctas">
        <a className="btn-b" href={REPO}>
          {t('View on GitHub')}
        </a>
        <a className="btn-a" href={href(DOWNLOAD)}>
          {ICONS.download}
          {t('Download for Mac')}
        </a>
      </div>
    </section>
  )
}
