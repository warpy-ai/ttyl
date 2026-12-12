// A mate's reply, a pull request's description or a comment: Rare UI's
// streaming response over GitHub-flavoured markdown (lib/markdown.ts), in
// the quiet reply look (reply.css). A reply that arrives while the box is
// open develops in word by word; history shows at once. Fenced code keeps
// the same well once it has landed and gains greyscale highlighting.

import { lazy, Suspense, useCallback, useEffect, useState, type CSSProperties } from 'react'
import type { PrismTheme } from 'prism-react-renderer'
import { codeLabel, codeLine, CodeFrame, isDiff, StreamingResponse } from './rare/streaming-response.tsx'
import type { Refs } from '../lib/refs.ts'
import { guessLanguage, prismLanguage } from '../lib/markdown.ts'
import type { Rating } from '../lib/types.ts'
import './reply.css'

// Highlighting is the heaviest part of the UI, and most replies have no code,
// so it and the extra grammars load the first time one does.
export const CodeBlock = lazy(() => import('../lib/prism-langs.ts').then((m) => m.ready).then(() => import('./rare/code-block.tsx')))

// Code reads in greys: keywords and names bright, comments muted, the rest body.
const GREY: PrismTheme = {
  plain: { color: 'inherit', backgroundColor: 'transparent' },
  styles: [
    { types: ['comment', 'prolog', 'doctype', 'cdata'], style: { color: 'var(--text-dim)' } },
    { types: ['keyword', 'builtin', 'important', 'atrule', 'rule', 'module', 'control-flow', 'tag', 'selector'], style: { color: 'var(--text)', fontWeight: '500' } },
    { types: ['function', 'function-variable', 'method', 'macro', 'class-name', 'maybe-class-name'], style: { color: 'var(--text)' } },
  ],
}

const Highlighted = lazy(async () => {
  const [{ Highlight }] = await Promise.all([import('prism-react-renderer'), import('../lib/prism-langs.ts').then((m) => m.ready)])
  function Highlighted({ code, language }: { code: string; language: string }) {
    return (
      <Highlight code={code} language={language} theme={GREY}>
        {({ tokens, getTokenProps }) =>
          tokens.map((line, i) => (
            <div key={i} className="md-cb-line">
              {/* Prism draws an empty line as an inline-block "\n", which in a <pre> is a
                  second line: leave the row empty so it keeps the height it had unlit. */}
              {line.filter((token) => !token.empty).map((token, k) => (
                <span key={k} {...getTokenProps({ token })} />
              ))}
            </div>
          ))
        }
      </Highlight>
    )
  }
  return { default: Highlighted }
})

// Smoked glass instead of the component's solid card (docs/DESIGN.md).
export const GLASS = { '--cb-bg': 'var(--code-glass)' } as CSSProperties

/** `fresh` replies animate in; `live` is a draft the mate is still writing,
 * which ends in a caret; `copy` offers the markdown once the reply is shown
 * in full, with thumbs showing `rating` when `onRate` takes a new one and a
 * retry when `onRetry` asks again; `accent` is the mate's tint; `refs` makes links and #N
 * references clickable (lib/refs.ts). `github` is text written on GitHub: it
 * renders as GitHub does, from GitHub's own `html` when ttyld has it, and
 * without the mate-only touches (paths turned into code). */
export function Reply({
  text,
  html,
  github,
  accent,
  fresh,
  live,
  copy,
  rating,
  onRate,
  onRetry,
  refs,
  className,
}: {
  text: string
  html?: string | null
  github?: boolean
  accent?: string
  fresh: boolean
  live?: boolean
  copy?: boolean
  rating?: Rating | null
  /** Rejects when the rating didn't take: the thumbs go back. */
  onRate?(rating: Rating | null): void | Promise<unknown>
  onRetry?(): void
  refs?: Refs
  className?: string
}) {
  // Mounting as "streaming" and settling a frame later plays the whole
  // reply in, since it reaches the app in one piece.
  const [status, setStatus] = useState<'streaming' | 'done'>(fresh ? 'streaming' : 'done')
  useEffect(() => {
    if (status !== 'streaming') return
    const f = requestAnimationFrame(() => setStatus('done'))
    return () => cancelAnimationFrame(f)
  }, [status])
  // The same function every render, so the finished pieces of a growing reply don't redraw.
  const renderCode = useCallback((lang: string, code: string, file: string | null) => {
    // The fence's language, or a guess for an unlabelled one. Diffs and plain
    // text show as they arrived; the plain lines stand in while grammars load.
    const prism = lang ? prismLanguage(lang) : guessLanguage(code)
    const diff = isDiff(lang, code)
    const plain = code.split('\n').map((line, n) => codeLine(line, diff, n))
    return (
      <CodeFrame lang={codeLabel(lang, code)} file={file} text={code}>
        {diff || prism === 'text' ? plain : <Suspense fallback={plain}><Highlighted code={code} language={prism} /></Suspense>}
      </CodeFrame>
    )
  }, [])
  const classes = ['reply', 'md', className].filter(Boolean).join(' ')
  return (
    <StreamingResponse
      className={classes}
      text={text}
      html={html ?? undefined}
      autoCode={!github}
      refs={refs}
      status={live ? 'streaming' : status}
      ink={accent}
      speed={40}
      actions={!!copy}
      defaultFeedback={rating ?? null}
      onFeedback={onRate}
      onRetry={onRetry}
      renderCode={renderCode}
    />
  )
}
