// A small preview of an attached image, fetched from ttyld by path, or
// by whatever `load` fetches (a file a mate sent, read by its id).

import { useEffect, useRef, useState } from 'react'
import { glyph, preview } from '../lib/attach.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { Attachment } from '../lib/types.ts'

export function Thumb({ bridge, a, src, load }: { bridge: Bridge; a: Attachment; src?: string; load?: () => Promise<string | null> }) {
  const [url, setUrl] = useState<string | null>(src ?? null)
  // The loader usually comes fresh each render; it goes with the image, so
  // the fetch follows the image, not the identity of the callback.
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    if (src || a.kind !== 'image') return
    let live = true
    const l = loadRef.current
    void (l ? l() : preview(bridge, a.path)).then((u) => live && setUrl(u))
    return () => {
      live = false
    }
  }, [bridge, a.path, a.kind, src])
  if (url) return <img className="thumb" src={url} alt={a.name} />
  return (
    <span className="glyph" aria-hidden>
      {glyph(a.kind)}
    </span>
  )
}
