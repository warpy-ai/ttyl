// The Project home (docs/DESKTOP-DESIGN-PLAN.md, H0; canvas frames H1–H12):
// the project's name, its mates and where it runs, a line to the Captain,
// then one tab per view of the project. It fills the place of the boxes:
// Mod+P opens it, and a workspace with no panel open rests on it. Graph and
// Lanes are Crew's full view (C2) and the run detail (C6); Map is the crew
// map. Activity is the crew's year, Threads its talks, Board its tasks.

import { useEffect, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { CrewFull } from '../components/CrewFull.tsx'
import { CrewMap } from '../components/CrewMap.tsx'
import { HomeActivity } from '../components/HomeActivity.tsx'
import { HomeBoard } from '../components/HomeBoard.tsx'
import { CrewOff, mateAvatar } from '../components/Crew.tsx'
import { Threads } from '../components/Threads.tsx'
import { HOME_TABS, homeTabName, stepTab, type HomeTab } from '../lib/home.ts'
import { hint, keyIndex, matches } from '../lib/keys.ts'
import { useCrewBoard, useGraphMode } from '../lib/crew.ts'
import type { DaemonState } from '../lib/store.ts'
import type { WorkspaceView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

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
  const field = useRef<HTMLInputElement>(null)
  const crewOn = !!ws?.crew
  const mates = state.mates.filter((m) => (m.workspace ?? 1) === workspace && m.id !== ws?.retired_lead).sort((a, b) => a.number - b.number)
  const { board } = useCrewBoard(bridge, workspace, tab === 'map')
  // The Graph tab draws mates (H7) or the map's stages; the pick is kept.
  const [graph, setGraph] = useGraphMode()
  const go = (to: HomeTab) => void bridge.showCrew(null, to)
  const close = () => void bridge.hideCrew().then(() => bridge.focusBar())

  // ⌃Tab steps the tabs wherever the keyboard is; Esc leaves a run, then the home. A field keeps its Esc.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || covered) return
      if (matches(e, 'home-tab-step')) {
        e.preventDefault()
        go(stepTab(tab, keyIndex(e, 'home-tab-step') === 0 ? 1 : -1))
        return
      }
      if (e.key !== 'Escape' || resting) return
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      if (run) void bridge.showCrew(null)
      else close()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [tab, run, resting, covered])
  useEffect(() => void (resting || root.current?.focus()), [])

  // ⌥1–6 while the home has the keyboard: the bar's ⌥digit answers a question, so the home takes it only here (D2).
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return
    const i = keyIndex(e.nativeEvent, 'home-tab')
    if (i < 0) return
    e.preventDefault()
    go(HOME_TABS[i]!)
  }

  // The Captain line: what you say goes to the Captain's chat, which opens to answer.
  const ask = async () => {
    const el = field.current
    const text = el?.value.trim()
    if (!el || !text) return
    el.value = ''
    // On a failure the words go back in the field, to send again.
    if (await bridge.api('POST', `/v1/workspaces/${workspace}/router/chat`, { text }).then(() => true, () => ((el.value = text), false))) bridge.showRouter()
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
          <form className="home-ask" onSubmit={(e) => (e.preventDefault(), void ask())}>
            <input
              ref={field}
              placeholder={t('Ask the Captain about {name}, or give the crew work', { name })}
              aria-label={t('Talk to the Captain')}
            />
            <span className="home-ask-foot dim">
              <span>{t('To the Captain')}</span>
              <kbd className="key">{hint('router')}</kbd>
            </span>
          </form>
        )}
        <nav className="home-tabs" role="tablist" aria-label={t('Project views')}>
          {HOME_TABS.map((v, i) => (
            <button key={v} role="tab" aria-selected={v === tab} className={v === tab ? 'on' : ''} title={hint('home-tab', i)} onClick={() => go(v)}>
              {homeTabName(v)}
            </button>
          ))}
          {tab === 'graph' && crewOn && (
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
        </nav>
      </header>
      <div className="home-body">
        {tab === 'activity' ? (
          <HomeActivity bridge={bridge} state={state} workspace={workspace} />
        ) : tab === 'graph' || tab === 'lanes' ? (
          <CrewFull bridge={bridge} state={state} workspace={workspace} run={run} name={name} repos={ws?.github?.length ?? 1} covered={covered} tab={tab} graph={graph} bare />
        ) : tab === 'threads' ? (
          <Threads bridge={bridge} state={state} workspace={workspace} />
        ) : tab === 'map' && !crewOn ? (
          <CrewOff bridge={bridge} workspace={workspace} on={() => {}} />
        ) : tab === 'map' ? (
          <div className="home-map">
            <CrewMap bridge={bridge} workspace={workspace} board={board} mates={mates} />
          </div>
        ) : (
          <HomeBoard bridge={bridge} state={state} workspace={workspace} crewOn={crewOn} />
        )}
      </div>
    </div>
  )
}
