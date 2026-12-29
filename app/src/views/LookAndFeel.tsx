// "Look & feel" in settings (docs/DESIGN.md, "Theming"): how the panels
// sit, a live preview of the painted theme, the dark and the light themes,
// built in or imported from a file, then the scheme and the accent. Each
// choice paints at once and is kept in ttyld.

import { useRef, useState, type CSSProperties } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { canBeTranslucent, setAppearance, useAppearance, useAskedScheme, usePaintedScheme } from '../lib/appearance.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import { readThemeFile } from '../lib/theme-files.ts'
import {
  ACCENTS,
  DEFAULT_APPEARANCE,
  DENSITIES,
  MAX_THEME_FILE,
  MAX_THEME_NAME,
  pickOf,
  SCHEMES,
  terminalColours,
  ThemeRefused,
  shown,
  themeOf,
  themesOf,
  tokens,
  type Appearance,
  type Refusal,
  type Scheme,
  type Slot,
  type TerminalColours,
  type Theme,
  type Token,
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
      return t("“{key}” isn't a token. A scheme has bg, fg and accent, and may set cursor, cursor_text, caret, selection, selection_text and ansi.", { key: r.key })
    case 'bad-colour':
      return t('{key} is {value}, not a #rrggbb colour.', { key: r.key, value: r.value })
    case 'bad-ansi':
      return t('{key} must list 16 #rrggbb colours.', { key: r.key })
    case 'no-palette':
      return t('The theme has no palette. Give it light, dark or both.')
  }
}

/**
 * A theme on a small window: tabs, two panes and the input line, spaced as
 * the panel style spaces them. With `paint` it paints that theme's tokens
 * and its scheme's signals on itself, not the window's.
 */
function Preview({ seamless, paint }: { seamless: boolean; paint?: { scheme: Scheme; vars: Record<string, string> } }) {
  return (
    <div className={`look-preview${seamless ? ' seamless' : ''}${paint ? ` look-${paint.scheme}` : ''}`} style={paint?.vars} aria-hidden>
      <div className="look-preview-tabs">
        <span className="on">ttyl</span>
        <span>lerio_front</span>
        <span>vcai</span>
        <span className="ask">{t('{n} needs you', { n: 1 })}</span>
      </div>
      <div className="look-preview-panes">
        <div>
          <p>
            <span className="mate-tile" style={{ '--t': tintVar(2) } as CSSProperties}>
              <Glyph slot={2} />
            </span>
            <b>eng</b>
            <span className="topic">{t('Merge method picker')}</span>
            <span className="when">{t('Done')} · 12:46</span>
          </p>
          <p>{t('The merge card has a method picker next to the button.')}</p>
          <p className="mono">
            bun test src <span className="accent">558/558</span>
          </p>
          <p className="look-preview-line">
            <span className="caret" />
            {t('Ask {name} a follow-up', { name: 'eng' })}
          </p>
        </div>
        <div>
          <p>
            <span className="mate-tile" style={{ '--t': tintVar(5) } as CSSProperties}>
              <Glyph slot={5} />
            </span>
            <b>sen-eng</b>
            <span className="topic">{t('Browser-core race')}</span>
            <span className="ask">{t('Asks to run {command}', { command: 'git push' })}</span>
          </p>
          <p>{t('Both PRs are fixed and handed off for re-review.')}</p>
          <p className="mono look-preview-ask">
            <span>$ git push origin ios-swipe-back</span>
            <span className="look-preview-btn">{t('Review the ask')}</span>
          </p>
        </div>
      </div>
      <p className="look-preview-k">{t('{key} the workspace', { key: keyLabel('Mod+K') })}</p>
    </div>
  )
}

/**
 * One scheme's themes as tiles, each a small window in cards painted in
 * that theme. The group the window paints is the active one.
 */
function ThemeGroup({ look: { a, scheme, pick }, s }: { look: Look; s: Scheme }) {
  const active = s === scheme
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
                <span className="look-tile-sample">
                  <Preview seamless={false} paint={{ scheme: s, vars: tokens(palette, s) }} />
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
 * The picked theme's cursor, caret and selection for one scheme, each its
 * own colour or what ttyl works out when the theme leaves it out (E6).
 */
function CursorAndSelection({ look: { a }, s, onScheme }: { look: Look; s: Scheme; onScheme(s: Scheme): void }) {
  const { scheme, palette } = shown(themeOf(pickOf(a, s), a.themes), s)
  const v = tokens(palette, scheme, a.accent)
  const rows: { slot: Slot; token: Token; title: string; hint: string; from: string }[] = [
    { slot: 'cursor', token: 'cursor', title: t('Cursor'), hint: t('Terminal cursor and the caret in every text box'), from: t('from accent') },
    { slot: 'cursor_text', token: 'cursor-text', title: t('Cursor text'), hint: t('The letter under a block cursor'), from: t('from ground') },
    { slot: 'caret', token: 'caret', title: t('Streaming caret'), hint: t('The bar after a reply that is still being written'), from: t('from accent') },
    { slot: 'selection', token: 'selection', title: t('Selection'), hint: t('Behind selected text in the terminal, replies and inputs'), from: t('from accent {n}%', { n: 28 }) },
    { slot: 'selection_text', token: 'text', title: t('Selected text'), hint: t('Selected text keeps its colour unless this is set'), from: t('unchanged') },
  ]
  return (
    <Section
      title={
        <span className="look-head">
          {t('Cursor & selection')}
          <Seg value={s} label={t('Cursor & selection')} options={(['dark', 'light'] as const).map((x) => ({ value: x, label: optionLabel(x) }))} onChange={onScheme} />
        </span>
      }
    >
      <Card className="look-slots">
        {rows.map((r) => {
          const own = palette[r.slot]
          return (
            <Row key={r.slot} title={r.title} hint={r.hint}>
              <span className="look-slot">
                {own ? <span className="mono">{own.toUpperCase()}</span> : <span>{r.from}</span>}
                <span className="look-chip" style={{ background: v['--card'] }} aria-hidden>
                  <span style={{ background: own ?? v[`--${r.token}`] }} />
                </span>
              </span>
            </Row>
          )
        })}
      </Card>
    </Section>
  )
}

/**
 * The terminal's 16 colours for one scheme: the theme's own, or ttyl's,
 * which the owner can pick for every theme.
 */
function TerminalColoursSection({ look: { a, set }, s }: { look: Look; s: Scheme }) {
  const { scheme, palette } = shown(themeOf(pickOf(a, s), a.themes), s)
  const c = terminalColours(palette, scheme, a.accent, a.terminal_colours)
  const ansi = [c.black, c.red, c.green, c.yellow, c.blue, c.magenta, c.cyan, c.white, c.brightBlack, c.brightRed, c.brightGreen, c.brightYellow, c.brightBlue, c.brightMagenta, c.brightCyan, c.brightWhite]
  const row = (label: string, from: number) => (
    <div className="look-ansi-row">
      <span>{label}</span>
      {ansi.slice(from, from + 8).map((colour, i) => (
        <span key={i} className="look-ansi" title={colour}>
          <span style={{ background: colour }} />
          <span className="mono">{from + i}</span>
        </span>
      ))}
    </div>
  )
  return (
    <Section
      title={
        <span className="look-head">
          {t('Terminal colours')}
          <Seg<TerminalColours>
            value={a.terminal_colours}
            label={t('Terminal colours')}
            options={[
              { value: 'theme', label: t("The theme's") },
              { value: 'ttyl', label: t('ttyl default') },
            ]}
            onChange={(terminal_colours) => set({ terminal_colours })}
          />
        </span>
      }
    >
      <Card className="look-ansi-card">
        {row(t('normal'), 0)}
        {row(t('bright'), 8)}
        <p className="set-note">
          {palette.ansi
            ? t("Sixteen colours for the shell, Run tabs and nvim. Background and text are the theme's ground and ink, so the terminal sits in the panel with no slab of its own.")
            : t("This theme has no terminal colours of its own, so the terminal uses ttyl's. Background and text are the theme's ground and ink.")}
        </p>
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
          hint={t('Ghostty and iTerm files bring their cursor, cursor text, selection and all 16 colours, and a ttyl theme in JSON brings all it sets. ttyl files it under Dark or Light by its background, next to the built-in themes.')}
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
  // The painted scheme until the owner looks at the other one.
  const [slotPick, setSlotPick] = useState<Scheme | null>(null)
  const slotScheme = slotPick ?? scheme

  return (
    <Page title={t('Look & feel')}>
      {error && <p className="set-error">{error}</p>}
      <Section title={t('Panels')}>
        <Card className="look-panels">
          <Row hint={t('How mates sit in the window. You can also switch from the title bar.')}>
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
      {/* The Mac's window shows each theme in its tile. */}
      <Section
        native={false}
        title={
          <>
            {t('Preview')} · <span className="look-on look-name">{themeOf(pickOf(a, scheme), a.themes).name}</span>
          </>
        }
      >
        <Preview seamless={a.style === 'seamless'} />
        <p className="set-note">{t('A theme sets the ground, surfaces, text and accent. Status colours stay the same in every theme: asks amber, errors red, working blue.')}</p>
      </Section>
      <ThemeGroup look={look} s="dark" />
      <ThemeGroup look={look} s="light" />
      <CursorAndSelection look={look} s={slotScheme} onScheme={setSlotPick} />
      <TerminalColoursSection look={look} s={slotScheme} />
      <ImportTheme look={look} />
      <Section title={t('Left out of a theme file')}>
        <p className="set-note">
          {t("Each colour is optional. Missing, it is worked out: cursor from the accent, cursor text from the ground, streaming caret from the accent, selection from the accent at 28%, selected text unchanged, and the 16 colours from ttyl's own dark or light set.")}
        </p>
      </Section>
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
