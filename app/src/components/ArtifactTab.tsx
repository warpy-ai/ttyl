// An artifact in the side panel (docs/ARTIFACTS-PHASE-1.md, A5): one
// version at a time, drawn with the renderers replies use. A mate wrote
// it, so nothing in it runs in the app: Markdown goes through the reply
// renderer, code shows as text, SVG loads as an image, and a page or a
// diagram runs only in a sandboxed frame (docs/ARTIFACTS-PHASE-2.md, B4).
// A page may talk back to its mate through the frame's bridge, with only
// the grants you gave it (docs/ARTIFACTS-PHASE-3.md, C8). A doc you can
// edit and comment on, which wakes the mate (C7, components/DocEditor.tsx).

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type SetStateAction } from 'react'
import { AppWindow, FileCode, FileText, ImageIcon, Network, Table } from 'lucide-react'
import type { Bridge } from '../lib/bridge.ts'
import type { ArtifactChanges, ArtifactComment, ArtifactGrant, ArtifactKind, ArtifactView } from '../lib/types.ts'
import { frameHost, type FramePort } from '../lib/frameHost.ts'
import { editDoc, VIEWING, type DocEditEvent } from '../lib/docEdit.ts'
import { DocEditor, DocView } from './DocEditor.tsx'
import { LiveCanvas, LiveChange, TableView } from './LiveCanvas.tsx'
import { isProvisional, type ArtifactDraft } from '../lib/artifactDraft.ts'
import {
  afterRestore,
  available,
  canRestore,
  changesFrom,
  dataUrl,
  extOf,
  frameHeight,
  framed,
  hasSource,
  imageType,
  openAt,
  panes,
  parseTable,
  type ArtifactPane,
  type ArtifactTab as Tab,
} from '../lib/artifacts.ts'
import { diffRows, type DiffRow } from '../lib/pulls.ts'
import { prismLanguage } from '../lib/markdown.ts'
import { ago } from '../lib/store.ts'
import { CodeBlock, GLASS } from './Reply.tsx'
import { ImageViewer, type ViewerAction, type ViewerImage } from './ImageViewer.tsx'
import { t } from '../lib/i18n/index.ts'

const GLYPHS = { doc: FileText, code: FileCode, table: Table, image: ImageIcon, page: AppWindow, diagram: Network }

/** What kind of artifact it is, as a small icon. */
export function ArtifactGlyph({ kind, size = 14 }: { kind: ArtifactKind; size?: number }) {
  const Icon = GLYPHS[kind]
  return <Icon className="art-glyph" size={size} strokeWidth={1.75} aria-hidden />
}

type Loaded = { version: number; bytes: Uint8Array } | { version: number; error: string }

const NO_COMMENTS: readonly ArtifactComment[] = []

export function ArtifactTab({
  bridge,
  id,
  view,
  tab,
  onTab,
  comments = NO_COMMENTS,
  draft,
}: {
  bridge: Bridge
  id: string
  view?: ArtifactView
  tab: Tab
  onTab(next: SetStateAction<Tab>): void
  /** A doc's comments, oldest first. */
  comments?: readonly ArtifactComment[]
  /** The mate is writing this artifact right now (components/LiveCanvas.tsx). */
  draft?: ArtifactDraft
}) {
  // The box keeps every artifact of its mate; one it doesn't know yet is read here.
  const [own, setOwn] = useState<ArtifactView | { error: string } | null>(null)
  useEffect(() => {
    if (view) return
    let live = true
    bridge
      .api<ArtifactView>('GET', `/v1/artifacts/${id}`)
      .then((a) => live && setOwn(a))
      .catch((e) => live && setOwn({ error: String((e as Error).message ?? e) }))
    return () => {
      live = false
    }
  }, [bridge, id, !view])
  const a = view ?? (own && 'id' in own ? own : undefined)

  // What the frame's calls go by: the view's grants, or ttyld's answer to
  // a grant or revoke here when that came first.
  const grants = useRef<ArtifactGrant[]>(a?.grants ?? [])
  const grantKey = a?.grants.join()
  useEffect(() => {
    if (a) grants.current = a.grants
  }, [grantKey])
  const setGrant = async (grant: ArtifactGrant, on: boolean) => {
    const next = await bridge.api<ArtifactView>(on ? 'PUT' : 'DELETE', `/v1/artifacts/${id}/grants/${grant}`)
    grants.current = next.grants
    if (!view) setOwn(next)
  }

  const [loaded, setLoaded] = useState<Loaded | null>(null)
  useEffect(() => {
    // An artifact still being written has no version to read yet.
    if (isProvisional(id)) return
    let live = true
    bridge
      .artifactBytes(id, tab.version)
      .then((bytes) => live && setLoaded({ version: tab.version, bytes }))
      .catch((e) => live && setLoaded({ version: tab.version, error: String((e as Error).message ?? e) }))
    return () => {
      live = false
    }
  }, [bridge, id, tab.version])
  const loadedText = useMemo(() => (loaded && 'bytes' in loaded ? new TextDecoder().decode(loaded.bytes) : ''), [loaded])

  // "Updated to v<n>" for a moment after the tab moved on its own.
  useEffect(() => {
    if (!tab.moved) return
    const h = setTimeout(() => onTab((t) => ({ ...t, moved: false })), 2500)
    return () => clearTimeout(h)
  }, [tab.moved, tab.version])

  // Your edit of a doc lives in the tab, so it outlasts switching tabs.
  const edit = tab.edit ?? VIEWING
  const update = (e: DocEditEvent) =>
    onTab((t) => {
      const now = t.edit ?? VIEWING
      const next = editDoc(now, e)
      return next === now ? t : { ...t, edit: next }
    })
  // A version the mate publishes meanwhile turns the edit stale before you save.
  const latest = a?.latest
  useEffect(() => {
    if (latest != null) update({ do: 'latest', latest })
  }, [latest])

  const [picked, setPicked] = useState<ArtifactPane>('preview')
  const [done, setDone] = useState<string | null>(null)
  const [actError, setActError] = useState<string | null>(null)
  /** The image, up close over the whole window. */
  const [closeup, setCloseup] = useState<string | null>(null)
  const closeCloseup = useCallback(() => setCloseup(null), [])
  // Another artifact or version is another picture: the viewer doesn't stay open on the old one.
  useEffect(() => setCloseup(null), [id, tab.version])
  const closeupImages = useMemo<ViewerImage[]>(() => (closeup && a ? [{ name: a.name, title: a.title, url: closeup }] : []), [closeup, a?.name, a?.title])

  if (!a) {
    return (
      <div className="sub-body">
        {own && 'error' in own ? <div className="sub-error">{own.error}</div> : <div className="sub-live">{t('Loading…')}</div>}
      </div>
    )
  }

  // Being written for the first time: no versions, nothing but what is on the page so far.
  if (isProvisional(id)) {
    return (
      <div className="sub-body art-body">
        {draft?.content ? <LiveCanvas draft={draft} /> : draft?.change ? <LiveChange draft={draft} /> : <div className="sub-live">{t('Loading…')}</div>}
      </div>
    )
  }
  const newer = available(tab, a.latest)
  const toggles = hasSource(a.kind, a.name)
  const offered = panes(a, tab.version)
  const pane = offered.includes(picked) ? picked : offered[0]!
  const from = changesFrom(a, tab.version)
  const raster = a.kind === 'image' && extOf(a.name) !== 'svg'
  const act = async (action: 'copy' | 'save' | 'open' | 'reveal') => {
    setActError(null)
    try {
      const ok = await bridge.artifactFile(id, tab.version, a.name, action)
      if (ok && action === 'copy') {
        setDone(t('Copied'))
        setTimeout(() => setDone(null), 2000)
      }
    } catch (e) {
      setActError(String((e as Error).message ?? e))
    }
  }
  const closeupActions: ViewerAction[] = [
    { label: t('Save as…'), run: () => bridge.artifactFile(id, tab.version, a.name, 'save') },
    { label: t('Open in app'), title: t('Open in the default app'), run: () => bridge.artifactFile(id, tab.version, a.name, 'open') },
    { label: t('Show in Finder'), run: () => bridge.artifactFile(id, tab.version, a.name, 'reveal') },
  ]
  const restore = async () => {
    setActError(null)
    try {
      const next = await bridge.api<ArtifactView>('POST', `/v1/artifacts/${id}/restore`, { version: tab.version })
      if (!view) setOwn(next)
      onTab(afterRestore(next, a.latest))
    } catch (e) {
      setActError(String((e as Error).message ?? e))
    }
  }
  // The shown version's text, once read.
  const text = loaded && loaded.version === tab.version && 'bytes' in loaded ? loadedText : null
  const canEdit = a.kind === 'doc' && tab.version === a.latest && text !== null
  const startEdit = () => canEdit && update({ do: 'edit', base: tab.version, text })
  // Your text as the version after `base`. ttyld refuses a base that isn't the latest.
  const save = async (base: number, body: string) => {
    update({ do: 'save' })
    try {
      const next = await bridge.api<ArtifactView>('POST', `/v1/artifacts/${id}/edit`, { base, text: body })
      if (!view) setOwn(next)
      onTab(afterRestore(next, base))
    } catch (e) {
      const now = await bridge.api<ArtifactView>('GET', `/v1/artifacts/${id}`).catch(() => null)
      update({ do: 'failed', error: String((e as Error).message ?? e), latest: now?.latest ?? base })
    }
  }
  const editing = edit.at !== 'viewing'

  return (
    <>
      <div className="sub-meta art-meta">
        <select
          className="art-version"
          value={tab.version}
          disabled={editing}
          aria-label={t('Version')}
          onChange={(e) => {
            const n = Number(e.target.value)
            onTab(openAt(n, a.latest))
          }}
        >
          {[...a.versions].reverse().map((v) => (
            <option key={v.n} value={v.n}>
              {versionLabel(v, a.latest)}
            </option>
          ))}
        </select>
        {editing ? null : tab.moved ? (
          <span className="art-note">{t('Updated to v{n}', { n: tab.version })}</span>
        ) : newer ? (
          <button className="link art-newer" onClick={() => onTab(openAt(newer, a.latest))}>
            {t('v{n} available', { n: newer })}
          </button>
        ) : null}
        {!editing && canRestore(tab, a.latest) && (
          <button className="link" title={t('Publish v{n} again as the newest version', { n: tab.version })} onClick={() => void restore()}>
            {t('Restore')}
          </button>
        )}
        {canEdit && !editing && (
          <button className="link" title={t('Edit the Markdown (E)')} onClick={startEdit}>
            {t('Edit')}
          </button>
        )}
        <span style={{ flex: 1 }} />
        {!editing && (
          <>
            {!raster && (
              <button className="link" onClick={() => void act('copy')}>
                {done ?? t('Copy')}
              </button>
            )}
            <button className="link" onClick={() => void act('save')}>
              {t('Save as…')}
            </button>
            <button className="link" title={t('Open in the default app')} onClick={() => void act('open')}>
              {t('Open in app')}
            </button>
            <button className="link" onClick={() => void act('reveal')}>
              {t('Show in Finder')}
            </button>
          </>
        )}
      </div>
      {a.kind === 'page' && a.grants.length > 0 && (
        <div className="sub-meta art-grants">
          {a.grants.map((g) => (
            <span key={g} className="art-grant">
              {g === 'message' ? t('Can message the mate') : t('Remembers state')}
              <button
                className="link"
                title={g === 'message' ? t('Stop the page messaging the mate') : t('Stop the page remembering, and forget what it kept')}
                onClick={() => void setGrant(g, false).catch((e) => setActError(String((e as Error).message ?? e)))}
              >
                {t('Revoke')}
              </button>
            </span>
          ))}
        </div>
      )}
      {offered.length > 1 && !editing && (
        <div className="pr-views" role="tablist">
          {offered.map((p) => (
            <button key={p} role="tab" aria-selected={pane === p} className={`pr-view${pane === p ? ' on' : ''}`} onClick={() => setPicked(p)}>
              {p === 'preview' ? t('Preview') : p === 'source' ? t('Source') : t('Changes')}
            </button>
          ))}
        </div>
      )}
      <div className="sub-body art-body">
        {actError && <div className="sub-error">{actError}</div>}
        {draft && edit.at === 'viewing' && draft.change && !draft.content && <LiveChange draft={draft} />}
        {draft?.content && edit.at === 'viewing' ? (
          <LiveCanvas draft={draft} />
        ) : edit.at !== 'viewing' ? (
          <DocEditor bridge={bridge} id={id} edit={edit} author={(n) => a.versions.find((v) => v.n === n)?.author} update={update} save={(base, body) => void save(base, body)} />
        ) : pane === 'changes' && from !== null ? (
          <Changes bridge={bridge} id={id} from={from} to={tab.version} />
        ) : framed(a.kind) && pane === 'preview' ? (
          <Frame key={tab.version} bridge={bridge} id={id} version={tab.version} title={a.title} page={a.kind === 'page'} grants={grants} setGrant={setGrant} />
        ) : !loaded || loaded.version !== tab.version ? (
          <div className="sub-live">{t('Loading…')}</div>
        ) : 'error' in loaded ? (
          <div className="sub-error">{loaded.error}</div>
        ) : a.kind === 'doc' && pane === 'preview' ? (
          <DocView bridge={bridge} id={id} version={tab.version} text={loadedText} comments={comments} onEdit={canEdit ? startEdit : undefined} />
        ) : (
          <Version a={a} bytes={loaded.bytes} source={toggles && pane === 'source'} onExpand={setCloseup} />
        )}
      </div>
      {closeup && (
        <ImageViewer
          images={closeupImages}
          actions={closeupActions}
          onClose={closeCloseup}
        />
      )}
    </>
  )
}

/** A version in the picker, "v4 (latest) · yours · 2m", saying which ones you wrote. */
function versionLabel(v: ArtifactView['versions'][number], latest: number): string {
  const vars = { n: v.n, when: ago(v.created_at) }
  if (v.author === 'owner') return v.n === latest ? t('v{n} (latest) · yours · {when}', vars) : t('v{n} · yours · {when}', vars)
  return v.n === latest ? t('v{n} (latest) · {when}', vars) : t('v{n} · {when}', vars)
}

/** A grant a page asked for, waiting for your answer. */
type Ask = { grant: ArtifactGrant; answer(ok: boolean): void }

/**
 * A page or a diagram, running in a frame with no route to the app: an
 * opaque origin, the scheme's CSP, and no window but its own. It may ask to
 * be as tall as its content, and a page may call the bridge (lib/frameHost.ts)
 * with the grants you gave it; the first call that needs one asks you. Its
 * URL loads once, so the page can't navigate itself to another.
 */
function Frame({
  bridge,
  id,
  version,
  title,
  page,
  grants,
  setGrant,
}: {
  bridge: Bridge
  id: string
  version: number
  title: string
  page: boolean
  grants: MutableRefObject<ArtifactGrant[]>
  setGrant(grant: ArtifactGrant, on: boolean): Promise<void>
}) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  const [url, setUrl] = useState<string | { error: string } | null>(null)
  const [asks, setAsks] = useState<Ask[]>([])
  const pending = useRef<Ask[]>([])
  pending.current = asks
  // A prompt left open when the tab goes answers no.
  useEffect(() => () => pending.current.forEach((a) => a.answer(false)), [])
  const port = useMemo<FramePort>(
    () => ({
      granted: (g) => grants.current.includes(g),
      ask: (grant) => (page ? new Promise<boolean>((answer) => setAsks((q) => [...q, { grant, answer }])) : Promise.resolve(false)),
      message: async (text) => void (await bridge.api('POST', `/v1/artifacts/${id}/message`, { text })),
      state: async () => (await bridge.api<{ state: Record<string, unknown> }>('GET', `/v1/artifacts/${id}/state`)).state,
      setState: async (key, value) => void (await bridge.api('PUT', `/v1/artifacts/${id}/state`, { key, value })),
    }),
    [bridge, id, page],
  )
  // Before the frame can run a line, so its first call finds it attached.
  useLayoutEffect(() => {
    const el = ref.current
    if (typeof url !== 'string' || !el) return
    return frameHost().attach(() => el.contentWindow, port)
  }, [url, port])
  const answer = async (ok: boolean) => {
    const [first] = asks
    if (!first) return
    setAsks((q) => q.slice(1))
    if (!ok) return first.answer(false)
    try {
      await setGrant(first.grant, true)
      first.answer(true)
    } catch {
      first.answer(false)
    }
  }
  useEffect(() => {
    let live = true
    bridge
      .artifactFrameUrl(id, version)
      .then((u) => live && setUrl(u))
      .catch((e) => live && setUrl({ error: String((e as Error).message ?? e) }))
    return () => {
      live = false
    }
  }, [bridge, id, version])
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const h = frameHeight(e, ref.current?.contentWindow)
      if (h !== null) setHeight(h)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])
  if (url && typeof url !== 'string') return <div className="sub-error">{url.error}</div>
  const asking = asks[0]
  return (
    <>
      {asking && (
        <div className="art-ask" role="alertdialog" aria-label={t('The page asks')}>
          <span>{asking.grant === 'message' ? t('This page wants to message the mate.') : t('This page wants to remember state, up to 64 KB.')}</span>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={() => void answer(false)}>
            {t('Don’t allow')}
          </button>
          <button className="btn primary" onClick={() => void answer(true)}>
            {t('Allow')}
          </button>
        </div>
      )}
      {height === null && <div className="sub-live">{t('Loading…')}</div>}
      {/* It is always as tall as its content, so it never shows a scroll bar of its own. */}
      {url && <iframe key={url} ref={ref} className="art-frame" sandbox="allow-scripts" scrolling="no" src={url} title={title} style={{ height: height ?? 0 }} />}
    </>
  )
}

/** What changed from one version to the next, drawn like a pull request's diff. */
function Changes({ bridge, id, from, to }: { bridge: Bridge; id: string; from: number; to: number }) {
  const [got, setGot] = useState<{ key: string; rows: DiffRow[] } | { key: string; error: string } | null>(null)
  const key = `${from}:${to}`
  useEffect(() => {
    let live = true
    bridge
      .api<ArtifactChanges>('GET', `/v1/artifacts/${id}/changes?from=${from}&to=${to}`)
      .then((c) => live && setGot({ key, rows: diffRows(c.diff) }))
      .catch((e) => live && setGot({ key, error: String((e as Error).message ?? e) }))
    return () => {
      live = false
    }
  }, [bridge, id, key])

  if (!got || got.key !== key) return <div className="sub-live">{t('Loading…')}</div>
  if ('error' in got) return <div className="sub-error">{got.error}</div>
  if (!got.rows.length) return <div className="sub-live">{t('v{to} is the same as v{from}', { from, to })}</div>
  return (
    <>
      <div className="art-changes-head">{t('Changes from v{from} to v{to}', { from, to })}</div>
      <div className="pr-diff mono art-diff" role="table">
        {got.rows.map((r, i) =>
          r.t === 'hunk' || r.t === 'note' ? (
            <div key={i} className="pr-hunk">
              {r.text}
            </div>
          ) : (
            <div key={i} className={`pr-line ${r.t}`} role="row">
              <span className="pr-ln">{r.old ?? ''}</span>
              <span className="pr-ln">{r.new ?? ''}</span>
              <span className="pr-sign">{r.t === 'add' ? '+' : r.t === 'del' ? '−' : ' '}</span>
              <span className="pr-code">{r.text || ' '}</span>
            </div>
          ),
        )}
      </div>
    </>
  )
}

/** One version's content, rendered or as its source. */
function Version({ a, bytes, source, onExpand }: { a: ArtifactView; bytes: Uint8Array; source: boolean; onExpand?: (url: string) => void }) {
  const image = a.kind === 'image' && !source
  const url = useMemo(() => (image ? dataUrl(bytes, imageType(a.name)) : null), [image, bytes, a.name])
  const text = useMemo(() => (image ? '' : new TextDecoder().decode(bytes)), [image, bytes])

  if (url)
    return onExpand ? (
      <button type="button" className="art-image-open" title={t('Open up close')} onClick={() => onExpand(url)}>
        <img className="art-image" src={url} alt={a.title} />
      </button>
    ) : (
      <img className="art-image" src={url} alt={a.title} />
    )
  if (a.kind === 'table' && !source) return <TableView text={text} sep={extOf(a.name) === 'tsv' ? '\t' : ','} />
  const ext = extOf(a.name)
  const language = a.kind === 'page' ? 'markup' : a.kind === 'doc' ? 'markdown' : a.kind === 'table' || a.kind === 'diagram' ? 'text' : prismLanguage(ext || 'text')
  return (
    <Suspense fallback={<pre className="mono">{text}</pre>}>
      <CodeBlock className="reply-code" code={text} language={language} filename={a.name} palette="github" showLineNumbers style={GLASS} />
    </Suspense>
  )
}

