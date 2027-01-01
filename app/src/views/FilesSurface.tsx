// The side panel's Files surface (#1088): the folders a mate works in as a
// tree on the left, one file on the right. Read-only.
//
// The tree asks ttyld for one folder at a time (lib/files.ts, #1085) and
// keeps what it loaded, so a folder closed and opened again draws at once.
// What is open and selected lives in this tab's own state: the panel keeps
// surface bodies mounted (#1086), so switching tabs keeps it, and a tab
// for another mate starts empty. The viewer picks by file type: an image,
// a preview of Markdown or a page (in a frame that runs nothing), lines of
// text, or only the name and size for a binary or a file over the cap.

import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, File, FileCode, FileText, Folder, FolderOpen, ImageIcon } from 'lucide-react'
import type { Bridge } from '../lib/bridge.ts'
import { pageSrcdoc } from '../lib/artifactDraft.ts'
import {
  EMPTY_FILES,
  extOf,
  fetchTree,
  fileSize,
  imageUrl,
  joinPath,
  readFile,
  shown,
  splitRoot,
  toggleOpen,
  treeError,
  viewerFor,
  type FileRead,
  type FilesState,
  type TreeView,
} from '../lib/files.ts'
import { t } from '../lib/i18n/index.ts'
import { fileHtml } from '../lib/markdown.ts'
import { captainOf } from '../lib/scope.ts'
import { Reply } from '../components/Reply.tsx'
import { ImageViewer } from '../components/ImageViewer.tsx'
import './files.css'

interface Props {
  bridge: Pick<Bridge, 'api' | 'revealTreeFile' | 'fileDiagram'>
  /** Whose folders these are, a mate's id or the Captain's (lib/scope.ts): the tree shows nothing else. */
  mate: string
  scope: string
  hidden: boolean
}

type Listing = TreeView | { error: string }
export type Shown = { path: string; read: FileRead } | { path: string; error: string } | { path: string; loading: true }

/** Lines drawn before "Show all": a long file stays quick to open. */
export const FIRST_LINES = 4000

/** Another mate's tree is a new one: nothing open, selected or loaded carries over, and no answer for the old mate lands in it. */
export function FilesSurface(props: Props) {
  return <Files key={props.scope} {...props} />
}

function Files({ bridge, mate, hidden }: Props) {
  const [state, setState] = useState<FilesState>(EMPTY_FILES)
  const [roots, setRoots] = useState<string[] | { error: string } | null>(null)
  const [dirs, setDirs] = useState<Record<string, Listing>>({})
  const [file, setFile] = useState<Shown | null>(null)
  const asked = useRef(new Set<string>())
  const live = useRef(true)
  const readVersion = useRef(0)
  // Set again on mount: StrictMode mounts twice, and a cleared flag would drop every answer.
  useEffect(() => {
    live.current = true
    return () => void (live.current = false)
  }, [])

  useEffect(() => {
    let live = true
    fetchTree(bridge, mate).then(
      (v) => live && setRoots(v.roots),
      (e) => live && setRoots({ error: treeError(e) }),
    )
    return () => {
      live = false
    }
  }, [bridge, mate])

  const load = useCallback(
    (path: string) => {
      if (asked.current.has(path)) return
      asked.current.add(path)
      fetchTree(bridge, mate, path).then(
        (v) => live.current && setDirs((d) => ({ ...d, [path]: v })),
        (e) => live.current && setDirs((d) => ({ ...d, [path]: { error: treeError(e) } })),
      )
    },
    [bridge, mate],
  )

  // Roots open at first; any folder open loads once.
  useEffect(() => {
    if (Array.isArray(roots)) roots.forEach(load)
  }, [roots, load])
  useEffect(() => {
    state.open.forEach(load)
  }, [state.open, load])

  const open = (path: string) => {
    setState((s) => ({ ...s, selected: path }))
    const version = ++readVersion.current
    setFile({ path, loading: true })
    readFile(bridge, mate, path).then(
      (read) => live.current && readVersion.current === version && setFile({ path, read }),
      (e) => live.current && readVersion.current === version && setFile({ path, error: treeError(e) }),
    )
  }

  const row = (path: string, depth: number) => {
    const listing = dirs[path]
    if (!listing) return <div className="fsurf-note" style={{ paddingLeft: pad(depth) }}>{t('Loading…')}</div>
    if ('error' in listing) return <ErrorRow error={listing.error} depth={depth} />
    const list = shown(listing.entries, hidden)
    return (
      <>
        {list.map((e) => {
          const p = joinPath(path, e.name)
          if (e.dir) {
            const isOpen = state.open.includes(p)
            return (
              <div key={p} role="treeitem" aria-expanded={isOpen}>
                <button className="fsurf-row" style={{ paddingLeft: pad(depth) }} title={p} onClick={() => setState((s) => toggleOpen(s, p))}>
                  <ChevronRight className={`fsurf-chev${isOpen ? ' on' : ''}`} size={12} aria-hidden />
                  {isOpen ? <FolderOpen size={14} aria-hidden /> : <Folder size={14} aria-hidden />}
                  <span className="fsurf-name">{e.name}</span>
                </button>
                {isOpen && <div role="group">{row(p, depth + 1)}</div>}
              </div>
            )
          }
          const Icon = iconFor(e.name)
          return (
            <button
              key={p}
              role="treeitem"
              aria-selected={state.selected === p}
              className={`fsurf-row file${state.selected === p ? ' on' : ''}${e.link ? ' link' : ''}`}
              style={{ paddingLeft: pad(depth) + 12 }}
              title={p}
              onClick={() => open(p)}
            >
              <Icon size={14} aria-hidden />
              <span className="fsurf-name">{e.name}</span>
            </button>
          )
        })}
        {listing.more > 0 && (
          <div className="fsurf-note" style={{ paddingLeft: pad(depth) + 12 }}>
            {t('{n} more not listed', { n: listing.more })}
          </div>
        )}
        {list.length === 0 && listing.more === 0 && (
          <div className="fsurf-note" style={{ paddingLeft: pad(depth) + 12 }}>
            {t('Empty')}
          </div>
        )}
      </>
    )
  }

  return (
    <div className="fsurf">
      <div className="fsurf-tree" role="tree" aria-label={t('Files')}>
        {roots === null ? (
          <div className="fsurf-note">{t('Loading…')}</div>
        ) : !Array.isArray(roots) ? (
          <ErrorRow error={roots.error} depth={0} />
        ) : roots.length === 0 ? (
          <div className="fsurf-note">{captainOf(mate) === null ? t('This mate works in no folder.') : t('This workspace has no folder.')}</div>
        ) : (
          roots.map((r) => (
            <div key={r} className="fsurf-root" role="group" aria-label={r}>
              <div className="fsurf-root-label">{r}</div>
              {row(r, 0)}
            </div>
          ))
        )}
      </div>
      <div className="fsurf-view">
        {file ? <Viewer key={file.path} shown={file} onReveal={() => bridge.revealTreeFile(mate, file.path)} diagram={bridge.fileDiagram} /> : <div className="fsurf-empty">{t('Pick a file to see it here.')}</div>}
      </div>
    </div>
  )
}

const pad = (depth: number) => 8 + depth * 12

function iconFor(name: string) {
  const ext = extOf(name)
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif', 'bmp'].includes(ext)) return ImageIcon
  if (['md', 'markdown', 'txt'].includes(ext)) return FileText
  if (['ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'go', 'swift', 'json', 'toml', 'yaml', 'yml', 'html', 'css', 'sh', 'mmd'].includes(ext)) return FileCode
  return File
}

/** A refusal or a failure, as one plain row. */
export function ErrorRow({ error, depth }: { error: string; depth: number }) {
  return (
    <div className="fsurf-note fsurf-error" role="alert" style={{ paddingLeft: pad(depth) + 12 }}>
      {error === 'refused' ? t('ttyld refused this path: it is outside the folders shown here.') : error}
    </div>
  )
}

/** One file. `art` draws a small picture at whole multiples of its size, with hard pixels. */
export function Viewer({ shown: s, onReveal, diagram, art = false }: { shown: Shown; onReveal: () => Promise<void>; diagram: Bridge['fileDiagram']; art?: boolean }) {
  const [pane, setPane] = useState<'preview' | 'source'>('preview')
  const [closeup, setCloseup] = useState(false)
  const [all, setAll] = useState(false)
  const [revealError, setRevealError] = useState<string | null>(null)
  const reveal = () => {
    setRevealError(null)
    void onReveal().catch((e) => setRevealError(treeError(e)))
  }
  const { rest } = splitRoot(s.path)
  const name = s.path.slice(s.path.lastIndexOf('/') + 1)
  const head = (size?: number) => (
    <div className="fsurf-head">
      <span className="fsurf-path mono" title={s.path}>
        {rest || name}
      </span>
      {size !== undefined && <span className="fsurf-size">{fileSize(size)}</span>}
    </div>
  )
  if ('loading' in s)
    return (
      <>
        {head()}
        <div className="fsurf-note">{t('Loading…')}</div>
      </>
    )
  if ('error' in s)
    return (
      <>
        {head()}
        <ErrorRow error={s.error} depth={0} />
      </>
    )
  const f = s.read
  const kind = viewerFor(f)
  const url = kind === 'image' ? imageUrl(f) : null
  const info = kind === 'info' || (kind === 'image' && !url)
  const previewable = kind === 'markdown' || kind === 'html' || kind === 'diagram'
  const text = f.text ?? ''

  return (
    <>
      {head(f.size)}
      {previewable && (
        <div className="pr-views" role="tablist">
          {(['preview', 'source'] as const).map((p) => (
            <button key={p} role="tab" aria-selected={pane === p} className={`pr-view${pane === p ? ' on' : ''}`} onClick={() => setPane(p)}>
              {p === 'preview' ? t('Preview') : t('Source')}
            </button>
          ))}
        </div>
      )}
      <div className="fsurf-body" data-viewer={info ? 'info' : kind}>
        {info ? (
          <div className="fsurf-info">
            <div className="fsurf-info-name">{name}</div>
            <div className="fsurf-info-size">{fileSize(f.size)}</div>
            {f.cut && <div className="fsurf-cut">{t('This file is too big for the panel, so it isn’t shown.')}</div>}
            {!f.cut && f.binary && <div className="fsurf-cut">{t('Not a text file.')}</div>}
            <button className="link" onClick={reveal}>
              {t('Show in Finder')}
            </button>
            {revealError && <ErrorRow error={revealError} depth={0} />}
          </div>
        ) : kind === 'image' ? (
          <button className="fsurf-image" title={t('Open up close')} onClick={() => setCloseup(true)}>
            <img src={url!} alt={name} onLoad={art ? (e) => wholePixels(e.currentTarget) : undefined} />
          </button>
        ) : kind === 'markdown' && pane === 'preview' ? (
          <div className="fsurf-md">
            <Reply text={text} html={fileHtml(text)} fresh={false} className="sub-reply" />
          </div>
        ) : kind === 'diagram' && pane === 'preview' ? (
          <Diagram title={name} text={text} render={diagram} />
        ) : kind === 'html' && pane === 'preview' ? (
          // A project's page can say anything: nothing in it runs, and it reaches no network.
          <iframe className="art-frame fsurf-frame" sandbox="" srcDoc={pageSrcdoc(text)} title={name} />
        ) : (
          <Lines text={text} all={all} onAll={() => setAll(true)} />
        )}
      </div>
      {closeup && url && <ImageViewer images={[{ name, url, title: s.path }]} onClose={() => setCloseup(false)} />}
    </>
  )
}

/** Pixel art smaller than its room grows by whole steps: a fraction would blur it. */
function wholePixels(img: HTMLImageElement) {
  const room = img.parentElement!
  const pad = 32
  const scale = Math.floor(Math.min((room.clientWidth - pad) / img.naturalWidth, (room.clientHeight - pad) / img.naturalHeight))
  if (!Number.isFinite(scale) || scale < 2) return
  img.style.width = `${img.naturalWidth * scale}px`
  img.style.imageRendering = 'pixelated'
}

function Diagram({ title, text, render }: { title: string; text: string; render: Bridge['fileDiagram'] }) {
  const [doc, setDoc] = useState<{ html: string } | { error: string } | null>(null)
  useEffect(() => {
    let live = true
    render(text).then(
      (html) => live && setDoc({ html }),
      (error) => live && setDoc({ error: treeError(error) }),
    )
    return () => { live = false }
  }, [text, render])
  if (doc === null) return <div className="fsurf-note">{t('Loading…')}</div>
  if ('error' in doc) return <ErrorRow error={doc.error} depth={0} />
  return <iframe className="art-frame fsurf-frame" sandbox="allow-scripts" srcDoc={doc.html} title={title} />
}

/** A read-only column of text with line numbers, drawn like a pull request's patch. */
function Lines({ text, all, onAll }: { text: string; all: boolean; onAll: () => void }) {
  const lines = text.split('\n')
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  const drawn = all ? lines : lines.slice(0, FIRST_LINES)
  return (
    <div className="pr-diff mono fsurf-lines" role="table">
      {drawn.map((l, i) => (
        <div key={i} className="pr-line" role="row">
          <span className="pr-ln">{i + 1}</span>
          <span className="pr-code">{l}</span>
        </div>
      ))}
      {drawn.length < lines.length && (
        <button className="link fsurf-all" onClick={onAll}>
          {t('Show all {n} lines', { n: lines.length })}
        </button>
      )}
    </div>
  )
}
