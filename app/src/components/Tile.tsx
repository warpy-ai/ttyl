import type { ReactNode } from 'react'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import { t } from '../lib/i18n/index.ts'
import { guestIn } from '../lib/roster.ts'
import type { MateView } from '../lib/types.ts'
import type { HostTag as Tag } from '../lib/hosts.ts'
import { WorkingShimmer, phaseOf } from './WorkingShimmer.tsx'

/**
 * A mate's tile (docs/DESIGN.md, "Workspaces"): its clip glyph in its tint
 * on a rounded square of that tint, with the mate's marks in its corners:
 * its number bottom-left (`num`, in a tab's stack), the "?" or "!" badge
 * top-right, the unread dot bottom-right, the Later crescent top-left, and a
 * globe at its foot for a global mate, on a dashed rim where it is a guest
 * of workspace `n`. The mate's badge emoji shows only where `emoji` is on:
 * the hover card and the box header don't repeat it. Where `shimmer` is set
 * (the dither cell, in px), a running mate's tile shimmers (WorkingShimmer).
 * With more than one host, `host` puts its host's letter at the tile's foot
 * (docs/HOSTS.md, "Host badge"); a mate whose host is offline is greyed.
 */
export function Tile({ mate: c, n, num = false, emoji = true, shimmer, host, children }: { mate: MateView; n?: number; num?: boolean; emoji?: boolean; shimmer?: number; host?: Tag | null; children?: ReactNode }) {
  const cls = `mate-tile${host ? ' hosted' : ''}${c.status === 'unreachable' ? ' offline' : ''}`
  return (
    <span className={cls} style={{ '--t': tintVar(c.slot) } as React.CSSProperties}>
      <Glyph slot={c.slot} />
      {shimmer && c.status === 'running' && <WorkingShimmer cell={shimmer} phase={phaseOf(c.number)} />}
      {num && <span className="tile-num">{c.number}</span>}
      <Badge c={c} emoji={emoji ? c.status_emoji : null} />
      {c.status === 'waiting' && c.unread > 0 && <span className="tile-unread" />}
      {c.later_until != null && (
        <span className="tile-later" title={t('Later')}>
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M15.5 2.5A9.5 9.5 0 1 0 21.5 17 7.5 7.5 0 0 1 15.5 2.5Z" />
          </svg>
        </span>
      )}
      {c.global && <GlobalMark guest={n != null && guestIn(c, n)} />}
      {host && <HostMark tag={host} />}
      {children}
    </span>
  )
}

/**
 * The top-right badge. `error` is always the red "!" and `ask` keeps its
 * amber, so the two states that need the owner read at a glance; a mate's
 * emoji only changes what sits inside (docs/DESIGN.md, "Badge emoji").
 */
function Badge({ c, emoji }: { c: MateView; emoji: string | null | undefined }) {
  if (c.status === 'error') return <span className="tile-badge error">!</span>
  if (c.status === 'stalled') return null
  if (c.status === 'ask') return emoji ? <span className="tile-badge ask emoji" aria-hidden>{emoji}</span> : <span className="tile-badge ask">?</span>
  return emoji ? <span className="tile-badge emoji" aria-hidden>{emoji}</span> : null
}

/** The host's letter, struck through while that host is offline. */
export function HostMark({ tag, inline = false }: { tag: Tag; inline?: boolean }) {
  return (
    <span className={`${inline ? 'host-tag' : 'tile-host'}${tag.online ? '' : ' offline'}`} title={tag.online ? (tag.reason || t('On {host}', { host: tag.name })) : t('{host} is offline', { host: tag.name })}>
      {tag.letter}
    </span>
  )
}

/** A global mate's globe; in a project it was invited into, on a dashed rim, a guest's. */
function GlobalMark({ guest }: { guest: boolean }) {
  return (
    <span className={`tile-globe${guest ? ' guest' : ''}`} title={guest ? t('Global, invited here') : t('Global')} aria-hidden>
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
        <circle cx="6" cy="6" r="4.6" />
        <ellipse cx="6" cy="6" rx="2" ry="4.6" />
        <path d="M1.6 6h8.8" />
      </svg>
    </span>
  )
}
