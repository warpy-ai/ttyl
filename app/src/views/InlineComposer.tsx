// Each box ends with a quiet line that asks its mate a follow-up, and the
// model picker sits in the box's bottom-right corner. The workspace's bar
// is Mod+K (views/Bar.tsx), floating over the boxes when it is up.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'
import { label } from '../lib/store.ts'
import { hint, keyIndex, keyLabel, matches } from '../lib/keys.ts'
import { step, type Recall } from '../lib/history.ts'
import { TYPE_EVENT, type TypeDetail } from '../lib/typing.ts'
import { loadAgents, useAgents } from '../lib/agents.ts'
import { ModelPick } from '../components/ModelPick.tsx'
import { Thumb } from '../components/Thumb.tsx'
import { useSlashMenu } from '../components/SlashMenu.tsx'
import type { DaemonState } from '../lib/store.ts'
import { ImageViewer, type ViewerImage } from '../components/ImageViewer.tsx'
import { addNote, compose, type Note } from '../lib/drafts.ts'
import { claimQuotes } from '../lib/quote-claims.ts'
import { addAll, fromPath, fromPaths, isLongPaste, pasteLabel, preview, sizeLabel, upload, uploadPaste, type Pending } from '../lib/attach.ts'
import { barAway } from '../lib/barState.ts'
import { t } from '../lib/i18n/index.ts'
import { EDIT_EVENT, type EditDetail } from '../lib/queue.ts'
import './inline.css'

/** A message from a box to its own mate, as a click on a suggested answer or Retry sends it. */
export const sendToMate = (bridge: Pick<Bridge, 'api'>, id: string, text: string, attachments: { path: string }[] = []) =>
  bridge.api('POST', '/v1/messages', { targets: { ids: [id] }, text, via: 'box', ...(attachments.length ? { attachments } : {}) })

/** The drafts left in each panel's line, so a remount or a switch of panels keeps text and attachments (as the bar's `switchDraft` does). */
const drafts = new Map<string, { text: string; attached: Pending[]; notes?: Note[] }>()
/** Leaves text and files in a mate's draft while its line isn't mounted, ahead of what is there; the line shows them when it mounts. */
export function addToDraft(id: string, text: string, attached: Pending[]) {
  const d = drafts.get(id)
  drafts.set(id, { ...d, text: d?.text.trim() ? `${text}\n${d.text}` : text, attached: addAll(d?.attached ?? [], attached) })
}
/** For tests: the next line starts empty. */
export const forgetDrafts = () => drafts.clear()

export const stopMate = (bridge: Pick<Bridge, 'api'>, id: string) => bridge.api('POST', `/v1/mates/${id}/stop`)

/**
 * The line pinned to a box's bottom edge (#696): present while the mate
 * runs too, under the turn's working row (views/Reading.tsx), and it can
 * send to a running mate. A stalled mate, which has no working row, gets
 * the dot and Stop here. Esc in the box stops it too (views/Box.tsx).
 * Attachments (#697) go through lib/attach.ts like the bar's.
 */
export function InlineComposer({ bridge, mate, working, history = [], focused = false, state }: { bridge: Bridge; mate: MateView; working: boolean; history?: string[]; focused?: boolean; state?: DaemonState }) {
  const [text, setText] = useState(() => drafts.get(mate.id)?.text ?? '')
  const [attached, setAttached] = useState<Pending[]>(() => drafts.get(mate.id)?.attached ?? [])
  const [error, setError] = useState<string | null>(null)
  const [dropOver, setDropOver] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // ↑ and ↓ walk your earlier prompts to this mate, newest first; back past
  // the newest is the draft you had (lib/history.ts).
  const [recall, setRecall] = useState<Recall | null>(null)
  const draft = useRef('')
  // Type-to-focus (#684): the window hands a stray key here with its character (lib/typing.ts).
  const toEnd = useRef(false)
  useEffect(() => {
    const onType = (e: Event) => {
      const d = (e as CustomEvent<TypeDetail>).detail
      if (d?.id !== mate.id) return
      toEnd.current = true
      setText((x) => x + d.text)
    }
    window.addEventListener(TYPE_EVENT, onType)
    return () => window.removeEventListener(TYPE_EVENT, onType)
  }, [mate.id])

  // Quote and Note on text selected in this mate's reply land here, as chips that go with the next message (#787).
  const [notes, setNotes] = useState<Note[]>(() => drafts.get(mate.id)?.notes ?? [])
  useEffect(() => {
    const claim = claimQuotes(mate.id)
    const off = bridge.onQuote(({ mateId, text: q, note }) => {
      if (mateId !== mate.id || !claim.mine()) return
      setNotes((l) => addNote(l, { mateId, quote: q, note: note ?? '' }))
      requestAnimationFrame(() => field.current?.focus())
    })
    return () => (off(), claim.release())
  }, [bridge, mate.id])

  // Edit on a queued row (#750): its words go ahead of what you typed, its files join the line.
  useEffect(() => {
    const onEdit = (e: Event) => {
      const d = (e as CustomEvent<EditDetail>).detail
      if (d?.id !== mate.id) return
      d.taken = true
      toEnd.current = true
      setText((x) => (x.trim() ? `${d.text}\n${x}` : d.text))
      setAttached((a) => addAll(a, d.attached))
    }
    window.addEventListener(EDIT_EVENT, onEdit)
    return () => window.removeEventListener(EDIT_EVENT, onEdit)
  }, [mate.id])

  // The draft, text and attachments, stays for this mate while you are elsewhere.
  useEffect(() => {
    if (text || attached.length || notes.length) drafts.set(mate.id, { text, attached, notes })
    else drafts.delete(mate.id)
  }, [mate.id, text, attached, notes])

  // ---- attachments: Finder drops by path, pastes saved by ttyld (lib/attach.ts) ----
  /** Pastes still being saved; a send waits for them. */
  const uploads = useRef(new Set<Promise<unknown>>())
  const [saving, setSaving] = useState(0)
  const track = (saves: Promise<Pending>[]) => {
    for (const save of saves) {
      const p = save
        .then((a) => setAttached((list) => addAll(list, [a])))
        .catch((e) => setError(String((e as Error).message ?? e)))
        .finally(() => {
          uploads.current.delete(p)
          setSaving(uploads.current.size)
        })
      uploads.current.add(p)
    }
    setSaving(uploads.current.size)
  }
  const attachFiles = (files: File[]) => track(files.map((f) => upload(bridge, f)))
  const attachPaths = (paths: string[]) => {
    const { ready, copying } = fromPaths(bridge, paths)
    setAttached((a) => addAll(a, ready))
    track(copying)
  }
  const pick = async () => {
    // A browser only opens its picker inside the click (the demo has no native one).
    if (bridge.demo) return fileInput.current?.click()
    try {
      const paths = await bridge.pickFiles(false)
      if (paths?.length) attachPaths(paths)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
    field.current?.focus()
  }

  // A drop from Finder goes to the panel under the pointer (the focused one when the pointer's
  // place is unknown); a snapshot (both ⇧) goes to the focused panel. Both while the workspace bar is away.
  const take = useRef({ attachPaths, focused })
  take.current = { attachPaths, focused }
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const mine = () => take.current.focused && barAway()
    const under = (ev: { x?: number; y?: number }) => {
      const box = root.current?.closest('.box')
      if (!box || ev.x == null || ev.y == null) return take.current.focused
      const r = box.getBoundingClientRect()
      return ev.x >= r.left && ev.x < r.right && ev.y >= r.top && ev.y < r.bottom
    }
    let over = false
    const off = bridge.onFileDrop((ev) => {
      if (!barAway() || ev.kind === 'leave' || !under(ev)) return (over = false), setDropOver(false)
      if (ev.kind === 'over') {
        // The drag entering a panel focuses it (once, not on every move), so it is the panel in hand.
        if (!over) field.current?.focus()
        over = true
        return setDropOver(true)
      }
      over = false
      setDropOver(false)
      if (ev.kind === 'drop' && ev.paths.length) {
        take.current.attachPaths(ev.paths)
        field.current?.focus()
      }
    })
    const snap = bridge.onSnapshot((path) => {
      if (!mine()) return
      setAttached((a) => addAll(a, [fromPath(path)]))
      field.current?.focus()
    })
    return () => (off(), snap())
  }, [bridge])

  // The field grows upward with what you type, to 40% of the panel, then scrolls inside itself.
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    const room = el.closest('.box')?.clientHeight ?? 0
    const cap = room > 0 ? Math.floor(room * 0.4) : Infinity
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`
    el.style.overflowY = el.scrollHeight > cap ? 'auto' : 'hidden'
    if (toEnd.current) {
      toEnd.current = false
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }
  }, [text, working])
  useEffect(() => setError(null), [text])

  // `/` opens the same command menu as the bar (#780), acting on this box's mate.
  const home = mate.workspace ?? 1
  const slash = useSlashMenu(
    text,
    setText,
    {
      bridge,
      state,
      workspace: home,
      workspaces: [...new Set([1, home, ...(state?.rosters.keys() ?? [])])].sort((a, b) => a - b),
      setWorkspace: (n) => bridge.setWorkspace(n),
      openHosts: () => void bridge.showManage('hosts'),
      targets: [mate.id],
      send: (line) => sendToMate(bridge, mate.id, line).then(() => {}),
      chooseModel: (model) => bridge.api('PATCH', `/v1/mates/${mate.id}`, { model: model ?? '' }).then(() => {}),
    },
    setError,
    () => field.current?.focus(),
  )

  const running = mate.status === 'running'
  const name = mate.name ?? label(mate)
  const placeholder = running ? t("Add to {name}'s turn", { name }) : t('Ask {name} a follow-up', { name })
  const send = async () => {
    const body = text.trim()
    if (!body && !attached.length && !notes.length && !uploads.current.size) return
    if (body.startsWith('/') && !attached.length && (await slash.run(body))) {
      setRecall(null)
      draft.current = ''
      return
    }
    // A paste still saving goes with the message once it is saved.
    if (uploads.current.size) await Promise.all([...uploads.current])
    const files = attachedNow.current
    if (!body && !files.length && !notes.length) return
    const sent = notes
    setText('')
    setAttached([])
    setNotes([])
    setRecall(null)
    draft.current = ''
    sendToMate(bridge, mate.id, compose(body, sent, []), files.map((a) => ({ path: a.path }))).catch((e) => (setText(body), setAttached(files), setNotes(sent), setError(String((e as Error).message ?? e))))
  }
  const attachedNow = useRef(attached)
  attachedNow.current = attached

  const images = useMemo(() => attached.filter((a) => a.kind === 'image'), [attached])
  const viewable = useMemo<ViewerImage[]>(
    () => images.map((a) => ({ name: a.name, title: a.path, ...(a.thumb ? { url: a.thumb } : { load: () => preview(bridge, a.path) }) })),
    [bridge, images],
  )

  return (
    <div
      ref={root}
      className={`inline-composer${running ? ' running' : ''}${dropOver ? ' drop-over' : ''}`}
      data-composer={mate.id}
      // In a browser (the demo), files arrive as HTML drops instead.
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) (e.preventDefault(), setDropOver(true))
      }}
      onDragLeave={() => setDropOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDropOver(false)
        attachFiles([...e.dataTransfer.files])
      }}
    >
      <div className="inline-col">
        {/* A stalled mate has no working row in the conversation: its dot and Stop sit here. */}
        {working && !running && (
          <div className="inline-stalled">
            <span className="inline-dot" aria-hidden />
            {t('Working')}
            <button type="button" className="inline-stop" onClick={() => void stopMate(bridge, mate.id).catch((e) => setError(String((e as Error).message ?? e)))}>
              {t('Stop')} <span className="dim">· esc</span>
            </button>
          </div>
        )}
        {notes.length > 0 && (
          <div className="inline-chips" aria-label={t('Goes with your next message')}>
            {notes.map((n) => (
              <span key={n.id} className="inline-chip note" title={n.quote}>
                <span className="inline-chip-name">
                  “{n.quote.length > 40 ? `${n.quote.slice(0, 38)}…` : n.quote}”{n.note ? ` ${n.note}` : ''}
                </span>
                <button type="button" className="inline-chip-x" aria-label={t('Remove this note')} onClick={() => setNotes((l) => l.filter((x) => x.id !== n.id))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {(attached.length > 0 || saving > 0) && (
          <div className="inline-chips" aria-label={t('Attached')}>
            {attached.map((a) => {
              const at = a.kind === 'image' ? images.indexOf(a) : -1
              return (
                <span key={a.path} className={`inline-chip ${a.kind}`} title={a.paste?.preview ?? a.path}>
                  <button
                    type="button"
                    className="inline-chip-open"
                    disabled={at < 0}
                    aria-label={t('Open {name}', { name: a.name })}
                    onClick={() => setViewing(at)}
                  >
                    <Thumb bridge={bridge} a={a} {...(a.thumb ? { src: a.thumb } : {})} />
                    {a.kind !== 'image' && (
                      <span className="inline-chip-name">
                        {a.paste ? t('Pasted text') : a.name}
                        {a.paste && <span className="dim"> {pasteLabel(a.paste)}</span>}
                        {!a.paste && sizeLabel(a) && <span className="dim"> {sizeLabel(a)}</span>}
                      </span>
                    )}
                  </button>
                  <button type="button" className="inline-chip-x" aria-label={t('Remove {name}', { name: a.name })} onClick={() => setAttached((l) => l.filter((x) => x.path !== a.path))}>
                    ×
                  </button>
                </span>
              )
            })}
            {saving > 0 && <span className="dim inline-saving">{saving > 1 ? t('Saving {n} pastes…', { n: saving }) : t('Saving the paste…')}</span>}
          </div>
        )}
        <div className="slash-anchor">{slash.menu}</div>
        <div className="inline-line">
          <textarea
            ref={field}
            rows={1}
            value={text}
            placeholder={placeholder}
            aria-label={placeholder}
            spellCheck
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              // A screenshot or copied file attaches; text pastes as usual, except a very long paste, which goes as a text file.
              const files = [...e.clipboardData.files]
              if (files.length) return (e.preventDefault(), attachFiles(files))
              const pasted = e.clipboardData.getData('text/plain')
              if (isLongPaste(pasted)) (e.preventDefault(), track([uploadPaste(bridge, pasted)]))
            }}
            onKeyDown={(e) => {
              // A key inside an IME composition (Japanese, Chinese, …) belongs to it: Enter picks the word, it doesn't send.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (slash.onKeyDown(e)) return
              // @ on an empty line re-aims it: the workspace bar takes it with its @ menu (views/Bar.tsx, `ttyl:aim`).
              if (e.key === '@' && !text) return (e.preventDefault(), void window.dispatchEvent(new CustomEvent('ttyl:aim', { detail: '@' })))
              if (matches(e, 'attach-files')) return (e.preventDefault(), void pick())
              if (matches(e, 'newline')) return
              if (matches(e, 'send')) return (e.preventDefault(), void send())
              // ↑ on the first line, ↓ on the last: the previous or the next prompt.
              const back = keyIndex(e, 'history')
              const el = e.currentTarget
              const edge = back === 0 ? !el.value.slice(0, el.selectionStart).includes('\n') : !el.value.slice(el.selectionEnd).includes('\n')
              if (back >= 0 && edge) {
                const next = step(history, recall, back === 0)
                if (!next) return
                e.preventDefault()
                if (!recall) draft.current = text
                const to = next.index < 0 ? draft.current : next.text
                setText(to)
                setRecall(next.index < 0 ? null : next)
                // Only a change re-renders the line; a flag left up would take the caret later.
                toEnd.current = to !== text
              }
            }}
          />
          {/* Quiet, and only while the line has the keyboard; the mouse keeps the field's focus. */}
          <button type="button" className="inline-plus" aria-label={t('Attach files')} title={`${t('Attach files')} · ${keyLabel('Mod+U')}`} onMouseDown={(e) => e.preventDefault()} onClick={() => void pick()}>
            +
          </button>
        </div>
        {text && (
          <p className="inline-keys">
            <span className="key-chip">{hint('send')}</span> {t('send')} <span className="key-chip">{hint('newline')}</span> {t('new line')} <span className="key-chip">@</span> {t('re-aim')}{' '}
            <span className="key-chip">{keyLabel('Mod+K')}</span> {t('workspace')}
          </p>
        )}
        {error && <span className="inline-error" role="alert">{error}</span>}
        {slash.note && <span className="dim inline-note">{slash.note}</span>}
      </div>
      {bridge.demo && (
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            attachFiles([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
      )}
      {viewing !== null && viewing >= 0 && <ImageViewer images={viewable} start={viewing} onClose={() => setViewing(null)} />}
    </div>
  )
}

/** The box's bottom-right corner in Inline: its mate's model, effort and mode. */
export function ModelCorner({ bridge, mate, returnFocus }: { bridge: Bridge; mate: MateView; returnFocus(): void }) {
  const agents = useAgents()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (open) void loadAgents(bridge)
  }, [open, bridge])
  const patch = (body: object) => void bridge.api('PATCH', `/v1/mates/${mate.id}`, body).catch(() => {})
  return (
    <span className="model-corner">
      <ModelPick
        agents={agents}
        current={mate.model ?? null}
        forNew={false}
        mate={mate}
        onOpenChange={setOpen}
        onPick={(model) => patch({ model: model ?? '' })}
        onSettings={patch}
        returnFocus={returnFocus}
      />
    </span>
  )
}
