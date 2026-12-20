// The router's input (#767): the same quiet line as a mate's box, with the
// same model picker in its corner. The model is the router's own pick
// (`GET/PATCH /v1/router`, Settings › Router): Auto, or an agent and model.

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { RouterPick, RouterView } from '../lib/types.ts'
import { agentOf, loadAgents, routerAgents, useAgents } from '../lib/agents.ts'
import { hint, keyIndex, matches } from '../lib/keys.ts'
import { TYPE_EVENT, type TypeDetail } from '../lib/typing.ts'
import { useAttach } from '../lib/useAttach.tsx'
import type { Pending } from '../lib/attach.ts'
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

/** What was left in each workspace's line, so a remount (another workspace and back) keeps text and files, as a mate's line does. */
const drafts = new Map<number, { text: string; attached: Pending[] }>()
/** For tests: the next line starts empty. */
export const forgetRouterDrafts = () => drafts.clear()

type Props = { bridge: Bridge; workspace?: number; busy: boolean; history?: string[]; onSay(text: string, attachments?: { path: string }[]): Promise<boolean> }

export const RouterComposer = forwardRef<RouterComposerHandle, Props>(function RouterComposer({ bridge, workspace = 1, busy, history = [], onSay }, ref) {
  const [text, setText] = useState(() => drafts.get(workspace)?.text ?? '')
  const field = useRef<HTMLTextAreaElement>(null)
  const [recall, setRecall] = useState<Recall | null>(null)
  const draft = useRef('')
  const [error, setError] = useState<string | null>(null)
  // Whether the panel has the keyboard: a snapshot, or a drop with no known place, goes to the focused panel.
  const [within, setWithin] = useState(false)
  const attach = useAttach({ bridge, initial: drafts.get(workspace)?.attached ?? [], panel: '.router-panel', focused: within, focus: () => field.current?.focus(), onError: setError })
  const { attached, setAttached } = attach
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }))
  useEffect(() => {
    if (text || attached.length) drafts.set(workspace, { text, attached })
    else drafts.delete(workspace)
  }, [workspace, text, attached])
  // Type-to-focus (#684): a stray key pressed inside the panel lands here, character and all.
  const toEnd = useRef(false)
  useEffect(() => {
    const onType = (e: Event) => {
      const d = (e as CustomEvent<TypeDetail>).detail
      if (d?.id !== 'router') return
      toEnd.current = true
      setText((x) => x + d.text)
    }
    window.addEventListener(TYPE_EVENT, onType)
    return () => window.removeEventListener(TYPE_EVENT, onType)
  }, [])
  // `/` opens the same command menu as the bar (#780); the router has no mate to act on, so the
  // commands that need one are left out, and /model sets its own pick.
  const slash = useSlashMenu(
    text,
    setText,
    {
      bridge,
      targets: [],
      mateless: true,
      send: async () => {},
      chooseModel: (model) => bridge.api('PATCH', '/v1/router', { pick: modelPick(model) }).then(() => {}),
    },
    setError,
    () => field.current?.focus(),
  )
  useEffect(() => setError(null), [text])
  // The line grows with what you type.
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
    if (toEnd.current) {
      toEnd.current = false
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }
  }, [text])
  const send = async () => {
    const said = text.trim()
    if ((!said && !attached.length && !attach.busy()) || busy) return
    if (said.startsWith('/') && !attached.length && (await slash.run(said))) return
    // A paste still saving goes with the message once it is saved.
    const files = await attach.settle()
    if (!said && !files.length) return
    setText('')
    setAttached([])
    setRecall(null)
    // A failed call gives the words and the files back, so nothing typed is lost.
    if (!(await onSay(said, files.map((a) => ({ path: a.path }))))) (setText((d) => d || said), setAttached((a) => (a.length ? a : files)))
  }
  return (
    <form
      {...attach.rootProps}
      className={`router-compose${attach.dropOver ? ' drop-over' : ''}`}
      data-composer="router"
      onFocus={() => setWithin(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setWithin(false)}
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
    >
      {attach.chips}
      <div className="slash-anchor">{slash.menu}</div>
      <div className="inline-line">
        <textarea
          ref={field}
          value={text}
          rows={1}
          placeholder={t('Ask the Captain')}
          aria-label={t('Ask the Captain')}
          spellCheck
          onChange={(e) => setText(e.target.value)}
          onPaste={attach.onPaste}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (slash.onKeyDown(e)) return
            // @ on an empty line re-aims it: the workspace bar takes it with its @ menu (views/Bar.tsx, `ttyl:aim`).
            if (e.key === '@' && !text) return (e.preventDefault(), void window.dispatchEvent(new CustomEvent('ttyl:aim', { detail: '@' })))
            if (matches(e, 'attach-files')) return (e.preventDefault(), void attach.pick())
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
              const to = next.index < 0 ? draft.current : next.text
              setText(to)
              setRecall(next.index < 0 ? null : next)
              toEnd.current = to !== text
            }
          }}
        />
        {attach.plus}
      </div>
      {error && <span className="inline-error" role="alert">{error}</span>}
      {slash.note && <span className="dim inline-note">{slash.note}</span>}
      <div className="router-foot">
        {text ? (
          <p className="inline-keys">
            <span className="key-chip">{hint('send')}</span> {t('send')} <span className="key-chip">{hint('newline')}</span> {t('new line')} <span className="key-chip">@</span> {t('re-aim')}
          </p>
        ) : (
          <span />
        )}
        {busy && <i className="router-spin" role="status" aria-label={t('Working')} />}
        <RouterModel bridge={bridge} returnFocus={() => field.current?.focus()} />
      </div>
      {attach.input}
    </form>
  )
})
