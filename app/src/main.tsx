import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { getBridge, type Bridge } from './lib/bridge.ts'
import { useDaemon, useTarget } from './lib/store.ts'
import { Bar } from './views/Bar.tsx'
import { Box } from './views/Box.tsx'
import { Desktop } from './views/Desktop.tsx'
import { Dock } from './views/Dock.tsx'
import { Huddle, useHuddle } from './views/Huddle.tsx'
import { Manage, type ManageTab } from './views/Manage.tsx'
import { Onboarding } from './views/Onboarding.tsx'
import { useWindowShortcuts } from './lib/shortcuts.ts'
import './rare.css'
import './styles.css'

// The Tauri shell sets __CLIPPY__ before the page loads; a browser uses the
// query string (and falls back to the demo desktop).
declare global {
  interface Window {
    __CLIPPY__?: { view: string; id?: string; expanded?: boolean; tab?: string }
  }
}
const params = new URLSearchParams(location.search)
const boot = window.__CLIPPY__
if (boot?.id) params.set('id', boot.id)
if (boot?.expanded) params.set('expanded', '1')
if (boot?.tab) params.set('tab', boot.tab)
const view = boot?.view ?? params.get('view') ?? 'demo'

function DockView({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [target, setTarget] = useTarget(bridge)
  return <Dock bridge={bridge} state={state} target={target} setTarget={setTarget} />
}

function BarView({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [target, setTarget] = useTarget(bridge)
  return <Bar bridge={bridge} state={state} target={target} setTarget={setTarget} />
}

function BoxView({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [focused, setFocused] = useState(document.hasFocus())
  const [expanded, setExpanded] = useState(params.get('expanded') === '1')
  useEffect(() => bridge.onFocusChange(setFocused), [bridge])
  useEffect(() => {
    const onResize = () => setExpanded(window.innerWidth >= 700)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return <Box bridge={bridge} state={state} clippyId={params.get('id') ?? ''} focused={focused} expanded={expanded} />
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
  const asked = params.get('tab')
  const [tab, setTab] = useState<ManageTab>(
    asked === 'team' || asked === 'profiles' || asked === 'integrations' || asked === 'voice' || asked === 'about' ? asked : 'routines',
  )
  useEffect(() => bridge.onManage(setTab), [bridge])
  return (
    <div style={{ height: '100%', padding: 12 }}>
      <Manage bridge={bridge} tab={tab} setTab={setTab} />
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

const VIEWS: Record<string, (p: { bridge: Bridge }) => React.ReactNode> = {
  manage: ManageView,
  onboarding: OnboardingView,
  dock: DockView,
  bar: BarView,
  box: BoxView,
  huddle: HuddleView,
  demo: Desktop,
}

function Root({ bridge, View }: { bridge: Bridge; View: (p: { bridge: Bridge }) => React.ReactNode }) {
  useWindowShortcuts(bridge)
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
