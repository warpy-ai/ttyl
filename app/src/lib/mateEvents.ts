// One mate's events, without hearing everyone else's. A streaming mate
// sends `turn` events several times a second; every open box used to hear
// each of them through its own `onEvent` listener, three per box, only to
// drop the ones for other mates. Here one listener per bridge hears the
// stream and hands each per-mate event to that mate's subscribers only.

import type { Shell } from './bridge.ts'
import { screenMeter } from './screenLatency.ts'
import type { StreamEvent } from './types.ts'

type Listener = (ev: StreamEvent) => void

/** The mate a per-mate event is about; `undefined` for the rest, which no scoped subscriber hears. */
export function eventMate(ev: StreamEvent): string | undefined {
  switch (ev.type) {
    case 'turn':
    case 'artifact_draft':
    case 'step_input':
    case 'turn_changes':
    case 'subagent':
    case 'message_deleted':
    case 'message_rated':
    case 'term_closed':
      return ev.mate_id
    case 'message':
      return ev.message.mate_id
    case 'artifact':
      return ev.artifact.mate_id
    case 'term':
      return ev.term.mate_id
  }
  return undefined
}

interface Sub {
  mateId: string
  cb: Listener
  /**
   * Whether this subscriber also wants another mate's event: a message it
   * shows that moved to another mate (a reassigned session) must leave its
   * list. Asked only for events of other mates.
   */
  claims?: (ev: StreamEvent) => boolean
}

interface Hub {
  byMate: Map<string, Set<Sub>>
  /** Subscribers with `claims`, whatever their mate. */
  claimers: Set<Sub>
  off: () => void
}

const hubs = new WeakMap<object, Hub>()

function dispatch(hub: Hub, ev: StreamEvent) {
  const id = eventMate(ev)
  if (id === undefined) return
  const mine = hub.byMate.get(id)
  // A listener that unsubscribes mid-dispatch hears nothing more, this event included.
  if (mine) for (const s of [...mine]) if (mine.has(s)) s.cb(ev)
  if (!hub.claimers.size) return
  for (const s of [...hub.claimers]) if (hub.claimers.has(s) && s.mateId !== id && s.claims!(ev)) s.cb(ev)
}

/**
 * Hears mate `mateId`'s own events (`eventMate`): its messages, turns,
 * subagents, artifacts and terminals, and with `claims` the other mates' events
 * it asks for. Returns the unsubscribe.
 */
export function onMateEvent(
  bridge: Pick<Shell, 'onEvent'>,
  mateId: string,
  cb: Listener,
  claims?: (ev: StreamEvent) => boolean,
): () => void {
  let hub = hubs.get(bridge)
  if (!hub) {
    const h: Hub = { byMate: new Map(), claimers: new Set(), off: () => {} }
    const note = screenMeter()
    h.off = bridge.onEvent((ev) => {
      note(ev)
      dispatch(h, ev)
    })
    hubs.set(bridge, h)
    hub = h
  }
  const sub: Sub = { mateId, cb, claims }
  let set = hub.byMate.get(mateId)
  if (!set) hub.byMate.set(mateId, (set = new Set()))
  set.add(sub)
  if (claims) hub.claimers.add(sub)
  const h = hub
  let done = false
  return () => {
    if (done) return
    done = true
    set!.delete(sub)
    if (!set!.size) h.byMate.delete(mateId)
    h.claimers.delete(sub)
    if (h.byMate.size) return
    // The last one left: stop hearing the stream until someone subscribes again.
    h.off()
    if (hubs.get(bridge) === h) hubs.delete(bridge)
  }
}
