// Markdown as GitHub renders it in issues, pull requests and comments: GFM
// tables, task lists, strikethrough, autolinks, nested lists, alerts, the
// HTML GitHub allows, and line breaks where the writer broke the line.
// Text goes to HTML here (marked), the browser parses that, and
// components/rare/streaming-response.tsx walks the tree into React through
// an allowlist, so nothing reaches the page as raw HTML. GitHub's own HTML
// (`body_html` from ttyld) takes the same walk.

import { Marked, type Token, type Tokens } from 'marked'

/** Tags kept as they are. Anything else is unwrapped to its children, except
 * DROP, which goes with its children. Mirrors GitHub's sanitizer. */
export const KEEP = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'br', 'caption', 'cite', 'code', 'dd', 'del', 'details',
  'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i',
  'img', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'picture', 'pre', 'q', 'rp', 'rt', 'ruby', 's',
  'samp', 'section', 'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'time', 'tr', 'tt', 'u', 'ul', 'var', 'wbr',
])

/** Dropped with everything inside: scripts, forms, embeds, and the chrome
 * GitHub puts around code blocks and headings in its HTML. */
export const DROP = new Set([
  'script', 'style', 'template', 'iframe', 'object', 'embed', 'frame', 'frameset', 'noscript', 'textarea',
  'select', 'button', 'form', 'svg', 'math', 'title', 'meta', 'link', 'base', 'head', 'source', 'track',
  'clipboard-copy', 'tool-tip', 'video', 'audio', 'canvas', 'dialog',
])

/** Tags that only hold blocks, so whitespace between their children is layout. */
export const BLOCKISH = new Set([
  'body', 'div', 'section', 'ul', 'ol', 'dl', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'blockquote',
  'details', 'figure', 'picture',
])

/** Every tag name in a raw HTML snippet. */
function tagNames(html: string): string[] {
  return [...html.matchAll(/<\/?([A-Za-z][\w-]*)/g)].map((m) => m[1]!.toLowerCase())
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const attr = (s: string) => escape(s).replace(/"/g, '&quot;')

/** What a fence's info string says: its language, and the file the code is from. */
export interface FenceInfo {
  lang: string
  file: string | null
}

// A word that names a file: a path with a slash, or a name with an extension.
const FILE_WORD = /^(?:[\w.~@-]*\/[\w./@-]+|[\w@-][\w.@-]*\.[A-Za-z0-9]{1,10})(?::\d+(?:-\d+)?)?$/

/**
 * "ts app/src/x.ts", "ts title=\"x.ts\"", "ts:x.ts" or a bare "app/src/x.ts":
 * the language, and the file when the writer named one. A bare file's
 * language is its extension.
 */
export function fenceInfo(info: string): FenceInfo {
  const text = info.trim()
  const named = text.match(/\b(?:title|file|filename)=(?:"([^"]+)"|'([^']+)'|(\S+))/)
  const words = text.replace(/\b(?:title|file|filename)=(?:"[^"]*"|'[^']*'|\S+)/, '').split(/\s+/).filter(Boolean)
  let lang = words[0] ?? ''
  let file = named ? (named[1] ?? named[2] ?? named[3])! : null
  const colon = lang.match(/^([\w+#-]+):(.+)$/)
  if (!file && colon && FILE_WORD.test(colon[2]!)) {
    lang = colon[1]!
    file = colon[2]!
  }
  if (!file && words[1] && FILE_WORD.test(words[1])) file = words[1]
  if (!file && FILE_WORD.test(lang)) {
    file = lang
    lang = ''
  }
  if (!lang && file) lang = file.replace(/:\d.*$/, '').match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase() ?? ''
  return { lang, file }
}

const marked = new Marked({
  gfm: true,
  // GitHub breaks the line where the writer did in issues and comments.
  breaks: true,
  renderer: {
    // A fence that names its file keeps it, for the code block's header.
    code({ text, lang, escaped }: Tokens.Code) {
      const { lang: l, file } = fenceInfo(lang ?? '')
      if (!file) return false
      const cls = l ? ` class="language-${attr(l)}"` : ''
      return `<pre data-file="${attr(file)}"><code${cls}>${escaped ? text : escape(text)}\n</code></pre>\n`
    },
    // `<Box>` in a sentence is prose, not markup: HTML GitHub allows passes,
    // anything else shows as the writer typed it (GitHub would drop it).
    html({ text }: Tokens.HTML | Tokens.Tag) {
      const names = tagNames(text)
      return names.every((n) => KEEP.has(n)) ? text : escape(text)
    },
  },
})

/**
 * While a reply streams in, an emphasis or code span that hasn't closed yet
 * closes at the end of the text, so the reader never sees raw `**` or a
 * backtick and then the line reflowing when it closes.
 */
export function closeDangling(src: string): string {
  // Inside an open fence there's nothing to close: it runs to the end.
  const fences = src.match(/^ {0,3}(```|~~~)/gm)?.length ?? 0
  if (fences % 2 === 1) return src
  const para = src.slice(src.lastIndexOf('\n\n') + 1)
  let tail = ''
  const ticks = (para.match(/`/g) ?? []).length
  if (ticks % 2 === 1) return src + '`'
  const bare = para.replace(/`[^`]*`/g, '')
  if ((bare.match(/\*\*/g) ?? []).length % 2 === 1) tail += '**'
  if ((bare.match(/~~/g) ?? []).length % 2 === 1) tail = '~~' + tail
  // A closer after whitespace wouldn't close anything.
  return tail && !/\s$/.test(src) ? src + tail : src
}

// A line of raw HTML: an open or close tag, a comment, a declaration. An
// autolink like <https://x.dev> or <a@b.dev> is not one.
const HTML_LINE = /^ {0,3}<(?:\/?[A-Za-z][A-Za-z0-9-]*(?:[\s/>]|$)|!--|![A-Za-z]|\?)/
// Where a link definition may start: a line's first "[", after any quote and
// list markers, then a label (escapes and line breaks too, up to CommonMark's
// 999 characters) and "]:". marked's lexer decides which are.
const MAYBE_DEF = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+[ \t>]*)*\[(?:[^\]\\]|\\.){1,999}\]:/m
// A backtick fence's info string has no backtick, so "```a``` b" is a code span.
const FENCE = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/
// After a blank line these still belong to the block before: indented lines and list items.
const CONTINUES = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/

/** A reply cut for streaming (streamBlocks). */
export interface StreamPieces {
  pieces: string[]
  /** Every link definition in the text, for each piece to render with, since any of them may use one. */
  defs: string
}

// The definitions marked reads in a piece. A finished piece never changes,
// so it's lexed once and kept; the last one is still growing, so it isn't.
const pieceDefs = new Map<string, string[]>()
function defsIn(piece: string, done: boolean): string[] {
  if (!MAYBE_DEF.test(piece)) return []
  let found = done ? pieceDefs.get(piece) : undefined
  if (!found) {
    const out: string[] = []
    const walk = (tokens: readonly Token[]) => {
      for (const t of tokens) {
        if (t.type === 'def') out.push(t.raw.trim())
        else if ('tokens' in t && t.tokens) walk(t.tokens)
        if (t.type === 'list') walk((t as Tokens.List).items)
      }
    }
    walk(marked.lexer(piece))
    found = out
    if (done) {
      if (pieceDefs.size > 500) pieceDefs.clear()
      pieceDefs.set(piece, found)
    }
  }
  return found
}

/**
 * Markdown cut at the blank lines that close every open block, so each
 * piece renders alone as it does in the whole: a streaming reply then
 * re-parses only its last piece as it grows. A fenced code block is one
 * piece, and one still open runs to the end. Raw HTML may open a tag that
 * closes blocks later, so from its first line on the rest is one piece.
 * Text that grows only ever adds pieces or grows the last one: what's cut
 * stays cut, so a finished piece never changes.
 */
export function streamBlocks(src: string): StreamPieces {
  const text = src.includes('\r') ? src.replace(/\r\n?/g, '\n') : src
  const pieces: string[] = []
  let start = 0
  let at = 0
  let fence: string | null = null
  let blank = false
  let whole = false
  for (const line of text.split('\n')) {
    const opener = FENCE.exec(line)?.[1]
    if (fence !== null) {
      if (opener && opener[0] === fence[0] && opener.length >= fence.length && line.trim() === opener) fence = null
    } else if (!line.trim()) {
      blank = true
    } else {
      if (blank && !whole && at > start && !CONTINUES.test(line)) {
        pieces.push(text.slice(start, at))
        start = at
      }
      blank = false
      fence = opener ?? null
      if (HTML_LINE.test(line)) whole = true
    }
    at += line.length + 1
  }
  pieces.push(text.slice(start))
  const defs = pieces.flatMap((p, i) => defsIn(p, i < pieces.length - 1))
  return { pieces, defs: defs.length ? `${defs.join('\n\n')}\n\n` : '' }
}

/** Markdown to HTML, GitHub flavoured. `streaming` closes what's still open;
 * `defs` are link definitions from elsewhere in the text (streamBlocks). They
 * go first, where they render nothing and can't fall inside an open block. */
export function toHtml(src: string, streaming = false, defs = ''): string {
  const text = defs + (streaming ? closeDangling(src) : src)
  return marked.parse(text, { async: false }) as string
}

/** A Markdown file's HTML: lines wrapped in the source flow together, as GitHub shows a file. */
export const fileHtml = (src: string): string => marked.parse(src, { async: false, breaks: false }) as string

/** A piece of a doc you can comment on: a top-level block, or one item of a top-level list. */
export interface DocBlock {
  /** The source line it starts on, from 1. */
  line: number
  /** Its Markdown, which renders alone as it does in the doc. */
  text: string
  /** It goes on a list the block before it started. */
  item: boolean
}

/**
 * A doc cut into the blocks it renders as, each with the line it starts
 * on, so a comment can be put on a line of what you read. A list's items
 * are blocks of their own; an ordered one keeps its number. Link
 * definitions go with every block, since any of them may use one.
 */
export function docBlocks(src: string): DocBlock[] {
  const text = src.replace(/\r\n?/g, '\n')
  const tokens = marked.lexer(text)
  const defs = tokens.filter((t) => t.type === 'def').map((t) => t.raw.trim())
  const tail = defs.length ? `\n\n${defs.join('\n')}` : ''
  const out: DocBlock[] = []
  // Where in `text` the last block ended, and the line that is.
  let at = 0
  let line = 1
  const lineOf = (i: number) => {
    for (let j = at; j < i; j++) if (text.charCodeAt(j) === 10) line++
    at = i
    return line
  }
  // `raw` as it is in the source, `shown` as it renders alone.
  const add = (raw: string, shown: string, item: boolean) => {
    const found = text.indexOf(raw, at)
    out.push({ line: lineOf(found < 0 ? at : found), text: shown.trimEnd() + tail, item })
    if (found >= 0) lineOf(found + raw.length)
  }
  for (const tok of tokens) {
    if (tok.type === 'space' || tok.type === 'def') continue
    if (tok.type !== 'list') {
      add(tok.raw, tok.raw, false)
      continue
    }
    const list = tok as Tokens.List
    const first = list.start === '' ? 1 : list.start
    list.items.forEach((it, i) =>
      // Alone, "1." would start at 1: an ordered item says where it stands.
      add(it.raw, list.ordered ? it.raw.replace(/^(\s*)\d{1,9}([.)])/, `$1${first + i}$2`) : it.raw, i > 0),
    )
  }
  return out
}

/** The block a line (from 1) belongs to: the last one starting at or before it. */
export function blockOf(blocks: readonly DocBlock[], line: number): number {
  let i = 0
  while (i + 1 < blocks.length && blocks[i + 1]!.line <= line) i++
  return i
}

/** Hosts images may load from: GitHub's own, which is where pull requests,
 * issues and comments keep them (the CSP allows the same). */
const IMAGE_HOSTS =
  /^https:\/\/(?:[\w-]+\.)*(?:githubusercontent\.com|github\.com|githubassets\.com|shields\.io)(?:[/:?#]|$)/i

export function imageAllowed(src: string): boolean {
  return src.startsWith('data:image/') ? !/^data:image\/svg/i.test(src) : IMAGE_HOSTS.test(src)
}

/** A link the reader may follow out of the app. */
export function safeHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href)
}

/** GitHub's `highlight-source-ts` class (and friends) as a Prism language. */
const SCOPES: Record<string, string> = {
  'source-js': 'js', 'source-ts': 'ts', 'source-tsx': 'tsx', 'source-jsx': 'jsx', 'source-json': 'json',
  'source-shell': 'bash', 'source-rust': 'rust', 'source-python': 'python', 'source-go': 'go',
  'source-swift': 'swift', 'source-toml': 'toml', 'source-yaml': 'yaml', 'source-diff': 'diff',
  'source-css': 'css', 'source-scss': 'scss', 'text-html-basic': 'html', 'text-md': 'markdown',
  'source-sql': 'sql', 'source-ruby': 'ruby', 'source-java': 'java', 'source-kotlin': 'kotlin',
  'source-c': 'c', 'source-c++': 'cpp', 'source-cs': 'csharp', 'source-php': 'php', 'source-lua': 'lua',
  'source-graphql': 'graphql', 'source-dockerfile': 'docker', 'source-makefile': 'makefile',
  'source-ini': 'ini', 'text-xml': 'xml', 'source-objc': 'objc', 'source-powershell': 'powershell',
}

/** The language of a `<pre>`, from marked (`language-ts` on the code) or
 * GitHub (`lang` on the pre, or `highlight-source-ts` on its wrapper). */
export function preLanguage(pre: Element): string {
  const code = pre.querySelector('code')
  const cls = code?.getAttribute('class') ?? ''
  const fromClass = cls.match(/(?:^|\s)language-([^\s]+)/)?.[1]
  if (fromClass) return fromClass.toLowerCase()
  const lang = pre.getAttribute('lang')
  if (lang) return lang.toLowerCase()
  const wrap = pre.parentElement?.getAttribute('class') ?? ''
  const scope = wrap.match(/highlight-((?:source|text)-[\w+-]+)/)?.[1]
  if (scope) return SCOPES[scope] ?? scope.replace(/^(source|text)-/, '')
  return ''
}

/** Prism names for the languages people write after a fence. */
const ALIASES: Record<string, string> = {
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', shellsession: 'bash', 'shell-session': 'bash',
  terminal: 'bash', yml: 'yaml', rs: 'rust', py: 'python', rb: 'ruby', 'c++': 'cpp', 'c#': 'csharp',
  cs: 'csharp', dockerfile: 'docker', patch: 'diff', mjs: 'js', cjs: 'js', javascript: 'js',
  typescript: 'ts', jsonc: 'json', json5: 'json', html: 'markup', xml: 'markup', svg: 'markup',
  vue: 'markup', md: 'markdown', objc: 'objectivec', kt: 'kotlin', golang: 'go', toml: 'toml', ps1: 'powershell',
  text: 'text', plaintext: 'text', txt: 'text',
}

/** The Prism grammar to use for a fence's language. */
export function prismLanguage(lang: string): string {
  const l = lang.trim().toLowerCase().split(/[\s{,]/)[0] ?? ''
  return ALIASES[l] ?? (l || 'text')
}

// A cell that reads as a figure: 41s, 1m 03s, 12, -3.5%, 1,204, $20, 3.4 MB.
const FIGURE = /^[-+\u2212]?[$\u20ac\u00a3]?\d[\d,.]*\s?(?:%|[A-Za-z\u00b5]{1,3})?(?:\s\d[\d,.]*\s?[A-Za-z\u00b5]{1,3})*$/

/** The columns whose body cells are all figures (and at least one is), which read right-aligned. */
export function numericColumns(rows: readonly (readonly string[])[]): Set<number> {
  const out = new Set<number>()
  const width = Math.max(0, ...rows.map((r) => r.length))
  for (let c = 0; c < width; c++) {
    const cells = rows.map((r) => (r[c] ?? '').trim()).filter(Boolean)
    if (cells.length && cells.every((x) => FIGURE.test(x))) out.add(c)
  }
  return out
}

export type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

const ALERT = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i

/**
 * GitHub's alerts (`> [!NOTE]`) from marked's blockquote: the marker must be
 * the first line on its own. Removes the marker and says which kind it was.
 * GitHub's own HTML arrives as `div.markdown-alert` and is read elsewhere.
 */
export function takeAlert(quote: Element): AlertKind | null {
  // Taken once: a tree rendered again keeps the kind it found.
  const taken = quote.getAttribute('data-alert')
  if (taken) return taken as AlertKind
  const first = quote.firstElementChild
  if (!first || first.tagName !== 'P') return null
  // The marker is the paragraph's first text, up to a <br> or the end.
  let text = ''
  const nodes: ChildNode[] = []
  for (const node of Array.from(first.childNodes)) {
    if (node.nodeName === 'BR') {
      nodes.push(node)
      break
    }
    if (node.nodeType !== 3) return null
    text += node.textContent
    nodes.push(node)
  }
  const m = text.match(ALERT)
  if (!m) return null
  for (const n of nodes) n.remove()
  if (!first.textContent?.trim() && !first.querySelector('img')) first.remove()
  const kind = m[1]!.toLowerCase() as AlertKind
  quote.setAttribute('data-alert', kind)
  return kind
}

/** GitHub's alert div (`markdown-alert markdown-alert-note`) and its kind. */
export function alertOf(el: Element): AlertKind | null {
  const m = (el.getAttribute('class') ?? '').match(/markdown-alert-(note|tip|important|warning|caution)/)
  return m ? (m[1] as AlertKind) : null
}

/** Parses HTML into a detached tree; nothing in it runs or loads. */
export function parseHtml(html: string): HTMLElement {
  return new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html').body
}

/**
 * A fence left without a language, guessed from what's in it, so a mate's
 * unlabelled code still highlights. Only clear signs count; anything else
 * stays plain text, as GitHub shows it.
 */
export function guessLanguage(code: string): string {
  const t = code.trim()
  if (!t) return 'text'
  const lines = t.split('\n')
  if (/^(diff --git|--- a\/|\+\+\+ b\/|@@ -\d)/m.test(t) || (lines.length > 1 && lines.every((l) => /^[-+ @]/.test(l) || !l))) return 'diff'
  if (/^[[{]/.test(t)) {
    try {
      JSON.parse(t)
      return 'json'
    } catch {
      /* not JSON */
    }
  }
  if (/^\s*(\$|❯|%) \S/m.test(t) || /^(cd|git|npm|bun|bunx|npx|cargo|brew|curl|ls|mkdir|export|sudo|pnpm|yarn|docker|make|gh) /m.test(lines[0]!)) return 'bash'
  if (/^#!.*\b(ba|z)?sh\b/.test(t)) return 'bash'
  if (/\b(fn \w+\s*[<(]|let mut |impl\b.*\{|pub (fn|struct|enum|mod)\b|use [\w:]+(::\{?[\w, ]+\}?)?;)/.test(t)) return 'rust'
  if (/^\s*(def \w+\(.*\):|from [\w.]+ import |import \w+$|class \w+(\(.*\))?:$)/m.test(t)) return 'python'
  if (/^\s*(func \w+|package \w+$)/m.test(t) && /\bfunc\b/.test(t) && !/=>/.test(t)) return /package \w+/.test(t) ? 'go' : 'swift'
  if (/^\s*(import SwiftUI|import Foundation|struct \w+: View|@State )/m.test(t)) return 'swift'
  if (/<\/?[A-Z][\w.]*[\s/>]/.test(t) && /(return|=>|const |function )/.test(t)) return 'tsx'
  if (/\b(interface \w+|type \w+ =|: (string|number|boolean)\b|as const\b|import type )/.test(t)) return 'ts'
  if (/\b(const|let|function|=>|import .* from ['"]|export (default )?)\b/.test(t)) return 'js'
  if (/^\s*(SELECT|INSERT INTO|UPDATE \w+ SET|CREATE TABLE|ALTER TABLE|DELETE FROM)\b/im.test(t)) return 'sql'
  if (/^\s*\[[\w.-]+\]\s*$/m.test(t) && /^\s*[\w.-]+\s*=\s*\S/m.test(t)) return 'toml'
  if (/^<(!doctype|html|div|svg|\?xml)/i.test(t)) return 'markup'
  if (lines.length > 1 && lines.filter((l) => l.trim()).every((l) => /^\s*(- |#|[\w.-]+:(\s|$))/.test(l))) return 'yaml'
  return 'text'
}
