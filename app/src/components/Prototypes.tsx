// The Prototypes board: a project's pages side by side on a canvas you zoom
// and move around. Say what one should be and pick the models: each draws
// its own. Pick one to say what to change, and which model does it; the
// result is its next version. Play opens it full size. The pages run in the
// same sandboxed frame as an artifact's (components/ArtifactTab.tsx), with
// no way back to the app.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Bridge } from '../lib/bridge.ts'
import { agentOf, loadAgents, modelHoldIn, offeredAgents, useAgents, type AgentView } from '../lib/agents.ts'
import { pageSrcdoc } from '../lib/artifactDraft.ts'
import {
  SIZES,
  beside,
  boardModel,
  fit,
  fromPick,
  goingRun,
  lastModels,
  near,
  runOf,
  saveModels,
  sizeName,
  stateWord,
  toBoard,
  toPick,
  usePrototypes,
  zoomAt,
  type Camera,
  type SizeId,
} from '../lib/prototypes.ts'
import type { ArtifactView, Place, PrototypeView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { AgentIcon } from './AgentIcon.tsx'
import { ModelPick } from './ModelPick.tsx'
import './prototypes.css'

/** How often a page being written is drawn again. */
const LIVE_MS = 600
/** A press that moves less than this is a click. */
const SLOP = 4
const CARD_W = 420

/** Where each project's board was left, for this window. */
const cameras = new Map<number, Camera>()

const said = (e: unknown) => String((e as Error)?.message ?? e)

export function Prototypes({ bridge, workspace }: { bridge: Bridge; workspace: number }) {
  const { list, drafts, error, put } = usePrototypes(bridge, workspace)
  const agents = useAgents()
  useEffect(() => void loadAgents(bridge), [bridge])
  const root = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ w: 0, h: 0 })
  const [camera, setCam] = useState<Camera | null>(cameras.get(workspace) ?? null)
  const cam = useRef<Camera>({ x: 0, y: 0, z: 0.5 })
  if (camera) cam.current = camera
  const setCamera = useCallback(
    (c: Camera) => {
      cam.current = c
      cameras.set(workspace, c)
      setCam(c)
    },
    [workspace],
  )
  const [picked, setPicked] = useState<string | null>(null)
  /** The top left of a new one, while its card is open. */
  const [adding, setAdding] = useState<{ x: number; y: number } | null>(null)
  const [size, setSize] = useState<SizeId>('desktop')
  const [pages, setPages] = useState(false)
  const [playing, setPlaying] = useState<string | null>(null)
  /** The version shown where it isn't the latest. */
  const [shown, setShown] = useState<Record<string, number>>({})
  const [moving, setMoving] = useState<{ id: string; x: number; y: number } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const read = () => setView({ w: el.clientWidth, h: el.clientHeight })
    read()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read)
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])
  // The first look takes in everything.
  useEffect(() => {
    if (!camera && list && view.w) setCamera(fit(list, view))
  }, [camera, list, view, setCamera])

  const placed = useMemo(() => (list ?? []).map((p) => (moving?.id === p.id ? { ...p, x: moving.x, y: moving.y } : p)), [list, moving])
  const one = placed.find((p) => p.id === picked)
  const play = placed.find((p) => p.id === playing && p.artifact)
  const seen = (p: PrototypeView) => Math.min(shown[p.id] ?? Infinity, p.artifact?.latest ?? 0)

  const run = useCallback(
    async <T,>(call: Promise<T>): Promise<T | undefined> => {
      setProblem(null)
      try {
        return await call
      } catch (e) {
        setProblem(said(e))
      }
    },
    [setProblem],
  )
  const took = (p: PrototypeView | undefined) => p && put({ type: 'prototype', prototype: p })
  const post = async (path: string, body: unknown = {}) => {
    const p = await run(bridge.api<PrototypeView>('POST', `/v1/prototypes/${path}`, body))
    took(p)
    return p
  }
  const change = async (p: PrototypeView, prompt: string, model: string, version?: number) => {
    const done = await post(`${p.id}/change`, { prompt, model, version })
    // The next version is the one to look at.
    if (done) setShown(({ [p.id]: _, ...rest }) => rest)
    return !!done
  }
  const create = async (prompt: string, models: string[]) => {
    if (!adding) return false
    const { w, h } = SIZES.find((s) => s.id === size)!
    const place: Place = { x: Math.round(adding.x), y: Math.round(adding.y), w, h }
    const made = await run(bridge.api<PrototypeView[]>('POST', '/v1/prototypes', { workspace, prompt, models, place }))
    if (!made?.length) return false
    saveModels(models)
    made.forEach(took)
    setAdding(null)
    setPicked(made.length === 1 ? made[0]!.id : null)
    setCamera(fit(made, view))
    return true
  }
  const remove = (p: PrototypeView) => run(bridge.api('DELETE', `/v1/prototypes/${p.id}`).then(() => put({ type: 'prototype_removed', id: p.id, workspace })))

  const at = (e: { clientX: number; clientY: number }) => {
    const r = root.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const middle = { x: view.w / 2, y: view.h / 2 }
  const startNew = (p?: { x: number; y: number }) => {
    setPicked(null)
    setPages(false)
    if (p) return setAdding(p)
    const { x, y, next } = beside(placed)
    setAdding({ x, y })
    const its = SIZES.find((s) => s.id === size)!
    setCamera(fit([{ x, y, w: its.w, h: its.h }, ...(next ? [next] : [])], view))
  }

  // Two fingers move the board and a pinch zooms it. WebKit says a pinch with gesture events, Chromium as a wheel with Ctrl.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const over = (e: Event) => !!(e.target as Element | null)?.closest?.('.proto-card, .proto-pages')
    const wheel = (e: WheelEvent) => {
      if (over(e)) return
      e.preventDefault()
      const c = cam.current
      if (e.ctrlKey) setCamera(zoomAt(c, c.z * Math.exp(-e.deltaY * 0.01), at(e)))
      else setCamera({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY })
    }
    let from = 1
    const pinch = (e: Event) => {
      if (over(e)) return
      e.preventDefault()
      const g = e as Event & { scale: number; clientX: number; clientY: number }
      if (e.type === 'gesturestart') from = cam.current.z
      else setCamera(zoomAt(cam.current, from * g.scale, at(g)))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('gesturestart', pinch)
    el.addEventListener('gesturechange', pinch)
    return () => {
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('gesturestart', pinch)
      el.removeEventListener('gesturechange', pinch)
    }
  }, [setCamera])

  /** Follows a press until it ends: a drag, or a click when it barely moved. */
  const drag = (e: ReactPointerEvent, on: { move(dx: number, dy: number): void; end?(): void; click?(): void }) => {
    if (e.button !== 0) return
    const start = { x: e.clientX, y: e.clientY }
    let moved = false
    const move = (m: PointerEvent) => {
      const dx = m.clientX - start.x
      const dy = m.clientY - start.y
      if (!moved && Math.hypot(dx, dy) < SLOP) return
      moved = true
      on.move(dx, dy)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (moved) on.end?.()
      else on.click?.()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const dragBoard = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest('.proto-frame, .proto-card, .proto-bar, .proto-pages, .proto-problem, button')) return
    root.current?.focus({ preventScroll: true })
    const c = cam.current
    drag(e, {
      move: (dx, dy) => setCamera({ ...cam.current, x: c.x + dx, y: c.y + dy }),
      click: () => (setPicked(null), setPages(false), setAdding(null)),
    })
  }
  const dragFrame = (e: ReactPointerEvent, p: PrototypeView) => {
    root.current?.focus({ preventScroll: true })
    let to = { x: p.x, y: p.y }
    drag(e, {
      move: (dx, dy) => {
        to = { x: Math.round(p.x + dx / cam.current.z), y: Math.round(p.y + dy / cam.current.z) }
        setMoving({ id: p.id, ...to })
      },
      end: () =>
        void run(bridge.api<PrototypeView>('PATCH', `/v1/prototypes/${p.id}`, { place: { ...to, w: p.w, h: p.h } })).then((q) => {
          took(q)
          setMoving(null)
        }),
      click: () => (setAdding(null), setPages(false), setPicked(p.id)),
    })
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    if (playing) setPlaying(null)
    else if (pages) setPages(false)
    else if (adding) setAdding(null)
    else if (picked) setPicked(null)
    else return
    e.preventDefault()
    e.stopPropagation()
    root.current?.focus({ preventScroll: true })
  }

  const c = camera ?? cam.current
  const zoom = (z: number) => setCamera(zoomAt(c, z, middle))
  const ghost = SIZES.find((s) => s.id === size)!
  const ghostAt = adding && { ...adding, w: ghost.w, h: ghost.h }
  const empty = list?.length === 0 && !adding

  return (
    <div className="proto-board" ref={root} tabIndex={-1} role="region" aria-label={t('Prototypes')} onPointerDown={dragBoard} onKeyDown={onKeyDown} onDoubleClick={(e) => e.target === e.currentTarget && startNew(toBoard(c, at(e)))}>
      {camera && (
        <div className="proto-world" style={{ transform: `translate(${c.x}px, ${c.y}px) scale(${c.z})`, ['--z' as string]: c.z }}>
          {placed.map((p) => (
            <Card
              key={p.id}
              bridge={bridge}
              p={p}
              version={seen(p)}
              draft={drafts[p.id]}
              z={c.z}
              on={p.id === picked}
              visible={near(c, p, view)}
              onPointerDown={(e) => dragFrame(e, p)}
              onPlay={() => (setPicked(p.id), setPlaying(p.id))}
              onStop={() => void post(`${p.id}/stop`)}
              onRetry={(r) => void change(p, r.prompt, r.model, r.base)}
            />
          ))}
          {ghostAt && <div className="proto-ghost" style={{ left: ghostAt.x, top: ghostAt.y, width: ghostAt.w, height: ghostAt.h }} />}
        </div>
      )}
      {(problem ?? error) && (
        <p className="proto-problem" role="alert">
          {problem ?? error}
          {problem && (
            <button type="button" className="icon-btn" aria-label={t('Dismiss')} onClick={() => setProblem(null)}>
              ×
            </button>
          )}
        </p>
      )}
      {!list && !error && <p className="proto-note dim">{t('Loading…')}</p>}
      {empty && (
        <div className="proto-empty">
          <b>{t('Try out a design before anyone builds it')}</b>
          <p className="dim">{t('Say what it should be and pick a few models. Each draws its own, side by side.')}</p>
          <button type="button" className="btn primary" onClick={() => startNew()}>
            {t('New prototype')}
          </button>
        </div>
      )}
      {ghostAt && (
        <Floating over={ghostAt} camera={c} view={view}>
          <NewCard agents={agents} size={size} onSize={setSize} onSend={create} onClose={() => setAdding(null)} />
        </Floating>
      )}
      {one && !moving && !playing && (
        <Floating over={one} camera={c} view={view}>
          <EditCard
            key={one.id}
            p={one}
            agents={agents}
            version={seen(one)}
            onVersion={(n) => setShown((s) => ({ ...s, [one.id]: n }))}
            onSend={(prompt, model) => change(one, prompt, model, one.artifact ? seen(one) : undefined)}
            onRename={(title) => void run(bridge.api<PrototypeView>('PATCH', `/v1/prototypes/${one.id}`, { title })).then(took)}
            onRestore={() => void post(`${one.id}/restore`, { version: seen(one) }).then((p) => p && setShown(({ [one.id]: _, ...rest }) => rest))}
            onCopy={() => void post(`${one.id}/copy`, { version: seen(one) }).then((p) => p && setPicked(p.id))}
            onDelete={() => void remove(one)}
          />
        </Floating>
      )}
      <div className="proto-bar" role="toolbar" aria-label={t('Board tools')}>
        <button type="button" className={adding ? 'on' : ''} onClick={() => (adding ? setAdding(null) : startNew())}>
          <Glyph d="M12 5v14M5 12h14" />
          {t('New')}
        </button>
        <button type="button" className={pages ? 'on' : ''} aria-expanded={pages} onClick={() => (setAdding(null), setPages(!pages))}>
          {t('Add a page')}
        </button>
        <span className="proto-bar-gap" />
        <button type="button" aria-label={t('Zoom out')} onClick={() => zoom(c.z / 1.25)}>
          <Glyph d="M5 12h14" />
        </button>
        <button type="button" className="proto-zoom" title={t('Life size')} onClick={() => zoom(1)}>
          {Math.round(c.z * 100)}%
        </button>
        <button type="button" aria-label={t('Zoom in')} onClick={() => zoom(c.z * 1.25)}>
          <Glyph d="M12 5v14M5 12h14" />
        </button>
        <button type="button" disabled={!list?.length} onClick={() => setCamera(fit(one ? [one] : placed, view))}>
          {t('Fit')}
        </button>
        <span className="proto-bar-gap" />
        <button type="button" disabled={!one?.artifact} onClick={() => one && setPlaying(one.id)}>
          <Glyph d="M8 5.5v13l10-6.5z" fill />
          {t('Play')}
        </button>
      </div>
      {pages && (
        <Pages
          bridge={bridge}
          workspace={workspace}
          there={placed.flatMap((p) => (p.artifact ? [p.artifact.id] : []))}
          onPick={(artifact) =>
            void post('pin', { workspace, artifact }).then((p) => {
              if (!p) return
              setPages(false)
              setPicked(p.id)
              setCamera(fit([p], view))
            })
          }
        />
      )}
      {play && <Player bridge={bridge} p={play} version={seen(play)} onClose={() => (setPlaying(null), root.current?.focus({ preventScroll: true }))} />}
    </div>
  )
}

function Glyph({ d, fill }: { d: string; fill?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  )
}

/** One prototype: its name and who drew it, its page, and how its run is going. */
function Card({
  bridge,
  p,
  version,
  draft,
  z,
  on,
  visible,
  onPointerDown,
  onPlay,
  onStop,
  onRetry,
}: {
  bridge: Bridge
  p: PrototypeView
  version: number
  draft: string | undefined
  z: number
  on: boolean
  visible: boolean
  onPointerDown(e: ReactPointerEvent): void
  onPlay(): void
  onStop(): void
  onRetry(run: PrototypeView['runs'][number]): void
}) {
  const going = goingRun(p)
  const last = p.runs.at(-1)
  const by = going?.model ?? runOf(p, version)?.model ?? (p.artifact ? undefined : last?.model)
  const failed = !going && last && (last.state === 'failed' || (last.state === 'stopped' && !p.artifact)) ? last : undefined
  const width = p.w * z
  return (
    <div className={`proto${on ? ' on' : ''}${going ? ' going' : ''}`} style={{ left: p.x, top: p.y, width: p.w, height: p.h }} data-prototype={p.id}>
      <div className="proto-label" style={{ width }}>
        <span className="proto-title">{p.title}</span>
        {by && (
          <span className="proto-by dim">
            <AgentIcon agent={agentOf(toPick(by)).id} size={12} />
            <span>{boardModel(by)}</span>
          </span>
        )}
        {p.artifact && (
          <button type="button" className="icon-btn proto-play" aria-label={t('Play {title}', { title: p.title })} onClick={onPlay}>
            <Glyph d="M8 5.5v13l10-6.5z" fill />
          </button>
        )}
      </div>
      <div className="proto-frame" onPointerDown={onPointerDown} onDoubleClick={p.artifact ? onPlay : undefined}>
        {!visible ? null : draft !== undefined ? (
          <LivePage html={draft} title={p.title} />
        ) : p.artifact && version ? (
          <VersionPage bridge={bridge} id={p.artifact.id} version={version} title={p.title} />
        ) : (
          <p className="proto-blank dim">{last?.prompt}</p>
        )}
      </div>
      <div className="proto-foot" style={{ width: Math.max(width, 200) }}>
        {going && (
          <span className="proto-chip" role="status">
            <span className="proto-spin" aria-hidden />
            <b>{boardModel(going.model)}</b> {stateWord(going.state)}
            <button type="button" className="proto-stop" aria-label={t('Stop {model}', { model: boardModel(going.model) })} title={t('Stop')} onClick={onStop}>
              ×
            </button>
          </span>
        )}
        {failed && (
          <span className="proto-chip failed" role="status" title={failed.error}>
            <span className="proto-why">{failed.state === 'stopped' ? t('Stopped before anything was drawn') : t('{model} failed: {why}', { model: boardModel(failed.model), why: failed.error ?? '' })}</span>
            <button type="button" onClick={() => onRetry(failed)}>
              {t('Try again')}
            </button>
          </span>
        )}
      </div>
    </div>
  )
}

/** What a frame shows: a URL good for one load, or a document that can run nothing. */
type Doc = { key: string; src: string } | { key: string; html: string }

/** Draws `doc`, keeping the one before on show until it has loaded, so nothing blinks. */
function Swap({ doc, title, className }: { doc: Doc | null; title: string; className?: string }) {
  const [docs, setDocs] = useState<Doc[]>([])
  useEffect(() => {
    // The one on show, and the newest behind it.
    if (doc) setDocs((d) => (d.at(-1)?.key === doc.key ? d : [...d.slice(0, 1), doc]))
  }, [doc?.key])
  const loaded = (key: string) => setDocs((d) => (d.at(-1)?.key === key ? d.slice(-1) : d))
  return (
    <>
      {docs.map((d, i) => {
        const common = { title, className, style: i > 0 ? { opacity: 0 } : undefined, onLoad: () => loaded(d.key) }
        return 'src' in d ? <iframe key={d.key} {...common} sandbox="allow-scripts" src={d.src} /> : <iframe key={d.key} {...common} sandbox="" srcDoc={d.html} />
      })}
    </>
  )
}

function VersionPage({ bridge, id, version, title, className }: { bridge: Bridge; id: string; version: number; title: string; className?: string }) {
  const [got, setGot] = useState<Doc | { error: string } | null>(null)
  useEffect(() => {
    let live = true
    bridge.artifactFrameUrl(id, version).then(
      (src) => live && setGot({ key: `${id}/${version}/${src}`, src }),
      (e) => live && setGot({ error: said(e) }),
    )
    return () => void (live = false)
  }, [bridge, id, version])
  if (got && 'error' in got) return <p className="proto-blank">{got.error}</p>
  return <Swap doc={got} title={title} className={className} />
}

/** A page being written, drawn again every {@link LIVE_MS}. Nothing in it runs until its version is made. */
function LivePage({ html, title }: { html: string; title: string }) {
  const [doc, setDoc] = useState({ n: 0, html })
  const now = useRef(html)
  now.current = html
  useEffect(() => {
    const tick = setInterval(() => setDoc((d) => (d.html === now.current ? d : { n: d.n + 1, html: now.current })), LIVE_MS)
    return () => clearInterval(tick)
  }, [])
  return <Swap doc={useMemo(() => ({ key: `live/${doc.n}`, html: pageSrcdoc(doc.html) }), [doc])} title={title} />
}

/** Holds a card under the frame it is about, kept on screen. */
function Floating({ over, camera: c, view, children }: { over: Place; camera: Camera; view: { w: number; h: number }; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [h, setH] = useState(150)
  useLayoutEffect(() => {
    const now = ref.current?.offsetHeight
    if (now && now !== h) setH(now)
  })
  const w = Math.min(CARD_W, view.w - 24)
  const left = Math.min(view.w - w - 12, Math.max(12, (over.x + over.w / 2) * c.z + c.x - w / 2))
  // Under the frame and its chip, and never over the toolbar.
  const top = Math.max(12, Math.min((over.y + over.h) * c.z + c.y + 44, view.h - h - 64))
  return (
    <div className="proto-card" ref={ref} style={{ left, top, width: w }}>
      {children}
    </div>
  )
}

/** A line that grows with what you type. Enter sends, Shift+Enter starts a line. */
function Prompt({ value, onChange, placeholder, onSend }: { value: string; onChange(v: string): void; placeholder: string; onSend(): void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ref.current?.focus({ preventScroll: true }), [])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0'
    el.style.height = `${Math.min(160, el.scrollHeight)}px`
  }, [value])
  return (
    <textarea
      ref={ref}
      value={value}
      rows={1}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
        e.preventDefault()
        onSend()
      }}
    />
  )
}

function Send({ disabled, onClick, label }: { disabled: boolean; onClick(): void; label: string }) {
  return (
    <button type="button" className="proto-send" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Glyph d="M12 19V5M6 11l6-6 6 6" />
    </button>
  )
}

/** One button per agent on this Mac, for its own default model. */
function AgentRow({ agents, on, onPick }: { agents: AgentView[]; on: string[]; onPick(model: string): void }) {
  return (
    <span className="proto-agents">
      {offeredAgents(agents).map((a) => {
        const model = fromPick(a.models[0]?.id ?? (a.id === 'claude' ? null : a.id))
        const held = modelHoldIn(agents, toPick(model))
        const lit = on.some((m) => agentOf(toPick(m)).id === a.id)
        return (
          <button key={a.id} type="button" className={lit ? 'on' : ''} aria-pressed={lit} disabled={!!held} title={held ?? a.label} aria-label={a.label} onClick={() => onPick(model)}>
            <AgentIcon agent={a.id} size={15} />
          </button>
        )
      })}
    </span>
  )
}

function NewCard({ agents, size, onSize, onSend, onClose }: { agents: AgentView[]; size: SizeId; onSize(s: SizeId): void; onSend(prompt: string, models: string[]): Promise<boolean>; onClose(): void }) {
  const [text, setText] = useState('')
  const [picks, setPicks] = useState<string[] | null>(null)
  const models = picks ?? lastModels(agents)
  const [sending, setSending] = useState(false)
  const add = (m: string) => setPicks(models.includes(m) ? models : [...models, m])
  const drop = (m: string) => setPicks(models.filter((x) => x !== m))
  const ready = !!text.trim() && models.length > 0 && !sending
  const send = async () => {
    if (!ready) return
    setSending(true)
    if (!(await onSend(text, models))) setSending(false)
  }
  const refocus = () => {}
  return (
    <>
      <div className="proto-card-head">
        <b>{t('New prototype')}</b>
        <span className="proto-sizes" role="radiogroup" aria-label={t('Screen size')}>
          {SIZES.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={s.id === size} className={s.id === size ? 'on' : ''} title={`${s.w} × ${s.h}`} onClick={() => onSize(s.id)}>
              {sizeName(s.id)}
            </button>
          ))}
        </span>
        <button type="button" className="icon-btn" aria-label={t('Close')} onClick={onClose}>
          ×
        </button>
      </div>
      <Prompt value={text} onChange={setText} placeholder={t('What should it be?')} onSend={() => void send()} />
      <div className="proto-picks" aria-label={t('Models that draw it')}>
        {models.map((m) => (
          <span key={m} className="proto-pick">
            <AgentIcon agent={agentOf(toPick(m)).id} size={13} />
            {boardModel(m)}
            <button type="button" aria-label={t('Leave out {model}', { model: boardModel(m) })} onClick={() => drop(m)}>
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="proto-card-foot">
        <AgentRow agents={agents} on={models} onPick={(m) => {
          // Lit, it takes that agent out; dark, its default in.
          const its = models.filter((x) => agentOf(toPick(x)).id === agentOf(toPick(m)).id)
          setPicks(its.length ? models.filter((x) => !its.includes(x)) : [...models, m])
        }} />
        <ModelPick agents={agents} current={null} mate={null} forNew onOpenChange={() => {}} onPick={(m) => add(fromPick(m))} onSettings={() => {}} returnFocus={refocus} chip={t('More models')} />
        <Send disabled={!ready} onClick={() => void send()} label={models.length > 1 ? t('Draw {n} versions', { n: models.length }) : t('Draw it')} />
      </div>
    </>
  )
}

function EditCard({
  p,
  agents,
  version,
  onVersion,
  onSend,
  onRename,
  onRestore,
  onCopy,
  onDelete,
}: {
  p: PrototypeView
  agents: AgentView[]
  version: number
  onVersion(n: number): void
  onSend(prompt: string, model: string): Promise<boolean>
  onRename(title: string): void
  onRestore(): void
  onCopy(): void
  onDelete(): void
}) {
  const [text, setText] = useState('')
  const [pick, setPick] = useState<string | null>(null)
  const model = pick ?? p.runs.at(-1)?.model ?? lastModels(agents)[0]!
  const [title, setTitle] = useState<string | null>(null)
  /** window.confirm() never shows in the app's webview, so the card asks. */
  const [leaving, setLeaving] = useState(false)
  const mates = !!p.artifact?.mate_id
  const out = mates ? t('Take it off the board') : t('Delete')
  const busy = !!goingRun(p)
  const versions = p.artifact?.versions.map((v) => v.n) ?? []
  const i = versions.indexOf(version)
  const by = runOf(p, version)
  const send = async () => {
    if (!text.trim() || busy) return
    if (await onSend(text, model)) setText('')
  }
  const rename = () => {
    if (title?.trim() && title.trim() !== p.title) onRename(title)
    setTitle(null)
  }
  return (
    <>
      <div className="proto-card-head">
        <input
          className="proto-name"
          aria-label={t('Name')}
          value={title ?? p.title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            else if (e.key === 'Escape' && title !== null) (e.preventDefault(), e.stopPropagation(), setTitle(null))
          }}
        />
        {versions.length > 1 && (
          <span className="proto-versions">
            <button type="button" className="icon-btn" aria-label={t('The version before')} disabled={i <= 0} onClick={() => onVersion(versions[i - 1]!)}>
              ‹
            </button>
            <span title={by?.prompt}>{t('v{n} of {latest}', { n: version, latest: p.artifact!.latest })}</span>
            <button type="button" className="icon-btn" aria-label={t('The version after')} disabled={i >= versions.length - 1} onClick={() => onVersion(versions[i + 1]!)}>
              ›
            </button>
          </span>
        )}
        <button type="button" className="icon-btn" aria-label={t('Copy it beside')} title={t('Copy it beside')} disabled={!p.artifact} onClick={onCopy}>
          <Glyph d="M9 9h11v11H9zM5 15H4V4h11v1" />
        </button>
        <button type="button" className="icon-btn" aria-label={out} title={out} onClick={() => setLeaving(!leaving)}>
          <Glyph d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />
        </button>
      </div>
      {leaving && (
        <p className="proto-leave" role="alert">
          <span>{mates ? t('Take it off the board? The page stays with its mate.') : t('Delete it and all its versions? This can’t be undone.')}</span>
          <button type="button" className="btn small" onClick={() => setLeaving(false)}>
            {t('Keep')}
          </button>
          <button type="button" className="btn small danger" onClick={onDelete}>
            {out}
          </button>
        </p>
      )}
      {p.artifact && version < p.artifact.latest && (
        <p className="proto-old dim">
          {t('An older version. What you ask for starts from it.')}{' '}
          <button type="button" disabled={busy} onClick={onRestore}>
            {t('Make it the latest')}
          </button>
        </p>
      )}
      <Prompt value={text} onChange={setText} placeholder={p.artifact ? t('What should change?') : t('What should it be?')} onSend={() => void send()} />
      <div className="proto-card-foot">
        <AgentRow agents={agents} on={[model]} onPick={setPick} />
        <ModelPick agents={agents} current={toPick(model)} mate={null} forNew onOpenChange={() => {}} onPick={(m) => setPick(fromPick(m))} onSettings={() => {}} returnFocus={() => {}} chip={boardModel(model)} />
        <Send disabled={!text.trim() || busy} onClick={() => void send()} label={busy ? t('A model is working on it') : t('Change it')} />
      </div>
    </>
  )
}

/** The project's pages that aren't on the board yet. */
function Pages({ bridge, workspace, there, onPick }: { bridge: Bridge; workspace: number; there: string[]; onPick(id: string): void }) {
  const [list, setList] = useState<ArtifactView[] | { error: string } | null>(null)
  useEffect(() => {
    let live = true
    bridge.api<ArtifactView[]>('GET', `/v1/artifacts?workspace=${workspace}`).then(
      (all) => live && setList(all.filter((a) => a.kind === 'page')),
      (e) => live && setList({ error: said(e) }),
    )
    return () => void (live = false)
  }, [bridge, workspace])
  const left = Array.isArray(list) ? list.filter((a) => !there.includes(a.id)) : []
  return (
    <div className="proto-pages" role="group" aria-label={t('Pages your mates made')}>
      <b>{t('Pages your mates made')}</b>
      {!list ? (
        <p className="dim">{t('Loading…')}</p>
      ) : 'error' in list ? (
        <p className="dim">{list.error}</p>
      ) : !left.length ? (
        <p className="dim">{list.length ? t('All of them are on the board.') : t('None yet. A mate’s HTML page shows here.')}</p>
      ) : (
        <ul>
          {left.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => onPick(a.id)}>
                <span>{a.title}</span>
                <span className="dim">{a.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** A prototype full size, to try out, or its source. */
function Player({ bridge, p, version, onClose }: { bridge: Bridge; p: PrototypeView; version: number; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [code, setCode] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const id = p.artifact!.id
  useEffect(() => ref.current?.focus(), [])
  useEffect(() => {
    if (!code) return
    let live = true
    setText(null)
    bridge.artifactBytes(id, version).then(
      (b) => live && setText(new TextDecoder().decode(b)),
      (e) => live && setText(said(e)),
    )
    return () => void (live = false)
  }, [bridge, code, id, version])
  const file = (action: 'copy' | 'save' | 'open') =>
    bridge.artifactFile(id, version, `${p.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'prototype'}.html`, action).then(
      (ok) => setNote(ok && action === 'copy' ? t('Copied') : null),
      (e) => setNote(said(e)),
    )
  // A phone's page keeps its own size; a desktop's takes the window.
  const small = p.w <= 1000
  return createPortal(
    <div className="proto-player" ref={ref} tabIndex={-1} role="dialog" aria-label={p.title}>
      <header>
        <button type="button" className="icon-btn" aria-label={t('Back to the board')} title={t('Back to the board')} onClick={onClose}>
          <Glyph d="M15 5l-7 7 7 7" />
        </button>
        <b>{p.title}</b>
        <span className="proto-badge">HTML</span>
        <span className="dim">v{version}</span>
        <span className="proto-sizes" role="radiogroup" aria-label={t('View')}>
          <button type="button" role="radio" aria-checked={!code} className={code ? '' : 'on'} onClick={() => setCode(false)}>
            {t('Preview')}
          </button>
          <button type="button" role="radio" aria-checked={code} className={code ? 'on' : ''} onClick={() => setCode(true)}>
            {t('Source')}
          </button>
        </span>
        <span style={{ flex: 1 }} />
        {note && <span className="dim">{note}</span>}
        <button type="button" className="btn small" onClick={() => void file('copy')}>
          {t('Copy source')}
        </button>
        <button type="button" className="btn small" onClick={() => void file('save')}>
          {t('Save…')}
        </button>
        <button type="button" className="btn small" onClick={() => void file('open')}>
          {t('Open in the browser')}
        </button>
      </header>
      <div className={`proto-stage${small && !code ? ' small' : ''}`}>
        {code ? (
          <pre className="mono">{text ?? t('Loading…')}</pre>
        ) : (
          <div className="proto-screen" style={small ? { width: p.w, height: p.h } : undefined}>
            <VersionPage bridge={bridge} id={id} version={version} title={p.title} />
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
