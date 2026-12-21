// Every string the app passes to t() or tn() has a pt-BR entry with the
// same placeholders, and the catalog has nothing the app no longer uses.

import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import ptBR from './pt-BR.ts'
import { fill, match, setLocaleForTests, systemLocale, t, tn } from './index.ts'

const SRC = join(import.meta.dir, '../..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === 'i18n' ? [] : files(p)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : []
  })
}

const STR = String.raw`'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"`
const T = new RegExp(String.raw`(?<![\w.$])tx?\(\s*(${STR})`, 'g')
const TN = new RegExp(String.raw`(?<![\w.$])tn\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*(${STR})\s*,\s*(${STR})`, 'g')
// A t( or tn( whose text isn't a plain literal can't be checked (or found
// by a translator), so it is refused.
const LOOSE = /(?<![\w.$])tx?\(\s*[`a-zA-Z_]/g
const LOOSE_TN = /(?<![\w.$])tn\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*(?:[`a-zA-Z_]|(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")\s*,\s*[`a-zA-Z_])/g
const FORBIDDEN_PT_BR = [/\bo usuário\b/i, /\bdeixe comigo\b/i]
const GLOSSARY_RULES: Array<{ en: RegExp; badPt: RegExp; why: string }> = [
  { en: /\basks?\b/i, badPt: /\bpedidos?\b/i, why: 'translate "ask" as "pergunta", not "pedido"' },
  { en: /\bmates?\b/i, badPt: /\b(?:companheiros?|colegas?)\b/i, why: 'translate "mate" as "parça", not "companheiro"/"colega"' },
]

/** Every string the app translates, with where it is. */
function used(): Map<string, string> {
  const out = new Map<string, string>()
  for (const f of files(SRC)) {
    const src = readFileSync(f, 'utf8')
    const at = f.slice(SRC.length + 1)
    for (const m of src.matchAll(T)) out.set(eval(m[1]!) as string, at)
    for (const m of src.matchAll(TN)) {
      out.set(eval(m[1]!) as string, at)
      out.set(eval(m[2]!) as string, at)
    }
  }
  return out
}

const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('pt-BR catalog', () => {
  const strings = used()

  test('the app translates something', () => {
    expect(strings.size).toBeGreaterThan(50)
  })

  test('every string has a translation', () => {
    const missing = [...strings].filter(([en]) => !(en in ptBR)).map(([en, at]) => `${at}: ${en}`)
    expect(missing).toEqual([])
  })

  test('placeholders match', () => {
    const bad = Object.entries(ptBR)
      .filter(([en, pt]) => holes(en).join() !== holes(pt).join())
      .map(([en]) => en)
    expect(bad).toEqual([])
  })

  test('no unused entries', () => {
    const unused = Object.keys(ptBR).filter((en) => !strings.has(en))
    expect(unused).toEqual([])
  })

  test('every t() and tn() call uses plain literals', () => {
    const loose: string[] = []
    for (const f of files(SRC)) {
      const src = readFileSync(f, 'utf8')
      for (const re of [LOOSE, LOOSE_TN]) {
        for (const m of src.matchAll(re)) {
          const line = src.slice(0, m.index).split('\n').length
          loose.push(`${f.slice(SRC.length + 1)}:${line}`)
        }
      }
    }
    expect(loose).toEqual([])
  })

  test('pt-BR entries follow voice and product glossary rules', () => {
    const bad: string[] = []
    for (const [en, pt] of Object.entries(ptBR)) {
      if (FORBIDDEN_PT_BR.some((re) => re.test(pt))) bad.push(`${en} -> ${pt} (forbidden phrasing)`)
      for (const rule of GLOSSARY_RULES) {
        if (rule.en.test(en) && rule.badPt.test(pt)) bad.push(`${en} -> ${pt} (${rule.why})`)
      }
    }
    expect(bad).toEqual([])
  })
})

describe('i18n', () => {
  test('matches system languages', () => {
    expect(match('pt_BR')).toBe('pt-BR')
    expect(match('pt-PT')).toBe('pt-BR')
    expect(match('en-GB')).toBe('en')
    expect(match('fr')).toBeNull()
    expect(systemLocale(['fr-FR', 'pt-BR', 'en'])).toBe('pt-BR')
    expect(systemLocale(['de'])).toBe('en')
  })

  test('translates, fills and falls back', () => {
    expect(fill('{a} of {b}', { a: 1, b: 2 })).toBe('1 of 2')
    setLocaleForTests('pt-BR')
    expect(t('not a real string {x}', { x: 1 })).toBe('not a real string 1')
    setLocaleForTests('en')
    expect(tn(1, '{n} mate', '{n} mates')).toBe('1 mate')
    expect(tn(3, '{n} mate', '{n} mates')).toBe('3 mates')
  })

  test('a context tells one English word apart, and English drops it', () => {
    expect([t('Open'), t('verb|Open')]).toEqual(['Open', 'Open'])
    setLocaleForTests('pt-BR')
    expect([t('Open'), t('verb|Open')]).toEqual(['Aberto', 'Abrir'])
    setLocaleForTests('en')
  })
})
