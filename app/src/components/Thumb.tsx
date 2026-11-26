// A small preview of an attached image, fetched from ttyld by path.

import { useEffect, useState } from 'react'
import { glyph, preview } from '../lib/attach.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { Attachment } from '../lib/types.ts'

export function Thumb({ bridge, a, src }: { bridge: Bridge; a: Attachment; src?: string }) {
  const [url, setUrl] = useState<string | null>(src ?? null)
  useEffect(() => {
    if (src || a.kind !== 'image') return
    let live = true
    void preview(bridge, a.path).then((u) => live && setUrl(u))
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
