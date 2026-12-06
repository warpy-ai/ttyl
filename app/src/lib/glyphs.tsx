// The nine clip glyphs: original silhouettes drawn as 2 px strokes on a
// 24 px grid. No faces, no eyes, no animation of the glyph itself
// (compliance rule 7), with one exception the owner approved on
// 2026-12-06: the desktop call's seats (views/Call.tsx, `Face`) draw a face
// over the glyph. Nowhere else, and not on iPhone. Assigned by slot, in this order.

import type { ReactNode } from 'react'

export const GLYPH_NAMES = [
  'loop',
  'binder',
  'bulldog',
  'butterfly',
  'hair pin',
  'bag clip',
  'cable clip',
  'money clip',
  'spring clip',
] as const

const PATHS: ReactNode[] = [
  // loop
  <path key="loop" d="M9.5 7v9.5a2.5 2.5 0 0 0 5 0V5.5a4 4 0 0 0-8 0V17a5.5 5.5 0 0 0 11 0V8" />,
  // binder
  <g key="binder">
    <path d="M5 13h14l-1.6 6.2a1 1 0 0 1-1 .8H7.6a1 1 0 0 1-1-.8z" />
    <path d="M8 13 6.5 4.5h3.5L11 13M16 13l1.5-8.5H14L13 13" />
  </g>,
  // bulldog
  <g key="bulldog">
    <rect x="4" y="12" width="16" height="7" rx="2" />
    <path d="M7 12V8.5a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 17 8.5V12" />
    <path d="M10 4h4" />
  </g>,
  // butterfly
  <path
    key="butterfly"
    d="M12 12C10.5 6 5 4.5 4.5 8.5S9 12 12 12Zm0 0c1.5-6 7-7.5 7.5-3.5S15 12 12 12Zm0 0v8"
  />,
  // hair pin
  <path
    key="hairpin"
    d="M9 3v15.5a2 2 0 0 0 4 0V15l2-1.5-2-1.5 2-1.5-2-1.5 2-1.5-2-1.5V3"
  />,
  // bag clip
  <g key="bag">
    <rect x="3" y="9.5" width="18" height="5" rx="2.5" />
    <circle cx="6" cy="12" r="1" />
    <path d="M10 12h8" />
  </g>,
  // cable clip
  <g key="cable">
    <circle cx="12" cy="10" r="5" />
    <path d="M6 15.5h12v3H6zM12 15.5V15" />
  </g>,
  // money clip
  <path key="money" d="M19 7H7a3 3 0 0 0 0 6h12M19 10H8M5 17h14" />,
  // spring clip
  <g key="spring">
    <path d="M7.5 3 10 21M16.5 3 14 21" />
    <circle cx="12" cy="11.5" r="2.2" />
  </g>,
]

export const TINTS = [
  { name: 'sky', dark: '#6CB4FF', light: '#1F6FD1' },
  { name: 'mint', dark: '#5FD3A7', light: '#16845C' },
  { name: 'amber', dark: '#F2B451', light: '#9A6410' },
  { name: 'rose', dark: '#F27BA3', light: '#B23A66' },
  { name: 'violet', dark: '#A98BFF', light: '#6446C8' },
  { name: 'teal', dark: '#4FCFD6', light: '#0E7E86' },
  { name: 'coral', dark: '#FF8F6B', light: '#B44A26' },
  { name: 'lime', dark: '#B4D660', light: '#5D7A10' },
  { name: 'sand', dark: '#D8C29A', light: '#7D6740' },
] as const

/** CSS variable holding a slot's tint for the current appearance. */
export function tintVar(slot: number): string {
  return `var(--tint-${(slot % 9) + 1})`
}

/** A clip glyph in its slot's tint, or in `color` (on a tinted tile). */
export function Glyph({ slot, size = 24, color }: { slot: number; size?: number; color?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color ?? tintVar(slot)}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[slot % 9]}
    </svg>
  )
}
