// The input bar: one text field for every clippy. Shows who a message goes
// to as chips before it is sent (docs/DESIGN.md, "Input bar").

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useHitRegions } from '../lib/hit.ts'
import { Glyph } from '../lib/glyphs.tsx'
import { route, toRequest, type Target } from '../lib/routing.ts'
import { label, type DaemonState } from '../lib/store.ts'
import type { ClippyView, SendResult } from '../lib/types.ts'

interface Props {
  bridge: Bridge
  state: DaemonState
  target: Target[]
  setTarget(t: Target[]): void
}

interface Option {
  key: string
  insert: string
  render: React.ReactNode
  hint?: string
}

function Chip({ t, open }: { t: Target; open: ClippyView[] }) {
  if (t.kind === 'all') return <span className="chip new">all</span>
  if (t.kind === 'new') return <span className="chip new">new: {t.name}</span>
  const c = open.find((x) => x.id === t.id)
  if (!c) return <span className="chip closed">closed</span>
  return (
    <span className="chip">
      <Glyph slot={c.slot} size={16} />
      <span className="mono">#{c.number}</span>
      {c.name}
      {c.status === 'ask' && <span className="askdot" title="Waiting on an approval; your message queues behind it" />}
    </span>
  )
}

export function Bar({ bridge, state, target, setTarget }: Props) {
  const [text, setText] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const open = state.clippys
  useHitRegions(bridge, root, '.bar, .popover, .bar-error')

  const r = useMemo(() => route(text, open, target), [text, open, target])
  const closedSticky = target.some((t) => t.kind === 'clippy' && !open.some((c) => c.id === t.id))

  // Mention autocomplete: an @word being typed in the leading mention run.
  const mention = /^(?:\s*@[\w-]+\s+)*\s*@([\w-]*)$/.exec(text)
  const options: Option[] = useMemo(() => {
    if (!mention) return []
    const q = mention[1]!.toLowerCase()
    const out: Option[] = open
      .filter((c) => !q || c.name?.startsWith(q) || String(c.number).startsWith(q))
      .map((c) => ({
        key: c.id,
        insert: c.name ?? String(c.number),
        render: (
          <>
            <Glyph slot={c.slot} size={16} />
            <span className="mono">#{c.number}</span> {c.name ?? <span className="dim">unnamed</span>}
          </>
        ),
        hint: c.status,
      }))
    if ('all'.startsWith(q) && open.length) out.push({ key: 'all', insert: 'all', render: <>all</>, hint: `${open.length} clippys` })
    if (q && /^[a-z][a-z0-9-]*$/.test(q) && !open.some((c) => c.name === q) && q !== 'all')
      out.push({ key: 'new', insert: q, render: <>new clippy named <b>{q}</b></> })
    return out
  }, [mention?.[1], open])

  useEffect(() => setActive(0), [options.length])

  useEffect(() => {
    const t = input.current
    if (!t) return
    t.style.height = 'auto'
    t.style.height = `${Math.min(t.scrollHeight, 132)}px`
  }, [text])

  function pick(o: Option) {
    setText(text.replace(/@[\w-]*$/, `@${o.insert} `))
    input.current?.focus()
  }

  function targetNumber(n: number) {
    const c = open.find((x) => x.number === n)
    if (!c) return
    setTarget([{ kind: 'clippy', id: c.id }])
    bridge.openBox(c.id, { focus: false })
  }

  async function send() {
    if (busy || !r.text.trim() || closedSticky) return
    setBusy(true)
    setError(null)
    try {
      const req = toRequest(r)
      const res = await bridge.api<SendResult>('POST', '/v1/messages', req)
      const names = res.deliveries.map((d) => {
        const c = open.find((x) => x.id === d.clippy_id)
        return c ? label(c) : req.new_name ? `new: ${req.new_name}` : 'new clippy'
      })
      setSent(`→ ${names.join(', ')}`)
      setTimeout(() => setSent(null), 1500)
      setText('')
      if (res.group) {
        bridge.showHuddle()
      } else if (res.deliveries[0]) {
        const id = res.deliveries[0].clippy_id
        bridge.openBox(id, { focus: false })
        if (res.created.length) setTarget([{ kind: 'clippy', id }])
      }
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  function onKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (options.length) {
      if (e.key === 'ArrowDown') return (e.preventDefault(), setActive((a) => (a + 1) % options.length))
      if (e.key === 'ArrowUp') return (e.preventDefault(), setActive((a) => (a - 1 + options.length) % options.length))
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        return pick(options[active]!)
      }
    }
    if (e.metaKey && /^[0-9]$/.test(e.key)) {
      e.preventDefault()
      if (e.key === '0') setTarget(open.length ? [{ kind: 'all' }] : [])
      else targetNumber(Number(e.key))
      return
    }
    if (e.metaKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      return setTarget([])
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey) {
      e.preventDefault()
      return void send()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (text) setText('')
      else if (target.length) setTarget([])
      else bridge.hideBar()
      return
    }
    if (e.key === 'Backspace' && !text && target.length) {
      e.preventDefault()
      setTarget(target.slice(0, -1))
    }
  }

  const chips = r.targets.length ? r.targets : [{ kind: 'new', name: '' } as const]
  const placeholder =
    r.targets.length === 1 && r.targets[0]!.kind === 'clippy'
      ? `Message ${label(open.find((c) => c.id === (r.targets[0] as { id: string }).id)!)}…`
      : r.targets.some((t) => t.kind === 'all')
        ? 'Message every clippy…'
        : 'Ask a new clippy anything…  (@ to pick one)'

  return (
    <div className="bar-wrap" ref={root}>
      {error && (
        <div className="bar-error glass">
          {error}
          {/close one first/.test(error) && <CloseSuggestions bridge={bridge} open={open} onClosed={() => setError(null)} />}
        </div>
      )}
      {options.length > 0 && (
        <div className="popover glass" role="listbox">
          {options.map((o, i) => (
            <div
              key={o.key}
              className={`row${i === active ? ' active' : ''}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault()
                pick(o)
              }}
            >
              {o.render}
              {o.hint && <span className="dim">{o.hint}</span>}
            </div>
          ))}
        </div>
      )}
      <div className="bar glass">
        <div className="chips">
          {chips.map((t, i) =>
            t.kind === 'new' && !t.name ? (
              <span key="new" className="chip new">new</span>
            ) : (
              <Chip key={i} t={t} open={open} />
            ),
          )}
          {closedSticky && <span className="chip closed">closed</span>}
        </div>
        {sent ? (
          <div className="sent-flash" style={{ flex: 1 }}>{sent}</div>
        ) : (
          <textarea
            ref={input}
            rows={1}
            autoFocus
            value={text}
            placeholder={placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            spellCheck
            aria-label="Message"
          />
        )}
        <button className="mic" title="Voice comes in the next milestone" aria-label="Microphone" disabled>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
        </button>
      </div>
      {!state.connected && <div className="dim" style={{ fontSize: 12, paddingTop: 4 }}>Can't reach clippyd. Is it running?</div>}
    </div>
  )
}

/** When the dock is full, offer the clippys that have waited longest. */
function CloseSuggestions({ bridge, open, onClosed }: { bridge: Bridge; open: ClippyView[]; onClosed(): void }) {
  const idle = open
    .filter((c) => c.status === 'waiting')
    .sort((a, b) => a.status_since - b.status_since)
    .slice(0, 3)
  if (!idle.length) return null
  return (
    <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
      {idle.map((c) => (
        <button
          key={c.id}
          className="chip answer"
          title="Close this clippy (it saves its memory first)"
          onClick={async () => {
            await bridge.api('DELETE', `/v1/clippys/${c.id}`).catch(() => {})
            onClosed()
          }}
        >
          <Glyph slot={c.slot} size={16} /> close {label(c)}
        </button>
      ))}
    </div>
  )
}
