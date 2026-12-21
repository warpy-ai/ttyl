// References in the Captain's words: the same links and #N the mates' boxes
// pick out (lib/refs.ts), plus a file name that is one of the workspace's
// artifacts. Pure; components/RouterChat.tsx draws each kind.

import { refSegments } from './refs.ts'
import type { ArtifactView, MateView } from './types.ts'

export type CaptainSegment =
  | { t: 'text'; s: string }
  | { t: 'code'; s: string }
  | { t: 'url'; s: string; url: string }
  /** `#34` naming a mate of this workspace: opens its box. */
  | { t: 'mate'; s: string; mate: MateView }
  /** A file name that is a published artifact: opens it. */
  | { t: 'artifact'; s: string; artifact: ArtifactView }

/** The artifact a file name means: the newest of that name, if the workspace has one. */
export function artifactNamed(artifacts: Iterable<ArtifactView>, name: string): ArtifactView | undefined {
  const want = name.toLowerCase()
  let best: ArtifactView | undefined
  for (const a of artifacts) {
    if (a.name.toLowerCase() !== want) continue
    if (!best || a.updated_at > best.updated_at) best = a
  }
  return best
}

export function captainSegments(text: string, mates: Iterable<MateView>, artifacts: Iterable<ArtifactView>): CaptainSegment[] {
  const byNumber = new Map<number, MateView>()
  for (const m of mates) byNumber.set(m.number, m)
  const list = [...artifacts]
  const out: CaptainSegment[] = []
  for (const seg of refSegments(text).map((seg): CaptainSegment => {
    if (seg.t === 'hash') {
      const mate = seg.repo ? undefined : byNumber.get(seg.n)
      return mate ? { t: 'mate', s: seg.s, mate } : { t: 'text', s: seg.s }
    }
    if (seg.t === 'code') {
      const artifact = artifactNamed(list, seg.s)
      return artifact ? { t: 'artifact', s: seg.s, artifact } : seg
    }
    return seg
  })) {
    const prev = out[out.length - 1]
    if (seg.t === 'text' && prev?.t === 'text') prev.s += seg.s
    else out.push(seg)
  }
  return out
}
