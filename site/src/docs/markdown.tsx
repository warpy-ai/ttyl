// Markdown for the docs: marked's lexer turns a page into tokens, and this file
// renders them as React, so headings get ids for the rail TOC and search,
// code blocks use Rare UI's code block, and `[[⌘K]]` becomes a key cap.

import { Marked, type Token, type Tokens, type TokenizerAndRendererExtension } from 'marked'
import { createContext, useContext, type ReactNode } from 'react'
import { CodeBlock } from '@/components/rare/code-block.tsx'
import { href as localHref, t as tr } from '@/i18n.ts'

/** `[[⌘K]]` or `[[⌘ ⇧ E]]`: one or more key caps. */
const kbd: TokenizerAndRendererExtension = {
  name: 'kbd',
  level: 'inline',
  start: (src) => src.indexOf('[['),
  tokenizer(src) {
    const m = /^\[\[([^\n]+?)\]\](?!\])/.exec(src)
    if (m) return { type: 'kbd', raw: m[0], keys: m[1]!.split(' ').filter(Boolean) }
    return undefined
  },
  renderer: () => '',
}

const md = new Marked({ gfm: true, extensions: [kbd] })

export function lex(src: string): Token[] {
  const tokens = md.lexer(src)
  for (const t of tokens) if (t.type === 'heading') pinId(t as Tokens.Heading)
  return tokens
}

/**
 * `## Primeiros passos {#first-steps}`: a heading with its id written out,
 * so a translated page keeps the English page's anchors.
 */
function pinId(h: Tokens.Heading & { pinned?: string }) {
  const m = /\s*\{#([a-z0-9-]+)\}\s*$/.exec(h.text)
  if (!m) return
  h.pinned = m[1]
  h.text = h.text.slice(0, m.index)
  const last = h.tokens[h.tokens.length - 1]
  if (last && 'text' in last) {
    const cut = (s: string) => s.replace(/\s*\{#[a-z0-9-]+\}\s*$/, '')
    last.text = cut(last.text)
    last.raw = cut(last.raw)
  }
}

export function slugify(text: string) {
  return text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/&[a-z]+;/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
}

/** The plain text of a token tree, for ids, search and the TOC. */
export function plain(tokens: Token[] | undefined): string {
  if (!tokens) return ''
  return tokens
    .map((t) => {
      const x = t as Token & { tokens?: Token[]; items?: Tokens.ListItem[]; text?: string; keys?: string[] }
      if (t.type === 'kbd') return (x.keys ?? []).join(' ')
      if (t.type === 'list') return (x.items ?? []).map((i) => plain(i.tokens)).join(' ')
      if (t.type === 'table') {
        const tb = t as Tokens.Table
        return [...tb.header, ...tb.rows.flat()].map((c) => plain(c.tokens)).join(' ')
      }
      if (t.type === 'code') return (t as Tokens.Code).text
      if (t.type === 'space' || t.type === 'hr') return ' '
      if (x.tokens) return plain(x.tokens)
      if (t.type === 'escape' || t.type === 'codespan' || t.type === 'text') return decode(x.text ?? '')
      return ''
    })
    .join(" ")
    .replace(/\s+/g, ' ')
    .replace(/ ([.,:;)])/g, '$1')
}

function decode(s: string) {
  return s
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/* ---------- Inline ---------- */

function Inline({ tokens }: { tokens: Token[] | undefined }): ReactNode {
  if (!tokens) return null
  return tokens.map((t, i) => <InlineToken key={i} t={t} />)
}

function InlineToken({ t }: { t: Token }): ReactNode {
  switch (t.type) {
    case 'text': {
      const x = t as Tokens.Text
      return x.tokens ? <Inline tokens={x.tokens} /> : decode(x.text)
    }
    case 'escape':
      return decode((t as Tokens.Escape).text)
    case 'strong':
      return (
        <strong className="font-semibold text-ink">
          <Inline tokens={(t as Tokens.Strong).tokens} />
        </strong>
      )
    case 'em':
      return (
        <em>
          <Inline tokens={(t as Tokens.Em).tokens} />
        </em>
      )
    case 'del':
      return (
        <del>
          <Inline tokens={(t as Tokens.Del).tokens} />
        </del>
      )
    case 'codespan':
      return (
        <code className="rounded-[5px] bg-fill px-[5px] py-[1.5px] font-mono text-[0.86em] text-ink">{decode((t as Tokens.Codespan).text)}</code>
      )
    case 'br':
      return <br />
    case 'kbd': {
      const keys = (t as unknown as { keys: string[] }).keys
      return (
        <span className="inline-flex gap-0.5 align-[1px]">
          {keys.map((k, i) => (
            <kbd
              key={i}
              className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-[6px] border border-line bg-fill-strong px-1.5 font-mono text-[12.5px] leading-none text-ink shadow-[inset_0_-1px_0_var(--line)]"
            >
              {k}
            </kbd>
          ))}
        </span>
      )
    }
    case 'link': {
      const x = t as Tokens.Link
      const external = /^https?:/.test(x.href)
      return (
        <a
          href={x.href.startsWith('/docs') ? localHref(x.href) : x.href}
          title={x.title ?? undefined}
          {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
          className="text-ink underline decoration-[color-mix(in_srgb,var(--tint-1)_55%,transparent)] decoration-1 underline-offset-[3px] transition-colors hover:decoration-[var(--tint-1)]"
        >
          <Inline tokens={x.tokens} />
        </a>
      )
    }
    case 'image': {
      const x = t as Tokens.Image
      return <img src={x.href} alt={x.text} loading="lazy" decoding="async" className="inline-block max-w-full" />
    }
    default:
      return 'text' in t ? decode(String((t as { text: string }).text)) : null
  }
}

/* ---------- Blocks ---------- */

const CALLOUT: Record<string, { label: string; color: string }> = {
  NOTE: { label: tr('Note'), color: 'var(--tint-1)' },
  TIP: { label: tr('Tip'), color: 'var(--tint-2)' },
  IMPORTANT: { label: tr('Important'), color: 'var(--tint-5)' },
  WARNING: { label: tr('Warning'), color: 'var(--ask)' },
  CAUTION: { label: tr('Caution'), color: 'var(--error)' },
}

export type Heading = { id: string; text: string; depth: number }

/** Heading ids for a page, made unique the same way the renderer makes them. */
export function headings(tokens: Token[]): Heading[] {
  const seen = new Map<string, number>()
  const out: Heading[] = []
  for (const t of tokens) {
    if (t.type !== 'heading') continue
    const h = t as Tokens.Heading
    const text = plain(h.tokens)
    const pinned = (h as { pinned?: string }).pinned
    out.push({ id: uniqueId(pinned ?? slugify(text), seen), text, depth: h.depth })
  }
  return out
}

function uniqueId(base: string, seen: Map<string, number>) {
  const n = seen.get(base) ?? 0
  seen.set(base, n + 1)
  return n ? `${base}-${n}` : base
}

/**
 * Pictures a page can place with a fenced block: ```figure where-ttyl-sits```.
 * The blog passes its own; the docs pass none.
 */
const Figures = createContext<Record<string, () => ReactNode>>({})

export function Markdown({ tokens, ids, figures = {} }: { tokens: Token[]; ids: Heading[]; figures?: Record<string, () => ReactNode> }) {
  let h = 0
  return (
    <Figures.Provider value={figures}>
      {tokens.map((t, i) => {
        if (t.type === 'heading') return <Block key={i} t={t} id={ids[h++]?.id} />
        return <Block key={i} t={t} />
      })}
    </Figures.Provider>
  )
}

function Block({ t, id }: { t: Token; id?: string }): ReactNode {
  const figures = useContext(Figures)
  switch (t.type) {
    case 'space':
    case 'html':
      return null
    case 'hr':
      return <hr className="my-10 border-line" />
    case 'heading': {
      const x = t as Tokens.Heading
      const body = <Inline tokens={x.tokens} />
      const anchor = (
        <a href={`#${id}`} className="ml-2 text-faint opacity-0 transition-opacity group-hover:opacity-100" aria-label={tr('Link to this section')}>
          #
        </a>
      )
      if (x.depth <= 2)
        return (
          <h2 id={id} className="group font-display mt-14 mb-4 scroll-mt-24 text-[26px] leading-tight font-semibold tracking-[-0.025em] text-ink first:mt-0">
            {body}
            {anchor}
          </h2>
        )
      if (x.depth === 3)
        return (
          <h3 id={id} className="group mt-9 mb-3 scroll-mt-24 text-[18px] leading-snug font-semibold tracking-[-0.01em] text-ink">
            {body}
            {anchor}
          </h3>
        )
      return (
        <h4 id={id} className="mt-6 mb-2 scroll-mt-24 text-[15px] font-semibold text-ink">
          {body}
        </h4>
      )
    }
    case 'paragraph': {
      const x = t as Tokens.Paragraph
      const only = x.tokens?.length === 1 ? x.tokens[0] : undefined
      if (only?.type === 'image') {
        const img = only as Tokens.Image
        return (
          <figure className="my-7">
            <div className="glass-shadow overflow-hidden rounded-2xl border border-line bg-[#0c0c10]">
              <img src={img.href} alt={img.text} loading="lazy" decoding="async" className="block h-auto w-full" />
            </div>
            {img.title && <figcaption className="mt-2.5 font-mono text-[12px] leading-5 text-faint">{img.title}</figcaption>}
          </figure>
        )
      }
      return (
        <p className="my-4 text-[16px] leading-[1.75] text-dim">
          <Inline tokens={x.tokens} />
        </p>
      )
    }
    case 'list': {
      const x = t as Tokens.List
      const items = x.items.map((it, i) => (
        <li key={i} className={x.ordered ? 'pl-1.5 marker:font-mono marker:text-[13px] marker:text-faint' : 'relative pl-5'}>
          {!x.ordered && <span className="absolute top-[11px] left-0.5 h-1.5 w-1.5 rounded-full bg-[var(--tint-1)] opacity-80" aria-hidden />}
          <ListBody tokens={it.tokens} />
        </li>
      ))
      const cls = 'my-4 grid gap-2 text-[16px] leading-[1.7] text-dim'
      return x.ordered ? (
        <ol start={typeof x.start === 'number' ? x.start : undefined} className={`${cls} list-decimal pl-6`}>
          {items}
        </ol>
      ) : (
        <ul className={cls}>{items}</ul>
      )
    }
    case 'blockquote': {
      const x = t as Tokens.Blockquote
      const first = x.tokens[0] as Tokens.Paragraph | undefined
      const m = first?.type === 'paragraph' ? /^\[!(\w+)\]\s*/.exec(first.raw) : null
      const kind = m ? CALLOUT[m[1]!.toUpperCase()] : undefined
      if (kind && first) {
        const rest = lex(first.raw.slice(m![0].length))
        return (
          <div className="my-6 rounded-xl border border-line bg-fill/50 px-4 py-3" style={{ borderLeft: `3px solid ${kind.color}` }}>
            <div className="mb-1 font-mono text-[11.5px] tracking-wide uppercase" style={{ color: kind.color }}>
              {kind.label}
            </div>
            <div className="[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_p]:my-2 [&_p]:text-[15px]">
              {[...rest, ...x.tokens.slice(1)].map((b, i) => (
                <Block key={i} t={b} />
              ))}
            </div>
          </div>
        )
      }
      return (
        <blockquote className="my-5 border-l-2 border-line pl-4 [&_p]:my-2">
          {x.tokens.map((b, i) => (
            <Block key={i} t={b} />
          ))}
        </blockquote>
      )
    }
    case 'code': {
      const x = t as Tokens.Code
      const [lang = 'text', ...meta] = (x.lang ?? '').split(/\s+/)
      const figure = lang === 'figure' ? figures[meta[0] ?? ''] : undefined
      if (figure) return <figure className="my-8">{figure()}</figure>
      const file = meta.join(' ').replace(/^title=/, '').replace(/^"|"$/g, '')
      return (
        <div className="my-6">
          <CodeBlock
            code={x.text}
            language={lang === 'sh' || lang === 'shell' || lang === 'zsh' ? 'bash' : lang}
            filename={file || lang}
            accent="#6cb4ff"
            showLineNumbers={lang !== 'text' && x.text.split('\n').length > 4}
            className="text-[13px]"
          />
        </div>
      )
    }
    case 'table': {
      const x = t as Tokens.Table
      return (
        <div className="my-6 overflow-x-auto rounded-xl border border-line">
          <table className="w-full border-collapse text-left text-[14px] leading-6">
            <thead>
              <tr className="bg-fill/60">
                {x.header.map((c, i) => (
                  <th key={i} className="border-b border-line px-4 py-2.5 font-mono text-[12px] font-medium tracking-wide text-faint uppercase">
                    <Inline tokens={c.tokens} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {x.rows.map((r, i) => (
                <tr key={i} className="border-b border-line last:border-0">
                  {r.map((c, j) => (
                    <td key={j} className={`px-4 py-2.5 align-top ${j === 0 ? 'text-ink' : 'text-dim'}`}>
                      <Inline tokens={c.tokens} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    case 'text': {
      const x = t as Tokens.Text
      return <Inline tokens={x.tokens ?? [t]} />
    }
    default:
      return null
  }
}

/** A list item: tight items are inline text, loose ones hold blocks. */
function ListBody({ tokens }: { tokens: Token[] }) {
  return (
    <>
      {tokens.map((b, i) =>
        b.type === 'text' ? (
          <span key={i}>
            <Inline tokens={(b as Tokens.Text).tokens ?? [b]} />
          </span>
        ) : (
          <div key={i} className="[&>p]:my-1.5">
            <Block t={b} />
          </div>
        ),
      )}
    </>
  )
}
