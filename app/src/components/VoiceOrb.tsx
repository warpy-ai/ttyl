// The listening orb: the bar's and every panel line's while the mic is on.

import { useMemo } from 'react'
import MatrixOrb from './rare/matrix-orb.tsx'
import { t } from '../lib/i18n/index.ts'

/** Rare UI's matrix orb, drawn in the text colour so it sits on the glass. */
export function VoiceOrb({ state, level, size = 32 }: { state: 'listening' | 'thinking'; level?: number; size?: number }) {
  const color = useMemo(() => getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || 'currentcolor', [])
  return (
    <MatrixOrb
      state={state}
      level={level}
      size={size}
      dots={7}
      color={color}
      showLabel={false}
      labels={{ listening: t('Listening'), thinking: t('Transcribing') }}
      className="voice-orb"
    />
  )
}
