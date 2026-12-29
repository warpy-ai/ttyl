import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import type { BrowserOut } from './browser.ts'
import type { PageEvent } from './pages.ts'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import type { Forward, SettingsAsk, Shell, Show } from './bridge.ts'
import type { SpeechEvent } from './speech.ts'
import type { StreamEvent } from './types.ts'
import type { Target } from './routing.ts'
import type { UpdateBanner } from './updates.ts'
import type { VoiceEvent } from './voice.ts'
import { runMenuKey } from './menuKey.ts'
import type { NativeAct, NativeWindow } from './nativeSettings.ts'

/**
 * Hears `event` emitted to every window, or with `mine` only what is sent
 * to this one. `ready` runs once it listens.
 */
function sub<T>(event: string, cb: (payload: T) => void, mine = false, ready?: () => void): () => void {
  let off: (() => void) | null = null
  let dead = false
  const heard = (e: { payload: T }) => cb(e.payload)
  ;(mine ? getCurrentWindow().listen<T>(event, heard) : listen<T>(event, heard)).then((u) => {
    if (dead) u()
    else {
      off = u
      ready?.()
    }
  })
  return () => {
    dead = true
    off?.()
  }
}

/** Browser attachment ids; from the clock, so a reloaded page doesn't reuse one still closing. */
let nextAttach = Date.now()

/** Set by the shell where the settings window draws its own controls (windows.rs). */
const drawsSettings = () => (globalThis as { __TTYL_NATIVE_SETTINGS__?: boolean }).__TTYL_NATIVE_SETTINGS__ === true

const nativeSettings: NativeWindow = {
  show: (view) => void invoke('settings_show', { view: JSON.stringify(view) }).catch(() => {}),
  onAct: (cb) => sub<NativeAct>('ttyl://settings-act', cb, true),
}

export function createTauriBridge(): Shell {
  // Menu bar items replay their shortcut here (lib/menuKey.ts).
  sub<string>('ttyl://menu-key', (accel) => void runMenuKey(accel), true)
  return {
    demo: false,
    api: (method, path, body) => invoke('api', { method, path, body: body ?? null }),
    onEvent: (cb) => sub<StreamEvent>('ttyl://event', cb),
    onConnection: (cb) => sub<boolean>('ttyl://connection', cb),
    launchMark: (label) => void invoke('launch_mark', { label }).catch(() => {}),
    setTarget: (targets) => void emit('ttyl://target', targets),
    onTarget: (cb) => sub<Target[]>('ttyl://target', cb),
    onShow: (cb) => sub<Show>('ttyl://show', cb, true),
    openSettings: (ask) => invoke('open_settings', { ask }).then(() => true),
    // A page asked while this one loaded was sent before it listened.
    onSettings: (cb) =>
      sub<SettingsAsk>('ttyl://settings', cb, true, () =>
        invoke<SettingsAsk | null>('settings_asked').then((ask) => ask && cb(ask), () => {}),
      ),
    ...(drawsSettings() ? { nativeSettings } : {}),
    toMain: (call, show) => void invoke('to_main', { call, show }).catch(() => {}),
    onForward: (cb) => sub<Forward>('ttyl://forward', cb, true),
    windowShows: (mates, huddle) => void invoke('window_shows', { mates, huddle }).catch(() => {}),
    openFile: (id, name, reveal) => invoke('open_file', { id, name, reveal: !!reveal }),
    revealTreeFile: (mateId, path) => invoke('reveal_tree_file', { id: mateId, path }),
    fileDiagram: (source) => invoke('file_diagram', { source }),
    artifactBytes: async (id, version) => new Uint8Array(await invoke<ArrayBuffer>('artifact_bytes', { id, version })),
    simulatorState: () => invoke('simulator_state'),
    simulatorFrame: async (udid) => new Uint8Array(await invoke<ArrayBuffer>('simulator_frame', { udid })),
    simulatorAct: (udid, action) => invoke('simulator_act', { udid, action }),
    artifactFile: (id, version, name, action) => invoke('artifact_file', { id, version, name, action }),
    artifactFrameUrl: (id, version) => invoke('artifact_frame_url', { id, version }),
    openTerminal: (mateId) => invoke('open_terminal', { id: mateId }),
    openMateFolder: (mateId, editor) => invoke('open_mate_folder', { id: mateId, editor }),
    openMemory: (of) => invoke('open_memory', of),
    onFileDrop: (cb) => {
      let off: (() => void) | null = null
      let dead = false
      getCurrentWebview()
        .onDragDropEvent((e) => {
          const p = e.payload
          if (p.type === 'leave') return cb({ kind: 'leave', paths: [] })
          // wry reports physical px on Windows but AppKit points (already CSS px) on macOS, so only
          // Windows divides by the scale. Dividing on a Retina Mac halved the position (#741).
          const k = /Windows/i.test(navigator.userAgent) ? window.devicePixelRatio : 1
          const at = { x: p.position.x / k, y: p.position.y / k }
          if (p.type === 'drop') cb({ kind: 'drop', paths: p.paths, ...at })
          else cb({ kind: 'over', paths: p.type === 'enter' ? p.paths : [], ...at })
        })
        .then((u) => (dead ? u() : (off = u)))
      return () => {
        dead = true
        off?.()
      }
    },
    onSnapshot: (cb) => sub<string>('ttyl://snapshot', cb),
    uploadPath: (path) => invoke('upload_path', { path }),
    onFocusChange: (cb) => {
      let off: (() => void) | null = null
      getCurrentWindow()
        .onFocusChanged((e) => cb(e.payload))
        .then((u) => (off = u))
      return () => off?.()
    },
    windowControl: async (action) => {
      const w = getCurrentWindow()
      // Close only hides it, as the desktop's own button did (windows.rs).
      await (action === 'minimize' ? w.minimize() : action === 'maximize' ? w.toggleMaximize() : w.close())
    },
    openUrl: (url) => invoke('open_url', { url }),
    appVersion: () => getVersion(),
    updateCheck: () => invoke('update_check'),
    updateInstall: () => invoke('update_install'),
    updateBanner: () => invoke('update_banner'),
    updateRestart: () => invoke('update_restart'),
    onUpdateBanner: (cb) => sub<UpdateBanner | null>('ttyl://update-banner', cb),
    updateAuto: () => invoke('update_auto'),
    updateSetAuto: (on) => invoke('update_set_auto', { on }),
    resetReady: () => invoke('reset_ready'),
    resetMac: (typed) => invoke('reset_mac', { typed }),
    // pbcopy in the shell: the webview's clipboard API needs focus and a gesture it may not have.
    copyText: (text) => invoke('copy_text', { text }),
    pasteText: () => invoke<string>('paste_text'),
    pickFolder: (start) => invoke('pick_folder', { start: start ?? null }),
    pickFiles: (folders) => invoke('pick_files', { folders }),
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
    speechSetCall: (mateIds) => invoke('speech_set_call', { mateIds }),
    speechKeys: () => invoke('speech_keys'),
    speechSetKey: (provider, key) => invoke('speech_set_key', { provider, key }),
    onSpeech: (cb) => sub<SpeechEvent>('ttyl://speech', cb),
    alertPrefs: () => invoke('alert_prefs'),
    alertSetPrefs: (prefs) => invoke('alert_set_prefs', { prefs }),
    alertTest: () => invoke('alert_test'),
    setLanguage: (choice) => invoke('set_language', { choice }),
    openAtLogin: () => invoke('open_at_login'),
    setOpenAtLogin: (on) => invoke('set_open_at_login', { on }),
    menuBar: () => invoke('menu_bar'),
    setMenuBar: (on) => invoke('set_menu_bar', { on }),
    setupStatus: () => invoke('setup_status'),
    tailscaleStatus: () => invoke('setup_tailscale'),
    setupRun: (action) => invoke('setup_run', { action }),
    permissionStatus: (id) => invoke('permission_status', { id }),
    requestPermission: (id) => invoke('request_permission', { id }),
    openPermissionSettings: (id) => invoke('open_permission_settings', { id }),
    setupNeeded: () => invoke('setup_needed'),
    setupFinish: () => invoke('setup_finish'),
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
    browserAttach: (ws, onMsg) => {
      let dead = false
      let off: (() => void) | null = null
      // Tells this attachment's messages from an older one's still closing.
      const id = nextAttach++
      listen<{ ws: number; id: number; data: string; closed: boolean }>('ttyl://browser', (e) => {
        if (e.payload.ws !== ws || e.payload.id !== id || dead) return
        if (e.payload.closed) return onMsg(null)
        try {
          onMsg(JSON.parse(e.payload.data) as BrowserOut)
        } catch {
          // a message this build doesn't know
        }
      }).then((u) => {
        if (dead) return u()
        off = u
        invoke('browser_attach', { ws, id }).catch(() => dead || onMsg(null))
      })
      return () => {
        dead = true
        off?.()
        void invoke('browser_detach', { ws, id }).catch(() => {})
      }
    },
    browserSend: (ws, msg) => void invoke('browser_send', { ws, msg: JSON.stringify(msg) }).catch(() => {}),
    pages: {
      open: (id, url, r) => invoke('page_open', { id, url, ...r }),
      place: (id, r) => invoke('page_place', { id, ...r }),
      hide: (id) => invoke('page_hide', { id }),
      navigate: (id, url) => invoke('page_navigate', { id, url }),
      go: (id, to) => invoke('page_go', { id, to }),
      close: (id) => invoke('page_close', { id }),
      screenshot: (id) => invoke('page_screenshot', { id }),
      onEvent: (cb) => {
        let off: (() => void) | null = null
        let dead = false
        listen<PageEvent>('ttyl://page', (e) => cb(e.payload)).then((u) => (dead ? u() : (off = u)))
        return () => {
          dead = true
          off?.()
        }
      },
    },
  }
}
