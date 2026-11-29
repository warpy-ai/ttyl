import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import { CodeBlock } from '@/components/rare/code-block.tsx'
import { Faq, type FaqItem } from '@/components/rare/faq.tsx'
import { ScrollProgress } from '@/components/rare/scroll-progress.tsx'
import { LiveDesktop } from '@/components/LiveDesktop.tsx'
import { Mark, Wordmark } from '@/components/brand.tsx'
import { Footer, GitHubIcon, Nav, REPO } from '@/components/chrome.tsx'
import { CREW, DockIcon, Kbd } from '@/components/desk.tsx'
import { Addressing, Anywhere, Approval, Architecture, Routines, Section, Spice, StatusKit, Voice } from '@/components/sections.tsx'
import { Glyph, tintVar } from '@/lib/glyphs.tsx'
import { AgentGrid, AgentRow } from '@/components/agents.tsx'
import { t, tx } from '@/i18n.ts'

const EASE = [0.2, 0.8, 0.2, 1] as const

function Sticker({ children, className, delay = 0, rotate = 0 }: { children: ReactNode; className?: string; delay?: number; rotate?: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16, rotate: 0 }}
      animate={{ opacity: 1, y: 0, rotate }}
      transition={{ duration: 0.7, delay, ease: EASE }}
      className={`absolute ${className ?? ''}`}
    >
      <div className="drift" style={{ animationDelay: `${delay * 2}s` }}>
        {children}
      </div>
    </motion.div>
  )
}

function Hero() {
  return (
    <section id="top" className="px-3 pt-3">
      <div className="hero-canvas grain relative mx-auto flex  max-w-[1400px] flex-col overflow-hidden rounded-[28px] shadow-[inset_0_0_0_1px_var(--edge)]">
        {/* meta row */}
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 px-5 pt-5 font-mono text-[11.5px] tracking-wide text-dim uppercase sm:px-8 sm:pt-7">
          <span>{t('(ttyl) talk to you later')}</span>
          <span className="hidden sm:inline">{t('a desktop crew for macOS')}</span>
          <span>{t('open source · apache 2.0')}</span>
        </div>

        <div className="relative z-10 grid flex-1 items-center gap-10 px-5 pt-12 pb-6 sm:px-8 md:grid-cols-[1.15fr_1fr] md:pt-6">
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE }}>
            <h1 className="font-display text-[56px] leading-[0.9] font-bold tracking-[-0.045em] text-balance sm:text-[88px] lg:text-[108px]">
              {t('Hand it off.')}
              <br />
              {t('Hear back')}{' '}
              <span className="font-serif font-normal tracking-[-0.03em] text-[var(--tint-1)] italic">{t('later.')}</span>
            </h1>
            <p className="mt-7 max-w-[34rem] text-[18px] leading-7 text-pretty text-dim">
              {tx(
                'ttyl keeps a crew of {mates} in one window on your Mac, side by side above one input bar. Each one is a real coding agent: Claude Code, Codex, Gemini CLI, Cursor, OpenCode and more, on your own subscriptions. Give it a job, tuck it away, get on with your day. It pings you when it needs you.',
                { mates: <span className="text-ink">{t('mates')}</span> },
              )}
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <a href="#start" className="rounded-full bg-cta px-6 py-3 text-[15px] font-medium text-cta-text transition-transform hover:-translate-y-px">
                {t('Get ttyl for Mac')}
              </a>
              <a href="#demo" className="glass rounded-full px-5 py-3 text-[15px] text-ink transition-transform hover:-translate-y-px">
                {t('Watch it work ↓')}
              </a>
            </div>
            <div className="mt-8">
              <div className="mb-3 font-mono text-[11.5px] tracking-wide text-dim uppercase">{t('runs the agents you already pay for')}</div>
              <AgentRow size="sm" />
            </div>
          </motion.div>

          {/* sticker cluster */}
          <div className="relative hidden h-[420px] md:block" aria-hidden>
            <Sticker className="top-2 left-4" delay={0.15} rotate={-2}>
              <div className="glass glass-shadow grid grid-cols-3 gap-2 rounded-2xl p-3">
                {CREW.map((c, i) => (
                  <DockIcon key={c.slot} clippy={c} number={i + 1} />
                ))}
              </div>
            </Sticker>
            <Sticker className="top-6 right-0 w-[260px]" delay={0.3} rotate={2.5}>
              <div className="glass glass-shadow rounded-2xl p-4 text-[13.5px] leading-5">
                <div className="flex items-center gap-2 text-[12.5px] text-dim">
                  <Glyph slot={1} size={15} /> <span className="font-mono text-ink">#2 code</span> · {t('running')}
                </div>
                <p className="mt-2">{t('All 212 tests pass. The flaky one behaved itself for once.')}</p>
              </div>
            </Sticker>
            <Sticker className="top-[190px] left-0 w-[300px]" delay={0.45} rotate={-1.5}>
              <div className="glass glass-shadow rounded-2xl p-4 text-[13.5px] leading-5" style={{ boxShadow: 'inset 0 0 0 1.5px var(--ask), var(--shadow)' }}>
                <div className="flex items-center gap-2">
                  <span className="grid size-4 place-items-center rounded-full bg-ask text-[10px] font-bold text-black">?</span>
                  <span className="font-medium">{t('inbox wants to push')}</span>
                </div>
                <div className="mt-2 font-mono text-[12px] text-dim">git push origin feat/receipts</div>
                <div className="mt-3 flex gap-2">
                  <span className="rounded-lg bg-fill px-3 py-1 text-[12.5px]">{t('Deny')}</span>
                  <span className="rounded-lg bg-cta px-3 py-1 text-[12.5px] text-cta-text">
                    {t('Allow')} <span className="opacity-60">⌘⏎</span>
                  </span>
                </div>
              </div>
            </Sticker>
            <Sticker className="right-6 bottom-6" delay={0.6} rotate={3}>
              <div className="glass glass-shadow flex items-center gap-2 rounded-full py-2 pr-4 pl-2 text-[14px]">
                <span className="rounded-full px-2 py-0.5 font-mono text-[12px]" style={{ background: `color-mix(in srgb, ${tintVar(0)} 22%, transparent)`, color: tintVar(0) }}>
                  @all
                </span>
                {t('wrap up, going for lunch')}
                <span className="caret ml-0.5 inline-block h-4 w-px bg-[var(--text)]" />
              </div>
            </Sticker>
          </div>
        </div>

        {/* giant wordmark, cropped by the card */}
        <div className="pointer-events-none relative z-0 px-4 pb-[2vw] select-none sm:px-7 min-[1400px]:pb-7" aria-hidden>
          <Wordmark typing className="text-[27vw] leading-[0.82] text-ink min-[1400px]:text-[380px]" />
          <div className="absolute right-5 bottom-5 hidden text-right font-mono text-[11.5px] leading-5 tracking-wide text-dim uppercase sm:right-8 sm:bottom-7 md:block">
            ttyl.sh
            <br />
            {t('scroll to meet the crew ↓')}
          </div>
        </div>
      </div>
    </section>
  )
}

const TICKER = [
  ['@research', t("what's new in Tauri?")],
  ['⌘2', t('run the tests again')],
  ['@all', t('how is everyone doing?')],
  ['inbox,', t('draft a reply to Sam')],
  ['@deploy', t('ship it when CI is green')],
  ['@notes', t('tidy up yesterday')],
]

function Ticker() {
  const row = TICKER.map(([to, what], i) => (
    <span key={i} className="flex items-center gap-5 pr-5">
      <span className="font-mono text-[var(--tint-1)]" style={{ color: tintVar(i) }}>
        {to}
      </span>
      <span>{what}</span>
      <span className="text-faint">✳</span>
    </span>
  ))
  return (
    <div className="marquee-wrap overflow-hidden border-y border-line py-5" aria-hidden>
      <div className="marquee font-display flex text-[28px] font-medium tracking-[-0.03em] whitespace-nowrap sm:text-[40px]">
        {row}
        {row}
      </div>
    </div>
  )
}

function Manifesto() {
  const Icon = ({ i }: { i: number }) => (
    <span className="glass mx-1 inline-grid size-[0.95em] translate-y-[0.12em] place-items-center rounded-[0.25em] align-baseline">
      <Glyph slot={i} size={22} className="size-[0.6em]" />
    </span>
  )
  return (
    <section className="mx-auto max-w-6xl px-4 py-24 sm:px-6 md:py-36">
      <div className="mb-8 font-mono text-[12px] tracking-wide text-dim uppercase">{t('(what’s a mate)')}</div>
      <p className="font-display text-[32px] leading-[1.1] font-semibold tracking-[-0.035em] text-faint sm:text-[52px] md:text-[64px]">
        {tx(
          'Every conversation is a {mate}{i1}. A real coding agent, Claude Code or Codex or Gemini, on {your} machine, with a name, a number and a status you can read from across the room. Talk to {one}{i5}, {some} or {all} of them{i2}. They {later}',
          {
            mate: <span className="text-ink">{t('mate')}</span>,
            i1: <Icon i={1} />,
            your: <span className="text-ink">{t('your')}</span>,
            one: <span className="text-ink">{t('one')}</span>,
            i5: <Icon i={5} />,
            some: <span className="text-ink">{t('some')}</span>,
            all: <span className="text-ink">{t('all')}</span>,
            i2: <Icon i={2} />,
            later: <span className="font-serif font-normal tracking-[-0.02em] text-ink italic">{t('talk to you later.')}</span>,
          },
        )}
      </p>
    </section>
  )
}

function Demo() {
  return (
    <section id="demo" className="mx-auto max-w-6xl scroll-mt-20 px-4 sm:px-6">
      <div className="mb-6 flex items-end justify-between gap-4 font-mono text-[12px] tracking-wide text-dim uppercase">
        <span>{t('(live) the whole app, in your browser')}</span>
        <span className="hidden sm:inline">
          {t('try')} <Kbd>@name</Kbd> <Kbd>@all</Kbd> <Kbd>⌘1</Kbd>
        </span>
      </div>
      <LiveDesktop />
    </section>
  )
}

const BADGES: [string, string][] = [
  ['9', t('coding agents supported')],
  ['1', t('input bar for all of them')],
  ['0', t('credentials touched')],
  ['100%', t('local speech-to-text')],
]

function Numbers() {
  return (
    <section className="mx-auto max-w-6xl px-4 pt-16 sm:px-6">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line md:grid-cols-4">
        {BADGES.map(([n, l]) => (
          <div key={l} className="bg-bg p-6">
            <dt className="sr-only">{l}</dt>
            <dd className="font-display text-[48px] leading-none font-bold tracking-[-0.05em]">{n}</dd>
            <dd className="mt-3 text-[14px] text-dim">{l}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

const SHOTS = [
  { src: '/shots/guide/layout-desktop.webp', title: t('The window'), note: t('Workspaces in the title bar, the Inbox on the left, sessions side by side, one input bar along the bottom.') },
  { src: '/shots/m2-huddle.webp', title: t('An @all huddle'), note: t('One panel for everyone’s answer.') },
  { src: '/shots/m4-open-mic.webp', title: t('Open mic'), note: t('Unaddressed speech waits in a tray instead of becoming work.') },
  { src: '/shots/m4-push-to-talk.webp', title: t('Push-to-talk'), note: t('Hold ⌃⌥Space, talk, let go. It sends 600 ms later.') },
  { src: '/shots/m5-routines.webp', title: t('Routines'), note: t('Scheduled prompts, sent to a mate by name.') },
  { src: '/shots/m6-profile-modes.webp', title: t('Profiles'), note: t('Your own plan or an API key, per profile.') },
  { src: '/shots/integrations-dark.webp', title: t('Integrations'), note: t('Linear, Slack, Gmail, Drive and Jira.') },
  { src: '/shots/onboarding-tools.webp', title: t('First run'), note: t('Setup checks your tools and installs them in plain sight.') },
  { src: '/shots/m2-desktop-light.webp', title: t('Light, too'), note: t('Warm ink follows the system appearance.') },
]

function Gallery() {
  const [open, setOpen] = useState<number | null>(null)
  useEffect(() => {
    if (open === null) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null)
      if (e.key === 'ArrowRight') setOpen((i) => (i === null ? i : (i + 1) % SHOTS.length))
      if (e.key === 'ArrowLeft') setOpen((i) => (i === null ? i : (i + SHOTS.length - 1) % SHOTS.length))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [open])
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {SHOTS.map((s, i) => (
          <button
            key={s.src}
            type="button"
            onClick={() => setOpen(i)}
            className={`group flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-line bg-bg-2 text-left ${i === 0 ? 'sm:col-span-2 sm:row-span-2' : ''}`}
          >
            <img
              src={s.src}
              alt={s.title}
              loading="lazy"
              className={`w-full object-cover object-top transition-transform duration-500 group-hover:scale-[1.02] ${i === 0 ? 'aspect-[16/10] sm:aspect-auto sm:min-h-0 sm:flex-1 sm:object-left-top' : 'aspect-[16/10]'}`}
            />
            <div className="px-4 py-3">
              <div className="text-[14px] font-medium">{s.title}</div>
              <div className="text-[13px] text-dim">{s.note}</div>
            </div>
          </button>
        ))}
      </div>
      <AnimatePresence>
        {open !== null && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] flex cursor-zoom-out items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
            onClick={() => setOpen(null)}
            role="dialog"
            aria-modal="true"
            aria-label={SHOTS[open]!.title}
          >
            <motion.figure initial={{ scale: 0.97 }} animate={{ scale: 1 }} className="max-h-full max-w-6xl">
              <img src={SHOTS[open]!.src} alt={SHOTS[open]!.title} className="max-h-[82vh] w-auto rounded-xl" />
              <figcaption className="mt-3 text-center text-[14px] text-white/80">
                {SHOTS[open]!.title} · {SHOTS[open]!.note}
              </figcaption>
            </motion.figure>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}


const INSTALL = `# ${t('You need Rust, Bun and at least one coding agent signed in:')}
# Claude Code (/login), Codex (codex login), Gemini CLI, Cursor, OpenCode…
git clone https://github.com/warpy-ai/ttyl && cd ttyl
cargo run --bin ttyl -- doctor     # ${t('checks everything, including the daemon')}

cargo build
(cd channel && bun install)
cd app && bun install && bun run tauri dev`

const FAQ: FaqItem[] = [
  {
    id: 'what',
    question: t('What is a mate, exactly?'),
    answer:
      t('One conversation, running as one coding agent session on your Mac: Claude Code by default, or Codex, Gemini CLI, Cursor, OpenCode and others. It has a name, a number, an original glyph and a tint, a session in the ttyl window with its terminals in tabs, and an icon in the title bar until you close it.'),
  },
  {
    id: 'claude',
    question: t('Which agents can a mate run on?'),
    answer:
      t('Claude Code, Codex, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code and Kimi Code. Mix them freely: one mate on Claude, the next on Codex. Each agent runs on your own subscription, signed in once with its own CLI, and ttyl never sees or stores your credentials. Claude mates can also run on a Console API key.'),
  },
  {
    id: 'local',
    question: t('What leaves my Mac?'),
    answer:
      t('What each coding agent sends to its own provider to do the work, and anything you connect, like Slack. Speech is transcribed locally by Whisper, and replies are spoken by macOS voices unless you opt into a cloud voice.'),
  },
  {
    id: 'ask',
    question: t('Will it do things without asking?'),
    answer:
      t('It acts on reversible, local work: reading, drafting, running tests. It asks before anything that sends, deletes, pushes or spends, and approvals need ⌘⏎, so finishing a sentence can’t accept one.'),
  },
  {
    id: 'os',
    question: t('Windows or Linux?'),
    answer: t('Not for now. ttyl is a macOS app built with Tauri, and the daemon uses launchd, the Keychain and macOS voices.'),
  },
  {
    id: 'cost',
    question: t('Is it free?'),
    answer: t('ttyl is free and open source under Apache 2.0. Agent usage is billed to your own Claude, ChatGPT, Gemini or other plan, or your API key.'),
  },
]


function GetIt() {
  return (
    <section id="start" className="scroll-mt-20 px-3 py-16 md:py-24">
      <div className="hero-canvas grain relative mx-auto max-w-[1400px] overflow-hidden rounded-[28px] px-5 py-14 shadow-[inset_0_0_0_1px_var(--edge)] sm:px-10 md:py-20">
        <div className="relative z-10 mx-auto max-w-6xl">
          <div className="font-mono text-[12px] tracking-wide text-dim uppercase">{t('(get ttyl) builds from source today · signed builds soon')}</div>
          <h2 className="font-display mt-5 text-[52px] leading-[0.9] font-bold tracking-[-0.055em] sm:text-[96px]">
            {t('Build it tonight.')}
            <br />
            <span className="font-serif font-normal tracking-[-0.03em] text-[var(--tint-2)] italic">{t('Talk later.')}</span>
          </h2>
          <p className="mt-6 max-w-xl text-[17px] leading-7 text-dim">
            {t('The first launch opens a setup window that checks your tools, asks for macOS permissions and walks you through signing in to the coding agents you use.')}
          </p>
          <div className="mt-10 grid gap-4 md:grid-cols-[1.4fr_1fr]">
            <CodeBlock code={INSTALL} language="bash" filename="Terminal" accent="#6CB4FF" mode="dark" showLineNumbers={false} />
            <div className="glass glass-shadow flex flex-col justify-between gap-6 rounded-2xl p-6">
              <div>
                <div className="font-display text-[22px] font-semibold tracking-[-0.03em]">{t('Star it, watch it, fork it')}</div>
                <p className="mt-2 text-[14px] leading-6 text-dim">
                  {t('The spec, the design and the mates’ personality rules all live in the repo. Issues and ideas welcome.')}
                </p>
              </div>
              <a href={REPO} className="inline-flex w-max items-center gap-2 rounded-full bg-cta px-5 py-2.5 text-[15px] font-medium text-cta-text">
                <GitHubIcon /> {t('View on GitHub')}
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

// Where the reader is on the page: Rare UI's scroll progress pill, shown
// once the hero is behind them.
const PAGE_SECTIONS = [
  { id: 'demo', label: t('Live demo') },
  { id: 'glance', label: t('Your mates') },
  { id: 'agents', label: t('Your agents') },
  { id: 'talk', label: t('The input bar') },
  { id: 'voice', label: t('Voice') },
  { id: 'asks', label: t('Ask or act') },
  { id: 'personality', label: t('Personality') },
  { id: 'routines', label: t('Routines') },
  { id: 'anywhere', label: t('Anywhere') },
  { id: 'how', label: t('Under the hood') },
  { id: 'gallery', label: t('Gallery') },
  { id: 'start', label: t('Get ttyl') },
  { id: 'faq', label: t('Questions') },
]

function PageProgress() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const update = () => {
      const demo = document.getElementById('demo')
      setShown(!!demo && demo.getBoundingClientRect().top < window.innerHeight * 0.6)
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])
  return (
    <div
      // Opacity only: a transform here would pin the fixed pill to this box.
      className="transition-opacity duration-300 ease-out motion-reduce:transition-none"
      style={{ opacity: shown ? 1 : 0, pointerEvents: shown ? 'auto' : 'none' }}
      aria-hidden={!shown}
      inert={!shown}
    >
      <ScrollProgress sections={PAGE_SECTIONS} />
    </div>
  )
}

export function App() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <Nav />
      <PageProgress />
      <main>
        <Hero />
        <div className="mt-10">
          <Ticker />
        </div>
        <Manifesto />
        <Demo />
        <Numbers />

        <Section
          id="glance"
          index="01"
          eyebrow={t('Your mates')}
          title={
            <>
              {t('See who needs you.')} <span className="text-faint">{t('Ignore the rest.')}</span>
            </>
          }
          lede={t('Every mate sits in the title bar, grouped into numbered workspaces. Each state has its own shape as well as a colour, so it reads in greyscale and at a glance. Only a mate that needs you pulses.')}
        >
          <StatusKit />
        </Section>

        <Section
          id="agents"
          index="02"
          eyebrow={t('Your agents')}
          title={
            <>
              {t('Not just Claude.')} <span className="text-faint">{t('Bring every agent you pay for.')}</span>
            </>
          }
          lede={t('A mate can run Claude Code, Codex, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code or Kimi Code. Mix them in one crew and @all of them at once. Each runs on your own subscription, signed in with its own CLI.')}
        >
          <AgentGrid />
        </Section>

        <Section
          id="talk"
          index="03"
          eyebrow={t('The input bar')}
          title={
            <>
              {t('One bar.')} <span className="text-faint">{t('Talk to one, some or all.')}</span>
            </>
          }
          lede={t('⌥Space brings it up from anywhere. Mention a mate, start with its name, press its number, or say @all. The chips show the route before you hit return.')}
        >
          <Addressing />
        </Section>

        <Section
          id="voice"
          index="04"
          eyebrow={t('Voice')}
          title={
            <>
              {t('Say it out loud.')} <span className="text-faint">{t('It answers the same way.')}</span>
            </>
          }
          lede={t('Hold a key and talk, or leave the mic open and address mates by name. Transcription runs locally; nothing you say goes anywhere until it reaches a mate.')}
        >
          <Voice />
        </Section>

        <Section
          id="asks"
          index="05"
          eyebrow={t('Ask or act')}
          title={
            <>
              {t('It asks before it pushes.')} <span className="text-faint">{t('Not before it reads.')}</span>
            </>
          }
          lede={t('Mates get on with reversible work and stop when a wrong guess would cost you: sending, deleting, pushing, spending. The approval line is written by ttyl from the tool, never by the model.')}
        >
          <Approval />
        </Section>

        <Section
          id="personality"
          index="06"
          eyebrow={t('Personality')}
          title={
            <>
              {t('Witty, not a mascot.')} <span className="text-faint">{t('You pick how witty.')}</span>
            </>
          }
          lede={t('The answer comes first, the joke second, and there is never a “Great question!”. Opinions are stated in a sentence. Turn it down for work, up for fun.')}
        >
          <Spice />
        </Section>

        <Section
          id="routines"
          index="07"
          eyebrow={t('Routines, profiles, integrations')}
          title={
            <>
              {t('Work that shows up on time.')} <span className="text-faint">{t('Even with the app closed.')}</span>
            </>
          }
          lede={t('A routine sends a prompt to a mate on a schedule, starting it if needed. Profiles keep personas, tools and memory apart. Integrations sign in once in your browser.')}
        >
          <Routines />
        </Section>

        <Section
          id="anywhere"
          index="08"
          eyebrow={t('Anywhere')}
          title={
            <>
              {t('Walk away.')} <span className="text-faint">{t('Your mates don’t notice.')}</span>
            </>
          }
          lede={t('A session server on your Mac owns every mate. The app, your iPhone over Tailscale and the CLI attach to it, catch up on what they missed and let go again. Quit the app or lose signal on the train, and nothing stops.')}
        >
          <Anywhere />
        </Section>

        <Section
          id="how"
          index="09"
          eyebrow={t('Under the hood')}
          title={
            <>
              {t('Runs on your Mac.')} <span className="text-faint">{t('With your agents.')}</span>
            </>
          }
          lede={t('The app talks only to a local session server, and only the coding agents talk to their providers. Close the app, or check in from your iPhone, and your mates keep working; there is a CLI for everything, too.')}
        >
          <Architecture />
        </Section>

        <Section
          id="gallery"
          index="10"
          eyebrow={t('Gallery')}
          title={
            <>
              {t('The real thing.')} <span className="text-faint">{t('Screenshots from the app.')}</span>
            </>
          }
        >
          <Gallery />
        </Section>

        <GetIt />

        <Section id="faq" index="11" eyebrow={t('Questions')} title={t('Asked and answered.')}>
          <Faq items={FAQ} defaultValue="what" accent="#2f7fd8" avatar={<Mark size={18} />} className="max-w-2xl" />
        </Section>
      </main>
      <Footer />
    </div>
  )
}
