// Everything the UI needs from the outside world. In the app this is the
// Tauri shell (which talks to ttyld); in a plain browser it is the demo
// daemon, so the design can be previewed and screenshotted without a Mac.

import type { NativeWindow } from './nativeSettings.ts'
import type { HomeTab } from './home.ts'
import type { UpdateBanner, UpdateCheck } from './updates.ts'
import type { BrowserIn, BrowserOut } from './browser.ts'
import type { Pages } from './pages.ts'
import type { CallMode } from './call.ts'
import type { ArtifactRef, Attachment, RouteView, SessionView, StreamEvent } from './types.ts'
import type { MemoryOf } from './roster.ts'
import type { CrewView } from './crew.ts'
import type { Target } from './routing.ts'
import type { VoiceEvent, VoiceMode } from './voice.ts'
import type { AlertPrefs, SpeechEvent, SpeechPrefs, SpeechProvider, VoiceOption } from './speech.ts'

import type { PermissionState, SetupStatus, TailscaleCheck } from './setup.ts'

/** A digit key with Mod: a mate in the current project, or a project. */
export type NumberKey = 'mate' | 'project'

export type ManageTab =
  | 'general'
  | 'workspaces'
  | 'skills'
  | 'routines'
  | 'artifacts'
  | 'profiles'
  | 'look'
  | 'apps'
  | 'voice'
  | 'router'
  | 'phone'
  | 'hosts'
  | 'about'

/** What you can do with a route after it sent its message. */
export type RouteMove = 'undo' | 'reassign'

/** What a box's panel can show from Mod+K: its stream, its terminal, or a new terminal tab. */
export interface SimDevice {
  udid: string
  name: string
}

export type PaneView = 'stream' | 'terminal' | 'new-terminal'

export interface FolderInfo {
  exists: boolean
  git: boolean
  /** `.env`, `.env.local`… in the folder, `.env` first. */
  env_files: string[]
}

/**
 * What the shell asks the one window to show: from the menu bar menu, a
 * notification, ⌥Space or ttyld (windows.rs, `Show`).
 */
export type Show =
  | { kind: 'mate'; id: string; focus: boolean }
  | { kind: 'bar' }
  | { kind: 'setup' }
  | { kind: 'huddle' }
  /** A mate's fresh merge card: only the pill and badge say so; the stand-up opens when asked for. */
  | { kind: 'merge'; mate_id: string }
  | { kind: 'arrange' }

/** A tab of one workspace's settings: its form, its crew map (C8), its routines, or the sessions other agents ran in its folders (#1081). */
export type WorkspaceSection = 'general' | 'crew' | 'routines' | 'sessions'

/** A settings page to open (windows.rs, `SettingsAsk`). */
export interface SettingsAsk {
  /** A page (`general`, `voice`…; old names land on the page that took them over), or `workspace:N`. */
  tab: string
  /** The workspace the Workspaces page shows, and where a new routine goes. */
  workspace?: number
  /** "New routine…": the workspace's routine form, for `mate` if set. */
  schedule?: { mate?: string }
}

/** A call the settings window hands to the main window's stage (`Bridge` methods). */
export interface Forward {
  method: string
  args: unknown[]
}

/** The outside world: the Tauri shell in the app, the demo daemon in a browser. */
export interface Shell {
  readonly demo: boolean
  api<T>(method: string, path: string, body?: unknown): Promise<T>
  /** ttyld stream events, plus `null` when the connection drops. */
  onEvent(cb: (ev: StreamEvent) => void): () => void
  onConnection(cb: (connected: boolean) => void): () => void
  /** Notes a launch step in the shell's timeline (`launch.log`); the demo has none. */
  launchMark?(label: string): void

  setTarget(targets: Target[]): void
  onTarget(cb: (targets: Target[]) => void): () => void

  /** The shell asked the window to show something. */
  onShow(cb: (what: Show) => void): () => void
  /**
   * Opens the settings window on a page, or brings it forward and turns to
   * the page. False where there is no settings window (the browser demo):
   * settings opens as a sheet instead.
   */
  openSettings(ask: SettingsAsk): Promise<boolean>
  /** The settings window was asked for another page. */
  onSettings(cb: (ask: SettingsAsk) => void): () => void
  /** On a Mac, in the settings window: the window's own sidebar and controls (lib/nativeSettings.ts). */
  nativeSettings?: NativeWindow
  /** From the settings window: the main window runs this, coming forward when `show`. */
  toMain(call: Forward, show: boolean): void
  /** In the main window: a call from the settings window. */
  onForward(cb: (call: Forward) => void): () => void
  /** Which mates' sessions and whether the huddle show, so a notification
   * for something already on screen stays quiet. */
  windowShows(mates: string[], huddle: boolean): void

  openFile(id: string, name: string, reveal?: boolean): Promise<void>
  /** Shows a file of a mate's project in Finder; ttyld resolves `root/rest` and refuses one outside its folders (#1088). */
  revealTreeFile(mateId: string, path: string): Promise<void>
  /** Sandboxed artifact-frame HTML for a project Mermaid source. */
  fileDiagram(source: string): Promise<string>
  /** One artifact version's bytes (`GET /v1/artifacts/{id}/v/{version}/raw`). */
  artifactBytes(id: string, version: number): Promise<Uint8Array>
  /** The booted iOS Simulator, if any (src-tauri simulator.rs); always null off a Mac. */
  simulatorState(): Promise<SimDevice | null>
  /** A PNG of the simulator's screen now. */
  simulatorFrame(udid: string): Promise<Uint8Array>
  /** Home and Rotate press the Simulator app's Device menu; Screenshot saves one to the Desktop. */
  simulatorAct(udid: string, action: 'home' | 'rotate' | 'screenshot'): Promise<void>
  /**
   * Copies one artifact version's text, saves it where you pick (false when
   * you cancel), or saves a copy to Downloads and opens it or shows it in Finder.
   */
  artifactFile(id: string, version: number, name: string, action: 'copy' | 'save' | 'open' | 'reveal'): Promise<boolean>
  /**
   * The URL an artifact tab's frame loads a page or a diagram from, good
   * for one load (app/src-tauri/src/artifact_scheme.rs). A reload asks again.
   */
  artifactFrameUrl(id: string, version: number): Promise<string>
  openTerminal(mateId: string): Promise<void>
  /** The mate's folder of worktrees in Finder, or (`editor`) the whole set in the editor. */
  openMateFolder(mateId: string, editor: boolean): Promise<void>
  /** A memory folder in Finder: a mate's own, or a project's (`GET /v1/mates/{id}/memory`). */
  openMemory(of: MemoryOf): Promise<void>
  onFocusChange(cb: (focused: boolean) => void): () => void
  /** The window's own buttons, off a Mac, where it draws its title bar (src-tauri windows.rs). */
  windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<void>
  /**
   * Files dragged from Finder over the window: `over` while hovering,
   * `drop` with their full paths, `leave` when the drag goes away. The demo
   * never sends these; the bar takes HTML drops there instead. `x`/`y` is
   * where the pointer is, in CSS px of the window: a panel takes the drop
   * under it, not the focused one.
   */
  onFileDrop(cb: (ev: { kind: 'over' | 'drop' | 'leave'; paths: string[]; x?: number; y?: number }) => void): () => void
  /** A snapshot taken with both ⇧ keys (or the menu): the saved PNG's path. */
  onSnapshot(cb: (path: string) => void): () => void
  /** Copies a file only the app can read into ttyld's uploads (`POST /v1/uploads`). */
  uploadPath(path: string): Promise<Attachment>

  /** Opens an https URL in the default browser (sign-ins, consoles). */
  openUrl(url: string): Promise<void>
  /** The app's own version (About); ttyld says its own at `GET /v1/version`. */
  appVersion(): Promise<string>
  /** What the GitHub releases feed offers (lib/updates.ts). */
  updateCheck(): Promise<UpdateCheck>
  /** Installs the newer version, then restarts into it. */
  updateInstall(): Promise<void>
  /** Current title-bar update pill state (available to install, or ready to restart). */
  updateBanner(): Promise<UpdateBanner | null>
  /** Restarts into an update already installed in the background. */
  updateRestart(): Promise<void>
  onUpdateBanner(cb: (banner: UpdateBanner | null) => void): () => void
  /** General's "Install updates automatically": a newer version installs at launch. */
  updateAuto(): Promise<{ on: boolean; signed: boolean }>
  updateSetAuto(on: boolean): Promise<void>
  /** About's "Reset this Mac": only the installed app can (app/src-tauri/src/reset.rs). */
  resetReady(): Promise<{ ready: boolean }>
  /** Stops ttyld and the app, wipes ttyl's state and opens the app again. `typed` must be "reset". */
  resetMac(typed: string): Promise<void>
  /** The clipboard's text (Mod+Shift+V: paste a long text inline). */
  pasteText(): Promise<string>
  /** Copies text to the clipboard (a sign-in code). */
  copyText(text: string): Promise<void>

  /** The macOS folder picker; `null` when cancelled. Paths come back as `~/…`. */
  pickFolder(start?: string): Promise<string | null>
  /**
   * The input bar's `+` menu: files and photos (or `folders`) to attach, as
   * full paths like Finder drops; `null` when cancelled or (the demo) when
   * there is no native picker, so the bar falls back to a file input.
   */
  pickFiles(folders: boolean): Promise<string[] | null>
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
  /** The mates of the call on screen, or `[]` once it closes, for "In a call". */
  speechSetCall(mateIds: string[]): Promise<void>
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
   * One fix: `install:claude|tmux` and `sign-in` open Terminal, `agent`
   * installs the launch agent, `model` downloads the speech model (progress
   * arrives as voice `model` events), `key-file:<profile>` opens the
   * profile's API key file in TextEdit.
   */
  setupRun(action: string): Promise<void>
  permissionStatus(id: string): Promise<PermissionState>
  /** Shows the macOS prompt where there is one, or sends a test. */
  requestPermission(id: string): Promise<PermissionState>
  openPermissionSettings(id: string): Promise<void>
  /** Whether setup was never finished (the first run). */
  setupNeeded(): Promise<boolean>
  /** Remembers that setup is done. */
  setupFinish(): Promise<void>
  /**
   * Saves the owner's language choice (`system`, `en`, `pt-BR`), rebuilds
   * the menu bar menu and tells ttyld.
   */
  setLanguage(choice: string): Promise<void>
  /** Whether the OS opens the app when the owner logs in. */
  openAtLogin(): Promise<boolean>
  setOpenAtLogin(on: boolean): Promise<void>
  /** Whether ttyl's crescent shows in the menu bar (General). */
  menuBar(): Promise<boolean>
  setMenuBar(on: boolean): Promise<void>

  /**
   * Attaches to a session terminal: `onData` gets its scrollback, then live
   * output, then `null` once it closes. The returned function detaches;
   * the terminal keeps running in ttyld.
   */
  termAttach(id: string, onData: (bytes: Uint8Array | null) => void): () => void
  /** Keystrokes or pasted text for an attached terminal. */
  termWrite(id: string, data: string): void

  /**
   * Watches workspace `ws`'s shared browser (lib/browser.ts): the page it
   * shows, then each change and frame, then `null` once the view closes.
   * The returned function stops watching; the browser keeps running.
   */
  browserAttach(ws: number, onMsg: (m: BrowserOut | null) => void): () => void
  /** The person's input on a watched browser. */
  browserSend(ws: number, msg: BrowserIn): void
  /**
   * The side panel Browser surface's native pages (lib/pages.ts,
   * src-tauri pages.rs). Null in the browser demo, which has no webviews
   * to lay over the page: the surface says so there.
   */
  readonly pages: Pages | null
}

/**
 * Everything inside the one window: the shell, plus the window's own
 * sessions, sheets and input bar, which lib/stage.ts runs.
 */
export interface Bridge extends Shell {
  openBox(id: string, opts?: { focus?: boolean; expand?: boolean }): Promise<void>
  /** Puts a session away (the mate keeps running). */
  hideBox(id: string): Promise<void>
  toggleExpand(id: string): Promise<void>
  /** A box opened or closed its side panel: its tile grows or shrinks to fit. */
  boxPanel(id: string, open: boolean): Promise<void>
  /** Shows a mate's box with its "Archive this mate?" card (Mod+Shift+W from the input bar, Mod+K "Archive {name}…"). */
  askArchive(id: string): Promise<void>
  /** The box asked to show its archive card: an ask made before the box listens waits for it. */
  onAskArchive(mateId: string, cb: () => void): () => void
  /** Shows a mate's box with its session switcher open (Mod+K "Switch {name}'s session…"). */
  askSessions(id: string): Promise<void>
  /** The box asked to open its switcher: an ask made before the box listens waits for it. */
  onAskSessions(mateId: string, cb: () => void): () => void
  /** Shows a mate's box with its role line open to edit (Mod+K "Set …'s role…", the mate menu). */
  askRole(id: string): Promise<void>
  /** The box asked to edit its role: an ask made before the box listens waits for it. */
  onAskRole(mateId: string, cb: () => void): () => void
  /**
   * Shows a mate's box with this view in its panel (Mod+K "Show terminal",
   * "New terminal"…). `keep` leaves the keyboard where it is, as `/view` in
   * the input bar does: a terminal it shows doesn't take it.
   */
  askView(id: string, view: PaneView, opts?: { keep?: boolean; term?: string }): Promise<void>
  /** The box asked to show a view: an ask made before the box listens waits for it. */
  onAskView(mateId: string, cb: (view: PaneView, keep: boolean, term?: string) => void): () => void
  /** Shows a mate's box with its Crew tab on this view (Mod+K "Crew", "Router chat", C10). */
  askCrew(id: string, view: CrewView): Promise<void>
  /** The box asked to show its Crew tab: an ask made before the box listens waits for it. */
  onAskCrew(mateId: string, cb: (view: CrewView) => void): () => void
  /** Mod+B: open the Inbox column on the window's left, or close it. */
  toggleInboxColumn(): Promise<void>
  /** Mod+0, Mod+K "Router": the router panel, open, with the caret in its field (#663). */
  showRouter(): void
  /** Mod+Shift+E from the router panel, its header button or menu, a double-click on its header: expands it over the boxes, or back to its place (#915). */
  toggleRouterExpand(): void
  /** The router panel's field took the caret Mod+0 asked for. */
  routerFocused(): void
  /** Mod+0 from the router panel: closes it, and the keyboard goes back to the input bar. */
  hideRouter(): void
  /**
   * Pins the Captain of the workspace you are in to its own column on the
   * left, or unpins it: then it is a panel among the others, that tiles,
   * moves, resizes and hides as they do (#1089). Either way it shows.
   */
  toggleRouterPin(): void
  /** The workspaces with Crew on, from the workspace list: the ones with a Captain. */
  setCrewOn(workspaces: number[]): void
  /** The workspaces set to Chat with › Router only with Crew on (R2, #668), from the workspace list. */
  setRouterOnly(workspaces: number[]): void
  /** Router only: back from a peek to the router's chat. */
  hidePeek(): void
  /** A route chip in a box asks the input bar to undo or reassign that route (docs/PROJECTS-PHASE-4.md, 4.5). */
  askRoute(route: RouteView, move: RouteMove): void
  onAskRoute(cb: (ask: { route: RouteView; move: RouteMove }) => void): () => void
  /** A box's session menu or the huddle's run row asks the input bar to pick the mate that gets a session (docs/PROJECTS-PHASE-4.md, 4.7). */
  askReassign(session: SessionView): void
  onAskReassign(cb: (session: SessionView) => void): () => void
  /** Shows a mate's box with its journal open beside the chat (Mod+K, the mate menu). */
  openJournal(id: string): Promise<void>
  /** The box asked to open its journal: an ask made before the box listens waits for it. */
  onOpenJournal(mateId: string, cb: () => void): () => void
  /**
   * Text selected in a mate's reply, quoted into the input bar. With a
   * `note` it waits as a note instead, sent with your next message.
   */
  quote(mateId: string, text: string, note?: string): void
  onQuote(cb: (q: { mateId: string; text: string; note?: string }) => void): () => void
  /** Mod+K: the input bar with the command palette open. */
  palette(open?: boolean): void
  onPalette(cb: (open?: boolean) => void): () => void
  /** Mod+1–Mod+9 (`mate`) or Alt+Mod+1–Alt+Mod+9 (`project`) from anywhere in the window: the input bar acts on it. */
  numberKey(which: NumberKey, n: number): void
  onNumberKey(cb: (which: NumberKey, n: number) => void): () => void
  /** Shows a mate's box with this artifact's tab open beside the chat (Manage's Artifacts). */
  openArtifact(mateId: string, a: ArtifactRef): Promise<void>
  /** The box asked to open an artifact: one asked for before the box listens waits for it. */
  onOpenArtifact(mateId: string, cb: (a: ArtifactRef) => void): () => void
  /** Mod+Shift+F: attach this mate above the input bar and hide the other boxes,
   * or end focus mode. */
  toggleFocus(id: string): Promise<void>
  /** `standup`: the team stand-up as a dialog, rather than the group replies. */
  showHuddle(standup?: boolean): Promise<void>
  hideHuddle(): Promise<void>
  /** `@call`: the workspace's call in place of the boxes; Leave ends it. */
  showCall(mode?: CallMode): Promise<void>
  hideCall(): Promise<void>
  /** The Project home (H0) in place of the boxes, on `tab` (its first tab when unset), and on run `run`'s detail (C6) when set; Esc ends it. */
  showCrew(run?: string | null, tab?: HomeTab): Promise<void>
  hideCrew(): Promise<void>
  focusBar(): Promise<void>
  /** Alt+Mod+A: tile every open box again. */
  arrangeBoxes(): Promise<void>
  /** Alt+Mod+M: put every box away; again, with none showing, bring them back. */
  minimizeAll(): Promise<void>
  /** The workspace the window shows. */
  setWorkspace(n: number): void
  /**
   * Switches to workspace `n` with the boxes it had open when you left it;
   * the first time, every mate in `roster`. The workspace you leave keeps
   * its boxes for when you come back.
   */
  showWorkspace(n: number, roster: string[]): Promise<void>
  /** Mod+`: focus the next open box. */
  cycleBoxes(): Promise<void>
  /**
   * Settings, in its own window (a sheet in the browser demo). `schedule` opens workspace
   * `workspace`'s routine form: for `mate`, fixed (a mate's "New routine…"),
   * or for any of its mates (the workspace's "New routine…"). `section`
   * `crew` opens that workspace's Crew map tab (C8).
   */
  showManage(tab?: ManageTab, workspace?: number, schedule?: { mate?: string }, section?: WorkspaceSection): Promise<void>
  hideManage(): Promise<void>
  /** Setup, as a sheet over the sessions (first run, "Setup…"). */
  showOnboarding(): Promise<void>
  hideOnboarding(): Promise<void>
  /** The import sheet (Mod+K "Import projects…"). */
  showImport(): Promise<void>
  hideImport(): Promise<void>
  /** The project view of project `n`, the current one by default (Mod+P, docs/PROJECTS-PHASE-6.md, 6.3). */
  showProject(n?: number): Promise<void>
  hideProject(): Promise<void>
}

let shell: Shell | null = null

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export async function getShell(): Promise<Shell> {
  if (shell) return shell
  shell = isTauri()
    ? (await import('./bridge-tauri.ts')).createTauriBridge()
    : (await import('./demo.ts')).createDemoBridge()
  return shell
}
