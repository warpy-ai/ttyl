import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { CodeBlock } from '@/components/rare/code-block.tsx'
import { Faq, type FaqItem } from '@/components/rare/faq.tsx'
import { LiveDesktop } from '@/components/LiveDesktop.tsx'
import { Addressing, Approval, Architecture, GlyphRow, Routines, Section, Spice, StatusKit, Voice } from '@/components/sections.tsx'
import { Glyph } from '@/lib/glyphs.tsx'

const REPO = 'https://github.com/warpy-ai/clippy'

function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path
        d="M6 9a3.5 3.5 0 0 1 3.5-3.5h13A3.5 3.5 0 0 1 26 9v8a3.5 3.5 0 0 1-3.5 3.5H15l-5.5 5v-5h0A3.5 3.5 0 0 1 6 17z"
        fill="none"
        stroke="var(--tint-1)"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path d="M14 10.5v4.6a1.4 1.4 0 0 0 2.8 0V9.8a2.2 2.2 0 0 0-4.4 0v5.8" fill="none" stroke="var(--tint-3)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.3 4.7 18.3 5 18.3 5c.7 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.1 0 4.7-2.8 5.7-5.5 6 .4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5z" />
    </svg>
  )
}

function Nav() {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8)
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  const links = [
    ['Talk', '#talk'],
    ['Voice', '#voice'],
    ['Safety', '#asks'],
    ['Routines', '#routines'],
    ['Gallery', '#gallery'],
    ['FAQ', '#faq'],
  ]
  return (
    <header
      className={`sticky top-0 z-50 transition-colors duration-200 ${scrolled ? 'border-b border-line bg-bg/80 backdrop-blur-xl' : 'border-b border-transparent'}`}
    >
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <a href="#top" className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          <Logo />
          Clippy
        </a>
        <nav className="hidden flex-1 justify-center gap-6 text-[14px] text-dim md:flex">
          {links.map(([l, h]) => (
            <a key={h} href={h} className="transition-colors hover:text-ink">
              {l}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 md:ml-0">
          <a href={REPO} className="hidden items-center gap-1.5 text-[14px] text-dim hover:text-ink sm:flex">
            <GitHubIcon /> GitHub
          </a>
          <a href="#start" className="rounded-full bg-cta px-4 py-1.5 text-[14px] font-medium text-cta-text">
            Get Clippy
          </a>
        </div>
      </div>
    </header>
  )
}

function Hero() {
  return (
    <section id="top" className="relative overflow-hidden">
      <div className="grid-lines pointer-events-none absolute inset-0" />
      <div className="relative mx-auto max-w-6xl px-4 pt-16 sm:px-6 md:pt-24">
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }}>
          <a
            href="#voice"
            className="inline-flex items-center gap-2 rounded-full border border-line px-3 py-1 text-[12.5px] text-dim transition-colors hover:text-ink"
          >
            <span className="size-1.5 rounded-full bg-[var(--tint-2)]" /> Now with voice in and out
          </a>
          <h1 className="mt-6 text-[48px] leading-[0.98] font-semibold tracking-[-0.045em] text-balance sm:text-[72px] md:text-[88px]">
            A small crew
            <br />
            <span className="text-faint">in the corner of your Mac.</span>
          </h1>
          <p className="mt-6 max-w-xl text-[18px] leading-7 text-pretty text-dim">
            Every conversation is a <span className="text-ink">clippy</span>: a real Claude Code session on your own machine,
            parked in a dock with its status showing. Talk to one, several or all of them from one input bar, by typing or out
            loud.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <a href="#start" className="rounded-full bg-cta px-5 py-2.5 text-[15px] font-medium text-cta-text">
              Get Clippy
            </a>
            <a href={REPO} className="flex items-center gap-1.5 text-[15px] text-dim hover:text-ink">
              Read the source →
            </a>
          </div>
          <p className="mt-4 text-[13px] text-faint">macOS · free and open source under Apache 2.0 · Clippy, powered by Claude</p>
        </motion.div>
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
          className="mt-14 md:mt-20"
        >
          <LiveDesktop />
        </motion.div>
        <dl className="mt-14 grid grid-cols-3 gap-4 border-t border-line pt-8 sm:max-w-xl">
          {[
            ['9', 'clippys at once'],
            ['1', 'input bar for all of them'],
            ['0', 'Claude credentials touched'],
          ].map(([n, l]) => (
            <div key={l}>
              <dt className="sr-only">{l}</dt>
              <dd className="font-mono text-[30px] leading-none tracking-tight">{n}</dd>
              <dd className="mt-2 text-[13px] text-dim">{l}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

const SHOTS = [
  { src: '/shots/m2-desktop-dark.webp', title: 'The desktop', note: 'Dock top-left, boxes where you put them, the input bar at the bottom.' },
  { src: '/shots/m2-huddle.webp', title: 'An @all huddle', note: 'One panel for everyone’s answer.' },
  { src: '/shots/m4-open-mic.webp', title: 'Open mic', note: 'Unaddressed speech waits in a tray instead of becoming work.' },
  { src: '/shots/m4-push-to-talk.webp', title: 'Push-to-talk', note: 'Hold ⌃⌥Space, talk, let go. It sends 600 ms later.' },
  { src: '/shots/m5-routines.webp', title: 'Routines', note: 'Scheduled prompts, sent to a clippy by name.' },
  { src: '/shots/m6-profile-modes.webp', title: 'Profiles', note: 'Your Claude plan or an API key, per profile.' },
  { src: '/shots/integrations-dark.webp', title: 'Integrations', note: 'Linear, Slack, Gmail, Drive and Jira.' },
  { src: '/shots/onboarding-tools.webp', title: 'First run', note: 'Setup checks your tools and installs them in plain sight.' },
  { src: '/shots/m2-desktop-light.webp', title: 'Light, too', note: 'Smoked glass follows the system appearance.' },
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

const INSTALL = `# You need Rust, Bun, tmux and Claude Code signed in with /login
git clone https://github.com/warpy-ai/clippy && cd clippy
cargo run --bin clippy -- doctor     # checks everything, including the daemon

cargo build
(cd channel && bun install)
cd app && bun install && bun run tauri dev`

const FAQ: FaqItem[] = [
  {
    id: 'what',
    question: 'What is a clippy, exactly?',
    answer:
      'One conversation, running as one Claude Code session on your Mac. It has a name, a number, an original clip glyph and a tint, and it lives in the dock until you close it.',
  },
  {
    id: 'claude',
    question: 'Do I need a Claude account?',
    answer:
      'Yes. Sign in to Claude Code yourself with /login and clippys run on your plan. Or give a profile a Console API key and it runs on the Agent SDK instead. Clippy never sees or stores your credentials.',
  },
  {
    id: 'msft',
    question: 'Is this the old Office paperclip?',
    answer:
      'No, and it never pretends to be. No eyes and no animated assistant. Clippys are nine original clip shapes with dry opinions.',
  },
  {
    id: 'local',
    question: 'What leaves my Mac?',
    answer:
      'What Claude Code sends to Anthropic to do the work, and anything you connect, like Slack. Speech is transcribed locally by Whisper, and replies are spoken by macOS voices unless you opt into a cloud voice.',
  },
  {
    id: 'ask',
    question: 'Will it do things without asking?',
    answer:
      'It acts on reversible, local work: reading, drafting, running tests. It asks before anything that sends, deletes, pushes or spends, and approvals need ⌘⏎, so finishing a sentence can’t accept one.',
  },
  {
    id: 'os',
    question: 'Windows or Linux?',
    answer: 'Not for now. Clippy is a macOS app built with Tauri, and the daemon uses launchd, the Keychain and macOS voices.',
  },
  {
    id: 'cost',
    question: 'Is it free?',
    answer: 'Clippy is free and open source under Apache 2.0. Claude usage is billed to your own plan or API key.',
  },
]

function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 text-[13px] text-dim sm:flex-row sm:items-start sm:justify-between sm:px-6">
        <div>
          <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            <Logo size={18} /> Clippy
          </div>
          <p className="mt-2 max-w-sm leading-5">
            Clippy, powered by Claude. Not affiliated with Anthropic or Microsoft. Claude Code runs unmodified and signed in by
            you.
          </p>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <a className="hover:text-ink" href={REPO}>
            GitHub
          </a>
          <a className="hover:text-ink" href={`${REPO}/blob/main/docs/DESIGN.md`}>
            Design
          </a>
          <a className="hover:text-ink" href={`${REPO}/blob/main/docs/BEHAVIOR.md`}>
            Behaviour
          </a>
          <a className="hover:text-ink" href={`${REPO}/blob/main/LICENSE`}>
            Apache 2.0
          </a>
          <a className="hover:text-ink" href="https://rareui.com">
            Components by Rare UI
          </a>
        </div>
      </div>
    </footer>
  )
}

export function App() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <Nav />
      <main>
        <Hero />

        <Section
          id="glance"
          eyebrow="The dock"
          title={
            <>
              See who needs you. <span className="text-faint">Ignore the rest.</span>
            </>
          }
          lede="Every clippy sits in a grid in the top-left corner. Each state has its own shape as well as a colour, so it reads in greyscale and at a glance. Only a clippy that needs you pulses."
        >
          <StatusKit />
        </Section>

        <Section
          id="talk"
          eyebrow="The input bar"
          title={
            <>
              One bar. <span className="text-faint">Talk to one, some or all.</span>
            </>
          }
          lede="⌥Space brings it up from anywhere. Mention a clippy, start with its name, press its number, or say @all. The chips show the route before you hit return."
        >
          <Addressing />
        </Section>

        <Section
          id="voice"
          eyebrow="Voice"
          title={
            <>
              Say it out loud. <span className="text-faint">It answers the same way.</span>
            </>
          }
          lede="Hold a key and talk, or leave the mic open and address clippys by name. Transcription runs locally; nothing you say goes anywhere until it reaches a clippy."
        >
          <Voice />
        </Section>

        <Section
          id="asks"
          eyebrow="Ask or act"
          title={
            <>
              It asks before it pushes. <span className="text-faint">Not before it reads.</span>
            </>
          }
          lede="Clippys get on with reversible work and stop when a wrong guess would cost you: sending, deleting, pushing, spending. The approval line is written by Clippy from the tool, never by the model."
        >
          <Approval />
        </Section>

        <Section
          id="personality"
          eyebrow="Personality"
          title={
            <>
              Witty, not a mascot. <span className="text-faint">You pick how witty.</span>
            </>
          }
          lede="The answer comes first, the joke second, and there is never a “Great question!”. Opinions are stated in a sentence. Turn it down for work, up for fun."
        >
          <Spice />
          <div className="mt-10">
            <div className="mb-4 text-[14px] text-dim">Nine original clip glyphs, one per clippy. No faces, no eyes.</div>
            <GlyphRow />
          </div>
        </Section>

        <Section
          id="routines"
          eyebrow="Routines, profiles, integrations"
          title={
            <>
              Work that shows up on time. <span className="text-faint">Even with the app closed.</span>
            </>
          }
          lede="A routine sends a prompt to a clippy on a schedule, starting it if needed. Profiles keep personas, tools and memory apart. Integrations sign in once in your browser."
        >
          <Routines />
        </Section>

        <Section
          id="how"
          eyebrow="Under the hood"
          title={
            <>
              Runs on your Mac. <span className="text-faint">With your Claude.</span>
            </>
          }
          lede="The app talks only to a local daemon, and only Claude Code talks to Anthropic. Close the app and your clippys keep working; there is a CLI for everything, too."
        >
          <Architecture />
        </Section>

        <Section
          id="gallery"
          eyebrow="Gallery"
          title={
            <>
              The real thing. <span className="text-faint">Screenshots from the app.</span>
            </>
          }
        >
          <Gallery />
        </Section>

        <Section
          id="start"
          eyebrow="Get Clippy"
          title={
            <>
              Build it tonight. <span className="text-faint">Signed builds are on the way.</span>
            </>
          }
          lede={
            <>
              Clippy is early and builds from source. The first launch opens a setup window that checks your tools, asks for
              macOS permissions and walks you through signing in to Claude Code yourself.
            </>
          }
        >
          <div className="grid gap-6 md:grid-cols-[1.4fr_1fr]">
            <CodeBlock code={INSTALL} language="bash" filename="Terminal" accent="#6CB4FF" mode="dark" showLineNumbers={false} />
            <div className="flex flex-col justify-between gap-6 rounded-2xl border border-line p-6">
              <div>
                <div className="text-[15px] font-semibold">Star it, watch it, fork it</div>
                <p className="mt-1.5 text-[14px] leading-6 text-dim">
                  The spec, the design and the clippys’ personality rules are all in the repo. Issues and ideas welcome.
                </p>
              </div>
              <a href={REPO} className="inline-flex w-max items-center gap-2 rounded-full bg-cta px-5 py-2.5 text-[15px] font-medium text-cta-text">
                <GitHubIcon /> warpy-ai/clippy
              </a>
            </div>
          </div>
        </Section>

        <Section id="faq" eyebrow="Questions" title="Asked and answered.">
          <Faq items={FAQ} defaultValue="what" accent="#2f7fd8" avatar={<Glyph slot={0} size={18} />} className="max-w-2xl" />
        </Section>
      </main>
      <Footer />
    </div>
  )
}
