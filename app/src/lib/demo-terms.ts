// Session terminals in the browser demo: a few seeded tabs (nvim on a file,
// a dev server, a shell) and a tiny line-editing shell, so the window and
// its tabs can be previewed without ttyld.

import type { StreamEvent, TermView } from './types.ts'

type Sink = (bytes: Uint8Array | null) => void

interface DemoTerm {
  view: TermView
  scroll: string
  line: string
  sinks: Set<Sink>
}

const enc = new TextEncoder()
const ESC = '\x1b['
const dim = (s: string) => `${ESC}2m${s}${ESC}0m`
const green = (s: string) => `${ESC}32m${s}${ESC}0m`
const cyan = (s: string) => `${ESC}36m${s}${ESC}0m`
const yellow = (s: string) => `${ESC}33m${s}${ESC}0m`
const magenta = (s: string) => `${ESC}35m${s}${ESC}0m`
const PROMPT = `${cyan('~/ttyl/profiles/eng/workspaces/c_7/web')} ${magenta('ttyl/csv')} ${green('❯')} `

/** A neovim screen on refs.ts, with ttyl.nvim's virtual text on line 44. */
function nvimScreen(): string {
  const code = [
    "import { pickRepo } from './repos.ts'",
    '',
    'export interface Refs {',
    '  hash(n: number, inRepo?: string): Ref | null',
    '  url(url: string): Ref | null',
    '}',
    '',
    '/** #N and owner/repo#N in a reply, as links. */',
    'export function findRefs(text: string): Match[] {',
    '  const out: Match[] = []',
    '  for (const m of text.matchAll(REF)) {',
    "    if (inCode(text, m.index)) continue",
    '    out.push({ at: m.index, n: Number(m[2]), repo: m[1] })',
    '  }',
    '  return out',
    '}',
  ]
  const kw = (l: string) =>
    l
      .replace(/\b(import|from|export|interface|function|const|for|of|if|continue|return)\b/g, `${ESC}35m$1${ESC}0m`)
      .replace(/('[^']*')/g, `${ESC}32m$1${ESC}0m`)
      .replace(/(\/\*\*.*\*\/)/g, `${ESC}2m$1${ESC}0m`)
  let s = `${ESC}H${ESC}2J`
  code.forEach((l, i) => {
    const n = String(i + 36).padStart(3)
    const sel = i >= 8 && i <= 15
    s += `${dim(n)} ${sel ? `${ESC}48;5;236m` : ''}${kw(l)}${ESC}0m`
    if (i === 11) s += `   ${ESC}2;3m● eng: inCode skips refs inside backticks, so \`#12\` in code stays text${ESC}0m`
    s += '\r\n'
  })
  for (let i = code.length; i < 20; i++) s += `${ESC}34m~${ESC}0m\r\n`
  s += `${ESC}7m app/src/lib/refs.ts  [ts]  ttyl ●1 !1 ${' '.repeat(30)} 44,5   Top ${ESC}0m\r\n`
  s += `${dim('-- VISUAL LINE --')}  ga  ${dim('ask eng about lines 44–51')}`
  return s
}

const RUN = [
  `${dim('$')} bun run dev`,
  '',
  `  ${green('VITE v8.3.8')}  ready in ${yellow('412 ms')}`,
  '',
  `  ${green('➜')}  Local:   ${cyan('http://localhost:5173/')}`,
  `  ${dim('➜  Network: use --host to expose')}`,
  '',
  `${dim('10:42:07')} ${cyan('[vite]')} hmr update ${dim('/src/views/Reports.tsx')}`,
  `${dim('10:42:31')} ${cyan('[vite]')} hmr update ${dim('/src/lib/csv.ts')}`,
  `${dim('10:43:02')} ${cyan('[vite]')} page reload ${dim('src/lib/csv.ts')}`,
  '',
].join('\r\n')

const LOGIN = [
  'Opening browser to sign in…',
  "If the browser didn't open, visit:",
  'https://claude.ai/oauth/authorize?demo',
  '',
  'Paste code here if prompted > ',
].join('\r\n')

/** `signedIn` hears of a mate whose `login` terminal got its code. */
export function createDemoTerms(emit: (ev: StreamEvent) => void, signedIn: (mate: string) => void = () => {}) {
  const terms = new Map<string, DemoTerm>()
  let next = 1
  const now = () => Date.now()

  function add(mate: string, kind: TermView['kind'], title: string, command: string[], scroll: string, by = 'owner'): TermView {
    const view: TermView = {
      id: `t_demo${next++}`,
      mate_id: mate,
      kind,
      title,
      command,
      cwd: '~/ttyl/profiles/eng/workspaces/c_7/web',
      opened_by: by,
      created_at: now(),
    }
    terms.set(view.id, { view, scroll, line: '', sinks: new Set() })
    return view
  }

  // The code mate (#2) already has a dev server it started and nvim on a file.
  add('c_demo2', 'run', 'bun run dev', ['zsh', '-lc', 'bun run dev'], RUN, 'c_demo2')
  add('c_demo2', 'nvim', 'refs.ts', ['nvim', 'app/src/lib/refs.ts'], nvimScreen())
  add('c_demo1', 'shell', 'Terminal', ['zsh', '-l'], `${dim('Last login: today on ttys004')}\r\n${PROMPT}`)

  function out(t: DemoTerm, s: string) {
    t.scroll += s
    const bytes = enc.encode(s)
    for (const k of t.sinks) k(bytes)
  }

  function run(t: DemoTerm, cmd: string): string {
    const c = cmd.trim()
    if (!c) return ''
    if (c === 'ls') return 'README.md  app  channel  crates  docs  nvim  site\r\n'
    if (c === 'pwd') return `${t.view.cwd}\r\n`
    if (c === 'git status') return `On branch ttyl/csv\r\nChanges not staged for commit:\r\n\t${yellow('modified:   src/lib/csv.ts')}\r\n`
    if (c.startsWith('ttyl ask')) return `${dim('asking eng…')}\r\neng: The export streams rows, so a 40k-row report stays under 30 MB.\r\n`
    if (c.startsWith('echo ')) return `${c.slice(5)}\r\n`
    return `zsh: command not found: ${c.split(' ')[0]}\r\n`
  }

  return {
    list(mate: string): TermView[] {
      return [...terms.values()].filter((t) => t.view.mate_id === mate).map((t) => ({ ...t.view }))
    },
    open(mate: string, body: { kind?: string; command?: string; title?: string } = {}): TermView {
      const kind = (body.kind ?? 'shell') as TermView['kind']
      const view =
        kind === 'login'
          ? add(mate, 'login', 'claude auth login', ['claude', 'auth', 'login'], LOGIN)
          : kind === 'nvim'
          ? add(mate, 'nvim', body.title ?? (body.command?.split('/').pop() || 'nvim'), ['nvim', ...(body.command ? [body.command] : [])], nvimScreen())
          : kind === 'run'
            ? add(mate, 'run', body.title ?? body.command ?? 'run', ['zsh', '-lc', body.command ?? ''], `${dim('$')} ${body.command ?? ''}\r\n`)
            : add(mate, 'shell', body.title ?? 'Terminal', ['zsh', '-l'], PROMPT)
      emit({ type: 'term', term: { ...view } })
      return view
    },
    close(id: string) {
      const t = terms.get(id)
      if (!t) return
      terms.delete(id)
      for (const k of t.sinks) k(null)
      emit({ type: 'term_closed', id, mate_id: t.view.mate_id })
    },
    attach(id: string, sink: Sink): () => void {
      const t = terms.get(id)
      if (!t) {
        setTimeout(() => sink(null), 0)
        return () => {}
      }
      t.sinks.add(sink)
      setTimeout(() => sink(enc.encode(t.scroll)), 0)
      return () => void t.sinks.delete(sink)
    },
    write(id: string, data: string) {
      const t = terms.get(id)
      if (t?.view.kind === 'login' && data.includes('\r')) {
        out(t, '\r\nLogin successful.\r\n')
        t.view.exited = 0
        emit({ type: 'term', term: { ...t.view } })
        // ttyld closes it, then hears from the agent.
        setTimeout(() => (this.close(id), signedIn(t.view.mate_id)), 600)
        return
      }
      if (!t || t.view.kind !== 'shell') return
      for (const ch of data) {
        if (ch === '\r') {
          const res = run(t, t.line)
          t.line = ''
          out(t, `\r\n${res}${PROMPT}`)
        } else if (ch === '\x7f') {
          if (t.line) (t.line = t.line.slice(0, -1)), out(t, '\b \b')
        } else if (ch === '\x03') {
          t.line = ''
          out(t, `^C\r\n${PROMPT}`)
        } else if (ch >= ' ') {
          t.line += ch
          out(t, ch)
        }
      }
    },
  }
}
