// "Look & feel" in settings (docs/DESIGN.md, "Theming"): the theme, the
// color scheme, the panel style, the density, the translucent window and
// the accent. Each choice paints at once and is kept in ttyld.

import { useState, type CSSProperties } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { canBeTranslucent, setAppearance, useAppearance, useAskedScheme, usePaintedScheme } from '../lib/appearance.ts'
import { ACCENTS, DENSITIES, SCHEMES, STYLES, THEMES, shown, themeOf, tokens, type Appearance, type Scheme, type Theme } from '../lib/theme.ts'
import { t } from '../lib/i18n/index.ts'

/** An accent swatch's name, for VoiceOver and the tooltip. */
export function accentName(accent: string): string {
  const names: Record<string, string> = {
    '#3d6ef5': t('Blue'),
    '#4fb4f2': t('Sky'),
    '#35b27a': t('Green'),
    '#e8963a': t('Orange'),
    '#ec5f8f': t('Pink'),
    '#9b6cf2': t('Violet'),
  }
  return names[accent] ?? accent
}

type Option = Appearance['scheme'] | Appearance['style'] | Appearance['density']

/** A scheme, style or density option's label. */
export function optionLabel(o: Option): string {
  const labels: Record<Option, string> = {
    auto: t('Auto'),
    light: t('Light'),
    dark: t('Dark'),
    cards: t('Cards'),
    seamless: t('Seamless'),
    comfortable: t('Comfortable'),
    compact: t('Compact'),
  }
  return labels[o]
}

/** The appearance, and a pick that paints at once and is kept in ttyld. */
export function useLook(bridge: Bridge) {
  const a = useAppearance()
  const scheme = usePaintedScheme()
  const asked = useAskedScheme()
  const [error, setError] = useState<string | null>(null)
  const set = (change: Partial<Appearance>) => {
    setError(null)
    setAppearance(bridge, { ...a, ...change }).catch((e) => setError(String((e as Error).message ?? e)))
  }
  return { a, scheme, asked, set, error }
}

type Look = ReturnType<typeof useLook>

/**
 * A group of tiles per scheme, each theme in every group it has a palette
 * for: "Aa", a `@mate` chip and the accent. Picking one resets the accent,
 * and a theme with both schemes switches to the one its tile shows.
 */
export function ThemeTiles({ look: { a, scheme, asked, set } }: { look: Look }) {
  const pick = (theme: Theme, s: Scheme) =>
    set({ theme: theme.id, accent: null, ...(shown(theme, asked).scheme === s ? {} : { scheme: s }) })
  return (
    <>
      {(['dark', 'light'] as const).map((s) => (
        <div key={s} className="look-group">
          <h4>{optionLabel(s)}</h4>
          <div className="look-themes" role="radiogroup" aria-label={optionLabel(s)}>
            {THEMES.map((theme) => {
              const palette = theme[s]
              if (!palette) return null
              const v = tokens(palette, s)
              const on = theme.id === a.theme && s === scheme
              return (
                <button key={theme.id} role="radio" aria-checked={on} className={`look-theme${on ? ' on' : ''}`} onClick={() => pick(theme, s)}>
                  <span className="look-sample" style={{ background: v['--window-bg'], color: v['--text-dim'] }} aria-hidden>
                    <span className="aa" style={{ color: v['--text'] }}>
                      Aa
                    </span>
                    <span className="chip" style={{ background: v['--accent-ring'], color: v['--accent'] }}>
                      @mate
                    </span>
                    <span className="pill" style={{ background: v['--accent'] }} />
                  </span>
                  {theme.name}
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </>
  )
}

/** The theme's own accent, then the six swatches. */
export function AccentSwatches({ look: { a, scheme, set } }: { look: Look }) {
  const own = shown(themeOf(a.theme), scheme).palette.accent
  const swatch = (accent: string | null, label: string) => (
    <button
      key={accent ?? 'own'}
      role="radio"
      aria-checked={a.accent === accent}
      aria-label={label}
      title={label}
      className={`swatch${a.accent === accent ? ' on' : ''}`}
      style={{ '--swatch': accent ?? own } as CSSProperties}
      onClick={() => set({ accent: accent as Appearance['accent'] })}
    />
  )
  return (
    <div className="look-swatches" role="radiogroup" aria-label={t('Accent')}>
      {swatch(null, t("The theme's own"))}
      {ACCENTS.map((c) => swatch(c, accentName(c)))}
    </div>
  )
}

export function LookAndFeel({ bridge }: { bridge: Bridge }) {
  const look = useLook(bridge)
  const { a, set, error } = look
  const choice = <K extends 'scheme' | 'style' | 'density'>(key: K, title: string, options: readonly Appearance[K][]) => (
    <section>
      <h3>{title}</h3>
      <div className="seg" role="radiogroup" aria-label={title}>
        {options.map((o) => (
          <button key={o} role="radio" aria-checked={a[key] === o} className={a[key] === o ? 'on' : ''} onClick={() => set({ [key]: o })}>
            {optionLabel(o)}
          </button>
        ))}
      </div>
    </section>
  )

  return (
    <div className="manage-body voice-settings look">
      <section>
        <h3>{t('Theme')}</h3>
        <ThemeTiles look={look} />
      </section>
      {choice('scheme', t('Color scheme'), SCHEMES)}
      {choice('style', t('Panel style'), STYLES)}
      {choice('density', t('Density'), DENSITIES)}
      {canBeTranslucent() && (
        <section>
          <div className="alerts-head">
            <h3>{t('Translucent window')}</h3>
            <label className="switch">
              <input type="checkbox" checked={a.translucent} onChange={(e) => set({ translucent: e.target.checked })} aria-label={t('Translucent window')} />
              <span />
            </label>
          </div>
          <small className="dim">{t('The desktop shows through faintly around your panels. Panels and settings stay solid.')}</small>
        </section>
      )}
      <section>
        <h3>{t('Accent')}</h3>
        <AccentSwatches look={look} />
      </section>
      {error && <div className="manage-error">{error}</div>}
    </div>
  )
}
