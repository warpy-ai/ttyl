import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import type { Bridge, ManageTab } from './bridge.ts'
import type { SpeechEvent } from './speech.ts'
import type { StreamEvent } from './types.ts'
import type { Target } from './routing.ts'
import type { TileInfo } from './tiling.ts'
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
    onEvent: (cb) => sub<StreamEvent>('ttyl://event', cb),
    onConnection: (cb) => sub<boolean>('ttyl://connection', cb),
    setTarget: (targets) => void emit('ttyl://target', targets),
    onTarget: (cb) => sub<Target[]>('ttyl://target', cb),
    openBox: (id, opts) =>
      invoke('open_box', { id, focus: opts?.focus ?? true, expand: opts?.expand ?? false }),
    hideBox: (id) => invoke('hide_box', { id }),
    toggleExpand: (id) => invoke('toggle_expand', { id }),
    boxPanel: (id, open) => invoke('box_panel', { id, open }),
    askClose: (id) => void emit('ttyl://ask-close', id),
    quote: (mateId, text, note) => {
      void emit('ttyl://quote', { mateId, text, ...(note !== undefined ? { note } : {}) })
      void invoke('show_bar')
    },
    onQuote: (cb) => sub<{ mateId: string; text: string; note?: string }>('ttyl://quote', cb),
    palette: () => {
      void emit('ttyl://palette', null)
      void invoke('show_bar')
    },
    onPalette: (cb) => sub<null>('ttyl://palette', () => cb()),
    inbox: () => {
      void emit('ttyl://inbox', null)
      void invoke('show_bar')
    },
    onInbox: (cb) => sub<null>('ttyl://inbox', () => cb()),
    onAskClose: (cb) => sub<string>('ttyl://ask-close', cb),
    toggleFocus: (id) => invoke('toggle_focus', { id }),
    startDrag: () => void getCurrentWindow().startDragging(),
    tileDrag: () => void invoke('tile_drag'),
    tileResize: (edge) => void invoke('tile_resize', { edge }),
    tileRelease: () => void invoke('tile_release'),
    onTile: (cb) => {
      invoke<TileInfo>('tile_info').then(cb, () => {})
      return sub<TileInfo>('ttyl://tile', cb)
    },
    onTileTarget: (cb) => sub<boolean>('ttyl://tile-target', cb),
    showHuddle: () => invoke('show_huddle'),
    hideHuddle: () => invoke('hide_huddle'),
    showBar: () => invoke('show_bar'),
    hideBar: () => invoke('hide_bar'),
    focusBar: () => invoke('show_bar'),
    setHitRegions: (rects) => void invoke('set_hit_regions', { rects }),
    arrangeBoxes: () => invoke('arrange_boxes'),
    minimizeAll: () => invoke('minimize_boxes'),
    gatherBoxes: () => invoke('gather_boxes'),
    setWorkspace: (workspace) => void invoke('set_workspace', { workspace }),
    barDrag: () => void invoke('bar_drag'),
    barHome: () => void invoke('bar_home'),
    cycleBoxes: () => invoke('cycle_boxes'),
    openFile: (id, name, reveal) => invoke('open_file', { id, name, reveal: !!reveal }),
    openTerminal: (mateId) => invoke('open_terminal', { id: mateId }),
    openMateFolder: (mateId, editor) => invoke('open_mate_folder', { id: mateId, editor }),
    onFileDrop: (cb) => {
      let off: (() => void) | null = null
      let dead = false
      getCurrentWebview()
        .onDragDropEvent((e) => {
          const p = e.payload
          if (p.type === 'drop') cb({ kind: 'drop', paths: p.paths })
          else if (p.type === 'leave') cb({ kind: 'leave', paths: [] })
          else cb({ kind: 'over', paths: p.type === 'enter' ? p.paths : [] })
        })
        .then((u) => (dead ? u() : (off = u)))
      return () => {
        dead = true
        off?.()
      }
    },
    onSnapshot: (cb) => sub<string>('ttyl://snapshot', cb),
    onFocusChange: (cb) => {
      let off: (() => void) | null = null
      getCurrentWindow()
        .onFocusChanged((e) => cb(e.payload))
        .then((u) => (off = u))
      return () => off?.()
    },
    showManage: (tab, workspace) =>
      invoke('show_manage', { tab: workspace ? `workspace:${workspace}` : (tab ?? null) }),
    hideManage: () => invoke('hide_manage'),
    onManage: (cb) =>
      sub<string>('ttyl://manage', (t) =>
        t.startsWith('workspace:') ? cb('workspaces', Number(t.slice(10))) : cb(t as ManageTab),
      ),
    openUrl: (url) => invoke('open_url', { url }),
    // pbcopy in the shell: the webview's clipboard API needs focus and a gesture it may not have.
    copyText: (text) => invoke('copy_text', { text }),
    pasteText: () => invoke<string>('paste_text'),
    pickFolder: (start) => invoke('pick_folder', { start: start ?? null }),
    pickFile: (start, extensions) => invoke('pick_file', { start: start ?? null, extensions }),
    inspectFolder: (dir) => invoke('inspect_folder', { dir }),
    readEnvFile: (dir, name) => invoke('read_env_file', { dir, name }),
    voiceSetMode: (mode) => invoke('voice_set_mode', { mode }),
    voicePtt: (down) => invoke('voice_ptt', { down }),
    voiceState: () => invoke('voice_state'),
    voiceSetMates: (names) => invoke('voice_set_mates', { names }),
    voiceWords: () => invoke('voice_words'),
    voiceSetWords: (words) => invoke('voice_set_words', { words }),
    onVoice: (cb) => sub<VoiceEvent>('ttyl://voice', cb),
    speechPrefs: () => invoke('speech_prefs'),
    speechSetPrefs: (prefs) => invoke('speech_set_prefs', { prefs }),
    speechVoices: () => invoke('speech_voices'),
    speechAssigned: () => invoke('speech_assigned'),
    speechRead: (mateId, text, speak) => invoke('speech_read', { mateId, text, speak: speak ?? null }),
    speechPreview: (voice, text) => invoke('speech_preview', { voice, text }),
    speechStop: () => invoke('speech_stop'),
    speechExpect: (msgIds) => invoke('speech_expect', { msgIds }),
    speechKeys: () => invoke('speech_keys'),
    speechSetKey: (provider, key) => invoke('speech_set_key', { provider, key }),
    onSpeech: (cb) => sub<SpeechEvent>('ttyl://speech', cb),
    alertPrefs: () => invoke('alert_prefs'),
    alertSetPrefs: (prefs) => invoke('alert_set_prefs', { prefs }),
    alertTest: () => invoke('alert_test'),
    setLanguage: (choice) => invoke('set_language', { choice }),
    setupStatus: () => invoke('setup_status'),
    tailscaleStatus: () => invoke('setup_tailscale'),
    setupRun: (action) => invoke('setup_run', { action }),
    permissionStatus: (id) => invoke('permission_status', { id }),
    requestPermission: (id) => invoke('request_permission', { id }),
    openPermissionSettings: (id) => invoke('open_permission_settings', { id }),
    setupFinish: () => invoke('setup_finish'),
    showOnboarding: () => invoke('show_onboarding'),
    hideOnboarding: () => invoke('hide_onboarding'),
    termAttach: (id, onData) => {
      let dead = false
      let off: (() => void) | null = null
      listen<{ id: string; data: string; closed: boolean }>('ttyl://term', (e) => {
        if (e.payload.id !== id || dead) return
        if (e.payload.closed) return onData(null)
        onData(Uint8Array.from(atob(e.payload.data), (c) => c.charCodeAt(0)))
      }).then((u) => {
        if (dead) return u()
        off = u
        // Listening first, so the scrollback that arrives first isn't missed.
        invoke('term_attach', { id }).catch(() => onData(null))
      })
      return () => {
        dead = true
        off?.()
        void invoke('term_detach', { id }).catch(() => {})
      }
    },
    termWrite: (id, data) => void invoke('term_write', { id, data }).catch(() => {}),
    showWindow: (mate) => invoke('show_window', { mate: mate ?? null }),
    onFocusSession: (cb) => sub<string>('ttyl://focus-session', cb),
    onFocusBar: (cb) => sub<null>('ttyl://focus-bar', () => cb()),
  }
}
