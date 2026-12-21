import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { keyIndex, matches } from '../lib/keys.ts'
import { hashQuery, insertLink, matchLinkables, mateLinkables } from '../lib/linkables.ts'
import { trimUrl } from '../lib/refs.ts'
import type { CaptainArtifact } from '../lib/routerChat.ts'
import type { ArtifactView, MateView } from '../lib/types.ts'

const key = (a: CaptainArtifact) => `${a.id}:${a.version}`
const detail = (a: CaptainArtifact) => `${a.name} · v${a.version}`
const url = (a: CaptainArtifact) => `/v1/artifacts/${encodeURIComponent(a.id)}/v/${a.version}/raw`

export function addArtifacts(first: CaptainArtifact[], more: CaptainArtifact[]) {
  return [...new Map([...first, ...more].map((a) => [key(a), a])).values()]
}

export function CaptainArtifacts({ bridge, artifacts, remove }: { bridge: Bridge; artifacts: CaptainArtifact[]; remove?(a: CaptainArtifact): void }) {
  const [unavailable, setUnavailable] = useState<string | null>(null)
  if (!artifacts.length) return null
  return (
    <div className="captain-references">
      <div className="inline-chips" aria-label={t('Artifact references')}>
        {artifacts.map((a) => (
          <span key={key(a)} className="inline-chip captain-artifact">
            <button type="button" className="inline-chip-open" title={url(a)} onClick={() => {
              setUnavailable(null)
              void bridge.artifactFile(a.id, a.version, a.name, 'open').then((opened) => {
                if (!opened) setUnavailable(key(a))
              }).catch(() => setUnavailable(key(a)))
            }}>
              <span className="inline-chip-name">{a.title}</span>
              <span className="dim inline-chip-name">{detail(a)}</span>
            </button>
            {remove && (
              <button type="button" className="inline-chip-x" aria-label={t('Remove {name}', { name: `${a.title}, ${detail(a)}` })} onClick={() => remove(a)}>×</button>
            )}
          </span>
        ))}
      </div>
      {artifacts.some((a) => key(a) === unavailable) && <span className="inline-error" role="alert">{t('Could not open artifact')}</span>}
    </div>
  )
}

/** Keep the exact URL for the click and leave surrounding prose visible. */
export function CaptainText({ bridge, text }: { bridge: Bridge; text: string }) {
  return text.split(/(https:\/\/[^\s<>"`“”‘’]+)/g).map((part, i) => {
    if (i % 2 === 0) return part
    const url = trimUrl(part)
    if (url === 'https://') return part
    return (
      <Fragment key={i}>
        <a href={url} title={url} onClick={(e) => { e.preventDefault(); void bridge.openUrl(url).catch(() => {}) }}>{url}</a>
        {part.slice(url.length)}
      </Fragment>
    )
  })
}

type Options = {
  bridge: Bridge
  workspace?: number
  mates?: MateView[]
  text: string
  caret: number
  focusAt(text: string, caret: number): void
  onArtifact(a: CaptainArtifact): void
}

export function useCaptainReferences({ bridge, workspace, mates, text, caret, focusAt, onArtifact }: Options) {
  const before = text.slice(0, caret)
  const after = text.slice(caret).replace(/^[\w:.-]*/, '')
  const hash = workspace != null && !text.startsWith('/') ? hashQuery(before) : null
  const [shut, setShut] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [result, setResult] = useState<{ workspace: number; artifacts: ArtifactView[]; error?: boolean }>()
  const open = hash !== null && shut !== before
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open || workspace == null) return
    let live = true
    bridge.api<ArtifactView[]>('GET', `/v1/artifacts?workspace=${workspace}`)
      .then((artifacts) => live && setResult({ workspace, artifacts: artifacts.filter((a) => a.workspace_id === workspace) }))
      .catch(() => live && setResult({ workspace, artifacts: [], error: true }))
    return () => { live = false }
  }, [bridge, workspace, open])

  useEffect(() => { setActive(0) }, [before])
  useEffect(() => { if (shut !== before) setShut(null) }, [before, shut])

  const scoped = result?.workspace === workspace ? result : undefined
  const artifacts = scoped?.artifacts ?? []
  const links = matchLinkables(mateLinkables(mates ?? []), hash ?? '')
  const prefix = /^(?:artifact|art):/i
  const query = (hash ?? '').replace(prefix, '').toLowerCase()
  const matching = /^[0-9]+$/.test(query) && !prefix.test(hash ?? '') ? [] : artifacts
    .filter((a) => !query || [a.title, a.name, a.id].some((s) => s.toLowerCase().includes(query)))
    .slice(0, 12)
  const rows = [
    ...matching.map((a) => {
      const artifact = { id: a.id, title: a.title, name: a.name, version: a.latest }
      const maker = mates?.find((m) => m.id === a.mate_id)
      const sameSource = matching.some((other) => other.id !== a.id && other.title === a.title && other.name === a.name && other.latest === a.latest)
      const source = [maker && `#${maker.number}`, sameSource && a.id, detail(artifact)].filter(Boolean).join(' · ')
      return {
        key: key(artifact),
        title: a.title,
        detail: source,
        tip: url(artifact),
        pick: () => {
          onArtifact(artifact)
          const next = before.slice(0, -(hash ?? '').length - 1)
          focusAt(next + after, next.length)
        },
      }
    }),
    ...links.slice(0, prefix.test(hash ?? '') ? 0 : Math.max(0, 12 - matching.length)).map((l) => ({
      key: l.key,
      title: `${l.token} ${l.title}`,
      detail: l.hint,
      tip: l.line,
      pick: () => {
        const next = insertLink(before, l.token)
        focusAt(next + after, next.length)
      },
    })),
  ]
  const at = Math.min(active, Math.max(0, rows.length - 1))
  useEffect(() => { list.current?.querySelector('.row.active')?.scrollIntoView?.({ block: 'nearest' }) }, [at, open, rows.length])

  return {
    menu: open ? (
      <div ref={list} className="popover slash-menu captain-reference-menu glass" role="listbox" aria-label={t('Context references')}>
        {rows.map((r, i) => (
          <div key={r.key} className={`row${i === at ? ' active' : ''}`} role="option" aria-selected={i === at} title={r.tip}
            onMouseDown={(e) => e.preventDefault()} onClick={r.pick}>
            <span className="reference-title">{r.title}</span>
            {r.detail && <span className="dim">{r.detail}</span>}
          </div>
        ))}
        {!rows.length && <div className="row dim">{!scoped ? t('Loading artifacts…') : scoped.error ? t('Could not load artifacts') : t('No matching references')}</div>}
      </div>
    ) : null,
    onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
      if (!open) return false
      if (matches(e, 'menu-close')) {
        e.preventDefault()
        e.stopPropagation()
        setShut(before)
        return true
      }
      if (!rows.length) return false
      const move = keyIndex(e, 'menu-move')
      if (move >= 0) {
        e.preventDefault()
        setActive((at + (move === 1 ? 1 : rows.length - 1)) % rows.length)
        return true
      }
      if (matches(e, 'menu-pick')) {
        e.preventDefault()
        rows[at]?.pick()
        return true
      }
      return false
    },
  }
}
