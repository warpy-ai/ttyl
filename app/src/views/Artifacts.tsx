// Manage's Artifacts tab (docs/ARTIFACTS-PHASE-2.md, B8): every artifact
// across mates, newest first, to find one again, open it or delete it.
// Archiving a mate keeps its artifacts, so this is how you get back to one.

import { useEffect, useMemo, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { mergeArtifact, openAt } from '../lib/artifacts.ts'
import { ago, label, useArtifactComments } from '../lib/store.ts'
import { isOpen } from '../lib/docEdit.ts'
import type { ArtifactComment, ArtifactView, ArchivedMate, MateView, WorkspaceView } from '../lib/types.ts'
import { ArtifactGlyph, ArtifactTab } from '../components/ArtifactTab.tsx'
import { t, tn } from '../lib/i18n/index.ts'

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

export function ArtifactsTab({ bridge }: { bridge: Bridge }) {
  const [all, setAll] = useState<Map<string, ArtifactView> | null>(null)
  const [mates, setMates] = useState<MateView[]>([])
  const [archived, setArchived] = useState<ArchivedMate[]>([])
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([])
  const [filter, setFilter] = useState<ArtifactFilter>({ workspace: null, query: '' })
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
    <div className="manage-body artifacts">
      <div className="artifacts-filter">
        <input
          className="apps-search"
          type="search"
          value={filter.query}
          onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
          placeholder={t('Search artifacts')}
          aria-label={t('Search artifacts by title')}
          spellCheck={false}
        />
        <select
          value={filter.workspace ?? ''}
          onChange={(e) => setFilter((f) => ({ ...f, workspace: e.target.value ? Number(e.target.value) : null }))}
          aria-label={t('Workspace')}
        >
          <option value="">{t('All workspaces')}</option>
          {workspaces.map((w) => (
            <option key={w.n} value={w.n}>
              {wsName(w.n)}
            </option>
          ))}
        </select>
      </div>
      {error && <div className="manage-error">{error}</div>}
      {all && all.size === 0 && (
        <div className="empty">
          <p>{t('No artifacts yet.')}</p>
          <p className="dim">
            {t('When a mate publishes a page, a document or a diagram, it lands here too. Archiving the mate keeps it.')}
          </p>
        </div>
      )}
      {all && all.size > 0 && rows.length === 0 && <p className="dim empty">{t('No artifacts match.')}</p>}
      <ul className="routines">
        {rows.map((a) => {
          const notes = comments.get(a.id)?.filter(isOpen).length ?? 0
          return (
            <li key={a.id}>
              <button className="main" onClick={() => show(a)} title={open.has(a.mate_id) ? t('Open it beside the chat') : t('Show it here')}>
                <div className="line1">
                  <ArtifactGlyph kind={a.kind} />
                  <span className="who">{a.title}</span>
                  <span className="chip">v{a.latest}</span>
                  {notes > 0 && <span className="chip">{tn(notes, '{n} open comment', '{n} open comments')}</span>}
                </div>
                <div className="line3 dim">
                  {mateName(a.mate_id)} · {wsName(a.workspace_id)} · <span className="mono">{a.name}</span> · {ago(a.updated_at)}
                </div>
              </button>
              <div className="row-actions">
                {confirm === a.id ? (
                  <>
                    <button className="btn" onClick={() => setConfirm(null)}>
                      {t('Cancel')}
                    </button>
                    <button className="btn danger" autoFocus onClick={() => void remove(a)}>
                      {t('Delete')}
                    </button>
                  </>
                ) : (
                  <button className="btn" title={t('Deletes every version')} onClick={() => setConfirm(a.id)}>
                    {t('Delete…')}
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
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
    <div className="manage-body artifact-viewer">
      <div className="artifacts-filter">
        <button className="btn" onClick={onBack}>
          {t('Back')}
        </button>
        <span className="who">{artifact.title}</span>
        <span className="dim">{who}</span>
      </div>
      <div className="artifact-viewer-body">
        <ArtifactTab bridge={bridge} id={artifact.id} view={artifact} tab={tab} onTab={setTab} comments={comments} />
      </div>
    </div>
  )
}
