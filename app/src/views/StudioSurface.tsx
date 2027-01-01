// The side panel's Studio surface (site/src/docs/content/studio.md): a game's characters, art,
// screens and docs on the left, the one you look at on the right, with what
// the mate said about it. Its commands run in a terminal tab, on your click.

import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import type { Recipient } from '../components/PullTab.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { readFile, treeError } from '../lib/files.ts'
import { t } from '../lib/i18n/index.ts'
import { modDown } from '../lib/keys.ts'
import { byKind, commandLine, fetchStudio, useStudio, type StudioView } from '../lib/studio.ts'
import { ErrorRow, Viewer, type Shown } from './FilesSurface.tsx'
import './files.css'

interface Props {
  bridge: Pick<Bridge, 'api' | 'revealTreeFile' | 'fileDiagram'>
  /** Whose folders, a mate's id or the Captain's (lib/scope.ts). */
  scope: string
  visible: boolean
  to: Recipient
  /** Runs a command in a terminal tab beside this one. */
  onRun(command: string, title: string): void
}

/** What sets a game up when its folder has no studio.json yet. English: it is read by an agent. */
export const SETUP =
  'Set up Studio for the game in this project. Call the `studio` tool to see the format, then write a studio.json at the game’s root with its characters, art, screens, design docs and the commands that test and play it. Change no other file. Open one character with the `studio` tool when you are done.'

function heading(kind: string): string {
  const known: Record<string, string> = { art: t('Art'), screen: t('Screens'), doc: t('Docs'), file: t('Files') }
  return known[kind] ?? kind
}

export function StudioSurface({ bridge, scope, visible, to, onRun }: Props) {
  const [at, store] = useStudio(bridge, scope)
  const [view, setView] = useState<StudioView | { error: string } | null>(null)
  const [file, setFile] = useState<(Shown & { seq: number }) | null>(null)
  const [asked, setAsked] = useState<'no' | 'sent' | string>('no')
  const list = useRef<HTMLDivElement>(null)

  // Read again whenever the tab comes forward and whenever a mate opens something: the files are the truth.
  useEffect(() => {
    if (!visible) return
    let live = true
    fetchStudio(bridge, scope).then(
      (v) => live && setView(v),
      (e) => live && setView({ error: treeError(e) }),
    )
    return () => void (live = false)
  }, [bridge, scope, visible, at.seq])

  const games = view && 'games' in view ? view.games : []
  const items = games.flatMap((g) => g.items)
  const path = at.path ?? items[0]?.path ?? null
  useEffect(() => {
    if (!visible || !path) return
    let live = true
    readFile(bridge, scope, path).then(
      (read) => live && setFile({ path, read, seq: at.seq }),
      (e) => live && setFile({ path, error: treeError(e), seq: at.seq }),
    )
    return () => void (live = false)
  }, [bridge, scope, visible, path, at.seq])

  if (view === null) return <div className="fsurf-note">{t('Loading…')}</div>
  if ('error' in view) return <ErrorRow error={view.error} depth={0} />
  if (games.length === 0 && !at.path)
    return (
      <div className="studio-none">
        <p>{t('No game here yet. A game shows up once its folder has a studio.json that lists its art, docs and commands.')}</p>
        <button
          className="btn"
          disabled={asked === 'sent'}
          onClick={() =>
            void to.send(SETUP).then(
              () => setAsked('sent'),
              (e) => setAsked(treeError(e)),
            )
          }
        >
          {asked === 'sent' ? t('Asked {name}', { name: to.name }) : t('Ask {name} to set it up', { name: to.name })}
        </button>
        {asked !== 'no' && asked !== 'sent' && <ErrorRow error={asked} depth={0} />}
      </div>
    )

  // ↑ ↓ or K J walk the list, and an item shows as you reach it.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (modDown(e) || e.ctrlKey || e.altKey) return
    const step = e.key === 'ArrowDown' || e.key === 'j' ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0
    if (!step) return
    const rows = [...list.current!.querySelectorAll<HTMLElement>('.fsurf-row')]
    const next = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(document.activeElement as HTMLElement) + step))]
    if (!next) return
    e.preventDefault()
    e.stopPropagation()
    next.focus()
    if (next.dataset.path) store.pick(next.dataset.path)
  }

  const item = items.find((i) => i.path === path)
  const note = at.note ? { by: to.name, text: at.note } : item?.note ? { by: null, text: item.note } : null
  const shown: Shown | null = path ? (file?.path === path ? file : { path, loading: true }) : null
  return (
    <div className="fsurf studio">
      <div className="fsurf-tree" ref={list} aria-label={t('Studio')} role="group" onKeyDown={onKeyDown}>
        {games.map((g) => (
          <div key={g.path} className="fsurf-root" role="group" aria-label={g.name}>
            <div className="studio-game" title={g.abs ?? g.path}>
              {g.name}
            </div>
            {g.problem && <ErrorRow error={g.problem} depth={0} />}
            {byKind(g.items).map(([kind, list]) => (
              <div key={kind} role="group" aria-label={heading(kind)}>
                <div className="fsurf-root-label">{heading(kind)}</div>
                {list.map((i) => (
                  <button key={`${i.id}:${i.path}`} className={`fsurf-row studio-row${i.path === path ? ' on' : ''}`} aria-current={i.path === path || undefined} data-path={i.path} title={i.path} onClick={() => store.pick(i.path)}>
                    <span className="fsurf-name">{i.name}</span>
                  </button>
                ))}
              </div>
            ))}
            {g.commands.length > 0 && (
              <div role="group" aria-label={t('Commands')}>
                <div className="fsurf-root-label">{t('Commands')}</div>
                {g.commands.map((c) => (
                  <button key={c.name} className="fsurf-row studio-row" title={[c.note, c.run].filter(Boolean).join('\n')} onClick={() => onRun(commandLine(g, c), c.name)}>
                    <Play size={11} aria-hidden />
                    <span className="fsurf-name">{c.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="fsurf-view">
        {note && (
          <div className="studio-note">
            {note.by && <b>{note.by}</b>} {note.text}
          </div>
        )}
        {shown ? (
          <Viewer key={`${shown.path}:${file?.seq}`} shown={shown} art onReveal={() => bridge.revealTreeFile(scope, shown.path)} diagram={bridge.fileDiagram} />
        ) : (
          <div className="fsurf-empty">{t('Pick something to see it here.')}</div>
        )}
      </div>
    </div>
  )
}
