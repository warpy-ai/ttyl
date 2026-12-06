// "Look & feel" in settings (docs/DESIGN.md, "Theming"): the theme, built
// in or imported from a file, the color scheme, the panel style, the
// density, the translucent window and the accent. Each choice paints at
// once and is kept in ttyld.

import { useRef, useState, type CSSProperties } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { canBeTranslucent, setAppearance, useAppearance, useAskedScheme, usePaintedScheme } from '../lib/appearance.ts'
import {
  ACCENTS,
  DEFAULT_APPEARANCE,
  DENSITIES,
  MAX_THEME_FILE,
  MAX_THEME_NAME,
  SCHEMES,
  STYLES,
  ThemeRefused,
  parseThemeFile,
  shown,
  themeOf,
  themesOf,
  tokens,
  type Appearance,
  type Refusal,
  type Scheme,
  type Theme,
} from '../lib/theme.ts'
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
            {themesOf(a.themes).map((theme) => {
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
  const own = shown(themeOf(a.theme, a.themes), scheme).palette.accent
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

/** What is wrong with a theme file, in words. */
export function refusalText(r: Refusal): string {
  switch (r.why) {
    case 'too-big':
      return t('The file is over {n} KB. A theme file is a few lines of JSON.', { n: MAX_THEME_FILE / 1024 })
    case 'not-json':
      return t("This file isn't JSON.")
    case 'not-a-theme':
      return t('A theme file holds one object: an id, a name, and light, dark or both.')
    case 'unknown-scheme':
      return t("“{key}” isn't a scheme. A theme has light, dark or both.", { key: r.key })
    case 'missing':
      return t('The theme misses {key}.', { key: r.key })
    case 'bad-id':
      return t("The id “{id}” isn't up to 32 lowercase letters, digits and dashes.", { id: r.id })
    case 'built-in':
      return t('“{id}” is a built-in theme. Give yours another id.', { id: r.id })
    case 'long-name':
      return t('The name is longer than {n} characters.', { n: MAX_THEME_NAME })
    case 'not-a-palette':
      return t('{key} must hold bg, fg and accent.', { key: r.key })
    case 'unknown-token':
      return t("“{key}” isn't a token. A scheme has bg, fg and accent.", { key: r.key })
    case 'bad-colour':
      return t('{key} is {value}, not a #rrggbb colour.', { key: r.key, value: r.value })
    case 'no-palette':
      return t('The theme has no palette. Give it light, dark or both.')
  }
}

/**
 * Import: a theme file joins the tiles and is picked at once; a bad one is
 * refused with what is wrong. Removing the picked theme picks the default.
 */
function ImportTheme({ look: { a, set } }: { look: Look }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const load = async (file: File) => {
    setError(null)
    try {
      if (file.size > MAX_THEME_FILE) throw new ThemeRefused({ why: 'too-big' })
      const theme = parseThemeFile(await file.text())
      set({ theme: theme.id, accent: null, themes: [...a.themes.filter((x) => x.id !== theme.id), theme] })
    } catch (e) {
      setError(e instanceof ThemeRefused ? refusalText(e.refusal) : String((e as Error).message ?? e))
    }
  }
  const remove = (id: string) =>
    set({ themes: a.themes.filter((x) => x.id !== id), ...(a.theme === id ? { theme: DEFAULT_APPEARANCE.theme } : {}) })
  return (
    <>
      <div className="look-import">
        <button className="btn" onClick={() => input.current?.click()}>
          {t('Import theme…')}
        </button>
        <small className="dim">{t('A JSON file with an id, a name, and bg, fg and accent colours for light, dark or both.')}</small>
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void load(file)
          }}
        />
      </div>
      {a.themes.length > 0 && (
        <div className="look-imported">
          <small className="dim">{t('Imported')}</small>
          {a.themes.map((theme) => (
            <span key={theme.id} className="look-imported-theme">
              {theme.name}
              <button className="icon-btn" aria-label={t('Remove {name}', { name: theme.name })} title={t('Remove')} onClick={() => remove(theme.id)}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {error && <div className="manage-error">{error}</div>}
    </>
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
        <ImportTheme look={look} />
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
