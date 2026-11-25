// Just enough markdown for a mate's reply: fenced code blocks (Rare UI's code
// block, with highlighting and a copy button), inline code, bold and lists.
// Links render as plain text on purpose: a mate's words should never become
// a click target.

import { lazy, Suspense, type CSSProperties, type ReactNode } from 'react'

// Highlighting is the heaviest part of the UI, and most replies have no code,
// so it loads the first time one does.
const CodeBlock = lazy(() => import('./rare/code-block.tsx'))

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(`[^`]+`|\*\*[^*]+\*\*)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    if (tok.startsWith('`')) out.push(<code key={`${key}-${i++}`}>{tok.slice(1, -1)}</code>)
    else out.push(<strong key={`${key}-${i++}`}>{tok.slice(2, -2)}</strong>)
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** Splits text on ``` fences into prose and code, keeping each fence's language. */
export function split(text: string): ({ kind: 'text'; text: string } | { kind: 'code'; code: string; lang: string })[] {
  const out: ({ kind: 'text'; text: string } | { kind: 'code'; code: string; lang: string })[] = []
  const re = /```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) })
    out.push({ kind: 'code', lang: m[1]!.trim().toLowerCase(), code: m[2]!.replace(/\n$/, '') })
    last = re.lastIndex
    if (m[0].length === 0) break
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

/** The code block has its own margin, so blank lines next to it only add a gap. */
function trimAroundCode(text: string, afterCode: boolean, beforeCode: boolean): string {
  let t = text
  if (afterCode) t = t.replace(/^\n+/, '')
  if (beforeCode) t = t.replace(/\n+$/, '')
  return t
}

// Smoked glass instead of the component's solid card (docs/DESIGN.md).
const GLASS = { '--cb-bg': 'var(--code-glass)' } as CSSProperties

/** `accent` is the mate's tint, so its code reads as its own. */
export function Markdown({ text, accent }: { text: string; accent?: string }) {
  const parts = split(text)
  return (
    <>
      {parts.map((part, i) =>
        part.kind === 'code' ? (
          <Suspense key={i} fallback={<pre>{part.code}</pre>}>
            <CodeBlock
              className="reply-code"
              code={part.code}
              language={part.lang || 'text'}
              filename={part.lang || 'code'}
              accent={accent}
              showLineNumbers={part.code.split('\n').length > 4}
              style={GLASS}
            />
          </Suspense>
        ) : (
          <span key={i}>{inline(trimAroundCode(part.text, i > 0, i < parts.length - 1), String(i))}</span>
        ),
      )}
    </>
  )
}
