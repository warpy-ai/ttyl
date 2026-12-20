// The Project home (docs/DESKTOP-DESIGN-PLAN.md, H0; canvas frames H1–H12):
// the project's name, its mates and where it runs, a line to the Captain
// that Mod+K pulls inline (H3), then one tab per view of the project. It
// fills the place of the boxes: Mod+P opens it, and a workspace with no
// panel open rests on it. Graph and Lanes are Crew's full view (C2) and the
// run detail (C6); Map is the crew map. Activity is the crew's year, Threads its talks, Board its tasks.

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { CrewFull } from '../components/CrewFull.tsx'
import { CrewMap } from '../components/CrewMap.tsx'
import { HomeActivity } from '../components/HomeActivity.tsx'
import { HomeBoard } from '../components/HomeBoard.tsx'
import { KeysSheet } from '../components/KeysSheet.tsx'
import { CrewOff, LanesShown, mateAvatar } from '../components/Crew.tsx'
import { Threads } from '../components/Threads.tsx'
import { RouterMark } from '../components/TalkIcon.tsx'
import { InlineComposer, PanelCorner } from './InlineComposer.tsx'
import { useRouterChat, type RouterChatLine } from '../lib/routerChat.ts'
import { HOME_TABS, homeTabName, stepTab, type HomeTab } from '../lib/home.ts'
import { hint, keyIndex, matches } from '../lib/keys.ts'
import { runTag, useCrewBoard, useGraphMode, type CrewBoard } from '../lib/crew.ts'
import type { DaemonState } from '../lib/store.ts'
import type { WorkspaceView } from '../lib/types.ts'
import { t, tx } from '../lib/i18n/index.ts'

/** Faces in the header before the rest fold into `+N`. */
const FACES = 6

export function ProjectHome({
  bridge,
  state,
  workspace,
  ws,
  name,
  tab,
  run = null,
  resting = false,
  covered = false,
  style,
}: {
  bridge: Bridge
  state: DaemonState
  workspace: number
  ws: WorkspaceView | undefined
  name: string
  tab: HomeTab
  /** A run's detail (C6), under Graph. */
  run?: string | null
  /** No panel is open, so the home is what the workspace shows: Esc has nothing to go back to, and the bar keeps the keyboard. */
  resting?: boolean
  /** A sheet is over the home: Esc and the tab keys are the sheet's. */
  covered?: boolean
  style?: CSSProperties
}) {
  const root = useRef<HTMLDivElement>(null)
  const askBox = useRef<HTMLDivElement>(null)
  const line = () => askBox.current?.querySelector('textarea')
  const crewOn = !!ws?.crew
  const mates = state.mates.filter((m) => (m.workspace ?? 1) === workspace && m.id !== ws?.retired_lead).sort((a, b) => a.number - b.number)
  const { board } = useCrewBoard(bridge, workspace, tab === 'map')
  // The Graph tab draws mates (H7) or the map's stages; the pick is kept.
  const [graph, setGraph] = useGraphMode()
  // The run picked on the mates graph (C2), held here for the tab row.
  const [picked, setPicked] = useState<{ run: string; tag: string } | null>(null)
  // The map editor's draft (C9): it takes the tab's width, and leaving it unsaved asks first.
  const [mapEditing, setMapEditing] = useState(false)
  const mapDirty = useRef(false)
  const go = (to: HomeTab) => {
    if (to !== tab && mapDirty.current && !window.confirm(t('Discard your changes to the crew map?'))) return
    void bridge.showCrew(null, to)
  }
  const close = () => void bridge.hideCrew().then(() => bridge.focusBar())
  // The keys sheet (H9), over the home: while it is up the home's keys are its.
  const [keys, setKeys] = useState(false)
  const shut = covered || keys

  // ⌃Tab steps the tabs wherever the keyboard is; Esc leaves a run, then the home. A field keeps its Esc.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || shut) return
      if (matches(e, 'home-tab-step')) {
        e.preventDefault()
        go(stepTab(tab, keyIndex(e, 'home-tab-step') === 0 ? 1 : -1))
        return
      }
      // A resting home keeps no Esc of its own, but a run's detail goes back to the graph.
      if (!matches(e, 'home-back') || (resting && !run)) return
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      if (run) void bridge.showCrew(null)
      else close()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [tab, run, resting, shut])
  useEffect(() => void (resting || root.current?.focus()), [])

  // The Captain, inline above the tabs (H3, H4): its chat, said from the shared panel line, answered here.
  const chat = useRouterChat(bridge, workspace)
  const [asking, setAsking] = useState(false)
  // Mod+K pulls it here in place of the palette, wherever the keyboard is in the home or the bar.
  // From its own line Mod+K opens the palette; a box, the Captain's panel and the palette keep theirs.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!matches(e, 'home-captain') || shut || !crewOn) return
      const at = document.activeElement
      if (at?.closest?.('[data-box], .router-panel, .palette-field')) return
      e.preventDefault()
      if (askBox.current?.contains(at)) return bridge.palette(true)
      setAsking(true)
      line()?.focus()
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [shut, crewOn])
  const said = chat.lines ? [...new Set(chat.lines.filter((l) => l.role === 'owner').map((l) => l.text).reverse())].slice(0, 50) : []

  // ⌥1–6 while the home has the keyboard: the bar's ⌥digit answers a question, so the home takes it only here (D2).
  // ? opens the keys sheet; the arrows, J and K walk the tab's list and Enter opens the row (H9).
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (keys || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
    const n = e.nativeEvent
    const i = keyIndex(n, 'home-tab')
    const step = keyIndex(n, 'home-move')
    if (i >= 0) go(HOME_TABS[i]!)
    else if (matches(n, 'keys-sheet')) setKeys(true)
    else if (step >= 0) moveRow(root.current, step % 2 ? 1 : -1)
    else if (!(matches(n, 'home-open') && openRow())) return
    e.preventDefault()
  }
  // Enter on a row: a run in the strip opens its detail (C6), any other row does what its click does.
  const openRow = () => {
    const row = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-row]')
    if (!row || !root.current?.contains(row)) return false
    // The detail takes the strip's place, so the keyboard goes back to the home for its Esc and list keys.
    if (row.dataset.run) void bridge.showCrew(row.dataset.run).then(() => root.current?.focus())
    else row.click()
    return true
  }

  const meta: string[] = [
    ws?.dirs?.[0] ?? ws?.dir ?? t('This Mac'),
    ...(ws?.worktrees ? [t('Worktrees')] : []),
    crewOn ? t('Crew on') : t('Crew off'),
  ]

  return (
    <div className="project-home" style={style} ref={root} tabIndex={-1} role="region" aria-label={t('Project home')} onKeyDown={onKeyDown}>
      <header className="home-head">
        <div className="home-title">
          <h1>{name}</h1>
          <div className="home-faces" aria-label={t('{n} mates', { n: mates.length })}>
            {mates.slice(0, FACES).map((m) => (
              <button key={m.id} type="button" className="home-face" title={m.name || m.role || m.id} onClick={() => void bridge.openBox(m.id, { focus: true })}>
                {mateAvatar(m)}
              </button>
            ))}
            {mates.length > FACES && <span className="dim home-more">+{mates.length - FACES}</span>}
          </div>
        </div>
        <div className="home-meta dim">
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
        {crewOn && (
          <div
            className="home-ask"
            ref={askBox}
            onFocus={() => setAsking(true)}
            onKeyDown={(e) => {
              // Esc puts the Captain away and leaves the keyboard with the home; a menu in the line takes its Esc first.
              if (e.key !== 'Escape' || e.isDefaultPrevented() || !asking) return
              e.preventDefault()
              e.stopPropagation()
              setAsking(false)
              root.current?.focus()
            }}
          >
            <InlineComposer bridge={bridge} captain={{ workspace, busy: chat.busy, say: chat.say }} history={said} focused={asking} placeholder={t('Ask the Captain about {name}, or give the crew work', { name })} />
            <div className="home-ask-foot">
              <RouterMark size={16} />
              <span>{t('Captain')}</span>
              <kbd className="key">{hint('home-captain')}</kbd>
              <PanelCorner bridge={bridge} mate={null} returnFocus={() => line()?.focus()} />
            </div>
          </div>
        )}
        {crewOn && asking && <HomeCaptain lines={chat.lines} busy={chat.busy} error={chat.error} open={() => bridge.showRouter()} />}
        <nav className="home-tabs" role="tablist" aria-label={t('Project views')}>
          {HOME_TABS.map((v, i) => (
            <button key={v} role="tab" aria-selected={v === tab} className={v === tab ? 'on' : ''} title={hint('home-tab', i)} onClick={() => go(v)}>
              {homeTabName(v)}
              {/* The open tab names its key (H1–H8: Map ⌥6). */}
              {v === tab && hint('home-tab', i) && (
                <kbd className="home-tab-key" aria-hidden>
                  {hint('home-tab', i)}
                </kbd>
              )}
            </button>
          ))}
          {tab === 'graph' && crewOn && run && <RunCrumb bridge={bridge} workspace={workspace} run={run} />}
          {tab === 'graph' && crewOn && !run && graph === 'mates' && picked && (
            // C2: the run picked on the mates graph; its tag clears it, back to the mates' switch.
            <span className="home-graph-mode dim">
              {t('Live · run {run} selected', { run: '\u0000' })
                .split('\u0000')
                .flatMap((part, i) => (i ? [<button key={i} type="button" className="on" title={t('Clear the run picked')} onClick={() => setPicked(null)}>{picked.tag}</button>, part] : [part]))}
            </span>
          )}
          {tab === 'graph' && crewOn && !run && !(graph === 'mates' && picked) && (
            <span className="home-graph-mode dim" role="group" aria-label={t('Graph drawing')}>
              {t('Live')} ·{' '}
              <button type="button" className={graph === 'mates' ? 'on' : ''} aria-pressed={graph === 'mates'} onClick={() => setGraph('mates')}>
                {t('mates')}
              </button>{' '}
              ·{' '}
              <button type="button" className={graph === 'stages' ? 'on' : ''} aria-pressed={graph === 'stages'} onClick={() => setGraph('stages')}>
                {t('stages')}
              </button>
            </span>
          )}
          {tab === 'lanes' && crewOn && <LanesShown />}
          {tab === 'map' && <span className="home-tabs-note dim">{t('Who works each stage, and where work goes next')}</span>}
        </nav>
      </header>
      {keys && <KeysSheet close={() => (setKeys(false), root.current?.focus())} />}
      <div className="home-body">
        {tab === 'activity' ? (
          <HomeActivity bridge={bridge} state={state} workspace={workspace} />
        ) : tab === 'graph' || tab === 'lanes' ? (
          <CrewFull bridge={bridge} state={state} workspace={workspace} run={run} name={name} repos={ws?.github?.length ?? 1} covered={covered} tab={tab} graph={graph} pick={picked?.run ?? null} onPick={(r, tag) => setPicked(r && tag ? { run: r, tag } : null)} bare />
        ) : tab === 'threads' ? (
          <Threads bridge={bridge} state={state} workspace={workspace} />
        ) : tab === 'map' && !crewOn ? (
          <CrewOff bridge={bridge} workspace={workspace} on={() => {}} />
        ) : tab === 'map' ? (
          <div className={`home-map${mapEditing ? ' editing' : ''}`}>
            <CrewMap bridge={bridge} workspace={workspace} board={board} mates={mates} onEditing={setMapEditing} onDirty={(d) => (mapDirty.current = d)} />
          </div>
        ) : (
          <HomeBoard bridge={bridge} state={state} workspace={workspace} crewOn={crewOn} />
        )}
      </div>
    </div>
  )
}

/**
 * The Captain's answer to what you just said, in the home (H4): the panel
 * stays closed, and a button opens it for the whole chat.
 */
function HomeCaptain({ lines, busy, error, open }: { lines: RouterChatLine[] | null; busy: boolean; error: string | null; open(): void }) {
  const all = lines ?? []
  const asked = all.map((l) => l.role).lastIndexOf('owner')
  const reply = asked < 0 ? [] : all.slice(asked + 1).filter((l) => l.text)
  return (
    <section className="home-captain" aria-label={t('Captain')} aria-live="polite">
      <div className="home-captain-head">
        <RouterMark size={18} />
        <b>{t('Captain')}</b>
        <span className="dim">{t('· answering here, the panel stays closed')}</span>
      </div>
      {busy ? (
        <p className="dim">{t('The Captain is thinking…')}</p>
      ) : error ? (
        <p className="home-captain-error">{error}</p>
      ) : reply.length ? (
        reply.map((l) => (
          <p key={l.id} className="home-captain-text">
            {l.text}
          </p>
        ))
      ) : (
        <p className="dim">{t('Ask about the crew, or give it work: the answer shows here.')}</p>
      )}
      <div className="home-captain-links">
        <button type="button" className="btn" onClick={open}>
          {t('Open the Captain panel')} <kbd className="key">{hint('router')}</kbd>
        </button>
      </div>
    </section>
  )
}

/** The way back from a run's detail (C6), in place of the Graph's switch: where it is, the run's tag, and Esc. */
function RunCrumb({ bridge, workspace, run }: { bridge: Bridge; workspace: number; run: string }) {
  // The tag is on the board while the run is live; a run that left it is named by its id.
  const [tag, setTag] = useState(run)
  useEffect(() => {
    let live = true
    setTag(run)
    bridge
      .api<CrewBoard>('GET', `/v1/crew/debug?workspace=${workspace}&tail=1`)
      .then((b) => live && setTag(runTag(b, run)))
      .catch(() => {})
    return () => void (live = false)
  }, [bridge, workspace, run])
  return <span className="home-tabs-note home-run-crumb dim">{tx('{tab} › {run} · esc back', { tab: homeTabName('graph'), run: <span className="ink">{tag}</span> })}</span>
}

/**
 * The list keys (H9): the next or the previous row of the tab's list, with
 * the keyboard on it. A row marked `data-row="pick"` (a run in the strip) is
 * picked as the keyboard lands on it, as a click would.
 */
function moveRow(home: HTMLElement | null, by: 1 | -1) {
  const rows = [...(home?.querySelectorAll<HTMLElement>('.home-body [data-row]') ?? [])]
  if (!rows.length) return
  const at = rows.findIndex((r) => r.contains(document.activeElement))
  const next = rows[at < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + by))]!
  next.focus()
  if (next.dataset.row === 'pick') next.click()
}
