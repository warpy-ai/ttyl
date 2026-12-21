// `#` in the Captain's line opens the workspace's artifacts (lib/artifactRefs.ts):
// ↑↓ move, ⏎ or ⇥ pick, Esc shuts it and keeps the words, a click picks too.
// Like the slash menu it opens above the line, inside the panel. A pick
// leaves the words alone and becomes a chip (ArtifactChips).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { ArtifactView, MateView } from '../lib/types.ts'
import { addPick, artifactQuery, describe, dropQuery, matchArtifacts, pickOf, type ArtifactPick } from '../lib/artifactRefs.ts'
import { keyIndex, matches } from '../lib/keys.ts'
import { t } from '../lib/i18n/index.ts'

export interface ArtifactMenu {
  menu: ReactNode
  onKeyDown(e: KeyboardEvent): boolean
}

export function useArtifactMenu({ bridge, workspace, on, text, setText, setPicks, focus }: { bridge: Bridge; workspace: number; on: boolean; text: string; setText(t: string): void; setPicks(f: (p: ArtifactPick[]) => ArtifactPick[]): void; focus(): void }): ArtifactMenu {
  const query = on ? artifactQuery(text) : null
  const [list, setList] = useState<{ artifacts: ArtifactView[]; mates: MateView[] } | null>(null)
  const [active, setActive] = useState(0)
  const [shut, setShut] = useState<string | null>(null)
  const open0 = query !== null
  // Asked again each time the menu opens, so what was published since shows up.
  useEffect(() => {
    if (!open0) return
    let live = true
    Promise.all([bridge.api<ArtifactView[]>('GET', `/v1/artifacts?workspace=${workspace}`).catch(() => [] as ArtifactView[]), bridge.api<MateView[]>('GET', '/v1/mates').catch(() => [] as MateView[])]).then(([artifacts, mates]) => live && setList({ artifacts, mates }))
    return () => void (live = false)
  }, [bridge, workspace, open0])
  const rows = useMemo(() => (query !== null && list ? matchArtifacts(list.artifacts, query, list.mates) : []), [query, list])
  useEffect(() => setActive(0), [rows.length, query])
  useEffect(() => setShut((s) => (s === text ? s : null)), [text])
  const open = rows.length > 0 && shut !== text
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.querySelector('.row.active')?.scrollIntoView?.({ block: 'nearest' })
  }, [active, open])

  const pick = (a: ArtifactView) => {
    setPicks((p) => addPick(p, pickOf(a, list?.mates ?? [])))
    setText(dropQuery(text))
    focus()
  }
  // Same title twice: the row says which is which.
  const twin = (a: ArtifactView) => rows.filter((x) => x.title === a.title).length > 1

  return {
    menu: open ? (
      <div ref={box} className="popover slash-menu artifact-menu glass" role="listbox" aria-label={t('Artifacts')}>
        {rows.map((a, i) => (
          <div
            key={a.id}
            className={`row${i === active ? ' active' : ''}`}
            role="option"
            aria-selected={i === active}
            data-artifact={a.id}
            onMouseDown={(e) => {
              e.preventDefault()
              pick(a)
            }}
          >
            <span className="mono">#</span>
            <span className="artifact-title">{a.title}</span>
            <span className={`dim${twin(a) ? ' twin' : ''}`}>{list ? describe(a, list.mates) : ''}</span>
          </div>
        ))}
      </div>
    ) : null,
    onKeyDown(e) {
      if (!open) return false
      if (matches(e, 'menu-close')) return (e.preventDefault(), setShut(text), true)
      const move = keyIndex(e, 'menu-move')
      if (move >= 0) return (e.preventDefault(), setActive((a) => (a + (move === 1 ? 1 : rows.length - 1)) % rows.length), true)
      if (matches(e, 'menu-pick')) return (e.preventDefault(), pick(rows[active]!), true)
      return false
    },
  }
}

/** The picks and the URLs in the words, above the line: each says what will go, and × takes it out. */
export function ArtifactChips({ picks, urls, remove }: { picks: ArtifactPick[]; urls: string[]; remove(id: string): void }) {
  if (!picks.length && !urls.length) return null
  return (
    <div className="inline-chips artifact-chips" aria-label={t('Goes with your next message')}>
      {picks.map((p) => (
        <span key={p.id} className="inline-chip artifact" title={`${p.title} · ${p.hint} · ${p.id}`} data-artifact={p.id}>
          <span className="inline-chip-name">
            {p.title}
            <span className="dim"> {p.hint}</span>
          </span>
          <button type="button" className="inline-chip-x" aria-label={t('Remove {name}', { name: p.title })} onClick={() => remove(p.id)}>
            ×
          </button>
        </span>
      ))}
      {urls.map((u) => (
        <span key={u} className="inline-chip url" title={u} data-url={u}>
          <span className="inline-chip-name mono">{u}</span>
        </span>
      ))}
    </div>
  )
}
