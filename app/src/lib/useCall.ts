// The call's room in ttyld (core/call.rs), from the app's side: joining
// and leaving it, the transcript lines it saves, and the frames of what you
// share, which the mates in the call see (views/Call.tsx).

import { useEffect, useRef, useState } from 'react'
import { MAX_ATTACHMENTS } from './attach.ts'
import type { Bridge } from './bridge.ts'
import type { CallFeed, CallView } from './types.ts'

/** How often a shared feed sends ttyld its latest frame. */
export const FRAME_MS = 3000
/** ttyld refuses frames over 1 MB; past this the frame is sent at lower quality. */
const FRAME_BYTES = 900_000

/** Leaving waits this long, so a remount (React's strict mode) keeps the call. */
const LEAVE_MS = 500
const leaving = new Map<number, ReturnType<typeof setTimeout>>()

const base = (n: number) => `/v1/workspaces/${n}/call`

/** Joins workspace `n`'s call while mounted; the room, and a setter for views ttyld answers with. */
export function useCallRoom(bridge: Bridge, n: number): [CallView | null, (v: CallView) => void] {
  const [room, setRoom] = useState<CallView | null>(null)
  useEffect(() => {
    clearTimeout(leaving.get(n))
    leaving.delete(n)
    let on = true
    bridge.api<CallView>('POST', base(n)).then(
      (v) => on && setRoom(v),
      () => {},
    )
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'call' && ev.call.workspace === n) setRoom(ev.call)
    })
    return () => {
      on = false
      off()
      leaving.set(
        n,
        setTimeout(() => {
          leaving.delete(n)
          void bridge.api('DELETE', base(n)).catch(() => {})
        }, LEAVE_MS),
      )
    }
  }, [bridge, n])
  return [room, setRoom]
}

/** A transcript line as ttyld saves it: `mateId` absent for you. */
export interface SavedLine {
  id: string
  mateId?: string
  text: string
}

/** Sends each new or grown line to ttyld, which saves the transcript in the project's folder. */
export function useSaveLines(bridge: Bridge, n: number, lines: SavedLine[], onRoom: (v: CallView) => void) {
  const sent = useRef(new Map<string, string>())
  useEffect(() => {
    for (const l of lines) {
      if (!l.text.trim() || sent.current.get(l.id) === l.text) continue
      sent.current.set(l.id, l.text)
      void bridge
        .api<CallView>('PUT', `${base(n)}/lines/${encodeURIComponent(l.id)}`, { ...(l.mateId ? { mate_id: l.mateId } : {}), text: l.text })
        .then(onRoom, () => sent.current.delete(l.id))
    }
  }, [bridge, n, lines, onRoom])
}

/**
 * While `stream` is on, sends ttyld a frame of it every FRAME_MS (when it
 * changed), sized down to `width`, so the mates can see it; stops the feed
 * when the stream goes, after any frame still on its way, so a late frame
 * can't bring the feed back.
 */
export function useFeedFrames(bridge: Bridge, n: number, feed: CallFeed, stream: MediaStream | null, width: number, onRoom: (v: CallView) => void, label?: string) {
  const labelRef = useRef(label)
  labelRef.current = label
  useEffect(() => {
    if (!stream) return
    let on = true
    let sending: Promise<unknown> = Promise.resolve()
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    void video.play().catch(() => {})
    const canvas = document.createElement('canvas')
    let last = ''
    const grab = () => {
      if (!on || !video.videoWidth) return
      const scale = Math.min(1, width / video.videoWidth)
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
      let b64 = jpeg(canvas, 0.7)
      if (b64.length * 0.75 > FRAME_BYTES) b64 = jpeg(canvas, 0.45)
      if (b64 === last || !b64) return
      last = b64
      const l = labelRef.current
      sending = bridge
        .api<CallView>('PUT', `${base(n)}/feeds/${feed}`, { jpeg_b64: b64, width: canvas.width, height: canvas.height, ...(l ? { label: l } : {}) })
        .then(
          (v) => on && onRoom(v),
          () => (last = ''),
        )
    }
    video.addEventListener('loadeddata', grab, { once: true })
    const tick = setInterval(grab, FRAME_MS)
    return () => {
      on = false
      clearInterval(tick)
      video.removeEventListener('loadeddata', grab)
      video.pause()
      video.srcObject = null
      void sending.then(() => bridge.api<CallView>('DELETE', `${base(n)}/feeds/${feed}`)).then(onRoom, () => {})
    }
  }, [bridge, n, feed, stream, width, onRoom])
}

const jpeg = (c: HTMLCanvasElement, q: number) => c.toDataURL('image/jpeg', q).replace(/^data:image\/jpeg;base64,/, '')

/**
 * Each shared feed's latest frame saved as a file, to attach to what you
 * send in the call beside the `attached` files you picked, within a
 * message's MAX_ATTACHMENTS. No room left, no frame is saved.
 */
export async function callFrames(bridge: Bridge, n: number, attached: number): Promise<string[]> {
  const room = MAX_ATTACHMENTS - attached
  if (room <= 0) return []
  return (await bridge.api<{ paths: string[] }>('POST', `${base(n)}/frames`).catch(() => ({ paths: [] }))).paths.slice(0, room)
}
