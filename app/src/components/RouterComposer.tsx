// The router's input (#767): the same quiet line as a mate's box, with the
// same model picker in its corner. The model is the router's own pick
// (`GET/PATCH /v1/router`, Settings › Router): Auto, or an agent and model.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { RouterPick, RouterView } from '../lib/types.ts'
import { agentOf, loadAgents, routerAgents, useAgents } from '../lib/agents.ts'
import { hint, keyIndex, matches } from '../lib/keys.ts'
import { step, type Recall } from '../lib/history.ts'
import { t } from '../lib/i18n/index.ts'
import { ModelPick } from './ModelPick.tsx'
import { useSlashMenu } from './SlashMenu.tsx'
import '../views/inline.css'

/** A pick as a mate's `model` names it: `haiku`, `codex/gpt-5.5`; null is Auto. */
export const pickModel = (p: RouterPick | null | undefined): string | null => {
  if (!p) return null
  if (p.agent === 'claude') return p.model ?? null
  return p.model ? `${p.agent}/${p.model}` : p.agent
}

/** The model a pick of `model` saves: null (Auto) clears the router's pick. */
export const modelPick = (model: string | null): RouterPick | null => {
  if (!model) return null
  const a = agentOf(model)
  return { agent: a.id, model: a.model }
}

/** The router's model in the box's corner: what the owner picked, else Auto's. */
function RouterModel({ bridge, returnFocus }: { bridge: Bridge; returnFocus(): void }) {
  const agents = useAgents()
  const [view, setView] = useState<RouterView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    void loadAgents(bridge)
    bridge.api<RouterView>('GET', '/v1/router').then(setView, (e) => setError(String((e as Error).message ?? e)))
  }, [bridge])
  useEffect(() => {
    if (open) void loadAgents(bridge)
  }, [open, bridge])
  const save = (pick: RouterPick | null) => {
    setError(null)
    bridge.api<RouterView>('PATCH', '/v1/router', { pick }).then(setView, (e) => setError(String((e as Error).message ?? e)))
  }
  return (
    <span className="model-corner router-model" title={error ?? undefined}>
      <ModelPick defaultName={t('Fast model · Auto')} agents={routerAgents(agents)} current={pickModel(view?.pick)} forNew={false} mate={null} onOpenChange={setOpen} onPick={(m) => save(modelPick(m))} onSettings={() => {}} returnFocus={returnFocus} />
      {error && <span className="inline-error" role="alert">{error}</span>}
    </span>
  )
}

export type RouterComposerHandle = { focus(): void }

export const RouterComposer = forwardRef<RouterComposerHandle, { bridge: Bridge; busy: boolean; history?: string[]; onSay(text: string): Promise<boolean> }>(function RouterComposer({ bridge, busy, history = [], onSay }, ref) {
  const [text, setText] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const [recall, setRecall] = useState<Recall | null>(null)
  const draft = useRef('')
  const [error, setError] = useState<string | null>(null)
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }))
  // `/` opens the same command menu as the bar (#780); the router has no mate to act on, so /model sets its own pick.
  const slash = useSlashMenu(
    text,
    setText,
    {
      bridge,
      targets: [],
      send: async () => {},
      chooseModel: (model) => bridge.api('PATCH', '/v1/router', { pick: modelPick(model) }).then(() => {}),
    },
    setError,
    () => field.current?.focus(),
  )
  useEffect(() => setError(null), [text])
  // The line grows with what you type.
  useEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])
  const send = async () => {
    const said = text.trim()
    if (!said || busy) return
    if (said.startsWith('/') && (await slash.run(said))) return
    setText('')
    setRecall(null)
    // A failed call gives the words back, so nothing typed is lost.
    if (!(await onSay(said))) setText((d) => d || said)
  }
  return (
    <form
      className="router-compose"
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
    >
      <div className="slash-anchor">{slash.menu}</div>
      <div className="inline-line">
        <textarea
          ref={field}
          value={text}
          rows={1}
          placeholder={t('Ask the router')}
          aria-label={t('Ask the router')}
          spellCheck
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (slash.onKeyDown(e)) return
            if (matches(e, 'newline')) return
            if (matches(e, 'send')) return (e.preventDefault(), void send())
            // ↑ on the first line, ↓ on the last: the previous or the next thing you said.
            const back = keyIndex(e, 'history')
            const el = e.currentTarget
            const edge = back === 0 ? !el.value.slice(0, el.selectionStart).includes('\n') : !el.value.slice(el.selectionEnd).includes('\n')
            if (back >= 0 && edge) {
              const next = step(history, recall, back === 0)
              if (!next) return
              e.preventDefault()
              if (!recall) draft.current = text
              setText(next.index < 0 ? draft.current : next.text)
              setRecall(next.index < 0 ? null : next)
            }
          }}
        />
      </div>
      {error && <span className="inline-error" role="alert">{error}</span>}
      {slash.note && <span className="dim inline-note">{slash.note}</span>}
      <div className="router-foot">
        {text ? (
          <p className="inline-keys">
            <span className="key-chip">{hint('send')}</span> {t('send')} <span className="key-chip">{hint('newline')}</span> {t('new line')}
          </p>
        ) : (
          <span />
        )}
        {busy && <i className="router-spin" role="status" aria-label={t('Working')} />}
        <RouterModel bridge={bridge} returnFocus={() => field.current?.focus()} />
      </div>
    </form>
  )
})
