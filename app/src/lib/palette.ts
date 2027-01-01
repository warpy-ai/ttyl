// The command palette (Mod+K): every app action in one searchable list,
// from any ttyl window (docs/DESIGN.md, "Command palette"). Slash commands
// come from the same registry as the input bar's / menu.

import type { PaneView } from './bridge.ts'
import type { CrewView } from './crew.ts'
import type { SlashCommand } from './commands.ts'
import { hint } from './keys.ts'
import { keyOf, projectRoster } from './project.ts'
import { statusLabel } from './status.ts'
import { label } from './store.ts'
import { canInvite, guestIn, inRoster, projectName, shownLead, type MemoryOf } from './roster.ts'
import { runPhase, runTitle } from './team.ts'
import type { MateView, RunView } from './types.ts'
import { t } from './i18n/index.ts'

export interface PaletteAction {
  id: string
  label: string
  hint?: string
  /** The shortcut that does the same, shown on the right. */
  keys?: string
  group: 'Mates' | 'Workspaces' | 'Windows' | 'Settings' | 'Commands'
  run(): void | Promise<void>
}

/** What the palette's actions do; the input bar supplies them. */
export interface PaletteHooks {
  talkTo(mate: MateView): void
  openBox(mate: MateView): void
  stop(mate: MateView): void
  archive(mate: MateView): void
  /** Opens the mate's box with its session switcher. */
  sessions(mate: MateView): void
  /** Asks which mate gets the run's active step (docs/PROJECTS-PHASE-4.md, 4.7). */
  reassignRun(run: RunView): void
  /** Lists the project's backlog, then asks which mate picks the session up. */
  pickUp(): void
  newMate(): void
  everyMate(): void
  /** The Hosts panel: every machine's mates (docs/HOSTS.md). */
  hosts(): void
  switchWorkspace(n: number): void
  newWorkspace(): void
  workspaceSettings(n: number): void
  /** The Inbox column on the window's left, open or closed. */
  inboxColumn(): void
  arrange(): void
  /** The current workspace's shared browser panel. */
  browser(): void
  minimizeAll(): void
  cycle(): void
  /** The mate's box with this view in its panel. */
  view(mate: MateView, view: PaneView): void
  /** A settings tab; `router` is the router's model (docs/PROJECTS-PHASE-4.md, 4.4). */
  settings(tab: SettingsTab | 'router'): void
  /** Setup, as on the first run. */
  setup(): void
  /** The import sheet: the projects other agents' sessions ran in. */
  importProjects(): void
  /** Puts `/name ` in the field, for the command's arguments. */
  command(name: string): void
  makeGlobal(mate: MateView): void
  invite(mate: MateView, n: number): void
  uninvite(mate: MateView, n: number): void
  /** A new session for the mate in project `n` (a clear with a workspace). */
  startIn(mate: MateView, n: number): void
  openMemory(of: MemoryOf): void
  /** The mate's box with its journal beside the chat. */
  journal(mate: MateView): void
  makeLead(mate: MateView, n: number): void
  /** The mate's box with its role line open to edit. */
  setRole(mate: MateView): void
  /** Its workspace's routine form, for it. */
  newRoutine(mate: MateView): void
  /** Takes the bar's last routed message back into the field (docs/PROJECTS-PHASE-4.md, 4.5). */
  undoRoute(): void
  /** Sends it to a mate you pick instead. */
  reassignRoute(): void
  /** Puts a proposed mate the bar isn't showing on its card (docs/PROJECTS-PHASE-4.md, 4.6). */
  answerProposal(): void
  /** The project view of project `n` (docs/PROJECTS-PHASE-6.md, 6.3). */
  openProject(n: number): void
  /** The mate's box with its Crew tab on this view (C10). */
  crew(mate: MateView, view: CrewView): void
  /** Crew's full view (C2), in place of the boxes. */
  crewFull(): void
  /** Settings › Workspaces › Crew map of workspace `n` (C8). */
  crewMap(n: number): void
  /** The router panel with the caret in its field; where Crew is off, the Crew map to turn it on (#663). */
  router(): void
  /** Pins the Captain to its own column, or unpins it (#1089). */
  pinRouter(): void
  /** Chat with, the other way for this workspace (R6); Router only turns Crew on. */
  chatWith(): void
}

/** A Mod+K entry that applies to a mate, or to a mate and a project, `when` it says. */
interface Entry<A extends unknown[]> {
  id: string
  when(...a: A): boolean
  label(name: string, project: string): string
  hint(): string
  run(h: PaletteHooks, ...a: A): void
}

/**
 * The entries about a mate's memory, journal, role and projects
 * (docs/PROJECTS-PHASE-3.md, 3.4, and PROJECTS-PHASE-4.md, 4.1): no Invite
 * for a project mate, no Remove where it isn't invited, Start only where it
 * may work, and Make lead only in its rosters and where it doesn't lead.
 * A project entry also gets that project's lead's id.
 */
export const MATE_ENTRIES: Entry<[MateView]>[] = [
  { id: 'global', when: (m) => !m.global, label: (name) => t('Make {name} global', { name }), hint: () => t('then invite it into any project'), run: (h, m) => h.makeGlobal(m) },
  { id: 'memory', when: () => true, label: (name) => t("Open {name}'s memory", { name }), hint: () => t('its own memory folder, in Finder'), run: (h, m) => h.openMemory({ mate: m.id }) },
  { id: 'journal', when: () => true, label: (name) => t("Open {name}'s journal", { name }), hint: () => t('one line per session it wrapped up'), run: (h, m) => h.journal(m) },
  { id: 'role', when: () => true, label: (name) => t("Set {name}'s role…", { name }), hint: () => t('a line on what it covers, under its name'), run: (h, m) => h.setRole(m) },
  // Routines find their mate by name.
  { id: 'routine', when: (m) => !!m.name, label: (name) => t('New routine for {name}…', { name }), hint: () => t('a prompt it gets on a schedule or on GitHub events'), run: (h, m) => h.newRoutine(m) },
]
export const PROJECT_ENTRIES: Entry<[MateView, number, string | undefined]>[] = [
  { id: 'invite', when: canInvite, label: (name, project) => t('Invite {name} to {project}', { name, project }), hint: () => t("it works there with that project's folders and memory"), run: (h, m, n) => h.invite(m, n) },
  { id: 'start', when: (m, n) => !!m.global && inRoster(m, n), label: (name, project) => t('Start {name} in {project}', { name, project }), hint: () => t('saves its session and starts a new one there'), run: (h, m, n) => h.startIn(m, n) },
  { id: 'remove', when: guestIn, label: (name, project) => t('Remove {name} from {project}', { name, project }), hint: () => t('it leaves that roster; its sessions there are kept'), run: (h, m, n) => h.uninvite(m, n) },
  { id: 'lead', when: (m, n, lead) => inRoster(m, n) && m.id !== lead, label: (name, project) => t("Make {name} {project}'s lead", { name, project }), hint: () => t('it runs the weekly memory pass'), run: (h, m, n) => h.makeLead(m, n) },
]

export const SETTINGS_TABS = ['general', 'workspaces', 'skills', 'routines', 'profiles', 'apps', 'look', 'voice', 'phone', 'hosts'] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

/** A settings tab's name, as Manage shows it. */
function tabLabel(tab: SettingsTab): string {
  switch (tab) {
    case 'general':
      return t('General')
    case 'workspaces':
      return t('Workspaces')
    case 'skills':
      return t('Skills')
    case 'routines':
      return t('Routines')
    case 'profiles':
      return t('Profiles')
    case 'apps':
      return t('Apps')
    case 'look':
      return t('Look & feel')
    case 'voice':
      return t('Voice')
    case 'phone':
      return t('Phone')
    case 'hosts':
      return t('Hosts')
  }
}

/** A palette group's heading. */
export function groupLabel(g: PaletteAction['group']): string {
  switch (g) {
    case 'Mates':
      return t('Mates')
    case 'Workspaces':
      return t('Workspaces')
    case 'Windows':
      return t('Windows')
    case 'Settings':
      return t('Settings')
    case 'Commands':
      return t('Commands')
  }
}

export function paletteActions(
  o: {
    mates: MateView[]
    workspaces: number[]
    active: number
    commands: SlashCommand[]
    /** The newest runs: each one still going gets "Reassign the current step of …". */
    runs?: RunView[]
    /** Sessions in the active project's backlog: with any, "Pick up from the backlog…". */
    backlog?: number
    /** Workspace names, so typing one finds it: there's no cap on workspaces. */
    names?: ReadonlyMap<number, string>
    /** The lead each workspace's owner picked (`WorkspaceView.lead`). */
    picks?: ReadonlyMap<number, string | null | undefined>
    /** Each workspace's lead the router chat stands in for (`WorkspaceView.retired_lead`, #578): hidden. */
    retired?: ReadonlyMap<number, string | null | undefined>
    /** The chip of the bar's last route, while an undo or a reassign may apply to it. */
    lastRoute?: string | null
    /** Proposed mates waiting for you that the bar's card isn't showing. */
    proposals?: number
    /** The box with the focus ring: the panel views act on it. */
    panel?: MateView
    /** The hub's peers: with any, "Hosts" opens the fleet (docs/HOSTS.md). */
    peers?: number
    /** The active workspace's box whose Crew tab Mod+K opens; where Crew is off the tab offers the switch. */
    crew?: MateView
    /** Where the active workspace has a Captain beside its boxes: whether it is pinned. */
    captainPinned?: boolean
  },
  h: PaletteHooks,
): PaletteAction[] {
  const out: PaletteAction[] = []
  const mates = [...o.mates].sort((a, b) => a.number - b.number)
  const leads = new Map(o.workspaces.map((n) => [n, shownLead(n, o.picks?.get(n), mates, o.retired?.get(n))?.id]))
  // Mod+1–Mod+9 reach the active project's roster (lib/project.ts).
  const keyed = projectRoster(o.active, o.picks?.get(o.active), mates, o.retired?.get(o.active))
  if (o.lastRoute) {
    out.push({ id: 'route-undo', group: 'Mates', label: t('Undo the last route'), hint: o.lastRoute, keys: hint('route-undo'), run: h.undoRoute })
    out.push({ id: 'route-reassign', group: 'Mates', label: t('Reassign the last message…'), hint: o.lastRoute, keys: hint('route-reassign'), run: h.reassignRoute })
  }
  if (o.proposals)
    out.push({ id: 'proposal', group: 'Mates', label: t('Answer the proposal…'), hint: t('new mates waiting: {n}', { n: o.proposals }), run: h.answerProposal })
  for (const m of mates) {
    const name = label(m)
    const key = keyOf(keyed, m.id)
    out.push({ id: `talk:${m.id}`, group: 'Mates', label: t('Talk to {name}', { name }), hint: statusLabel(m.status), keys: key ? hint('mate', key - 1) : undefined, run: () => h.talkTo(m) })
  }
  out.push({ id: 'inbox-column', group: 'Mates', label: t('Inbox column'), hint: t('every workspace’s mates, by what they need'), keys: hint('inbox-column'), run: h.inboxColumn })
  if (o.peers) out.push({ id: 'hosts', group: 'Mates', label: t('Hosts'), hint: t('every machine and the mates it runs'), run: h.hosts })
  out.push({ id: 'new-mate', group: 'Mates', label: t('New mate'), hint: t('ask a new mate anything'), run: h.newMate })
  if (mates.length > 1) out.push({ id: 'all', group: 'Mates', label: t('Message every mate'), run: h.everyMate })
  for (const m of mates) {
    const name = label(m)
    out.push({ id: `open:${m.id}`, group: 'Mates', label: t("Open {name}'s box", { name }), run: () => h.openBox(m) })
    if (m.status === 'running' || m.status === 'stalled')
      out.push({ id: `stop:${m.id}`, group: 'Mates', label: t('Stop {name}', { name }), hint: t('queued messages still run'), run: () => h.stop(m) })
    out.push({ id: `sessions:${m.id}`, group: 'Mates', label: t("Switch {name}'s session…", { name }), hint: t('its sessions and the project’s backlog'), run: () => h.sessions(m) })
    out.push({ id: `archive:${m.id}`, group: 'Mates', label: t('Archive {name}…', { name }), hint: t('leaves the roster and keeps its sessions, after you confirm'), run: () => h.archive(m) })
    for (const e of MATE_ENTRIES) if (e.when(m)) out.push({ id: `${e.id}:${m.id}`, group: 'Mates', label: e.label(name, ''), hint: e.hint(), run: () => e.run(h, m) })
    for (const e of PROJECT_ENTRIES)
      for (const n of o.workspaces)
        if (e.when(m, n, leads.get(n))) out.push({ id: `${e.id}:${m.id}:${n}`, group: 'Mates', label: e.label(name, projectName(n, o.names)), hint: e.hint(), run: () => e.run(h, m, n, leads.get(n)) })
  }
  for (const r of o.runs ?? []) {
    const holder = mates.find((m) => m.id === r.active?.mate_id)
    if (r.active && runPhase(r) !== 'shipped')
      out.push({ id: `reassign-run:${r.id}`, group: 'Mates', label: t('Reassign the current step of “{run}”…', { run: runTitle(r) }), hint: holder ? t('now with {name}', { name: label(holder) }) : undefined, run: () => h.reassignRun(r) })
  }
  if (o.backlog)
    out.push({ id: 'pickup', group: 'Mates', label: t('Pick up from the backlog…'), hint: t('sessions other agents ran here: {n}', { n: o.backlog }), run: h.pickUp })
  o.workspaces.forEach((n, i) => {
    // Alt+Mod keys go by position, not by the project's number.
    if (n !== o.active) out.push({ id: `ws:${n}`, group: 'Workspaces', label: t('Switch to workspace {n}', { n }), hint: o.names?.get(n), keys: i < 9 ? hint('project', i) : undefined, run: () => h.switchWorkspace(n) })
  })
  // The project view, any project by name; Mod+P opens the current one's.
  for (const n of o.workspaces)
    out.push({ id: `project:${n}`, group: 'Workspaces', label: t('Open {project}', { project: projectName(n, o.names) }), hint: t('its roster, backlog and sessions'), run: () => h.openProject(n) })
  // The Project home (H0): Mod+P, in place of the boxes.
  out.push({ id: 'home', group: 'Workspaces', label: t('Project home'), hint: t('Activity, Threads, Graph, Lanes, Board, Map and Prototypes'), keys: hint('project-view'), run: () => h.crewFull() })
  out.push({ id: 'ws-new', group: 'Workspaces', label: t('New workspace'), run: h.newWorkspace })
  out.push({ id: 'import', group: 'Workspaces', label: t('Import projects…'), hint: t('the projects your other agents’ sessions ran in'), run: h.importProjects })
  out.push({ id: 'ws-settings', group: 'Workspaces', label: t('Workspace {n} settings', { n: o.active }), run: () => h.workspaceSettings(o.active) })
  for (const n of o.workspaces)
    out.push({ id: `ws-memory:${n}`, group: 'Workspaces', label: t('Open {project} memory', { project: projectName(n, o.names) }), hint: t('what every mate there knows, in Finder'), run: () => h.openMemory({ workspace: n }) })
  // The router panel (Mod+0, #663); where Crew is off it opens the Crew map, to turn it on.
  out.push({ id: 'router-panel', group: 'Windows', label: t('Captain'), hint: t('give the Captain a task; it hands it to the crew'), keys: hint('router'), run: h.router })
  if (o.captainPinned !== undefined)
    out.push({
      id: 'router-pin',
      group: 'Windows',
      label: o.captainPinned ? t('Unpin the Captain') : t('Pin the Captain'),
      hint: o.captainPinned ? t('it joins the other panels, and moves and resizes as they do') : t('it keeps its own column, left of the other panels'),
      run: h.pinRouter,
    })
  out.push({ id: 'chat-with', group: 'Windows', label: t('Switch Chat with'), hint: t('Mates and Captain, or Captain only'), keys: hint('chat-with'), run: h.chatWith })
  // The Crew tab has no key of its own yet (brief #644, open decision 1).
  const c = o.crew
  if (c) {
    out.push({ id: 'crew', group: 'Windows', label: t('Crew'), hint: t('the crew map, live: stages, queues and runs'), run: () => h.crew(c, 'graph') })
    out.push({ id: 'crew-feed', group: 'Windows', label: t('Crew feed'), hint: t('what this mate is told: urgent now, a digest next turn, what was held'), run: () => h.crew(c, 'feed') })
  }
  out.push({ id: 'browser', group: 'Windows', label: t('Browser'), hint: t('the page the mates test, shared with you'), run: h.browser })
  out.push({ id: 'arrange', group: 'Windows', label: t('Arrange boxes'), keys: hint('arrange'), run: h.arrange })
  out.push({ id: 'minimize-all', group: 'Windows', label: t('Minimize all boxes'), hint: t('press again to bring them back'), keys: hint('minimize-all'), run: h.minimizeAll })
  out.push({ id: 'cycle', group: 'Windows', label: t('Next box'), keys: hint('cycle'), run: h.cycle })
  const p = o.panel
  if (p) {
    const name = label(p)
    out.push({ id: 'show-stream', group: 'Windows', label: t('Show stream'), hint: name, run: () => h.view(p, 'stream') })
    out.push({ id: 'show-terminal', group: 'Windows', label: t('Show terminal'), hint: name, run: () => h.view(p, 'terminal') })
    out.push({ id: 'new-terminal', group: 'Windows', label: t('New terminal'), hint: name, keys: hint('box-terminal'), run: () => h.view(p, 'new-terminal') })
  }
  out.push({ id: 'setup', group: 'Settings', label: t('Set up ttyl'), hint: t('the first-run steps again'), run: h.setup })
  out.push({ id: 'router', group: 'Settings', label: t('Captain model…'), hint: t('which agent picks the mate for a message with no target'), run: () => h.settings('router') })
  for (const tab of SETTINGS_TABS) out.push({ id: `settings:${tab}`, group: 'Settings', label: t('Settings: {tab}', { tab: tabLabel(tab) }), run: () => h.settings(tab) })
  out.push({ id: 'crew-map', group: 'Settings', label: t('Crew map'), hint: t('Project home › Map: who works each stage, and where work goes next'), run: () => h.crewMap(o.active) })
  for (const c of o.commands)
    out.push({ id: `cmd:${c.name}`, group: 'Commands', label: `/${c.name}`, hint: c.description, run: () => h.command(c.name) })
  return out
}

/**
 * Actions matching what was typed: every word must appear in the label or
 * hint. Labels that start with the query come first, then labels that hold
 * every word, then hint-only matches; otherwise the list keeps its order.
 */
export function matchPalette(actions: PaletteAction[], query: string): PaletteAction[] {
  const q = query.trim().toLowerCase().replace(/^\//, '')
  if (!q) return actions
  const words = q.split(/\s+/)
  const scored: [number, number, PaletteAction][] = []
  actions.forEach((a, i) => {
    const l = a.label.toLowerCase().replace(/^\//, '')
    const all = `${l} ${a.hint?.toLowerCase() ?? ''} ${a.group.toLowerCase()}`
    if (!words.every((w) => all.includes(w))) return
    const rank = l.startsWith(q) ? 0 : words.every((w) => l.includes(w)) ? 1 : 2
    scored.push([rank, i, a])
  })
  return scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , a]) => a)
}
