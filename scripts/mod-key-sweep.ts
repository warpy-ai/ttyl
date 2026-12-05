// Moves app/src off Mac key glyphs, so ttyl's keys work on Linux and Windows.
//
//   bun scripts/mod-key-sweep.ts          rewrite, then check
//   bun scripts/mod-key-sweep.ts --check  check only
//
// Keys are written `Alt+Mod+A` (lib/keys.ts) and shown with `keyLabel`:
// ⌥⌘A on a Mac, Ctrl+Alt+A elsewhere. The sweep
//   - rewrites the key table's keys and labels in that notation,
//   - turns each glyph chord in a t() string into a placeholder filled by
//     keyLabel, and renames the pt-BR entry to match,
//   - turns <kbd>⌘T</kbd> and title="⌘S" into keyLabel calls,
//   - rewrites ⌘ chords in comments as Mod+K.
// Every label it writes must read on a Mac exactly as the glyphs did, which
// the check proves with keyLabel itself. It is safe to run twice.

import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const SRC = join(ROOT, 'app/src')
const KEYS_TS = join(SRC, 'lib/keys.ts')
const PT_BR = join(SRC, 'lib/i18n/pt-BR.ts')

const MOD: Record<string, string> = { '⌘': 'Mod', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' }
const KEY: Record<string, string> = { '⏎': 'Enter', '⌫': 'Backspace', '⇥': 'Tab' }
/** A chord in glyphs: modifiers, then at most one key. */
const CHORD = /([⌘⌃⌥⇧]+)(Space|Tab|[A-Z0-9`.[\],/]|[⏎⌫⇥↑↓←→])?/g
/** A key with no modifier, as the table writes it. */
const LONE = /^[⏎⌫⇥]$|^⇧⇥$/

/** Every label written, with the glyphs it stands for: the check reads each back. */
const written: Array<[words: string, glyphs: string]> = []

function words(mods: string, key?: string): string {
  const m = [...mods].map((g) => MOD[g]!)
  return key === undefined ? m.join('+') : [...m, KEY[key] ?? key].join('+')
}

/** ⌘ chords as words, for comments and the table's labels: `⌥⌘1` is `Alt+Mod+1`. */
function prose(s: string): string {
  return s.replace(CHORD, (all, mods: string, key: string | undefined, at: number) => {
    if (!mods.includes('⌘')) return all
    // "⌘number", "⌘{k}": the modifiers go before a word.
    return words(mods, key) + (key === undefined && /^[\w{]/.test(s.slice(at + all.length)) ? '+' : '')
  })
}

/** A key of the table in words: `⌘⇧W` is `Mod+Shift+W`, `⏎` is `Enter`. */
function tableKey(k: string): string {
  const m = new RegExp(`^${CHORD.source}$`).exec(k)
  const w = LONE.test(k) ? (k === '⇧⇥' ? 'Shift+Tab' : KEY[k]!) : m ? words(m[1]!, m[2]) : k
  if (w !== k) written.push([w, k])
  return w
}

const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/**
 * A t() string's chords as placeholders: `Inbox (⌘B)` is `Inbox ({key})`
 * with `key: keyLabel('Mod+B')`. A modifier before "-click" or " keys" is
 * itself (`{mod}`), and one before a word stays a prefix, so the word stays
 * the translator's: `{mod}number` is ⌘number or Ctrl+number, `{ctrl}Tab` is
 * ⌃Tab or Ctrl+Tab.
 */
function holes(text: string): { text: string; vars: Array<[name: string, words: string]>; chords: Array<[glyphs: string, hole: string]> } {
  const vars: Array<[string, string]> = []
  const chords: Array<[string, string]> = []
  const taken = new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))
  const name = (base: string) => {
    let n = base
    for (let i = 2; taken.has(n); i++) n = `${base}${i}`
    taken.add(n)
    return n
  }
  const out = text.replace(CHORD, (all, mods: string, key: string | undefined, at: number) => {
    const known = chords.find(([g]) => g === all)
    if (known) return known[1]
    const prefix = key === 'Tab' || (key === undefined && /^[a-z]/.test(text.slice(at + all.length)))
    const w = prefix ? `${words(mods)}+` : words(mods, key)
    const hole = `{${name(key === undefined || prefix ? MOD[mods[0]!]!.toLowerCase() : 'key')}}`
    const rest = prefix && key ? key : ''
    written.push([w, prefix ? mods : all])
    vars.push([hole.slice(1, -1), w])
    chords.push([all, hole + rest])
    return hole + rest
  })
  return { text: out, vars, chords }
}

/** Explicit edits the patterns can't make: keys that are numbers at run time, and demo text. */
const BY_HAND: Array<[file: string, from: string, to: string]> = [
  ['views/Bar.tsx', "t('No mate on ⌘{k} in {project}.', { k, project:", "t('No mate on {key} in {project}.', { key: hint('mate', k - 1)!, project:"],
  ['views/Box.tsx', "t('⌘{k} addresses {name} from anywhere in this project', { k: mateKey,", "t('{key} addresses {name} from anywhere in this project', { key: hint('mate', mateKey - 1)!,"],
  ['views/Box.tsx', '              ⌘{mateKey}\n', "              {hint('mate', mateKey - 1)}\n"],
  ['views/Box.tsx', "t('Press {n} here, or ⌥{n} in the input bar', { n: i + 1 })", "t('Press {n} here, or {key} in the input bar', { n: i + 1, key: hint('ask-option', i)! })"],
  ['lib/inbox.ts', "t('⌘{n} opens', { n: number })", "t('{key} opens', { key: hint('mate', number - 1)! })"],
  ['lib/inbox.ts', "import { t, locale } from './i18n/index.ts'\n", "import { t, locale } from './i18n/index.ts'\nimport { hint } from './keys.ts'\n"],
  ['lib/demo-pulls.ts', "'Adds the inbox stack (⌘0) and the pill island.'", "'Adds the inbox stack and the pill island.'"],
  ['lib/keys.ts', 'DIGITS.map((d) => `⌘${d}`)', "digits('Mod+')"],
  ['lib/keys.ts', "digits('⌥⌘')", "digits('Alt+Mod+')"],
  ['lib/keys.ts', "digits('⌥')", "digits('Alt+')"],
  ['lib/keys.ts', '/** A key in Markdown code: ⌘` needs a double fence. */', '/** A key in Markdown code: Mod+` needs a double fence. */'],
  ['lib/keys.ts', '/** The keys as SPEC shows them: a run of digits reads `⌘1` to `⌘9`. */', '/** The keys as SPEC shows them: a run of digits reads `Mod+1` to `Mod+9`. */'],
  ['views/Bar.tsx', 'its ⌘ key in project `n`, without the ⌘. */', 'its Mod key in project `n`, without the Mod. */'],
  ['views/Bar.tsx', "// ⌘⏎ sends to the background (t3code's key): nothing opens.", '// Mod+Enter sends to the background: nothing opens.'],
  // The raw `metaKey` reads: each asks whether the mod key is down.
  ['views/TerminalView.tsx', '    // ⌘ shortcuts belong to the window (⌘1–9, ⌘T…), not the program.\n    t.attachCustomKeyEventHandler((e) => !e.metaKey)', '    // The window\'s shortcuts (Mod+1–9, Mod+T…) skip the program; off a Mac\n    // it keeps the Ctrl keys a terminal needs (lib/keys.ts, `toProgram`).\n    t.attachCustomKeyEventHandler(toProgram)'],
  ['views/Workspaces.tsx', 'useMetaHold', 'useModHold'],
  ['views/Workspaces.tsx', '    if (e.metaKey) {\n', '    if (modDown(e)) {\n'],
  ['views/NewWorkspace.tsx', "if (e.key === 'Enter' && e.metaKey) {", "if (e.key === 'Enter' && modDown(e)) {"],
  ['views/Box.tsx', '{ meta: e.metaKey })', '{ meta: modDown(e) })'],
  ['views/WorkspaceFields.tsx', "e.key === 'Enter' && !e.metaKey && open", "e.key === 'Enter' && !modDown(e) && open"],
  // On a Mac this one took ⌃⏎ as well as ⌘⏎, and still does.
  ['components/PullTab.tsx', "(e.metaKey || e.ctrlKey) && text.trim()", '(modDown(e) || e.ctrlKey) && text.trim()'],
  ['components/PluginsSubmenu.tsx', '!e.metaKey && !e.ctrlKey && !e.altKey', '!modDown(e) && !e.ctrlKey && !e.altKey'],
  ['components/DocEditor.tsx', 'typingIn(e.target) || e.metaKey || e.ctrlKey', 'typingIn(e.target) || modDown(e) || e.ctrlKey'],
  ['components/DocEditor.tsx', "if (e.metaKey && (e.key === 's'", "if (modDown(e) && (e.key === 's'"],
  ['components/rare/streaming-response.tsx', 'target.open({ meta: e.metaKey })', 'target.open({ meta: modDown(e) })'],
]
const PT_BY_HAND: Array<[from: string, to: string]> = [
  ["'⌘{n} opens': '⌘{n} abre',", "'{key} opens': '{key} abre',"],
  ["'⌘{k} addresses {name} from anywhere in this project': '⌘{k} chama {name} de qualquer lugar deste projeto',", "'{key} addresses {name} from anywhere in this project': '{key} chama {name} de qualquer lugar deste projeto',"],
  ["'Press {n} here, or ⌥{n} in the input bar': 'Aperte {n} aqui, ou ⌥{n} na barra',", "'Press {n} here, or {key} in the input bar': 'Aperte {n} aqui, ou {key} na barra',"],
  ["'No mate on ⌘{k} in {project}.': 'Nenhum parça no ⌘{k} em {project}.',", "'No mate on {key} in {project}.': 'Nenhum parça no {key} em {project}.',"],
]

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (name.startsWith('._')) return []
    if (statSync(p).isDirectory()) return name === 'i18n' ? [] : files(p)
    return /\.(ts|tsx|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : []
  })
}

const STR = String.raw`'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"`
const T_CALL = new RegExp(String.raw`(?<![\w.$])(tx?)\(\s*(${STR})`, 'g')
const COMMENT = /^\s*(\/\/|\*|\/\*|\{\/\*)/

/** t('…') strings with chords: the string and its vars. Returns the strings renamed. */
function sweepT(src: string, renames: Map<string, { to: string; chords: Array<[string, string]> }>): string {
  let out = ''
  let last = 0
  for (const m of src.matchAll(T_CALL)) {
    const lit = m[2]!
    const value = (0, eval)(lit) as string
    if (!/[⌘⌃⌥⇧]/.test(value)) continue
    const h = holes(value)
    const at = m.index! + m[0].length
    const rest = src.slice(at)
    const vars = h.vars.map(([n, w]) => `${n}: keyLabel(${q(w)})`).join(', ')
    let tail: string
    let skip: number
    if (/^\s*\)/.test(rest)) {
      tail = `, { ${vars} }`
      skip = 0
    } else {
      const open = /^\s*,\s*\{\s*/.exec(rest)
      if (!open) throw new Error(`t() with vars that aren't an object literal: ${value}`)
      tail = `, { ${vars}, `
      skip = open[0].length
    }
    out += src.slice(last, m.index!) + `${m[1]}(${q(h.text)}${tail}`
    last = at + skip
    renames.set(value, { to: h.text, chords: h.chords })
  }
  return out + src.slice(last)
}

/** <kbd>⌘T</kbd>, <b>⌘O</b> and title="⌘S": a keyLabel call. */
function sweepJsx(src: string): string {
  const one = (s: string) => {
    const m = new RegExp(`^${CHORD.source}$`).exec(s)
    if (!m) return null
    const w = words(m[1]!, m[2])
    written.push([w, s])
    return `{keyLabel(${q(w)})}`
  }
  return src
    .replace(/(<(kbd|b)\b[^>]*>)([⌘⌃⌥⇧][^<{]*)(<\/\2>)/g, (all, open, _tag, body: string, close) => {
      const l = one(body)
      return l ? `${open}${l}${close}` : all
    })
    .replace(/(\s(?:title|aria-label)=)"([⌘⌃⌥⇧][^"]*)"/g, (all, attr, body: string) => {
      const l = one(body)
      return l ? `${attr}${l}` : all
    })
}

/** ⌘ chords in comments, and in the comment part of a line of code. */
function sweepComments(src: string, css: boolean): string {
  return src
    .split('\n')
    .map((line) => {
      if (!line.includes('⌘')) return line
      if (css || COMMENT.test(line)) return prose(line)
      const c = line.search(/\s\/\/\s/)
      return c >= 0 ? line.slice(0, c) + prose(line.slice(c)) : line
    })
    .join('\n')
}

/** The table's keys and labels, inside `export const KEYS = [ … ]`. */
function sweepTable(src: string): string {
  const a = src.indexOf('export const KEYS = [')
  const b = src.indexOf('] as const satisfies readonly KeyDef[]')
  const block = src
    .slice(a, b)
    .split('\n')
    .map((line) =>
      line
        .replace(new RegExp(String.raw`keys: \[((?:${STR}|[^\]'"])*)\]`), (_all, list: string) => `keys: [${list.replace(new RegExp(STR, 'g'), (lit) => q(tableKey((0, eval)(lit) as string)))}]`)
        .replace(/label: ('(?:\\.|[^'\\])*')/, (_all, lit: string) => `label: ${q(prose((0, eval)(lit) as string))}`)
        .replace(/^(\s*\/\/.*)$/, (c) => prose(c)),
    )
    .join('\n')
  return src.slice(0, a) + block + src.slice(b)
}

/**
 * lib/keys.ts's functions the file now uses, added to its import from
 * there (in order, before any `type`), or as a new import after its i18n
 * import or else its last one.
 */
function importKeys(src: string, file: string): string {
  const imp = /import \{([^}]*)\} from '((?:\.\.?\/)+(?:lib\/)?keys\.ts)'/.exec(src)
  const have = imp ? imp[1]!.split(',').map((s) => s.trim()).filter(Boolean) : []
  const need = ['keyLabel', 'modDown', 'toProgram'].filter((n) => !have.includes(n) && new RegExp(String.raw`(?<![.\w])${n}\b`).test(src))
  if (!need.length) return src
  if (imp) {
    for (const n of need) {
      let at = have.findIndex((h) => h.startsWith('type ') || h.localeCompare(n, 'en', { sensitivity: 'base' }) > 0)
      if (at < 0) at = have.length
      have.splice(at, 0, n)
    }
    return src.replace(imp[0], `import { ${have.join(', ')} } from '${imp[2]}'`)
  }
  let rel = relative(dirname(file), KEYS_TS)
  if (!rel.startsWith('.')) rel = `./${rel}`
  const after = /^import [^\n]*from '[^']*i18n\/index\.ts'\n/m.exec(src) ?? [...src.matchAll(/^import [^\n]*from '[^']*'\n/gm)].at(-1)
  if (!after) throw new Error(`${file}: no import to put the keys import after`)
  const at = after.index! + after[0].length
  return `${src.slice(0, at)}import { ${need.join(', ')} } from '${rel}'\n${src.slice(at)}`
}

function sweep() {
  const renames = new Map<string, { to: string; chords: Array<[string, string]> }>()
  for (const [file, from, to] of BY_HAND) {
    const p = join(SRC, file)
    const s = readFileSync(p, 'utf8')
    if (s.includes(to)) continue
    if (s.includes(from)) writeFileSync(p, s.split(from).join(to))
    else throw new Error(`${file}: neither the old nor the new text of a hand edit: ${from}`)
  }
  for (const p of files(SRC)) {
    const before = readFileSync(p, 'utf8')
    let s = before
    if (p === KEYS_TS) s = sweepTable(s)
    else if (p.endsWith('.css')) s = sweepComments(s, true)
    else s = importKeys(sweepComments(sweepJsx(sweepT(s, renames)), false), p)
    if (s !== before) writeFileSync(p, s)
  }
  // pt-BR: the same entries under their new keys, the same chords as the same
  // holes (longest first, so ⌃⌥Space goes before a lone ⌥).
  let pt = readFileSync(PT_BR, 'utf8')
  for (const [from, to] of PT_BY_HAND) if (pt.includes(from)) pt = pt.replace(from, to)
  if (!pt.includes("'Space': ")) pt = pt.replace(/\n\}\n\nexport default/, "\n  // lib/keys.ts\n  'Space': 'Espaço',\n}\n\nexport default")
  const entry = new RegExp(String.raw`^(\s*)(${STR}): (${STR}),$`, 'gm')
  pt = pt.replace(entry, (all, indent: string, k: string, v: string) => {
    const r = renames.get((0, eval)(k) as string)
    if (!r) return all
    let value = (0, eval)(v) as string
    for (const [glyphs, hole] of [...r.chords].sort((a, b) => b[0].length - a[0].length)) {
      const spelled = [glyphs, glyphs.replace('Space', 'Espaço')].find((g) => value.includes(g))
      if (!spelled) throw new Error(`pt-BR for "${r.to}" has no ${glyphs}: ${value}`)
      value = value.split(spelled).join(hole)
    }
    return `${indent}${q(r.to)}: ${q(value)},`
  })
  writeFileSync(PT_BR, pt)
}

/**
 * What's left outside lib/keys.ts: `bad` is any ⌘ or `metaKey`, or a
 * modifier glyph in code (a label); `fine` is ⌥, ⇧ or ⌃ in a comment.
 * The ⌃ in `'⌃'` is the inbox's chevron, not a key.
 */
function leftovers(): { bad: string[]; fine: string[] } {
  const bad: string[] = []
  const fine: string[] = []
  for (const p of [...files(SRC), PT_BR]) {
    if (p === KEYS_TS) continue
    const css = p.endsWith('.css')
    readFileSync(p, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (!/⌘|\bmetaKey\b|[⌥⇧]|⌃(?!')/.test(line)) return
        const at = `${relative(ROOT, p)}:${i + 1}: ${line.trim()}`
        ;(/⌘|\bmetaKey\b/.test(line) || !(css || COMMENT.test(line)) ? bad : fine).push(at)
      })
  }
  return { bad, fine }
}

/**
 * Each label written reads on a Mac exactly as its glyphs did, and so does
 * every key of the table against the table this branch started from.
 */
async function macReadsTheSame(): Promise<string[]> {
  const i18n = await import(join(SRC, 'lib/i18n/index.ts'))
  i18n.setLocaleForTests('en')
  const keys = await import(KEYS_TS)
  keys.setPlatformForTests('mac')
  const wrong = written.filter(([w, g]) => keys.keyLabel(w) !== g).map(([w, g]) => `${w} reads ${keys.keyLabel(w)} on a Mac, not ${g}`)
  const git = (...a: string[]) => Bun.spawnSync(['git', ...a], { cwd: ROOT }).stdout.toString().trim()
  const old = git('show', `${git('merge-base', 'HEAD', 'origin/main')}:app/src/lib/keys.ts`)
  if (!old.includes("keys: ['⌥Space']")) return wrong
  const tmp = join(tmpdir(), `keys-before-${process.pid}.ts`)
  writeFileSync(tmp, old)
  const was = new Map<string, readonly string[]>((await import(tmp)).KEYS.map((k: { id: string; keys: readonly string[] }) => [k.id, k.keys]))
  rmSync(tmp)
  for (const k of keys.KEYS as Array<{ id: string; keys: readonly string[] }>) {
    for (const x of k.keys) if (/[⌘⌃⌥⇧⏎⌫⇥]/.test(x)) wrong.push(`${k.id} still has ${x} in glyphs`)
    const now = k.keys.map((x) => keys.keyLabel(x)).join(' ')
    if (now !== was.get(k.id)?.join(' ')) wrong.push(`${k.id} reads ${now} on a Mac, not ${was.get(k.id)?.join(' ')}`)
  }
  return wrong
}

if (!process.argv.includes('--check')) sweep()
const { bad, fine } = leftovers()
const wrong = await macReadsTheSame()
console.log(`${written.length} labels written, ${wrong.length} reading differently on a Mac`)
console.log(`${bad.length} lines outside lib/keys.ts with ⌘, metaKey or a modifier glyph in code; ${fine.length} with ⌥ ⇧ ⌃ in a comment`)
for (const l of [...wrong, ...bad]) console.log(`  ${l}`)
process.exit(wrong.length || bad.length ? 1 : 0)
