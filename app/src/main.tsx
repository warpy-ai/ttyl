import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { getBridge, type Bridge } from './lib/bridge.ts'
import { useDaemon, useTarget } from './lib/store.ts'
import { Bar } from './views/Bar.tsx'
import { Box } from './views/Box.tsx'
import { Desktop } from './views/Desktop.tsx'
import { Pill } from './views/Pill.tsx'
import { Workspaces } from './views/Workspaces.tsx'
import { useActiveWorkspace } from './lib/store.ts'
import { Huddle, useHuddle } from './views/Huddle.tsx'
import { Manage, type ManageTab } from './views/Manage.tsx'
import { Onboarding } from './views/Onboarding.tsx'
import { Window } from './views/Window.tsx'
import { useWindowShortcuts } from './lib/shortcuts.ts'
import './rare.css'
import './styles.css'

// The Tauri shell sets __TTYL__ before the page loads; a browser uses the
// query string (and falls back to the demo desktop).
declare global {
  interface Window {
    __TTYL__?: { view: string; id?: string; expanded?: boolean; tab?: string }
  }
}
const params = new URLSearchParams(location.search)
const boot = window.__TTYL__
if (boot?.id) params.set('id', boot.id)
if (boot?.expanded) params.set('expanded', '1')
if (boot?.tab) params.set('tab', boot.tab)
const view = boot?.view ?? params.get('view') ?? 'demo'

function PillView({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  return <Pill bridge={bridge} state={state} />
}

/** The input bar, with the workspaces beside it. */
function BarView({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [target, setTarget] = useTarget(bridge)
  const [active, setActive] = useActiveWorkspace(state, target)
  return (
    <Bar
      bridge={bridge}
      state={state}
      target={target}
      setTarget={setTarget}
      workspace={active}
      setWorkspace={setActive}
      aside={<Workspaces bridge={bridge} state={state} target={target} setTarget={setTarget} active={active} setActive={setActive} />}
    />
  )
}

function BoxView({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [focused, setFocused] = useState(document.hasFocus())
  useEffect(() => bridge.onFocusChange(setFocused), [bridge])
  // Whether it is expanded comes from the shell, with its place.
  return <Box bridge={bridge} state={state} mateId={params.get('id') ?? ''} focused={focused} />
}

function HuddleView({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const group = useHuddle(bridge)
  return (
    <div style={{ height: '100%', display: 'flex', alignItems: 'flex-end' }}>
      <div style={{ width: '100%' }}>
        <Huddle bridge={bridge} state={state} view={group} />
      </div>
    </div>
  )
}

function ManageView({ bridge }: { bridge: Bridge }) {
  const asked = params.get('tab') ?? ''
  const [tab, setTab] = useState<ManageTab>(
    asked.startsWith('workspace') || asked === 'team'
      ? 'workspaces'
      : asked === 'integrations' || asked === 'apps'
        ? 'apps'
        : asked === 'plugins' || asked === 'skills'
          ? 'skills'
          : asked === 'profiles' || asked === 'voice' || asked === 'phone' || asked === 'about'
          ? asked
          : 'routines',
  )
  const [workspace, setWorkspace] = useState(asked.startsWith('workspace:') ? Number(asked.slice(10)) || 1 : 1)
  useEffect(
    () =>
      bridge.onManage((t, n) => {
        setTab(t)
        if (n) setWorkspace(n)
      }),
    [bridge],
  )
  return (
    <div style={{ height: '100%', padding: 12 }}>
      <Manage bridge={bridge} tab={tab} setTab={setTab} workspace={workspace} setWorkspace={setWorkspace} />
    </div>
  )
}

function OnboardingView({ bridge }: { bridge: Bridge }) {
  return (
    <div style={{ height: '100%', padding: 12 }}>
      <Onboarding bridge={bridge} />
    </div>
  )
}

/** The one window: workspaces, the Inbox and every mate as a session. */
function WindowView({ bridge }: { bridge: Bridge }) {
  return <Window bridge={bridge} initial={params.get('id')} />
}

const VIEWS: Record<string, (p: { bridge: Bridge }) => React.ReactNode> = {
  manage: ManageView,
  onboarding: OnboardingView,
  pill: PillView,
  bar: BarView,
  box: BoxView,
  huddle: HuddleView,
  window: WindowView,
  demo: Desktop,
}

function Root({ bridge, View }: { bridge: Bridge; View: (p: { bridge: Bridge }) => React.ReactNode }) {
  // The one window runs the shortcuts on its own tiles (views/Window.tsx).
  useWindowShortcuts(bridge, view !== 'window')
  return <View bridge={bridge} />
}

getBridge().then((bridge) => {
  const View = VIEWS[view] ?? Desktop
  document.documentElement.dataset.view = view
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Root bridge={bridge} View={View} />
    </StrictMode>,
  )
})
