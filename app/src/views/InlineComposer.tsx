// Each panel ends with a quiet line that asks its mate a follow-up, and the
// model picker sits in the panel's bottom-right corner. The Captain's panel
// is a panel like a mate's: the same line and corner, aimed at the Captain.
// The workspace's bar is Mod+K (views/Bar.tsx), floating over the panels.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView, RouterPick, RouterView } from '../lib/types.ts'
import { label } from '../lib/store.ts'
import { hint, keyIndex, keyLabel, matches } from '../lib/keys.ts'
import { step, type Recall } from '../lib/history.ts'
import { TYPE_EVENT, type TypeDetail } from '../lib/typing.ts'
import { agentOf, agentView, loadAgents, modelHoldIn, routerAgentNotice, routerAgents, useAgents } from '../lib/agents.ts'
import { ModelPick } from '../components/ModelPick.tsx'
import { focusLine, knobFill, STEER_EVENT, SteerKnob, SteerWheel, useKnobState } from '../components/SteerWheel.tsx'
import { OPEN_BOUNDS, patchOf, type Bounds, type Settings } from '../lib/steer.ts'
import { useSlashMenu } from '../components/SlashMenu.tsx'
import type { DaemonState } from '../lib/store.ts'
import { useAttach } from '../lib/useAttach.tsx'
import { addNote, compose, type Note } from '../lib/drafts.ts'
import { claimQuotes } from '../lib/quote-claims.ts'
import { addAll, type Pending } from '../lib/attach.ts'
import { t } from '../lib/i18n/index.ts'
import { EDIT_EVENT, type EditDetail } from '../lib/queue.ts'
import { micCancel, micDown, micUp, usePanelVoice } from '../lib/panelVoice.ts'
import { SEND_WINDOW_MS } from '../lib/voice.ts'
import { VoiceOrb } from '../components/VoiceOrb.tsx'
import { CaptainArtifacts, CaptainUrls, addArtifacts, useCaptainReferences } from '../components/CaptainReferences.tsx'
import { sentArtifacts, type CaptainArtifact, type RouterChatLine } from '../lib/routerChat.ts'
import './inline.css'

/** A message from a box to its own mate, as a click on a suggested answer or Retry sends it. */
export const sendToMate = (bridge: Pick<Bridge, 'api'>, id: string, text: string, attachments: { path: string }[] = []) =>
  bridge.api('POST', '/v1/messages', { targets: { ids: [id] }, text, via: 'box', ...(attachments.length ? { attachments } : {}) })

/** A pick as a mate's `model` names it: `haiku`, `codex/gpt-5.5`; null is Auto. */
export const pickModel = (p: RouterPick | null | undefined): string | null => {
  if (!p) return null
  if (p.agent === 'claude') return p.model ?? null
  // Settings and ttyld keep a model qualified already (`codex/gpt-5.5`); only a bare id gets its agent.
  if (!p.model || p.model === p.agent || p.model.startsWith(`${p.agent}/`)) return p.model ?? p.agent
  return `${p.agent}/${p.model}`
}

/** The model a pick of `model` saves: null (Auto) clears the router's pick. */
export const modelPick = (model: string | null): RouterPick | null => {
  if (!model) return null
  const a = agentOf(model)
  // Qualified, as a mate's `model` names it; ttyld takes the bare id as well but stores this form.
  return { agent: a.id, model: a.model ? model : null }
}

/**
 * Who a panel's line talks to. A mate's box sends to its mate; the
 * Captain's panel says it to the Captain (`say` gives false when the call
 * failed, so the words come back), and its commands are the ones that work
 * without a mate.
 */
export type Captain = {
  workspace: number
  busy: boolean
  mates?: MateView[]
  history?: RouterChatLine[]
  say(text: string, attachments: { path: string }[], artifacts?: CaptainArtifact[]): Promise<boolean>
}
type Aim = { mate: MateView; working: boolean; state?: DaemonState; captain?: never } | { captain: Captain; mate?: never; working?: never; state?: never }

/** The line's id: its mate's, or `router` for the Captain (lib/typing.ts, views/Window.tsx). */
export const CAPTAIN = 'router'

/** What a line's own footer works (the Project home's, H1): send, attach, and whether there is anything to send. */
export type LineFoot = { send(): void; attach(): void; empty: boolean }

type CaptainDraft = { text: string; attached: Pending[]; artifacts: CaptainArtifact[] }
/** The drafts left in each panel's line, so a remount or a switch of panels keeps text and attachments (as the bar's `switchDraft` does). */
const drafts = new Map<string, Omit<CaptainDraft, 'artifacts'> & { notes?: Note[]; artifacts?: CaptainArtifact[] }>()
const RECOVER_CAPTAIN_DRAFT = 'ttyl:recover-captain-draft'
type Recovery = { id: string; failed: CaptainDraft }
const prepend = (failed: string, current: string) => failed && current ? `${failed}\n${current}` : failed || current

/** A failed send can outlive its line. Save it before notifying any line now showing this workspace. */
function recoverCaptainDraft(id: string, failed: CaptainDraft) {
  const current = drafts.get(id)
  drafts.set(id, {
    ...current,
    text: prepend(failed.text, current?.text ?? ''),
    attached: addAll(failed.attached, current?.attached ?? [], Infinity),
    artifacts: addArtifacts(failed.artifacts, current?.artifacts ?? []),
  })
  window.dispatchEvent(new CustomEvent<Recovery>(RECOVER_CAPTAIN_DRAFT, { detail: { id, failed } }))
}

/** Leaves text and files in a mate's draft while its line isn't mounted, ahead of what is there; the line shows them when it mounts. */
export function addToDraft(id: string, text: string, attached: Pending[]) {
  const d = drafts.get(id)
  drafts.set(id, { ...d, text: d?.text.trim() ? `${text}\n${d.text}` : text, attached: addAll(d?.attached ?? [], attached) })
}
/**
 * The last transcript any line took. A line reads it only as it mounts, so a
 * remount doesn't take that one again; past that, each mounted line keeps its
 * own count, and another line with the same aim can't take a transcript from it.
 */
let takenUpTo = 0
/** For tests: the next line starts empty. */
export const forgetDrafts = () => (drafts.clear(), (takenUpTo = 0))

export const stopMate = (bridge: Pick<Bridge, 'api'>, id: string) => bridge.api('POST', `/v1/mates/${id}/stop`)

/**
 * The line pinned to a panel's bottom edge (#696): present while the mate
 * runs too, under the turn's working row (views/Reading.tsx), and it can
 * send to a running mate. A stalled mate, which has no working row, gets
 * the dot and Stop here. Esc in the box stops it too (views/Box.tsx).
 * Attachments (#697) go through lib/attach.ts like the bar's.
 */
export function InlineComposer({ bridge, mate, working = false, captain, history = [], focused = false, state, placeholder: asked, foot }: { bridge: Bridge; history?: string[]; focused?: boolean; /** The line's own words in place of "Ask the Captain" (the Project home's, H4). */ placeholder?: string; /** A footer row of its own, in place of the quiet + and the key hints. */ foot?: (f: LineFoot) => ReactNode } & Aim) {
  const id = mate ? mate.id : `${CAPTAIN}:${captain.workspace}`
  const aim = mate ? mate.id : CAPTAIN
  const [text, setText] = useState(() => drafts.get(id)?.text ?? '')
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(text.length)
  const nextCaret = useRef<number | null>(null)
  const [artifacts, setArtifacts] = useState<CaptainArtifact[]>(() => drafts.get(id)?.artifacts ?? [])
  const references = useCaptainReferences({
    bridge, workspace: captain?.workspace, mates: captain?.mates, text, caret,
    focusAt(next, at) {
      nextCaret.current = at
      setText(next)
      setCaret(at)
      field.current?.focus()
    },
    onArtifact: (a) => setArtifacts((current) => addArtifacts(current, [a])),
  })
  // Files, pastes and drops (lib/useAttach.tsx).
  const attach = useAttach({ bridge, initial: drafts.get(id)?.attached ?? [], panel: mate ? '.box' : '.router-panel', focused, focus: () => field.current?.focus(), onError: setError })
  const { attached, setAttached } = attach
  // ↑ and ↓ walk your earlier prompts to this mate, newest first; back past
  // the newest is the draft you had (lib/history.ts).
  const [recall, setRecall] = useState<Recall | null>(null)
  const draft = useRef<{ text: string; artifacts: CaptainArtifact[] }>({ text: '', artifacts: [] })
  // Type-to-focus (#684): the window hands a stray key here with its character (lib/typing.ts).
  const toEnd = useRef(false)
  useEffect(() => {
    const onType = (e: Event) => {
      const d = (e as CustomEvent<TypeDetail>).detail
      if (d?.id !== aim) return
      toEnd.current = true
      setText((x) => x + d.text)
    }
    window.addEventListener(TYPE_EVENT, onType)
    return () => window.removeEventListener(TYPE_EVENT, onType)
  }, [aim])

  // Quote and Note on text selected in this mate's reply land here, as chips that go with the next message (#787).
  const [notes, setNotes] = useState<Note[]>(() => drafts.get(id)?.notes ?? [])
  useEffect(() => {
    if (!mate) return
    const claim = claimQuotes(aim)
    const off = bridge.onQuote(({ mateId, text: q, note }) => {
      if (mateId !== aim || !claim.mine()) return
      setNotes((l) => addNote(l, { mateId, quote: q, note: note ?? '' }))
      requestAnimationFrame(() => field.current?.focus())
    })
    return () => (off(), claim.release())
  }, [bridge, aim])

  // Edit on a queued row (#750): its words go ahead of what you typed, its files join the line.
  useEffect(() => {
    const onEdit = (e: Event) => {
      const d = (e as CustomEvent<EditDetail>).detail
      if (d?.id !== aim) return
      d.taken = true
      toEnd.current = true
      setText((x) => (x.trim() ? `${d.text}\n${x}` : d.text))
      setAttached((a) => addAll(a, d.attached))
    }
    window.addEventListener(EDIT_EVENT, onEdit)
    return () => window.removeEventListener(EDIT_EVENT, onEdit)
  }, [aim])

  // The draft, text and attachments, stays for this panel while you are elsewhere.
  useLayoutEffect(() => {
    if (text || attached.length || notes.length || artifacts.length) drafts.set(id, { text, attached, notes, artifacts })
    else drafts.delete(id)
  }, [id, text, attached, notes, artifacts])

  useLayoutEffect(() => {
    if (aim !== CAPTAIN) return
    const recover = (event: Event) => {
      const { id: target, failed } = (event as CustomEvent<Recovery>).detail
      if (target !== id) return
      toEnd.current = document.activeElement === field.current
      setText((current) => prepend(failed.text, current))
      // Keep every file from both drafts, even if the combined draft needs trimming before retry.
      setAttached((current) => addAll(failed.attached, current, Infinity))
      setArtifacts((current) => addArtifacts(failed.artifacts, current))
    }
    window.addEventListener(RECOVER_CAPTAIN_DRAFT, recover)
    return () => window.removeEventListener(RECOVER_CAPTAIN_DRAFT, recover)
  }, [aim, id, setAttached])

  // The field grows upward with what you type, to 40% of the panel, then scrolls inside itself.
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    const room = el.closest('.box, .router-panel')?.clientHeight ?? 0
    const cap = room > 0 ? Math.floor(room * 0.4) : Infinity
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`
    el.style.overflowY = el.scrollHeight > cap ? 'auto' : 'hidden'
    if (toEnd.current) {
      toEnd.current = false
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
      setCaret(el.value.length)
    } else if (nextCaret.current != null) {
      el.setSelectionRange(nextCaret.current, nextCaret.current)
      nextCaret.current = null
    }
  }, [text, working])
  useEffect(() => setError(null), [text])

  // `/` opens the same command menu as the bar (#780), acting on this box's mate. The
  // Captain has no mate to act on: the commands that need one are left out, and /model sets its pick.
  const home = mate ? (mate.workspace ?? 1) : captain.workspace
  const slash = useSlashMenu(
    text,
    setText,
    mate
      ? {
          bridge,
          state,
          workspace: home,
          workspaces: [...new Set([1, home, ...(state?.rosters.keys() ?? [])])].sort((a, b) => a - b),
          setWorkspace: (n) => bridge.setWorkspace(n),
          openHosts: () => void bridge.showManage('hosts'),
          targets: [mate.id],
          send: (line) => sendToMate(bridge, mate.id, line).then(() => {}),
          chooseModel: (model) => bridge.api('PATCH', `/v1/mates/${mate.id}`, { model: model ?? '' }).then(() => {}),
        }
      : {
          bridge,
          targets: [],
          mateless: true,
          send: async () => {},
          chooseModel: (model) => bridge.api('PATCH', '/v1/router', { pick: modelPick(model) }).then(() => {}),
        },
    setError,
    () => field.current?.focus(),
  )

  // The mic in the panel's corner (PanelMic): while it listens the line shows the orb and what
  // it hears; the transcript lands here and sends itself after the bar's send window, unless you act.
  const voice = usePanelVoice(bridge)
  const hearing = voice.hearing?.owner === aim ? voice.hearing : null
  const micError = voice.error?.owner === aim ? voice.error.message : null
  const [pending, setPending] = useState<{ n: number; before: string } | null>(null)
  // Set where the line mounts or changes aim: from there on it counts its own.
  const took = useRef({ aim, n: takenUpTo })
  const typed = useRef(text)
  typed.current = text
  useEffect(() => {
    const h = voice.heard
    if (took.current.aim !== aim) took.current = { aim, n: Math.max(took.current.n, takenUpTo) }
    if (!h || h.owner !== aim || h.n <= took.current.n) return
    took.current.n = h.n
    takenUpTo = Math.max(takenUpTo, h.n)
    const before = typed.current
    toEnd.current = true
    setText(before.trim() ? `${before.trimEnd()} ${h.text}` : h.text)
    setPending({ n: h.n, before })
  }, [voice.heard, aim])
  const sendRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => (setPending(null), void sendRef.current()), SEND_WINDOW_MS)
    return () => clearTimeout(timer)
  }, [pending])

  const running = mate?.status === 'running'
  const name = mate ? (mate.name ?? label(mate)) : ''
  const placeholder = asked ?? (!mate ? t('Ask the Captain') : running ? t("Add to {name}'s turn", { name }) : t('Ask {name} a follow-up', { name }))
  const sending = useRef(false)
  const send = async () => {
    const body = text.trim()
    if (!body && !attached.length && !notes.length && !artifacts.length && !attach.busy()) return
    if (captain?.busy || sending.current) return
    if (captain && [...body].length > 4000) {
      setError(t('Captain messages can contain up to 4,000 characters'))
      return
    }
    sending.current = true
    try {
      if (body.startsWith('/') && !attached.length && !artifacts.length && (await slash.run(body))) {
        setRecall(null)
        return
      }
      // A paste still saving goes with the message once it is saved.
      const files = await attach.settle()
      if (!body && !files.length && !notes.length && !artifacts.length) return
      if (captain) {
        if (!field.current) return
        drafts.delete(id)
      }
      setText('')
      setAttached([])
      setNotes([])
      setArtifacts([])
      setCaret(0)
      setRecall(null)
      const paths = files.map((a) => ({ path: a.path }))
      if (captain) {
        const restore = () => recoverCaptainDraft(id, { text, attached: files, artifacts })
        try {
          if (!(await captain.say(body, paths, artifacts))) restore()
        } catch (e) {
          restore()
          setError(String((e as Error).message ?? e))
        }
      } else {
        sendToMate(bridge, aim, compose(body, notes, []), paths).catch((e) => {
          setText((d) => d || body)
          setAttached((a) => a.length ? a : files)
          setNotes(notes)
          setError(String((e as Error).message ?? e))
        })
      }
    } finally {
      sending.current = false
    }
  }
  sendRef.current = send

  return (
    <div
      className={`inline-composer${running ? ' running' : ''}${attach.dropOver ? ' drop-over' : ''}`}
      data-composer={aim}
      // In a browser (the demo), files arrive as HTML drops instead.
      {...attach.rootProps}
    >
      <div className="inline-col">
        {/* A stalled mate has no working row in the conversation: its dot and Stop sit here. */}
        {working && !running && (
          <div className="inline-stalled">
            <span className="inline-dot" aria-hidden />
            {t('Working')}
            <button type="button" className="inline-stop" onClick={() => void stopMate(bridge, aim).catch((e) => setError(String((e as Error).message ?? e)))}>
              {t('Stop')} <span className="dim">· esc</span>
            </button>
          </div>
        )}
        {notes.length > 0 && (
          <div className="inline-chips" aria-label={t('Goes with your next message')}>
            {notes.map((n) => (
              <span key={n.id} className="inline-chip note" title={n.quote}>
                <span className="inline-chip-name">
                  “{n.quote.length > 40 ? `${n.quote.slice(0, 38)}…` : n.quote}”{n.note ? ` ${n.note}` : ''}
                </span>
                <button type="button" className="inline-chip-x" aria-label={t('Remove this note')} onClick={() => setNotes((l) => l.filter((x) => x.id !== n.id))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {attach.chips}
        <CaptainArtifacts bridge={bridge} artifacts={artifacts} remove={(a) => {
          setArtifacts((current) => current.filter((x) => x.id !== a.id || x.version !== a.version))
          field.current?.focus()
        }} />
        {captain && <CaptainUrls text={text} />}
        <div className="slash-anchor">{slash.menu ?? references.menu}</div>
        <div className={`inline-line${hearing && !text ? ' hearing' : ''}`}>
          {hearing && (
            <div className="listening" aria-live="polite">
              {hearing.phase === 'listening' ? <VoiceOrb state="listening" level={hearing.level} size={24} /> : <VoiceOrb state="thinking" size={24} />}
              <span className="partial">{hearing.phase === 'listening' ? hearing.partial || t('Listening…') : t('Transcribing on this Mac…')}</span>
            </div>
          )}
          {pending && <div key={pending.n} className="sendbar" style={{ animationDuration: `${SEND_WINDOW_MS}ms` }} />}
          <textarea
            ref={field}
            rows={1}
            value={text}
            placeholder={placeholder}
            aria-label={placeholder}
            spellCheck
            onChange={(e) => {
              setText(e.target.value)
              setCaret(e.target.selectionStart)
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              // Pasting a long link still leaves its exact text in the Captain's message.
              if (captain && !e.clipboardData.files.length && /^https?:\/\/\S+$/i.test(e.clipboardData.getData('text/plain').trim())) return
              attach.onPaste(e)
            }}
            onKeyDown={(e) => {
              // A key inside an IME composition (Japanese, Chinese, …) belongs to it: Enter picks the word, it doesn't send.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              // Esc stops the mic, and nothing it heard lands.
              if (e.key === 'Escape' && micCancel(bridge, aim)) return (e.preventDefault(), e.stopPropagation())
              if (pending) {
                // As in the bar: Esc takes the spoken words back out, any other key edits them instead.
                setPending(null)
                if (e.key === 'Escape') return (e.preventDefault(), e.stopPropagation(), setText(pending.before))
              }
              if (slash.onKeyDown(e) || references.onKeyDown(e)) return
              // @ on an empty line re-aims it: the workspace bar takes it with its @ menu (views/Bar.tsx, `ttyl:aim`).
              if (e.key === '@' && !text) return (e.preventDefault(), void window.dispatchEvent(new CustomEvent('ttyl:aim', { detail: '@' })))
              // Mod+K in a panel's own line is the same re-aim, from any draft. preventDefault keeps the window's palette
              // (lib/shortcuts.ts) from also opening. The Project home's line has its own Mod+K (`foot`).
              if (!foot && matches(e, 'palette')) return (e.preventDefault(), void window.dispatchEvent(new CustomEvent('ttyl:aim', { detail: '@' })))
              if (matches(e, 'attach-files')) return (e.preventDefault(), void attach.pick())
              // Mod+; opens this panel's steer wheel, at its knob (components/SteerWheel.tsx).
              if (matches(e, 'steer-open')) return (e.preventDefault(), void window.dispatchEvent(new CustomEvent(STEER_EVENT, { detail: aim })))
              if (matches(e, 'newline')) return
              if (matches(e, 'send')) return (e.preventDefault(), void send())
              // ↑ on the first line, ↓ on the last: the previous or the next prompt.
              const back = keyIndex(e, 'history')
              const el = e.currentTarget
              const edge = back === 0 ? !el.value.slice(0, el.selectionStart).includes('\n') : !el.value.slice(el.selectionEnd).includes('\n')
              if (back >= 0 && edge) {
                const next = step(captain?.history?.map((l) => l.text) ?? history, recall, back === 0)
                if (!next) return
                e.preventDefault()
                if (!recall) draft.current = { text, artifacts }
                const to = next.index < 0 ? draft.current.text : next.text
                if (captain) setArtifacts(next.index < 0 ? draft.current.artifacts : sentArtifacts(captain.history?.[next.index]?.attachments))
                setText(to)
                setRecall(next.index < 0 ? null : next)
                // Only a change re-renders the line; a flag left up would take the caret later.
                toEnd.current = to !== text
              }
            }}
          />
          {/* Quiet, and only while the line has the keyboard; the mouse keeps the field's focus. */}
          {!foot && attach.plus}
        </div>
        {text && !foot && (
          <p className="inline-keys">
            <span className="key-chip">{hint('send')}</span> {t('send')} <span className="key-chip">{hint('newline')}</span> {t('new line')} <span className="key-chip">{keyLabel('Mod+K')}</span> {t('re-aim')}
          </p>
        )}
        {mate?.model_access_held && <ModelHold mate={mate} />}
        {(error ?? micError) && <span className="inline-error" role="alert">{error ?? micError}</span>}
        {slash.note && <span className="dim inline-note">{slash.note}</span>}
        {foot?.({ send: () => void send(), attach: () => void attach.pick(), empty: !text.trim() && !attached.length && !artifacts.length && !notes.length })}
      </div>
      {attach.input}
    </div>
  )
}

/**
 * `MateView.model_access_held`: the mate's queued messages are waiting on a
 * model its agent turned down, or on a provider that is signed out. The turn
 * in flight finishes; nothing needs resending, and ttyl never swaps the model
 * itself. Picking an eligible model in the corner's picker, or signing back
 * in, sends them.
 */
function ModelHold({ mate }: { mate: MateView }) {
  const agents = useAgents()
  const why = modelHoldIn(agents, mate.model ?? null)
  return (
    <span className="inline-held" role="alert">
      {t('Queued messages are waiting.')} {why ?? t("This model isn't available on the current login.")} {t('They send themselves once you pick one here or the provider is back.')}
    </span>
  )
}

/**
 * A panel's bottom-right corner: the mic, then its mate's model, effort and mode, or the Captain's
 * model. No mic while the panel has no line (an approval card answers instead).
 */
export function PanelCorner({ bridge, mate, returnFocus, mic = true, crew }: { bridge: Bridge; mate: MateView | null; returnFocus(): void; mic?: boolean; crew?: CrewSteer }) {
  return (
    <span className="panel-corner">
      {mic && <PanelMic bridge={bridge} id={mate ? mate.id : CAPTAIN} />}
      {mate ? <MateModel bridge={bridge} mate={mate} returnFocus={returnFocus} /> : <CaptainModel bridge={bridge} returnFocus={returnFocus} crew={crew} />}
    </span>
  )
}

/**
 * The mic for a panel's line (`id`, as its data-composer): hold to talk, or
 * click to start and click again to stop, as the bar's push to talk. With
 * voice off (Mates › Voice) it stays, dimmed, and records nothing.
 */
export function PanelMic({ bridge, id }: { bridge: Bridge; id: string }) {
  const v = usePanelVoice(bridge)
  const on = v.hearing?.owner === id
  const off = v.mode === 'off'
  const line = () => [...document.querySelectorAll<HTMLElement>('[data-composer]')].find((el) => el.dataset.composer === id)?.querySelector('textarea')
  const press = () => {
    if (off) return
    line()?.focus()
    micDown(bridge, id)
  }
  const title = off ? t('Voice is off. Turn it on in Settings › Voice & alerts') : t('Hold to talk, or click to start and stop')
  return (
    <button
      type="button"
      className={`panel-mic${on ? ' on' : ''}${off ? ' off' : ''}`}
      aria-label={t('Microphone')}
      aria-pressed={on}
      aria-disabled={off || undefined}
      title={title}
      // The line keeps the caret, so Esc there cancels.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture?.(e.pointerId)
        press()
      }}
      onPointerUp={() => micUp(bridge, id)}
      // Space or Enter on the button: a click, on then off.
      onClick={(e) => e.detail === 0 && press()}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
      </svg>
    </button>
  )
}

function MateModel({ bridge, mate, returnFocus }: { bridge: Bridge; mate: MateView; returnFocus(): void }) {
  const agents = useAgents()
  const [open, setOpen] = useState(false)
  const [wheel, setWheel] = useState<{ at: { x: number; y: number }; drag: { x: number; y: number; pointerId: number } | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [knob, track] = useKnobState()
  useEffect(() => {
    if (open || wheel) void loadAgents(bridge)
  }, [open, wheel, bridge])
  const patch = (body: object) => void bridge.api('PATCH', `/v1/mates/${mate.id}`, body).catch(() => {})
  const current: Settings = { mode: mate.permission_mode ?? 'ask', effort: mate.effort ?? null, model: mate.model ?? null }
  // One request with only what changed; a failure keeps the chip as it was and says why under it.
  const steer = (next: Settings) => {
    const body = patchOf(current, next, !!agentView(agentOf(next.model).id)?.effort)
    if (!Object.keys(body).length) return
    setError(null)
    track(bridge.api('PATCH', `/v1/mates/${mate.id}`, body).catch((e) => (setError(String((e as Error).message ?? e)), false)))
  }
  const name = mate.name ?? label(mate)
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
      <SteerKnob id={mate.id} fill={knobFill(mate.steer)} captain={mate.steer?.by === 'captain' && !mate.steer.pinned} state={knob} open={!!wheel} label={t('Steer {name}', { name })} onOpen={(at, drag) => setWheel({ at, drag })} />
      {wheel && (
        <SteerWheel
          at={wheel.at}
          name={name}
          agents={agents}
          current={current}
          drag={wheel.drag}
          onCommit={steer}
          onClose={() => (setWheel(null), focusLine(mate.id) || returnFocus())}
        />
      )}
      {error && (
        <span className="steer-error" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}

/** The Captain's settings (`GET/PATCH /v1/router`, Settings › Router): its pick, Auto's, and whether it asks which mate. */
export function useCaptainModel(bridge: Bridge) {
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
  /** Resolves whether the pick took. */
  const save = (pick: RouterPick | null) => {
    setError(null)
    return bridge.api<RouterView>('PATCH', '/v1/router', { pick }).then(
      (v) => (setView(v), true),
      (e) => (setError(String((e as Error).message ?? e)), false),
    )
  }
  return { agents: routerAgents(agents), notice: routerAgentNotice(agents), view, error, setOpen, save }
}

/** The workspace's crew bounds, for the Captain's wheel: `set` is the PUT. */
export type CrewSteer = { bounds: Bounds | null; set(b: Bounds): Promise<boolean> }

/**
 * The Captain's model: what the owner picked, else Auto's. Its knob opens
 * the wheel on this chat (the model alone: the Captain takes no mode or
 * effort) or, with tab, on the crew's bounds.
 */
function CaptainModel({ bridge, returnFocus, crew }: { bridge: Bridge; returnFocus(): void; crew?: CrewSteer }) {
  const c = useCaptainModel(bridge)
  const [knob, track] = useKnobState()
  const [wheel, setWheel] = useState<{ at: { x: number; y: number }; drag: { x: number; y: number; pointerId: number } | null; crew?: Bounds | true } | null>(null)
  const current: Settings = { mode: 'ask', effort: null, model: pickModel(c.view?.pick) }
  return (
    <span className="model-corner" title={c.error ?? undefined}>
      {c.error && <span className="inline-error" role="alert">{c.error}</span>}
      <ModelPick defaultName={t('Fast model · Auto')} auto={pickModel(c.view?.auto)} notice={c.notice} agents={c.agents} current={pickModel(c.view?.pick)} forNew={false} mate={null} onOpenChange={c.setOpen} onPick={(m) => void c.save(modelPick(m))} onSettings={() => {}} returnFocus={returnFocus} />
      {crew && <SteerKnob id={CAPTAIN} fill={crew.bounds ? 1 : 0} state={knob} open={!!wheel} label={t('Steer the Captain')} onOpen={(at, drag, start) => setWheel({ at, drag, crew: start })} />}
      {wheel && crew && (
        <SteerWheel
          at={wheel.at}
          name={t('Captain')}
          agents={c.agents}
          current={current}
          drag={wheel.drag}
          fixed={{ mode: true, effort: true }}
          crew={{ bounds: typeof wheel.crew === 'object' ? wheel.crew : (crew.bounds ?? OPEN_BOUNDS), start: wheel.crew ? 'crew' : 'chat', onSet: (b) => track(crew.set(b)) }}
          onCommit={(next) => track(c.save(modelPick(next.model)))}
          onClose={() => (setWheel(null), focusLine(CAPTAIN) || returnFocus())}
        />
      )}
    </span>
  )
}
