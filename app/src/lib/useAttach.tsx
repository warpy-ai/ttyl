// The attachments of a composer line, shared by a mate's box (views/InlineComposer.tsx)
// and the router's (components/RouterComposer.tsx, #915): the `+` button and Mod+U,
// pasted images and files, a long paste as a text file, Finder drops by path (and HTML
// drops in the demo), snapshots, the chips with thumbnails and the image viewer.
// What stays with each composer: its draft, and what sending does with the files.

import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react'
import type { Bridge } from './bridge.ts'
import { addAll, fromPath, fromPaths, isLongPaste, pasteLabel, preview, sizeLabel, upload, uploadPaste, type Pending } from './attach.ts'
import { barAway } from './barState.ts'
import { keyLabel } from './keys.ts'
import { t } from './i18n/index.ts'
import { Thumb } from '../components/Thumb.tsx'
import { ImageViewer, type ViewerImage } from '../components/ImageViewer.tsx'

type Options = {
  bridge: Bridge
  /** The files the line starts with (its kept draft). */
  initial?: Pending[]
  /** The panel the line sits in: a drop over it is this line's, and a snapshot goes to the focused panel. */
  panel: string
  /** This panel has the keyboard (a drop with no known place, and a snapshot, go to the focused one). */
  focused: boolean
  /** Puts the caret back in the field. */
  focus(): void
  /** A failed save or pick says why. */
  onError(message: string): void
}

/** Whether the panel's own tile is drawn: a hidden one (under an expanded panel, behind a full view) takes no drops. */
const shown = (el: Element | null) => !!el && getComputedStyle(el.closest('.tile') ?? el).visibility !== 'hidden'

export function useAttach({ bridge, initial = [], panel, focused, focus, onError }: Options) {
  const [attached, setAttached] = useState<Pending[]>(initial)
  const [dropOver, setDropOver] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLElement | null>(null)
  const attachedNow = useRef(attached)
  attachedNow.current = attached
  const fail = (e: unknown) => onError(String((e as Error).message ?? e))

  /** Pastes still being saved; a send waits for them. */
  const uploads = useRef(new Set<Promise<unknown>>())
  const [saving, setSaving] = useState(0)
  const track = (saves: Promise<Pending>[]) => {
    for (const save of saves) {
      const p = save
        .then((a) => setAttached((list) => addAll(list, [a])))
        .catch(fail)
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
      fail(e)
    }
    focus()
  }

  // A drop from Finder goes to the panel under the pointer (the focused one when the pointer's
  // place is unknown); a snapshot (both ⇧) goes to the focused panel. Both while the workspace bar is away.
  const take = useRef({ attachPaths, focused, focus })
  take.current = { attachPaths, focused, focus }
  useEffect(() => {
    const mine = () => take.current.focused && barAway()
    const under = (ev: { x?: number; y?: number }) => {
      const box = root.current?.closest(panel)
      if (box && !shown(box)) return false
      if (!box || ev.x == null || ev.y == null) return take.current.focused
      const r = box.getBoundingClientRect()
      return ev.x >= r.left && ev.x < r.right && ev.y >= r.top && ev.y < r.bottom
    }
    let over = false
    // `?.`: the router's tests (and a shell without drops) hand over a bridge that has no file events.
    const off = bridge.onFileDrop?.((ev) => {
      if (!barAway() || ev.kind === 'leave' || !under(ev)) return (over = false), setDropOver(false)
      if (ev.kind === 'over') {
        // The drag entering a panel focuses it (once, not on every move), so it is the panel in hand.
        if (!over) take.current.focus()
        over = true
        return setDropOver(true)
      }
      over = false
      setDropOver(false)
      if (ev.kind === 'drop' && ev.paths.length) {
        take.current.attachPaths(ev.paths)
        take.current.focus()
      }
    })
    const snap = bridge.onSnapshot?.((path) => {
      if (!mine() || !shown(root.current)) return
      setAttached((a) => addAll(a, [fromPath(path)]))
      take.current.focus()
    })
    return () => (off?.(), snap?.())
  }, [bridge, panel])

  const images = useMemo(() => attached.filter((a) => a.kind === 'image'), [attached])
  const viewable = useMemo<ViewerImage[]>(
    () => images.map((a) => ({ name: a.name, title: a.path, ...(a.thumb ? { url: a.thumb } : { load: () => preview(bridge, a.path) }) })),
    [bridge, images],
  )

  return {
    attached,
    setAttached,
    /** The files now, for a send that awaited its pastes. */
    now: () => attachedNow.current,
    /** A send waits for the pastes still being saved. */
    settle: async () => {
      if (uploads.current.size) await Promise.all([...uploads.current])
      return attachedNow.current
    },
    saving: saving > 0,
    busy: () => uploads.current.size > 0,
    pick,
    dropOver,
    /** The element the line sits in: ref, and the HTML drop handlers (files dragged from a browser, as in the demo). */
    rootProps: {
      ref: (el: HTMLElement | null) => void (root.current = el),
      onDragOver: (e: DragEvent) => {
        if (e.dataTransfer.types.includes('Files')) (e.preventDefault(), setDropOver(true))
      },
      onDragLeave: () => setDropOver(false),
      onDrop: (e: DragEvent) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDropOver(false)
        attachFiles([...e.dataTransfer.files])
      },
    },
    /** A screenshot or copied file attaches; text pastes as usual, except a very long paste, which goes as a text file. */
    onPaste: (e: ClipboardEvent) => {
      const files = [...e.clipboardData.files]
      if (files.length) return (e.preventDefault(), attachFiles(files))
      const pasted = e.clipboardData.getData('text/plain')
      if (isLongPaste(pasted)) (e.preventDefault(), track([uploadPaste(bridge, pasted)]))
    },
    /** The chips, with the image viewer over the window. */
    chips: (
      <>
        {(attached.length > 0 || saving > 0) && (
          <div className="inline-chips" aria-label={t('Attached')}>
            {attached.map((a) => {
              const at = a.kind === 'image' ? images.indexOf(a) : -1
              return (
                <span key={a.path} className={`inline-chip ${a.kind}`} title={a.paste?.preview ?? a.path}>
                  <button type="button" className="inline-chip-open" disabled={at < 0} aria-label={t('Open {name}', { name: a.name })} onClick={() => setViewing(at)}>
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
        {viewing !== null && viewing >= 0 && <ImageViewer images={viewable} start={viewing} onClose={() => setViewing(null)} />}
      </>
    ) as ReactNode,
    /** The `+` button, quiet, and the picker's file input for a browser. */
    plus: (
      <button type="button" className="inline-plus" aria-label={t('Attach files')} title={`${t('Attach files')} · ${keyLabel('Mod+U')}`} onMouseDown={(e) => e.preventDefault()} onClick={() => void pick()}>
        +
      </button>
    ) as ReactNode,
    input: (bridge.demo ? (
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
    ) : null) as ReactNode,
  }
}
