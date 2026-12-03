import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Faq, type FaqItem } from '@/components/rare/faq.tsx'
import { Mark } from '@/components/brand.tsx'
import { Footer, Nav } from '@/components/chrome.tsx'
import { Addressing, Approval, Architecture, Routines, Section, Spice, StatusKit, Voice } from '@/components/sections.tsx'
import { AgentGrid } from '@/components/agents.tsx'
import { t } from '@/i18n.ts'
import { Hero } from '@/home/hero.tsx'
import '@/home/home.css'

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
      t('Claude Code, Codex, Antigravity, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code and Kimi Code. Mix them freely: one mate on Claude, the next on Codex. Each agent runs on your own subscription, signed in once with its own CLI, and ttyl never sees or stores your credentials. Claude mates can also run on a Console API key.'),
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


export function App() {
  return (
    <div className="home min-h-screen overflow-x-clip">
      <Nav />
      <main className="page" id="top">
        <Hero />
      </main>
      <div>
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
          lede={t('A mate can run Claude Code, Codex, Antigravity, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code or Kimi Code. Mix them in one crew and @all of them at once. Each runs on your own subscription, signed in with its own CLI.')}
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
          id="how"
          index="08"
          eyebrow={t('Under the hood')}
          title={
            <>
              {t('Runs on your Mac.')} <span className="text-faint">{t('With your agents.')}</span>
            </>
          }
          lede={t('The app talks only to a local daemon, and only the coding agents talk to their providers. Close the app and your mates keep working; there is a CLI for everything, too.')}
        >
          <Architecture />
        </Section>

        <Section
          id="gallery"
          index="09"
          eyebrow={t('Gallery')}
          title={
            <>
              {t('The real thing.')} <span className="text-faint">{t('Screenshots from the app.')}</span>
            </>
          }
        >
          <Gallery />
        </Section>

        <Section id="faq" index="10" eyebrow={t('Questions')} title={t('Asked and answered.')}>
          <Faq items={FAQ} defaultValue="what" accent="#2f7fd8" avatar={<Mark size={18} />} className="max-w-2xl" />
        </Section>
      </div>
      <Footer />
    </div>
  )
}
