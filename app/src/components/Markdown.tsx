// Just enough markdown for a clippy's reply: fenced code blocks with a copy
// button, inline code, bold and lists. Links render as plain text on
// purpose: a clippy's words should never become a click target.

import { useState, type ReactNode } from 'react'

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

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div style={{ position: 'relative' }} className="code">
      <pre>{code}</pre>
      <button
        className="icon-btn copy"
        style={{ position: 'absolute', top: 4, right: 4 }}
        title="Copy"
        onClick={() => {
          navigator.clipboard?.writeText(code)
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        }}
      >
        {copied ? '✓' : '⧉'}
      </button>
    </div>
  )
}

export function Markdown({ text }: { text: string }) {
  const parts = text.split(/```[^\n]*\n?/)
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <CodeBlock key={i} code={part.replace(/\n$/, '')} />
        ) : (
          <span key={i}>{inline(part, String(i))}</span>
        ),
      )}
    </>
  )
}
