// References in a mate's words: things a developer wants to click or read
// as code. Pure text in, segments out; the box decides what each one opens
// (components/Reply.tsx, views/Box.tsx). Only https links and #N references
// become click targets, and every one says where it goes on hover.

export type Segment =
  | { t: 'text'; s: string }
  /** Unmarked code. Only an exact published filename match sets `published`. */
  | { t: 'code'; s: string; published?: true }
  | { t: 'url'; s: string; url: string }
  /** `#12` or `owner/repo#12`: a mate, a helper, a pull request or an issue. */
  | { t: 'hash'; s: string; n: number; repo?: string }

// Words that look like paths but are English.
const NOT_PATHS = new Set([
  'and/or', 'either/or', 'he/she', 'him/her', 'his/her', 'yes/no', 'on/off', 'in/out', 'up/down',
  'read/write', 'input/output', 'client/server', 'true/false', 'w/o', 'n/a', 'i/o', 'a/b', 'pros/cons',
  'start/stop', 'open/close', 'before/after', 'day/night', 'light/dark', 'dark/light', 'per/day',
])

const EXT =
  'md|mdx|ts|tsx|js|jsx|mjs|cjs|json|jsonc|rs|toml|ya?ml|css|scss|html|py|go|rb|java|kt|swift|sh|zsh|lock|sql|txt|env|plist|xml|svg|png|vue|svelte|c|h|cc|cpp|hpp|m|mm|zig|lua|ex|exs|proto|graphql|gradle|ini|cfg|conf|log|diff|patch|wasm|dockerfile'

// One alternation, tried left to right at each position. The order matters:
// a URL before a path, owner/repo#N before a path, a file name before a word.
function referenceToken(fileNames: Iterable<string> = []): RegExp {
  const names = [...fileNames].filter(Boolean).sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp([
    // 1 url
    String.raw`(https:\/\/[^\s<>"'\x60“”‘’]+)`,
    // 2 repo, 3 number: owner/repo#12
    String.raw`(?<![\w/.-])([A-Za-z0-9][\w.-]*\/[\w.-]+)#(\d{1,7})(?!\w)`,
    // 4 number: #12, also the second of #12/#13 (but not path/#12)
    String.raw`(?<![\w&#])(?<![^\d\s]\/)#(\d{1,7})(?![\w#])`,
    // 5 a published filename, including spaces and extensions unknown to the code heuristic
    names.length ? String.raw`(?<![\p{L}\p{N}_/.-])(${names.join('|')})(?![\p{L}\p{N}_/-]|\.[\p{L}\p{N}_-])` : '((?!))',
    // 6 a path with a slash: lib/ops, ./scripts/x.sh, ~/Library/Caches, src/*.ts
    String.raw`(?<![\w/@.:-])((?:~|\.{1,2})?\/?[\w.@*-]+(?:\/[\w.@*-]+)+\/?)(?![\w/])`,
    // 7 a file name with a known extension: CLAUDE.md, tsconfig.json, .env
    String.raw`(?<![\w/.-])((?:[\w-]+)?\.(?:[\w-]+\.)*(?:${EXT}))(?![\w/])`,
    // 8 a flag: --strict, --no-verify
    String.raw`(?<![\w-])(--[a-z][\w-]*(?:=[\w./-]+)?)(?![\w-])`,
    // 9 snake case or a leading underscore: _id, report_to_parent, MAX_HELPERS
    String.raw`(?<![\w.])(_*[A-Za-z][A-Za-z0-9]*_[\w]*|_[A-Za-z]\w*)(?!\w)`,
    // 10 a call: open(), Tiling::widen(), bridge.openUrl()
    String.raw`(?<![\w.])([A-Za-z_][\w]*(?:(?:\.|::)[A-Za-z_]\w*)*\(\))`,
    // 11 a Rust path: core::helpers, Tiling::widen
    String.raw`(?<![\w.])([A-Za-z_]\w*::[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)(?!\w)`,
  ].join('|'), names.length ? 'giu' : 'g')
}

const TOKEN = referenceToken()

// Punctuation that ends a sentence rather than a URL, and the quotes a URL is
// wrapped in. The token above never matches a quote inside a URL; marked's
// autolinker does, so the markdown renderer trims one off the same way.
const ENDS = /[.,;:!?*“”‘’"'\x60]+$/
export function trimUrl(url: string): string {
  let u = url.replace(ENDS, '')
  // A closing bracket belongs to the URL only when it opened one.
  while (/[)\]]$/.test(u)) {
    const close = u.endsWith(')') ? ')' : ']'
    const open = close === ')' ? '(' : '['
    if (u.split(open).length >= u.split(close).length) break
    u = u.slice(0, -1).replace(ENDS, '')
  }
  return u
}

function isPath(s: string): boolean {
  const bare = s.replace(/\/$/, '')
  if (NOT_PATHS.has(bare.toLowerCase())) return false
  // Numbers and dates (1/2, 2026/11/26), fractions and ratios stay prose.
  if (/^[\d./]+$/.test(bare)) return false
  // A single word on each side of one slash that both start with a capital
  // and read as words (Yes/No, TCP/IP) stays prose, unless it looks like a
  // folder path (components/Ops) with a lowercase head.
  const parts = bare.split('/').filter(Boolean)
  if (parts.length === 2 && /^[A-Z]{2,}$/.test(parts[0]!) && /^[A-Z]{2,}$/.test(parts[1]!)) return false
  return parts.length >= 2 || /^[~.]/.test(s)
}

/**
 * Splits prose into text, unmarked code, links and #N references. Text
 * inside backticks never reaches here: the markdown parser already made
 * it code.
 */
export function refSegments(text: string): Segment[] {
  return splitReferences(text, TOKEN)
}

function splitReferences(text: string, token: RegExp): Segment[] {
  const out: Segment[] = []
  let last = 0
  const push = (seg: Segment) => {
    const prev = out[out.length - 1]
    if (seg.t === 'text' && prev?.t === 'text') prev.s += seg.s
    else out.push(seg)
  }
  for (const m of text.matchAll(token)) {
    const at = m.index!
    let raw = m[0]
    let seg: Segment | null = null
    if (m[1]) {
      raw = trimUrl(m[1])
      if (raw.length > 'https://'.length) seg = { t: 'url', s: raw, url: raw }
    } else if (m[2] && m[3]) {
      seg = { t: 'hash', s: raw, n: Number(m[3]), repo: m[2] }
    } else if (m[4]) {
      seg = { t: 'hash', s: raw, n: Number(m[4]) }
    } else if (m[5]) {
      seg = { t: 'code', s: raw, published: true }
    } else if (m[6]) {
      // A trailing full stop ends the sentence, not the path.
      raw = m[6].replace(/[.]+$/, '')
      if (isPath(raw)) seg = { t: 'code', s: raw }
    } else {
      seg = { t: 'code', s: raw }
    }
    if (!seg) continue
    if (at > last) push({ t: 'text', s: text.slice(last, at) })
    push(seg)
    last = at + raw.length
  }
  if (last < text.length) push({ t: 'text', s: text.slice(last) })
  return out
}

export function artifactRefSegments(fileNames: Iterable<string>): (text: string) => Segment[] {
  const token = referenceToken(fileNames)
  return (text) => splitReferences(text, token)
}

/** Where a #N or a link goes, as the box resolved it. */
export interface RefTarget {
  /** Shown on hover: where the click goes. */
  title: string
  /** The address to put on the anchor, where the reference has one, so the
   * link can be copied and read in the status bar; the click still goes
   * through `open`. Left out, the anchor carries `#`. */
  href?: string
  /** The words to show for a bare link, where the surface wants them exactly
   * as written: the Captain's chat keeps the whole URL so a reply still copies
   * as the Captain wrote it. Left out, a box's short label is used
   * (`urlLabel`: github.com/o/r/pull/12 reads as o/r#12). */
  label?: string
  /** `how.meta`: Mod-click, which opens GitHub links on github.com. */
  open(how?: { meta: boolean }): void
}

/** What the box knows to resolve references; Reply renders plain text without it. */
export interface Refs {
  hash(n: number, repo?: string): RefTarget | null
  url(url: string): RefTarget | null
  /**
   * Where a name in backticks goes, for a surface that knows some of them: the
   * Captain's chat opens the artifact a filename names (#1041). A box leaves
   * this out and every `code` span stays plain code. `published` is false for
   * a name the generic scan guessed out of prose rather than one the writer
   * put in backticks or `segments` recognised, so `plan.md.bak` doesn't open
   * `plan.md`.
   */
  code?(name: string, published: boolean): RefTarget | null
  /**
   * How this surface picks references out of prose, where the generic scan
   * isn't enough: the Captain's chat knows its workspace's artifact names, so
   * `Launch plan (draft).pdf` and `SALES.CSV` are references there and only
   * there (`artifactRefSegments`). Left out, `refSegments` does the picking.
   */
  segments?(text: string): Segment[]
}

/** The GitHub page for #N in `repo`; GitHub sends an issue URL on to the pull request. */
export function githubUrl(repo: string, n: number): string {
  return `https://github.com/${repo}/issues/${n}`
}

/** `owner/name` from a GitHub URL, if it is one. */
export function repoOf(url: string): string | null {
  const m = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)(?:\/|$)/)
  return m ? m[1]!.replace(/\.git$/, '') : null
}

/** A short label for a link: github.com/owner/repo/pull/12 reads as owner/repo#12. */
export function urlLabel(url: string): string {
  const gh = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)\/?(?:[#?].*)?$/)
  if (gh) return `${gh[1]}#${gh[2]}`
  return url.replace(/^https:\/\//, '').replace(/\/$/, '')
}

/** A repository the text names: from a GitHub link or `owner/repo#12`
 * (`sure`), or an `owner/repo` the mate put in backticks. Newest last. */
export function namedRepos(text: string): { repo: string; sure: boolean }[] {
  const out: { at: number; repo: string; sure: boolean }[] = []
  for (const m of text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)/g)) out.push({ at: m.index!, repo: m[1]!.replace(/\.git$/, ''), sure: true })
  for (const m of text.matchAll(/(?<![\w/.-])([A-Za-z0-9][\w.-]*\/[\w.-]+)#\d{1,7}(?!\w)/g)) out.push({ at: m.index!, repo: m[1]!, sure: true })
  for (const m of text.matchAll(/`([A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w.-]*)`/g)) {
    // A file (lib/refs.ts) or a dotted name is a path, not a repository.
    if (!/\.(?:[a-z]{1,5})$/i.test(m[1]!)) out.push({ at: m.index!, repo: m[1]!, sure: false })
  }
  return out.sort((a, b) => a.at - b.at).map(({ repo, sure }) => ({ repo, sure }))
}

/**
 * The repository a bare `#12` means. The newest one the conversation names
 * that the workspace works in, else the one its pull requests are in, else
 * the workspace's first; with no GitHub repositories set up, the newest one
 * the conversation names at all. `texts` are oldest first.
 */
export function pickRepo(texts: string[], workspace: string[], fromPrs: string | null): string | null {
  const known = new Map(workspace.map((r) => [r.toLowerCase(), r]))
  const named = texts.flatMap(namedRepos).reverse()
  for (const n of named) {
    const hit = known.get(n.repo.toLowerCase())
    if (hit) return hit
  }
  if (fromPrs && (known.size === 0 || known.has(fromPrs.toLowerCase()))) return fromPrs
  if (workspace[0]) return workspace[0]
  return fromPrs ?? named.find((n) => n.sure)?.repo ?? named[0]?.repo ?? null
}
