// Each box ends with a quiet line that asks its mate a follow-up, and the
// model picker sits in the box's bottom-right corner. The workspace's bar
// is Mod+K (views/Bar.tsx), floating over the boxes when it is up.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'
import { label } from '../lib/store.ts'
import { hint, keyIndex, keyLabel, matches } from '../lib/keys.ts'
import { step, type Recall } from '../lib/history.ts'
import { TYPE_EVENT, type TypeDetail } from '../lib/typing.ts'
import { loadAgents, useAgents } from '../lib/agents.ts'
import { ModelPick } from '../components/ModelPick.tsx'
import { t } from '../lib/i18n/index.ts'
import './inline.css'

/** A message from a box to its own mate, as a click on a suggested answer or Retry sends it. */
export const sendToMate = (bridge: Pick<Bridge, 'api'>, id: string, text: string) =>
  bridge.api('POST', '/v1/messages', { targets: { ids: [id] }, text, via: 'box' })

export const stopMate = (bridge: Pick<Bridge, 'api'>, id: string) => bridge.api('POST', `/v1/mates/${id}/stop`)

/**
 * The line at the end of a box: a follow-up for its mate. While it runs the
 * turn's working row already says so and has Stop (views/Reading.tsx), so
 * the line steps aside; a stalled mate, which has no working row, gets the
 * dot and Stop here. Esc in the box stops it too (views/Box.tsx).
 */
export function InlineComposer({ bridge, mate, working, history = [] }: { bridge: Bridge; mate: MateView; working: boolean; history?: string[] }) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  // ↑ and ↓ walk your earlier prompts to this mate, newest first; back past
  // the newest is the draft you had (lib/history.ts).
  const [recall, setRecall] = useState<Recall | null>(null)
  const draft = useRef('')
  // Type-to-focus (#684): the window hands a stray key here with its character (lib/typing.ts).
  const toEnd = useRef(false)
  useEffect(() => {
    const onType = (e: Event) => {
      const d = (e as CustomEvent<TypeDetail>).detail
      if (d?.id !== mate.id) return
      toEnd.current = true
      setText((x) => x + d.text)
    }
    window.addEventListener(TYPE_EVENT, onType)
    return () => window.removeEventListener(TYPE_EVENT, onType)
  }, [mate.id])

  // The field grows with what you type.
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    if (toEnd.current) {
      toEnd.current = false
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }
  }, [text, working])
  useEffect(() => setError(null), [text])

  // One working row per box, as the frames have it: the turn's.
  if (working && mate.status === 'running') return null
  if (working) {
    return (
      <div className="inline-composer working" data-composer={mate.id}>
        <span className="inline-dot" aria-hidden />
        {t('Working')}
        <button type="button" className="inline-stop" onClick={() => void stopMate(bridge, mate.id).catch((e) => setError(String((e as Error).message ?? e)))}>
          {t('Stop')} <span className="dim">· esc</span>
        </button>
        {error && <span className="inline-error" role="alert">{error}</span>}
      </div>
    )
  }

  const name = mate.name ?? label(mate)
  const send = () => {
    const body = text.trim()
    if (!body) return
    setText('')
    setRecall(null)
    draft.current = ''
    sendToMate(bridge, mate.id, body).catch((e) => (setText(body), setError(String((e as Error).message ?? e))))
  }

  return (
    <div className="inline-composer" data-composer={mate.id}>
      <textarea
        ref={field}
        rows={1}
        value={text}
        placeholder={t('Ask {name} a follow-up', { name })}
        aria-label={t('Ask {name} a follow-up', { name })}
        spellCheck
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // A key inside an IME composition (Japanese, Chinese, …) belongs to it: Enter picks the word, it doesn't send.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          // @ on an empty line re-aims it: the workspace bar takes it with its @ menu (views/Bar.tsx, `ttyl:aim`).
          if (e.key === '@' && !text) return (e.preventDefault(), void window.dispatchEvent(new CustomEvent('ttyl:aim', { detail: '@' })))
          if (matches(e, 'newline')) return
          if (matches(e, 'send')) return (e.preventDefault(), send())
          // ↑ on the first line, ↓ on the last: the previous or the next prompt.
          const back = keyIndex(e, 'history')
          const el = e.currentTarget
          const edge = back === 0 ? !el.value.slice(0, el.selectionStart).includes('\n') : !el.value.slice(el.selectionEnd).includes('\n')
          if (back >= 0 && edge) {
            const next = step(history, recall, back === 0)
            if (!next) return
            e.preventDefault()
            if (!recall) draft.current = text
            const to = next.index < 0 ? draft.current : next.text
            setText(to)
            setRecall(next.index < 0 ? null : next)
            // Only a change re-renders the line; a flag left up would take the caret later.
            toEnd.current = to !== text
          }
        }}
      />
      {text && (
        <p className="inline-keys">
          <span className="key-chip">{hint('send')}</span> {t('send')} <span className="key-chip">{hint('newline')}</span> {t('new line')} <span className="key-chip">@</span> {t('re-aim')}{' '}
          <span className="key-chip">{keyLabel('Mod+K')}</span> {t('workspace')}
        </p>
      )}
      {error && <span className="inline-error" role="alert">{error}</span>}
    </div>
  )
}

/** The box's bottom-right corner in Inline: its mate's model, effort and mode. */
export function ModelCorner({ bridge, mate, returnFocus }: { bridge: Bridge; mate: MateView; returnFocus(): void }) {
  const agents = useAgents()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (open) void loadAgents(bridge)
  }, [open, bridge])
  const patch = (body: object) => void bridge.api('PATCH', `/v1/mates/${mate.id}`, body).catch(() => {})
  return (
    <span className="model-corner">
      <ModelPick
        agents={agents}
        current={mate.model ?? null}
        forNew={false}
        mate={mate}
        onOpenChange={setOpen}
        onPick={(model) => patch({ model: model ?? '' })}
        onSettings={patch}
        returnFocus={returnFocus}
      />
    </span>
  )
}
