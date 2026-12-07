import type { Shell } from './bridge.ts'
import type { StreamEvent } from './types.ts'
import { onMateEvent } from './mateEvents.ts'

export interface SyncList<T, E> {
  /** Reads the whole list from ttyld. */
  load: () => Promise<T[]>
  /** The event to fold in, or `undefined` for events this list ignores. */
  pick: (ev: StreamEvent) => E | undefined
  /** `list` with `e` folded in. */
  fold: (list: T[], e: E) => T[]
  /** Called with each new list. */
  set: (list: T[]) => void
  /**
   * The mate this list is about: it then hears only that mate's events
   * (lib/mateEvents.ts), not every mate's.
   */
  mate?: string
  /**
   * With `mate`, whether `list` wants another mate's event too (a message
   * of its own that moved away). `null` while a read is in flight: the list
   * it will return isn't known yet, so say yes to anything it might hold;
   * `fold` drops what turns out not to be.
   */
  claims?: (list: T[] | null, ev: StreamEvent) => boolean
}

export interface Synced {
  /** Reads the list again, unless a read is already under way. */
  resync: () => void
  stop: () => void
}

/**
 * Keeps a list read from ttyld current with its events. Events that land
 * while a read is in flight are held and folded into what it returns, so
 * none is lost to the read; each reconnect reads the list again, for what
 * happened while the stream was down; and a read that a newer one replaced
 * is dropped.
 */
export function syncList<T, E>(bridge: Pick<Shell, 'onEvent' | 'onConnection'>, o: SyncList<T, E>): Synced {
  let list: T[] = []
  let gen = 0
  let dead = false
  /** Events held for the read in flight; `null` when none is. */
  let held: E[] | null = null
  const put = (next: T[]) => {
    if (next === list) return
    list = next
    o.set(list)
  }
  const read = () => {
    const mine = ++gen
    held = []
    const done = (from: T[] | null) => {
      if (dead || mine !== gen) return
      const evs = held ?? []
      held = null
      // A failed read keeps what's shown, with what came since.
      put(evs.reduce(o.fold, from ?? list))
    }
    o.load().then(done, () => done(null))
  }
  const heard = (ev: StreamEvent) => {
    const e = o.pick(ev)
    if (e === undefined) return
    if (held) held.push(e)
    else put(o.fold(list, e))
  }
  const claims = o.claims
  const offEvent =
    o.mate === undefined
      ? bridge.onEvent(heard)
      : onMateEvent(bridge, o.mate, heard, claims && ((ev) => claims(held ? null : list, ev)))
  const offConn = bridge.onConnection((up) => {
    if (up) read()
  })
  read()
  return {
    resync: () => {
      if (!dead && !held) read()
    },
    stop: () => {
      dead = true
      offEvent()
      offConn()
    },
  }
}
