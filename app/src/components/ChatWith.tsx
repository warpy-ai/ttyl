// The Chat with choice (docs/CREW-ROUTER-DESIGN.md, R6 and R6b): Mates and
// router, or Router only. Settings › Workspaces › General shows it as two
// cards; the New workspace form as two compact rows. Each has a small
// drawing of its layout, and its radio sits beside the title. Talk on panels
// was not in the owner's request (brief, open decision 7), so it is not here;
// Mod+Shift+0 switches the choice from anywhere (lib/chatWith.ts).

import { t } from '../lib/i18n/index.ts'
import type { ChatWith } from '../lib/types.ts'

const MODES: ChatWith[] = ['mates', 'router']

const title = (m: ChatWith) => (m === 'mates' ? t('Mates and Captain') : t('Captain only'))

const words = (m: ChatWith, compact: boolean) =>
  m === 'mates'
    ? compact
      ? t('A Captain panel at the left, a panel per mate.')
      : t('The Captain gets a panel at the left. Every mate keeps its own panel, and you can talk to any of them.')
    : compact
      ? t('One chat. The Captain delegates; mates sit in a rail.')
      : t('One chat. The Captain hands work to mates and brings back what needs you. Mates sit in a rail; peek into any box.')

/** A window at thumbnail size: the router's panel and four boxes, or a rail and one chat. */
function Drawing({ mode }: { mode: ChatWith }) {
  return (
    <svg className="chat-with-drawing" viewBox="0 0 96 56" aria-hidden>
      <rect x="0.5" y="0.5" width="95" height="55" rx="4" className="frame" />
      <circle cx="5" cy="4" r="1" className="dots" />
      <circle cx="8.5" cy="4" r="1" className="dots" />
      <circle cx="12" cy="4" r="1" className="dots" />
      {mode === 'mates' ? (
        <>
          <rect x="4" y="8" width="30" height="44" rx="2" className="pane" />
          <circle cx="8" cy="12" r="1.6" className="router" />
          {[0, 1].map((r) =>
            [0, 1].map((c) => (
              <g key={`${r}${c}`}>
                <rect x={37 + c * 28} y={8 + r * 23} width={26} height={21} rx="2" className="pane" />
                <circle cx={41 + c * 28} cy={12 + r * 23} r="1.4" className={`mate m${r * 2 + c}`} />
              </g>
            )),
          )}
        </>
      ) : (
        <>
          <rect x="4" y="8" width="20" height="44" rx="2" className="pane" />
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i}>
              <circle cx="8" cy={14 + i * 8} r="1.4" className={`mate m${i % 4}`} />
              <rect x="11" y={13.4 + i * 8} width="9" height="1.2" rx="0.6" className="line" />
            </g>
          ))}
          <rect x="27" y="8" width="65" height="44" rx="2" className="pane" />
          <circle cx="31" cy="12" r="1.6" className="router" />
          <rect x="44" y="24" width="30" height="1.6" rx="0.8" className="line" />
          <rect x="44" y="29" width="22" height="1.6" rx="0.8" className="line" />
          <rect x="44" y="34" width="26" height="1.6" rx="0.8" className="line" />
        </>
      )}
    </svg>
  )
}

/** Mates and router, or Router only: two cards (Settings) or two rows (New workspace). */
export function ChatWithChoice({ value, onChange, compact = false }: { value: ChatWith; onChange(v: ChatWith): void; compact?: boolean }) {
  return (
    <div className={`chat-with${compact ? ' compact' : ''}`} role="radiogroup" aria-label={t('Chat with')}>
      {MODES.map((m) => (
        <label key={m} className={`chat-with-opt${value === m ? ' on' : ''}`}>
          <input type="radio" name="chat-with" value={m} checked={value === m} onChange={() => onChange(m)} />
          <Drawing mode={m} />
          <span className="chat-with-words">
            <span className="chat-with-title">
              <b>{title(m)}</b>
              <i className="chat-with-radio" aria-hidden />
            </span>
            <span className="dim">{words(m, compact)}</span>
          </span>
        </label>
      ))}
    </div>
  )
}
