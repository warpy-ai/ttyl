import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Bridge, ManageTab } from './bridge.ts'
import type { StreamEvent } from './types.ts'
import type { Target } from './routing.ts'
import type { VoiceEvent } from './voice.ts'

function sub<T>(event: string, cb: (payload: T) => void): () => void {
  let off: (() => void) | null = null
  let dead = false
  listen<T>(event, (e) => cb(e.payload)).then((u) => {
    if (dead) u()
    else off = u
  })
  return () => {
    dead = true
    off?.()
  }
}

export function createTauriBridge(): Bridge {
  return {
    demo: false,
    api: (method, path, body) => invoke('api', { method, path, body: body ?? null }),
    onEvent: (cb) => sub<StreamEvent>('clippy://event', cb),
    onConnection: (cb) => sub<boolean>('clippy://connection', cb),
    setTarget: (targets) => void emit('clippy://target', targets),
    onTarget: (cb) => sub<Target[]>('clippy://target', cb),
    openBox: (id, opts) =>
      invoke('open_box', { id, focus: opts?.focus ?? true, expand: opts?.expand ?? false }),
    hideBox: (id) => invoke('hide_box', { id }),
    toggleExpand: (id) => invoke('toggle_expand', { id }),
    startDrag: () => void getCurrentWindow().startDragging(),
    showHuddle: () => invoke('show_huddle'),
    hideHuddle: () => invoke('hide_huddle'),
    showBar: () => invoke('show_bar'),
    hideBar: () => invoke('hide_bar'),
    focusBar: () => invoke('show_bar'),
    setHitRegions: (rects) => void invoke('set_hit_regions', { rects }),
    arrangeBoxes: () => invoke('arrange_boxes'),
    minimizeAll: () => invoke('minimize_boxes'),
    cycleBoxes: () => invoke('cycle_boxes'),
    openFile: (id, name, reveal) => invoke('open_file', { id, name, reveal: !!reveal }),
    openTerminal: (clippyId) => invoke('open_terminal', { id: clippyId }),
    onFocusChange: (cb) => {
      let off: (() => void) | null = null
      getCurrentWindow()
        .onFocusChanged((e) => cb(e.payload))
        .then((u) => (off = u))
      return () => off?.()
    },
    showManage: (tab) => invoke('show_manage', { tab: tab ?? null }),
    hideManage: () => invoke('hide_manage'),
    onManage: (cb) => sub<ManageTab>('clippy://manage', cb),
    openUrl: (url) => invoke('open_url', { url }),
    voiceSetMode: (mode) => invoke('voice_set_mode', { mode }),
    voicePtt: (down) => invoke('voice_ptt', { down }),
    voiceState: () => invoke('voice_state'),
    onVoice: (cb) => sub<VoiceEvent>('clippy://voice', cb),
    setupStatus: () => invoke('setup_status'),
    setupRun: (action) => invoke('setup_run', { action }),
    permissionStatus: (id) => invoke('permission_status', { id }),
    requestPermission: (id) => invoke('request_permission', { id }),
    openPermissionSettings: (id) => invoke('open_permission_settings', { id }),
    setupFinish: () => invoke('setup_finish'),
    showOnboarding: () => invoke('show_onboarding'),
    hideOnboarding: () => invoke('hide_onboarding'),
  }
}
