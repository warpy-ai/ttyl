// Hosts: mates on more than one machine (docs/HOSTS.md, "UI"). The hub's
// peers, the tag a mate's avatar carries when there is more than one host,
// the offline line, the fleet grouped by machine, and `/host` / `@host`.

import { useEffect, useState } from 'react'
import type { Shell } from './bridge.ts'
import type { HostAuditEntry, HostMode, HostView, MateView, PeerView } from './types.ts'
import { t } from './i18n/index.ts'

/** The hub's peers and the hub itself, as one client sees them. */
export interface Hosts {
  peers: PeerView[]
  /** This ttyld's own `GET /v1/host`; null until read, or on an older ttyld. */
  here: HostView | null
}

const NONE: Hosts = { peers: [], here: null }

/** Whether hosts show at all: with one host (no peers), nothing changes. */
export function multiHost(h: Hosts): boolean {
  return h.peers.length > 0
}

/** The hub's own name, as a tag and a group title. */
export function hereName(h: Hosts): string {
  return h.here?.name || t('This Mac')
}

/** A host's name by id; `''` or a missing id is the hub. */
export function hostName(h: Hosts, id: string | null | undefined): string {
  if (!id) return hereName(h)
  return h.peers.find((p) => p.id === id)?.name ?? id
}

/** The tag's letter: the name's first letter or digit, uppercased. */
export function tagLetter(name: string): string {
  return (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? '?').toUpperCase()
}

export interface HostTag {
  /** The host's id, `''` for the hub. */
  id: string
  letter: string
  name: string
  online: boolean
}

/** The tag on a mate's avatar, or null when there is only one host. */
export function hostTag(h: Hosts, mate: Pick<MateView, 'host'>): HostTag | null {
  if (!multiHost(h)) return null
  const id = mate.host ?? ''
  const name = hostName(h, id)
  const online = !id || (h.peers.find((p) => p.id === id)?.online ?? false)
  return { id, letter: tagLetter(name), name, online }
}

/** `14:02` today, `Dec 6 14:02` on another day. */
export function clock(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (new Date(now).toDateString() === d.toDateString()) return time
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

/**
 * A mate whose host is offline: `linux-box offline since 14:02`. Null for
 * any other mate. "Since" is when the hub last heard the peer, else when
 * the mate turned unreachable.
 */
export function offlineLine(h: Hosts, mate: Pick<MateView, 'host' | 'status' | 'status_since'>, now = Date.now()): string | null {
  if (mate.status !== 'unreachable') return null
  const peer = mate.host ? h.peers.find((p) => p.id === mate.host) : undefined
  const name = peer?.name ?? mate.host ?? t('Its host')
  const since = peer?.last_seen_at ?? mate.status_since
  return since ? t('{host} offline since {time}', { host: name, time: clock(since, now) }) : t('{host} is offline', { host: name })
}

/** Mates running out of the maximum, 0 to 1, for the load bar. */
export function loadShare(v: Pick<HostView, 'mates' | 'max_mates'> | undefined): number {
  if (!v || v.max_mates <= 0) return 0
  return Math.max(0, Math.min(1, v.mates / v.max_mates))
}

export const MODES: { id: HostMode; label: string; hint: string }[] = [
  { id: 'always', label: t('Always'), hint: t('a server: takes work at any time') },
  { id: 'when_idle', label: t('When idle'), hint: t('a personal machine: only after 10 idle minutes') },
  { id: 'manual', label: t('Manual'), hint: t('only mates you start on it by name') },
]

export function modeLabel(m: HostMode | undefined): string {
  return MODES.find((x) => x.id === m)?.label ?? '—'
}

/** One machine in the fleet view: the hub first, then each peer. */
export interface FleetHost {
  id: string
  name: string
  online: boolean
  view?: HostView
  peer?: PeerView
  mates: MateView[]
}

/** Mates grouped by the machine they run on (the Hosts panel). */
export function fleet(h: Hosts, mates: MateView[]): FleetHost[] {
  const of = (id: string) => mates.filter((m) => (m.host ?? '') === id)
  const out: FleetHost[] = [{ id: '', name: hereName(h), online: true, view: h.here ?? undefined, mates: of('') }]
  for (const p of h.peers) out.push({ id: p.id, name: p.name, online: p.online, view: p.status, peer: p, mates: of(p.id) })
  // A mate whose host the hub no longer knows still shows somewhere.
  const known = new Set(out.map((f) => f.id))
  for (const id of new Set(mates.map((m) => m.host ?? '').filter((id) => !known.has(id))))
    out.push({ id, name: id, online: false, mates: of(id) })
  return out
}

/**
 * The host an `@word` or `/host word` names: a peer by id or by name (any
 * case), or `''` for `here` / `local` / the hub's own name. Undefined when
 * it names no host.
 */
export function hostByRef(h: Hosts, ref: string): string | undefined {
  const r = ref.trim().toLowerCase()
  if (!r) return undefined
  if (r === 'here' || r === 'local' || r === (h.here?.name ?? '').toLowerCase()) return ''
  return h.peers.find((p) => p.id === r || p.name.toLowerCase() === r)?.id
}

/** A line of the hosts audit in words. */
export function auditLine(h: Hosts, e: HostAuditEntry): string {
  const host = e.host === 'local' ? hostName(h, '') : (h.peers.find((p) => p.id === e.host)?.name ?? e.host)
  switch (e.kind) {
    case 'host_added':
      return t('Added {host}', { host })
    case 'host_renamed':
      return t('Renamed {id} to {host}', { id: e.host, host: e.detail ?? host })
    case 'host_settings':
      return t('Set {host}: {settings}', { host, settings: e.detail ?? '' })
    case 'host_removed':
      return t('Removed {host}', { host: e.detail || host })
    case 'host_mate_start':
      return t('Started {mate} on {host}', { mate: e.detail || (e.mate_id ?? ''), host })
    case 'host_mate_move':
      return t('Moved {mate} to {host}', { mate: e.detail || (e.mate_id ?? ''), host })
    default:
      return `${e.kind} ${host}`
  }
}

export interface MoveTarget {
  /** Peer id, or `''` for the hub (`local`). */
  id: string
  name: string
  online: boolean
}

/** Other hosts a mate can be moved to (excluding its current host). */
export function moveTargets(h: Hosts, mate: Pick<MateView, 'host'>): MoveTarget[] {
  if (!multiHost(h)) return []
  const current = mate.host ?? ''
  const all: MoveTarget[] = [
    { id: '', name: hostName(h, ''), online: true },
    ...h.peers.map((p) => ({ id: p.id, name: p.name, online: p.online })),
  ]
  return all.filter((x) => x.id !== current)
}

/** Moves a mate to another host (`''` or `'local'` means the hub). */
export function moveMate(bridge: Shell, mateId: string, hostId: string): Promise<MateView> {
  return bridge.api<MateView>('POST', `/v1/mates/${encodeURIComponent(mateId)}/move`, {
    host: hostId || 'local',
  })
}

interface Shared {
  hosts: Hosts
  subs: Set<(h: Hosts) => void>
  off: (() => void) | null
}
const shared = new WeakMap<Shell, Shared>()

function sharedOf(bridge: Shell): Shared {
  let s = shared.get(bridge)
  if (!s) shared.set(bridge, (s = { hosts: NONE, subs: new Set(), off: null }))
  return s
}

/** Reads the peers and this host again, for every window part that shows them. */
export async function reloadHosts(bridge: Shell): Promise<void> {
  const st = sharedOf(bridge)
  const [peers, here] = await Promise.all([
    // A ttyld without federation answers 404: one host.
    bridge.api<PeerView[]>('GET', '/v1/hosts').catch(() => st.hosts.peers),
    bridge.api<HostView>('GET', '/v1/host').catch(() => st.hosts.here),
  ])
  publish(st, { peers: Array.isArray(peers) ? peers : [], here })
}

function publish(st: Shared, hosts: Hosts) {
  st.hosts = hosts
  for (const f of st.subs) f(hosts)
}

/**
 * The hub's peers and this host, kept current: loaded once per bridge
 * however many avatars ask, again when ttyld comes back, and on each
 * `hosts` event.
 */
export function useHosts(bridge: Shell): Hosts {
  const st = sharedOf(bridge)
  const [hosts, setHosts] = useState<Hosts>(st.hosts)
  useEffect(() => {
    if (!st.off) {
      void reloadHosts(bridge)
      const offEvent = bridge.onEvent((ev) => {
        if (ev.type === 'hosts') publish(st, { ...st.hosts, peers: ev.hosts })
      })
      const offConn = bridge.onConnection((up) => void (up && reloadHosts(bridge)))
      st.off = () => (offEvent(), offConn())
    }
    st.subs.add(setHosts)
    setHosts(st.hosts)
    return () => {
      st.subs.delete(setHosts)
      if (!st.subs.size) {
        st.off?.()
        st.off = null
      }
    }
  }, [bridge, st])
  return hosts
}
