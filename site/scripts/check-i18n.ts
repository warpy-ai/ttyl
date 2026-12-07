// Checks the website's pt-BR translation (docs/I18N.md):
// - every string passed to t(), tx(), tr() or tn() has a pt-BR entry,
// - placeholders match and the catalog has no unused entries,
// - every t() call takes a plain literal,
// - every docs page has a pt-BR page with the same front matter keys.
// Run with `bun run check:i18n`.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import ptBR from '../src/i18n/pt-BR.ts'

const SRC = join(import.meta.dir, '../src')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === 'i18n' ? [] : files(p)
    return /\.(ts|tsx)$/.test(name) ? [p] : []
  })
}

const STR = String.raw`'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"`
const T = new RegExp(String.raw`(?<![\w.$])t[xr]?\(\s*(${STR})`, 'g')
const TN = new RegExp(String.raw`(?<![\w.$])tn\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*(${STR})\s*,\s*(${STR})`, 'g')
const LOOSE = /(?<![\w.$])t[xr]?\(\s*[`a-zA-Z_]/g
const LOOSE_TN = /(?<![\w.$])tn\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*(?:[`a-zA-Z_]|(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")\s*,\s*[`a-zA-Z_])/g
const FORBIDDEN_PT_BR = [/\bo usuário\b/i, /\bdeixe comigo\b/i]
const GLOSSARY_RULES: Array<{ en: RegExp; badPt: RegExp; why: string }> = [
  { en: /\basks?\b/i, badPt: /\bpedidos?\b/i, why: 'translate "ask" as "pergunta", not "pedido"' },
  { en: /\bmates?\b/i, badPt: /\b(?:companheiros?|colegas?)\b/i, why: 'translate "mate" as "parça", not "companheiro"/"colega"' },
  { en: /\bhosts?\b/i, badPt: /\b(?:anfitri(?:ão|ões)|hospedeiros?)\b/i, why: 'keep "host" as "host", not "anfitrião"/"hospedeiro"' },
]

const problems: string[] = []
const used = new Map<string, string>()
for (const f of files(SRC)) {
  if (f.endsWith('i18n.ts')) continue
  const src = readFileSync(f, 'utf8')
  const at = f.slice(SRC.length + 1)
  for (const m of src.matchAll(T)) used.set(eval(m[1]!) as string, at)
  for (const m of src.matchAll(TN)) {
    used.set(eval(m[1]!) as string, at)
    used.set(eval(m[2]!) as string, at)
  }
  for (const m of src.matchAll(LOOSE)) problems.push(`${at}:${src.slice(0, m.index).split('\n').length}: t() needs a plain string`)
  for (const m of src.matchAll(LOOSE_TN)) problems.push(`${at}:${src.slice(0, m.index).split('\n').length}: tn() needs plain strings`)
}

const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join()
for (const [en, at] of used) if (!(en in ptBR)) problems.push(`${at}: no pt-BR for ${JSON.stringify(en)}`)
for (const [en, pt] of Object.entries(ptBR)) {
  if (!used.has(en)) problems.push(`pt-BR.ts: unused entry ${JSON.stringify(en)}`)
  if (holes(en) !== holes(pt)) problems.push(`pt-BR.ts: placeholders differ in ${JSON.stringify(en)}`)
  if (FORBIDDEN_PT_BR.some((re) => re.test(pt))) problems.push(`pt-BR.ts: forbidden phrasing in ${JSON.stringify(en)} -> ${JSON.stringify(pt)}`)
  for (const rule of GLOSSARY_RULES) {
    if (rule.en.test(en) && rule.badPt.test(pt)) problems.push(`pt-BR.ts: ${rule.why} in ${JSON.stringify(en)} -> ${JSON.stringify(pt)}`)
  }
}

// Docs: each English page has a pt-BR page with the same front matter keys.
const DOCS = join(SRC, 'docs/content')
const keys = (md: string) => (/^---\n([\s\S]*?)\n---/.exec(md)?.[1] ?? '').split('\n').map((l) => l.split(':')[0]!.trim()).filter(Boolean).sort().join()
function heads(md: string): string[] {
  let fence = false
  return md.split('\n').filter((l) => {
    if (l.startsWith('```')) fence = !fence
    return !fence && /^#{1,6} /.test(l)
  })
}
for (const name of readdirSync(DOCS).filter((n) => n.endsWith('.md'))) {
  const pt = join(DOCS, 'pt-BR', name)
  let src: string
  try {
    src = readFileSync(pt, 'utf8')
  } catch {
    problems.push(`docs: no pt-BR/${name}`)
    continue
  }
  const en = readFileSync(join(DOCS, name), 'utf8')
  if (keys(src) !== keys(en)) problems.push(`docs: pt-BR/${name} front matter keys differ`)
  // Headings keep the English anchors: `## Título {#english-slug}`.
  const ph = heads(src)
  if (ph.length !== heads(en).length) problems.push(`docs: pt-BR/${name} has ${ph.length} headings, English has ${heads(en).length}`)
  for (const h of ph) if (!/\{#[a-z0-9-]+\}\s*$/.test(h)) problems.push(`docs: pt-BR/${name}: heading needs {#id}: ${h}`)
}
for (const name of readdirSync(join(DOCS, 'pt-BR'))) {
  if (!statSync(join(DOCS, name), { throwIfNoEntry: false })) problems.push(`docs: pt-BR/${name} has no English page`)
}

// Blog: each English post has a pt-BR post with the same front matter keys and headings.
const BLOG = join(SRC, 'blog/posts')
for (const name of readdirSync(BLOG).filter((n) => n.endsWith('.md'))) {
  let src: string
  try {
    src = readFileSync(join(BLOG, 'pt-BR', name), 'utf8')
  } catch {
    problems.push(`blog: no pt-BR/${name}`)
    continue
  }
  const en = readFileSync(join(BLOG, name), 'utf8')
  if (keys(src) !== keys(en)) problems.push(`blog: pt-BR/${name} front matter keys differ`)
  const ph = heads(src)
  if (ph.length !== heads(en).length) problems.push(`blog: pt-BR/${name} has ${ph.length} headings, English has ${heads(en).length}`)
  for (const h of ph) if (!/\{#[a-z0-9-]+\}\s*$/.test(h)) problems.push(`blog: pt-BR/${name}: heading needs {#id}: ${h}`)
}

if (problems.length) {
  console.error(problems.join('\n'))
  console.error(`\n${problems.length} i18n problem(s)`)
  process.exit(1)
}
console.log(`i18n ok: ${used.size} strings, ${readdirSync(join(DOCS, 'pt-BR')).length} pt-BR docs pages`)
