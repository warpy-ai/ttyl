// A mate's reply: Rare UI's streaming response. A reply that arrives while
// the box is open develops in word by word; history shows at once. Fenced
// code hands off to Rare UI's code block once it has landed, so it keeps
// highlighting and the copy button (components/Markdown.tsx did the same).

import { lazy, Suspense, useEffect, useState, type CSSProperties } from 'react'
import { StreamingResponse } from './rare/streaming-response.tsx'
import type { Refs } from '../lib/refs.ts'

const CodeBlock = lazy(() => import('./rare/code-block.tsx'))

// Smoked glass instead of the component's solid card (docs/DESIGN.md).
const GLASS = { '--cb-bg': 'var(--code-glass)' } as CSSProperties

/** `fresh` replies animate in; `accent` is the mate's tint; `refs` makes
 * links and #N references clickable (lib/refs.ts). */
export function Reply({ text, accent, fresh, refs, className }: { text: string; accent?: string; fresh: boolean; refs?: Refs; className?: string }) {
  // Mounting as "streaming" and settling a frame later plays the whole
  // reply in, since it reaches the app in one piece.
  const [status, setStatus] = useState<'streaming' | 'done'>(fresh ? 'streaming' : 'done')
  useEffect(() => {
    if (status !== 'streaming') return
    const f = requestAnimationFrame(() => setStatus('done'))
    return () => cancelAnimationFrame(f)
  }, [status])
  return (
    <StreamingResponse
      className={className ? `reply ${className}` : 'reply'}
      text={text}
      refs={refs}
      status={status}
      ink={accent}
      speed={40}
      actions={false}
      renderCode={(lang, code) => (
        <Suspense fallback={<pre className="mono">{code}</pre>}>
          <CodeBlock
            className="reply-code"
            code={code}
            language={lang.toLowerCase() || 'text'}
            filename={lang.toLowerCase() || 'code'}
            accent={accent}
            showLineNumbers={code.split('\n').length > 4}
            style={GLASS}
          />
        </Suspense>
      )}
    />
  )
}
