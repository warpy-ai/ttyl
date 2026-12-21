// The languages ttyl speaks (docs/I18N.md). English is the source text and
// the key: `t('Close')`, `t('{name} needs a yes', { name })`,
// `tn(n, '{n} mate', '{n} mates')`. Other languages are catalogs keyed by
// the English, so a missing entry shows English instead of breaking. The
// test next to this file fails when a string has no pt-BR entry.
//
// The language is fixed for a page's life: changing it reloads every
// window, so module-level labels can call `t` too.

import { createElement, Fragment, type ReactNode } from 'react'
import ptBR from './pt-BR.ts'

export type Locale = 'en' | 'pt-BR'
/** What the owner picked: a language, or whatever macOS is set to. */
export type LanguageChoice = 'system' | Locale

export const LOCALES: { tag: Locale; name: string }[] = [
  { tag: 'en', name: 'English' },
  { tag: 'pt-BR', name: 'Português (Brasil)' },
]

const CATALOGS: Record<Locale, Record<string, string> | null> = { en: null, 'pt-BR': ptBR }

export const LANGUAGE_KEY = 'ttyl.language'

declare global {
  interface Window {
    /** Set by the Tauri shell: the saved choice and macOS's languages. */
    __TTYL_LANG__?: { choice?: string; system?: string[] }
  }
}

/** The closest language ttyl speaks: any Portuguese is pt-BR, the rest English. */
export function match(tag: string | undefined | null): Locale | null {
  const t = (tag ?? '').trim().toLowerCase().replace('_', '-')
  if (t === 'pt' || t.startsWith('pt-')) return 'pt-BR'
  if (t === 'en' || t.startsWith('en-')) return 'en'
  return null
}

export function isChoice(v: unknown): v is LanguageChoice {
  return v === 'system' || LOCALES.some((l) => l.tag === v)
}

/** The first of the system's languages ttyl speaks, else English. */
export function systemLocale(langs: readonly string[] = systemLanguages()): Locale {
  for (const l of langs) {
    const m = match(l)
    if (m) return m
  }
  return 'en'
}

function systemLanguages(): readonly string[] {
  if (typeof window === 'undefined') return []
  const fromShell = window.__TTYL_LANG__?.system
  if (fromShell?.length) return fromShell
  return typeof navigator !== 'undefined' ? (navigator.languages ?? [navigator.language]) : []
}

export function languageChoice(): LanguageChoice {
  try {
    const v = localStorage.getItem(LANGUAGE_KEY)
    if (isChoice(v)) return v
  } catch {
    // No storage (private window, tests): fall through.
  }
  const fromShell = typeof window !== 'undefined' ? window.__TTYL_LANG__?.choice : undefined
  return isChoice(fromShell) ? fromShell : 'system'
}

export function resolve(choice: LanguageChoice): Locale {
  return choice === 'system' ? systemLocale() : choice
}

/** The language this page speaks. */
export let locale: Locale = resolve(languageChoice())
let catalog = CATALOGS[locale]

/** For tests: switch the language without a reload. */
export function setLocaleForTests(l: Locale) {
  locale = l
  catalog = CATALOGS[l]
}

export type Vars = Record<string, string | number>

export function fill(template: string, vars?: Vars): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all))
}

/** `en` in the page's language, with `{name}` placeholders filled in. */
/**
 * A key may start with a lowercase context, `verb|Open`, when one English
 * word needs two translations; English drops the context.
 */
export function t(en: string, vars?: Vars): string {
  return fill(catalog?.[en] ?? en.replace(/^[a-z]+\|/, ''), vars)
}

/** `one` or `other` by `n`, in the page's language; `{n}` is the count. */
export function tn(n: number, one: string, other: string, vars?: Vars): string {
  return t(n === 1 ? one : other, { n, ...vars })
}

/**
 * `en` in the page's language with `{name}` placeholders filled by React
 * nodes, for sentences with code or links inside:
 * `tx('Add {key} to {file}', { key: <code>KEY</code>, file })`.
 */
export function tx(en: string, nodes: Record<string, ReactNode>): ReactNode {
  const parts: ReactNode[] = []
  const text = catalog?.[en] ?? en
  let last = 0
  for (const m of text.matchAll(/\{(\w+)\}/g)) {
    parts.push(text.slice(last, m.index))
    parts.push(m[1]! in nodes ? nodes[m[1]!] : m[0])
    last = m.index! + m[0].length
  }
  parts.push(text.slice(last))
  return createElement(Fragment, null, ...parts)
}

/** Numbers, dates and times the way the page's language writes them. */
export function num(n: number): string {
  return n.toLocaleString(locale)
}

/**
 * Saves the owner's pick and reloads this window. The shell (via
 * `apply`) saves it too, rebuilds the menu bar menu, tells ttyld and
 * reloads the other windows.
 */
export async function setLanguageChoice(choice: LanguageChoice, apply?: (c: LanguageChoice) => Promise<void>) {
  try {
    localStorage.setItem(LANGUAGE_KEY, choice)
  } catch {
    // Without storage the shell's copy still applies after the reload.
  }
  try {
    await apply?.(choice)
  } finally {
    if (resolve(choice) !== locale) location.reload()
  }
}

if (typeof document !== 'undefined') document.documentElement.lang = locale
