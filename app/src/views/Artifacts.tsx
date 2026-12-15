// Settings → Artifacts (docs/ARTIFACTS-PHASE-2.md, B8): every artifact
// across mates, newest first, as cards to find one again, open it or delete
// it. Archiving a mate keeps its artifacts, so this is how you get back to one.

import { useEffect, useMemo, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { mergeArtifact, openAt } from '../lib/artifacts.ts'
import { ago, label, useArtifactComments } from '../lib/store.ts'
import { isOpen } from '../lib/docEdit.ts'
import type { ArtifactComment, ArtifactKind, ArtifactView, ArchivedMate, MateView, WorkspaceView } from '../lib/types.ts'
import { ArtifactTab } from '../components/ArtifactTab.tsx'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import { Card, Menu, Page, Row } from '../components/SettingsKit.tsx'
import { t, tn } from '../lib/i18n/index.ts'
import { loadThumb, type Thumb } from '../lib/thumbs.ts'

const KINDS: Record<ArtifactKind, string> = {
  doc: t('Doc'),
  code: t('Code'),
  table: t('Table'),
  image: t('Image'),
  page: t('Page'),
  diagram: t('Diagram'),
}

/** What the list shows: one workspace or all of them, and the words a title or file name must hold. */
export interface ArtifactFilter {
  workspace: number | null
  query: string
}

/** The artifacts the filter keeps, newest change first. */
export function shownArtifacts(all: Iterable<ArtifactView>, f: ArtifactFilter): ArtifactView[] {
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean)
  return [...all]
    .filter((a) => f.workspace == null || a.workspace_id === f.workspace)
    .filter((a) => {
      const text = `${a.title} ${a.name}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
    .sort((a, b) => b.updated_at - a.updated_at || a.id.localeCompare(b.id))
}

/** A card's well: the newest version drawn small, or two blocks until it loads. */
function Well({ bridge, a }: { bridge: Bridge; a: ArtifactView }) {
  const [thumb, setThumb] = useState<Thumb | null>(null)
  useEffect(() => {
    let live = true
    void loadThumb(bridge, a).then((x) => live && setThumb(x))
    return () => {
      live = false
    }
  }, [bridge, a.id, a.latest])
  if (!thumb)
    return (
      <span className="set-art-well" aria-hidden>
        <span />
        <span />
      </span>
    )
  if (thumb.kind === 'image')
    return (
      <span className="set-art-well thumb image" aria-hidden>
        <img src={thumb.url} alt="" />
      </span>
    )
  if (thumb.kind === 'table')
    return (
      <span className="set-art-well thumb table" aria-hidden>
        {thumb.rows.map((r, i) => (
          <span key={i} className={i === 0 ? 'head' : ''}>
            {r.map((c, j) => (
              <span key={j}>{c}</span>
            ))}
          </span>
        ))}
      </span>
    )
  return (
    <span className={`set-art-well thumb lines${thumb.mono ? ' mono' : ''}`} aria-hidden>
      {thumb.lines.map((l, i) => (
        <span key={i} className={l.head ? 'head' : ''}>
          {l.text}
        </span>
      ))}
    </span>
  )
}

/** `workspace` starts the filter on one workspace's artifacts (the router's side panel). */
export function ArtifactsTab({ bridge, workspace = null }: { bridge: Bridge; workspace?: number | null }) {
  const [all, setAll] = useState<Map<string, ArtifactView> | null>(null)
  const [mates, setMates] = useState<MateView[]>([])
  const [archived, setArchived] = useState<ArchivedMate[]>([])
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([])
  const [filter, setFilter] = useState<ArtifactFilter>({ workspace, query: '' })
  const [confirm, setConfirm] = useState<string | null>(null)
  const [viewing, setViewing] = useState<ArtifactView | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'artifact') setAll((m) => mergeArtifact(m ?? new Map(), ev.artifact))
    })
    bridge
      .api<ArtifactView[]>('GET', '/v1/artifacts')
      .then((list) => live && setAll((m) => list.reduce(mergeArtifact, m ?? new Map())))
      .catch((e) => live && setError(String((e as Error).message ?? e)))
    bridge.api<MateView[]>('GET', '/v1/mates').then((x) => live && setMates(x), () => {})
    bridge.api<ArchivedMate[]>('GET', '/v1/archived').then((x) => live && setArchived(x), () => {})
    bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then((x) => live && setWorkspaces(x), () => {})
    return () => {
      live = false
      off()
    }
  }, [bridge])

  const rows = useMemo(() => shownArtifacts(all?.values() ?? [], filter), [all, filter])
  const docIds = useMemo(() => [...(all?.values() ?? [])].filter((a) => a.kind === 'doc').map((a) => a.id), [all])
  const comments = useArtifactComments(bridge, docIds)
  const open = new Map(mates.map((m) => [m.id, m]))
  const gone = new Map(archived.map((m) => [m.id, m]))
  const mateName = (id: string) => {
    const m = open.get(id)
    if (m) return label(m)
    const c = gone.get(id)
    return c?.name ? `${c.name} · ${t('archived')}` : t('an archived mate')
  }
  const wsName = (n: number) => workspaces.find((w) => w.n === n)?.name || t('Workspace {n}', { n })

  // A mate in the roster shows it beside its chat; an archived one's opens here.
  const show = (a: ArtifactView) => {
    if (open.has(a.mate_id)) void bridge.openArtifact(a.mate_id, { id: a.id, title: a.title, kind: a.kind, version: a.latest })
    else setViewing(a)
  }

  const remove = async (a: ArtifactView) => {
    setError(null)
    try {
      await bridge.api('DELETE', `/v1/artifacts/${a.id}`)
      setAll((m) => {
        const next = new Map(m)
        next.delete(a.id)
        return next
      })
      setConfirm(null)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  if (viewing) return <Viewer bridge={bridge} artifact={viewing} who={mateName(viewing.mate_id)} comments={comments.get(viewing.id)} onBack={() => setViewing(null)} />

  return (
    <Page title={t('Artifacts')}>
      <div className="set-art-bar">
        <input
          className="set-search set-find"
          type="search"
          value={filter.query}
          onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
          placeholder={t('Search artifacts by title')}
          aria-label={t('Search artifacts by title')}
          spellCheck={false}
        />
        <span className="set-art-ws">
          <Menu
            value={String(filter.workspace ?? '')}
            label={t('Workspace')}
            options={[{ value: '', label: t('All workspaces') }, ...workspaces.map((w) => ({ value: String(w.n), label: wsName(w.n) }))]}
            onChange={(v) => setFilter((f) => ({ ...f, workspace: v ? Number(v) : null }))}
          />
        </span>
      </div>
      {error && <p className="set-error">{error}</p>}
      {all && all.size === 0 && (
        <Card>
          <Row
            title={t('No artifacts yet.')}
            hint={t('When a mate publishes a page, a document or a diagram, it lands here too. Archiving the mate keeps it.')}
          />
        </Card>
      )}
      {all && all.size > 0 && rows.length === 0 && (
        <Card>
          <Row hint={t('No artifacts match.')} />
        </Card>
      )}
      {rows.length > 0 && (
        <ul className="set-art-grid">
          {rows.map((a) => {
            const notes = comments.get(a.id)?.filter(isOpen).length ?? 0
            const m = open.get(a.mate_id)
            return (
              <li key={a.id} className={`set-art-card${confirm === a.id ? ' confirming' : ''}`}>
                <button type="button" className="set-art-open" onClick={() => show(a)} title={`${a.name} · v${a.latest} · ${ago(a.updated_at)}`}>
                  <Well bridge={bridge} a={a} />
                  <span className="set-art-title">{a.title}</span>
                  <span className="dim set-art-meta">
                    <span className="mate-tile" style={{ '--t': m ? tintVar(m.slot) : 'var(--text-dim)' } as React.CSSProperties} aria-hidden>
                      {m && <Glyph slot={m.slot} />}
                    </span>
                    <span>
                      {mateName(a.mate_id)} · {wsName(a.workspace_id)} · {KINDS[a.kind]}
                    </span>
                  </span>
                </button>
                {notes > 0 && <span className="set-art-notes">{tn(notes, '{n} open comment', '{n} open comments')}</span>}
                <span className="set-art-acts">
                  {confirm === a.id ? (
                    <>
                      <button type="button" className="btn small" onClick={() => setConfirm(null)}>
                        {t('Cancel')}
                      </button>
                      <button type="button" className="btn small danger" autoFocus onClick={() => void remove(a)}>
                        {t('Delete')}
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn small" title={t('Deletes every version')} onClick={() => setConfirm(a.id)}>
                      {t('Delete…')}
                    </button>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <p className="dim">{t('Open one beside the chat, or show it here. Deleting an artifact deletes every version.')}</p>
    </Page>
  )
}

/** An archived mate's artifact, shown in the tab since there is no chat to open it beside. */
function Viewer({
  bridge,
  artifact,
  who,
  comments,
  onBack,
}: {
  bridge: Bridge
  artifact: ArtifactView
  who: string
  comments?: ArtifactComment[]
  onBack(): void
}) {
  const [tab, setTab] = useState(() => openAt(artifact.latest))
  return (
    <div className="set-art-viewer">
      <Page
        title={artifact.title}
        actions={
          <button type="button" className="btn" onClick={onBack}>
            {t('Back')}
          </button>
        }
      >
        <p className="set-intro">{who}</p>
        <div className="set-card set-art-body">
          <ArtifactTab bridge={bridge} id={artifact.id} view={artifact} tab={tab} onTab={setTab} comments={comments} />
        </div>
      </Page>
    </div>
  )
}
