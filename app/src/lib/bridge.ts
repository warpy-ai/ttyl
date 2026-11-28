// Everything the UI needs from the outside world. In the app this is the
// Tauri shell (which talks to ttyld); in a plain browser it is the demo
// daemon, so the design can be previewed and screenshotted without a Mac.

import type { StreamEvent } from './types.ts'
import type { Target } from './routing.ts'
import type { VoiceEvent, VoiceMode } from './voice.ts'
import type { AlertPrefs, SpeechEvent, SpeechPrefs, SpeechProvider, VoiceOption } from './speech.ts'

import type { PermissionState, SetupStatus, TailscaleCheck } from './setup.ts'
import type { Edge, TileInfo } from './tiling.ts'

export type ManageTab =
  | 'workspaces'
  | 'skills'
  | 'routines'
  | 'profiles'
  | 'apps'
  | 'voice'
  | 'phone'
  | 'about'

export interface FolderInfo {
  exists: boolean
  git: boolean
  /** `.env`, `.env.local`… in the folder, `.env` first. */
  env_files: string[]
}

export interface HitRect {
  x: number
  y: number
  width: number
  height: number
}

export interface Bridge {
  readonly demo: boolean
  api<T>(method: string, path: string, body?: unknown): Promise<T>
  /** ttyld stream events, plus `null` when the connection drops. */
  onEvent(cb: (ev: StreamEvent) => void): () => void
  onConnection(cb: (connected: boolean) => void): () => void

  /** The sticky target, shared by every window. */
  setTarget(targets: Target[]): void
  onTarget(cb: (targets: Target[]) => void): () => void

  openBox(id: string, opts?: { focus?: boolean; expand?: boolean }): Promise<void>
  /** Hides a box (it stays open as its dock icon). */
  hideBox(id: string): Promise<void>
  toggleExpand(id: string): Promise<void>
  /** A box opened or closed its side panel: its place grows or shrinks to fit. */
  boxPanel(id: string, open: boolean): Promise<void>
  /** Asks a mate's box to show its "Close this mate?" card (⌘⇧W from the input bar). */
  askClose(id: string): void
  /**
   * Text selected in a mate's reply, quoted into the input bar. With a
   * `note` it waits as a note instead, sent with your next message.
   */
  quote(mateId: string, text: string, note?: string): void
  onQuote(cb: (q: { mateId: string; text: string; note?: string }) => void): () => void
  /** ⌘K from any ttyl window: shows the input bar with the command palette open. */
  palette(): void
  onPalette(cb: () => void): () => void
  /** ⌘0 from any ttyl window: shows the input bar with the inbox open (or closes it). */
  inbox(): void
  onInbox(cb: () => void): () => void
  onAskClose(cb: (id: string) => void): () => void
  /** ⌘⇧F: attach this mate above the input bar and hide the other boxes,
   * or end focus mode. */
  toggleFocus(id: string): Promise<void>
  startDrag(): void
  /** A box's header was pressed: the box follows the pointer, and letting
   * go over another box swaps their places. */
  tileDrag(): void
  /** An edge between two boxes was pressed: the split follows the pointer. */
  tileResize(edge: Edge): void
  /** The mouse button went up after `tileDrag` or `tileResize`. */
  tileRelease(): void
  /** This box's place: which edges it can drag and whether it is expanded. */
  onTile(cb: (tile: TileInfo) => void): () => void
  /** Another box is being dragged over this one (a drop swaps them). */
  onTileTarget(cb: (on: boolean) => void): () => void
  showHuddle(): Promise<void>
  hideHuddle(): Promise<void>
  showBar(): Promise<void>
  hideBar(): Promise<void>
  focusBar(): Promise<void>
  /** The dock is click-through outside these rectangles. */
  setHitRegions(rects: HitRect[]): void
  /** ⌥⌘A: tile every open box. */
  arrangeBoxes(): Promise<void>
  /** ⌥⌘M: hide every box; again, with none showing, bring them back. */
  minimizeAll(): Promise<void>
  /** ⌥⌘G: pull this workspace's boxes to the bar's screen; again, send them back. */
  gatherBoxes(): Promise<void>
  /** The workspace the bar shows, for ⌥⌘G. */
  setWorkspace(n: number): void
  /** The bar's grip was pressed: the bar follows the pointer to any screen. */
  barDrag(): void
  /** Double-click on the grip: the bar follows the macOS Dock again. */
  barHome(): void
  /** ⌘`: focus the next open box. */
  cycleBoxes(): Promise<void>
  openFile(id: string, name: string, reveal?: boolean): Promise<void>
  openTerminal(mateId: string): Promise<void>
  /** The mate's folder of worktrees in Finder, or (`editor`) the whole set in the editor. */
  openMateFolder(mateId: string, editor: boolean): Promise<void>
  onFocusChange(cb: (focused: boolean) => void): () => void
  /**
   * Files dragged from Finder over this window: `over` while hovering,
   * `drop` with their full paths, `leave` when the drag goes away. The demo
   * never sends these; the bar takes HTML drops there instead.
   */
  onFileDrop(cb: (ev: { kind: 'over' | 'drop' | 'leave'; paths: string[] }) => void): () => void
  /** A snapshot taken with both ⇧ keys (or the menu): the saved PNG's path. */
  onSnapshot(cb: (path: string) => void): () => void

  /** The routines, profiles, integrations and voice panel. */
  showManage(tab?: ManageTab, workspace?: number): Promise<void>
  hideManage(): Promise<void>
  /** Fires when the panel is asked to show a tab. */
  onManage(cb: (tab: ManageTab, workspace?: number) => void): () => void
  /** Opens an https URL in the default browser (sign-ins, consoles). */
  openUrl(url: string): Promise<void>
  /** The clipboard's text (⌘⇧V: paste a long text inline). */
  pasteText(): Promise<string>
  /** Copies text to the clipboard (a sign-in code). */
  copyText(text: string): Promise<void>

  /** The macOS folder picker; `null` when cancelled. Paths come back as `~/…`. */
  pickFolder(start?: string): Promise<string | null>
  /** The macOS file picker for one of these extensions; `null` when cancelled. */
  pickFile(start: string | undefined, extensions: string[]): Promise<string | null>
  /** Whether a folder exists, is a git checkout, and which `.env` files it has. */
  inspectFolder(dir: string): Promise<FolderInfo>
  /** One of those `.env` files, as text. */
  readEnvFile(dir: string, name: string): Promise<string>

  /** Off, push-to-talk or open mic. Loads (or downloads) the model first. */
  voiceSetMode(mode: VoiceMode): Promise<void>
  /** Starts (down) or ends a push-to-talk hold. */
  voicePtt(down: boolean): Promise<void>
  voiceState(): Promise<{ mode: VoiceMode; live: boolean }>
  /** The open mates' names, so speech recognition spells them right. */
  voiceSetMates(names: string[]): Promise<void>
  /** Your own words for speech recognition (Voice & alerts). */
  voiceWords(): Promise<string[]>
  voiceSetWords(words: string[]): Promise<string[]>
  onVoice(cb: (ev: VoiceEvent) => void): () => void

  /** Voice output (docs/DESIGN.md, "Voice output"). */
  speechPrefs(): Promise<SpeechPrefs>
  speechSetPrefs(prefs: SpeechPrefs): Promise<void>
  /** Voices for the current provider, best first. */
  speechVoices(): Promise<VoiceOption[]>
  /** The voice each open mate speaks with now, by mate id. */
  speechAssigned(): Promise<[string, string | null][]>
  /** Reads one message aloud now, whatever the mode. */
  speechRead(mateId: string, text: string, speak?: string): Promise<void>
  speechPreview(voice: string | null, text: string): Promise<void>
  speechStop(): Promise<void>
  /** Marks messages the owner said out loud, so replies can talk back. */
  speechExpect(msgIds: string[]): Promise<void>
  /** Which cloud providers have a key in the Keychain. */
  speechKeys(): Promise<Record<'openai' | 'elevenlabs', boolean>>
  /** Saves a provider key to the Keychain; an empty key removes it. */
  speechSetKey(provider: Exclude<SpeechProvider, 'system'>, key: string): Promise<void>
  onSpeech(cb: (ev: SpeechEvent) => void): () => void

  /** Which notifications to show. */
  alertPrefs(): Promise<AlertPrefs>
  alertSetPrefs(prefs: AlertPrefs): Promise<void>
  /** Shows a sample notification. */
  alertTest(): Promise<void>
  /** First-run setup: tools, the background service, sign-in status. */
  setupStatus(): Promise<SetupStatus>
  /** Just the Tailscale part of the setup status. */
  tailscaleStatus(): Promise<TailscaleCheck>
  /**
   * One fix: `install:claude|tmux|bun` and `sign-in` open Terminal, `agent`
   * installs the launch agent, `model` downloads the speech model (progress
   * arrives as voice `model` events), `key-file:<profile>` opens the
   * profile's API key file in TextEdit.
   */
  setupRun(action: string): Promise<void>
  permissionStatus(id: string): Promise<PermissionState>
  /** Shows the macOS prompt where there is one, or sends a test. */
  requestPermission(id: string): Promise<PermissionState>
  openPermissionSettings(id: string): Promise<void>
  /** Remembers that setup is done, closes the window and shows the bar. */
  setupFinish(): Promise<void>
  showOnboarding(): Promise<void>
  /**
   * Saves the owner's language choice (`system`, `en`, `pt-BR`), rebuilds
   * the menu bar menu, tells ttyld and reloads the other windows.
   */
  setLanguage(choice: string): Promise<void>
  hideOnboarding(): Promise<void>

  /**
   * Attaches to a session terminal: `onData` gets its scrollback, then live
   * output, then `null` once it closes. The returned function detaches;
   * the terminal keeps running in ttyld.
   */
  termAttach(id: string, onData: (bytes: Uint8Array | null) => void): () => void
  /** Keystrokes or pasted text for an attached terminal. */
  termWrite(id: string, data: string): void
  /** The one ttyl window (⌘0 from the menu bar), on a mate's session when given. */
  showWindow(mate?: string): Promise<void>
  /** Another window asked the one window to show a mate's session. */
  onFocusSession(cb: (mate: string) => void): () => void
  /** ⌥Space (or a torn-off box) asked the one window's bar for the keyboard. */
  onFocusBar(cb: () => void): () => void
}

let bridge: Bridge | null = null

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export async function getBridge(): Promise<Bridge> {
  if (bridge) return bridge
  bridge = isTauri()
    ? (await import('./bridge-tauri.ts')).createTauriBridge()
    : (await import('./demo.ts')).createDemoBridge()
  return bridge
}

/** Synchronous access once `getBridge` has resolved (after startup). */
export function useBridgeSync(): Bridge {
  if (!bridge) throw new Error('bridge not ready')
  return bridge
}
