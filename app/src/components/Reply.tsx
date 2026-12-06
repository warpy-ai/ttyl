// A mate's reply, a pull request's description or a comment: Rare UI's
// streaming response over GitHub-flavoured markdown (lib/markdown.ts). A
// reply that arrives while the box is open develops in word by word; history
// shows at once. Fenced code hands off to Rare UI's code block once it has
// landed, so it keeps highlighting and the copy button.

import { lazy, Suspense, useCallback, useEffect, useState, type CSSProperties } from 'react'
import { StreamingResponse } from './rare/streaming-response.tsx'
import type { Refs } from '../lib/refs.ts'
import { guessLanguage, languageName, prismLanguage } from '../lib/markdown.ts'
import type { Rating } from '../lib/types.ts'

// Highlighting is the heaviest part of the UI, and most replies have no code,
// so it and the extra grammars load the first time one does.
export const CodeBlock = lazy(() => import('../lib/prism-langs.ts').then((m) => m.ready).then(() => import('./rare/code-block.tsx')))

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
  const renderCode = useCallback(
    (lang: string, code: string) => {
      // The fence's language, or a guess for an unlabelled one; GitHub's colours for it.
      const prism = lang ? prismLanguage(lang) : guessLanguage(code)
      return (
        <Suspense fallback={<pre className="mono">{code}</pre>}>
          <CodeBlock
            className="reply-code"
            code={code}
            language={prism}
            filename={prism === 'text' ? lang || 'code' : languageName(prism)}
            accent={accent}
            palette="github"
            showLineNumbers={code.split('\n').length > 4}
            style={GLASS}
          />
        </Suspense>
      )
    },
    [accent],
  )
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
