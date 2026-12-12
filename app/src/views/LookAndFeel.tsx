// "Look & feel" in settings (docs/DESIGN.md, "Theming"): how the panels
// sit, a live preview of the painted theme, the dark and the light themes,
// built in or imported from a file, then the scheme and the accent. Each
// choice paints at once and is kept in ttyld.

import { useRef, useState, type CSSProperties } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { canBeTranslucent, setAppearance, useAppearance, useAskedScheme, usePaintedScheme } from '../lib/appearance.ts'
import { TINTS } from '../lib/glyphs.tsx'
import { readThemeFile } from '../lib/theme-files.ts'
import {
  ACCENTS,
  DEFAULT_APPEARANCE,
  DENSITIES,
  INPUTS,
  MAX_THEME_FILE,
  MAX_THEME_NAME,
  pickOf,
  SCHEMES,
  ThemeRefused,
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
import { keyLabel } from '../lib/keys.ts'
import { Card, Page, Row, Section, Seg, Switch } from '../components/SettingsKit.tsx'
import './inline.css'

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

type Option = Appearance['scheme'] | Appearance['style'] | Appearance['density'] | Appearance['input']

/** A scheme, style, density or input option's label. */
export function optionLabel(o: Option): string {
  const labels: Record<Option, string> = {
    auto: t('Auto'),
    light: t('Light'),
    dark: t('Dark'),
    cards: t('Cards'),
    seamless: t('Seamless'),
    comfortable: t('Comfortable'),
    compact: t('Compact'),
    docked: t('Docked'),
    inline: t('Inline'),
  }
  return labels[o]
}

/**
 * The appearance, and a pick that paints at once and is kept in ttyld.
 * A tile is the pick for its scheme's grid; it resets the accent, and with
 * a fixed scheme a tile in the other grid switches to that scheme.
 */
export function useLook(bridge: Bridge) {
  const a = useAppearance()
  const scheme = usePaintedScheme()
  const asked = useAskedScheme()
  const [error, setError] = useState<string | null>(null)
  const set = (change: Partial<Appearance>) => {
    setError(null)
    setAppearance(bridge, { ...a, ...change }).catch((e) => setError(String((e as Error).message ?? e)))
  }
  const pick = (theme: Theme, s: Scheme) =>
    set({ [s === 'dark' ? 'dark_theme' : 'light_theme']: theme.id, accent: null, ...(a.scheme === 'auto' || a.scheme === s ? {} : { scheme: s }) })
  return { a, scheme, asked, set, pick, error }
}

type Look = ReturnType<typeof useLook>

/** Onboarding's tiles: a row per scheme, each theme in every row it has a palette for. */
export function ThemeTiles({ look: { a, scheme, pick } }: { look: Look }) {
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
              const on = theme.id === pickOf(a, s) && s === scheme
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
  const own = shown(themeOf(pickOf(a, scheme), a.themes), scheme).palette.accent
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

/** The painted theme on a small window: tabs, two panes and the input bar, spaced as the panel style spaces them. */
function Preview({ seamless, inline }: { seamless: boolean; inline: boolean }) {
  return (
    <div className={`look-preview${seamless ? ' seamless' : ''}`} aria-hidden>
      <div className="look-preview-tabs">
        <span className="on">ttyl</span>
        <span>lerio_front</span>
        <span>vcai</span>
        <span className="ask">{t('{n} needs you', { n: 1 })}</span>
      </div>
      <div className="look-preview-panes">
        <div>
          <p>
            <b>eng</b>
            <span className="when">{t('Done')} · 12:46</span>
          </p>
          <p>{t('The merge card has a method picker next to the button.')}</p>
          <p className="mono">
            bun test src <span className="accent">558/558</span>
          </p>
          {inline && (
            <p className="look-preview-line">
              <span className="caret" />
              {t('Ask {name} a follow-up', { name: 'eng' })}
            </p>
          )}
        </div>
        <div>
          <p>
            <b>sen-eng</b>
            <span className="ask">{t('Asks to run {command}', { command: 'git push' })}</span>
          </p>
          <p>{t('Both PRs are fixed and handed off for re-review.')}</p>
          <p className="mono">$ git push origin ios-swipe-back</p>
        </div>
      </div>
      {inline ? (
        <p className="look-preview-k">{t('{key} the workspace', { key: keyLabel('Mod+K') })}</p>
      ) : (
        <div className="look-preview-bar">
          <span>{t('Message {name}…', { name: 'eng' })}</span>
          <span className="caret" />
        </div>
      )}
    </div>
  )
}

/**
 * One scheme's themes as tiles: the ground with "Aa" in the text colour, a
 * `~/` prompt on a card with the accent as its caret, and the accent with
 * the mates' colours. The group the window paints is the active one.
 */
function ThemeGroup({ look: { a, scheme, pick }, s }: { look: Look; s: Scheme }) {
  const active = s === scheme
  const mates = TINTS.slice(1, 6).map((x) => x[s])
  return (
    <Section
      title={
        <>
          {optionLabel(s)}
          {active && <span className="look-on"> · {t('Active')}</span>}
        </>
      }
    >
      <Card className="look-grid">
        <div role="radiogroup" aria-label={optionLabel(s)}>
          {themesOf(a.themes).map((theme) => {
            const palette = theme[s]
            if (!palette) return null
            const v = tokens(palette, s)
            const on = theme.id === pickOf(a, s)
            return (
              <button
                key={theme.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={theme.name}
                className={`look-tile${on ? ' on' : ''}`}
                onClick={() => pick(theme, s)}
              >
                <span className="look-tile-sample" style={{ background: v['--window-bg'] }} aria-hidden>
                  <span className="look-tile-top">
                    <span style={{ color: v['--text'] }}>Aa</span>
                    <span className="look-tile-chip" style={{ background: v['--card'], color: v['--text-dim'] }}>
                      ~/
                      <span style={{ background: v['--accent'] }} />
                    </span>
                  </span>
                  <span className="look-tile-dots">
                    {(theme.dots ?? [v['--accent'], ...mates]).map((c, i) => (
                      <span key={i} style={{ background: c }} />
                    ))}
                  </span>
                </span>
                {theme.name}
              </button>
            )
          })}
        </div>
      </Card>
    </Section>
  )
}

/**
 * Import: a Ghostty, iTerm or ttyl theme file joins its group and is picked
 * at once; a bad one is refused with what is wrong. Removing the picked
 * theme picks the default.
 */
function ImportTheme({ look: { a, set } }: { look: Look }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const load = async (file: File) => {
    setError(null)
    try {
      if (file.size > MAX_THEME_FILE) throw new ThemeRefused({ why: 'too-big' })
      const theme = readThemeFile(file.name, await file.text())
      const s: Scheme = theme.dark ? 'dark' : 'light'
      set({ [s === 'dark' ? 'dark_theme' : 'light_theme']: theme.id, accent: null, themes: [...a.themes.filter((x) => x.id !== theme.id), theme] })
    } catch (e) {
      setError(e instanceof ThemeRefused ? refusalText(e.refusal) : String((e as Error).message ?? e))
    }
  }
  const remove = (id: string) =>
    set({
      themes: a.themes.filter((x) => x.id !== id),
      ...(a.dark_theme === id ? { dark_theme: DEFAULT_APPEARANCE.dark_theme } : {}),
      ...(a.light_theme === id ? { light_theme: DEFAULT_APPEARANCE.light_theme } : {}),
    })
  return (
    <Section title={t('Import')}>
      <Card>
        <Row
          className="look-import"
          title={t('Import a theme file')}
          hint={t('Ghostty and iTerm colour files, or a ttyl theme in JSON. ttyl files it under Dark or Light by its background, next to the built-in themes.')}
        >
          <button type="button" className="btn" onClick={() => input.current?.click()}>
            {t('Import…')}
          </button>
          <input
            ref={input}
            type="file"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void load(file)
            }}
          />
        </Row>
        {a.themes.map((theme) => (
          <Row key={theme.id} title={theme.name} hint={(['dark', 'light'] as const).filter((s) => theme[s]).map(optionLabel).join(' · ')}>
            <button type="button" className="btn" aria-label={t('Remove {name}', { name: theme.name })} onClick={() => remove(theme.id)}>
              {t('Remove')}
            </button>
          </Row>
        ))}
      </Card>
      {error && <p className="set-error">{error}</p>}
    </Section>
  )
}

export function LookAndFeel({ bridge }: { bridge: Bridge }) {
  const look = useLook(bridge)
  const { a, scheme, set, error } = look

  return (
    <Page title={t('Look & feel')}>
      {error && <p className="set-error">{error}</p>}
      <Section title={t('Panels')}>
        <Card className="look-panels">
          <Row hint={t('How mates sit in the window.')}>
            <Seg
              value={a.style}
              label={t('Panel style')}
              options={[
                { value: 'seamless', label: t('Seamless splits') },
                { value: 'cards', label: t('Soft cards') },
              ]}
              onChange={(style) => set({ style })}
            />
          </Row>
        </Card>
      </Section>
      <Section title={t('Input')}>
        <Card className="look-input">
          <Row
            hint={
              a.input === 'inline'
                ? t('Panels run to the bottom edge. You type inline at the end of a panel, and {key} opens a bar for the workspace.', { key: keyLabel('Mod+K') })
                : t('Where you type. Docked keeps the bar under your panels.')
            }
          >
            <Seg value={a.input} label={t('Input')} options={INPUTS.map((i) => ({ value: i, label: optionLabel(i) }))} onChange={(input) => set({ input })} />
          </Row>
        </Card>
      </Section>
      <Section
        title={
          <>
            {t('Preview')} · <span className="look-on look-name">{themeOf(pickOf(a, scheme), a.themes).name}</span>
          </>
        }
      >
        <Preview seamless={a.style === 'seamless'} inline={a.input === 'inline'} />
        <p className="set-note">{t('A theme sets the ground, surfaces, text and accent. Status colours stay the same in every theme: asks amber, errors red, working blue.')}</p>
      </Section>
      <ThemeGroup look={look} s="dark" />
      <ThemeGroup look={look} s="light" />
      <ImportTheme look={look} />
      <Section title={t('Window')}>
        <Card className="look-window">
          <Row title={t('Color scheme')} hint={t('Auto follows the system.')}>
            <Seg value={a.scheme} label={t('Color scheme')} options={SCHEMES.map((s) => ({ value: s, label: optionLabel(s) }))} onChange={(s) => set({ scheme: s })} />
          </Row>
          <Row title={t('Accent')} hint={t('Picking a theme brings back its own.')}>
            <AccentSwatches look={look} />
          </Row>
          <Row title={t('Density')}>
            <Seg value={a.density} label={t('Density')} options={DENSITIES.map((d) => ({ value: d, label: optionLabel(d) }))} onChange={(density) => set({ density })} />
          </Row>
          {canBeTranslucent() && (
            <Row title={t('Translucent window')} hint={t('The desktop shows through faintly around your panels. Panels and settings stay solid.')}>
              <Switch on={a.translucent} onChange={(translucent) => set({ translucent })} label={t('Translucent window')} />
            </Row>
          )}
        </Card>
      </Section>
    </Page>
  )
}
