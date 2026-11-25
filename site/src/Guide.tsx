// /guide/: the keyboard cheat sheet. ttyl is keyboard-first, and the
// questions people ask first ("how do I switch mates?", "how do I get back
// to the input?", "how do I close one?") all have short answers.

import type { ReactNode } from 'react'
import { Kbd } from '@/components/desk.tsx'
import { Footer, Nav } from '@/components/chrome.tsx'
import { RailToc } from '@/components/rare/rail-toc.tsx'

type Row = { keys: ReactNode; what: ReactNode }

function Keys({ k }: { k: string[] }) {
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

const GROUPS: { id: string; title: string; lede: ReactNode; rows: Row[] }[] = [
  {
    id: 'input',
    title: 'Get to the input bar',
    lede: 'One bar talks to every mate. It floats at the bottom centre of your screen.',
    rows: [
      { keys: <Keys k={['⌥Space']} />, what: 'Show the bar with the caret in it, from any app. Press it again to hide it.' },
      { keys: <Keys k={['⌘L']} />, what: 'Back to the bar from a mate’s box, the dock or the huddle.' },
      { keys: <Keys k={['Esc']} />, what: 'Clear what you typed, then the target, then hide the bar.' },
    ],
  },
  {
    id: 'switch',
    title: 'Switch to a mate',
    lede: (
      <>
        Whatever you do here, the chips on the left of the bar show who the next message goes to before you press{' '}
        <Kbd>⏎</Kbd>. A switch sticks until you change it.
      </>
    ),
    rows: [
      {
        keys: <span className="font-mono text-[13px] text-ink">hi @pam, how’s the heater?</span>,
        what: 'Mention a mate anywhere in the message. It goes to pam, and the bar stays on pam afterwards.',
      },
      {
        keys: <span className="font-mono text-[13px] text-ink">pam, check the heater</span>,
        what: 'Start with a mate’s name and a comma. Same result.',
      },
      { keys: <Keys k={['⌘1', '…', '⌘9']} />, what: 'Switch to mate 1 to 9 and open its box. Works from any ttyl window.' },
      { keys: <Keys k={['⌘0']} />, what: 'Talk to every open mate at once. Replies stack in the huddle.' },
      { keys: <Keys k={['⌘N']} />, what: 'Clear the target: the next message starts a new mate.' },
      { keys: <span className="text-[13px] text-ink">Click a dock icon</span>, what: 'Switch to that mate and bring its box forward. ⌘-click adds it to a group.' },
      { keys: <Keys k={['@']} />, what: 'Opens the picker. ↑ ↓ to move, ⇥ or ⏎ to pick.' },
    ],
  },
  {
    id: 'boxes',
    title: 'Move around the boxes',
    lede: 'Each mate has its own box. Hiding a box never stops the mate; it keeps working in the dock.',
    rows: [
      { keys: <Keys k={['⌘`']} />, what: 'Focus the next open box.' },
      { keys: <Keys k={['⌘W', '/', '⌘M']} />, what: 'Hide the focused box to the dock.' },
      { keys: <Keys k={['⌘⇧E']} />, what: 'Expand or shrink the box. Double-clicking its header does the same.' },
      { keys: <Keys k={['⌥⌘A']} />, what: 'Tile every open box.' },
      { keys: <Keys k={['⌥⌘M']} />, what: 'Hide every box.' },
    ],
  },
  {
    id: 'close',
    title: 'Close a mate',
    lede: 'Closing ends the mate’s session after it saves its memory. ttyl asks once before it does.',
    rows: [
      { keys: <span className="text-[13px] text-ink">Right-click its dock icon</span>, what: 'Then Close mate… and confirm.' },
      { keys: <Keys k={['⌘⇧W']} />, what: 'From the mate’s box. Confirm in the card that appears.' },
      { keys: <span className="text-[13px] text-ink">⌥-click the box’s ×</span>, what: 'Same as ⌘⇧W. A plain click on × only hides the box.' },
    ],
  },
  {
    id: 'voice',
    title: 'Voice and approvals',
    lede: 'Speech is transcribed on your Mac. Approvals never accept on a plain ⏎, so finishing a sentence can’t approve anything.',
    rows: [
      { keys: <Keys k={['⌃⌥Space']} />, what: 'Hold to talk, let go to send. Say a mate’s name first to pick who hears it.' },
      { keys: <Keys k={['⌥⌘V']} />, what: 'Turn open mic on or off.' },
      { keys: <Keys k={['⌘⏎']} />, what: 'Allow what a mate is asking for.' },
      { keys: <Keys k={['⌘⌫']} />, what: 'Deny it, and tell the mate what to do instead.' },
    ],
  },
]

export function Guide() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <Nav base="/" />
      <main className="mx-auto w-full max-w-6xl px-4 pt-14 pb-20 sm:px-6 md:pt-20">
        <div className="font-mono text-[12px] tracking-wide text-dim uppercase">(guide) keyboard</div>
        <h1 className="font-display mt-5 text-[48px] leading-[0.92] font-bold tracking-[-0.05em] text-balance sm:text-[80px]">
          Drive ttyl
          <br />
          <span className="font-serif font-normal tracking-[-0.03em] text-[var(--tint-1)] italic">from the keyboard.</span>
        </h1>
        <p className="mt-6 max-w-xl text-[17px] leading-7 text-dim">
          Every shortcut in one place. The short version: <Kbd>⌥Space</Kbd> to type, <Kbd>@name</Kbd> or <Kbd>⌘1</Kbd>–
          <Kbd>⌘9</Kbd> to pick a mate, right-click a dock icon to close one.
        </p>
        <nav className="mt-8 flex flex-wrap gap-2 font-mono text-[12.5px] lg:hidden" aria-label="Sections">
          {GROUPS.map((g) => (
            <a key={g.id} href={`#${g.id}`} className="glass rounded-full px-3 py-1.5 text-dim transition-colors hover:text-ink">
              {g.title}
            </a>
          ))}
        </nav>

        <div className="mt-14 lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
          {/* Rare UI's rail TOC: follows the reader down the sections. */}
          <aside className="hidden lg:block">
            <RailToc className="sticky top-24 text-[13.5px]" items={GROUPS.map((g) => ({ id: g.id, label: g.title }))} />
          </aside>
        <div className="grid gap-14">
          {GROUPS.map((g) => (
            <section key={g.id} id={g.id} className="scroll-mt-20 border-t border-line pt-6">
              <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)] md:gap-10">
                <div>
                  <h2 className="font-display text-[28px] leading-tight font-semibold tracking-[-0.03em]">{g.title}</h2>
                  <p className="mt-2 text-[15px] leading-6 text-dim">{g.lede}</p>
                </div>
                <dl className="glass glass-shadow divide-y divide-[var(--line)] rounded-2xl">
                  {g.rows.map((r, i) => (
                    <div key={i} className="grid gap-1.5 px-5 py-3.5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:gap-5">
                      <dt className="min-w-0 break-words">{r.keys}</dt>
                      <dd className="text-[14px] leading-6 text-dim">{r.what}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </section>
          ))}
        </div>
        </div>
      </main>
      <Footer />
    </div>
  )
}
