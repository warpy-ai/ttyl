// The languages the website and docs speak (docs/I18N.md). English is the
// source text and the key; pt-BR is a catalog keyed by it, so a missing
// entry shows English instead of failing.
//
// The language lives in the path: `/…` is English, `/pt-BR/…` Brazilian
// Portuguese. On the first visit a Portuguese browser is sent to /pt-BR/;
// picking a language in the header remembers it.

import { Fragment, createElement, type ReactNode } from 'react'
import ptBR from './i18n/pt-BR.ts'

export type Locale = 'en' | 'pt-BR'

/** Every language, in the order the switch lists them. */
export const LOCALES: { tag: Locale; name: string; short: string }[] = [
  { tag: 'en', name: 'English', short: 'EN' },
  { tag: 'pt-BR', name: 'Português (Brasil)', short: 'PT' },
]

const CATALOGS: Record<Locale, Record<string, string>> = { en: {}, 'pt-BR': ptBR }
const PREFIX: Record<Locale, string> = { en: '', 'pt-BR': '/pt-BR' }
const KEY = 'ttyl.language'

/** The language a path is in. */
export function localeOf(path: string): Locale {
  return path === '/pt-BR' || path.startsWith('/pt-BR/') ? 'pt-BR' : 'en'
}

/** A path without its language prefix: `/pt-BR/docs/x/` → `/docs/x/`. */
export function stripLocale(path: string): string {
  const l = localeOf(path)
  const rest = path.slice(PREFIX[l].length)
  return rest.startsWith('/') ? rest : `/${rest}`
}

/** `path` (an English path such as `/docs/inbox/`) in language `l`. */
export function pathIn(l: Locale, path: string): string {
  return `${PREFIX[l]}${path}`
}

export const locale: Locale = typeof location === 'undefined' ? 'en' : localeOf(location.pathname)

if (typeof document !== 'undefined') document.documentElement.lang = locale

/** An English path such as `/docs/` in the page's language. */
export function href(path: string): string {
  return pathIn(locale, path)
}

/** The closest language the site speaks to a browser tag. */
export function match(tag: string): Locale {
  return tag.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'
}

/**
 * First visit with no choice saved: a Portuguese browser goes to the
 * same page in pt-BR. Runs before the app renders.
 */
export function firstVisit() {
  try {
    if (localStorage.getItem(KEY)) return
  } catch {
    return
  }
  const wanted = match(navigator.languages?.[0] ?? navigator.language ?? 'en')
  if (wanted !== locale && wanted !== 'en') location.replace(pathIn(wanted, stripLocale(location.pathname)) + location.search + location.hash)
}

/** The header's switch: remember the choice and open this page in `l`. */
export function switchTo(l: Locale) {
  try {
    localStorage.setItem(KEY, l)
  } catch {
    /* private window: the path still carries the language */
  }
  location.assign(pathIn(l, stripLocale(location.pathname)) + location.hash)
}

/** Fills `{name}` placeholders. */
export function fill(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

/** `en` in the page's language. */
export function t(en: string, vars?: Record<string, string | number>): string {
  return fill(CATALOGS[locale][en] ?? en, vars)
}

/** `one` when n is 1, else `other`, with `{n}` filled in. */
export function tn(n: number, one: string, other: string, vars?: Record<string, string | number>): string {
  return t(n === 1 ? one : other, { n, ...vars })
}

/** `en` with placeholders filled by React nodes. */
export function tx(en: string, nodes: Record<string, ReactNode>): ReactNode {
  const parts = t(en).split(/(\{\w+\})/)
  return createElement(
    Fragment,
    null,
    ...parts.map((p, i) => {
      const m = /^\{(\w+)\}$/.exec(p)
      return createElement(Fragment, { key: i }, m && m[1]! in nodes ? nodes[m[1]!] : p)
    }),
  )
}
