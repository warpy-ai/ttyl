// Settings (settings.css) stays legible in every built-in theme: the rules
// are read from the stylesheet and their colours worked out from the theme
// engine's tokens (lib/theme.ts), the same values the window paints.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { THEMES, contrast, parseHex, tokens, type Hex, type Palette, type Scheme } from './lib/theme.ts'

const css = (file: string) => readFileSync(join(import.meta.dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [css('styles.css'), css('settings.css')]
  .flatMap((src) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)])
  .map(([, sel, body]) => ({
    selectors: sel!.split(',').map((s) => s.trim()),
    decls: Object.fromEntries(
      body!
        .split(';')
        .map((d) => d.split(/:(.*)/s).map((x) => x.trim()))
        .filter(([k, v]) => k && v),
    ) as Record<string, string>,
  }))

/** The custom properties the scheme's `:root` and `.settings` set, later rules winning. */
function vars(scheme: Scheme): Record<string, string> {
  const applies = (s: string) => [':root', '.settings', `:root.${scheme}`, `:root.${scheme} .settings`].includes(s)
  return Object.assign({}, ...rules.filter((r) => r.selectors.some(applies)).map((r) => r.decls))
}

/** The declaration `prop` of the rule written for `selector` in this scheme, later rules winning. */
function decl(selector: string, prop: string, scheme: Scheme): string {
  let value: string | undefined
  for (const r of rules)
    for (const s of r.selectors) if ((s === selector || s === `:root.${scheme} ${selector}`) && r.decls[prop]) value = r.decls[prop]
  if (!value) throw new Error(`no ${prop} for ${selector}`)
  return value
}

type RGBA = [number, number, number, number]

/** A CSS colour as the window works it out: `var()`, hex, `rgba()` and `color-mix(in srgb, …)` of opaque colours. */
function resolve(value: string, env: Record<string, string>): RGBA {
  const v = value.trim()
  const ref = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(v)
  if (ref) {
    const found = env[ref[1]!] ?? ref[2]
    if (found === undefined) throw new Error(`unset ${ref[1]}`)
    return resolve(found, env)
  }
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*(.+)\)$/.exec(v)
  if (mix) {
    const [a, p, b] = [resolve(mix[1]!, env), +mix[2]! / 100, resolve(mix[3]!, env)]
    return a.map((x, i) => x * p + b[i]! * (1 - p)) as RGBA
  }
  const hex = parseHex(v)
  if (hex) return [...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), 1] as RGBA
  const rgba = /^rgba?\(([^)]+)\)$/.exec(v)
  if (rgba) {
    const [r, g, b, a = 1] = rgba[1]!.split(',').map(Number)
    return [r!, g!, b!, a]
  }
  throw new Error(`can't read ${v}`)
}

/** `top` painted over an opaque `under`. */
const over = (top: RGBA, under: RGBA): RGBA => [...top.slice(0, 3).map((c, i) => c * top[3] + under[i]! * (1 - top[3])), 1] as RGBA

const hexOf = (c: RGBA): Hex => `#${c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}` as Hex

/** Every built-in theme's palettes, dark and light, with their own accent. */
const own = THEMES.flatMap((t) =>
  (['dark', 'light'] as const).flatMap((scheme) => {
    const p: Palette | undefined = t[scheme]
    return p ? [{ name: `${t.name} ${scheme}`, scheme, env: { ...vars(scheme), ...tokens(p, scheme) } as Record<string, string> }] : []
  }),
)

/** `ink` on `ground`, each painted over the window's background. */
function ratio(ink: string, ground: string, env: Record<string, string>): number {
  const under = over(resolve(ground, env), resolve(env['--window-bg']!, env))
  return contrast(hexOf(over(resolve(ink, env), under)), hexOf(under))
}

describe('settings colours', () => {
  test('every built-in theme is checked, dark and light', () => {
    expect(new Set(own.map((l) => l.scheme))).toEqual(new Set(['dark', 'light']))
    expect(own.length).toBe(THEMES.reduce((n, t) => n + (t.dark ? 1 : 0) + (t.light ? 1 : 0), 0))
  })

  // WCAG 1.4.11: a control's state reads at 3:1.
  for (const [track, knob] of [
    ['.set-sw.on', '.set-sw.on::after'],
    ['.settings .switch input:checked + span', '.settings .switch input:checked + span::after'],
  ] as const)
    test(`an on switch's knob stands out from its track: ${knob}`, () => {
      const low = own
        .map(({ name, scheme, env }) => ({ name, ratio: ratio(decl(knob, 'background', scheme), decl(track, 'background', scheme), env) }))
        .filter((x) => x.ratio < 3)
      expect(low).toEqual([])
    })

  // WCAG 1.4.3: text at 4.5:1.
  test('danger text reads on its button, resting and hovered', () => {
    const low = own.flatMap(({ name, scheme, env }) =>
      ['.settings .btn', '.settings .btn:hover:not(:disabled)']
        .map((on) => ({ name, on, ratio: ratio(decl('.settings .btn.danger', 'color', scheme), decl(on, 'background', scheme), env) }))
        .filter((x) => x.ratio < 4.5),
    )
    expect(low).toEqual([])
  })

  test('the routine picker reads on the ask colour', () => {
    const low = own
      .map(({ name, scheme, env }) => ({
        name,
        ratio: ratio(decl('.settings .btn.set-rt-pick', 'color', scheme), decl('.settings .btn.set-rt-pick', 'background', scheme), env),
      }))
      .filter((x) => x.ratio < 4.5)
    expect(low).toEqual([])
  })
})
