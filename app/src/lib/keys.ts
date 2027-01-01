// Every shortcut ttyl has, once (docs/PROJECTS-PHASE-6.md, "One table for
// keys"). Handlers match a key press by id with `matches`, palette rows take
// their hint from here, and `bun run keys:spec` writes docs/SPEC.md's table.
//
// It is also the one place that knows the desktop. A key is written
// `Alt+Mod+A`: Mod is ⌘ on a Mac and Ctrl on Linux and Windows, where Super
// belongs to the desktop. `keyLabel` spells a key the way the platform does
// (⌥⌘A, Ctrl+Alt+A) and `modDown` reads the mod key off an event, so no
// other file spells ⌘ or reads `metaKey`.

import { t } from './i18n/index.ts'
import { HOME_TABS, homeTabName } from './home.ts'

/** The desktop ttyl runs on. */
export type Platform = 'mac' | 'linux' | 'windows'

/** The platform a navigator reports: its `platform`, else its user agent. */
export function platformOf(nav: { platform?: string; userAgent?: string } | undefined): Platform {
  const s = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`
  if (/Mac|iPhone|iPad/.test(s)) return 'mac'
  if (/Win/.test(s)) return 'windows'
  return 'linux'
}

/** The platform this page runs on, fixed for its life. */
export let platform: Platform = platformOf(globalThis.navigator)

/** For tests, and the browser preview: switch the platform. */
export function setPlatformForTests(p: Platform) {
  platform = p
}

/** Whether the mod key is down: ⌘ on a Mac, Ctrl elsewhere. Works for clicks too. */
export function modDown(e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>): boolean {
  return platform === 'mac' ? e.metaKey : e.ctrlKey
}

const MODIFIERS = ['Ctrl', 'Alt', 'Shift'] as const
const MAC_GLYPHS: Record<string, string> = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '⏎', Backspace: '⌫', Tab: '⇥' }

/**
 * A key as this platform spells it. On a Mac `Alt+Mod+A` is ⌥⌘A, in the
 * order written; elsewhere it is Ctrl+Alt+A, modifiers in that order. A
 * modifier alone (`Mod`, for "Mod-click") is ⌘ or Ctrl, and with a
 * trailing `+` (`Mod+`, before a word like "number") ⌘ or Ctrl+.
 */
export function keyLabel(k: string): string {
  const parts = k.split('+').map((p) => (p === 'Space' ? t('Space') : p))
  if (platform === 'mac') return parts.map((p) => MAC_GLYPHS[p] ?? p).join('')
  const named = new Set(parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)))
  const last = parts[parts.length - 1]!
  const key = last === 'Mod' || (MODIFIERS as readonly string[]).includes(last) ? [] : [last]
  return [...MODIFIERS.filter((m) => named.has(m)), ...key].join('+')
}

/**
 * Where a key works. Scopes nest: `global` holds the window, the window
 * holds the rest, and a sheet, a menu or the open stack is the innermost.
 */
export const SCOPES = {
  global: { parent: null, where: 'Anywhere on the Mac' },
  window: { parent: 'global', where: 'The window' },
  bar: { parent: 'window', where: 'The input bar' },
  ask: { parent: 'bar', where: 'The input bar, with a question or an approval waiting' },
  proposal: { parent: 'bar', where: 'The input bar, with a proposed mate on the card' },
  menu: { parent: 'bar', where: 'The input bar’s @ or / menu' },
  box: { parent: 'window', where: 'The focused box' },
  sessions: { parent: 'box', where: 'A box’s session switcher' },
  panel: { parent: 'box', where: 'A side panel, with the keyboard in it' },
  terminal: { parent: 'panel', where: 'A side panel’s terminal tab' },
  card: { parent: 'window', where: 'An approval, merge or memory card' },
  captain: { parent: 'window', where: 'The Captain panel' },
  palette: { parent: 'window', where: 'The command palette' },
  huddle: { parent: 'window', where: 'The huddle' },
  'sheet:import': { parent: 'window', where: 'The import sheet' },
  'sheet:manage': { parent: 'window', where: 'Settings' },
  'sheet:setup': { parent: 'window', where: 'Setup' },
  'sheet:project': { parent: 'window', where: 'The project view' },
  home: { parent: 'window', where: 'The Project home' },
  'sheet:keys': { parent: 'window', where: 'The keys sheet' },
  board: { parent: 'home', where: 'A thread on the Project home’s Board, with the keyboard on its row' },
  drawer: { parent: 'box', where: 'A Crew drawer, with the keyboard in it' },
  wheel: { parent: 'window', where: 'The open steer wheel' },
  'crew-wheel': { parent: 'wheel', where: 'The Captain’s steer wheel' },
} as const satisfies Record<string, { parent: string | null; where: string }>

export type Scope = keyof typeof SCOPES

export interface KeyDef {
  id: string
  /** Modifiers (Mod, Ctrl, Alt, Shift) then the key, joined by `+`. Letters and digits match the physical key. */
  keys: readonly string[]
  scope: Scope
  /** SPEC's words for what it does. */
  label: string
  /** The outer entry whose key this one reuses here. */
  shadows?: string
  /** The palette row (its id, or its id's prefix before `:`) that does the same and shows the key. */
  palette?: string
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
const digits = (mod = '') => DIGITS.map((d) => mod + d)

export const KEYS = [
  // ---- anywhere: the shell registers these (app/src-tauri/src/lib.rs) ----
  { id: 'summon', scope: 'global', keys: ['Alt+Space'], label: 'The global hotkey: bring the window forward with the caret in the input bar, from anywhere; again (while it has the keyboard) to hide it' },
  { id: 'talk', scope: 'global', keys: ['Ctrl+Alt+Space'], label: 'Push to talk: record while held' },
  { id: 'voice-mode', scope: 'global', keys: ['Alt+Mod+V'], label: 'Switch between open mic and push to talk' },

  // ---- the window ----
  { id: 'focus-bar', scope: 'window', keys: ['Mod+L'], label: 'From a box or the huddle: back to the input bar' },
  { id: 'palette', scope: 'window', keys: ['Mod+K'], label: 'The command palette over the input bar (mates, workspaces, boxes, settings and every / command)' },
  { id: 'mate', scope: 'window', keys: digits('Mod+'), label: 'The current project’s mate on that key: Mod+1 is its lead, then its own mates by number, then the global mates invited in. Opens its box and puts the caret in the input bar. Hold Mod to see each key in the current tab’s card', palette: 'talk' },
  { id: 'project', scope: 'window', keys: digits('Alt+Mod+'), label: 'Switch to the 1st to 9th project in the list; deleting one moves the rest up', palette: 'ws' },
  { id: 'router', scope: 'window', keys: ['Mod+0'], label: 'The Captain panel, pinned leftmost while Crew is on: opens it with the caret in its field; again from the panel to close it. Where Crew is off, the team stand-up dialog', palette: 'router-panel' },
  { id: 'chat-with', scope: 'window', keys: ['Mod+Shift+0'], label: 'Switch this workspace between Mates and Captain and Captain only; Captain only turns Crew on', palette: 'chat-with' },
  { id: 'inbox-column', scope: 'window', keys: ['Mod+B'], label: 'The Inbox column: every workspace’s mates by what they need; again to close it', palette: 'inbox-column' },
  { id: 'arrange', scope: 'window', keys: ['Alt+Mod+A'], label: 'Arrange the boxes', palette: 'arrange' },
  { id: 'minimize-all', scope: 'window', keys: ['Alt+Mod+M'], label: 'Minimize every box; again to bring them back', palette: 'minimize-all' },
  { id: 'cycle', scope: 'window', keys: ['Mod+`'], label: 'The next box', palette: 'cycle' },

  // ---- the input bar ----
  { id: 'send', scope: 'bar', keys: ['Enter'], label: 'Send' },
  { id: 'newline', scope: 'bar', keys: ['Shift+Enter'], label: 'A new line' },
  { id: 'bar-target', scope: 'bar', keys: ['Tab', 'Shift+Tab'], label: 'In the workspace bar: the next or the previous target (Captain, All mates, @call, @unhinged)' },
  { id: 'background', scope: 'bar', keys: ['Mod+Enter'], label: 'With text in the input bar: send it to the background. Nothing opens, an open box of that mate tucks away and the bar is free again' },
  { id: 'steer', scope: 'bar', keys: ['Alt+Enter'], label: 'Send to a busy mate as a steer: it joins the running turn instead of queueing (see [Stopping and the queue](#stopping-and-the-queue))' },
  { id: 'paste-inline', scope: 'bar', keys: ['Mod+Shift+V'], label: 'Paste inline, however long (a long `Mod+V` paste goes as a text file)' },
  { id: 'attach-files', scope: 'bar', keys: ['Mod+U'], label: 'Add files or photos to the next message (the `+` menu)' },
  { id: 'stash', scope: 'bar', keys: ['Mod+S'], label: 'Stash the draft; on an empty field, bring the newest back' },
  { id: 'new', scope: 'bar', keys: ['Mod+N'], label: 'New conversation (clear the target)' },
  { id: 'stop', scope: 'bar', keys: ['Mod+.'], label: 'Stop what the addressed mate is doing (see [Stopping and the queue](#stopping-and-the-queue))' },
  { id: 'route-undo', scope: 'bar', keys: ['Mod+Z'], label: 'With the field empty, for 30 seconds after a routed send: undo its route (the text comes back to the field). Otherwise Mod+Z undoes typing', palette: 'route-undo' },
  { id: 'route-reassign', scope: 'bar', keys: ['Mod+R'], label: 'With the field empty, for 30 seconds after a routed send: reassign it to a mate you pick (1–9 or a name, then ⏎)', palette: 'route-reassign' },
  { id: 'history', scope: 'bar', keys: ['↑', '↓'], label: 'In an empty input bar: your earlier prompts to the addressed mate, newest first (with no mate addressed, what this bar sent)' },
  { id: 'edit-queued', scope: 'bar', keys: ['Alt+↑'], label: 'Take the newest queued message back into the input bar to edit' },
  { id: 'clear', scope: 'bar', keys: ['Esc'], label: 'Clear the field, then the target, then hide the huddle and leave the call' },
  { id: 'untarget', scope: 'bar', keys: ['Backspace'], label: 'On an empty field: drop the last target' },
  { id: 'addressed-keyboard', scope: 'bar', keys: ['Mod+J'], label: 'Move the keyboard to the addressed mate’s box, so arrows, Page Up/Down and Space scroll its messages' },
  { id: 'addressed-minimize', scope: 'bar', keys: ['Mod+M'], label: 'Minimize the addressed mate’s box to the dock' },
  { id: 'addressed-hide', scope: 'bar', keys: ['Mod+W'], label: 'Hide the addressed mate’s box (the mate keeps running in the dock)' },
  { id: 'addressed-expand', scope: 'bar', keys: ['Mod+Shift+E'], label: 'Expand or shrink the addressed mate’s box' },
  { id: 'addressed-focus', scope: 'bar', keys: ['Mod+Shift+F'], label: 'Focus mode on the addressed mate’s box' },
  { id: 'addressed-archive', scope: 'bar', keys: ['Mod+Shift+W'], label: 'Archive the addressed mate, with the keyboard on the confirmation in its box' },
  { id: 'addressed-sessions', scope: 'bar', keys: ['Mod+Shift+S'], label: 'The addressed mate’s session switcher, in its box: `Mod+1` then `Mod+Shift+S` switches the lead’s session' },
  { id: 'ask-option', scope: 'ask', keys: digits('Alt+'), label: 'Answer the addressed mate’s question with that option' },
  { id: 'ask-yes', scope: 'ask', keys: ['Mod+Enter'], shadows: 'background', label: 'On an empty field: open the approval’s card to allow it, or merge' },
  { id: 'ask-no', scope: 'ask', keys: ['Mod+Backspace'], label: 'On an empty field: deny the approval, or send the merge back' },
  { id: 'proposal-accept', scope: 'proposal', keys: ['Enter'], shadows: 'send', label: 'On an empty field: start the proposed mate' },
  { id: 'proposal-give', scope: 'proposal', keys: DIGITS, label: 'On an empty field: give the message to mate 1 to 9 instead' },
  { id: 'proposal-reassign', scope: 'proposal', keys: ['Mod+R'], shadows: 'route-reassign', label: 'On an empty field: give the message to a mate you pick by name' },
  { id: 'proposal-back', scope: 'proposal', keys: ['Esc'], shadows: 'clear', label: 'On an empty field: put the proposal back' },
  { id: 'menu-move', scope: 'menu', keys: ['↑', '↓'], shadows: 'history', label: 'Move in the menu' },
  { id: 'menu-pick', scope: 'menu', keys: ['Enter', 'Tab'], shadows: 'send, bar-target', label: 'Pick the option' },
  { id: 'menu-close', scope: 'menu', keys: ['Esc'], shadows: 'clear', label: 'Shut the menu and keep what you typed' },

  // ---- a box ----
  { id: 'box-to-bar', scope: 'box', keys: ['Mod+J'], label: 'Back to the input bar' },
  { id: 'box-minimize', scope: 'box', keys: ['Mod+M'], label: 'Minimize the box to the dock' },
  { id: 'box-hide', scope: 'box', keys: ['Mod+W'], label: 'Hide the box (the mate keeps running in the dock)' },
  { id: 'box-expand', scope: 'box', keys: ['Mod+Shift+E'], label: 'Expand or shrink the box' },
  { id: 'box-focus', scope: 'box', keys: ['Mod+Shift+F'], label: 'Focus mode' },
  { id: 'box-archive', scope: 'box', keys: ['Mod+Shift+W'], label: 'Archive the mate: it leaves the roster after a confirmation in the box (the box shows its conversation tab for it), and its sessions are kept. Also ⌥-click the box’s ×, right-click its dock icon → Archive mate…, or Mod+K “Archive {name}…”' },
  { id: 'box-archive-cancel', scope: 'box', keys: ['Esc'], label: 'While the archive confirmation shows: keep the mate. While the mate works: stop it' },
  { id: 'box-sessions', scope: 'box', keys: ['Mod+Shift+S'], label: 'The session switcher: New session, this mate’s sessions and the project’s backlog, typed to filter; again to close it' },
  { id: 'box-option', scope: 'box', keys: [...DIGITS, ...digits('Alt+')], label: 'Answer the mate’s question with that option' },
  { id: 'box-side-next', scope: 'box', keys: ['Mod+]'], label: 'Open the side panel, or move to the next subagent' },
  { id: 'box-side-close', scope: 'box', keys: ['Mod+['], label: 'Close the side panel' },
  { id: 'panel-toggle', scope: 'box', keys: ['Alt+Mod+B'], label: 'Open or close the side panel, a mate’s or the Captain’s. Its tabs are kept' },
  { id: 'panel-wide', scope: 'box', keys: ['Alt+Mod+E'], label: 'The side panel over the whole conversation, or back. Closed, it opens that way' },
  { id: 'panel-reopen', scope: 'box', keys: ['Mod+Shift+T'], label: 'Bring back the side panel tab you closed last' },
  { id: 'box-terminal', scope: 'box', keys: ['Mod+T'], label: 'A new terminal tab. With the side panel open and the keyboard outside its terminal: the + menu, where a letter opens each surface', palette: 'new-terminal' },
  { id: 'steer-open', scope: 'box', keys: ['Mod+;'], label: 'In a panel’s line: open the steer wheel to set its mate’s permission, effort and model in one go (on the Captain’s line: its model, or tab for the crew’s bounds)' },
  { id: 'box-tab', scope: 'box', keys: ['Ctrl+Tab', 'Ctrl+Shift+Tab'], label: 'The next or the previous tab' },
  { id: 'panel-tab-close', scope: 'panel', keys: ['Mod+W'], shadows: 'box-hide', label: 'Close the tab in front, or the tabs you picked with Shift-click. The last one closes the panel' },
  { id: 'panel-leave', scope: 'panel', keys: ['Esc'], shadows: 'box-archive-cancel', label: 'Let go of the picked tabs; where the panel lies over a narrow conversation, close it' },
  { id: 'panel-launch', scope: 'panel', keys: ['↑', '↓', 'Enter'], label: 'With no tab open: move through what the panel can open, and open it. Each row’s letter opens it too' },
  { id: 'terminal-close', scope: 'terminal', keys: ['Mod+Shift+W'], shadows: 'box-archive', label: 'Close the terminal' },
  { id: 'sessions-move', scope: 'sessions', keys: ['↑', '↓'], label: 'Move between rows' },
  { id: 'sessions-group', scope: 'sessions', keys: ['Tab', 'Shift+Tab'], label: 'The next or the previous group: New session, this mate’s sessions, the backlog' },
  { id: 'sessions-resume', scope: 'sessions', keys: ['Enter'], label: 'Start a new session, resume one of this mate’s, or pick a backlog session up into this mate. The input bar takes the keyboard after' },
  { id: 'sessions-reassign', scope: 'sessions', keys: ['→'], label: 'With the caret at the end of the filter: reassign one of this mate’s sessions to another mate' },
  { id: 'sessions-close', scope: 'sessions', keys: ['Esc'], shadows: 'box-archive-cancel', label: 'Close the switcher' },

  // ---- cards, the palette and the sheets ----
  { id: 'card-yes', scope: 'card', keys: ['Mod+Enter'], label: 'Allow, merge or accept' },
  { id: 'card-no', scope: 'card', keys: ['Mod+Backspace'], label: 'Deny, send back or reject' },
  { id: 'consult-stop', scope: 'captain', keys: ['Esc'], label: 'While the Captain asks a mate: stop asking it. The Captain goes on without the answer' },
  { id: 'bounce-action', scope: 'captain', keys: ['Alt+1', 'Alt+2', 'Alt+3'], label: 'On the newest bounce card: open the run, give it to the mate it names, or pause it' },
  { id: 'palette-move', scope: 'palette', keys: ['↑', '↓'], label: 'Move between actions' },
  { id: 'palette-run', scope: 'palette', keys: ['Enter'], label: 'Run the action' },
  { id: 'palette-close', scope: 'palette', keys: ['Esc'], label: 'Close the palette' },
  { id: 'pick', scope: 'palette', keys: DIGITS, label: 'In a roster (reassign, pick up), on an empty field: that mate' },
  { id: 'huddle-close', scope: 'huddle', keys: ['Esc'], label: 'Close the huddle or the team stand-up' },
  { id: 'import-move', scope: 'sheet:import', keys: ['↑', '↓'], label: 'Move between projects' },
  { id: 'import-tick', scope: 'sheet:import', keys: ['Space'], label: 'Tick or untick the project' },
  { id: 'import-all', scope: 'sheet:import', keys: ['Mod+A', 'Ctrl+A'], label: 'Tick every project' },
  { id: 'import-send', scope: 'sheet:import', keys: ['Enter'], label: 'Import the ticked projects' },
  { id: 'import-close', scope: 'sheet:import', keys: ['Esc'], label: 'Close the sheet' },
  { id: 'manage-close', scope: 'sheet:manage', keys: ['Esc'], label: 'Close settings' },
  { id: 'settings-close', scope: 'sheet:manage', keys: ['Mod+W'], label: 'Close the settings window' },
  { id: 'setup-close', scope: 'sheet:setup', keys: ['Esc'], label: 'Close the permissions panel, else setup' },
  { id: 'setup-page', scope: 'sheet:setup', keys: ['←', '→'], label: 'The previous or the next page' },

  // ---- the project view (docs/PROJECTS-PHASE-6.md, 6.3) ----
  { id: 'project-view', scope: 'window', keys: ['Mod+P'], label: 'The Project home: the project’s header and Captain line, then Activity, Threads, Graph, Lanes, Board, Map and Prototypes', palette: 'home' },
  { id: 'home-tab', scope: 'home', keys: ['Alt+1', 'Alt+2', 'Alt+3', 'Alt+4', 'Alt+5', 'Alt+6', 'Alt+7'], label: 'Go to that tab of the Project home, in order' },
  { id: 'home-captain', scope: 'home', keys: ['Mod+K'], shadows: 'palette', label: 'The Captain, inline above the tabs, in place of the palette; again from its line, the palette' },
  { id: 'home-tab-step', scope: 'home', keys: ['Ctrl+Tab', 'Ctrl+Shift+Tab'], label: 'The next or the previous tab of the Project home' },
  { id: 'home-move', scope: 'home', keys: ['↑', '↓', 'K', 'J'], label: 'Move through the tab’s list: Threads’ rows, Activity’s mates, the Board’s tasks, the runs under Graph and Lanes' },
  { id: 'home-open', scope: 'home', keys: ['Enter'], label: 'Open the row: a thread or a mate in its box, a run in its detail' },
  { id: 'home-back', scope: 'home', keys: ['Esc'], label: 'From a run’s detail, back to its tab; else close the Project home' },
  { id: 'keys-sheet', scope: 'home', keys: ['?'], label: 'The keys sheet, outside a text field' },
  { id: 'board-action', scope: 'board', keys: ['Alt+1', 'Alt+2', 'Alt+3'], shadows: 'home-tab', label: 'The picked Board thread’s actions, in the order its pills show them: Peek and Release on a claim; Retry, Continue without it and Cancel the run on a blocked task' },
  { id: 'keys-close', scope: 'sheet:keys', keys: ['Esc', '?'], label: 'Close the keys sheet' },
  { id: 'drawer-view', scope: 'drawer', keys: ['Alt+1', 'Alt+2', 'Alt+3', 'Alt+4'], shadows: 'box-option', label: 'Go to that view of the drawer: Graph, Lanes, Stream, Feed' },
  { id: 'drawer-home', scope: 'drawer', keys: ['Mod+P'], shadows: 'project-view', label: 'The drawer’s view on the Project home' },
  { id: 'project-column', scope: 'sheet:project', keys: ['Tab', 'Shift+Tab'], label: 'The next or the previous column' },
  { id: 'project-move', scope: 'sheet:project', keys: ['↑', '↓'], label: 'Move between rows. Typing filters the column: every word must match the title, the agent or the mate' },
  { id: 'project-enter', scope: 'sheet:project', keys: ['Enter'], label: 'Roster: open the mate’s box. Backlog: pick the mate that picks it up (1–9 or a name). Sessions: open it in its mate’s box, resuming it' },
  { id: 'project-pick', scope: 'sheet:project', keys: DIGITS, label: 'Backlog, with no filter typed: the mate on that key picks the session up' },
  { id: 'project-lead', scope: 'sheet:project', keys: ['Mod+Shift+L'], label: 'Roster: make the mate the project’s lead' },
  { id: 'project-invite', scope: 'sheet:project', keys: ['Mod+I'], label: 'Roster: invite a global mate (1–9 or a name)' },
  { id: 'project-remove', scope: 'sheet:project', keys: ['Mod+Backspace'], label: 'Roster: remove the guest from the project (its sessions there are kept)' },
  { id: 'project-new', scope: 'sheet:project', keys: ['Mod+N'], label: 'Start a new mate in the project' },
  { id: 'project-reassign', scope: 'sheet:project', keys: ['Mod+R'], label: 'Sessions: reassign the session to a mate you pick (1–9 or a name)' },
  { id: 'project-routes', scope: 'sheet:project', keys: ['Mod+Y'], label: 'Routing history: each message sent to the project and who got it, or back to the columns' },
  { id: 'wheel-ring', scope: 'wheel', keys: ['↑', '↓'], label: 'The next or the previous ring: permission, provider, model, effort. ↑ sets the ring you leave; effort is skipped where the provider takes none' },
  { id: 'wheel-option', scope: 'wheel', keys: ['←', '→'], label: 'The previous or the next option on the ring, skipping what can’t be chosen. Typing on the provider or the model ring filters it. In crew mode: move the nearer end of the range' },
  { id: 'wheel-far-end', scope: 'crew-wheel', keys: ['Shift+←', 'Shift+→'], label: 'In crew mode: move the other end of the range' },
  { id: 'wheel-toggle', scope: 'crew-wheel', keys: ['Space', 'Shift+Space'], label: 'In crew mode: allow or drop the provider on the provider ring, or the model on the model ring; with Shift, its whole provider' },
  { id: 'wheel-crew', scope: 'crew-wheel', keys: ['Tab'], label: 'On the Captain’s wheel: switch between this chat and the crew' },
  { id: 'wheel-set', scope: 'wheel', keys: ['Enter'], label: 'Set all four and close; in crew mode, post the bounds to the Captain’s chat' },
  { id: 'wheel-leave', scope: 'wheel', keys: ['Esc'], label: 'Close the wheel; nothing changes' },
  { id: 'project-close', scope: 'sheet:project', keys: ['Esc'], label: 'Close the project view' },
] as const satisfies readonly KeyDef[]

// Typechecked against the source tuple on every app build and CI typecheck.
type DuplicateKeyId<Entries extends readonly KeyDef[], Seen extends string = never> =
  number extends Entries['length'] ? 'KEYS must remain a tuple'
    : Entries extends readonly [infer First extends KeyDef, ...infer Rest extends readonly KeyDef[]]
      ? string extends First['id'] ? 'KEYS must use literal IDs'
        : [Extract<First['id'], Seen>] extends [never] ? DuplicateKeyId<Rest, Seen | First['id']>
          : Extract<First['id'], Seen>
      : never
type AssertNoDuplicateKeyIds<Duplicate extends never> = Duplicate
type KeyIdsAreUnique = AssertNoDuplicateKeyIds<DuplicateKeyId<typeof KEYS>>

export type KeyId = (typeof KEYS)[number]['id']

const BY_ID = new Map<string, KeyDef>(KEYS.map((k) => [k.id, k]))

export function keyDef(id: KeyId): KeyDef {
  return BY_ID.get(id)!
}

/** A key as a press: modifiers, and the physical key (`code`) or the character (`key`). */
export interface Chord {
  mod: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  code?: string
  key?: string
}

const NAMED: Record<string, string> = { Enter: 'Enter', Esc: 'Escape', '↑': 'ArrowUp', '↓': 'ArrowDown', '←': 'ArrowLeft', '→': 'ArrowRight', Tab: 'Tab', Backspace: 'Backspace', Space: ' ' }

/** `Alt+Mod+A` as a chord. Letters, digits and ` match the physical key; the rest the character. */
export function chord(s: string): Chord {
  const parts = s.split('+')
  const k = parts.pop()!
  const c: Chord = { mod: parts.includes('Mod'), ctrl: parts.includes('Ctrl'), alt: parts.includes('Alt'), shift: parts.includes('Shift') }
  if (/^[A-Z]$/.test(k)) c.code = `Key${k}`
  else if (/^[0-9]$/.test(k)) c.code = `Digit${k}`
  else if (k === '`') c.code = 'Backquote'
  else c.key = NAMED[k] ?? k
  return c
}

/** The keys a chord holds down here: off a Mac the mod key is Ctrl itself. */
function held(c: Chord): { meta: boolean; ctrl: boolean } {
  return platform === 'mac' ? { meta: c.mod, ctrl: c.ctrl } : { meta: false, ctrl: c.mod || c.ctrl }
}

/** One chord's identity on this platform, for finding two entries on the same key. */
export function chordId(c: Chord): string {
  const h = held(c)
  return `${h.ctrl ? 'Ctrl+' : ''}${c.alt ? 'Alt+' : ''}${c.shift ? 'Shift+' : ''}${h.meta ? 'Meta+' : ''}${c.code ?? c.key}`
}

/** General's "Send a message with": Enter, or ⌘Enter so Enter makes a new line. */
export type SendKey = 'enter' | 'mod-enter'
const SEND_KEY = 'ttyl.keys.send'

export function sendKey(): SendKey {
  try {
    return localStorage.getItem(SEND_KEY) === 'mod-enter' ? 'mod-enter' : 'enter'
  } catch {
    return 'enter'
  }
}

export function setSendKey(v: SendKey) {
  try {
    localStorage.setItem(SEND_KEY, v)
  } catch {
    // No storage: Enter sends, as before.
  }
}

/** With ⌘Enter to send, the background send moves to ⌥⌘Enter and Enter makes a new line. */
const MOD_ENTER: Partial<Record<string, readonly string[]>> = {
  send: ['Mod+Enter'],
  background: ['Alt+Mod+Enter'],
  newline: ['Enter', 'Shift+Enter'],
}

/** The entry's keys under the current "Send a message with" choice. */
export function liveKeys(def: KeyDef): readonly string[] {
  return (sendKey() === 'mod-enter' && MOD_ENTER[def.id]) || def.keys
}

const chordsOf = (swap: boolean) => new Map<string, Chord[]>(KEYS.map((k) => [k.id, ((swap && MOD_ENTER[k.id]) || k.keys).map(chord)]))
const CHORDS = { enter: chordsOf(false), 'mod-enter': chordsOf(true) }

export type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'altKey' | 'shiftKey' | 'ctrlKey'> & {
  getModifierState?(key: string): boolean
}

const symbolAlone = (c: Chord) => !c.mod && !c.ctrl && !c.alt && !c.shift && c.key !== undefined && c.key.length === 1 && c.key !== ' '

function pressed(e: KeyPress, c: Chord): boolean {
  const h = held(c)
  // A symbol alone, like ?, is the character typed, whatever Shift the layout needs for it.
  const shift = symbolAlone(c) ? e.shiftKey : c.shift
  if (e.metaKey !== h.meta || e.ctrlKey !== h.ctrl || e.altKey !== c.alt || e.shiftKey !== shift) return false
  // On Windows AltGr holds Ctrl and Alt down to type @, € or ą: that is typing.
  if (platform !== 'mac' && e.getModifierState?.('AltGraph')) return false
  if (c.key !== undefined) return e.key === c.key
  return e.code === c.code || (c.code!.startsWith('Digit') && e.code === `Numpad${c.code!.slice(5)}`)
}

/** Which of the entry's keys this press is, or -1: `Mod+3` is 2 for `mate`. */
export function keyIndex(e: KeyPress, id: KeyId): number {
  return CHORDS[sendKey()].get(id)!.findIndex((c) => pressed(e, c))
}

export function matches(e: KeyPress, id: KeyId): boolean {
  return keyIndex(e, id) >= 0
}

/** The entry's key as this platform shows it, for a palette row or a key cap: `hint('mate', 2)` is ⌘3 or Ctrl+3. */
export function hint(id: KeyId, i = 0): string | undefined {
  const k = liveKeys(keyDef(id))[i]
  return k === undefined ? undefined : keyLabel(k)
}

const CODES: Record<string, string> = { '?': 'Slash', ' ': 'Space', '.': 'Period', ',': 'Comma', '/': 'Slash', '[': 'BracketLeft', ']': 'BracketRight' }

/** What a keydown of `k` carries on this platform: for replaying a menu's key, and for tests. */
export function pressOf(k: string): KeyPress {
  const c = chord(k)
  const h = held(c)
  const letter = c.code?.startsWith('Key') ? c.code.slice(3) : undefined
  const key = c.key ?? (letter ? (c.shift ? letter : letter.toLowerCase()) : c.code!.startsWith('Digit') ? c.code!.slice(5) : '`')
  return { key, code: c.code ?? CODES[c.key!] ?? c.key!, metaKey: h.meta, ctrlKey: h.ctrl, altKey: c.alt, shiftKey: c.shift }
}

/** A key or click's modifiers as the shared browser's page gets them (CDP's bits: Alt 1, Ctrl 2, Meta 4, Shift 8). */
export function pageModifiers(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
}

/** Whether a key on the browser panel goes to the page: all but the window's chords; mod with A, Z, X or C edits the page. */
export function pageTakes(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>): boolean {
  if (!e.metaKey && !e.ctrlKey) return true
  return modDown(e) && ['a', 'z', 'x', 'c'].includes(e.key.toLowerCase())
}

/** The mod key pressed on its own, as when it is held to show each mate's key. */
export function modAlone(e: KeyPress): boolean {
  return e.key === (platform === 'mac' ? 'Meta' : 'Control') && !e.altKey && !e.shiftKey && !(e.metaKey && e.ctrlKey)
}

/**
 * Whether a key pressed in a terminal tab goes to the program in it rather
 * than the window. On a Mac ⌘ chords are the window's, and so is ⌃Tab, which
 * walks the box's tabs. Elsewhere the mod key is Ctrl, and programs need
 * Ctrl (^C, ^D, ^R, ^W, ^L…): the window takes only the Ctrl chords a
 * terminal has no use for, those with Shift or Alt or on a digit, ` or Tab.
 */
export function toProgram(e: KeyPress): boolean {
  if (platform === 'mac') return !e.metaKey && !(e.ctrlKey && e.code === 'Tab')
  return !(e.ctrlKey && (e.shiftKey || e.altKey || /^(Digit|Numpad)\d$|^(Backquote|Tab)$/.test(e.code)))
}

/**
 * Whether a keydown was pressed in a terminal and goes to its program. A
 * window listener in the capture phase hears every key before the terminal
 * does, so it checks this first and lets the key go. Off a Mac, Ctrl+B and
 * Ctrl+T then reach tmux and the shell without the window acting on them too.
 */
export function terminalKeeps(e: KeyboardEvent): boolean {
  return !!(e.target as Partial<Element> | null)?.closest?.('.xterm') && toProgram(e)
}

/** A key in Markdown code: Mod+` needs a double fence. */
const code = (k: string) => (k.includes('`') ? `\`\` ${k} \`\`` : `\`${k}\``)

/** A key, or a run of three or more digits as its first and last key: `Mod+1` to `Mod+9`. */
type KeyRun = readonly [first: string, last?: string]

function keyRuns(ks: readonly string[]): KeyRun[] {
  const runs: KeyRun[] = []
  for (let i = 0; i < ks.length; ) {
    let j = i
    const head = ks[i]!.slice(0, -1)
    while (j + 1 < ks.length && /[0-9]$/.test(ks[j]!) && ks[j + 1] === `${head}${Number(ks[j]!.slice(-1)) + 1}`) j++
    if (j - i >= 2) runs.push([ks[i]!, ks[j]!])
    else runs.push(...ks.slice(i, j + 1).map((k) => [k] as const))
    i = j + 1
  }
  return runs
}

/** The keys as SPEC shows them: a run of digits reads `Mod+1` to `Mod+9`. */
export function shownKeys(def: KeyDef): string {
  return keyRuns(def.keys)
    .map((run) => run.map((k) => code(k!)).join(' to '))
    .join(' / ')
}

/** The keys as the app shows them, each once: a run of digits reads ⌘1–⌘9. */
export function shownCaps(def: KeyDef): string[] {
  return [...new Set(keyRuns(liveKeys(def)).map((run) => run.map((k) => keyLabel(k!)).join('–')))]
}

/** The label as the app shows it: a link as its text, a key as this platform spells it. */
export function shownLabel(def: KeyDef): string {
  return def.label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\b(?:(?:Mod|Ctrl|Alt|Shift)\+)+[A-Z0-9]\b|\bMod\b/g, (k) => keyLabel(k))
}

/** A key as the keys sheet draws it, one cap per modifier then the key: ⌘ ⇧ K, or Ctrl Shift K. */
function capsOf(k: string): string[] {
  const label = keyLabel(k)
  if (platform !== 'mac') return label.split('+')
  const mods = k.split('+').length - 1
  return [...[...label.slice(0, mods)], label.slice(mods)]
}

/** The entry's first `n` keys as caps; a run of digits shares its modifiers: ⌥ 1–6. */
export function keyCaps(id: KeyId, n?: number): string[] {
  return keyRuns(liveKeys(keyDef(id)).slice(0, n)).flatMap(([a, b]) => {
    const caps = capsOf(a)
    if (b) caps[caps.length - 1] += `–${capsOf(b).at(-1)}`
    return caps
  })
}

/** The entry's keys in one word, for a line of text: ⌥1–6, or Alt+1–6. */
export const keyRange = (id: KeyId) => keyCaps(id).join(platform === 'mac' ? '' : '+')

/** A row of the keys sheet: the entry, how many of its keys show as caps, its words there and a dimmer note. */
export interface SheetRow {
  id: KeyId
  caps?: number
  text: string
  note?: string
}

/**
 * The keys sheet (docs/DESKTOP-DESIGN-PLAN.md, H9; canvas frame H12), in
 * H12's order. Every cap comes from KEYS, so the sheet shows what the
 * handlers match.
 */
export function keySheet(): { note: string; groups: { title: string; rows: SheetRow[] }[]; moved: string[] } {
  return {
    note: t('The crew views now live on the home, so they moved off {mod} digits', { mod: keyLabel('Mod') }),
    groups: [
      {
        title: t('Everywhere'),
        rows: [
          { id: 'project-view', text: t('Project home'), note: t('every panel steps aside') },
          { id: 'mate', text: t('Open thread 1 to 9') },
          { id: 'home-captain', text: t('Ask the Captain'), note: t('inline on the home') },
          { id: 'router', text: t('The Captain panel') },
          { id: 'keys-sheet', text: t('These keys') },
        ],
      },
      {
        title: t('On the home'),
        rows: [
          { id: 'home-tab', text: HOME_TABS.map(homeTabName).join(', ') },
          { id: 'home-tab-step', caps: 1, text: t('Next tab'), note: t('{key} goes back', { key: hint('home-tab-step', 1) ?? '' }) },
          { id: 'home-move', caps: 2, text: t('Move through threads, runs or tasks'), note: t('{j} and {k} too', { j: hint('home-move', 3) ?? '', k: hint('home-move', 2) ?? '' }) },
          { id: 'home-open', text: t('Open it'), note: t('a thread in its panel, a run in its detail') },
          { id: 'home-back', text: t('Back from a run to its tab') },
          { id: 'board-action', text: t('A Board thread’s actions'), note: t('in place of the tabs, on its row') },
        ],
      },
      {
        title: t('Steering'),
        rows: [
          { id: 'steer-open', text: t('Steer the mate'), note: t('from its line; on the Captain’s, tab for the crew') },
          { id: 'wheel-ring', caps: 2, text: t('Next or previous ring'), note: t('{key} sets the ring you leave', { key: hint('wheel-ring') ?? '' }) },
          { id: 'wheel-option', caps: 2, text: t('Choose on the ring'), note: t('typing filters providers and models') },
          { id: 'wheel-set', text: t('Set all four') },
          { id: 'wheel-leave', text: t('Leave, nothing changes') },
          { id: 'wheel-crew', text: t('The Captain’s chat or the crew'), note: t('on the Captain’s wheel') },
          { id: 'wheel-far-end', caps: 2, text: t('Move the range’s other end'), note: t('crew mode') },
          { id: 'wheel-toggle', caps: 2, text: t('Allow or drop a provider or a model'), note: t('with Shift, its provider') },
        ],
      },
      {
        title: t('In a thread’s Crew drawer'),
        rows: [
          { id: 'drawer-view', text: t('Graph, Lanes, Stream, Feed') },
          { id: 'drawer-home', text: t('The same view on the home') },
        ],
      },
    ],
    moved: [
      t('Home tabs: {tabs}, so {mates} stay on threads.', { tabs: keyRange('home-tab'), mates: keyRange('mate') }),
      t('Crew in the main area: the home, {key}.', { key: keyRange('project-view') }),
      t('The Captain panel stays on {key}.', { key: keyRange('router') }),
    ],
  }
}

/** docs/SPEC.md's "Keyboard shortcuts" table. */
export function specTable(): string {
  const rows = KEYS.map((k: KeyDef) => `| ${shownKeys(k)} | ${SCOPES[k.scope].where} | ${k.label} |`)
  return ['| Shortcut | Where | Action |', '| --- | --- | --- |', ...rows].join('\n')
}

export const SPEC_START = '<!-- keys:spec start: `bun run keys:spec` writes this table from app/src/lib/keys.ts -->'
export const SPEC_END = '<!-- keys:spec end -->'

/** SPEC with its table replaced by `specTable()`. */
export function withSpecTable(spec: string): string {
  const a = spec.indexOf(SPEC_START)
  const b = spec.indexOf(SPEC_END)
  if (a < 0 || b < a) throw new Error('docs/SPEC.md has no keys:spec markers')
  return `${spec.slice(0, a + SPEC_START.length)}\n\n${specTable()}\n\n${spec.slice(b)}`
}
