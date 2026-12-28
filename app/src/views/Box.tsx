// A chat box: one mate's conversation in a borderless, semi-transparent
// window (docs/DESIGN.md, "Chat box" and "Ask moments").

import { isSteerNote, SteerNote } from '../components/CrewBounds.tsx'
import { filePreview, glyph, isImageName } from '../lib/attach.ts'
import { ImageGrid } from '../components/ImageGrid.tsx'
import type { ViewerAction } from '../components/ImageViewer.tsx'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Bridge } from '../lib/bridge.ts'
import { estimateRow, followBottom, newBelow, replyTurn, sentByYou, streamedLive, type Follow } from '../lib/follow.ts'
import { tintVar } from '../lib/glyphs.tsx'
import { RoutineMark } from '../components/RoutineMark.tsx'
import { HandoffCard, MateCard, cardSplit, fromNumber } from '../components/HandoffCard.tsx'
import { Tile } from '../components/Tile.tsx'
import { HeaderMenu } from './HeaderMenu.tsx'
import { ago, label, useArtifactComments, useArtifacts, useMessages, useSubagents, useTurns, useWorkspaceList, type DaemonState } from '../lib/store.ts'
import { projectName } from '../lib/roster.ts'
import { JOURNAL_TAB, JournalTab } from '../components/Journal.tsx'
import { PanelStatus } from '../components/PanelStatus.tsx'
import { SIM_TAB, Simulator } from '../components/Simulator.tsx'
import { useSimulator, usesSimulator } from '../lib/simulator.ts'
import { isIdle } from '../lib/panel-status.ts'
import { sessionDividers, splitWaiting, useSessions, type SessionDivider } from '../lib/sessions.ts'
import { Switcher } from './Switcher.tsx'
import { editedFiles, Prompt, ReplyActions, StepsRow, WorkingRow, WorkingStatus } from './Reading.tsx'
import { TurnRail, turnRail } from './TurnRail.tsx'
import { artifactTabId, onLatest, openAt, parseArtifactTab, reopen, type ArtifactTab } from '../lib/artifacts.ts'
import { applyDraft, draftTabKey, isProvisional, provisional, type ArtifactDraft } from '../lib/artifactDraft.ts'
import { onMateEvent } from '../lib/mateEvents.ts'
import { applyStepInput, StepEditsContext, type ChangeTotals, type LiveEdit, type StepEditsValue } from '../lib/stepEdit.ts'
import { changesTabId, parseChangesTab } from '../lib/changes.ts'
import { isOpen } from '../lib/docEdit.ts'
import { ArtifactGlyph } from '../components/ArtifactTab.tsx'
import { TurnSteps } from '../components/TurnSteps.tsx'
import { ChangesChip } from '../components/ChangesChip.tsx'
import { ctxFor, TaskList, tasksOf, type TurnContext, type TurnPhase } from '../components/TaskList.tsx'
import { ARTIFACTS_TAB, SubagentPanel, SubagentStrip } from '../components/Subagents.tsx'
import type { ApprovalView, ArtifactGrant, ArtifactRef, Attachment, BusyView, MateView, MessageView, Rating, RouteView, SessionView, TurnView } from '../lib/types.ts'
import { rateMessage } from '../lib/ratings.ts'
import { chipped, movable, routeLine } from '../lib/routing.ts'
import { Reply } from '../components/Reply.tsx'
import { Search } from '../components/Search.tsx'
import { MergeCard } from '../components/MergeCard.tsx'
import { MemoryPassCard, MemoryPassNote } from '../components/MemoryPass.tsx'
import { openPass } from '../lib/memory-pass.ts'
import { cardKey, latestOptions, MAX_KEYED, optionIndex, pendingAsk, typingIn } from '../lib/asks.ts'
import { hint, keyIndex, keyLabel, matches, modDown, terminalKeeps } from '../lib/keys.ts'
import { githubUrl, pickRepo, repoOf, type Refs } from '../lib/refs.ts'
import { githubRef, parsePullTab, pullTabId } from '../lib/pulls.ts'
import { DETAILS_TAB, backgroundTasks, newTab, snapshot, typing, workedOn, type Seen } from '../lib/details.ts'
import { DetailsTab } from '../components/Details.tsx'
import { CrewTab } from '../components/Crew.tsx'
import { CREW_TAB, type CrewView } from '../lib/crew.ts'
import { BrowserSurface } from './BrowserSurface.tsx'
import { TerminalSurface } from './TerminalSurface.tsx'
import { useTerms } from '../lib/terms.ts'
import { loadTermTabs, reconcileTerms, saveTermTabs, inPanel, type TermTabs } from '../lib/term-tabs.ts'
import { setShownView } from '../lib/pane-view.ts'
import { FilesSurface } from './FilesSurface.tsx'
import { PullPicker } from '../components/PullPicker.tsx'
import { dropPages } from '../lib/pages.ts'
import { clampWidth, loadWidth, saveWidth, splitStep } from '../lib/split.ts'
import { loadDock, loadPanel, nextSurfaceTab, parseSurfaceTab, saveDock, savePanel as savePanelTabs, type Dock, type SurfaceBackends, type SurfaceKind } from '../lib/surfaces.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { editInPanel, queueAction, takeBack } from '../lib/queue.ts'
import { renameMate } from '../lib/names.ts'
import { hostTag, moveMate, moveTargets, multiHost, offlineLine, useHosts } from '../lib/hosts.ts'
import { promptHistory } from '../lib/history.ts'
import { addToDraft, InlineComposer, PanelCorner, sendToMate, stopMate } from './InlineComposer.tsx'
import { TalkHeader, TalkNote, useTalkRows } from '../components/TalkPanel.tsx'
import { useLiveTalks, useTalks, withTalks } from '../lib/talks.ts'

const TEN_MIN = 10 * 60_000

interface Props {
  bridge: Bridge
  state: DaemonState
  mateId: string
  focused: boolean
  /** Wears the focus ring (views/Window.tsx): the addressed box, else the focused one. */
  ringed?: boolean
  /** Its mate's Mod key in the current project, shown at the header's right. */
  mateKey?: number | null
  /** Expanded over the other tiles (Mod+Shift+E). */
  expanded: boolean
  /** Focus mode (Mod+Shift+F): attached above the input bar. */
  focusMode: boolean
  pane: PaneProps
}

/** A box as a session pane in the one window (views/Window.tsx). */
export interface PaneProps {
  /** The session's view switch, under the header. */
  tabs: React.ReactNode
  /** Its agent's sign-in, over the line, while it needs one. */
  signIn?: React.ReactNode
}

/** The first line of the card is written by ttyl from the tool category,
 * never from model text. */
export function askLine(tool: string): string {
  const x = tool.toLowerCase()
  if (x === 'bash') return t('wants to run a command')
  if (['write', 'edit', 'multiedit', 'notebookedit'].includes(x)) return t('wants to edit a file outside its workspace')
  if (x === 'webfetch' || x === 'websearch') return t('wants to send data to the internet')
  if (x.startsWith('mcp__')) {
    const server = x.split('__')[1] ?? t('a connector')
    return t('wants to use {tool}', { tool: `${server.charAt(0).toUpperCase()}${server.slice(1)}` })
  }
  return t('wants to use {tool}', { tool })
}

export function ApprovalCard({
  bridge,
  approval,
  name,
  keys = true,
  onDeny,
  brief = false,
}: {
  bridge: Bridge
  approval: ApprovalView
  name: string
  /** Starts as one compact row, the command and "Review the ask", which opens the full card. It never answers. */
  brief?: boolean
  /** Whether Mod+Enter and Mod+Backspace answer it. */
  keys?: boolean
  /** Where to say what to do instead; the input bar by default. */
  onDeny?(): void
}) {
  const [details, setDetails] = useState(false)
  const [busy, setBusy] = useState(false)
  const answer = async (behavior: 'allow' | 'deny') => {
    if (busy) return
    setBusy(true)
    try {
      await bridge.api('POST', `/v1/approvals/${approval.id}`, { behavior })
      if (behavior === 'deny' && onDeny) onDeny()
      else if (behavior === 'deny') {
        bridge.setTarget([{ kind: 'mate', id: approval.mate_id }])
        bridge.focusBar()
      }
    } catch (e) {
      alert(String((e as Error).message ?? e))
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!keys) return
    const onKey = (e: KeyboardEvent) => {
      const k = cardKey(e)
      if (!k) return
      e.preventDefault()
      // The compact row allows nothing: the key opens the card, which shows what it would allow.
      if (k === 'yes' && brief && !details) return setDetails(true)
      answer(k === 'yes' ? 'allow' : 'deny')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const deny = (
    <button className="btn" disabled={busy} onClick={() => answer('deny')}>
      {t('Deny')}<kbd>{keyLabel('Mod+Backspace')}</kbd>
    </button>
  )
  const more = (
    <button className="link" onClick={() => setDetails(!details)}>
      {details ? t('hide details') : t('details')}
    </button>
  )
  const allow = (
    <button className="btn primary" disabled={busy} onClick={() => answer('allow')}>
      {t('Allow')}<kbd>{keyLabel('Mod+Enter')}</kbd>
    </button>
  )
  const fullCmd = approval.tool_name.toLowerCase() === 'bash' ? `$ ${approval.input_preview}` : `${approval.tool_name} ${approval.input_preview}`
  if (brief && !details)
    return (
      <div className="card ask-block" role="alertdialog" aria-label={`${name} ${askLine(approval.tool_name)}`}>
        {/* Plain text only: these fields come from the session and are untrusted. */}
        <span className="ask-cmd mono">{fullCmd}</span>
        <button className="btn primary ask-review" onClick={() => setDetails(true)}>
          {t('Review the ask')}
        </button>
      </div>
    )
  return (
    <div className="card" role="alertdialog" aria-label={`${name} ${askLine(approval.tool_name)}`}>
      <div className="head">
        <span className="q">?</span>
        {name} {askLine(approval.tool_name)}
      </div>
      {/* Plain text only: these fields come from the session and are untrusted. */}
      <div className="call">
        <span className="mono">{approval.tool_name}</span>{!details && <> <span className="mono">{approval.input_preview}</span></>}
      </div>
      {approval.description && <div className="why">{t('The mate says: {text}', { text: approval.description })}</div>}
      {details && <div className="details mono">{approval.input_preview}</div>}
      <div className="actions">
        {deny}
        {more}
        {allow}
      </div>
    </div>
  )
}

export const Message = memo(function Message({
  m,
  prev,
  onFile,
  speaking,
  onSpeak,
  accent,
  fresh,
  onOpen,
  asked,
  queued,
  bridge,
  refs: stableRefs,
  refsKey,
  turn,
  asking,
  latest,
  grants,
  comments,
  onArtifact,
  wrapTitle,
  nameOf,
  onRetry,
  onRate,
  taskCtx,
  mates,
  live,
  onPlayed,
  onQueue,
}: {
  /** For a queued message: Send now, Steer and Edit; Steer is left out when held for a limit reset. */
  onQueue?: { now(m: MessageView): void; steer?(m: MessageView): void; edit(m: MessageView): void }
  bridge: Bridge
  /** A reply mounted playing in: the box won't play it again. */
  onPlayed?(id: string): void
  /** Asks the mate again what this reply answers. */
  onRetry?(asked: MessageView): void
  /** Rates a reply, or clears its rating. */
  onRate?(id: string, rating: Rating | null): void | Promise<unknown>
  /** What the turn's plan rows need from the box: the mates and helpers a step can name. */
  taskCtx?: TurnContext
  /** For a handoff or mate card: the mates and helpers it can name. */
  mates?: MateView[]
  /** For a handoff or mate card: the newest one for its mate, so its ring shows the mate's status now. */
  live?: boolean
  /** Changes when what `refs` and `nameOf` resolve to does, so the memoized message renders again. */
  refsKey?: string
  /** A mate's label, for a route chip. */
  nameOf(id: string): string
  /** For ttyld's wrap-up prompt: the title of the session it wraps up. */
  wrapTitle?: string
  /** For an artifact message: the artifact's newest version, when known. */
  latest?: number
  /** For an artifact message: what its page may do, when known. */
  grants?: ArtifactGrant[]
  /** For an artifact message: how many of its doc's comments are still open. */
  comments?: number
  onArtifact(a: ArtifactRef): void
  /** Resolves links and #N references in the mate's words. */
  refs: Refs
  /** For a reply: the finished turn behind it, which its "Worked for" line unfolds. */
  turn?: TurnView
  /** For a reply: the mate waits on you about it, so its plan's running step does too. */
  asking?: boolean
  /** Waiting behind the running turn: drawn with a dashed edge. */
  queued?: boolean
  m: MessageView
  prev?: MessageView
  /** For a reply: the message it answers, for its "Worked for" line. */
  asked?: MessageView
  onFile(id: string, name: string, reveal: boolean): void
  speaking: boolean
  onSpeak(m: MessageView): void
  accent?: string
  /** Arrived while the box was open, so it plays in. */
  fresh: boolean
  onOpen(url: string): void
}) {
  const gap = !prev || m.created_at - prev.created_at > TEN_MIN
  const time = new Date(m.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  // A page's message to its mate (docs/ARTIFACTS-PHASE-3.md, C8): plain text, from the page.
  // Your own edit or comment on a doc (C6) carries the artifact too, but no sender.
  const page = m.role === 'user' && !!m.artifact && !!m.from
  const card = hasSenderCard(m) && !!m.from && cardOf(m.from, mates)
  // With the card on top, its title is the first line: the body is what follows.
  const fromBody = card ? (cardSplit(fromText(m.text))?.body ?? fromText(m.text)) : fromText(m.text)
  const worked = asked ? workedFor(m, asked) : null
  const steps = turn?.entries.length ?? 0
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (fresh && onPlayed?.(m.id)), [])
  // `refs` keeps one identity; this one changes with what it resolves to,
  // so the reply's finished pieces render their links again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const refs = useMemo<Refs>(() => ({ ...stableRefs }), [stableRefs, refsKey])
  // An image a mate sent (a generated one, say) reads like an attachment:
  // a preview in the message, the viewer on a click. Its bytes come by id,
  // since ttyld keeps them under `files/` with no extension.
  const image = m.file && isImageName(m.file.name) ? m.file : null
  const imageTile = useMemo<Attachment[]>(() => (image ? [{ name: image.name, path: image.name, kind: 'image', size: image.size }] : []), [image])
  const loadImage = useMemo(() => (image ? () => filePreview(bridge, image.id) : undefined), [bridge, image])
  const imageActions = useMemo<ViewerAction[]>(
    () =>
      image
        ? [
            { label: t('Open in app'), title: t('Open in the default app'), run: () => onFile(image.id, image.name, false) },
            { label: t('Show in Finder'), run: () => onFile(image.id, image.name, true) },
          ]
        : [],
    [image, onFile],
  )
  return (
    <>
      {gap && <div className="msg system">{time}</div>}
      {turn?.plan?.length ? (
        // The turn's plan, folded to how long the mate took; it opens onto the steps too.
        <div className="msg inline-status">
          <TaskList tasks={tasksOf(turn.plan, asking ? 'asking' : 'ended', { ...taskCtx, started: turn.started_at })} ended worked={worked}>
            {steps > 0 && <TurnSteps turn={turn} refs={refs} onCopy={(text) => bridge.copyText(text)} />}
          </TaskList>
          <ChangesChip turn={turn.turn} />
        </div>
      ) : (
        // Everything the turn did, folded to one muted row that opens in place.
        turn &&
        steps > 0 && (
          <div className="msg inline-status">
            <StepsRow turn={turn} worked={worked} refs={refs} onCopy={(text) => bridge.copyText(text)} />
          </div>
        )
      )}
      {m.talk ? (
        <TalkNote bridge={bridge} talk={m.talk} mateId={m.mate_id} text={m.text} time={time} />
      ) : m.search ? (
        <div className="msg search-note" title={time}>
          <Search search={m.search} onOpen={onOpen} />
        </div>
      ) : m.role === 'system' && isSteerNote(m.text) ? (
        // A change the Captain made to this mate, inside the crew's bounds (S4).
        <SteerNote text={m.text} time={time} />
      ) : m.role === 'system' && m.run ? (
        // A handoff this mate made, or a merge it asked for.
        <HandoffCard bridge={bridge} text={m.text} time={time} mates={mates ?? []} live={live} />
      ) : m.memory_pass && m.role === 'user' ? (
        // ttyld asked the project's lead to tidy its memory; the diff waits
        // for you in a card at the foot of the box.
        <MemoryPassNote pass={m.memory_pass} time={time} />
      ) : m.wrap_up && m.role === 'user' ? (
        // ttyld asked the mate to file what lasts and say what the session did;
        // its answer follows as a reply.
        <div className="msg handoff-note" title={time}>
          {t('Wrapping up “{title}”…', { title: wrapTitle || '…' })}
        </div>
      ) : (
      <div
        id={`m-${m.id}`}
        className={`msg ${m.role}${m.from ? ' from-mate' : ''}${queued ? ' queued' : ''}${m.withdrawn ? ' withdrawn' : ''}`}
        title={queued ? t('{time} · queued', { time }) : time}
      >
        {page ? (
          <button className="to link" onClick={() => onArtifact(m.artifact!)} title={t('Open it beside the chat')}>
            {t('from the page {title}', { title: m.artifact!.title })}
          </button>
        ) : m.role === 'user' && m.from && card ? (
          // A helper's reply or another mate's message: the sender's card heads it.
          <MateCard bridge={bridge} from={m.from} text={fromText(m.text)} time={time} mates={mates ?? []} live={live} />
        ) : (
          m.role === 'user' && m.from && <div className="to">{t('from {name}', { name: m.from })}</div>
        )}
        {m.role === 'user' && m.recipients && <div className="to">{t('to {names}', { names: m.recipients })}</div>}
        {m.role === 'user' && m.routine && <div className="to">{t('routine')}</div>}
        {m.role === 'user' && m.route && chipped(m.route) && <RouteChip r={m.route} withdrawn={!!m.withdrawn} nameOf={nameOf} bridge={bridge} />}
        {m.role === 'user' && m.artifact && !page && <div className="art-note">{m.text}</div>}
        {m.artifact && !page ? (
          <button className="art-card" onClick={() => onArtifact(m.artifact!)} title={t('Open it beside the chat')}>
            <ArtifactGlyph kind={m.artifact.kind} />
            <span className="art-card-title">{m.artifact.title}</span>
            <span className="dim mono">v{m.artifact.version}</span>
            {latest != null && latest > m.artifact.version && <span className="dim">{t('v{n} is newer', { n: latest })}</span>}
            {!!comments && <span className="chip">{tn(comments, '{n} open comment', '{n} open comments')}</span>}
            {grants?.includes('message') && <span className="chip">{t('Can message the mate')}</span>}
            {grants?.includes('state') && <span className="chip">{t('Remembers state')}</span>}
          </button>
        ) : image ? (
          <div className="attachments">
            <ImageGrid bridge={bridge} images={imageTile} load={loadImage} actions={imageActions} />
          </div>
        ) : m.file ? (
          <button className="file-chip" onClick={(e) => onFile(m.file!.id, m.file!.name, e.altKey)} title={t('Click to open, {alt}-click to show in Finder', { alt: keyLabel('Alt') })}>
            <span>📄</span>
            {m.file.name}
            <span className="dim">{(m.file.size / 1024).toFixed(m.file.size < 10240 ? 1 : 0)} KB</span>
          </button>
        ) : m.role === 'mate' ? (
          <>
            <Reply text={m.text} accent={accent} fresh={fresh} refs={refs} />
            <ReplyActions
              m={m}
              files={turn ? editedFiles(turn) : 0}
              worked={worked}
              speaking={speaking}
              onSpeak={() => onSpeak(m)}
              onRate={onRate && ((r) => onRate(m.id, r))}
              onRetry={onRetry && asked?.role === 'user' && asked.text ? () => onRetry(asked) : undefined}
            />
          </>
        ) : m.from && !page ? (
          // Another mate's words (a helper's report, a handoff): the turn's prompt, in markdown.
          fromBody && (
            <Prompt>
              <Reply text={fromBody} fresh={false} refs={refs} className="from-reply" />
            </Prompt>
          )
        ) : (
          <>
            {m.role === 'user' ? <Prompt heading>{m.withdrawn ? <s>{m.text}</s> : m.text}</Prompt> : m.text}
            {!!m.attachments?.length && (
              <div className="attachments">
                {/* Images as a grid that opens up close; the rest by name. The full path shows on hover. */}
                {m.attachments.some((a) => a.kind === 'image') && (
                  <ImageGrid bridge={bridge} images={m.attachments.filter((a) => a.kind === 'image')} />
                )}
                {m.attachments
                  .filter((a) => a.kind !== 'image')
                  .map((a) => (
                    <span key={a.path} title={a.path}>
                      {glyph(a.kind)} {a.name}
                    </span>
                  ))}
              </div>
            )}
            {queued && onQueue && (
              <div className="queue-actions">
                <button type="button" onClick={() => onQueue.now(m)} title={t('Stop the current turn and send this next')}>
                  {t('Send now')}
                </button>
                {onQueue.steer && (
                  <button type="button" onClick={() => onQueue.steer!(m)} title={t('Give it to the current turn without stopping it')}>
                    {t('Steer')}
                  </button>
                )}
                <button type="button" onClick={() => onQueue.edit(m)}>
                  {t('Edit')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
      )}
    </>
  )
})

export type RowsHandle = { scrollToIndex(i: number, o?: { align?: 'start' | 'center' | 'end' | 'auto' }): void }

/**
 * The conversation's messages, virtualized (#410): only the rows near the
 * view are in the page, each measured once it renders and kept at that
 * height, so a long conversation costs what a short one does. Rows flow
 * inside one spacer, so a selection and the keyboard move through them as
 * through any page. Scrolling re-renders this list, not the box around it.
 */
export function Rows({
  messages,
  scroller,
  handle,
  children,
}: {
  messages: MessageView[]
  scroller: React.RefObject<HTMLDivElement | null>
  handle: React.RefObject<RowsHandle | null>
  children(i: number): React.ReactNode
}) {
  const spacer = useRef<HTMLDivElement>(null)
  const [margin, setMargin] = useState(0)
  const rows = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => estimateRow(messages[i]!, scroller.current?.clientWidth),
    getItemKey: (i) => messages[i]!.id,
    overscan: OVERSCAN,
    scrollMargin: margin,
    // A hidden box (a terminal tab in front) measures every row 0px tall,
    // which would put all of them in view at once: those keep the height
    // they had, else their estimate, until they show.
    measureElement: (el, entry, v) => {
      const h = entry?.borderBoxSize?.[0]?.blockSize ?? (el as HTMLElement).offsetHeight
      if (h > 0) return Math.round(h)
      const i = Number((el as HTMLElement).dataset.index)
      const m = messages[i]
      return (m && v.itemSizeCache.get(m.id)) || estimateRow(m ?? { role: 'mate', text: '' }, scroller.current?.clientWidth)
    },
  })
  handle.current = rows
  // Where the rows start in the scroller: below its padding, or the empty note.
  useLayoutEffect(() => {
    const el = scroller.current
    const sp = spacer.current
    if (!el || !sp) return
    const at = sp.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    if (Math.abs(at - margin) > 0.5) setMargin(at)
  }, [messages.length === 0])
  // A box with no height (hidden, or not laid out yet) has no view to fill:
  // it keeps the newest rows, where it opens.
  const inView = rows.getVirtualItems()
  const items = inView.length ? inView : rows.measurementsCache.slice(-2 * OVERSCAN)
  return (
    <div ref={spacer} className="messages-rows" style={{ height: rows.getTotalSize(), paddingTop: (items[0]?.start ?? margin) - margin }}>
      {items.map((v) => (
        <div key={v.key} className="msg-row" data-index={v.index} ref={rows.measureElement} style={v.index ? undefined : { paddingTop: 0 }}>
          {children(v.index)}
        </div>
      ))}
    </div>
  )
}

/** The turn at the foot of the conversation: its plan, its steps unless it
 * failed, the running mate's phrase ("Thinking · 17s"), and the words the
 * mate is writing now as the reply itself. */
export const LiveTurn = memo(function LiveTurn({
  mate,
  turn,
  replied,
  phase,
  refs,
  ctx,
  busy,
  onAnswer,
  onRetry,
  onCopy,
  onStop,
}: {
  mate?: MateView
  turn: TurnView
  /** The reply its draft was writing is in the box: it shows there instead. */
  replied?: boolean
  phase: TurnPhase
  refs: Refs
  ctx?: TurnContext
  /** The tool call ttyld says the mate runs, for the step in flight's timer. */
  busy?: BusyView
  onCopy?(text: string): Promise<void>
  onAnswer?(): void
  onRetry?(): void
  onStop?(): void
}) {
  const writing = !replied && phase !== 'failed' && turn.draft?.kind === 'text' && turn.draft.text.trim() ? turn.draft.text : null
  return (
    <>
      <div className="msg inline-status">
        {!!turn.plan?.length && (
          <TaskList tasks={tasksOf(turn.plan, phase, { ...ctx, started: turn.started_at })} onAnswer={onAnswer} onRetry={onRetry} />
        )}
        {phase !== 'failed' && <StepsRow turn={turn} live busy={busy} refs={refs} onCopy={onCopy} />}
      </div>
      {writing && (
        <div className="msg mate writing">
          <Reply text={writing} fresh={false} live refs={refs} />
        </div>
      )}
      {mate && <WorkingRow mate={mate} turn={turn} onStop={() => onStop?.()} />}
    </>
  )
})

/** Where the mate moved to another session: the one it saved, and the one it went back to. */
/**
 * A routed message's chip (docs/PROJECTS-PHASE-4.md, 4.5): where it went.
 * While a move may apply, a click offers undo and reassign, which the
 * input bar runs.
 */
function RouteChip({ r, withdrawn, nameOf, bridge }: { r: RouteView; withdrawn: boolean; nameOf(id: string): string; bridge: Bridge }) {
  const [menu, setMenu] = useState(false)
  const line = routeLine(r, nameOf)
  const shown = !withdrawn ? line : r.state === 'undone' ? t('withdrawn') : t('withdrawn · {line}', { line })
  if (!movable(r))
    return (
      <div className="route-chip">
        <span>{shown}</span>
      </div>
    )
  return (
    <>
      <button type="button" className="route-chip" aria-expanded={menu} title={t('Undo or reassign it')} onClick={() => setMenu(!menu)}>
        <span>{shown}</span>
        <span aria-hidden>▾</span>
      </button>
      {menu && (
        <div className="route-menu">
          <button className="chip answer" onClick={() => (setMenu(false), bridge.askRoute(r, 'undo'))}>
            {t('Undo')}
          </button>
          <button className="chip answer" onClick={() => (setMenu(false), bridge.askRoute(r, 'reassign'))}>
            {t('Reassign…')}
          </button>
        </div>
      )}
    </>
  )
}

function Divider({ d }: { d: SessionDivider }) {
  const saved = d.saved || '…'
  return (
    <div className="msg session-divider" role="separator">
      <span>{d.back != null ? t('saved “{saved}”, back to “{back}”', { saved, back: d.back || '…' }) : t('saved as “{title}”', { title: saved })}</span>
    </div>
  )
}

/** A message from another mate that the sender's card heads: not a reply of this mate's own, and not a page's. */
export function hasSenderCard(m: MessageView): boolean {
  return !!m.from && m.role === 'user' && !m.artifact
}

/** Whether a card can name this sender. */
function cardOf(from: string, mates?: MateView[]): boolean {
  const n = fromNumber(from)
  return n != null && !!mates?.some((c) => c.number === n)
}

/** The ids of the newest card for each mate: only those show the mate's status now. */
export function liveCards(messages: MessageView[]): Set<string> {
  const last = new Map<string, string>()
  for (const m of messages) {
    if (m.role === 'system' && m.run) {
      const n = /^Handed to #(\d+)/.exec(m.text.trim())?.[1]
      if (n) last.set(`to:${n}`, m.id)
    } else if (hasSenderCard(m)) {
      const n = fromNumber(m.from!)
      if (n != null) last.set(`from:${n}`, m.id)
    }
  }
  return new Set(last.values())
}

/** A helper's report without ttyld's "Your helper #10 says:" line: the
 * card already says who it is from. */
export function fromText(text: string): string {
  return text.replace(/^Your helper [^\n]{1,80} says:\n+/, '')
}

/** The GitHub repo a #N most likely means: one this mate, its helpers or
 * its parent linked a pull request in, else one a mate in its workspace did. */
export function guessRepo(mate: MateView, related: MateView[], workspace: MateView[]): string | null {
  for (const group of [[mate], related, workspace]) {
    const prs = group.flatMap((m) => m.prs ?? [])
    const last = prs[prs.length - 1]
    if (last) return last.repo || repoOf(last.url)
  }
  return null
}

/** Side panel width: dragged by the divider, the same for every box. */
export const PANEL_DEFAULT = 360
const PANEL_MIN = 260
const MAIN_MIN = 320
const PANEL_KEY = 'ttyl.panel-width'
const savedPanelWidth = () => loadWidth(PANEL_KEY, PANEL_DEFAULT, PANEL_MIN)
/** The side panel's tabs once subagents and helpers come and go (`known`
 * holds the ones still here): a tab for one that left closes, and if it was in
 * front, the last tab left takes its place. Every other tab stays. */
export function keptTabs(tabs: string[], active: string | null, known: Set<string>): { tabs: string[]; active: string | null } {
  const keep = (t: string) => known.has(t) || t === SIM_TAB || t === JOURNAL_TAB || t === ARTIFACTS_TAB || t === DETAILS_TAB || t === CREW_TAB || parseSurfaceTab(t) != null || parsePullTab(t) != null || parseArtifactTab(t) != null || parseChangesTab(t) != null
  const rest = tabs.filter(keep)
  return { tabs: rest, active: active && !keep(active) ? (rest.at(-1) ?? null) : active }
}
/** The side panel's one view when the header button opens it with no tabs
 * kept (#800): the Simulator a mate drives, else Details, the base view that
 * is not a tab (#850). Artifacts, Crew and the rest open only when asked. */
export function firstTab(sim: boolean): { tabs: string[]; active: string } {
  return { tabs: [], active: sim ? SIM_TAB : DETAILS_TAB }
}
/** What shows when the Simulator goes away under its tab: the last tab
 * still open, as closing a tab does, else Details alone. */
export function afterSim(tabs: string[]): { tabs: string[]; active: string } {
  return { tabs, active: tabs.at(-1) ?? DETAILS_TAB }
}
/** `tabs` with `id` in it, at the end if it was not. */
const withTab = (tabs: string[], id: string) => (tabs.includes(id) ? tabs : [...tabs, id])

export function clampPanel(w: number, row: number): number {
  return clampWidth(w, row, PANEL_MIN, MAIN_MIN)
}

/** Seconds a reply took, when it is worth a line: over five seconds and
 * under two hours (older answers were picked up late, not worked on). */
export function workedFor(reply: MessageView, asked: MessageView): number | null {
  if (reply.role !== 'mate' || asked.role !== 'user') return null
  const s = (reply.created_at - asked.created_at) / 1000
  return s >= 5 && s < 7200 ? Math.round(s) : null
}

/** Rows rendered past each edge of the view: room for a selection to reach
 * past it, and for a quick scroll not to show blank space. */
const OVERSCAN = 6

/** Controls that answer Esc themselves, or would be surprised by a stop. */
const OWN_ESC = 'button, a[href], input, select, textarea, [contenteditable], [role=button], [role=menuitem], [role=dialog], [role=alertdialog], [role=menu]'

/**
 * Whether Esc from `target` stops the panel's running mate: from inside
 * its conversation (`list`) or on the working row's Stop, or with nothing
 * focused but the panel. Never from a button, menu or dialog, which may
 * answer Esc itself.
 */
export function escStops(target: EventTarget | null, panel: HTMLElement | null, list: HTMLElement | null): boolean {
  if (!(target instanceof Element) || typingIn(target)) return false
  if (target.closest('.working-stop')) return true
  if (target.closest(OWN_ESC)) return false
  return target === document.body || target === panel || !!list?.contains(target)
}

/** A queued row's Send now, Steer and Edit (#750); a failure shows as the box's other actions' do. */
export function queueHandlers(bridge: Bridge, mateId: string, steer: boolean) {
  const fail = (e: unknown) => alert(String((e as Error).message ?? e))
  return {
    now: (m: MessageView) => void queueAction(bridge, mateId, m.id, 'now').catch(fail),
    ...(steer && { steer: (m: MessageView) => void queueAction(bridge, mateId, m.id, 'steer').catch(fail) }),
    edit: (m: MessageView) =>
      void takeBack(bridge, mateId, m.id).then(
        (back) => {
          const { taken, detail } = editInPanel(mateId, back.text, m.attachments?.map((a) => a.path))
          // No line to take it (an approval is up): keep it in the draft, so it is there when the line returns.
          if (!taken) addToDraft(mateId, detail.text, detail.attached)
        },
        fail,
      ),
  }
}

export function Box({ bridge, state, mateId, focused, ringed = focused, mateKey = null, expanded, focusMode, pane }: Props) {
  const mate = state.mates.find((c) => c.id === mateId)
  const all = useMessages(bridge, mateId)
  const queued = mate?.queued
  const queuedIds = useMemo(() => new Set((queued ?? []).map((q) => q.id)), [queued])
  // A message held for a limit reset can't steer a turn.
  const heldIds = useMemo(() => new Set((queued ?? []).filter((q) => q.hold_until).map((q) => q.id)), [queued])
  // The box reads as one conversation: what you sent for another of its
  // sessions waits at the end until the mate moves there. Memoized, so an
  // unrelated render doesn't look like new messages and scroll to the end.
  const { flow: messages, waiting } = useMemo(
    () => splitWaiting(all, mate?.session, queuedIds),
    [all, mate?.session, queuedIds],
  )
  // Its consults, box reads and recalls (R4): live chips in the header, the
  // last few in a strip, and a note in the column where each happened.
  const talks = useTalks(bridge, mateId, mate?.workspace ?? 1)
  const liveTalks = useLiveTalks(bridge, mate?.workspace ?? 1)
  const talkRows = useTalkRows(talks, liveTalks, mateId)
  const talkMates = useMemo(() => new Map([...state.mates, ...state.helpers].map((m) => [m.id, m])), [state.mates, state.helpers])
  const shown = useMemo(() => withTalks(messages, talks, mateId), [messages, talks, mateId])
  // Your earlier prompts, for ↑ and ↓ in the box's line (#684).
  const prompts = useMemo(() => promptHistory(messages), [messages])
  // Memoized, so the rail doesn't re-measure its headings on every streamed render.
  const rail = useMemo(() => turnRail(shown), [shown])
  // Its sessions, for the header's switcher and the dividers between them.
  const sessions = useSessions(bridge, mateId)
  const here = sessions.find((s) => s.id === mate?.session)
  const filesScope = `${mateId}:${here?.workspace ?? mate?.workspace ?? 1}:${mate?.session ?? ''}`
  const hosts = useHosts(bridge)
  const [moveHostOpen, setMoveHostOpen] = useState(false)
  const [movingHost, setMovingHost] = useState(false)
  const [moveError, setMoveError] = useState<string | null>(null)
  const [sessionsOpen, setSessionsOpen] = useState(false)
  useEffect(() => bridge.onAskSessions(mateId, () => setSessionsOpen(true)), [bridge, mateId])
  // The role line under the name, open to edit (Mod+K or the mate menu asked).
  const [editingRole, setEditingRole] = useState(false)
  useEffect(() => bridge.onAskRole(mateId, () => setEditingRole(true)), [bridge, mateId])
  // Subagents: chips in the footer, and the side panel with tabs.
  const subagents = useSubagents(bridge, mateId)
  // What the mate is doing right now, and what it did on recent turns.
  const turns = useTurns(bridge, mateId)
  // Helpers: mates this one started, in the same strip and panel.
  const helpers = state.helpers.filter((h) => h.parent === mateId)
  // Every workspace: the mate's GitHub repositories, and the names of the
  // projects its sessions ran in.
  const wsList = useWorkspaceList(bridge)
  const github = wsList.get(mate?.workspace ?? 1)?.github ?? []
  const folders = (wsList.get(mate?.workspace ?? 1)?.resolved ?? []).map((r) => r.label)
  // The Crew tab opens when asked (the "+" menu or Mod+K, #800); where Crew is off it says so and offers the switch (C10).
  const crewOn = wsList.get(mate?.workspace ?? 1)?.crew === true
  const saved = useRef(loadPanel(mateId))
  const [subTabs, setSubTabs] = useState<string[]>(() => saved.current.tabs)
  const [subActive, setSubActive] = useState<string | null>(null)
  const [filesHidden, setFilesHidden] = useState<Record<string, string>>({})
  useEffect(() => setFilesHidden({}), [filesScope])
  // The Crew tab's view, kept while the panel shows other tabs; Mod+K sets it.
  const [crewView, setCrewView] = useState<CrewView>('graph')
  // The mate's artifacts at their newest, and what each open artifact tab shows.
  const artifacts = useArtifacts(bridge, mateId)
  const docIds = useMemo(() => [...artifacts.values()].filter((a) => a.kind === 'doc').map((a) => a.id), [artifacts])
  const comments = useArtifactComments(bridge, docIds)
  const [artTabs, setArtTabs] = useState<Record<string, ArtifactTab>>({})
  // The mate's terminals (#1086): every Terminal tab of the panel holds one.
  // The tab and its term are bound in lib/term-tabs.ts and remembered beside
  // the tabs, so closing the panel and opening it again comes back to the
  // same shell instead of starting a second one.
  const listedTerms = useTerms(bridge, mateId)
  const terms = useMemo(() => listedTerms?.filter(inPanel) ?? [], [listedTerms])
  const [termTabs, setTermTabs] = useState<TermTabs>(() => loadTermTabs(mateId))
  const bound = useRef(termTabs)
  bound.current = termTabs
  useEffect(() => saveTermTabs(mateId, termTabs), [mateId, termTabs])
  // The tab waiting for the term it asked ttyld for, whichever answer comes
  // first: the POST's or the stream's `term` event.
  const claim = useRef<string | null>(null)
  // The terms the box found already open: they keep to the header's view
  // switch until one is picked, instead of filling the panel with tabs.
  const seenTerms = useRef<Set<string> | null>(null)
  // Terminal tabs that came up on their own and have not been looked at.
  const [freshTabs, setFreshTabs] = useState<Set<string>>(new Set())
  // False after `/view term` from the input bar, which keeps the keyboard:
  // the terminal it shows doesn't take it until you pick its tab.
  const [takesKeys, setTakesKeys] = useState(true)
  const lookedAt = (id: string) => setFreshTabs((f) => (f.has(id) ? new Set([...f].filter((x) => x !== id)) : f))
  const openSub = (id: string) => {
    if (subActive === id) return setSubActive(null)
    setSubTabs((t) => (t.includes(id) ? t : [...t, id]))
    setSubActive(id)
  }
  // A #N in the conversation opens that helper's tab, and never closes it.
  const showSub = (id: string) => {
    // Details is the base view: it shows with no tab in front, and is never one.
    if (id === DETAILS_TAB) return setSubActive(DETAILS_TAB)
    setSubTabs((t) => (t.includes(id) ? t : [...t, id]))
    setSubActive(id)
  }
  const showSubRef = useRef(showSub)
  showSubRef.current = showSub
  // Mod+K "Crew" or "Router chat": the Crew tab, on that view.
  useEffect(
    () =>
      bridge.onAskCrew(mateId, (v) => {
        setCrewView(v)
        setSubTabs((t) => withTab(t, CREW_TAB))
        setSubActive(CREW_TAB)
      }),
    [bridge, mateId],
  )
  // A card opens its artifact's tab at the card's version.
  const openArtifact = (a: ArtifactRef) => {
    setArtTabs((tabs) => ({ ...tabs, [a.id]: reopen(tabs[a.id], a.version, artifacts.get(a.id)?.latest) }))
    showSub(artifactTabId(a.id))
  }
  // The live canvas (#839): what the mate is writing opens its tab on the first words, and
  // goes when its tool completes, the new version taking its place.
  const [drafts, setDrafts] = useState<Record<string, ArtifactDraft>>({})
  const draftKeys = useRef(new Map<string, string>())
  const artifactsRef = useRef(artifacts)
  artifactsRef.current = artifacts
  useEffect(() => {
    setDrafts({})
    draftKeys.current.clear()
    return onMateEvent(bridge, mateId, (ev) => {
      if (ev.type !== 'artifact_draft') return
      const known = draftKeys.current.get(ev.id)
      const key = known ?? (ev.artifact ?? `draft:${ev.id}`)
      // Another call is already writing this artifact: its draft is the one shown.
      if (!known && [...draftKeys.current.values()].includes(key)) return
      if (!known && ev.end) return
      if (ev.end) {
        draftKeys.current.delete(ev.id)
        setDrafts((d) => {
          if (!(key in d)) return d
          const { [key]: _, ...rest } = d
          return rest
        })
        if (!isProvisional(key)) return
        const tab = artifactTabId(key)
        const real = ev.end === 'committed' ? ev.artifact : undefined
        const now = real ? artifactTabId(real) : null
        // Its version is made: the tab carries on as that artifact's, in the same place.
        setSubTabs((t) => (now && !t.includes(now) ? t.map((x) => (x === tab ? now : x)) : t.filter((x) => x !== tab)))
        setSubActive((a) => (a === tab ? now : a))
        if (real) setArtTabs((tabs) => ({ ...tabs, [real]: tabs[real] ?? openAt(artifactsRef.current.get(real)?.latest ?? 1) }))
        return
      }
      setDrafts((d) => {
        const next = applyDraft(d[key], ev)
        return next ? { ...d, [key]: next } : d
      })
      if (known) return
      draftKeys.current.set(ev.id, key)
      // The first words: its tab opens, on the latest version, or on none yet.
      setArtTabs((tabs) => {
        const latest = artifactsRef.current.get(key)?.latest
        return { ...tabs, [key]: latest ? reopen(tabs[key], latest, latest) : (tabs[key] ?? openAt(0)) }
      })
      showSubRef.current(artifactTabId(key))
    })
  }, [bridge, mateId])
  // Live code (#840): the text of edits as it streams, for their steps' diff cards, and
  // what each finished turn changed, for its Changes chip. The tab opens only on a click.
  const [liveEdits, setLiveEdits] = useState<Record<string, LiveEdit>>({})
  const [turnChanges, setTurnChanges] = useState<Record<string, ChangeTotals>>({})
  useEffect(() => {
    setLiveEdits({})
    setTurnChanges({})
    return onMateEvent(bridge, mateId, (ev) => {
      if (ev.type === 'step_input') setLiveEdits((l) => applyStepInput(l, ev))
      else if (ev.type === 'turn_changes') setTurnChanges((c) => ({ ...c, [ev.turn]: { files: ev.files, additions: ev.additions, deletions: ev.deletions } }))
    })
  }, [bridge, mateId])
  const stepEdits = useMemo<StepEditsValue>(
    () => ({ live: liveEdits, changes: turnChanges, openChanges: (turn) => showSubRef.current(changesTabId(turn)) }),
    [liveEdits, turnChanges],
  )
  // A draft with no artifact yet has a tab to be shown in, from its first words.
  const artifactsShown = useMemo(() => {
    const keys = Object.keys(drafts).filter(isProvisional)
    if (!keys.length) return artifacts
    const all = new Map(artifacts)
    for (const k of keys) all.set(k, provisional(drafts[k]!, mateId))
    return all
  }, [artifacts, drafts, mateId])
  // Manage's Artifacts asked this box to show one; the ref keeps `artifacts` current.
  const openArtifactRef = useRef(openArtifact)
  openArtifactRef.current = openArtifact
  useEffect(() => bridge.onOpenArtifact(mateId, (a) => openArtifactRef.current(a)), [bridge, mateId])
  // Mod+K or the mate menu asked for its journal.
  useEffect(
    () =>
      bridge.onOpenJournal(mateId, () => {
        setSubTabs((t) => (t.includes(JOURNAL_TAB) ? t : [...t, JOURNAL_TAB]))
        setSubActive(JOURNAL_TAB)
      }),
    [bridge, mateId],
  )
  // A new version moves a tab that was on the latest; one on an older version stays.
  useEffect(() => {
    setArtTabs((tabs) => {
      let changed = false
      const next: Record<string, ArtifactTab> = {}
      for (const [id, tab] of Object.entries(tabs)) {
        next[id] = onLatest(tab, artifacts.get(id)?.latest ?? tab.version)
        changed ||= next[id] !== tab
      }
      return changed ? next : tabs
    })
  }, [artifacts])
  // The divider between the conversation and the side panel.
  const row = useRef<HTMLDivElement>(null)
  const [panelW, setPanelW] = useState(savedPanelWidth)
  const savePanel = (w: number) => {
    setPanelW(w)
    saveWidth(PANEL_KEY, w)
  }
  const [dragging, setDragging] = useState(false)
  const startSplit = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = row.current
    if (!el || e.button !== 0) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const right = el.getBoundingClientRect().right
    const width = el.clientWidth
    let w = panelW
    setDragging(true)
    const move = (ev: PointerEvent) => {
      w = clampPanel(right - ev.clientX, width)
      setPanelW(w)
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      setDragging(false)
      savePanel(w)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const splitKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const width = row.current?.clientWidth ?? 0
    const step = splitStep(e.shiftKey)
    if (e.key === 'ArrowLeft') (e.preventDefault(), savePanel(clampPanel(panelW + step, width)))
    if (e.key === 'ArrowRight') (e.preventDefault(), savePanel(clampPanel(panelW - step, width)))
  }
  // A box narrower than the saved width still leaves the conversation room.
  // The row's width lives in a ref, and the box re-renders only when it
  // changes the panel's clamped width: a tile gliding open, shut or
  // resized fires this every frame, and a full render of a long
  // conversation costs more than a frame.
  const rowW = useRef(0)
  const panelRef = useRef(panelW)
  panelRef.current = panelW
  const [, setRowTick] = useState(0)
  useEffect(() => {
    const el = row.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth
      const before = rowW.current ? clampPanel(panelRef.current, rowW.current) : panelRef.current
      rowW.current = w
      if (clampPanel(panelRef.current, w) !== before) setRowTick((n) => n + 1)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const closeSubTab = (id: string) => {
    // A Browser tab's pages close with it (lib/pages.ts).
    const kind = parseSurfaceTab(id)?.kind
    if (kind === 'browser') dropPages(bridge.pages, mateId, id)
    if (kind === 'files') setFilesHidden(({ [id]: _closed, ...rest }) => rest)
    // A Terminal tab's shell closes with it (#1086); closing the panel does not.
    const held = bound.current[id]
    if (held) {
      setTermTabs(({ [id]: _closed, ...rest }) => rest)
      void bridge.api('DELETE', `/v1/terms/${held}`).catch(() => {})
    }
    if (claim.current === id) claim.current = null
    lookedAt(id)
    const rest = subTabs.filter((t) => t !== id)
    setSubTabs(rest)
    if (subActive === id) setSubActive(rest[rest.length - 1] ?? (sim ? SIM_TAB : DETAILS_TAB))
  }
  // A subagent ttyld no longer keeps, or a helper that closed, closes its tab.
  const helperIds = helpers.map((h) => h.id).join(' ')
  useEffect(() => {
    const next = keptTabs(subTabs, subActive, new Set([...subagents.map((a) => a.id), ...helpers.map((h) => h.id)]))
    if (next.tabs.length < subTabs.length) (setSubTabs(next.tabs), setSubActive(next.active))
  }, [subagents, helperIds])
  // A helper that needs a yes opens its tab, so the card is in view.
  const helperAsk = state.approvals.find((a) => helpers.some((h) => h.id === a.mate_id))
  useEffect(() => {
    if (!helperAsk) return
    setSubTabs((t) => (t.includes(helperAsk.mate_id) ? t : [...t, helperAsk.mate_id]))
    setSubActive(helperAsk.mate_id)
  }, [helperAsk?.id])
  // The booted Simulator is the Mac's: this box shows it only if its mate has used it.
  const booted = useSimulator(bridge)
  const sim = booted && usesSimulator(turns) ? booted : null
  const panelOpen = subActive != null
  // Terminal tabs against the terms ttyld has (#1086): a term the owner
  // asked for lands on the tab that asked, a term a mate or the CLI opened
  // gets a tab of its own (with a dot, until it is looked at), and a tab
  // whose term is gone closes.
  useEffect(() => {
    if (!listedTerms) return
    if (seenTerms.current === null) seenTerms.current = new Set(terms.map((x) => x.id))
    const next = reconcileTerms(bound.current, subTabs, claim.current, terms, seenTerms.current)
    claim.current = next.claim
    const same = Object.keys(next.bind).length === Object.keys(bound.current).length && Object.entries(next.bind).every(([k, v]) => bound.current[k] === v)
    if (!same) setTermTabs(next.bind)
    if (next.closed.length || next.opened.length) setSubTabs(next.tabs)
    if (next.fresh.length) setFreshTabs((f) => new Set([...f, ...next.fresh]))
    // A terminal you asked for yourself (`ttyl term` from the CLI) comes to
    // the front, opening the panel; one a mate opened waits behind its dot.
    const mine = next.opened.find((id) => !next.fresh.includes(id))
    if (mine) setSubActive(mine)
    else if (subActive != null && next.closed.includes(subActive)) setSubActive(next.tabs.at(-1) ?? (sim ? SIM_TAB : DETAILS_TAB))
  }, [terms, subTabs])
  // A Terminal tab and the shell it holds: the "+" menu, Mod+T, the header's
  // Terminal row and `/view term` all land here.
  const openTerm = (kind: 'shell' | 'run' | 'nvim' = 'shell', command?: string) => {
    const tab = nextSurfaceTab(subTabs, 'terminal')
    claim.current = tab
    setSubTabs((t) => withTab(t, tab))
    setSubActive(tab)
    setTakesKeys(true)
    void bridge.api('POST', `/v1/mates/${mateId}/terms`, { kind, ...(command ? { command } : {}) }).catch(() => {
      if (claim.current === tab) claim.current = null
      setSubTabs((t) => t.filter((x) => x !== tab))
      setSubActive((at) => (at === tab ? (sim ? SIM_TAB : DETAILS_TAB) : at))
    })
  }
  /** Shows a term's tab, or the newest Terminal tab, and opens one if there is none. */
  const showTerm = (termId?: string) => {
    setTakesKeys(true)
    const termTab = termId ? Object.keys(bound.current).find((tab) => bound.current[tab] === termId && subTabs.includes(tab)) : null
    const tab = termTab ?? (termId ? null : subTabs.filter((id) => parseSurfaceTab(id)?.kind === 'terminal').at(-1) ?? null)
    if (tab) {
      setSubActive(tab)
      lookedAt(tab)
      return
    }
    // A term with no tab: one the CLI opened as the list arrives, or the
    // shell this session already had. `/view term` shows that one rather
    // than opening another.
    const held = new Set(Object.values(bound.current))
    const free = termId ? terms.find((x) => x.id === termId) : [...terms].reverse().find((x) => x.kind === 'shell' && !held.has(x.id))
    if (free) {
      const made = nextSurfaceTab(subTabs, 'terminal')
      setTermTabs((b) => ({ ...b, [made]: free.id }))
      setSubTabs((t) => withTab(t, made))
      setSubActive(made)
      return
    }
    openTerm()
  }
  // Open tabs are remembered per mate; shut, the panel reopens on the tab it left.
  useEffect(() => {
    if (subActive) saved.current.last = subActive
    savePanelTabs(mateId, subTabs, subActive, saved.current.last)
  }, [mateId, subTabs, subActive])
  // Beside the conversation or under it; over the whole box.
  const [dock, setDockState] = useState<Dock>(loadDock)
  const setDock = (d: Dock) => (setDockState(d), saveDock(d))
  const [wide, setWide] = useState(false)
  // The header's side panel button: shut, it opens on the tab you left, else on one view (#800).
  const toggleSide = () => {
    if (panelOpen) return setSubActive(null)
    // Shut tabs come back as they were (kept per mate).
    const last = saved.current.last
    if (subTabs.length) return setSubActive(last && (subTabs.includes(last) || last === SIM_TAB || last === DETAILS_TAB) ? last : subTabs[0]!)
    const first = firstTab(sim != null)
    setSubTabs(first.tabs)
    setSubActive(first.active)
  }
  // When the mate publishes an artifact, links an issue or pull request, starts
  // a background task or boots the simulator, an open panel moves to that tab.
  // Only while the mate works (so history loading in never counts), and never while the owner types.
  const seen = useRef<Seen | null>(null)
  const lastKey = useRef(0)
  useEffect(() => {
    const down = () => (lastKey.current = Date.now())
    window.addEventListener('keydown', down, true)
    return () => window.removeEventListener('keydown', down, true)
  }, [])
  const worked = useMemo(() => workedOn(turns, mate?.prs), [turns, mate?.prs])
  const bgTasks = useMemo(() => backgroundTasks(turns, subagents), [turns, subagents])
  // Only pull requests the mate linked itself open a tab; what a step merely names doesn't.
  const linked = useMemo(() => new Set((mate?.prs ?? []).map((p) => `${p.repo}#${p.number}`)), [mate?.prs])
  const nowSeen = useMemo(() => snapshot(artifacts, worked.filter((r) => linked.has(`${r.repo}#${r.n}`)), bgTasks, sim != null), [artifacts, worked, linked, bgTasks, sim])
  const seenKey = [...nowSeen.artifacts].join() + [...nowSeen.refs].join() + [...nowSeen.tasks].join() + nowSeen.sim
  useEffect(() => {
    const prev = seen.current
    seen.current = nowSeen
    if (!prev || subActive == null || mate?.status !== 'running' || typing(document.activeElement, lastKey.current)) return
    const tab = newTab(prev, nowSeen, {
      artifact: (id) => artifactTabId(id),
      ref: (r) => pullTabId(r.slice(0, r.lastIndexOf('#')), Number(r.slice(r.lastIndexOf('#') + 1))),
      task: DETAILS_TAB,
      sim: SIM_TAB,
    })
    if (tab && tab !== subActive) showSub(tab)
  }, [seenKey])
  // The simulator went away under its tab: the last tab left shows, else Details alone.
  useEffect(() => {
    if (sim || subActive !== SIM_TAB) return
    const next = afterSim(subTabs)
    setSubTabs(next.tabs)
    setSubActive(next.active)
  }, [sim, subActive])
  // Expanded over the other boxes (the app's shell says; the demo passes it).
  const zoomed = expanded
  // Attached above the input bar (Mod+Shift+F).
  const attached = focusMode
  // The panel's Terminal tab in front, with the keyboard: the input bar says
  // so, since what you type then goes to the shell (lib/pane-view.ts).
  const termOn = parseSurfaceTab(subActive ?? '')?.kind === 'terminal'
  useEffect(() => {
    setShownView(mateId, termOn && takesKeys ? 'terminal' : 'chat')
    return () => setShownView(mateId, null)
  }, [mateId, termOn, takesKeys])
  // Mod+K's panel views and `/view` from the input bar. An ask waits until
  // the terminals are listed, so "Show terminal" finds a shell that is
  // already open instead of opening one.
  useEffect(() => {
    if (!listedTerms) return
    return bridge.onAskView(mateId, (view, keep, term) => {
      if (view === 'stream') return setTakesKeys(false)
      if (view === 'new-terminal') openTerm()
      else if (view === 'nvim') openTerm('nvim')
      else showTerm(term)
      if (keep) setTakesKeys(false)
    })
  })
  // Mod+T opens a terminal in the panel, ⌃Tab / ⌃⇧Tab walk its tabs, and
  // Mod+Shift+W on a Terminal tab closes the tab and its shell. Capture, so
  // a terminal with the keyboard doesn't swallow them first (lib/keys.ts).
  const strip = useMemo(() => (sim ? [SIM_TAB, ...subTabs] : subTabs), [sim, subTabs])
  useEffect(() => {
    if (!focused) return
    const onKey = (e: KeyboardEvent) => {
      if (terminalKeeps(e)) return
      const step = keyIndex(e, 'box-tab')
      if (step >= 0 && strip.length > 1 && panelOpen) {
        e.preventDefault()
        const at = strip.indexOf(subActive ?? '')
        const next = strip[(Math.max(at, 0) + (step === 1 ? strip.length - 1 : 1)) % strip.length]!
        setSubActive(next)
        lookedAt(next)
        setTakesKeys(true)
      } else if (matches(e, 'box-terminal')) {
        e.preventDefault()
        openTerm()
      } else if (matches(e, 'terminal-close') && termOn) {
        e.preventDefault()
        e.stopImmediatePropagation()
        closeSubTab(subActive!)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  // The box's place grows by the panel's width while it is open. The shell
  // ignores a repeat, and a box that was hidden and shown again gets its
  // room back here.
  useEffect(() => {
    void bridge.boxPanel(mateId, panelOpen).catch(() => {})
  }, [bridge, mateId, panelOpen])
  // The message being read aloud from this box, if any.
  const [reading, setReading] = useState<string | null>(null)
  useEffect(
    () =>
      bridge.onSpeech((ev) => {
        if (ev.kind === 'idle' || (ev.kind === 'speaking' && ev.mate_id !== mateId)) setReading(null)
      }),
    [bridge, mateId],
  )
  const onSpeak = (m: MessageView) => {
    if (reading === m.id) {
      setReading(null)
      void bridge.speechStop()
    } else {
      setReading(m.id)
      void bridge.speechRead(mateId, m.text, m.speak)
    }
  }
  // Message is memoized, so a box render (a keystroke, a status, a panel
  // resize) doesn't re-parse every reply's markdown. Its callbacks keep one
  // identity and call the box's latest ones; `refsKey` re-renders messages
  // when what their links resolve to changes.
  const latest = useRef<{ refs: Refs; nameOf(id: string): string; onSpeak(m: MessageView): void; answer(): void; footRetry?(): void }>(null)
  const stable = useMemo(
    () => ({
      refs: { hash: (n: number, repo?: string) => latest.current!.refs.hash(n, repo), url: (u: string) => latest.current!.refs.url(u) } satisfies Refs,
      nameOf: (id: string) => latest.current!.nameOf(id),
      onSpeak: (m: MessageView) => latest.current!.onSpeak(m),
      onAnswer: () => latest.current!.answer(),
      onPlayed: (id: string) => void played.current.add(id),
      onStop: () => void bridge.api('POST', `/v1/mates/${mateId}/stop`).catch(() => {}),
      onFootRetry: () => latest.current!.footRetry?.(),
      onArtifact: (a: ArtifactRef) => openArtifactRef.current(a),
      onFile: (id: string, name: string, reveal: boolean) => void bridge.openFile(id, name, reveal),
      onOpen: (url: string) => void bridge.openUrl(url).catch(() => {}),
      queue: queueHandlers(bridge, mateId, true),
      queueHeld: queueHandlers(bridge, mateId, false),
      onRetry: (asked: MessageView) => void sendToMate(bridge, asked.mate_id, asked.text).catch((e) => alert(String((e as Error).message ?? e))),
      onRate: (id: string, rating: Rating | null) =>
        rateMessage(bridge, id, rating).catch((e) => {
          alert(String((e as Error).message ?? e))
          throw e
        }),
    }),
    [bridge, mateId],
  )
  // What a plan's rows resolve: the helper a step went to.
  const taskCtx = useMemo<TurnContext>(() => ({ mates: [...state.mates, ...state.helpers] }), [state.mates, state.helpers])
  const liveIds = useMemo(() => liveCards(shown), [shown])
  const list = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  // Replies newer than the box play in; older ones are history.
  const [openedAt] = useState(Date.now)
  // What each turn's live draft last said, by turn: its reply shows settled.
  const drafted = useRef(new Map<string, string>())
  // Replies that played in once: a row scrolled away and back remounts, and
  // shouldn't play again. A message marks itself once it mounted playing,
  // since scrolling renders the rows without the box.
  const played = useRef(new Set<string>())
  const footCtx = useRef<{ base?: TurnContext; note?: string; ctx?: TurnContext }>({})
  const [hovered, setHovered] = useState(false)
  const [editing, setEditing] = useState(false)
  // Why the name typed in the header didn't take, shown in place of the status.
  const [nameError, setNameError] = useState<string | null>(null)
  const stopEditing = () => (setEditing(false), setEditingRole(false), setNameError(null))
  // window.confirm() never shows in the app's webview, so archiving the mate
  // asks with a card in the box instead.
  const [archiving, setArchiving] = useState(false)
  // Text selected in a reply offers "Quote", which puts it in the input bar.
  const [quote, setQuote] = useState<{ text: string; x: number; y: number } | null>(null)
  // "Note" turns the selection into a note: you type what you think of it.
  const [noting, setNoting] = useState<{ text: string; x: number; y: number; note: string } | null>(null)
  useEffect(() => {
    const onSel = () => {
      const sel = document.getSelection()
      const text = sel?.toString().trim() ?? ''
      const at = sel?.rangeCount ? sel.getRangeAt(0) : null
      const host = at?.commonAncestorContainer
      const el = host instanceof Element ? host : host?.parentElement
      const body = list.current?.parentElement
      if (!text || !at || !body || !el || !list.current?.contains(el) || el.closest('.msg.user')) return setQuote(null)
      const r = at.getBoundingClientRect()
      const b = body.getBoundingClientRect()
      setQuote({ text, x: Math.min(Math.max(r.left + r.width / 2 - b.left, 40), b.width - 40), y: r.top - b.top })
    }
    document.addEventListener('selectionchange', onSel)
    return () => document.removeEventListener('selectionchange', onSel)
  }, [])

  // Mod+Shift+W in the input bar or Mod+K asks this box to confirm archiving its mate.
  useEffect(() => bridge.onAskArchive(mateId, () => setArchiving(true)), [bridge, mateId])
  // The card is in the conversation: a Terminal tab must not hold the keys.
  useEffect(() => void (archiving && setTakesKeys(false)), [archiving])
  const approval = state.approvals.find((a) => a.mate_id === mateId)
  const merges = state.merges.filter((m) => m.mate_id === mateId && (m.state === 'open' || m.state === 'merging'))
  // A memory pass this mate ran as its project's lead, waiting for you.
  const pass = openPass(messages)
  // Suggested answers under the latest message; 1–9 pick them from the keyboard.
  const options = latestOptions(messages)
  const answerOption = (o: string) => sendToMate(bridge, mateId, o).catch((e) => alert(String(e.message ?? e)))

  // The box sticks to the newest line while you're at the bottom; scrolling
  // up to read holds it still through new messages, statuses and tool
  // steps, until you scroll back down or send a message (lib/follow.ts).
  // One observer on the inner wrapper sees every change in height.
  const inner = useRef<HTMLDivElement>(null)
  const follow = useRef<Follow | null>(null)
  const [following, setFollowing] = useState(true)
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const f = followBottom(el, inner.current, setFollowing)
    follow.current = f
    f.follow()
    return () => {
      f.dispose()
      follow.current = null
    }
  }, [mate != null])
  // Another session is another conversation: it opens at its newest line.
  const firstSession = useRef(true)
  useLayoutEffect(() => {
    if (firstSession.current) return void (firstSession.current = false)
    follow.current?.follow()
  }, [mate?.session])
  // The newest thing you sent, in the conversation or waiting for another session.
  const sent = [messages.at(-1), waiting.at(-1)]
    .filter((m): m is MessageView => !!m && sentByYou(m) && m.created_at > openedAt)
    .sort((a, b) => b.created_at - a.created_at)[0]
  useLayoutEffect(() => {
    if (sent) follow.current?.follow()
  }, [sent?.id])

  // "↓ N new below" (#685): what came in since you let go of the bottom.
  const [lastSeen, setLastSeen] = useState<string | null>(null)
  useEffect(() => setLastSeen(following ? null : (messages.at(-1)?.id ?? null)), [following])
  const below = following ? 0 : newBelow(messages, lastSeen)

  // A jump from the rail reads back, and its message may not be rendered yet.
  const rows = useRef<RowsHandle>(null)
  const jump = (turn: { id: string; index: number }) => {
    follow.current?.release()
    const at = () => document.getElementById(turn.id)
    // Scroll the message list itself: scrollIntoView also scrolls every ancestor that can
    // scroll, which slid the panel (and the input line in it) along with the conversation.
    const to = (behavior: ScrollBehavior) => {
      const el = at()
      const scroller = list.current
      if (!el || !scroller) return
      const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0
      scroller.scrollTo({ top: scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - margin, behavior })
    }
    if (at()) return to('smooth')
    rows.current?.scrollToIndex(turn.index, { align: 'start' })
    requestAnimationFrame(() => to('auto'))
  }

  // With the keyboard on this box, the messages take it, so arrows,
  // Page Up/Down and Space scroll them.
  useEffect(() => {
    const take = () => {
      const a = document.activeElement
      if (!a || a === document.body) list.current?.focus({ preventScroll: true })
    }
    if (document.hasFocus()) take()
    window.addEventListener('focus', take)
    return () => window.removeEventListener('focus', take)
  }, [mate != null])

  // Reading the box marks replies read.
  useEffect(() => {
    if (mate && mate.unread > 0 && (focused || hovered)) {
      bridge.api('PATCH', `/v1/mates/${mateId}`, { read: true }).catch(() => {})
    }
  }, [mate?.unread, focused, hovered])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // In the one window every pane listens: only the focused one answers,
      // and not to a key the input bar already acted on (its Mod+J or Mod+Shift+S
      // focuses this box in the same keypress).
      if (!focused || e.defaultPrevented) return
      // The Captain's panel has the keyboard: its keys are its own.
      if ((e.target as Element | null)?.closest?.('.router-panel')) return
      if (matches(e, 'box-archive-cancel') && archiving) return setArchiving(false)
      // Mod+Shift+S: the session switcher.
      if (matches(e, 'box-sessions')) return (e.preventDefault(), setSessionsOpen((o) => !o))
      // 1–9 (or ⌥1–9, as in the input bar) answer with that option.
      if (!sessionsOpen && !e.defaultPrevented && !typingIn(e.target) && matches(e, 'box-option')) {
        const i = optionIndex(e.code, options.length)
        if (i !== null) {
          e.preventDefault()
          void answerOption(options[i]!)
          return
        }
      }
      // Mod+J: back to the input bar (Mod+J there brings the keyboard here).
      if (matches(e, 'box-to-bar')) (e.preventDefault(), void bridge.focusBar())
      if (matches(e, 'box-minimize')) (e.preventDefault(), bridge.hideBox(mateId))
      if (matches(e, 'box-hide')) (e.preventDefault(), bridge.hideBox(mateId))
      if (matches(e, 'box-archive')) (e.preventDefault(), archive())
      if (matches(e, 'box-expand')) (e.preventDefault(), bridge.toggleExpand(mateId))
      if (matches(e, 'box-focus')) (e.preventDefault(), bridge.toggleFocus(mateId))
      // Mod+] moves to the next subagent, or opens the side panel when there
      // are none; Mod+[ closes it.
      const side = [...helpers.map((h) => h.id), ...subagents.map((a) => a.id)]
      if (matches(e, 'box-side-next') && side.length) {
        e.preventDefault()
        const at = side.indexOf(subActive ?? '')
        openSub(side[at < 0 ? side.length - 1 : (at + 1) % side.length]!)
      } else if (matches(e, 'box-side-next') && !panelOpen) (e.preventDefault(), toggleSide())
      if (matches(e, 'box-side-close') && subActive) (e.preventDefault(), setSubActive(null))
      // Esc stops the mate while it works (or stalls), as the working row's
      // Stop says: from the conversation or the Stop itself, never from a
      // control that answers Esc on its own. One /stop goes out.
      if (e.key === 'Escape' && !sessionsOpen && (mate?.status === 'running' || mate?.status === 'stalled') && escStops(e.target, panel.current, list.current)) {
        e.preventDefault()
        void stopMate(bridge, mateId).catch(() => {})
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function archive() {
    if (mate) setArchiving(true)
  }
  async function archiveNow() {
    setArchiving(false)
    await bridge.api('POST', `/v1/mates/${mateId}/archive`).catch(() => {})
    bridge.hideBox(mateId)
  }

  const [moreOpen, setMoreOpen] = useState(false)
  const more = (act: () => void) => () => {
    setMoreOpen(false)
    act()
  }

  if (!mate) {
    return (
      <div className="box glass">
        <div className="empty">{t('This mate was archived.')}</div>
      </div>
    )
  }

  const name = mate.name ?? `#${mate.number}`
  // The code block builds its theme from a hex colour, so read the tint's value.
  const accent = getComputedStyle(document.documentElement).getPropertyValue(`--tint-${(mate.slot % 9) + 1}`).trim() || undefined
  const live = mate.status === 'running' || mate.status === 'stalled'
  const byId = new Map(messages.map((m) => [m.id, m]))
  const turnsById = new Map(turns.filter((x) => x.ended_at).map((x) => [x.turn, x]))
  const turnOf = (m: MessageView) => (m.role === 'mate' && m.reply_to ? turnsById.get(m.reply_to) : undefined)
  const lastTurn = turns.at(-1)
  const running = lastTurn && !lastTurn.ended_at ? lastTurn : undefined
  const asking = mate.status === 'ask' || pendingAsk(mateId, state.approvals, state.merges, messages) !== null
  const failed = mate.status === 'error'
  // The last turn at the foot of the conversation: its plan and steps while
  // it runs or waits on you, and its plan once it failed before replying.
  const foot = failed
    ? lastTurn?.plan?.length && !messages.some((m) => m.role === 'mate' && m.reply_to === lastTurn.turn)
      ? lastTurn
      : undefined
    : running && (live || asking)
      ? running
      : undefined
  const footPhase: TurnPhase = failed ? 'failed' : asking ? 'asking' : 'working'
  const footAsked = foot ? byId.get(foot.turn) : undefined
  // What the waiting step asks, or what the failed one hit.
  const footNote =
    footPhase === 'asking' && approval
      ? approval.description || `${approval.tool_name} ${approval.input_preview}`
      : footPhase === 'failed'
        ? (foot?.entries.filter((e) => e.kind === 'error').at(-1)?.text ?? messages.filter((m) => m.role === 'system' && m.created_at >= (foot?.started_at ?? 0)).at(-1)?.text)
        : undefined
  const composerField = () => list.current?.querySelector<HTMLElement>('.inline-composer textarea')
  // Answering is the approval card when there is one, else the box's own line.
  const answer = () => {
    if (!approval) return void composerField()?.focus()
    const card = list.current?.closest('.box-stream')?.querySelector<HTMLElement>('.card[role=alertdialog]')
    if (card) {
      const review = card.querySelector<HTMLButtonElement>('.ask-review')
      if (review) flushSync(() => review.click())
      const full = list.current?.closest('.box-stream')?.querySelector<HTMLElement>('.card[role=alertdialog]') ?? card
      full.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      full.querySelector<HTMLButtonElement>('.btn.primary')?.focus()
      return
    }
    bridge.setTarget([{ kind: 'mate', id: mateId }])
    bridge.focusBar()
  }
  // A reply that already streamed live as its turn's draft lands settled
  // (#408), whichever message it answers (#453).
  const writing = foot?.draft?.kind === 'text' && foot.draft.text.trim() ? foot.draft.text : null
  if (foot && writing) {
    drafted.current.set(foot.turn, writing)
    // Only the last few turns' replies can still land.
    if (drafted.current.size > 16) drafted.current.delete(drafted.current.keys().next().value!)
  }
  const fresh = (m: MessageView) => {
    if (m.created_at <= openedAt || played.current.has(m.id)) return false
    return !(m.role === 'mate' && streamedLive(drafted.current.get(replyTurn(turns, m)?.turn ?? ''), m.text))
  }
  // The reply tool's words stay up as the draft until ttyld has the reply
  // (channel/src/activity.ts), which then takes their place.
  const replied = !!writing && messages.some((m) => m.role === 'mate' && m.created_at >= foot!.started_at && streamedLive(writing, m.text))
  const dividers = new Map(sessionDividers(shown, mate.session, sessions).map((d) => [d.at, d]))
  const currentTitle = sessions.find((s) => s.id === mate.session)?.title
  // The header's dim line: what the current session is about, else the mate's role.
  const taskLine = (currentTitle && currentTitle !== 'New session' ? currentTitle : null) ?? mate.role ?? null
  // A global mate works in the project of its current session: say which
  // when it isn't its own.
  const home = mate.workspace ?? 1
  const names = new Map([...wsList.values()].map((w) => [w.n, w.name] as const))
  const projectOf = (s: SessionView) => (s.workspace != null && s.workspace !== home ? projectName(s.workspace, names) : null)
  const away = mate.global && here ? projectOf(here) : null
  // Links and #N in the mate's words: helpers open in the side panel,
  // other mates in their box, the rest on GitHub.
  const parent = mate.parent ? state.mates.find((m) => m.id === mate.parent) : undefined
  const sameWs = state.mates.filter((m) => m.id !== mate.id && m.workspace === mate.workspace)
  // A bare #N: the repository the conversation last named, else the one
  // its pull requests are in, else the workspace's (lib/refs.ts pickRepo).
  const repo = pickRepo(
    messages.filter((m) => m.role === 'mate' || m.role === 'user').map((m) => m.text),
    github,
    guessRepo(mate, [...helpers, ...(parent ? [parent] : [])], sameWs),
  )
  const allMates = [...state.mates, ...state.helpers]
  const nameOf = (id: string) => {
    const c = allMates.find((x) => x.id === id)
    return c ? label(c) : t('a closed mate')
  }
  // A pull request opens as a side panel tab; Mod-click goes to GitHub.
  const openPull = (r: string, n: number, url: string, how?: { meta: boolean }) => {
    if (how?.meta) return void bridge.openUrl(url).catch(() => {})
    showSub(pullTabId(r, n))
  }
  // Surfaces with a backend are available in the panel’s "+" menu.
  const latestPr = [mate, ...helpers].flatMap((m) => m.prs ?? []).at(-1)
  const surfaces: SurfaceBackends = {
    pr: {
      render: (tabId) => (
        <PullPicker
          key={tabId}
          repo={repo ?? latestPr?.repo ?? null}
          onOpen={(r, n) => {
            closeSubTab(tabId)
            showSub(pullTabId(r, n))
          }}
        />
      ),
    },
    linked: { open: () => showSub(DETAILS_TAB) },
    browser: { render: (tabId, visible) => <BrowserSurface key={tabId} bridge={bridge} mate={mateId} tab={tabId} n={home} mates={state.mates} visible={visible} /> },
    terminal: {
      render: (tabId, visible) => (
        <TerminalSurface key={tabId} bridge={bridge} term={terms.find((x) => x.id === termTabs[tabId]) ?? null} visible={visible} focus={takesKeys} />
      ),
      // A tab of its own each time, with a shell of its own.
      open: () => openTerm(),
    },
    files: {
      render: (tabId) => <FilesSurface key={tabId} bridge={bridge} mate={mateId} scope={filesScope} hidden={filesHidden[tabId] === filesScope} />,
      menu: (tabId, close) => (
        <button role="menuitemcheckbox" aria-checked={filesHidden[tabId] === filesScope} onClick={() => {
          close()
          setFilesHidden(({ [tabId]: old, ...rest }) => old === filesScope ? rest : { ...rest, [tabId]: filesScope })
        }}>
          {t('Show hidden files')}
        </button>
      ),
    },
  }
  const openSurface = (kind: SurfaceKind) => {
    const b = surfaces[kind]
    if (b?.open) return b.open()
    if (b?.render) showSub(nextSurfaceTab(subTabs, kind))
  }
  const refs: Refs = {
    hash(n, inRepo) {
      if (!inRepo) {
        const h = helpers.find((x) => x.number === n)
        if (h) return { title: t('Open helper {name} in the side panel', { name: label(h) }), open: () => showSub(h.id) }
      }
      const pr = [mate, ...helpers].flatMap((m) => m.prs ?? []).find((p) => p.number === n && (!inRepo || p.repo === inRepo))
      if (pr) return { title: `${pr.repo}#${pr.number}${pr.title ? `: ${pr.title}` : ''} (${pr.state}). ${t('{mod}-click for GitHub.', { mod: keyLabel('Mod') })}`, open: (how) => openPull(pr.repo, pr.number, pr.url, how) }
      if (!inRepo) {
        if (n === mate.number) return null
        const other = allMates.find((x) => x.number === n)
        if (other) return { title: t('Open {name}', { name: label(other) }), open: () => void bridge.openBox(other.id, { focus: true }).catch(() => {}) }
      }
      const r = inRepo ?? repo
      if (!r) return null
      const url = githubUrl(r, n)
      return { title: t('Open {ref} in the side panel. {mod}-click for GitHub.', { mod: keyLabel('Mod'), ref: `${r}#${n}` }), open: (how) => openPull(r, n, url, how) }
    },
    url(url) {
      if (!/^https:\/\/[^\s]+$/.test(url)) return null
      const gh = githubRef(url)
      if (gh) return { title: `${url}\n${t('Opens in the side panel. {mod}-click for GitHub.', { mod: keyLabel('Mod') })}`, open: (how) => openPull(gh.repo, gh.n, url, how) }
      return { title: url, open: () => void bridge.openUrl(url).catch(() => {}) }
    },
  }
  const footRetry = footAsked?.role === 'user' && footAsked.text ? () => stable.onRetry(footAsked) : undefined
  latest.current = { refs, nameOf, onSpeak, answer, footRetry }
  // The live turn is memoized: a box render that isn't the draft or the
  // mate moving (a keystroke, a card) leaves it be.
  const fc = footCtx.current
  if (fc.base !== taskCtx || fc.note !== footNote) footCtx.current = { base: taskCtx, note: footNote, ctx: { ...taskCtx, note: footNote } }
  const refsKey = [
    repo,
    mate.number,
    ...[mate, ...helpers].flatMap((m) => (m.prs ?? []).map((p) => `${p.repo}#${p.number} ${p.state} ${p.title ?? ''}`)),
    ...allMates.map((m) => `${m.id} ${m.number} ${label(m)}`),
  ].join('\n')
  // The live draft's refs: a new identity only when what links resolve to
  // changes, so its finished pieces don't redraw on every update.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const liveRefs = useMemo<Refs>(() => ({ ...stable.refs }), [stable, refsKey])
  const panelWidth = rowW.current ? clampPanel(panelW, rowW.current) : panelW
  const working = mate.status === 'running' || mate.status === 'stalled'

  return (
    <StepEditsContext.Provider value={stepEdits}>
    <div
      ref={panel}
      className={`box glass pane${ringed ? ' focused' : ''}${isIdle(mate, lastTurn) ? ' idle' : ''}${panelOpen ? ` has-panel dock-${dock}${wide ? ' panel-wide' : ''}` : ''}`}
      style={{ '--mate': tintVar(mate.slot), '--panel-w': `${clampPanel(panelW, rowW.current || 99999)}px` } as React.CSSProperties}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-box={mateId}
      data-expanded={zoomed ? 'true' : undefined}
      data-attached={attached ? 'true' : undefined}
    >
      <div className="hairline" style={{ background: tintVar(mate.slot) }} />
      {sessionsOpen && (
        <Switcher bridge={bridge} mate={mate} sessions={sessions} project={here?.workspace ?? home} projectOf={projectOf} onSwitched={() => setTakesKeys(false)} onClose={() => setSessionsOpen(false)} />
      )}
      <div
        className="box-header"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button, input')) return
          // Attached to the bar in focus mode: it stays put.
          if (attached) return
          // A double-click on the name renames, on the role edits it;
          // anywhere else it expands. (The window drags the tile by its
          // header: views/Window.tsx.)
          if (e.detail === 2 && !(e.target as HTMLElement).closest('.title, .role')) void bridge.toggleExpand(mateId)
        }}
      >
        {/* A running mate's tile shimmers, focused or not: the dither says "running", so the header doesn't. */}
        <Tile mate={mate} n={mate.workspace ?? 1} emoji={false} shimmer={2} host={hostTag(hosts, mate)} />
        {editing ? (
          <input
            autoFocus
            className={`mono name-edit${nameError ? ' bad' : ''}`}
            defaultValue={mate.name ?? ''}
            maxLength={16}
            placeholder={t('name for #{n}', { n: mate.number })}
            aria-label={t('Rename #{n}', { n: mate.number })}
            aria-invalid={!!nameError}
            onFocus={(e) => e.target.select()}
            onChange={() => setNameError(null)}
            onKeyDown={async (e) => {
              if (e.key === 'Escape') return stopEditing()
              if (e.key !== 'Enter') return
              const err = await renameMate(bridge, mate, (e.target as HTMLInputElement).value, state.mates)
              if (err) setNameError(err)
              else stopEditing()
            }}
            onBlur={() => stopEditing()}
          />
        ) : (
          <span
            className="title"
            onDoubleClick={(e) => (e.stopPropagation(), setEditing(true))}
            onContextMenu={(e) => (e.preventDefault(), setEditing(true))}
            title={`${mate.role ? `${mate.role}\n` : ''}${t('Double-click or right-click to rename (or /rename <name>)')}`}
          >
            {mate.name ?? <span className="mono">#{mate.number}</span>}
          </span>
        )}
        {editingRole ? (
          <input
            autoFocus
            className={`role-edit${nameError ? ' bad' : ''}`}
            defaultValue={mate.role ?? ''}
            maxLength={200}
            placeholder={t('what {name} covers', { name: label(mate) })}
            aria-label={t("{name}'s role", { name: label(mate) })}
            aria-invalid={!!nameError}
            onFocus={(e) => (e.target.setSelectionRange(0, 0), (e.target.scrollLeft = 0))}
            onChange={() => setNameError(null)}
            onKeyDown={async (e) => {
              if (e.key === 'Escape') return stopEditing()
              if (e.key !== 'Enter') return
              const role = (e.target as HTMLInputElement).value
              await bridge.api('PATCH', `/v1/mates/${mateId}`, { role }).then(stopEditing, (err) => setNameError(String((err as Error).message ?? err)))
            }}
            onBlur={() => stopEditing()}
          />
        ) : (
          <span className="sessions-anchor task-anchor">
            <button
              className={`task${sessionsOpen ? ' on' : ''}`}
              title={`${taskLine ? `${taskLine}\n` : ''}${t('Sessions ({key}): switch to a saved one, start a new one or pick one up from the backlog', { key: keyLabel('Mod+Shift+S') })}`}
              aria-haspopup="listbox"
              aria-expanded={sessionsOpen}
              // The switcher keeps the keyboard, so a click here closes it instead of reopening it.
              onMouseDown={(e) => sessionsOpen && e.preventDefault()}
              onClick={() => setSessionsOpen((o) => !o)}
            >
              {taskLine ?? t('New session')}
            </button>
          </span>
        )}
        <span className="box-info">
          <TalkHeader bridge={bridge} rows={talkRows.header} mates={talkMates} />
          <RoutineMark bridge={bridge} mate={mate} />
          {mate.suggested_name && !mate.name && (
            <span style={{ display: 'flex', gap: 2 }}>
              <button
                className="suggest"
                onClick={() => bridge.api('PATCH', `/v1/mates/${mateId}`, { name: mate.suggested_name })}
                title={t('Accept this name')}
              >
                {tx('call me {name}?', { name: <span className="mono">{mate.suggested_name}</span> })}
              </button>
              <button
                className="icon-btn"
                aria-label={t('Dismiss name')}
                onClick={() => bridge.api('PATCH', `/v1/mates/${mateId}`, { dismiss_suggestion: true })}
              >
                ×
              </button>
            </span>
          )}
          {mate.status === 'stalled' && <StalledRestart bridge={bridge} mate={mate} />}
          {nameError ? (
            <span className="panel-status error name-error" role="alert" title={nameError}>
              {nameError}
            </span>
          ) : mate.status === 'unreachable' ? (
            <span className="panel-status idle" role="status" title={t('Messages wait on the hub and go out when it is back.')}>
              {offlineLine(hosts, mate)}
            </span>
          ) : (
            mate.status === 'running' && !mate.asleep ? <WorkingStatus mate={mate} /> : <PanelStatus mate={mate} approval={approval} turn={lastTurn} at={mate.status === 'running' ? undefined : 'header'} />
          )}
        </span>
        {/* Everything else a box can do, behind one button that shows under the pointer, so the header keeps to who, what and where. */}
        <HeaderMenu
          open={moreOpen}
          setOpen={(open) => {
            setMoreOpen(open)
            if (!open) {
              setMoveHostOpen(false)
              setMoveError(null)
            }
          }}
          className="box-more"
          label={t('More')}
          title={t('More')}
          button={
            <svg width="15" height="15" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
              <circle cx="2.5" cy="6" r="1.1" />
              <circle cx="6" cy="6" r="1.1" />
              <circle cx="9.5" cy="6" r="1.1" />
            </svg>
          }
        >
          {moveHostOpen ? (
            <>
              <div className="menu-head">{t('Move to host')}</div>
              {moveTargets(hosts, mate).map((h) => (
                <button
                  key={h.id || 'local'}
                  role="menuitem"
                  className="menu-host-row"
                  disabled={!h.online || movingHost}
                  onClick={() => {
                    setMovingHost(true)
                    setMoveError(null)
                    void moveMate(bridge, mateId, h.id)
                      .then((moved) => {
                        setMoreOpen(false)
                        setMoveHostOpen(false)
                        bridge.openBox(moved.id, { focus: true })
                      })
                      .catch((e) => setMoveError(e instanceof Error ? e.message : String(e)))
                      .finally(() => setMovingHost(false))
                  }}
                >
                  <span className={`host-dot${h.online ? ' on' : ''}`} aria-hidden />
                  <span>{h.name}</span>
                  {!h.online && <span className="dim">{t('offline')}</span>}
                </button>
              ))}
              {moveError && <div className="menu-note error">{moveError}</div>}
              <hr />
              <button role="menuitem" disabled={movingHost} onClick={() => (setMoveHostOpen(false), setMoveError(null))}>
                {t('Back')}
              </button>
            </>
          ) : (
            <>
              {(away || mate.branch || (mate.prs ?? []).length > 0) && (
                <>
                  {away && <div className="menu-note">{t('in {project}', { project: away })}</div>}
                  {mate.branch && <div className="menu-note mono" title={t('On {branch} in every repository it has. /branch <name> cuts another.', { branch: mate.branch })}>{mate.branch}</div>}
                  {(mate.prs ?? []).slice(-3).map((pr) => (
                    <button
                      key={`${pr.repo}#${pr.number}`}
                      role="menuitem"
                      className={`menu-pr ${pr.state}`}
                      title={t('Click to open it in the side panel, {mod}-click for GitHub.', { mod: keyLabel('Mod') })}
                      onClick={(e) => (setMoreOpen(false), openPull(pr.repo, pr.number, pr.url, { meta: modDown(e) }))}
                    >
                      <span className="dot" />#{pr.number}
                      {pr.title && <span className="dim">{pr.title}</span>}
                    </button>
                  ))}
                  <hr />
                </>
              )}
              {working && (
                <button role="menuitem" onClick={more(() => void bridge.api('POST', `/v1/mates/${mateId}/stop`).catch(() => {}))}>
                  {t('Stop')} <kbd className="key">{keyLabel('Mod+.')}</kbd>
                </button>
              )}
              <button role="menuitem" onClick={more(() => setEditing(true))}>
                {t('Rename…')}
              </button>
              <button role="menuitem" onClick={more(() => setEditingRole(true))}>
                {t('Edit role…')}
              </button>
              <button
                role="menuitem"
                disabled={!mate.name}
                title={mate.name ? t('A prompt it gets on a schedule or on GitHub events') : t('Name it first: routines find their mate by name')}
                onClick={more(() => void bridge.showManage('workspaces', mate.workspace ?? 1, { mate: mate.name! }))}
              >
                {t('New routine…')}
              </button>
              <button role="menuitem" title={t('{alt}-click: show its folder in Finder.', { alt: keyLabel('Alt') })} onClick={(e) => (setMoreOpen(false), void bridge.openMateFolder(mateId, !e.altKey).catch(() => {}))}>
                {t('Open in editor')}
              </button>
              {multiHost(hosts) && !mate.parent && (
                <button role="menuitem" disabled={mate.status === 'unreachable'} onClick={() => setMoveHostOpen(true)}>
                  {t('Move to host…')}
                </button>
              )}
              <hr />
              {!attached && (
                <button role="menuitem" onClick={more(() => bridge.toggleExpand(mateId))}>
                  {zoomed ? t('Back to its place') : t('Expand over the others')} <kbd className="key">{keyLabel('Mod+Shift+E')}</kbd>
                </button>
              )}
              <button role="menuitem" onClick={more(() => bridge.toggleFocus(mateId))}>
                {attached ? t('Leave focus mode') : t('Focus')} <kbd className="key">{keyLabel('Mod+Shift+F')}</kbd>
              </button>
              <button role="menuitem" onClick={more(() => bridge.hideBox(mateId))}>
                {t('Minimize')} <kbd className="key">{keyLabel('Mod+M')}</kbd>
              </button>
              <hr />
              <button role="menuitem" className="danger" onClick={more(archive)}>
                {t('Archive mate')} <kbd className="key">{keyLabel('Mod+Shift+W')}</kbd>
              </button>
            </>
          )}
        </HeaderMenu>
        <span className="box-views">
          {pane.tabs}
          {!attached && (
            <span className="icon-btn focus-only drag-grip" role="img" aria-label={t('Drag')} title={t('Drag to swap places')}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="9" cy="6" r="1" />
                <circle cx="15" cy="6" r="1" />
                <circle cx="9" cy="12" r="1" />
                <circle cx="15" cy="12" r="1" />
                <circle cx="9" cy="18" r="1" />
                <circle cx="15" cy="18" r="1" />
              </svg>
            </span>
          )}
          <button
            className={`icon-btn side-btn${panelOpen ? ' on' : ''}`}
            aria-label={t('Side panel')}
            aria-pressed={panelOpen}
            title={t('Side panel ({key})', { key: keyLabel('Mod+]') })}
            onClick={toggleSide}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M12 4v16" />
            </svg>
            {/* A terminal a mate opened, with the panel shut: the dot is the only cue (#1086). */}
            {!panelOpen && freshTabs.size > 0 && <span className="tab-dot" aria-label={t('new')} />}
          </button>
          {!attached && (
            <button
              className={`icon-btn focus-only${zoomed ? ' on' : ''}`}
              aria-label={zoomed ? t('Back to its place') : t('Expand over the others')}
              title={`${zoomed ? t('Back to its place') : t('Expand over the others')} (${keyLabel('Mod+Shift+E')})`}
              onClick={() => bridge.toggleExpand(mateId)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
              </svg>
            </button>
          )}
          <button className="icon-btn focus-only" aria-label={t('Close')} title={`${t('Close')} (${keyLabel('Mod+M')})`} onClick={() => bridge.hideBox(mateId)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </span>
        {mateKey != null && (
          <kbd className="box-key" title={t('{key} addresses {name} from anywhere in this project', { key: hint('mate', mateKey - 1)!, name: label(mate) })}>
            {hint('mate', mateKey - 1)}
          </kbd>
        )}
      </div>
      <div className={`box-row${dragging ? ' splitting' : ''}`} ref={row}>
      <div className="box-main">
      <div className="box-stream">

      {/* Helpers and subagents: a quiet line above the conversation, so the panel's foot keeps to its corner. */}
      <SubagentStrip bridge={bridge} agents={subagents} helpers={helpers} open={subActive} onOpen={openSub} />
      <div className="box-body">
      <div className="reading-fade" aria-hidden />
      {quote && !noting && (
        <div className="quote-btns" style={{ left: quote.x, top: Math.max(quote.y - 34, 4) }}>
          <button
            className="quote-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              bridge.quote(mateId, quote.text)
              document.getSelection()?.removeAllRanges()
              setQuote(null)
            }}
          >
            {t('Quote')}
          </button>
          <button
            className="quote-btn"
            title={t('Add a note on this part. Notes go together with your next message.')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setNoting({ ...quote, note: '' })}
          >
            {t('Note')}
          </button>
        </div>
      )}
      {noting && (
        <form
          className="note-pop glass"
          style={{ left: noting.x, top: Math.max(noting.y - 40, 4) }}
          onSubmit={(e) => {
            e.preventDefault()
            bridge.quote(mateId, noting.text, noting.note)
            document.getSelection()?.removeAllRanges()
            setNoting(null)
            setQuote(null)
          }}
        >
          <input
            autoFocus
            value={noting.note}
            placeholder={t('Your note, then ⏎')}
            aria-label={t('Note on the selected text')}
            onChange={(e) => setNoting({ ...noting, note: e.target.value })}
            onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), setNoting(null))}
            onBlur={() => setNoting(null)}
          />
        </form>
      )}
      {/* The conversation scrolls above the line; the line is pinned under it, outside the scroller (#696). */}
      <div className="box-scroll">
      <div className="messages" ref={list} tabIndex={-1}>
        <div className="messages-inner" ref={inner}>
          {shown.length === 0 && waiting.length === 0 && <div className="empty">Say something to {name}.</div>}
          <Rows handle={rows} scroller={list} messages={shown}>
            {(i) => {
              const m = shown[i]!
              return (
                <>
                  {dividers.has(i) && <Divider d={dividers.get(i)!} />}
                  <Message
                    m={m}
                    prev={shown[i - 1]}
                    onFile={stable.onFile}
                    speaking={reading === m.id}
                    onSpeak={stable.onSpeak}
                    accent={accent}
                    fresh={fresh(m)}
                    onPlayed={stable.onPlayed}
                    onOpen={stable.onOpen}
                    asked={m.reply_to ? byId.get(m.reply_to) : undefined}
                    queued={queuedIds.has(m.id)}
                    onQueue={queuedIds.has(m.id) ? (heldIds.has(m.id) ? stable.queueHeld : stable.queue) : undefined}
                    bridge={bridge}
                    refs={stable.refs}
                    refsKey={refsKey}
                    turn={turnOf(m)}
                    asking={asking && !!m.reply_to && m.reply_to === lastTurn?.turn}
                    latest={m.artifact && artifacts.get(m.artifact.id)?.latest}
                    grants={m.artifact && artifacts.get(m.artifact.id)?.grants}
                    comments={m.artifact && comments.get(m.artifact.id)?.filter(isOpen).length}
                    onArtifact={stable.onArtifact}
                    wrapTitle={m.wrap_up ? sessions.find((s) => s.id === m.session)?.title : undefined}
                    nameOf={stable.nameOf}
                    onRetry={stable.onRetry}
                    onRate={stable.onRate}
                    taskCtx={ctxFor(turnOf(m)?.plan, taskCtx)}
                    mates={m.role === 'system' && m.run ? state.mates : m.from ? taskCtx.mates : undefined}
                    live={liveIds.has(m.id)}
                  />
                </>
              )
            }}
          </Rows>
          {dividers.has(shown.length) && <Divider d={dividers.get(shown.length)!} />}
          {foot && (
            <LiveTurn
              key={foot.turn}
              mate={mate}
              turn={foot}
              replied={replied}
              phase={footPhase}
              refs={liveRefs}
              ctx={footCtx.current.ctx}
              busy={mate.busy}
              onCopy={(text) => bridge.copyText(text)}
              onAnswer={stable.onAnswer}
              onRetry={footRetry && stable.onFootRetry}
              onStop={stable.onStop}
            />
          )}
          {/* Running before its turn has started (the message just went out): the phrase alone. */}
          {!foot && <WorkingRow mate={mate} turn={lastTurn} onStop={stable.onStop} />}
          {waiting.map((m) => (
            // Sent for another of its sessions: it waits here, under what
            // the mate does now, and joins the conversation where it moves.
            <div key={m.id} className="waits-for">
              <div className="waits-for-note">
                {t('Waits for “{title}”: {name} moves there once it is idle', {
                  title: sessions.find((s) => s.id === m.session)?.title ?? t('another session'),
                  name,
                })}
              </div>
              <Message
                m={m}
                onFile={stable.onFile}
                speaking={reading === m.id}
                onSpeak={stable.onSpeak}
                accent={accent}
                fresh={fresh(m)}
                onOpen={stable.onOpen}
                queued
                bridge={bridge}
                refs={stable.refs}
                refsKey={refsKey}
                onArtifact={stable.onArtifact}
                nameOf={stable.nameOf}
              />
            </div>
          ))}
          {(() => {
            // Suggested answers show under the latest message while it is
            // still the mate's question.
            if (!options.length) return null
            return (
              <div className="answers">
                {options.map((o, i) => (
                  <button
                    key={o}
                    className="chip answer"
                    title={i < MAX_KEYED ? t('Press {n} here, or {key} in the input bar', { n: i + 1, key: hint('ask-option', i)! }) : undefined}
                    onClick={() => void answerOption(o)}
                  >
                    {i < MAX_KEYED && <kbd className="key">{hint('box-option', i)}</kbd>}
                    {o}
                  </button>
                ))}
              </div>
            )
          })()}
        </div>
      </div>
      {/* One dash per prompt on the left edge: hover to read it, click to go there. */}
      <TurnRail turns={rail} scroller={list} onJump={jump} onScrub={() => follow.current?.release()} running={mate.status === 'running'} />
      {below > 0 && (
        <button type="button" className="new-below" onClick={() => follow.current?.follow()}>
          <span aria-hidden>↓</span> {tn(below, '1 new below', '{n} new below')}
        </button>
      )}
      </div>
      {pane.signIn}
      {/* The approval card answers instead while there is one. */}
      {!approval && <InlineComposer bridge={bridge} mate={mate} working={working} history={prompts} focused={focused} state={state} />}
      </div>

      {archiving && (
        <div className="card">
          <div className="head">{t('Archive {name}?', { name: label(mate) })}</div>
          <div className="why">{t('It saves its memory and leaves the roster. Its sessions are kept.')}</div>
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setArchiving(false)}>
              {t('Cancel')}
            </button>
            <button className="btn primary" autoFocus onClick={() => void archiveNow()}>
              {t('Archive mate')}
            </button>
          </div>
        </div>
      )}
      {mate.status === 'error' && <ErrorCard bridge={bridge} mate={mate} />}
      {mate.status === 'ask' && !approval && mate.status_note?.startsWith('accept the channel') && (
        <div className="card">
          <div className="head">
            <span className="q">?</span>
            {t('{name} needs you to accept the channel', { name })}
          </div>
          <div className="why">{t("Claude Code asks once whether to load ttyl's channel. Accept it in the terminal.")}</div>
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button className="btn primary" onClick={() => bridge.openTerminal(mateId)}>
              {t('Open terminal')}
            </button>
          </div>
        </div>
      )}
      {merges.length > 0 && (
        // A stack of merge asks scrolls on its own, so it never pushes the
        // messages (or the cards past the fold) out of reach.
        <div className="merge-tray">
          {merges.map((m) => (
            <MergeCard key={m.id} bridge={bridge} merge={m} name={name} keys={focused && !approval && m.id === merges[0]?.id} />
          ))}
        </div>
      )}
      {pass && (
        <div className="merge-tray">
          <MemoryPassCard bridge={bridge} pass={pass} name={name} keys={focused && !approval && merges.length === 0} />
        </div>
      )}
      {approval && <ApprovalCard key={approval.id} bridge={bridge} approval={approval} name={name} keys={focused} brief />}
      </div>
      {/* The session, branch and pull requests: a quiet line at the foot, so the header keeps to who and where. */}
      <div className="box-meta">
        {away && (
          <span className="away-chip" title={t("Working in {project}'s session, with its folders and memory. Its own workspace is {home}.", { project: away, home: projectName(home, names) })}>
            {t('in {project}', { project: away })}
          </span>
        )}
        {mate.branch && (
          <span className="branch-chip mono" title={t('On {branch} in every repository it has. /branch <name> cuts another.', { branch: mate.branch })}>
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
              <circle cx="3" cy="2.5" r="1.3" />
              <circle cx="3" cy="9.5" r="1.3" />
              <circle cx="9" cy="4" r="1.3" />
              <path d="M3 3.8v4.4M9 5.3c0 2-2.5 2-6 3" />
            </svg>
            {mate.branch}
          </span>
        )}
        {(mate.prs ?? []).slice(-3).map((pr) => (
          <button
            key={`${pr.repo}#${pr.number}`}
            className={`pr-chip ${pr.state}`}
            title={`${pr.repo}#${pr.number}${pr.title ? `: ${pr.title}` : ''} (${pr.state})${pr.state === 'open' || pr.state === 'draft' ? `. ${t('It settles when this merges.')}` : ''} ${t('Click to open it in the side panel, {mod}-click for GitHub.', { mod: keyLabel('Mod') })}`}
            onClick={(e) => openPull(pr.repo, pr.number, pr.url, { meta: modDown(e) })}
          >
            <span className="dot" />#{pr.number}
          </button>
        ))}
        <PanelCorner bridge={bridge} mate={mate} mic={!approval} returnFocus={() => composerField()?.focus()} />
      </div>
      </div>
      {subActive && (
        <div
          className="sub-split"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('Resize the side panel')}
          aria-valuenow={panelWidth}
          tabIndex={0}
          title={t('Drag to resize. Double-click to reset.')}
          onPointerDown={startSplit}
          onDoubleClick={() => savePanel(PANEL_DEFAULT)}
          onKeyDown={splitKey}
        />
      )}
      {subActive && (
        <SubagentPanel
          width={panelWidth}
          refs={refs}
          bridge={bridge}
          mateId={mateId}
          mateName={label(mate)}
          agents={subagents}
          helpers={helpers}
          approvals={state.approvals}
          renderApproval={(a, who) => <ApprovalCard
              bridge={bridge}
              approval={a}
              name={who}
              keys={focused && !approval}
              onDeny={() => document.getElementById(`helper-note-${a.mate_id}`)?.focus()}
            />}
          artifacts={artifactsShown}
          artTabs={artTabs}
          drafts={drafts}
          onArtTab={(id, next) =>
            setArtTabs((tabs) => {
              const tab = typeof next === 'function' ? tabs[id] && next(tabs[id]) : next
              return tab ? { ...tabs, [id]: tab } : tabs
            })
          }
          comments={comments}
          journal={<JournalTab sessions={sessions} projectOf={projectOf} />}
          crew={<CrewTab bridge={bridge} state={state} workspace={mate?.workspace ?? 1} mate={mateId} on={crewOn} view={crewView} onView={setCrewView} />}
          details={
            <DetailsTab
              bridge={bridge}
              mate={mate}
              folders={folders}
              turns={turns}
              agents={subagents}
              artifacts={artifacts}
              onOpenRef={(r) => openPull(r.repo, r.n, r.url)}
              onOpenArtifact={(a) => openArtifact({ id: a.id, title: a.title, kind: a.kind, version: a.latest })}
              onOpenTask={showSub}
            />
          }
          onOpenArtifact={(a) => openArtifact({ id: a.id, title: a.title, kind: a.kind, version: a.latest })}
          tabs={sim ? [SIM_TAB, ...subTabs] : subTabs}
          active={subActive}
          simulator={sim && <Simulator bridge={bridge} device={sim} branch={mate.branch} mates={state.mates.filter((m) => (m.workspace ?? 1) === (mate.workspace ?? 1))} />}
          dots={freshTabs}
          onPick={(id) => (setSubActive(id), lookedAt(id), setTakesKeys(true))}
          onCloseTab={closeSubTab}
          onClose={() => setSubActive(null)}
          surfaces={surfaces}
          onOpenSurface={openSurface}
          onOpenTab={showSub}
          dock={dock}
          onDock={setDock}
          wide={wide}
          onWide={setWide}
          overflow={(close) => (
            <>
              {!attached && (
                <button role="menuitem" onClick={() => (close(), bridge.toggleExpand(mateId))}>
                  {zoomed ? t('Back to its place') : t('Expand over the others')} <kbd className="key">{keyLabel('Mod+Shift+E')}</kbd>
                </button>
              )}
              <button role="menuitem" onClick={() => (close(), bridge.toggleFocus(mateId))}>
                {attached ? t('Leave focus mode') : t('Focus')} <kbd className="key">{keyLabel('Mod+Shift+F')}</kbd>
              </button>
              <button role="menuitem" onClick={() => (close(), bridge.hideBox(mateId))}>
                {t('Minimize')} <kbd className="key">{keyLabel('Mod+M')}</kbd>
              </button>
            </>
          )}
        />
      )}
      </div>
    </div>
    </StepEditsContext.Provider>
  )
}

/** One click to unstick a stalled mate, before ttyld's own restart. */
function StalledRestart({ bridge, mate }: { bridge: Bridge; mate: MateView }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      className="btn stalled-restart"
      disabled={busy}
      title={t('Start a new session that picks up where this one got stuck')}
      onClick={async () => {
        setBusy(true)
        await bridge.api('POST', `/v1/mates/${mate.id}/restart`, {}).catch(() => {})
        setBusy(false)
      }}
    >
      {t('Restart')}
    </button>
  )
}

function ErrorCard({ bridge, mate }: { bridge: Bridge; mate: MateView }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="card error-card">
      <span className="bang">!</span>
      <span style={{ flex: 1, fontSize: 13 }}>{mate.status_note ?? t('Something went wrong.')}</span>
      <button
        className="btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          await bridge.api('POST', `/v1/mates/${mate.id}/restart`, {}).catch(() => {})
          setBusy(false)
        }}
      >
        {t('Restart')}
      </button>
    </div>
  )
}
