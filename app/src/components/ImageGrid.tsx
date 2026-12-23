// A message's images as a grid of previews: one shows large, two side by
// side, three or more two by two, and past four the last tile says how many
// more. Any tile opens them all in the viewer, at that image.

import { useCallback, useMemo, useState } from 'react'
import { preview } from '../lib/attach.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { Attachment } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { Thumb } from './Thumb.tsx'
import { ImageViewer, type ViewerAction, type ViewerImage } from './ImageViewer.tsx'

/** The tiles a grid of `n` images shows, and how many it leaves out. */
export function gridOf(n: number): { shown: number; more: number; cols: 1 | 2 } {
  const shown = Math.min(n, 4)
  return { shown, more: n - shown, cols: n === 1 ? 1 : 2 }
}

/**
 * `load` reads an image some other way than by path: a file a mate sent is
 * read by its id, so its tile and the viewer behave like an attachment's.
 */
export function ImageGrid({ bridge, images, load, actions }: { bridge: Bridge; images: Attachment[]; load?: (a: Attachment) => Promise<string | null>; actions?: ViewerAction[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const close = useCallback(() => setOpen(null), [])
  const { shown, more, cols } = gridOf(images.length)
  const items = useMemo<ViewerImage[]>(() => images.map((a) => ({ name: a.name, title: a.path, load: () => (load ? load(a) : preview(bridge, a.path)) })), [bridge, images, load])
  return (
    <>
      <div className={`image-grid cols-${cols} n-${shown}`}>
        {images.slice(0, shown).map((a, i) => {
          const rest = i === shown - 1 && more > 0
          return (
            <button
              key={`${a.path}-${i}`}
              type="button"
              className="image-tile"
              title={a.path}
              aria-label={rest ? t('{name} and {n} more', { name: a.name, n: more }) : t('Open {name}', { name: a.name })}
              onClick={() => setOpen(i)}
            >
              <Thumb bridge={bridge} a={a} {...(load ? { load: () => load(a) } : {})} />
              {rest && <span className="image-more">+{more}</span>}
            </button>
          )
        })}
      </div>
      {open !== null && <ImageViewer images={items} start={open} {...(actions ? { actions } : {})} onClose={close} />}
    </>
  )
}
