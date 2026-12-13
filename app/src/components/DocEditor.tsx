// Your side of a mate's doc (docs/ARTIFACTS-PHASE-3.md, C7): the doc as you
// read it, with a margin to comment on a line, and a plain Markdown editor.
// Saving makes the next version and wakes the mate; a comment wakes it too,
// with any others made within 30 s. ttyld refuses a save from a version
// that is no longer the latest, and the editor then shows what the mate
// changed and lets you choose (lib/docEdit.ts).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { ArtifactAuthor, ArtifactChanges, ArtifactComment } from '../lib/types.ts'
import { carryOver, dirty, isOpen, placeComments, placedFrom, type DocEdit, type DocEditEvent, type Placed } from '../lib/docEdit.ts'
import { blockOf, docBlocks } from '../lib/markdown.ts'
import { diffRows } from '../lib/pulls.ts'
import { typingIn } from '../lib/asks.ts'
import { Reply } from './Reply.tsx'
import { t } from '../lib/i18n/index.ts'
import { keyLabel, modDown } from '../lib/keys.ts'

const errorText = (e: unknown) => String((e as Error).message ?? e)

/**
 * A doc as you read it, a block at a time, each with a margin. The margin
 * counts a block's open comments and offers "Comment" on it. ↑↓ (or j/k)
 * pick a block, C or ⏎ comments on it, E edits the doc.
 */
export function DocView({
  bridge,
  id,
  version,
  text,
  comments,
  onEdit,
}: {
  bridge: Bridge
  id: string
  version: number
  text: string
  comments: readonly ArtifactComment[]
  /** Offered on the latest version only. */
  onEdit?(): void
}) {
  const blocks = useMemo(() => docBlocks(text), [text])
  const diffs = useDiffsTo(bridge, id, version, placedFrom(comments, version))
  const placed = placeComments(comments, version, diffs)
  const byBlock = new Map<number, Placed[]>()
  for (const p of placed) {
    if (p.line === null) continue
    const i = blockOf(blocks, p.line)
    byBlock.set(i, [...(byBlock.get(i) ?? []), p])
  }
  const adrift = placed.filter((p) => p.line === null)

  const [picked, setPicked] = useState<number | null>(null)
  // The version and line a comment is being written on: a new version
  // arriving meanwhile doesn't move it.
  const [composing, setComposing] = useState<{ version: number; line: number } | null>(null)
  const [draft, setDraft] = useState('')
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (picked !== null) ref.current?.querySelector(`[data-block="${picked}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [picked])

  const compose = (i: number) => {
    setPicked(i)
    setComposing({ version, line: blocks[i]!.line })
    setDraft('')
    setError(null)
  }
  const close = () => {
    setComposing(null)
    ref.current?.focus()
  }
  const post = async () => {
    const body = draft.trim()
    if (!body || posting || !composing) return
    setPosting(true)
    setError(null)
    try {
      // The stream brings it back, with ttyld's id and when it goes out.
      await bridge.api<ArtifactComment>('POST', `/v1/artifacts/${id}/comments`, { ...composing, body })
      setDraft('')
      close()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setPosting(false)
    }
  }
  const onKey = (e: KeyboardEvent) => {
    if (typingIn(e.target) || modDown(e) || e.ctrlKey || e.altKey || !blocks.length) return
    const k = e.key
    const at = picked ?? -1
    if (k === 'ArrowDown' || k === 'j') (e.preventDefault(), setPicked(Math.min(at + 1, blocks.length - 1)))
    else if (k === 'ArrowUp' || k === 'k') (e.preventDefault(), setPicked(Math.max(at - 1, 0)))
    else if ((k === 'c' || k === 'Enter') && e.target === e.currentTarget) (e.preventDefault(), compose(Math.max(at, 0)))
    else if (k === 'e' && onEdit) (e.preventDefault(), onEdit())
    else if (k === 'Escape' && picked !== null) (e.preventDefault(), setPicked(null))
  }

  return (
    <div
      ref={ref}
      className="doc"
      tabIndex={0}
      onKeyDown={onKey}
      aria-label={onEdit ? t('The doc. ↑↓ pick a line, C comments on it, E edits the doc.') : t('The doc. ↑↓ pick a line, C comments on it.')}
    >
      {adrift.length > 0 && (
        <div className="doc-adrift">
          <div className="doc-adrift-head">{t('On lines that changed since')}</div>
          {adrift.map((p) => (
            <Note key={p.comment.id} c={p.comment} shown={version} />
          ))}
        </div>
      )}
      {blocks.map((b, i) => {
        const here = byBlock.get(i) ?? []
        const writing = composing && blockOf(blocks, composing.line) === i ? composing : null
        const open = here.filter((p) => isOpen(p.comment)).length
        return (
          <div
            key={i}
            data-block={i}
            className={`doc-block${b.item ? ' item' : ''}${picked === i ? ' picked' : ''}`}
            // Selecting text in a block picks it, so its margin offers "Comment".
            onMouseUp={() => window.getSelection()?.toString().trim() && setPicked(i)}
          >
            <button
              className={`doc-gutter${open ? ' has' : ''}`}
              tabIndex={-1}
              title={t('Comment on line {line} (C)', { line: b.line })}
              aria-label={open ? t('Comment on line {line}; {n} open', { line: b.line, n: open }) : t('Comment on line {line} (C)', { line: b.line })}
              onClick={() => compose(i)}
            >
              {open || '+'}
            </button>
            <div className="doc-text">
              <Reply text={b.text} fresh={false} className="sub-reply" />
            </div>
            {here.map((p) => (
              <Note key={p.comment.id} c={p.comment} shown={version} />
            ))}
            {writing && (
              <div className="doc-compose">
                <textarea
                  autoFocus
                  rows={2}
                  value={draft}
                  disabled={posting}
                  placeholder={t('Comment on line {line} for the mate. Enter adds it.', { line: writing.line })}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') (e.preventDefault(), close())
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), void post())
                  }}
                />
                {error && <div className="sub-error">{error}</div>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** One comment: what you said, where, and whether the mate has it yet. */
function Note({ c, shown }: { c: ArtifactComment; shown: number }) {
  const where = c.version === shown ? t('line {line}', { line: c.line }) : t('v{n}, line {line}', { n: c.version, line: c.line })
  const state = c.resolved_by != null ? t('answered in v{n}', { n: c.resolved_by }) : c.sent_at != null ? t('sent to the mate') : t('not sent yet')
  return (
    <div className={`doc-note${isOpen(c) ? '' : ' resolved'}`}>
      <div className="doc-note-body">{c.body}</div>
      <div className="doc-note-meta">
        {where} · {state}
      </div>
    </div>
  )
}

/** Each version's diff to `to`, read once; null when there is none, as for a pruned version. */
function useDiffsTo(bridge: Bridge, id: string, to: number, from: number[]): ReadonlyMap<number, string | null> {
  const [got, setGot] = useState<Map<string, string | null>>(new Map())
  const key = from.join()
  useEffect(() => {
    for (const v of from) {
      const k = `${v}>${to}`
      if (got.has(k)) continue
      bridge
        .api<ArtifactChanges>('GET', `/v1/artifacts/${id}/changes?from=${v}&to=${to}`)
        .then((c) => c.diff)
        .catch(() => null)
        .then((diff) => setGot((m) => new Map(m).set(k, diff)))
    }
  }, [bridge, id, to, key])
  return useMemo(() => new Map(from.filter((v) => got.has(`${v}>${to}`)).map((v) => [v, got.get(`${v}>${to}`)!])), [got, to, key])
}

/**
 * The doc as plain Markdown, while you edit it. Mod+S saves, Esc leaves when
 * nothing changed. A newer version arriving first stops the save and shows
 * what it changed, with ways on.
 */
export function DocEditor({
  bridge,
  id,
  edit,
  author,
  update,
  save,
}: {
  bridge: Bridge
  id: string
  edit: Exclude<DocEdit, { at: 'viewing' }>
  /** Who wrote a version, to say who made the newer one. */
  author(n: number): ArtifactAuthor | undefined
  update(e: DocEditEvent): void
  save(base: number, text: string): void
}) {
  const [confirming, setConfirming] = useState(false)
  const source = useRef<HTMLTextAreaElement>(null)
  const leave = () => (dirty(edit) ? setConfirming(true) : update({ do: 'cancel' }))
  const stay = () => {
    setConfirming(false)
    source.current?.focus()
  }
  return (
    <div className="doc-editor">
      <div className="doc-edit-bar">
        <span>{edit.at === 'saving' ? t('Saving…') : t('Editing v{n}', { n: edit.base })}</span>
        <span className="dim">{t('Markdown')}</span>
        <span style={{ flex: 1 }} />
        {confirming ? (
          <>
            <span>{t('Throw away your changes?')}</span>
            {/* Your text is the one to keep by default: ⏎ or Esc goes back to it. */}
            <button className="btn" autoFocus onClick={stay} onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), stay())}>
              {t('Keep editing')}
            </button>
            <button className="btn danger" onClick={() => update({ do: 'cancel' })}>
              {t('Throw away')}
            </button>
          </>
        ) : (
          <>
            <button className="btn" disabled={edit.at === 'saving'} title="Esc" onClick={leave}>
              {t('Cancel')}
            </button>
            <button className="btn primary" disabled={edit.at !== 'editing'} title={keyLabel('Mod+S')} onClick={() => edit.at === 'editing' && save(edit.base, edit.text)}>
              {t('Save')}
            </button>
          </>
        )}
      </div>
      {edit.at === 'editing' && edit.error && <div className="sub-error">{edit.error}</div>}
      {edit.at === 'stale' && <Stale bridge={bridge} id={id} edit={edit} by={author(edit.latest)} update={update} save={save} />}
      <textarea
        ref={source}
        className="doc-source mono"
        autoFocus
        spellCheck={false}
        value={edit.text}
        readOnly={edit.at === 'saving'}
        aria-label={t('The doc’s Markdown')}
        onChange={(e) => update({ do: 'type', text: e.target.value })}
        onKeyDown={(e) => {
          if (modDown(e) && (e.key === 's' || e.key === 'Enter')) {
            e.preventDefault()
            if (edit.at === 'editing') save(edit.base, edit.text)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            leave()
          }
        }}
      />
    </div>
  )
}

/**
 * A newer version came in while you edited: what it changed, and three
 * ways on. Its changes carry over onto yours when you touched other lines.
 */
function Stale({
  bridge,
  id,
  edit,
  by,
  update,
  save,
}: {
  bridge: Bridge
  id: string
  edit: Extract<DocEdit, { at: 'stale' }>
  by: ArtifactAuthor | undefined
  update(e: DocEditEvent): void
  save(base: number, text: string): void
}) {
  const { base, latest } = edit
  const key = `${base}>${latest}`
  const [got, setGot] = useState<{ key: string; theirs: string; diff: string | null } | { key: string; error: string } | null>(null)
  useEffect(() => {
    let live = true
    Promise.all([
      bridge.artifactBytes(id, latest).then((b) => new TextDecoder().decode(b)),
      bridge
        .api<ArtifactChanges>('GET', `/v1/artifacts/${id}/changes?from=${base}&to=${latest}`)
        .then((c) => c.diff)
        .catch(() => null),
    ])
      .then(([theirs, diff]) => live && setGot({ key, theirs, diff }))
      .catch((e) => live && setGot({ key, error: errorText(e) }))
    return () => {
      live = false
    }
  }, [bridge, id, key])
  const ready = got?.key === key && 'theirs' in got ? got : null
  // Recomputed as you type: an edit of another line carries over again.
  const merged = useMemo(() => (ready?.diff ? carryOver(edit.text, ready.diff) : null), [ready, edit.text])
  const rows = useMemo(() => (ready?.diff ? diffRows(ready.diff) : []), [ready])

  return (
    <div className="doc-stale" role="alert">
      <div>
        {by === 'owner'
          ? t('v{n} was saved elsewhere while you edited v{base}. Your text is still here.', { n: latest, base })
          : t('The mate published v{n} while you edited v{base}. Your text is still here.', { n: latest, base })}
      </div>
      {got?.key === key && 'error' in got && <div className="sub-error">{got.error}</div>}
      {rows.length > 0 && (
        <div className="pr-diff mono art-diff doc-stale-diff" role="table" aria-label={t('Changes from v{from} to v{to}', { from: base, to: latest })}>
          {rows.map((r, i) =>
            r.t === 'hunk' || r.t === 'note' ? (
              <div key={i} className="pr-hunk">
                {r.text}
              </div>
            ) : (
              <div key={i} className={`pr-line ${r.t}`} role="row">
                <span className="pr-sign">{r.t === 'add' ? '+' : r.t === 'del' ? '−' : ' '}</span>
                <span className="pr-code">{r.text || ' '}</span>
              </div>
            ),
          )}
        </div>
      )}
      {ready && (
        <div className="doc-stale-actions">
          {merged !== null && (
            <button className="btn primary" title={t('v{n} changed other lines than yours', { n: latest })} onClick={() => update({ do: 'rebase', latest, from: ready.theirs, text: merged })}>
              {t('Add v{n}’s changes to mine', { n: latest })}
            </button>
          )}
          <button
            className="btn"
            title={t('Your text becomes the next version, without v{n}’s changes', { n: latest })}
            onClick={() => {
              update({ do: 'rebase', latest, from: ready.theirs, text: edit.text })
              save(latest, edit.text)
            }}
          >
            {t('Save mine over v{n}', { n: latest })}
          </button>
          <button className="btn" title={t('Throw away your text and edit v{n}', { n: latest })} onClick={() => update({ do: 'rebase', latest, from: ready.theirs, text: ready.theirs })}>
            {t('Start over from v{n}', { n: latest })}
          </button>
        </div>
      )}
    </div>
  )
}
