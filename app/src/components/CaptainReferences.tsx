import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { mergeArtifact } from '../lib/artifacts.ts'
import { t } from '../lib/i18n/index.ts'
import { keyIndex, keyLabel, matches } from '../lib/keys.ts'
import { hashQuery, insertLink, matchLinkables, mateLinkables } from '../lib/linkables.ts'
import { githubRef } from '../lib/pulls.ts'
import { artifactRefSegments, githubUrl, trimUrl, type Refs, type Segment } from '../lib/refs.ts'
import type { CaptainArtifact, RouterChatRef } from '../lib/routerChat.ts'
import { label } from '../lib/store.ts'
import type { ArtifactView, MateView } from '../lib/types.ts'

const key = (a: CaptainArtifact) => `${a.id}:${a.version}`
const detail = (a: CaptainArtifact) => [a.publisher, a.name, `v${a.version}`].filter(Boolean).join(' · ')
const url = (a: CaptainArtifact) => `/v1/artifacts/${encodeURIComponent(a.id)}/v/${a.version}/raw`

export function addArtifacts(first: CaptainArtifact[], more: CaptainArtifact[]) {
  return [...new Map([...first, ...more].map((a) => [key(a), a])).values()]
}

/**
 * A Captain chip opens the artifact beside the chat, the same preview Settings
 * › Artifacts (views/Artifacts.tsx) and a filename in a reply open. A chip
 * carries no `mate_id` or `kind`, so the box it belongs to is read back by id;
 * the version stays the one the chip names. Never `artifactFile('open')`: that
 * hands the file to whichever app the machine opens its type with.
 */
export async function openArtifactChip(bridge: Bridge, a: CaptainArtifact) {
  const view = await bridge.api<ArtifactView>('GET', `/v1/artifacts/${encodeURIComponent(a.id)}`)
  if (!view?.mate_id) throw new Error('no such artifact')
  await bridge.openArtifact(view.mate_id, { id: view.id, title: a.title || view.title, kind: view.kind, version: a.version })
}

export function CaptainArtifacts({ bridge, artifacts, remove }: { bridge: Bridge; artifacts: CaptainArtifact[]; remove?(a: CaptainArtifact): void }) {
  const [unavailable, setUnavailable] = useState<string | null>(null)
  if (!artifacts.length) return null
  return (
    <div className="captain-references">
      <div className="inline-chips" aria-label={t('Artifact references')}>
        {artifacts.map((a) => (
          <span key={key(a)} className="inline-chip captain-artifact">
            <button type="button" className="inline-chip-open" title={t('Open {name}', { name: a.title || a.name })} onClick={() => {
              setUnavailable(null)
              void openArtifactChip(bridge, a).catch(() => setUnavailable(key(a)))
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

export function CaptainUrls({ text }: { text: string }) {
  const urls = new Set(
    Array.from(text.matchAll(/https?:\/\/[^\s<>"'`“”‘’]+/gi), ([raw]) => trimUrl(raw))
      .filter((url) => /^https?:\/\/.+/i.test(url)),
  )
  if (!urls.size) return null
  return (
    <div className="inline-chips" aria-label={t('Links in your message')}>
      {[...urls].map((url) => (
        <span key={url} tabIndex={0} className="inline-chip captain-url" title={url}>
          <span className="inline-chip-name">{url}</span>
        </span>
      ))}
    </div>
  )
}

export function useCaptainArtifacts(bridge: Bridge, workspace: number) {
  const [result, setResult] = useState<{ workspace: number; artifacts: Map<string, ArtifactView> }>()
  useEffect(() => {
    let live = true
    const merge = (list: ArtifactView[]) => setResult((current) => ({
      workspace,
      artifacts: list.reduce(mergeArtifact, current?.workspace === workspace ? current.artifacts : new Map()),
    }))
    const off = bridge.onEvent?.((ev) => {
      if (ev.type === 'artifact' && ev.artifact.workspace_id === workspace) merge([ev.artifact])
    })
    bridge.api<ArtifactView[]>('GET', `/v1/artifacts?workspace=${workspace}`)
      .then((list) => {
        if (live && Array.isArray(list)) merge(list.filter((a) => a.workspace_id === workspace))
      })
      .catch(() => {})
    return () => { live = false; off?.() }
  }, [bridge, workspace])
  return result?.workspace === workspace ? result.artifacts : undefined
}

export type ReplyArtifacts = {
  byName: ReadonlyMap<string, ArtifactView>
  /** By stable ID, for a line that names the exact artifact it is about. */
  byId: ReadonlyMap<string, ArtifactView>
  segments(text: string): Segment[]
}

export function captainReplyArtifacts(artifacts: Iterable<ArtifactView>): ReplyArtifacts {
  const byName = new Map<string, ArtifactView>()
  const byId = new Map<string, ArtifactView>()
  for (const artifact of artifacts) {
    byId.set(artifact.id, artifact)
    const name = artifact.name.toLowerCase()
    const previous = byName.get(name)
    if (!previous || artifact.updated_at > previous.updated_at) byName.set(name, artifact)
  }
  return { byName, byId, segments: artifactRefSegments(byName.keys()) }
}

/**
 * The exact version a filename in this line's words means, when ttyld said
 * which artifact the line is about (#1041): the update that published
 * `evidence.md` opens its own version of it, not the newest artifact that
 * happens to carry the same filename.
 */
function pinnedByName(refs: RouterChatRef[] = []): Map<string, { id: string; title: string; version: number }> {
  const pinned = new Map<string, { id: string; title: string; version: number }>()
  for (const ref of refs) {
    if (ref.kind !== 'artifact' || ref.version == null) continue
    for (const name of [ref.source, ref.title]) if (name) pinned.set(name.toLowerCase(), { id: ref.id, title: ref.title, version: ref.version })
  }
  return pinned
}

/**
 * What the Captain's chat knows to resolve, for the markdown renderer
 * (components/Reply.tsx): a link opens in the owner's browser, `#12` opens
 * that mate's box, and a filename in backticks opens the artifact it names —
 * the exact version ttyld pinned to this line where it named one (#1041),
 * else the newest of that name in the workspace. Anything it doesn't know
 * stays plain text, as it does in a box.
 */
export function captainRefs({ bridge, mates, artifacts, refs, onOpen, onPull }: {
  bridge: Bridge
  mates: ReadonlyMap<number, MateView>
  artifacts: ReplyArtifacts
  refs?: RouterChatRef[]
  onOpen?: (id: string) => void
  /** Opens a pull request or an issue in the Captain's side panel, as a mate's box does. */
  onPull?: (repo: string, n: number) => void
}): Refs {
  const pinned = pinnedByName(refs)
  return {
    url: (href) => {
      const gh = onPull && githubRef(href)
      const out = () => void bridge.openUrl(href).catch(() => {})
      if (!gh) return { title: href, href, label: href, open: out }
      return { title: `${href}\n${t('Opens in the side panel. {mod}-click for GitHub.', { mod: keyLabel('Mod') })}`, href, label: href, open: (how) => (how?.meta ? out() : onPull(gh.repo, gh.n)) }
    },
    hash: (n, repo) => {
      if (repo && onPull) return { title: t('Open {ref} in the side panel. {mod}-click for GitHub.', { mod: keyLabel('Mod'), ref: `${repo}#${n}` }), open: (how) => (how?.meta ? void bridge.openUrl(githubUrl(repo, n)).catch(() => {}) : onPull(repo, n)) }
      const mate = repo ? undefined : mates.get(n)
      if (!mate || !onOpen) return null
      return { title: t('Open {name}', { name: label(mate) }), open: () => onOpen(mate.id) }
    },
    segments: artifacts.segments,
    code: (name, published) => {
      if (!published) return null
      const pin = pinned.get(name.toLowerCase())
      // A pin names one artifact. If this workspace's list hasn't got it, the
      // name stays plain code: another artifact of that name is not what the
      // line meant.
      const artifact = pin ? artifacts.byId.get(pin.id) : artifacts.byName.get(name.toLowerCase())
      if (!artifact) return null
      const version = pin ? pin.version : artifact.latest
      return {
        title: t('Open {name}', { name: artifact.title || artifact.name }),
        open: () => void bridge.openArtifact(artifact.mate_id, { id: artifact.id, title: artifact.title, kind: artifact.kind, version }).catch(() => {}),
      }
    },
  }
}

export function CaptainReply({ bridge, text, mates, artifacts, refs, onOpen }: {
  bridge: Bridge
  text: string
  mates: ReadonlyMap<number, MateView>
  artifacts: ReplyArtifacts
  /** What ttyld says this line points at; its artifact versions win over a name match. */
  refs?: RouterChatRef[]
  onOpen?: (id: string) => void
}) {
  const pinned = pinnedByName(refs)
  return artifacts.segments(text).map((seg, i) => {
    if (seg.t === 'url') {
      return <a key={i} href={seg.url} title={seg.url} onClick={(e) => {
        e.preventDefault()
        void bridge.openUrl(seg.url).catch(() => {})
      }}>{seg.s}</a>
    }
    if (seg.t === 'hash') {
      const mate = seg.repo ? undefined : mates.get(seg.n)
      if (mate && onOpen) return <button key={i} type="button" className="ref-link" title={t('Open {name}', { name: label(mate) })} onClick={() => onOpen(mate.id)}>{seg.s}</button>
    }
    if (seg.t === 'code') {
      const pin = seg.published ? pinned.get(seg.s.toLowerCase()) : undefined
      // A pin names one artifact. If this workspace's list hasn't got it, the name
      // stays plain text: another artifact of that name is not what the line meant.
      const artifact = !seg.published ? undefined : pin ? artifacts.byId.get(pin.id) : artifacts.byName.get(seg.s.toLowerCase())
      if (!artifact) return <code key={i}>{seg.s}</code>
      const version = pin ? pin.version : artifact.latest
      return <button key={i} type="button" className="ref-link" title={t('Open {name}', { name: artifact.title || artifact.name })} onClick={() => {
        void bridge.openArtifact(artifact.mate_id, { id: artifact.id, title: artifact.title, kind: artifact.kind, version }).catch(() => {})
      }}><code>{seg.s}</code></button>
    }
    return <Fragment key={i}>{seg.s}</Fragment>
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
  const publishers = new Map(mates?.map((m) => [m.id, label(m)]))
  const matching = /^[0-9]+$/.test(query) && !prefix.test(hash ?? '') ? [] : artifacts
    .map((a) => ({ id: a.id, title: a.title, name: a.name, version: a.latest, publisher: publishers.get(a.mate_id) ?? a.mate_id }))
    .filter((a) => !query || [a.title, a.name, a.id, a.publisher].some((s) => s?.toLowerCase().includes(query)))
    .slice(0, 12)
  const rows = [
    ...matching.map((artifact) => {
      const sameSource = matching.some((other) => other.id !== artifact.id && other.title === artifact.title && detail(other) === detail(artifact))
      const source = [detail(artifact), sameSource && artifact.id].filter(Boolean).join(' · ')
      return {
        key: key(artifact),
        title: artifact.title,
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
