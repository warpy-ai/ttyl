// An artifact as the mate writes it (#839): the side panel opens on its
// first words and draws what is whole so far. Markdown goes by block, a
// table and the source of a diagram or code by line, a page in a frame
// that can run nothing, on a short delay; an image waits to be whole. What
// is still being written shows dim after it. None of this is stored: when
// the tool completes, the artifact's version replaces it.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cutDraft, pageSrcdoc, type ArtifactDraft } from '../lib/artifactDraft.ts'
import { extOf, parseTable } from '../lib/artifacts.ts'
import { docBlocks } from '../lib/markdown.ts'
import { Reply } from './Reply.tsx'
import { t } from '../lib/i18n/index.ts'

/** How long a page waits after its last words before the frame draws it again. */
export const PAGE_DEBOUNCE_MS = 300

/** `value` once it stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const h = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(h)
  }, [value, ms])
  return settled
}

/** One block of Markdown, drawn once however much follows it. */
const Block = memo(function Block({ text }: { text: string }) {
  return <Reply text={text} fresh={false} className="sub-reply" />
})

/** A table's rows as the artifact tab draws them. */
export function TableView({ text, sep }: { text: string; sep: ',' | '\t' }) {
  const [head = [], ...rows] = parseTable(text, sep)
  return (
    <div className="md">
      <div className="md-table">
        <table>
          <thead>
            <tr>
              {head.map((c, i) => (
                <th key={i}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Keeps the end of what is written in view, until you scroll up to read. */
function useFollow(dep: unknown) {
  const end = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const scroller = end.current?.closest('.sub-body')
    if (!scroller) return
    const onScroll = () => (pinned.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80)
    scroller.addEventListener('scroll', onScroll)
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [])
  useLayoutEffect(() => {
    if (pinned.current) end.current?.scrollIntoView({ block: 'end' })
  }, [dep])
  return end
}

export function LiveCanvas({ draft }: { draft: ArtifactDraft }) {
  const { kind, name, content } = draft
  const cut = useMemo(() => cutDraft(kind, content), [kind, content])
  const blocks = useMemo(() => (kind === 'doc' ? docBlocks(cut.head) : []), [kind, cut.head])
  const html = useSettled(kind === 'page' ? content : '', PAGE_DEBOUNCE_MS)
  const end = useFollow(content.length)
  const ext = extOf(name)

  return (
    <div className="live" aria-live="off">
      <div className="live-status">
        <span className="live-dot" aria-hidden />
        {t('Writing {name}…', { name })}
      </div>
      {kind === 'doc' ? (
        <div className="doc">
          {blocks.map((b, i) => (
            <div key={i} className="doc-block">
              <div className="doc-text">
                <Block text={b.text} />
              </div>
            </div>
          ))}
          {cut.tail && <p className="live-tail">{cut.tail}</p>}
        </div>
      ) : kind === 'table' ? (
        <>
          <TableView text={cut.head} sep={ext === 'tsv' ? '\t' : ','} />
          {cut.tail && <p className="live-tail mono">{cut.tail}</p>}
        </>
      ) : kind === 'page' ? (
        // Nothing runs here: scripts and the network are off until the version is made.
        <iframe className="art-frame live-frame" sandbox="" srcDoc={pageSrcdoc(html)} title={name} />
      ) : kind === 'image' ? (
        <p className="live-tail">{t('The image shows when it is finished.')}</p>
      ) : (
        <>
          <pre className="live-src mono">
            {cut.head}
            <span className="live-tail">{cut.tail}</span>
          </pre>
          {kind === 'diagram' && <p className="live-tail">{t('The diagram draws when it is finished.')}</p>}
        </>
      )}
      <div ref={end} />
    </div>
  )
}

/** A change the mate is writing to a file that is already there. */
export function LiveChange({ draft }: { draft: ArtifactDraft }) {
  return (
    <div className="live-change">
      <div className="live-status">
        <span className="live-dot" aria-hidden />
        {t('Writing a change to {name}…', { name: draft.name })}
      </div>
      <pre className="live-src mono">{draft.change}</pre>
    </div>
  )
}
