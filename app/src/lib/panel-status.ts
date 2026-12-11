// The status at the right of a panel's header (design canvas, Cards, Seamless
// and Parts): one coloured phrase. A working mate says what it does now
// (lib/activity.ts): the tool it runs and whether that works ("cargo test ·
// 6m · idle"), a silent model ("Waiting on model · 14s"), a reply already in
// ("Finishing up"), else a word ("Researching · 14s"). An ask says what it
// asks in amber, a finished turn says when it ended, and a mate whose
// session went to sleep is idle, which dims its whole panel. A sleeping mate
// whose message waits for room to wake reads ttyld's reason.

import { liveness, type Activity } from './activity.ts'
import { t } from './i18n/index.ts'
import { title } from './steps.ts'
import type { ApprovalView, MateView, TurnView } from './types.ts'

export type PanelStatus =
  | { tone: 'working'; text: string; time: string; detail?: string }
  | { tone: 'stalled' | 'ask' | 'error' | 'done' | 'idle'; text: string }

const DOING: Record<Activity, () => string> = {
  thinking: () => t('Thinking'),
  researching: () => t('Researching'),
  analyzing: () => t('Analyzing'),
  writing: () => t('Writing'),
}

const two = (n: number) => String(n).padStart(2, '0')
const clock = (ms: number) => {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** "12s", "4m", "2h 5m". */
export function since(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

/** What a pending ask asks, in a few words: "Asks to run git push". Written by ttyl from the tool, never from model text, except the command's first words. */
export function askSummary(a: Pick<ApprovalView, 'tool_name' | 'input_preview'>): string {
  const tool = a.tool_name.toLowerCase()
  if (tool === 'bash') {
    const words = a.input_preview.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(' ')
    return words ? t('Asks to run {command}', { command: words }) : t('Asks to run a command')
  }
  if (['write', 'edit', 'multiedit', 'notebookedit'].includes(tool)) {
    const file = a.input_preview.trim().split(/\s/)[0]?.split(/[\\/]/).pop()
    return file ? t('Asks to edit {file}', { file }) : t('Asks to edit a file')
  }
  if (tool === 'webfetch' || tool === 'websearch') return t('Asks to go online')
  if (tool.startsWith('mcp__')) {
    const server = tool.split('__')[1] ?? ''
    return t('Asks to use {tool}', { tool: server.charAt(0).toUpperCase() + server.slice(1) })
  }
  return t('Asks to use {tool}', { tool: a.tool_name })
}

/** Waiting with nothing finished to show, or its session asleep: the panel steps back. */
export const isIdle = (m: MateView, turn: TurnView | undefined): boolean => m.status === 'waiting' && (!!m.asleep || !turn?.ended_at)

/** A running mate's phrase. */
function working(m: MateView, turn: TurnView | undefined, now: number): PanelStatus {
  const l = liveness(m, turn, now)
  switch (l.kind) {
    case 'tool': {
      const text = title({ kind: 'tool', text: l.line, at: l.since })
      const time = since(now - l.since)
      return l.procs ? { tone: 'working', text, time, detail: l.procs === 'working' ? t('working') : t('idle') } : { tone: 'working', text, time }
    }
    case 'model':
      return { tone: 'working', text: t('Waiting on model'), time: since(now - l.since) }
    case 'finishing':
      return { tone: 'done', text: t('Finishing up') }
    case 'doing':
      return { tone: 'working', text: DOING[l.activity](), time: since(now - m.status_since) }
  }
}

export function panelStatus(m: MateView, approval: ApprovalView | undefined, turn: TurnView | undefined, now: number): PanelStatus {
  switch (m.status) {
    case 'running':
      // Asleep with a message that waits for room to wake (memory, or the
      // running cap): ttyld's note says why.
      if (m.asleep && m.status_note) return { tone: 'idle', text: m.status_note }
      return working(m, turn, now)
    case 'stalled':
      return { tone: 'stalled', text: t('Stalled · {time}', { time: since(now - m.status_since) }) }
    case 'ask':
      return { tone: 'ask', text: approval ? askSummary(approval) : t('Needs you') }
    case 'error':
      return { tone: 'error', text: m.status_note || t('Hit a problem') }
    case 'waiting':
      if (isIdle(m, turn) || !turn?.ended_at) return { tone: 'idle', text: t('Idle · {time}', { time: clock(m.status_since) }) }
      return { tone: 'done', text: t('Done · {time}', { time: clock(turn.ended_at) }) }
    case 'unreachable':
      return { tone: 'idle', text: m.status_note || t('offline') }
  }
}
