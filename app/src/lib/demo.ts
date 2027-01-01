// A stand-in for ttyld that runs in the browser, so the design can be
// previewed without a Mac: `bun run dev`, then open the printed URL.

import type { RouterChatLine } from './routerChat.ts'
import { createDemoTerms } from './demo-terms.ts'
import { captainScope } from './scope.ts'
import { demoRead, demoStudio, demoTree } from './demo-files.ts'
import { createDemoBrowser } from './demo-browser.ts'
import { createDemoImport } from './demo-import.ts'
import { createDemoCrewMap } from './demo-crewmap.ts'
import { createDemoBounds } from './demo-bounds.ts'
import { demoCrewFeed } from './demo-crewfeed.ts'
import { createDemoCall } from './demo-call.ts'
import type { Shell } from './bridge.ts'
import hostedApps from '../../../crates/ttyld/src/apps.json'
import { version } from '../../package.json'
import { DEFAULT_ALERTS, DEFAULT_SPEECH, type AlertPrefs, type SpeechEvent, type SpeechPrefs } from './speech.ts'
import type { Target } from './routing.ts'
import type { VoiceEvent, VoiceMode } from './voice.ts'
import type { AgentCheck, CheckState, PermissionState, SetupStatus, TailscaleCheck } from './setup.ts'

/**
 * `?seed=settings`: every settings page in its filled-in state (signed in at
 * login, Tailscale up with a code showing and two paired devices), for
 * checking the pages against their artboards.
 */
/** `?seed=captain-refs`: a second "Meal plan", from another mate, so the Captain's `#` picker has two of one title. */
const captainRefsSeeded = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('seed') === 'captain-refs'
const settingsSeeded = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('seed') === 'settings'
/** `?seed=sent-image`: a mate's generated image and a file beside an attached one, for proving they read alike. */
const sentImageSeeded = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('seed') === 'sent-image'

/** The pretend Mac's Tailscale, shared by setup and Settings › Phone. */
const demoTailscale: { check: TailscaleCheck } = {
  check: { state: 'missing', installed: false, detail: 'Not installed yet.', install: 'brew install --cask tailscale-app' },
}
import { createDemoPlugins, demoPluginView } from './plugins.ts'
import { createDemoSkills } from './skills.ts'
import type { AddCustomApp } from './custom-apps.ts'
import { demoPrototypes } from './demo-prototypes.ts'
import { DEMO_AGENTS } from './demo-agents.ts'
import type { AgentCatalogView, AgentView } from './agents.ts'
import { parseAppearance } from './theme.ts'
import { defaultModel } from './defaults.ts'
import { fromPath } from './attach.ts'
import { demoIssue, demoPull } from './demo-pulls.ts'
import { createDemoStory, type DemoStory } from './demo-story.ts'
import { mapLine } from './docEdit.ts'
import { inRoster, leadOf } from './roster.ts'
import type {
  ArtifactAuthor,
  ArtifactComment,
  ArtifactKind,
  ArtifactView,
  GithubRepo,
  GithubView,
  PutWorkspace,
  DetectedSource,
  WorkspaceSource,
  ChatWith,
  WorkspaceView,
  ActivityView,
  FactoryView,
  HandoffView,
  ImportedFrom,
  MergeView,
  TalkView,
  LiveTalk,
  RunView,
  IntegrationView,
  ProfileMode,
  ProfileView,
  RoutineView,
  ApprovalView,
  Attachment,
  MateView,
  MessageView,
  RouteView,
  RouterPick,
  RouterView,
  Defaults,
  UndoneRoute,
  SendMessage,
  SendResult,
  SessionView,
  Status,
  StreamEvent,
  RemoteView,
  ArchivedMate,
  LaterReq,
  SubagentDetail,
  TurnView,
} from './types.ts'

type Listener<T> = (v: T) => void

class Bus<T> {
  private ls = new Set<Listener<T>>()
  on(l: Listener<T>) {
    this.ls.add(l)
    return () => void this.ls.delete(l)
  }
  emit(v: T) {
    for (const l of [...this.ls]) l(v)
  }
}

let seq = 0
const id = (p: string) => `${p}_${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`
const now = () => Date.now()

function newMate(
  number: number,
  name: string | null,
  status: Status,
  note: string | null = null,
  emoji: string | null = null,
): MateView {
  return {
    id: `c_demo${number}`,
    number,
    name,
    profile: 'default',
    slot: number - 1,
    status,
    status_note: note,
    status_emoji: emoji,
    suggested_name: null,
    unread: 0,
    window: null,
    workspace: 1,
    created_at: now() - (100 - number) * 600_000,
    status_since: now() - 120_000,
    commands: ['compact', 'clear', 'context', 'goal', 'btw', 'review', 'init', 'security-review'],
  }
}

function msg(mate_id: string, role: MessageView['role'], text: string, ago = 0, extra: Partial<MessageView> = {}): MessageView {
  return {
    id: id('m'),
    mate_id,
    role,
    text,
    group: null,
    recipients: null,
    reply_to: null,
    file: null,
    created_at: now() - ago,
    ...extra,
  }
}

/** A unified diff of two texts with three lines of context, as `git diff` writes it (what ttyld's `/changes` answers). */
function unifiedDiff(a: string, b: string, from: number, to: number): string {
  const lines = (t: string) => (t.endsWith('\n') ? t.slice(0, -1) : t).split('\n')
  const x = lines(a)
  const y = lines(b)
  // The longest common subsequence from each pair of positions to the end.
  const L = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0))
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!)
  const ops: { t: ' ' | '-' | '+'; s: string; i: number; j: number }[] = []
  let i = 0
  let j = 0
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) ops.push({ t: ' ', s: x[i]!, i: i++, j: j++ })
    else if (j < y.length && (i >= x.length || L[i]![j + 1]! > L[i + 1]![j]!)) ops.push({ t: '+', s: y[j]!, i, j: j++ })
    else ops.push({ t: '-', s: x[i]!, i: i++, j })
  }
  const changed = ops.flatMap((o, k) => (o.t === ' ' ? [] : [k]))
  if (!changed.length) return ''
  // Changes up to six unchanged lines apart share a hunk, with three lines of context around it.
  const groups: [number, number][] = []
  for (const k of changed) {
    const last = groups[groups.length - 1]
    if (last && k - last[1] <= 7) last[1] = k
    else groups.push([k, k])
  }
  let out = `--- a/v${from}\n+++ b/v${to}\n`
  for (const [first, last] of groups) {
    const hunk = ops.slice(Math.max(0, first - 3), Math.min(ops.length, last + 4))
    const olds = hunk.filter((o) => o.t !== '+').length
    const news = hunk.filter((o) => o.t !== '-').length
    out += `@@ -${hunk[0]!.i + (olds ? 1 : 0)},${olds} +${hunk[0]!.j + (news ? 1 : 0)},${news} @@\n${hunk.map((o) => o.t + o.s).join('\n')}\n`
  }
  return out
}

/** Where line `line` of `before` is in `after`, or null when `after` changed it. */
function mapDemoLine(before: string, after: string, line: number): number | null {
  return mapLine(unifiedDiff(before, after, 0, 0), line)
}

const changedLine = (before: string, after: string, line: number) => mapDemoLine(before, after, line) === null

const WITTY = [
  'Done. It was less dramatic than the error message suggested.',
  "Short version: it works now. Long version: a trailing comma, as is tradition.",
  'Two ways to read this. I went with the one that doesn\'t delete anything; say so if you meant the other.',
  'Checked. Nothing on fire, one thing smouldering slightly: the CI cache is 9 GB.',
]

const TAURI_SOURCES = [
  { title: 'Tauri 2.12 release notes', url: 'https://v2.tauri.app/release/tauri/v2.12.0/' },
  { title: 'System Tray | Tauri', url: 'https://v2.tauri.app/learn/system-tray/' },
  { title: 'Window customization: vibrancy and effects', url: 'https://v2.tauri.app/learn/window-customization/' },
  { title: 'Updater plugin | Tauri', url: 'https://v2.tauri.app/plugin/updater/' },
  { title: 'tauri-apps/tauri: Releases', url: 'https://github.com/tauri-apps/tauri/releases' },
  { title: 'Tauri 2.12: tray template images on macOS', url: 'https://news.ycombinator.com/item?id=43100000' },
]

const VIBRANCY_SOURCES = [
  { title: 'Window customization: transparent and vibrant windows', url: 'https://tauri.app/learn/window-customization/' },
  { title: 'window-vibrancy: apply NSVisualEffectView to a window', url: 'https://github.com/tauri-apps/window-vibrancy' },
  { title: 'NSVisualEffectView materials and blending modes', url: 'https://developer.apple.com/documentation/appkit/nsvisualeffectview' },
  { title: 'Transparent titlebar with vibrancy, a walkthrough', url: 'https://dev.to/tauri/vibrancy' },
  { title: 'Vibrancy and accessibility: reduce transparency', url: 'https://support.apple.com/guide/mac-help/reduce-transparency' },
  { title: 'Is window vibrancy expensive on battery?', url: 'https://stackoverflow.com/questions/vibrancy-battery' },
]

const SEARCH_SOURCES = [
  { title: 'Release notes: what changed this month', url: 'https://github.blog/changelog/' },
  { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/en-US/docs/Web' },
  { title: 'Stack Overflow: the accepted answer', url: 'https://stackoverflow.com/questions/1' },
  { title: 'The official guide', url: 'https://docs.github.com/en' },
]

export function createDemoBridge(): Shell {
  const events = new Bus<StreamEvent>()
  const pluginsApi = createDemoPlugins((plugins) => events.emit({ type: 'plugins', plugins }))
  const skillsApi = createDemoSkills((skills) => events.emit({ type: 'skills', skills }), (s) => demoPluginView(s))
  const targets = new Bus<Target[]>()
  let voiceWords: string[] = ['Tauri', 'Supabase']
  /** The sessions the window shows: their replies arrive read. */
  let shown = new Set<string>()
  const mates = new Map<string, MateView>()
  const demoTerms = createDemoTerms((ev) => events.emit(ev), (id) => {
    const m = mates.get(id)
    if (!m) return
    delete m.sign_in
    events.emit({ type: 'mate', mate: { ...m } })
  })
  const demoBrowser = createDemoBrowser(() => [...mates.values()].filter((m) => m.name === 'eng' || m.name === 'review'))
  const messages = new Map<string, MessageView[]>()
  /**
   * Each mate's sessions, newest first (docs/PROJECTS.md, "Session"): /clear
   * saves the one it is in, Mod+Shift+S resumes one. Made when its box first loads.
   */
  const sessions = new Map<string, SessionView[]>()
  const newSession = (c: MateView, title = 'New session', workspace = c.workspace ?? 1): SessionView => ({
    id: id('se'),
    title: title.replace(/\s+/g, ' ').slice(0, 60),
    state: 'active',
    agent: DEMO_AGENTS.find((a) => a.id === c.model?.split('/')[0])?.id ?? 'claude',
    mate_id: c.id,
    run_id: null,
    updated_at: now(),
    last_message: null,
    workspace,
  })
  const sessionsOf = (c: MateView): SessionView[] => {
    let list = sessions.get(c.id)
    if (!list) {
      const first = (messages.get(c.id) ?? []).find((m) => m.role === 'user')
      const s = newSession(c, first?.text)
      list = [s]
      sessions.set(c.id, list)
      c.session = s.id
      for (const m of messages.get(c.id) ?? []) m.session ??= s.id
    }
    return list
  }
  // New messages go into their mate's current session, and the owner's
  // first one names it. A message that names its session (a pickup's
  // history) touches that one, not the session the mate is leaving.
  const emitEvent = events.emit.bind(events)
  events.emit = (ev) => {
    if (ev.type === 'merge') story?.merged(ev.merge)
    const c = ev.type === 'message' ? mates.get(ev.message.mate_id) : undefined
    const into = ev.type === 'message' ? (ev.message.session ?? c?.session) : undefined
    const s = c && into ? sessions.get(c.id)?.find((x) => x.id === into) : undefined
    if (ev.type === 'message' && s) {
      ev.message.session ??= s.id
      s.updated_at = now()
      // The owner's message brings a settled session back, and wakes its mate.
      if (ev.message.role === 'user' && s.state === 'done') {
        s.state = 'active'
        c!.asleep = false
      }
      if (ev.message.role === 'user' && s.title === 'New session') s.title = ev.message.text.replace(/\s+/g, ' ').slice(0, 60)
      emitEvent({ type: 'session', session: { ...s } })
    }
    emitEvent(ev)
  }
  /** Artifacts by id, with every version's text (`/v1/artifacts`). */
  const artifacts = new Map<string, { view: ArtifactView; bodies: Map<number, string> }>()
  /** Comments on those that are docs, by artifact id (docs/ARTIFACTS-PHASE-3.md, C6). */
  const docComments = new Map<string, ArtifactComment[]>()
  const approvals = new Map<string, ApprovalView>()
  let witty = 0

  const seed: MateView[] = [
    newMate(1, 'research', 'waiting', null, '🎉'),
    { ...newMate(2, 'code', 'running', 'running 212 tests', '🧪'), prs: [{ repo: 'warpy-ai/ttyl', number: 76, url: 'https://github.com/warpy-ai/ttyl/pull/76', state: 'open', title: 'Settle a mate when its PR merges' }, { repo: 'warpy-ai/ttyl', number: 71, url: 'https://github.com/warpy-ai/ttyl/pull/71', state: 'merged', title: 'Inbox' }] },
    newMate(3, 'inbox', 'ask', 'needs approval'),
    newMate(4, null, 'stalled', 'quiet for 10 minutes'),
    newMate(5, 'deploy', 'error', 'session ended unexpectedly'),
    // The inbox's Later and Settled (docs/DESIGN.md, "Inbox").
    newMate(6, 'scout', 'waiting', null),
    newMate(7, 'docs', 'waiting', null),
    // Mates aren't capped at nine (#10 is research's helper); #8 and #12
    // slept and their sessions settled (docs/BEHAVIOR.md, "How many mates").
    newMate(8, 'perf', 'waiting', null),
    newMate(9, 'triage', 'waiting', null),
    newMate(11, 'release', 'waiting', null),
    newMate(12, 'billing', 'waiting', null),
  ]
  {
    const morning = new Date()
    morning.setDate(morning.getDate() + 1)
    morning.setHours(9, 0, 0, 0)
    Object.assign(seed[5]!, { later_until: morning.getTime(), last_reply: 'Paddle is 5% + 50¢, Lemon Squeezy 5% + 50¢ plus 1.5% for EU cards.' })
    Object.assign(seed[6]!, { settled_since: now() - 3_600_000, last_reply: 'README now says bun, not npm, in all four places.' })
    // site, project 2, has #4, #7 and #12 with #7 leading (below): Mod+1 reaches
    // #7, Mod+2 #4 and Mod+3 #12 there (docs/PROJECTS-PHASE-6.md, 6.2).
    for (const c of [seed[3]!, seed[6]!, seed[10]!]) c.workspace = 2
  }
  /** Mates archived in the last 30 days, for the inbox's Settled group. */
  const archivedMates: ArchivedMate[] = [
    { id: 'c_archived1', name: 'changelog', archived_at: now() - 26 * 3_600_000, last_message: 'Wrote the 0.4 changelog from the merged PRs.' },
  ]
  // One mate on Codex and one on Gemini CLI, to show their marks.
  seed[1].model = 'codex'
  seed[2].model = 'gemini'
  // Workspace settings; variable values stay here, like ttyld's 0600 files.
  // What a picked folder or file holds: `~/code/acme` is a folder of three
  // checkouts, any `.code-workspace` file lists two of them and a docs folder.
  const demoDetect = (raw: string): DetectedSource => {
    const path = raw.trim().replace(/\/+$/, '')
    const repo = (name: string, label = name, submodules: string[] = []) => ({ path: `~/code/acme/${name}`, label, submodules })
    if (path.endsWith('.code-workspace'))
      return { kind: 'code_workspace', path, repos: [repo('api', 'Backend'), repo('web', 'Frontend', ['vendor/ui-kit'])], folders: ['~/code/acme/docs'] }
    if (/\/acme$/.test(path)) return { kind: 'folder', path, repos: [repo('api'), repo('web', 'web', ['vendor/ui-kit']), repo('infra')], folders: [] }
    if (/\/(ttyl|app|clippy|api|web|infra)$/.test(path)) return { kind: 'repo', path, repos: [{ path, label: path.split('/').pop()!, submodules: [] }], folders: [] }
    throw new Error(`no git checkouts in ${path}`)
  }
  // Each team role's blurb: the Team section shows it, and a team mate has it as its role.
  const TEAM_BLURBS: Record<string, string> = {
    pm: 'Picks up an issue, writes a short spec and hands it to eng',
    eng: 'Builds it in its own worktree, runs the tests and opens the PR',
    review: 'Reviews the PR, sends it back or asks you to merge',
  }
  // The lead the owner picked per workspace (`PATCH /v1/workspaces/{n}`); it
  // counts while the mate is open and in the roster, as in ttyld.
  const leads = new Map<number, string>([[2, 'c_demo7']])
  const pickedLead = (n: number) => {
    const c = mates.get(leads.get(n) ?? '')
    return c && ((c.workspace ?? 1) === n || !!c.invited?.includes(n)) ? c.id : null
  }
  // Workspaces with a coding team set up (`?team` starts with one in 1).
  const teamWs = new Set<number>()
  const teamIssues = new Map<number, string>()
  const ISSUE_SOURCES = [
    { id: 'linear', name: 'Linear' },
    { id: 'jira', name: 'Jira' },
    { id: 'github', name: 'GitHub Issues' },
    { id: 'gitlab', name: 'GitLab' },
    { id: 'clickup', name: 'ClickUp' },
  ]
  const wsSettings = new Map<number, { name: string | null; dirs: string[]; worktrees: boolean; sources?: WorkspaceSource[]; context: string; env: Record<string, string>; chat_with?: ChatWith; mate_tasks?: number }>([
    [1, { name: 'ttyl', dirs: ['~/code/ttyl'], worktrees: false, context: 'This is the ttyl repo. Use bun, never npm. Run `bun run test` before saying something works.', env: { API_BASE: 'http://localhost:5179' } }],
    [2, { name: 'site', dirs: ['~/code/site'], worktrees: false, context: 'ttyl.sh: the marketing site.', env: {} }],
  ])
  const wsView = (n: number): WorkspaceView => {
    const st = wsSettings.get(n)
    return {
      n,
      name: st?.name ?? null,
      dirs: st?.dirs ?? [],
      worktrees: st?.worktrees ?? false,
      dir: st?.dirs[0] ?? null,
      repos: st?.dirs ?? [],
      sources: st?.sources ?? [],
      resolved: [
        ...(st?.dirs ?? []).map((path) => ({ path, label: path.split('/').pop() ?? path, submodules: [] })),
        ...(st?.sources ?? []).flatMap((src) => demoDetect(src.path).repos.filter((r) => !src.excluded.includes(r.path))),
      ],
      folders: (st?.sources ?? []).flatMap((src) => demoDetect(src.path).folders),
      context: st?.context ?? '',
      env_keys: Object.keys(st?.env ?? {}).sort(),
      mates: [...mates.values()].filter((c) => (c.workspace ?? 1) === n).sort((a, b) => a.number - b.number).map((c) => c.id),
      github: (st?.dirs ?? []).flatMap((r) => (r === '~/code/ttyl' ? ['warpy-ai/ttyl'] : [])),
      team: teamWs.has(n),
      lead: pickedLead(n),
      ...(st?.dirs.length ? { branch: 'main' } : {}),
      // `?crew`: Crew on in the first workspace, so the router panel can show (#683 screenshots), on worktrees as the home's frames (H1) have it.
      ...(typeof location !== 'undefined' && n === 1 && new URLSearchParams(location.search).has('crew') ? { crew: true, worktrees: true } : {}),
      // How you talk to it (R6); `?only` starts the first workspace in Captain only (R2).
      chat_with: st?.chat_with ?? (typeof location !== 'undefined' && n === 1 && new URLSearchParams(location.search).has('only') ? 'router' : 'mates'),
      mate_tasks: st?.mate_tasks ?? 1,
    }
  }
  /**
   * The log under `?crew` (H4): runs the Captain routed in, handoffs down the
   * map, two bounces back to implement, a result returned and a merge, the
   * newest within the last minutes so their lines pulse.
   */
  const crewEventsDemo = (t: number, who: (name: string) => string) => {
    const min = 60_000
    const raw: [number, string, string | null, string | null, string][] = [
      [150, 'handoff', null, 'r_613', 'router to stage triage, queued: Share links: 3 s timeout'],
      [149, 'claim', 'research', 'r_613', 'took stage triage, epoch 1'],
      [140, 'handoff', 'research', 'r_613', 'to stage implement, queued: Share links: 3 s timeout'],
      [139, 'claim', 'code', 'r_613', 'took stage implement, epoch 1'],
      [127, 'handoff', 'code', 'r_613', 'to stage review, queued: Share links: 3 s timeout'],
      [125, 'claim', 'inbox', 'r_613', 'took stage review, epoch 2'],
      [70, 'handoff', null, 'r_73', 'router to stage triage, queued: Rate limit the share endpoint'],
      [69, 'claim', 'research', 'r_73', 'took stage triage, epoch 1'],
      [60, 'handoff', 'research', 'r_73', 'to stage implement, queued: Rate limit the share endpoint'],
      [58, 'claim', 'code', 'r_73', 'took stage implement, epoch 1'],
      [50, 'handoff', null, 'r_77', 'router to stage triage, queued: Tidy the share sheet errors'],
      [49, 'claim', 'research', 'r_77', 'took stage triage, epoch 1'],
      [44, 'handoff', 'research', 'r_77', 'to stage implement, queued: Tidy the share sheet errors'],
      [40, 'handoff', 'code', 'r_73', 'to stage review, queued: Rate limit the share endpoint'],
      [38, 'claim', 'inbox', 'r_73', 'took stage review, epoch 2'],
      [30, 'handoff', 'inbox', 'r_73', 'to stage implement, queued: Changes asked: the limit needs a test'],
      [25, 'claim', 'code', 'r_73', 'took stage implement, epoch 3'],
      [22, 'claim', 'code', 'r_77', 'took stage implement, epoch 1'],
      [16, 'claim', 'inbox', 'r_60', 'took stage review, epoch 1'],
      [14, 'handoff', 'code', 'r_80', 'to stage review, queued: Review #618 Rate limit /share'],
      [12, 'handoff', 'code', 'r_77', 'to stage review, queued: Tidy the share sheet errors'],
      [11, 'claim', 'inbox', 'r_77', 'took stage review, epoch 2'],
      [9, 'handoff', 'code', 'r_81', 'to stage review, queued: Review #620 Faster cold start'],
      [8, 'lane_clash', 'code', null, "inbox's lane also touches app/src/share/limit.ts"],
      [8, 'lane_clash', 'inbox', null, "code's lane also touches app/src/share/limit.ts"],
      [6, 'claim_done', 'inbox', 'r_60', 'completed'],
      [4, 'handoff', 'inbox', 'r_77', 'to stage implement, queued: Rework: tidy the share sheet errors'],
      [3, 'merge', 'code', null, 'merged: warpy-ai/ttyl#71'],
      [2, 'handoff', null, 'r_82', 'router to stage triage, queued: Faster cold start on battery'],
      // What the mates said while they held one run (H7, B1): ttyld logs replies and statuses with no run, and the Board files them under the one run the mate held.
      [10, 'status', 'code', null, 'started helper #14 for limiter fixtures'],
      [1, 'reply', 'code', null, 'The bucket is in, with a test for a burst of 40. Opening the PR when CI is green.'],
      [5, 'reply', 'perf', null, 'started helper #15 for fixtures'],
      [60, 'ask', 'code', 'r_69', 'approval_request: may it retry a POST without an idempotency key?'],
      [64, 'handoff', null, 'r_69', 'router to stage implement, queued: Retry share uploads on 5xx'],
      [80, 'handoff', null, 'r_75', 'router to stage implement, queued: Replay endpoint in ttyld'],
      // A second implementer and a qa stage, so the mates graph (H7) has a stage with two mates and a run past review.
      [110, 'handoff', null, 'r_604', 'router to stage triage, queued: Share sheet copy'],
      [109, 'claim', 'research', 'r_604', 'took stage triage, epoch 1'],
      [100, 'handoff', 'research', 'r_604', 'to stage implement, queued: Share sheet copy'],
      [99, 'claim', 'code', 'r_604', 'took stage implement, epoch 1'],
      [95, 'handoff', null, 'r_74', 'router to stage triage, queued: Link previews in the bar'],
      [94, 'claim', 'research', 'r_74', 'took stage triage, epoch 1'],
      [85, 'handoff', 'research', 'r_74', 'to stage implement, queued: Link previews in the bar'],
      [84, 'claim', 'perf', 'r_74', 'took stage implement, epoch 1'],
      [62, 'handoff', 'code', 'r_604', 'to stage review, queued: Share sheet copy'],
      [61, 'claim', 'inbox', 'r_604', 'took stage review, epoch 1'],
      [35, 'handoff', 'inbox', 'r_604', 'to stage qa, queued: Share sheet copy'],
      [34, 'claim', 'release', 'r_604', 'took stage qa, epoch 1'],
      // A merged run for its detail (C6), finished before the two-hour lanes begin: a guard refused once, a bounce, a lost lease, then a merge.
      [245, 'handoff', null, 'r_48', 'router to stage triage, queued: Copy link from the share sheet'],
      [245, 'claim', 'research', 'r_48', 'took stage triage, epoch 1'],
      [241, 'handoff', 'research', 'r_48', 'to stage implement, queued: Copy link from the share sheet'],
      [240, 'claim', 'code', 'r_48', 'took stage implement, epoch 2, slot B'],
      [209, 'guard_failed', 'code', 'r_48', 'to stage review: ci_green failed: 2 failing in `share.test.ts`'],
      [206, 'handoff', 'code', 'r_48', 'to stage review, queued: Copy link from the share sheet'],
      [205, 'claim', 'inbox', 'r_48', 'took stage review, epoch 3'],
      [197, 'handoff', 'inbox', 'r_48', 'to stage implement, queued: Changes asked: "the copied toast never goes away"'],
      [196, 'claim', 'code', 'r_48', 'took stage implement, epoch 4'],
      [185, 'claim_lost', 'code', 'r_48', 'implement epoch 4: the worker stopped; ttyld refused a push carrying epoch 4'],
      [184, 'claim', 'perf', 'r_48', 'took stage implement, epoch 5, slot C'],
      [175, 'handoff', 'perf', 'r_48', 'to stage review, queued: Copy link from the share sheet'],
      [174, 'claim', 'inbox', 'r_48', 'took stage review, epoch 6'],
      [169, 'handoff', 'inbox', 'r_48', 'to stage qa, queued: Copy link from the share sheet'],
      [168, 'claim', 'release', 'r_48', 'took stage qa, epoch 7'],
      [154, 'handoff', 'release', 'r_48', 'to stage end, queued: Copy link from the share sheet'],
      [153, 'merge', 'release', null, 'merge_request: warpy-ai/ttyl#611'],
      [152, 'merge', 'release', null, 'merged: warpy-ai/ttyl#611'],
    ]
    raw.sort((a, b) => b[0] - a[0])
    return raw.map(([ago, kind, name, run, detail], i) => ({ seq: i + 1, at: t - ago * min, kind, mate_id: name ? who(name) : null, run, detail }))
  }
  const crewOn = () => typeof location !== 'undefined' && new URLSearchParams(location.search).has('crew')
  /** The Captain's consult under `?crew` (R2, K2): open from the chat's first load until it is stopped. */
  let crewConsult: LiveTalk | null = null
  const shortName = (label: string) => label.replace(/^#\d+\s+(?=\S)/, '')
  /**
   * Who talked to whom under `?crew` (H7, B1 and B3): consults, box reads and
   * recalls across the hour, most between code and inbox on LIN-73, newest last.
   */
  const crewTalksDemo = (): TalkView[] => {
    const t = now()
    const min = 60_000
    const raw: [number, TalkView['kind'], string, string | null, string, string | null, boolean?][] = [
      [58, 'consult', 'research', 'code', 'Is the 429 limit per device or per token?', 'r_73'],
      [52, 'read_box', 'inbox', 'code', 'LIN-73', 'r_73'],
      [47, 'consult', 'code', 'inbox', 'Does a test for the burst count as enough?', 'r_73'],
      [44, 'recall', 'perf', null, 'cold start traces', 'r_74'],
      [41, 'consult', 'perf', 'code', 'Which file owns the share limiter?', 'r_74'],
      [36, 'read_box', 'release', 'inbox', '#604', 'r_604'],
      [33, 'consult', 'inbox', 'code', 'Why is the bucket shared across tokens?', 'r_73'],
      [29, 'consult', 'code', 'research', 'Is Friday the deadline for the limit?', 'r_73'],
      [26, 'read_box', 'code', 'perf', 'LIN-74', 'r_73'],
      [22, 'consult', 'inbox', 'release', 'Does qa run the share tests on device?', 'r_613'],
      [18, 'recall', 'code', null, 'Retry-After in TtylKit', 'r_73'],
      [15, 'consult', 'perf', 'inbox', 'Will review take LIN-74 before LIN-73?', 'r_74', false],
      [11, 'read_box', 'research', 'inbox', '#613', 'r_83'],
      [9, 'consult', 'code', 'inbox', 'Does TtylKit already back off on 429, or do I need to change the client too?', 'r_73'],
      [8, 'consult', 'inbox', 'code', 'Yes. TtylKit honours Retry-After since #588, so the server change is enough.', 'r_73'],
      [3, 'read_box', 'inbox', 'code', 'LIN-73', 'r_73'],
    ]
    return raw.map(([ago, kind, from, to, summary, run, ok], i) => {
      const f = mate(from)
      const to_ = to ? mate(to) : undefined
      return {
        id: `tk_crew${i}`,
        kind,
        workspace: 1,
        from_id: f?.id ?? from,
        from_label: f ? labelOf(f) : from,
        ...(to ? { to_id: to_?.id ?? to, to_label: to_ ? labelOf(to_) : to } : {}),
        summary,
        ...(run ? { run } : {}),
        ok: ok ?? true,
        at: t - ago * min,
      }
    })
  }
  /** The consult in flight under `?crew`: code asks inbox on LIN-73, so the Board's thread and the Talk graph light it. */
  const crewLiveDemo = (t: number, who: (name: string) => string): LiveTalk[] => [
    { id: 'lt_crew', kind: 'consult', workspace: 1, from_id: who('code'), from_label: 'code', to_id: who('inbox'), to_label: 'inbox', summary: 'Is the limiter test enough for review?', run: 'r_73', run_tag: 'LIN-73', started_at: t - 40_000 },
    // `?crew&captain`: the Captain's ended consult with inbox, which dates R1's "asked" chip.
    ...(captainOn() ? [{ id: 'lt_r1', kind: 'consult' as const, workspace: 1, from_id: 'router', from_label: 'Router', to_id: who('inbox'), to_label: 'inbox', summary: 'Can share links ship on Friday?', run: 'r_613', run_tag: '#613', started_at: t - 60_000, ended_at: t - 30_000, ok: true, talk_id: 'tk_r1' }] : []),
  ]
  /** `?crew&captain=r3`: R3's cards in one chat: a delegation in three states, a stage with no free mate, a blocked fanout, finished runs and a stuck run. */
  const captainR3 = (who: (name: string) => string | undefined): RouterChatLine[] => {
    const t = now()
    const line = (ago: number, l: Omit<RouterChatLine, 'tasks' | 'created_at'>): RouterChatLine => ({ tasks: [], created_at: t - ago * 1000, ...l })
    return [
      line(900, { id: 'r3done', role: 'router', kind: 'status', state: 'done', run: 'r_48', run_tag: 'LIN-48', text: 'Copy link from the share sheet is done. #611 merged, 1h 33m, 1 bounce.' }),
      line(800, { id: 'r3hand', role: 'router', kind: 'handoff', run: 'r_51', run_tag: 'LIN-51', from_label: 'research', to_label: 'implement', text: '' }),
      line(700, { id: 'r3say', role: 'router', text: 'Split the way research’s plan says:' }),
      line(600, { id: 'r3t1', role: 'router', kind: 'task', run: 'r_74', run_tag: 'LIN-74', state: 'running', mate_id: who('perf'), since: t - 120_000, text: 'Offline queue in TtylKit' }),
      line(600, { id: 'r3t2', role: 'router', kind: 'task', run: 'r_75', run_tag: 'LIN-75', state: 'ready', mate_id: who('code'), needs: ['r_73'], text: 'Replay endpoint in ttyld' }),
      line(600, { id: 'r3t3', role: 'router', kind: 'task', run: 'r_76', run_tag: 'LIN-76', state: 'ready', mate_id: who('release'), needs: ['r_74', 'r_75'], text: 'Airplane-mode test pass' }),
      line(500, { id: 'r3prop', role: 'router', kind: 'status', state: 'proposal', to_label: 'review', text: 'review has no free mate: 2 waiting, the oldest for 14 min. Start review-2?' }),
      line(400, { id: 'r3fan', role: 'router', kind: 'status', state: 'fanout', run: 'r_60', run_tag: 'LIN-60', task_id: 'k_60', text: 'Slice 2 failed CI twice. The merge step needs all three, so it’s blocked too.', waits: [
        { run: 'r_61', run_tag: 'LIN-61', task_id: 'k_61', stage: 'implement', state: 'completed', task: 'Log wake reason in the shell', mate_id: who('code') },
        { run: 'r_62', run_tag: 'LIN-62', task_id: 'k_62', stage: 'implement', state: 'failed', task: 'Wake handler in ttyld', mate_id: who('perf') },
        { run: 'r_63', run_tag: 'LIN-63', task_id: 'k_63', stage: 'qa', state: 'completed', task: 'Repro script for sleep', mate_id: who('release') },
      ] }),
      line(300, { id: 'r3stuck', role: 'router', kind: 'status', state: 'stuck', run: 'r_66', run_tag: 'LIN-66', text: 'in review for 2h 05m · limit 1h\ninbox holds the claim, last active 48 min ago. No CI runs or messages since.' }),
      line(200, { id: 'r3task', role: 'router', kind: 'task', run: 'r_66', run_tag: 'LIN-66', state: 'running', mate_id: who('inbox'), since: t - 7_500_000, text: 'Spec: offline drafts' }),
    ]
  }
  /** `?crew&captain`: the Captain chat R1 and R7 draw, with the demo's mates (code is eng, inbox is review), in place of the bounce and the live consult. */
  const captainOn = () => typeof location !== 'undefined' && new URLSearchParams(location.search).has('captain')
  /**
   * `?catalog=held`: the account-scoped model catalog with something wrong
   * (lib/agents.ts, the contract in #1039). Claude's login turned Fable down,
   * Codex is signed out, and Gemini's list is the last one ttyl could read.
   * Without it every agent reads fresh, as a working Mac does.
   */
  const heldCatalog = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('catalog') === 'held'
  /** `GET /v1/agents` with each row's `catalog`, as a daemon that reads the logins answers. */
  const demoAgents = (): AgentView[] => {
    const fresh = (source: AgentCatalogView['source']): AgentCatalogView => ({ revision: 12, status: 'fresh', source, account_known: true, last_success_at: now() - 90_000, unavailable_models: [] })
    return DEMO_AGENTS.map((a) => {
      const source: AgentCatalogView['source'] = a.id === 'claude' ? 'claude_initialize' : a.id === 'codex' ? 'codex_model_list' : a.id === 'gemini' ? 'cli' : 'acp_session'
      if (!heldCatalog()) return { ...a, catalog: fresh(source) }
      if (a.id === 'claude') return { ...a, catalog: { ...fresh(source), unavailable_models: ['fable'] } }
      if (a.id === 'codex') return { ...a, catalog: { ...fresh(source), status: 'disconnected', account_known: false } }
      if (a.id === 'gemini') return { ...a, catalog: { ...fresh(source), status: 'stale', last_success_at: now() - 3_600_000 } }
      return { ...a, catalog: fresh(source) }
    })
  }
  /**
   * `?seed=prose`: a Captain transcript that is nothing but prose, for proving
   * text selection, Copy and paste (scripts/verify/README.md). Every line is a
   * plain `text` line, so each renders one `.router-text` paragraph, the lines
   * are adjacent so a drag can cross two of them, and each is long enough to
   * wrap at 1440px. The timestamps are fixed offsets, so two runs select the
   * same characters. It overrides the other Captain seeds and works with
   * `?team` too, where the Captain seeds below do not apply and the transcript
   * has no two adjacent wrapping paragraphs for a drag to span.
   */
  /**
   * `?seed=markdown`: a Captain transcript whose replies carry every piece of
   * markdown the panel renders (components/Reply.tsx) — a heading, a list, a
   * table, a fenced diff, bold and inline code, a link and an artifact name —
   * so a run can see that each lands and nothing overflows the panel's width.
   * Works with `?team` too.
   */
  const markdownSeeded = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('seed') === 'markdown'
  const captainMarkdown = (): RouterChatLine[] => {
    const t = now()
    const line = (ago: number, id: string, role: RouterChatLine['role'], text: string): RouterChatLine => ({ id, role, text, tasks: [], created_at: t - ago * 1000 })
    return [
      line(600, 'md1', 'owner', 'Where did the queued writes fix land, and what is still open on it?'),
      line(540, 'md2', 'router', [
        '## Where it landed',
        '',
        'In the **share endpoint**, not the writer. The queue drains on a timer now, so a slow disk stops blocking the reply.',
        '',
        '- `drainQueue` runs every 200 ms, or on close',
        '- the rate limit shares its timeout',
        '- CI has been green since Tuesday',
        '',
        '| Run | Stage | State |',
        '| --- | --- | --- |',
        '| LIN-73 | implement | working |',
        '| LIN-77 | implement | sent back |',
        '| #613 | review | green |',
      ].join('\n')),
      line(420, 'md3', 'owner', 'And the retry? Show me the change.'),
      line(360, 'md4', 'router', [
        'A drain that fails mid-batch retries the whole batch rather than the rest of it:',
        '',
        '```diff',
        '-  for (const row of batch) await write(row)',
        '+  for (const row of batch.slice(done)) await write(row)',
        '```',
        '',
        '> Only reachable when the disk is already refusing writes, so it reads as a follow-up.',
        '',
        'The measurements are in `evidence.md`, and the run is at https://github.com/warpy-ai/ttyl/pull/1046.',
      ].join('\n')),
    ]
  }
  const proseSeeded = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('seed') === 'prose'
  const captainProse = (): RouterChatLine[] => {
    const t = now()
    const line = (ago: number, id: string, role: RouterChatLine['role'], text: string): RouterChatLine => ({ id, role, text, tasks: [], created_at: t - ago * 1000 })
    return [
      line(600, 'prose1', 'owner', 'Where did the queued writes fix land, and is it safe to cut the Friday build from it?'),
      line(540, 'prose2', 'router', 'It landed in the share endpoint, not the writer: the queue now drains on a timer instead of on every append, so a slow disk stops blocking the reply.'),
      line(480, 'prose3', 'router', 'Friday is safe from it. The change is behind the same timeout the rate limit uses, and both have been green in CI since Tuesday morning.'),
      line(420, 'prose4', 'owner', 'Good. What is still open on it that I would want to know before the build goes out?'),
      line(360, 'prose5', 'router', 'One thing: a drain that fails mid-batch retries the whole batch rather than the rest of it, so a repeated failure writes the early rows twice.'),
      line(300, 'prose6', 'router', 'That is only reachable when the disk is already refusing writes, so it reads as a follow-up rather than something to hold the build for.'),
    ]
  }
  const captainR1 = (who: (name: string) => string | undefined): RouterChatLine[] => {
    const t = now()
    const line = (ago: number, l: Omit<RouterChatLine, 'tasks' | 'created_at'>): RouterChatLine => ({ tasks: [], created_at: t - ago * 1000, ...l })
    return [
      line(400, { id: 'r1done', role: 'router', kind: 'status', state: 'done', run: 'r_48', run_tag: 'LIN-48', text: 'Copy link from the share sheet is done. #611 merged.' }),
      line(120, { id: 'r1ask', role: 'owner', text: 'Can share links ship on Friday? And rate limit the share endpoint, it’s getting hammered.' }),
      line(110, { id: 'r1two', role: 'router', text: 'Two parts. The rate limit is small and well understood, so it skipped plan:' }),
      line(100, { id: 'r1task', role: 'router', kind: 'task', run: 'r_73', run_tag: 'LIN-73', state: 'running', mate_id: who('code'), since: t - 60_000, text: 'Rate limit the share endpoint' }),
      line(90, { id: 'r1fri', role: 'router', text: 'For Friday I asked inbox, since it has #613 open.' }),
      line(30, { id: 'r1ans', role: 'router', kind: 'answer', from_label: 'inbox', talk_id: 'tk_r1', run_tag: '#613', text: 'Safe for Friday once the 3 s timeout lands. It’s in #613 and CI is green. Still open: may previews fetch private addresses?' }),
      line(20, { id: 'r1so', role: 'router', text: 'So Friday works if you settle code’s ask:' }),
      line(10, { id: 'r1q', role: 'router', kind: 'ask', from_label: 'code', run: 'r_42', run_tag: 'LIN-42', options: ['Public only', 'Allow private'], text: 'Should link previews fetch from private addresses, like 10.x and 192.168.x?' }),
    ]
  }
  /** The bounce `?crew` shows in the Captain (C7): its state follows what the owner does with it. */
  const crewBounce: RouterChatLine = {
    id: 'rcb57', role: 'router', text: 'LIN-57 went review → implement 3 times. Limit is 2.', tasks: [], created_at: Date.now() - 4 * 60_000, kind: 'bounce',
    run: 'r_57', run_tag: 'LIN-57', from_label: 'review', to_label: 'implement',
    bounce: { left: 'review', rounds: 3, limit: 2, note: 'the tests skip the empty state.' },
  }
  /** `GET /v1/crew/debug` under `?crew`: H8's five stages, five queued (one offered to a mate first), six claims and a block, the log (with a lane clash) and today's counts. */
  const crewBoardDemo = () => {
    const t = now()
    const who = (name: string) => mate(name)?.id ?? name
    // H8's five stages, each staffed across agents: research (Claude) on pm, code (Codex) and perf on eng, inbox (Gemini, ACP) on review, release on qa.
    const stage = (name: string, role: string, mate: string, run: string | null, to: { stage: string; when?: string; guard?: string; bounces?: number }[]) => ({ stage: name, role, queued: 0, mates: [{ mate_id: who(mate), label: mate, busy: !!run, run }], to })
    return {
      crew: true,
      stages: [
        stage('triage', 'pm', 'research', 'r_83', [{ stage: 'plan', when: 'it touches 2+ services' }, { stage: 'implement', when: 'small, well understood' }, { stage: 'end' }]),
        stage('plan', 'pm', 'research', 'r_79', [{ stage: 'implement' }]),
        // The guards a handoff passes and the bounce limit (C2, C6).
        { ...stage('implement', 'eng', 'code', 'r_73', [{ stage: 'review', guard: 'pr_open, ci_green' }]), mates: [{ mate_id: who('code'), label: 'code', busy: true, run: 'r_73' }, { mate_id: who('perf'), label: 'perf', busy: true, run: 'r_74' }] },
        stage('review', 'review', 'inbox', 'r_613', [{ stage: 'implement', when: 'changes asked', bounces: 2 }, { stage: 'qa' }]),
        stage('qa', 'qa', 'release', null, [{ stage: 'implement', when: 'checks fail' }, { stage: 'end', guard: 'ci_green' }]),
      ],
      queue: [
        { stage: 'implement', role: 'eng', kind: 'rework', run: 'r_77', run_tag: 'LIN-77', from: 'review', task: 'Rework: tidy the share sheet errors', enqueued_at: t - 4 * 60_000, prefer: who('code'), prefer_until: t + 6 * 60_000 },
        { stage: 'implement', role: 'eng', kind: 'new', run: 'r_80', run_tag: 'LIN-80', from: 'plan', task: 'Rate limit /share per token', enqueued_at: t - 14 * 60_000 },
        { stage: 'implement', role: 'eng', kind: 'new', run: 'r_81', run_tag: 'LIN-81', from: 'triage', task: 'Faster cold start', enqueued_at: t - 9 * 60_000 },
        { stage: 'triage', role: 'pm', kind: 'new', run: 'r_82', run_tag: 'LIN-82', from: 'router', task: 'Faster cold start on battery', enqueued_at: t - 2 * 60_000 },
        { stage: 'qa', role: 'qa', kind: 'new', run: 'r_604', run_tag: '#604', from: 'review', task: 'Share sheet copy', enqueued_at: t - 6 * 60_000 },
      ],
      leases: [
        { stage: 'implement', run: 'r_73', run_tag: 'LIN-73', mate_id: who('code'), epoch: 3, lease_until: t + 221_000, task: 'Rate limit the share endpoint', claimed_at: t - 25 * 60_000 },
        { stage: 'implement', run: 'r_51', run_tag: 'LIN-51', mate_id: who('code'), epoch: 1, lease_until: t + 240_000, task: 'Offline queue in TtylKit', claimed_at: t - 41 * 60_000 },
        { stage: 'review', run: 'r_613', run_tag: '#613', mate_id: who('inbox'), epoch: 2, lease_until: t + 69_000, task: 'Share links: 3 s timeout', claimed_at: t - 125 * 60_000 },
        { stage: 'implement', run: 'r_74', run_tag: 'LIN-74', mate_id: who('perf'), epoch: 1, lease_until: t + 300_000, task: 'Link previews in the bar', claimed_at: t - 84 * 60_000 },
        { stage: 'triage', run: 'r_83', run_tag: 'LIN-83', mate_id: who('research'), epoch: 1, lease_until: t + 180_000, task: 'Crash on wake from sleep', claimed_at: t - 6 * 60_000 },
        { stage: 'plan', run: 'r_79', run_tag: 'LIN-79', mate_id: who('research'), epoch: 1, lease_until: t + 200_000, task: 'Spec: offline drafts', claimed_at: t - 18 * 60_000 },
      ],
      tasks: [
        { id: 'k_73', run: 'r_73', run_tag: 'LIN-73', stage: 'implement', state: 'claimed', needs: [], task: 'Rate limit the share endpoint' },
        { id: 'k_75', run: 'r_75', run_tag: 'LIN-75', stage: 'implement', state: 'waiting', needs: ['k_73'], task: 'Replay endpoint in ttyld' },
        { id: 'k_69', run: 'r_69', run_tag: 'LIN-69', stage: 'implement', state: 'blocked', needs: [], block_kind: 'blocked', block_reason: 'Needs you: may it retry a POST without an idempotency key?', task: 'Retry share uploads on 5xx' },
        { id: 'k_60', run: 'r_60', run_tag: 'LIN-60', stage: 'implement', state: 'blocked', needs: [], block_kind: 'needs_failed', block_reason: 'CI failed twice. The fanout is blocked until you pick', task: 'Wake handler in ttyld' },
      ],
      talking: crewLiveDemo(t, who),
      claims: [],
      events: crewEventsDemo(t, who),
      last_seq: crewEventsDemo(t, who).length,
      warnings: [],
      max_running: 9,
      today: { since: new Date(t).setHours(0, 0, 0, 0), routed: 6, returned: 2, merged: 4 },
    }
  }
  /**
   * The Crew tab's states (C10), each a switch beside `?crew`: `crewidle`, the
   * map before any run; `crewproblems`, a stage no mate works and a guard
   * ttyld doesn't know; `crewdown`, ttyld answering a tab as it opens, then
   * out of reach.
   */
  const crewState = (): 'idle' | 'problems' | 'down' | null => {
    if (typeof location === 'undefined') return null
    const q = new URLSearchParams(location.search)
    return q.has('crewidle') ? 'idle' : q.has('crewproblems') ? 'problems' : q.has('crewdown') ? 'down' : null
  }
  const crewStatesDemo = (state: 'idle' | 'problems' | 'down') => {
    const t = now()
    const on = (name: string, run: string | null = null) => ({ mate_id: mate(name)?.id ?? name, label: name, busy: !!run, run })
    const queued = (stage: string, role: string, run: string, kind = 'new') => ({ stage, role, kind, run, from: 'router', task: `Run ${run}`, enqueued_at: t - 5 * 60_000 })
    const base = { crew: true, events: [], last_seq: 0, talking: [], claims: [], leases: [], tasks: [] }
    if (state === 'problems') {
      return {
        ...base,
        stages: [
          { stage: 'triage', role: 'pm', queued: 1, mates: [on('research', 'r_82')], to: [{ stage: 'implement' }] },
          { stage: 'implement', role: 'eng', queued: 2, mates: [on('code', 'r_73'), on('perf', 'r_74')], to: [{ stage: 'review', guard: 'ci_pass' }] },
          { stage: 'review', role: 'reviewer', queued: 1, mates: [], to: [{ stage: 'end' }, { stage: 'implement', when: 'changes asked' }] },
        ],
        queue: [queued('triage', 'pm', 'r_85'), queued('implement', 'eng', 'r_77'), queued('implement', 'eng', 'r_78'), queued('review', 'reviewer', 'r_613')],
        warnings: ["implement → review: `ci_pass` isn't a guard. Did you mean `ci_green`?"],
      }
    }
    const idle = state === 'idle'
    const busy = (run: string) => (idle ? null : run)
    return {
      ...base,
      stages: [
        { stage: 'triage', role: 'pm', queued: idle ? 0 : 1, mates: [on('research', busy('r_82'))], to: [{ stage: 'plan', when: 'needs a plan' }, { stage: 'implement', when: 'small, well understood' }, { stage: 'end', when: 'not a task' }] },
        { stage: 'plan', role: 'pm', queued: 0, mates: [on('scout', busy('r_84'))], to: [{ stage: 'implement' }] },
        { stage: 'implement', role: 'eng', queued: idle ? 0 : 3, mates: [on('code', busy('r_73')), on('perf', busy('r_74'))], to: [{ stage: 'review', guard: 'ci_green' }] },
        { stage: 'review', role: 'review', queued: 0, mates: [on('inbox', busy('r_613'))], to: [{ stage: 'qa', guard: 'approved' }, { stage: 'implement', when: 'changes asked' }] },
        { stage: 'qa', role: 'qa', queued: idle ? 0 : 1, mates: [on('release')], to: [{ stage: 'end', guard: 'checks_pass' }, { stage: 'implement', when: 'checks fail' }] },
      ],
      queue: idle ? [] : [queued('triage', 'pm', 'r_85'), queued('implement', 'eng', 'r_77', 'rework'), queued('implement', 'eng', 'r_78'), queued('implement', 'eng', 'r_79'), queued('qa', 'qa', 'r_604')],
      warnings: [],
    }
  }
  // `crewdown`: when a tab last read the log's tail as it opened; the board read beside it is answered, every later read fails.
  let crewOpened = 0
  // The highest workspace number ever used: as in ttyld, a removed one never comes back.
  let wsSeq = 0
  const workspaceApi = (method: string, rid: string | undefined, body: unknown): unknown => {
    if (!rid && method === 'POST') {
      const used = [...mates.values()].map((c) => c.workspace ?? 1).concat([...wsSettings.keys()], [wsSeq])
      return workspaceApi('PUT', String(Math.max(0, ...used) + 1), body)
    }
    if (!rid) {
      const ns = new Set([...mates.values()].map((c) => c.workspace ?? 1).concat([...wsSettings.keys()]))
      return [...ns].sort((a, b) => a - b).map(wsView)
    }
    if (rid === 'detect') return demoDetect((body as { path: string }).path)
    const n = Number(rid)
    if (!(Number.isInteger(n) && n >= 1)) throw new Error('workspaces are numbered from 1')
    if (method === 'GET') return wsView(n)
    if (method === 'PATCH') {
      const lead = (body as { lead?: string | null }).lead
      if (lead) {
        const c = mates.get(lead)
        if (!c) throw new Error(`no open mate \`${lead}\``)
        if (c.parent) throw new Error("a helper can't lead a project")
        if ((c.workspace ?? 1) !== n && !c.invited?.includes(n)) throw new Error(`#${c.number} isn't in workspace ${n}'s roster`)
        leads.set(n, lead)
      } else if (lead === null) leads.delete(n)
      const workspace = wsView(n)
      events.emit({ type: 'workspace', workspace })
      return workspace
    }
    if (method === 'DELETE') {
      if (n === 1) throw new Error("workspace 1 always stays: it's where new mates start")
      const moved = [...mates.values()].filter((c) => (c.workspace ?? 1) === n)
      for (const c of moved) {
        c.workspace = 1
        emitMate(c)
      }
      // Its invited mates leave its roster.
      for (const c of mates.values())
        if (c.invited?.includes(n)) {
          c.invited = c.invited.filter((x) => x !== n)
          emitMate(c)
        }
      wsSettings.delete(n)
      events.emit({ type: 'workspace_removed', n })
      return { moved: moved.map((c) => c.id) }
    }
    const p = body as PutWorkspace
    const st = wsSettings.get(n) ?? { name: null, dirs: [], worktrees: false, context: '', env: {} }
    if (p.name !== undefined) st.name = p.name?.trim() || null
    const dirs = p.dirs ?? (p.dir !== undefined || p.repos !== undefined ? [p.dir ?? st.dirs[0] ?? '', ...(p.repos ?? st.dirs.slice(1))] : undefined)
    if (dirs) {
      const bad = dirs.find((d) => d.trim() && !d.trim().startsWith('/') && !d.trim().startsWith('~/'))
      if (bad) throw new Error(`${bad}: use a full path, like ~/code/app`)
      st.dirs = [...new Set(dirs.map((d) => d.trim()).filter(Boolean))]
    }
    if (p.worktrees !== undefined) st.worktrees = p.worktrees
    if (p.chat_with !== undefined) st.chat_with = p.chat_with
    if (p.mate_tasks !== undefined) st.mate_tasks = p.mate_tasks
    if (p.sources !== undefined) st.sources = p.sources
    if (p.context !== undefined) st.context = p.context ?? ''
    for (const [k, v] of Object.entries(p.env ?? {})) {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(k) || /^(TTYL_|ANTHROPIC_|CLAUDE_)/.test(k)) throw new Error(`\`${k}\` can't be a workspace variable`)
      if (v == null) delete st.env[k]
      else st.env[k] = v
    }
    wsSettings.set(n, st)
    wsSeq = Math.max(wsSeq, n)
    const workspace = wsView(n)
    events.emit({ type: 'workspace', workspace })
    const idle = workspace.mates.filter((id) => mates.get(id)?.status === 'waiting')
    return { workspace, restarted: idle, pending: workspace.mates.filter((id) => !idle.includes(id)) }
  }
  // GitHub sign-in (docs/SPEC.md, "GitHub"): `?github=in` starts signed in.
  const ghSignedIn = typeof location !== 'undefined' && new URLSearchParams(location.search).get('github') === 'in'
  const github: GithubView = {
    available: true,
    signed_in: ghSignedIn,
    login: ghSignedIn ? 'sam' : null,
    avatar_url: null,
    install_url: 'https://github.com/apps/ttyl-codes/installations/new',
    pending: null,
    error: null,
  }
  const ghRepos: GithubRepo[] = [
    ['warpy-ai/ttyl', true, 'ttyl: a desk of coding-agent mates for macOS', '2026-11-26T08:00:00Z'],
    ['warpy-ai/site', false, 'ttyl.sh', '2026-11-25T18:00:00Z'],
    ['warpy-ai/rare-ui', false, 'Rare UI components', '2026-11-20T10:00:00Z'],
    ['sam/dotfiles', false, null, '2026-11-02T10:00:00Z'],
    ['sam/blog', false, 'Notes and essays', '2026-10-12T10:00:00Z'],
    ['warpy-ai/infra', true, 'Terraform and deploys', '2026-09-30T10:00:00Z'],
    ['warpy-ai/billing', true, 'Stripe webhooks and invoices', '2026-09-01T10:00:00Z'],
  ].map(([full_name, priv, description, pushed_at]) => ({
    full_name: full_name as string,
    private: priv as boolean,
    description: description as string | null,
    pushed_at: pushed_at as string,
  }))
  const githubApi = (method: string, sub: string | undefined, body: unknown): unknown => {
    const emit = () => events.emit({ type: 'github', github: { ...github } })
    if (!sub && method === 'GET') return { ...github }
    if (!sub && method === 'DELETE') {
      Object.assign(github, { signed_in: false, login: null, pending: null, error: null })
      emit()
      return { ...github }
    }
    if (sub === 'login') {
      github.pending = { user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', expires_at: Date.now() + 900_000 }
      github.error = null
      // The owner types the code on GitHub a few seconds later.
      setTimeout(() => {
        if (!github.pending) return
        Object.assign(github, { signed_in: true, login: 'sam', pending: null })
        emit()
      }, 4000)
      emit()
      return { ...github }
    }
    if (!github.signed_in) throw new Error('sign in to GitHub first')
    if (sub === 'repos') return ghRepos
    if (sub === 'clone') {
      const full = (body as { full_name: string }).full_name
      return { path: `~/ttyl/repos/${full}`, cloned: true }
    }
    throw new Error('not found')
  }
  for (const c of seed) {
    mates.set(c.id, c)
    messages.set(c.id, [])
  }
  for (const [n, title, last, age] of [
    [8, 'Profile the cold start', 'Cold start is 1.8 s; 1.1 s of it is loading fonts.', 26],
    [12, 'Compare Paddle and Lemon Squeezy fees', 'Paddle wins below $40 a month.', 50],
  ] as const) {
    const c = mates.get(`c_demo${n}`)!
    const s = { ...newSession(c, title), state: 'done' as const, updated_at: now() - age * 3_600_000, last_message: last }
    sessions.set(c.id, [s])
    Object.assign(c, { session: s.id, asleep: true, settled_since: s.updated_at, last_reply: last })
  }
  /** Each mate's recent turns (GET /v1/mates/:id/turns). */
  const turns = new Map<string, TurnView[]>()
  mates.get('c_demo1')!.unread = 1
  mates.get('c_demo2')!.profile = 'code'
  // `?catalog=held`: a mate on a model its login turned down, with its queue waiting on a replacement.
  if (heldCatalog()) Object.assign(mates.get('c_demo1')!, { model: 'fable', model_access_held: true })
  // `?catalog=signed-out`: that mate's agent needs its sign-in (components/SignIn.tsx).
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('catalog') === 'signed-out') mates.get('c_demo1')!.sign_in = 'claude auth login'
  const earlier = msg('c_demo1', 'user', 'is the 2.11 tray bug fixed upstream?', 3_400_000)
  const later = msg('c_demo1', 'user', 'did the vibrancy change break anything for us?', 2_600_000)
  const asked = msg('c_demo1', 'user', "what's new in Tauri 2.12?", 900_000)
  messages.get('c_demo1')!.push(
    earlier,
    msg('c_demo1', 'mate', 'Yes, fixed in 2.11.3: the tray menu no longer opens twice on a double click.', 3_380_000, { reply_to: earlier.id }),
    later,
    msg('c_demo1', 'mate', 'No. We set the effect ourselves, so the new default never applies. One line to drop after we upgrade.', 2_540_000, { reply_to: later.id }),
    asked,
    msg('c_demo1', 'system', 'Searched the web for tauri 2.12 release notes', 870_000, {
      search: { query: 'tauri 2.12 release notes', status: 'done', sources: TAURI_SOURCES },
    }),
    msg(
      'c_demo1',
      'mate',
      'Short version: faster cold starts and a proper tray API on macOS. Three details worth knowing:\n\n1. `TrayIconBuilder` now takes a template image directly.\n2. Window vibrancy moved into core.\n3. The updater signs with minisign by default.\n\n```rust\nlet tray = TrayIconBuilder::new()\n    .icon(template)\n    .icon_as_template(true)\n    .build(app)?;\n```',
      840_000,
      { reply_to: asked.id },
    ),
  )
  // Artifacts the research mate published: a plan with two versions, a list and an icon.
  const plans = [
    '# Meal plan\n\n| Day | Dinner |\n| --- | --- |\n| Mon | Lentil soup |\n| Tue | Tacos |\n| Wed | Pasta |\n',
    '# Meal plan\n\nLess cooking midweek, as you asked.\n\n| Day | Dinner |\n| --- | --- |\n| Mon | Lentil soup |\n| Tue | Leftover soup |\n| Wed | Pasta |\n\n- [ ] Buy lentils\n- [ ] Buy pasta\n',
  ]
  publish('c_demo1', 'meal-plan.md', 'Meal plan', 'doc', plans[0]!, 600_000)
  publish('c_demo1', 'meal-plan.md', 'Meal plan', 'doc', plans[1]!, 500_000)
  publish('c_demo1', 'shopping.csv', 'Shopping list', 'table', 'item,qty,where\nLentils,500 g,Market\n"Pasta, penne",1 kg,Market\nTortillas,12,Corner shop\n', 400_000)
  publish('c_demo1', 'tray-icon.svg', 'Tray icon', 'image', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="96" height="96"><rect x="4" y="8" width="24" height="16" rx="4" fill="none" stroke="#e8a33d" stroke-width="2"/><circle cx="16" cy="16" r="3" fill="#e8a33d"/></svg>\n', 300_000)
  if (captainRefsSeeded()) publish('c_demo2', 'meal-plan-alt.md', 'Meal plan', 'doc', '# Meal plan\n\nThe batch-cooking variant.\n', 100_000)
  // `?seed=settings`: six artifacts, so Settings › Artifacts wraps its grid.
  if (settingsSeeded()) {
    publish('c_demo1', 'swipe-back.md', 'Swipe back, before and after', 'doc', '# Swipe back\n\nBefore and after the gesture fix.\n', 250_000)
    publish('c_demo1', 'hash-links.md', 'Hash links plan', 'doc', '# Hash links\n\n- [ ] Parse the hash\n- [ ] Scroll to it\n', 200_000)
    publish('c_demo1', 'i18n-slice.md', 'i18n slice 1', 'doc', '# i18n slice 1\n\nThe settings window in pt-BR.\n', 150_000)
  }
  // A helper the research mate started, on Codex, still working.
  {
    const h = newMate(10, 'tray-repro', 'running', 'building the repro app')
    Object.assign(h, { slot: 0, model: 'codex', parent: 'c_demo1', created_at: now() - 300_000 })
    mates.set(h.id, h)
    messages.set(h.id, [
      msg(h.id, 'user', 'Build a minimal Tauri 2.12 app that opens a tray menu on double click, and tell me whether the menu still opens twice.', 300_000, { from: '#1 research' }),
      msg(h.id, 'mate', 'Scaffolded `tray-repro` with the 2.12 template. Building now; I will double-click the tray icon twenty times and count the menus.', 240_000),
      msg(h.id, 'mate', 'Repro is up as #82. 20 double clicks, 20 menus: fixed.\n- tray code lives in src-tauri/src/tray.rs\n- run it with `bun tauri dev --features tray-repro`\n- upstream fix: https://github.com/tauri-apps/tauri/pull/12345', 120_000),
    ])
    // Its report reaches the parent, which sums it up.
    const report = msg('c_demo1', 'user', 'Your helper #10 tray-repro says:\n\nRepro is up as #82. 20 double clicks, 20 menus: fixed.\n• tray code lives in src-tauri/src/tray.rs\n• run it with --features tray-repro', 110_000, { from: '#10 tray-repro' })
    messages.get('c_demo1')!.push(
      report,
      msg('c_demo1', 'mate', '#10 confirms the double-click bug is gone on 2.12: 20/20 single menus in the repro (#82). The fix is upstream in tauri-apps/tauri#12345, so we can drop the debounce in src-tauri/src/tray.rs and the `TRAY_DEBOUNCE_MS` env var once we bump. Want me to open that PR?', 100_000, { reply_to: report.id }),
    )
    mates.get('c_demo1')!.prs = [{ repo: 'warpy-ai/ttyl', number: 82, url: 'https://github.com/warpy-ai/ttyl/pull/82', state: 'open', title: 'Tray double-click repro' }]
  }
  // Each inbox row shows the first line of the mate's latest reply.
  for (const [mid, list] of messages) {
    const c = mates.get(mid)
    const last = [...list].reverse().find((m) => m.role === 'mate')
    if (c && last && !c.last_reply) c.last_reply = last.text.split('\n').find((l) => l.trim())?.trim()
  }
  // research is a global mate (docs/PROJECTS-PHASE-3.md, 3.3), at home in
  // ttyl: Mod+K "Invite research to site" makes it site's guest, after its own
  // mates. Its wrapped-up sessions keep the line the wrap-up left, which its
  // journal and session menu show; one ran in site while it was invited.
  {
    const research = mates.get('c_demo1')!
    Object.assign(research, { global: true })
    const list = sessionsOf(research)
    for (const [title, outcome, workspace, state, hours] of [
      ['Tray menu on double click', 'The double-click tray bug is fixed upstream in 2.11.3; nothing to change on our side.', 1, 'waiting', 26],
      ['Pricing page headline', 'Drafted three headlines for the pricing page; you picked “Mates that remember”.', 2, 'done', 50],
    ] as const)
      list.push({ ...newSession(research, title, workspace), state, outcome, updated_at: now() - hours * 3_600_000, last_message: outcome })
  }
  /** The wrap-up's line for a session it leaves: ttyld's fallback, the mate's last reply's first line. */
  const outcomeOf = (c: MateView, session: string): string | undefined =>
    [...(messages.get(c.id) ?? [])]
      .reverse()
      .find((m) => m.role === 'mate' && m.session === session)
      ?.text.split('\n')
      .find((l) => l.trim())
      ?.trim()
      .slice(0, 120)
  // Subagents the research mate started (docs/DESIGN.md, "Helpers and side panels").
  const subagents = new Map<string, SubagentDetail[]>()
  {
    const t0 = Date.now()
    subagents.set('c_demo1', [
      {
        id: 'task_scout',
        status: 'completed',
        description: 'Search Tauri issues for the tray bug',
        agent_type: 'general-purpose',
        name: 'scout',
        prompt: 'Search the Tauri GitHub issues for the macOS tray menu opening twice. Report the issue and the fixing release, links only.',
        background: true,
        tokens: 18_420,
        tool_uses: 6,
        duration_ms: 48_000,
        result: 'tauri-apps/tauri#11204: the tray menu opened twice on a double click. Fixed in 2.11.3.',
        started_at: t0 - 3_420_000,
        ended_at: t0 - 3_372_000,
        entries: [
          { kind: 'tool', text: 'WebSearch tauri tray menu opens twice macOS', at: t0 - 3_410_000 },
          { kind: 'tool', text: 'WebFetch https://github.com/tauri-apps/tauri/issues/11204', at: t0 - 3_400_000 },
          { kind: 'text', text: 'Found it: #11204, closed by the 2.11.3 release.', at: t0 - 3_380_000 },
        ],
      },
      {
        id: 'task_explore',
        status: 'running',
        description: 'Find our TrayIconBuilder call sites',
        agent_type: 'Explore',
        prompt: 'Find every place we build the tray icon, and whether it passes a template image.',
        background: false,
        tokens: 6_100,
        tool_uses: 2,
        duration_ms: 9_000,
        summary: 'Reading the tray setup in lib.rs',
        last_tool: 'Read',
        started_at: t0 - 9_000,
        entries: [
          { kind: 'tool', text: 'Grep TrayIconBuilder', at: t0 - 8_000 },
          { kind: 'tool', text: 'Read app/src-tauri/src/lib.rs', at: t0 - 4_000 },
        ],
      },
    ])
    // The running one carries on for a while, then reports back.
    const steps: [string, SubagentDetail['entries'][number]['kind'], string?][] = [
      ['Grep icon_as_template', 'tool', 'Checking for template images'],
      ['One call site, in lib.rs setup(). It passes a PNG, not a template image.', 'text'],
      ['Read app/src-tauri/icons/tray.png', 'tool', 'Looking at the tray icon'],
    ]
    let step = 0
    const tick = setInterval(() => {
      const list = subagents.get('c_demo1')
      const a = list?.find((x) => x.id === 'task_explore')
      if (!a || a.status !== 'running') return clearInterval(tick)
      const now = Date.now()
      const s = steps[step++]
      const added = s ? [{ kind: s[1], text: s[0], at: now }] : []
      a.entries.push(...added)
      a.tool_uses += s?.[1] === 'tool' ? 1 : 0
      a.tokens += 2_300
      a.duration_ms = now - a.started_at
      if (s?.[2]) a.summary = s[2]
      if (!s) {
        a.status = 'completed'
        a.ended_at = now
        a.result = 'One call site: setup() in lib.rs builds the tray from tray.png with icon_as_template(false). Switching to a template image is one line.'
        clearInterval(tick)
      }
      const { entries: _all, ...view } = a
      events.emit({ type: 'subagent', mate_id: 'c_demo1', subagent: view, entries: added })
    }, 6000)
  }
  const suite = msg('c_demo2', 'user', 'run the test suite and fix what breaks', 300_000)
  messages.get('c_demo2')!.push(
    msg('c_demo2', 'mate', 'Opened #76 for the settle-on-merge work. While testing I saw the tray bug from #12 again; it looks unrelated.\n\n- **#76, #80:** ready, CI passes.\n- **#81–#84:** stacked on #80; hold on #83/#84.\n- **Issues:** #12 waits on you; `gh issue view 15` shows #15 is a duplicate.', 420_000),
    suite,
    // Codex searched before it touched the window code.
    msg('c_demo2', 'system', 'Searched the web for tauri window vibrancy macOS', 280_000, {
      search: { query: 'tauri window vibrancy macOS', status: 'done', sources: VIBRANCY_SOURCES },
    }),
  )
  // Turns, live (docs/DESIGN.md, "Live turns"): the research mate's last
  // answer unfolds from "Worked for", and the code mate streams as it works.
  {
    const at = (ago: number) => Date.now() - ago
    turns.set('c_demo1', [
      {
        turn: asked.id,
        started_at: at(900_000),
        ended_at: at(840_000),
        entries: [
          { kind: 'thinking', text: 'The person wants the highlights, not the whole changelog. Check the release notes, then what touches our tray and vibrancy code.', at: at(898_000) },
          { kind: 'tool', text: 'WebSearch tauri 2.12 release notes', at: at(890_000) },
          { kind: 'tool', text: 'WebFetch https://v2.tauri.app/blog/tauri-2-12/', at: at(880_000) },
          { kind: 'tool', text: 'Grep TrayIconBuilder src-tauri/src', at: at(860_000) },
        { kind: 'tool', text: 'Bash xcrun simctl io booted screenshot tray.png', input: 'xcrun simctl io booted screenshot tray.png', at: at(855_000) },
          { kind: 'text', text: 'Our tray setup builds the icon from a PNG; 2.12 takes a template image directly.', at: at(850_000) },
        ],
        plan: [
          { text: 'Read the 2.12 release notes', state: 'done', since: at(875_000) },
          { text: 'Check what touches our tray and vibrancy code', state: 'done', since: at(852_000) },
          { text: 'Sum up what matters for us', state: 'done', since: at(841_000) },
        ],
      },
    ])
    const live: TurnView = {
      turn: suite.id,
      started_at: at(290_000),
      entries: [
        { kind: 'tool', text: 'Bash Run the app test suite', at: at(285_000) },
        { kind: 'tool', text: 'Bash xcrun simctl launch booted app.ttyl', input: 'xcrun simctl launch booted app.ttyl', at: at(280_000) },
        { kind: 'text', text: '3 of 226 tests fail, all in `lib/routing.test.ts`: the `@workspace:N` target resolves before workspaces load.', at: at(250_000) },
        { kind: 'tool', text: 'Read app/src/lib/routing.ts', at: at(240_000) },
        { kind: 'tool', text: 'Grep resolveTargets app/src', at: at(230_000) },
        { kind: 'tool', text: 'Read app/src/lib/store.ts', at: at(225_000) },
        { kind: 'thinking', text: 'resolveTargets reads state.workspaces synchronously. On first paint it is empty, so @workspace:2 falls through to "no such mate". Waiting for the list or resolving lazily at send time would both work; lazily is smaller.', at: at(200_000) },
        { kind: 'text', text: '`resolveTargets` runs before the workspace list loads. Resolving at send time is the smaller fix.', at: at(190_000) },
        { kind: 'tool', text: 'Edit app/src/lib/routing.ts', at: at(150_000) },
        { kind: 'tool', text: 'Bash bun test src/lib/routing.test.ts', at: at(120_000) },
        { kind: 'error', text: 'expect(received).toEqual(expected): 1 test still fails (empty workspace)', at: at(110_000) },
        { kind: 'tool', text: 'Edit app/src/lib/routing.ts', at: at(60_000) },
      ],
      draft: { kind: 'text', text: '' },
      plan: [
        { text: 'Run the app test suite', state: 'done', since: at(250_000) },
        { text: 'Find why the routing tests fail', state: 'done', since: at(190_000) },
        { text: 'Resolve targets when the message is sent', state: 'running', since: at(150_000) },
        { text: 'Run the whole suite again', state: 'todo', since: at(288_000) },
        { text: 'Open a PR against main', state: 'todo', since: at(288_000) },
      ],
    }
    turns.set('c_demo2', [live])
    // A few seconds on the last tool, then the words arrive a few at a
    // time, like the real stream.
    const words = 'Fixed: targets now resolve when the message is sent, so an empty workspace starts a mate there instead of failing. Running the whole suite once more before I open the PR.'.split(' ')
    const pause = 12
    let w = 0
    const tick = setInterval(() => {
      if (live.ended_at) return clearInterval(tick)
      w = w >= words.length + pause ? 0 : w + 1
      live.draft = { kind: 'text', text: words.slice(0, Math.max(0, w - pause)).join(' ') }
      events.emit({ type: 'turn', mate_id: 'c_demo2', turn: live.turn, started_at: live.started_at, draft: live.draft })
    }, 260)
  }
  {
    // Two messages wait behind the running test suite.
    const lint = msg('c_demo2', 'user', 'also run the linter when the tests pass', 120_000)
    const pr = msg('c_demo2', 'user', 'then open a PR against main with a short summary', 60_000)
    messages.get('c_demo2')!.push(lint, pr)
    mates.get('c_demo2')!.queued = [lint, pr].map((m) => ({ id: m.id, text: m.text, created_at: m.created_at }))
  }
  const push = msg('c_demo3', 'user', 'push the receipts branch so I can open a PR', 200_000)
  messages.get('c_demo3')!.push(push, msg('c_demo3', 'mate', 'Rebased on main, tests pass. Pushing now.', 150_000))
  // Its turn waits on the push approval below, and so does its plan.
  turns.set('c_demo3', [
    {
      turn: push.id,
      started_at: now() - 198_000,
      entries: [
        { kind: 'tool', text: 'Bash git rebase origin/main', at: now() - 190_000 },
        { kind: 'tool', text: 'Bash xcodebuild test -scheme Receipts', input: 'xcodebuild test -scheme Receipts', at: now() - 180_000 },
        { kind: 'tool', text: 'Bash bun test', at: now() - 170_000 },
        { kind: 'tool', text: 'Bash git push origin feat/receipts', at: now() - 140_000 },
      ],
      plan: [
        { text: 'Rebase on main', state: 'done', since: now() - 175_000 },
        { text: 'Run the tests', state: 'done', since: now() - 145_000 },
        { text: 'Push the receipts branch', state: 'running', since: now() - 145_000 },
      ],
    },
  ])
  approvals.set('a_demo1', {
    id: 'a_demo1',
    mate_id: 'c_demo3',
    tool_name: 'Bash',
    description: 'Push the receipts branch so you can open a PR.',
    input_preview: 'git push origin feat/receipts',
    created_at: now() - 140_000,
  })
  const papers = msg('c_demo4', 'user', 'summarise the 40 PDFs in ~/Downloads/papers', 1_400_000)
  messages.get('c_demo4')!.push(papers)
  // Its plan has sub-steps, and hands the check to the research mate.
  turns.set('c_demo4', [
    {
      turn: papers.id,
      started_at: now() - 1_395_000,
      entries: [
        { kind: 'tool', text: 'Bash ls ~/Downloads/papers', at: now() - 1_390_000 },
        { kind: 'tool', text: 'Read ~/Downloads/papers/01-attention.pdf', at: now() - 1_200_000 },
      ],
      plan: [
        { text: 'List the papers', state: 'done', since: now() - 1_380_000 },
        {
          text: 'Summarise each paper',
          state: 'running',
          since: now() - 1_380_000,
          steps: [
            { text: 'Papers 1 to 20', state: 'done' },
            { text: 'Papers 21 to 40', state: 'running' },
            { text: 'Merge the notes into one file', state: 'todo' },
          ],
        },
        { text: 'Check the summaries against the abstracts', state: 'todo', mate: 'c_demo1' },
        { text: 'Write the digest', state: 'todo' },
      ],
    },
  ])
  const deploy = msg('c_demo5', 'user', 'deploy the staging build', 3_000_000)
  messages.get('c_demo5')!.push(deploy, msg('c_demo5', 'system', 'The session ended unexpectedly.', 2_900_000))
  // The session died mid-upload: its plan shows the step that failed.
  turns.set('c_demo5', [
    {
      turn: deploy.id,
      started_at: now() - 2_995_000,
      ended_at: now() - 2_900_000,
      entries: [
        { kind: 'tool', text: 'Bash bun run build:staging', at: now() - 2_990_000 },
        { kind: 'error', text: 'upload: 403 Forbidden from the staging bucket', at: now() - 2_905_000 },
      ],
      plan: [
        { text: 'Build the staging bundle', state: 'done', since: now() - 2_950_000 },
        { text: 'Upload it to the staging bucket', state: 'running', since: now() - 2_950_000 },
        { text: 'Smoke-test staging', state: 'todo', since: now() - 2_995_000 },
      ],
    },
  ])

  // ---- the coding team (`?team`): pm, eng and review mid-run ----------
  const team = typeof location !== 'undefined' && new URLSearchParams(location.search).has('team')
  // `?story`: the scripted launch demo (docs/DEMO.md): goal, crew map, three lanes, an ask, a scored PR.
  const storyOn = team && typeof location !== 'undefined' && new URLSearchParams(location.search).has('story')
  let story: DemoStory | null = null
  const handoffs: HandoffView[] = []
  const merges = new Map<string, MergeView>()
  // Consults, box reads and recalls (R4), newest last, as `GET /v1/talks` keeps them.
  const talks: TalkView[] = []
  const talk = (kind: TalkView['kind'], from: MateView, to: MateView | null, summary: string, ago = 0, ok = true) => {
    const x: TalkView = {
      id: id('tk'),
      kind,
      workspace: from.workspace ?? 1,
      from_id: from.id,
      from_label: labelOf(from),
      ...(to ? { to_id: to.id, to_label: labelOf(to) } : {}),
      summary,
      ok,
      at: now() - ago,
    }
    talks.push(x)
    events.emit({ type: 'talk', talk: x })
  }
  const REPO = 'acme/web'
  const labelOf = (c: MateView) => (c.name ? `#${c.number} ${c.name}` : `#${c.number}`)
  const note = (c: MateView, text: string, run: string, ago = 0) => {
    const m = msg(c.id, 'system', text, ago, { run })
    messages.get(c.id)!.push(m)
    events.emit({ type: 'message', message: m })
  }
  const handoff = (from: MateView, to: MateView, task: string, context: string, run: string, ago = 0) => {
    const m = msg(to.id, 'user', `${task}\n\n${context}`, ago, { from: labelOf(from), run })
    messages.get(to.id)!.push(m)
    events.emit({ type: 'message', message: m })
    note(from, `Handed to ${labelOf(to)}: ${task}`, run, ago)
    const h: HandoffView = {
      id: id('h'),
      run,
      from_id: from.id,
      from_label: labelOf(from),
      to_id: to.id,
      to_label: labelOf(to),
      task,
      msg_id: m.id,
      created_at: now() - ago,
    }
    handoffs.push(h)
    events.emit({ type: 'handoff', handoff: h })
  }
  /** `facts`: what GitHub says of the pull request. A card filed now gets them a beat later, as from ttyld. */
  const askMerge = (review: MateView, number: number, summary: string, run: string, ago = 0, facts?: Partial<MergeView>) => {
    const m: MergeView = {
      id: id('pr'),
      mate_id: review.id,
      run,
      repo: REPO,
      number,
      url: `https://github.com/${REPO}/pull/${number}`,
      summary,
      state: 'open',
      created_at: now() - ago,
      ...(ago > 0 ? facts : undefined),
    }
    merges.set(m.id, m)
    note(review, `Asked you to merge ${REPO}#${number}`, run, ago)
    events.emit({ type: 'merge', merge: { ...m } })
    setStatus(review, 'ask', 'waiting for your merge')
    if (facts && ago === 0) {
      setTimeout(() => {
        if (merges.get(m.id) !== m) return
        Object.assign(m, facts)
        events.emit({ type: 'merge', merge: { ...m } })
      }, 1200)
    }
  }
  const runsView = (): RunView[] => {
    const ids = [...new Set(handoffs.map((h) => h.run))]
    return ids
      .map((r) => {
        const steps = handoffs.filter((h) => h.run === r)
        const ms = [...merges.values()].filter((m) => m.run === r)
        const times = [...steps.map((h) => h.created_at), ...ms.map((m) => m.resolved_at ?? m.created_at)]
        const active = steps.length ? sessionOfMessage(steps[steps.length - 1]!.msg_id) : undefined
        return { id: r, started_at: Math.min(...times), updated_at: Math.max(...times), steps, merges: ms, ...(active ? { active: { ...active } } : {}) }
      })
      .sort((a, b) => b.updated_at - a.updated_at)
  }
  const mate = (role: string) => [...mates.values()].find((c) => c.name === role)
  /** A scripted run: pm specs, eng builds and opens a PR, review asks you to merge. */
  const pipeline = (pm: MateView, ask: string) => {
    const run = id('r')
    const key = /[A-Z]+-\d+/.exec(ask)?.[0] ?? 'LIN-44'
    const eng = mate('eng') ?? create('eng')
    const review = mate('review') ?? create('review')
    const pr = 58 + handoffs.length
    setTimeout(() => setStatus(pm, 'running', 'reading the issue'), 300)
    setTimeout(() => {
      handoff(pm, eng, `${key}: show the run time on each routine`, 'Goal: each routine row shows how long its last run took.\nAcceptance:\n- [ ] duration under the schedule\n- [ ] "—" when it never ran\nOut of scope: history graphs.', run)
      reply(pm, `Handed ${key} to eng: run time on routine rows.`)
      setStatus(eng, 'running', 'reading routines.rs')
    }, 1800)
    setTimeout(() => setStatus(eng, 'running', 'running 214 tests'), 3600)
    setTimeout(() => {
      handoff(eng, review, `Review https://github.com/${REPO}/pull/${pr}`, 'Adds duration_ms to routine runs and shows it in the panel. 214 passed. Risk: the migration on routine_runs.', run)
      reply(eng, `PR #${pr} is up: run time on routine rows. 214 tests pass.`)
      setStatus(review, 'running', 'reading the diff')
    }, 5600)
    setTimeout(() => {
      askMerge(review, pr, 'Shows each routine\'s last run time. CI green, 214 passed locally; migration is additive.', run, 0, {
        title: 'Show the run time on each routine',
        additions: 86,
        deletions: 4,
        files: 3,
        review_state: 'approved',
        ci_state: 'green',
        score: 0.8,
        scorer: 'evals',
      })
      events.emit({ type: 'message', message: (() => { const m = msg(review.id, 'mate', `PR #${pr} looks good. Asked you to merge.`); messages.get(review.id)!.push(m); return m })() })
    }, 8200)
  }
  if (storyOn) {
    story = createDemoStory({
      workspace: 1,
      now,
      mateId: (name) => mate(name)?.id,
      repo: REPO,
      emit: (ev) => events.emit(ev),
      dropMerge: (run) => {
        // The card leaves the screen too. Anything still in flight for it (its facts, a merge click) sees it gone and stops.
        for (const [k, m] of [...merges]) {
          if (m.run !== run) continue
          merges.delete(k)
          events.emit({ type: 'merge_removed', id: k })
        }
      },
      askMerge: (number, run, summary, title) => {
        const review = mate('review')
        if (review) askMerge(review, number, summary, run, 0, { title, additions: 94, deletions: 6, files: 4, review_state: 'approved', ci_state: 'green', score: 0.86, scorer: 'evals' })
      },
      later: (fn, ms) => setTimeout(fn, ms),
    })
  }
  const profiles = team ? ['default', 'pm', 'eng', 'review'] : ['default', 'code', 'codex']
  const routines = new Map<string, RoutineView>()
  /** Days from today at a local clock time. */
  const at = ([days, h, m]: number[]) => {
    const d = new Date()
    d.setDate(d.getDate() + days!)
    d.setHours(h!, m!, 0, 0)
    return d.getTime()
  }
  for (const r of [
    { mate: 'morning-brief', title: 'Morning brief', schedule: '0 8 * * 1-5', prompt: "Summarise my inbox and today's calendar. Lead with anything that needs me.", next: [1, 8, 0], last: 'sent' },
    { mate: 'code', schedule: '0 17 * * 5', prompt: 'List my open PRs with failing CI or unanswered reviews.', next: [2, 17, 0], last: null, profile: 'code' },
    { mate: 'deps', schedule: '30 9 1 * *', prompt: 'Check the ttyl repo for outdated dependencies and draft a PR.', next: [6, 9, 30], last: 'skipped: 9 mates are open; close one first', profile: 'code', enabled: false, workspace: 2 },
    { mate: 'nightly', title: 'Nightly build', schedule: '30 7 * * *', prompt: 'Check the nightly build and tell me what broke.', next: [1, 7, 30], last: 'failed: could not start the mate', workspace: 2 },
    // C12: a run into a crew stage's queue, and one the Captain places.
    { mate: '', target: 'stage' as const, stage: 'implement', title: 'Dependabot sweep', schedule: '0 3 * * *', prompt: 'Bump the Dependabot PRs that pass CI into one branch and open a PR.', next: [1, 3, 0], last: null },
    { mate: '', target: 'router' as const, title: 'Friday status', schedule: '0 16 * * 5', prompt: 'Write the Friday status from the week’s merged runs.', next: [5, 16, 0], last: 'sent' },
    // Its workspace is gone (no settings, no open mate): Settings → Routines asks where it belongs.
    { mate: 'payroll', schedule: '0 8 * * *', prompt: "Summarise yesterday's errors.", next: [1, 8, 0], last: null, enabled: false, workspace: 7 },
  ]) {
    const rid = id('r')
    routines.set(rid, {
      id: rid,
      mate: r.mate,
      profile: r.profile ?? 'default',
      workspace: r.workspace ?? 1,
      schedule: r.schedule,
      prompt: r.prompt,
      enabled: r.enabled ?? true,
      created_at: now() - 86_400_000,
      next_run_at: r.enabled === false ? null : at(r.next),
      last_run_at: r.last ? now() - 3_600_000 : null,
      last_result: r.last,
      ...('title' in r ? { title: r.title } : {}),
      ...('target' in r ? { target: r.target, ...('stage' in r ? { stage: r.stage } : {}) } : {}),
    })
  }
  const modes = new Map<string, ProfileMode>([['code', 'api_key'], ['codex', 'codex']])
  /** Profiles whose Console key was saved in Settings → Profiles (ttyld keeps it in the Keychain). */
  const savedKeys = new Set<string>(['code'])
  // A year of made-up team activity, quieter at weekends: handoffs and merges, the runs that shipped, and who took part in each.
  const activityView = (n: number): ActivityView => {
    const days: ActivityView['days'] = []
    const shipped: ActivityView['days'] = []
    const today = new Date()
    for (let back = 370; back >= 0; back--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back)
      const weekend = d.getDay() === 0 || d.getDay() === 6
      const seed = Math.sin(back * 12.9898) * 43758.5453
      const r = seed - Math.floor(seed)
      const count = back > 330 ? 0 : weekend ? (r > 0.8 ? 1 : 0) : r < 0.3 ? 0 : Math.floor(r * 8)
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      if (count) days.push({ date, count })
      if (count > 1) shipped.push({ date, count: Math.ceil(count * 0.6) })
    }
    // The first five mates fill the crew's roles; each shipped run went through an eng, most through review, some through qa and pm.
    const roster = [...mates.values()].filter((c) => !c.parent && inRoster(c, n)).sort((a, b) => a.number - b.number)
    const crew = [...roster.slice(0, 5).map((c, i) => ({ mate_id: c.id, role: ['eng', 'eng', 'review', 'qa', 'pm'][i]! })), { mate_id: 'router', role: 'router' }]
    const took = (i: number, k: number) => [crew[(i + k) % 2], (i + k) % 4 !== 0 && crew[2], (i * 3 + k) % 3 === 0 && crew[3], (i + 2 * k) % 5 === 0 && crew[4], (i + k) % 7 === 0 && crew[5]]
    const per = new Map<string, Map<string, number>>()
    shipped.forEach(({ date, count }, i) => {
      for (let k = 0; k < count; k++)
        for (const c of took(i, k)) {
          if (!c) continue
          const byDay = per.get(c.mate_id) ?? new Map<string, number>()
          byDay.set(date, (byDay.get(date) ?? 0) + 1)
          per.set(c.mate_id, byDay)
        }
    })
    const mate_runs = crew.flatMap((c) => (per.has(c.mate_id) ? [{ ...c, days: [...per.get(c.mate_id)!].map(([date, count]) => ({ date, count })) }] : []))
    return { days, repos: [{ repo: REPO, merged: 41 }, { repo: 'acme/api', merged: 17 }, { repo: 'acme/docs', merged: 6 }], shipped, mate_runs }
  }
  const factoryView = (n: number): FactoryView => {
    const issues = teamIssues.get(n) ?? 'linear'
    const needs: Record<string, string[]> = { pm: [...new Set([issues, 'github'])], eng: ['github'], review: ['github'] }
    const ws = wsView(n)
    const inWs = (role: string) => [...mates.values()].find((c) => c.name === role && (c.workspace ?? 1) === n)
    return {
      workspace: n,
      on: teamWs.has(n),
      issues,
      issue_sources: ISSUE_SOURCES,
      repos: (ws.resolved ?? []).map((r) => r.path),
      roles: Object.entries(needs).map(([role, need]) => ({
        role,
        blurb: TEAM_BLURBS[role]!,
        installed: profiles.includes(role),
        ...(inWs(role) ? { mate: inWs(role)!.id } : {}),
        missing: need.filter((n) => conns.get(`${role}/${n}`) !== 'connected'),
      })),
      ...(() => {
        const r = [...routines.values()].find((x) => x.mate === 'pm' && x.profile === 'pm' && x.workspace === n)
        return r ? { routine_id: r.id } : {}
      })(),
    }
  }
  const teamApi = (method: string, n: number, body?: unknown): FactoryView => {
    if (!(Number.isInteger(n) && n >= 1)) throw new Error('workspaces are numbered from 1')
    if (method === 'GET') return factoryView(n)
    if (method === 'PATCH') {
      const issues = (body as { issues?: string }).issues
      if (issues) {
        if (!ISSUE_SOURCES.some((x) => x.id === issues)) throw new Error(`the team can't take issues from ${issues}`)
        teamIssues.set(n, issues)
      }
      return factoryView(n)
    }
    if (method === 'DELETE') {
      teamWs.delete(n)
      for (const [rid, r] of routines) if (r.mate === 'pm' && r.workspace === n) routines.delete(rid)
      events.emit({ type: 'workspace', workspace: wsView(n) })
      return factoryView(n)
    }
    const ws = wsView(n)
    if (!(ws.resolved ?? []).length && !ws.dir) throw new Error(`add a git repository to workspace ${n} first: the team works in the workspace's repositories`)
    teamWs.add(n)
    const st = wsSettings.get(n)
    if (st) st.worktrees = true
    for (const r of ['pm', 'eng', 'review']) if (!profiles.includes(r)) profiles.push(r)
    if (![...routines.values()].some((r) => r.mate === 'pm' && r.workspace === n)) {
      const rid2 = id('r')
      routines.set(rid2, {
        id: rid2, mate: 'pm', profile: 'pm', workspace: n, schedule: '0 9 * * 1-5',
        prompt: 'Triage: look in Linear for the highest-priority issue assigned to me that nobody has started.',
        enabled: false, created_at: now(), next_run_at: null, last_run_at: null, last_result: null,
      })
    }
    for (const role of ['pm', 'eng', 'review']) {
      if ([...mates.values()].some((c) => c.name === role && (c.workspace ?? 1) === n)) continue
      const used = new Set([...mates.values()].map((c) => c.number))
      const num = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((x) => !used.has(x))
      if (!num) break
      const c = { ...newMate(num, role, 'waiting'), id: id('c'), profile: role, workspace: n, created_at: now(), role: TEAM_BLURBS[role] }
      mates.set(c.id, c)
      messages.set(c.id, [])
      emitMate(c)
    }
    events.emit({ type: 'workspace', workspace: wsView(n) })
    return factoryView(n)
  }
  const profileViews = (): ProfileView[] =>
    profiles.map((name) => {
      const mode = modes.get(name) ?? 'subscription'
      return {
        name,
        open: [...mates.values()].filter((c) => c.profile === name).length,
        routines: [...routines.values()].filter((r) => r.profile === name).length,
        path: `~/ttyl/profiles/${name}`,
        mode,
        key_set: mode === 'api_key' && savedKeys.has(name),
        key_stored: mode === 'api_key' && savedKeys.has(name),
        ...(mode === 'api_key' ? { key_file: `~/ttyl/profiles/${name}/.env` } : {}),
      }
    })

  // Apps (the Marketplace): the six built in, then the hosted catalog ttyld
  // ships. GitHub is shared by every profile, Linear by two, Sentry needs a
  // new sign-in; the browser sign-in is simulated.
  type Row = [id: string, name: string, blurb: string, category: string, signIn: 'browser' | 'app' | 'github_app' | 'none' | 'key']
  const CATALOG: Row[] = [
    ['linear', 'Linear', 'Find, create and update issues, projects and comments', 'coding', 'browser'],
    ['github', 'GitHub', 'Read code and issues, push branches, open and review pull requests', 'coding', 'github_app'],
    ['slack', 'Slack', 'Search messages and channels, read threads, draft and send messages', 'work', 'app'],
    ['gmail', 'Gmail', 'Search and read mail, and write drafts for you to send', 'work', 'app'],
    ['drive', 'Google Drive', 'Search and read Docs, Sheets and files, and create new ones', 'docs', 'app'],
    ['outlook', 'Outlook', 'Search and read mail, write drafts for you to send, and manage your calendar', 'work', 'app'],
    ['jira', 'Jira', 'Search, create and update Jira issues (and Confluence pages)', 'work', 'browser'],
    ...(hostedApps as { id: string; name: string; blurb: string; category: string; auth: string }[]).map(
      (a): Row => [a.id, a.name, a.blurb, a.category, a.auth === 'none' ? 'none' : 'browser'],
    ),
  ]
  // One app the owner added, with a key.
  const customAddress = new Map<string, string>([['team-wiki', 'https://wiki.acme.dev/mcp']])
  CATALOG.unshift(['team-wiki', 'Team wiki', 'Your server at wiki.acme.dev', 'custom', 'key'])
  const apps = new Set<string>(['github'])
  const conns = new Map<string, IntegrationView['state']>([
    ['*/team-wiki', 'connected'],
    ['*/linear', 'connected'],
    ['*/sentry', 'expired'],
    ['*/context7', 'connected'],
  ])
  // `?github=off` starts with GitHub not connected (the ttyl GitHub App flow).
  if (typeof location === 'undefined' || new URLSearchParams(location.search).get('github') !== 'off') conns.set('*/github', 'connected')
  const only = new Map<string, string[]>([['linear', ['code', 'default']]])
  // Connections switched off (`PATCH /v1/integrations/{id}`), by `scope/id`.
  const off = new Set<string>()
  const integrationView = (iid: string, profile: string): IntegrationView => {
    const [, name, blurb, category, signIn] = CATALOG.find((c) => c[0] === iid)!
    const app = iid === 'slack' || iid === 'github' ? iid : iid === 'outlook' ? 'microsoft' : 'google'
    const own = conns.get(`${profile}/${iid}`)
    const covers = profile !== '*' && conns.has(`*/${iid}`) && (!only.has(iid) || only.get(iid)!.includes(profile))
    const scope = own === undefined && covers ? '*' : profile
    const state = conns.get(`${scope}/${iid}`) ?? 'disconnected'
    return {
      id: iid,
      name,
      blurb,
      profile,
      state,
      category,
      sign_in: signIn,
      needs_app: signIn === 'app' && !apps.has(app),
      ...(scope === '*' && profile !== '*' ? { shared: true } : {}),
      ...(scope === '*' && only.has(iid) ? { profiles: only.get(iid) } : {}),
      ...(signIn === 'app'
        ? {
            app_console:
              iid === 'slack'
                ? 'https://api.slack.com/apps'
                : iid === 'github'
                  ? 'https://github.com/settings/applications/new'
                  : iid === 'outlook'
                    ? 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'
                    : 'https://console.cloud.google.com/apis/credentials',
            redirect_uri: 'http://localhost:47615/callback',
          }
        : {}),
      ...(state === 'connected' || state === 'expired' ? { connected_at: now() - 86_400_000 } : {}),
      ...(state === 'expired' ? { note: 'Sentry refused the saved sign-in' } : {}),
      ...(customAddress.has(iid) ? { custom: true, address: customAddress.get(iid) } : {}),
      ...(signIn === 'github_app' ? { install_url: github.install_url ?? undefined } : {}),
      ...(off.has(`${scope}/${iid}`) ? { enabled: false } : {}),
    }
  }
  const customApi = (method: string, cid: string | undefined, body: unknown): unknown => {
    if (method === 'DELETE') {
      const at = CATALOG.findIndex((c) => c[0] === cid && customAddress.has(cid))
      if (at < 0) throw new Error(`no integration named \`${cid}\``)
      CATALOG.splice(at, 1)
      customAddress.delete(cid!)
      for (const k of [...conns.keys()]) if (k.endsWith(`/${cid}`)) conns.delete(k)
      for (const k of [...off]) if (k.endsWith(`/${cid}`)) off.delete(k)
      only.delete(cid!)
      events.emit({ type: 'integration_removed', id: cid! })
      return null
    }
    const b = body as AddCustomApp
    const name = b.name?.trim()
    if (!name) throw new Error('give it a name of up to 40 characters')
    const address = b.url ?? [b.command, ...(b.args ?? [])].join(' ')
    if ([...customAddress.values()].includes(address)) throw new Error(`you added this server already`)
    let iid = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app'
    while (CATALOG.some((c) => c[0] === iid)) iid += '-2'
    const keyed = Object.keys(b.headers ?? {}).length + Object.keys(b.env ?? {}).length > 0
    const signIn = keyed ? 'key' : b.command ? 'none' : (b.sign_in ?? (/locked|auth/.test(address) ? 'browser' : 'none'))
    const blurb = b.url
      ? `Your server at ${new URL(b.url).host}`
      : `Runs \`${b.command}\` on this Mac`
    CATALOG.unshift([iid, name, blurb, 'custom', signIn])
    customAddress.set(iid, address)
    if (b.profiles) only.set(iid, b.profiles)
    if (signIn !== 'browser') conns.set(`*/${iid}`, 'connected')
    emitIntegration(iid, '*')
    return integrationView(iid, '*')
  }
  const emitIntegration = (iid: string, profile: string) =>
    events.emit({ type: 'integration', integration: integrationView(iid, profile) })

  const emitMate = (c: MateView) => events.emit({ type: 'mate', mate: { ...c } })
  const setStatus = (c: MateView, status: Status, note: string | null) => {
    c.status = status
    c.status_note = note
    c.status_emoji = null
    c.status_since = now()
    emitMate(c)
  }
  const reply = (c: MateView, text: string, extra: Partial<MessageView> = {}) => {
    const m = msg(c.id, 'mate', text, 0, extra)
    messages.get(c.id)!.push(m)
    c.unread += shown.has(c.id) ? 0 : 1
    c.last_reply = text.split('\n').find((l) => l.trim())?.trim()
    // "Until it changes" ends with the next reply.
    if (c.later_until === 0) Object.assign(c, { later_until: undefined, back: true })
    events.emit({ type: 'message', message: m })
    setStatus(c, 'waiting', null)
    // A helper's reply reaches its parent too.
    const parent = c.parent ? mates.get(c.parent) : undefined
    if (parent) {
      const label = c.name ? `#${c.number} ${c.name}` : `#${c.number}`
      const p = msg(parent.id, 'user', `Your helper ${label} says:\n\n${text}`, 0, { from: label })
      messages.get(parent.id)!.push(p)
      events.emit({ type: 'message', message: p })
    }
  }

  /** A question's turn, live: it searches, works through its plan, and streams its answer. */
  function playTurn(c: MateView, asked: MessageView, query: string) {
    const t0 = now()
    const live: TurnView = {
      turn: asked.id,
      started_at: t0,
      entries: [],
      plan: [
        { text: 'Search the web', state: 'running', since: t0 },
        { text: 'Read the best sources', state: 'todo', since: t0 },
        { text: 'Write the answer', state: 'todo', since: t0 },
      ],
    }
    turns.set(c.id, [...(turns.get(c.id) ?? []), live].slice(-9))
    const emit = (extra: Partial<Extract<StreamEvent, { type: 'turn' }>> = {}) =>
      events.emit({ type: 'turn', mate_id: c.id, turn: live.turn, started_at: live.started_at, plan: live.plan, ...extra })
    const step = (done: number) => {
      const at = now()
      live.plan = live.plan!.map((p, i) => (i < done ? (p.state === 'done' ? p : { ...p, state: 'done', since: at }) : i === done ? { ...p, state: 'running', since: at } : p))
    }
    const sm = msg(c.id, 'system', `Searched the web for ${query}`, 0, { search: { query, status: 'searching', sources: [] } })
    setTimeout(() => {
      messages.get(c.id)!.push(sm)
      events.emit({ type: 'message', message: sm })
      setStatus(c, 'running', 'searching the web')
      const e = { kind: 'tool' as const, text: `WebSearch ${query}`, at: now() }
      live.entries.push(e)
      emit({ entries: [e] })
    }, 300)
    setTimeout(() => {
      sm.search = { query, status: 'done', sources: SEARCH_SOURCES }
      events.emit({ type: 'message', message: { ...sm } })
      step(1)
      const e = { kind: 'tool' as const, text: `WebFetch ${SEARCH_SOURCES[0]!.url}`, at: now() }
      live.entries.push(e)
      setStatus(c, 'running', 'reading sources')
      emit({ entries: [e] })
    }, 2200)
    const answer = `Here is the short version for ${query}: the official guide and the changelog agree, and the accepted answer on Stack Overflow covers the one edge case. Nothing to change on our side yet.`
    const words = answer.split(' ')
    setTimeout(() => {
      step(2)
      setStatus(c, 'running', 'writing')
      emit()
      let w = 0
      const tick = setInterval(() => {
        w += 1 + Math.floor(Math.random() * 2)
        if (w < words.length) {
          live.draft = { kind: 'text', text: words.slice(0, w).join(' ') }
          return emit({ draft: live.draft })
        }
        clearInterval(tick)
        step(3)
        live.ended_at = now()
        live.draft = null
        emit({ ended_at: live.ended_at, draft: null })
        reply(c, answer, { reply_to: asked.id })
      }, 140)
    }, 3600)
  }

  function publish(mateId: string, name: string, title: string, kind: ArtifactKind, body: string, ago = 0, author?: ArtifactAuthor) {
    let a = [...artifacts.values()].find((x) => x.view.mate_id === mateId && x.view.name === name)
    if (!a) {
      a = { view: { id: id('a'), mate_id: mateId, workspace_id: 1, title, kind, name, latest: 0, created_at: now() - ago, updated_at: 0, versions: [], grants: [] }, bodies: new Map() }
      artifacts.set(a.view.id, a)
    }
    const n = a.view.latest + 1
    a.bodies.set(n, body)
    a.view = { ...a.view, latest: n, updated_at: now() - ago, versions: [...a.view.versions, { n, size: body.length, created_at: now() - ago, author }] }
    const m = msg(mateId, 'mate', author === 'owner' ? `Edited v${n - 1} as v${n}` : title, ago, { artifact: { id: a.view.id, title, kind, version: n } })
    messages.get(mateId)!.push(m)
    events.emit({ type: 'message', message: m })
    events.emit({ type: 'artifact', artifact: a.view })
    // The mate's version answers each open comment on a line it changed (ttyld's resolve_comments).
    if (author !== 'owner') {
      for (const c of docComments.get(a.view.id) ?? []) {
        if (c.resolved_by != null || c.version >= n) continue
        const before = a.bodies.get(c.version)
        if (before != null && changedLine(before, body, c.line)) {
          c.resolved_by = n
          events.emit({ type: 'artifact_comment', comment: { ...c } })
        }
      }
    }
    return a
  }

  /** Your comment on a line of a doc. A moment later the mate has it, and then answers with a version that changes the line. */
  function addComment(aid: string, b: { version: number; line: number; body: string }): ArtifactComment {
    const a = artifacts.get(aid)!
    const text = a.bodies.get(b.version)
    if (text == null) throw new Error('no such artifact version')
    const lines = Math.max(1, text.split('\n').length - (text.endsWith('\n') ? 1 : 0))
    if (!b.body?.trim()) throw new Error('the comment is empty')
    if (b.line < 1 || b.line > lines) throw new Error(`v${b.version} has lines 1 to ${lines}`)
    const c: ArtifactComment = { id: id('cm'), artifact_id: aid, version: b.version, line: b.line, body: b.body.trim(), author: 'owner', created_at: now() }
    docComments.set(aid, [...(docComments.get(aid) ?? []), c])
    events.emit({ type: 'artifact_comment', comment: { ...c } })
    setTimeout(() => {
      c.sent_at = now()
      events.emit({ type: 'artifact_comment', comment: { ...c } })
    }, 1500)
    setTimeout(() => {
      if (c.resolved_by != null) return
      const latest = a.bodies.get(a.view.latest)!
      const at = mapDemoLine(a.bodies.get(c.version)!, latest, c.line)
      if (at == null) return
      const next = latest.split('\n')
      // A table row keeps its cells: the note goes in the last one.
      const row = next[at - 1]!
      next[at - 1] = /\|\s*$/.test(row) ? row.replace(/\s*\|\s*$/, ' (changed for your comment) |') : `${row} (changed for your comment)`
      publish(a.view.mate_id, a.view.name, a.view.title, a.view.kind, next.join('\n'))
    }, 6000)
    return c
  }

  /** Your text as the next version of a doc, edited from `base` (ttyld refuses a stale base). */
  function ownerEdit(aid: string, b: { base: number; text: string }): ArtifactView {
    const a = artifacts.get(aid)!
    if (b.base !== a.view.latest) throw new Error(`v${a.view.latest} is the latest now; edit that instead`)
    if (b.text === a.bodies.get(b.base)) return a.view
    publish(a.view.mate_id, a.view.name, a.view.title, a.view.kind, b.text, 0, 'owner')
    const n = a.view.latest
    const told = msg(a.view.mate_id, 'user', `I edited ${a.view.title} as v${n}, from v${b.base}.\n\n\`\`\`diff\n${unifiedDiff(a.bodies.get(b.base)!, b.text, b.base, n).trim()}\n\`\`\``, 0, {
      artifact: { id: aid, title: a.view.title, kind: a.view.kind, version: n },
    })
    messages.get(a.view.mate_id)!.push(told)
    events.emit({ type: 'message', message: told })
    return a.view
  }

  /** A helper of `parentId` (docs/DESIGN.md, "Helpers and side panels"). */
  function startHelper(parentId: string, task: string, name?: string, model?: string): MateView {
    const p = mates.get(parentId)
    if (!p) throw new Error('no open mate')
    if (p.parent) throw new Error("a helper can't start helpers of its own")
    if ([...mates.values()].filter((h) => h.parent === parentId).length >= 4) throw new Error(`#${p.number} has 4 helpers open; close one first`)
    const used = new Set([...mates.values()].map((c) => c.number))
    let n = 10
    while (used.has(n)) n++
    const h = newMate(n, name ?? ((task.toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 2).join('-').slice(0, 16) || null), 'running', 'starting')
    Object.assign(h, { id: id('c'), slot: p.slot, workspace: p.workspace, model: model ?? p.model, parent: parentId, created_at: now() })
    mates.set(h.id, h)
    const from = p.name ? `#${p.number} ${p.name}` : `#${p.number}`
    messages.set(h.id, [msg(h.id, 'user', task, 0, { from })])
    emitMate(h)
    setTimeout(() => reply(h, WITTY[witty++ % WITTY.length]!), 2500)
    return h
  }

  function nextNumber(): number {
    const used = new Set([...mates.values()].map((c) => c.number))
    let n = 1
    while (used.has(n)) n++
    return n
  }
  function nextSlot(): number {
    const used = new Set([...mates.values()].map((c) => c.slot))
    let n = 0
    while (used.has(n)) n++
    return n
  }

  // Settings → General's defaults, for this visit.
  let defaults: Defaults = { agent: 'claude', permission_mode: 'ask', clone_folder: null, profile: 'default' }

  function create(name: string | null, workspace?: number, model?: string): MateView {
    if ([...mates.values()].filter((c) => !c.parent).length >= 9) throw new Error('9 mates are open; close one first')
    const c = newMate(nextNumber(), name, 'running', 'starting')
    if (workspace) c.workspace = workspace
    const m = model ?? defaultModel(defaults)
    if (m) c.model = m
    c.permission_mode = defaults.permission_mode
    c.slot = nextSlot()
    c.id = id('c')
    c.created_at = now()
    if (defaults.profile && profiles.includes(defaults.profile)) c.profile = defaults.profile
    if (!model && modes.get(c.profile) === 'codex') c.model = 'codex'
    if (name && ['pm', 'eng', 'review'].includes(name) && profiles.includes(name)) c.profile = name
    mates.set(c.id, c)
    messages.set(c.id, [])
    emitMate(c)
    return c
  }

  const uploaded = new Map<string, Attachment>()
  /** Pasted images by path, so previews work in the demo. */
  const previewData = new Map<string, string>()
  const attachmentsOf = (req: SendMessage): Attachment[] =>
    (req.attachments ?? []).map((a) => uploaded.get(a.path) ?? fromPath(a.path))

  /** Files a mate sent (`send_file`), by id: `GET /v1/files/{id}/preview`. */
  const sentFiles = new Map<string, { name: string; data_b64: string }>()
  // `?seed=sent-image`: an image you attached and one the mate generated and
  // sent back. Both preview in the message and open in the viewer; the mate's
  // second file is not an image, so it stays a chip (components/ImageGrid.tsx).
  if (sentImageSeeded()) {
    const SHOT = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWUlEQVR4nO3PUQkAIBTAwJfLLEYytCH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBfKNUpsOJjGsAAAAASUVORK5CYII='
    const LOGO = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwFfMtJYzhiH8OITBAtzm7PV1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBLK2Bpf3lR+MAAAAASUVORK5CYII='
    const shot = '/Users/you/Library/Application Support/ttyl/uploads/u_demo/reference.png'
    previewData.set(shot, SHOT)
    sentFiles.set('f_demo_logo', { name: 'anvilhex-preview.png', data_b64: LOGO })
    sentFiles.set('f_demo_notes', { name: 'palette-notes.md', data_b64: '' })
    const ask = msg('c_demo1', 'user', 'make a logo from this', 80_000, {
      attachments: [{ name: 'reference.png', path: shot, kind: 'image', size: 146 }],
    })
    messages.get('c_demo1')!.push(
      ask,
      msg('c_demo1', 'mate', 'anvilhex-preview.png', 70_000, { file: { id: 'f_demo_logo', name: 'anvilhex-preview.png', size: 41_472 } }),
      msg('c_demo1', 'mate', 'palette-notes.md', 65_000, { file: { id: 'f_demo_notes', name: 'palette-notes.md', size: 2_048 } }),
      msg('c_demo1', 'mate', 'I sent the new **Anvilhex Studio** logo. Custom lettering, a forged anvil, and a magical spark cut into the flame.', 60_000, { reply_to: ask.id }),
    )
  }

  /** `routed` is the route the demo router decided; otherwise the client's `via`. */
  function send(req: SendMessage, routed?: RouteView): SendResult {
    if (req.route != null && !req.targets.all && !req.targets.ids?.length) return routeDemo(req, req.route)
    let ids: string[] = []
    if (req.targets.all) ids = [...mates.values()].filter((c) => !c.parent).sort((a, b) => a.number - b.number).map((c) => c.id)
    ids.push(...(req.targets.ids ?? []).filter((x) => !ids.includes(x)))
    const created: string[] = []
    if (!ids.length) {
      const c = create(req.new_name ?? null, req.new_workspace ?? undefined, req.new_model ?? undefined)
      created.push(c.id)
      ids = [c.id]
    }
    const group = ids.length > 1 ? id('g') : null
    const recipients = group
      ? ids.map((i) => mates.get(i)!).map((c) => (c.name ? `#${c.number} ${c.name}` : `#${c.number}`)).join(', ')
      : null
    const route: RouteView = routed ?? { rule: req.via ?? 'unknown' }
    const deliveries = ids.map((cid, i) => {
      const c = mates.get(cid)!
      // `@pm … billing2`: pm hands it to a name nobody has, a proposal (4.6).
      if (c.name === 'pm' && !group && /\bbilling\d+\b/i.test(req.text)) return pmProposes(c, req.text, route)
      if (c.name === 'pm' && !group) {
        const m = msg(cid, 'user', req.text, 0, { route })
        messages.get(cid)!.push(m)
        events.emit({ type: 'message', message: m })
        pipeline(c, req.text)
        return { mate_id: cid, msg_id: m.id }
      }
      const m = msg(cid, 'user', req.text, 0, { group, recipients, attachments: attachmentsOf(req), route })
      messages.get(cid)!.push(m)
      events.emit({ type: 'message', message: m })
      const blocked = () => [...approvals.values()].some((a) => a.mate_id === cid)
      if (!blocked()) setStatus(c, 'running', null)
      const delay = 900 + i * 700 + Math.random() * 600 + (!group && /\?\s*$/.test(req.text) ? 2000 : 0)
      // A question to a lone mate plays a whole turn, like a real one would:
      // a web search, a plan that moves on, then the answer streaming in.
      if (!group && /\?\s*$/.test(req.text) && !blocked()) {
        playTurn(c, m, req.text.replace(/\?\s*$/, '').toLowerCase().slice(0, 60))
        return { mate_id: cid, msg_id: m.id }
      }
      setTimeout(() => !blocked() && setStatus(c, 'running', 'reading 4 files'), 400)
      setTimeout(() => {
        if (blocked() || withdrawn.has(m.id)) return
        if (group && i % 3 === 2) {
          events.emit({ type: 'passed', mate_id: cid, msg_id: m.id })
          setStatus(c, 'waiting', null)
          return
        }
        reply(c, WITTY[witty++ % WITTY.length]!, {
          reply_to: m.id,
        })
        // Asking for a change to the plan publishes its next version.
        const plan = [...artifacts.values()].find((a) => a.view.mate_id === cid && a.view.name === 'meal-plan.md')
        if (plan && /\bplan\b/i.test(req.text)) {
          const n = plan.view.latest + 1
          publish(cid, 'meal-plan.md', 'Meal plan', 'doc', `${plan.bodies.get(plan.view.latest)}\n## Change ${n - 1}\n\n${req.text}\n`)
        }
        if (!c.name && !c.suggested_name && created.includes(cid)) {
          c.suggested_name = 'invoices'
          emitMate(c)
        }
      }, delay)
      return { mate_id: cid, msg_id: m.id }
    })
    return { group, deliveries, created }
  }

  // ---- the router (docs/PROJECTS-PHASE-4.md, 4.4), by keywords ---------
  let routerPick: RouterPick | null = null
  let routerAsk = false
  // Per workspace: a line sent in one project must not show in another's history.
  const routerSaidBy = new Map<number, RouterChatLine[]>()
  const routerSaid = (n: number): RouterChatLine[] => {
    let list = routerSaidBy.get(n)
    if (!list) routerSaidBy.set(n, (list = []))
    return list
  }
  const ROUTER_WORDS: [RegExp, string][] = [
    [/\b(spec|plan|issue|linear|roadmap|priorit)/i, 'pm'],
    [/\b(review|pull request|approve)/i, 'review'],
    [/\b(bug|fix|login|redirect|test|build|code|deploy|crash|export)/i, 'eng'],
    [/\b(research|compare|find out|look up|why)/i, 'research'],
  ]
  /** A message with no target in project `n`: ttyld's fixed rules, then a pretend router call. */
  function routeDemo(req: SendMessage, n: number): SendResult {
    const plain = { ...req, route: undefined }
    const roster = [...mates.values()].filter((c) => !c.parent && inRoster(c, n)).sort((a, b) => a.number - b.number)
    if (!roster.length) return send({ ...plain, new_workspace: n }, { rule: 'new', state: 'delivered', workspace: n })
    if (roster.length === 1) {
      const only = roster[0]!
      return send({ ...plain, targets: { all: false, ids: [only.id], names: [] } }, { rule: 'only_mate', state: 'delivered', workspace: n, decision: { continue: { mate_id: only.id } } })
    }
    const deciding: RouteView = { id: id('rt'), rule: 'router', state: 'deciding', workspace: n }
    const kept: DemoRoute = { route: deciding, text: req.text }
    demoRoutes.set(deciding.id!, kept)
    setTimeout(() => {
      // You undid or reassigned it while it decided: the answer goes nowhere.
      if (kept.route.state !== 'deciding') return
      if (proposeDemo(kept, req.text, roster)) return
      const name = ROUTER_WORDS.find(([re]) => re.test(req.text))?.[1]
      const lead = leadOf(n, leads.get(n), roster) ?? roster[0]!
      const picked = roster.find((c) => c.name === name)
      const to = picked ?? lead
      const words = req.text.toLowerCase().match(/[a-z]{4,}/g) ?? []
      const earlier = sessionsOf(to).find((s) => s.id !== to.session && words.some((w) => s.title.toLowerCase().includes(w)))
      // A backlog session the message continues: the mate picks it up.
      const shelf = picked && !earlier ? backlogHit(n, words) : undefined
      if (shelf) return void pickUpRouted(kept, to, shelf, req.text)
      // New work ("add …", "start …") clears into a session of its own.
      // "Ask me which mate": a message no keyword places waits for you instead.
      if (!picked && routerAsk) {
        kept.route = { ...deciding, state: 'asking', why: 'timeout', text: req.text }
        return void events.emit({ type: 'route', route: { ...kept.route } })
      }
      const fresh = picked && !earlier && /^(add|start|new)\b/i.test(req.text.trim()) ? newSession(to, req.text.trim().replace(/^(add|start|new)\s+(an?\s+|the\s+)?/i, '')) : null
      // A message no keyword places goes to the last mate messaged, else the lead, as a router that timed out would.
      const decided: RouteView = !picked
        ? { ...deciding, state: 'delivered', rule: 'last_used', why: 'timeout', decision: { continue: { mate_id: to.id } } }
        : {
            ...deciding,
            state: 'delivered',
            rule: 'router',
            decision: earlier
              ? { switch_back: { mate_id: to.id, session_id: earlier.id } }
              : fresh
                ? { clear: { mate_id: to.id, title: fresh.title } }
                : { continue: { mate_id: to.id } },
            ...(earlier ?? fresh ? { session_title: (earlier ?? fresh)!.title } : {}),
          }
      const into = earlier ?? fresh
      if (into) {
        // It moves to that session, as ttyld moves an idle mate.
        const list = sessionsOf(to)
        for (const s of list) if (s.id === to.session) s.state = 'waiting'
        into.state = 'active'
        into.updated_at = now()
        sessions.set(to.id, [into, ...list.filter((s) => s !== into)])
        to.session = into.id
        events.emit({ type: 'session', session: { ...into } })
        emitMate(to)
      }
      const res = send({ ...plain, targets: { all: false, ids: [to.id], names: [] } }, decided)
      kept.route = decided
      kept.msg = messages.get(to.id)!.find((m) => m.id === res.deliveries[0]!.msg_id)
      events.emit({ type: 'route', route: decided })
    }, 1400)
    return { group: null, deliveries: [], created: [], route: deciding }
  }

  // ---- undo and reassign (docs/PROJECTS-PHASE-4.md, 4.5) ---------------
  /** A route the demo router made: what you sent, and the message it delivered. */
  interface DemoRoute {
    route: RouteView
    text: string
    msg?: MessageView
    /** A mate's handoff that waits as a proposal (4.6). */
    handoff?: { from: MateView; task: string; context: string; run: string }
    /** A backlog session the router picked up (5.6), the rows it put in the mate's box, and its move in. */
    pickup?: { session: SessionView; rows: MessageView[]; moves: ReturnType<typeof setTimeout>; moved?: boolean }
  }
  const demoRoutes = new Map<string, DemoRoute>()
  /** Messages you took back: their pretend turns end without a reply. */
  const withdrawn = new Set<string>()

  /** `POST /v1/routes/:id/undo|reassign`, as ttyld's table: a demo turn takes its message at once. */
  function moveRoute(rid: string, move: string, body: unknown): UndoneRoute | RouteView {
    const r = demoRoutes.get(rid)
    if (!r) throw new Error(`no route \`${rid}\``)
    if (r.route.state === 'undone') throw new Error('it was already undone')
    if (r.route.state === 'reassigned') throw new Error('it was already reassigned')
    if (r.route.state === 'proposed' || move === 'accept') return answerProposal(r, move, body)
    const from = r.msg ? mates.get(r.msg.mate_id) : undefined
    const answered = !!r.msg && (messages.get(r.msg.mate_id) ?? []).some((x) => x.role === 'mate' && x.reply_to === r.msg!.id)
    const to = move === 'reassign' ? mates.get((body as { mate_id: string }).mate_id) : undefined
    if (move === 'reassign' && !to) throw new Error('no open mate')
    const who = (c: MateView) => (c.name ? `#${c.number} ${c.name}` : `#${c.number}`)
    if (to && from?.id === to.id) throw new Error(`it's already with ${who(to)}`)
    if (move === 'undo' && answered) throw new Error(`${from ? who(from) : 'its mate'} already answered it, so it can't be undone; reassign it to send it to another mate too`)
    if (r.pickup && !r.pickup.moved && from && from.session !== r.pickup.session.id) {
      // Its mate hadn't moved in (a switch back there for a second message moves it in at once): the session goes back, and on to `to` with the message.
      if (to) checkPickUp(to, r.pickup.session)
      clearTimeout(r.pickup.moves)
      shelve(from, r.pickup.session, r.pickup.rows, r.msg!)
      r.route.state = move === 'undo' ? 'undone' : 'reassigned'
      let next: RouteView | undefined
      if (to) {
        r.route.reassigned_to = to.id
        const passed: DemoRoute = { route: { id: id('rt'), rule: 'owner', state: 'delivered', workspace: r.route.workspace, reassigned_from: from.id }, text: r.text }
        demoRoutes.set(passed.route.id!, passed)
        next = pickUpRouted(passed, to, r.pickup.session, r.text, 'owner')
      }
      events.emit({ type: 'route', route: { ...r.route } })
      return next ?? { route: { ...r.route }, text: r.text }
    }
    if (r.msg && from && !answered) {
      // Its turn took it: the turn stops and it reads withdrawn.
      withdrawn.add(r.msg.id)
      r.msg.withdrawn = true
      const stop = msg(from.id, 'system', 'Stopped: you took your message back')
      messages.get(from.id)!.push(stop)
      events.emit({ type: 'message', message: stop })
      setStatus(from, 'waiting', null)
    }
    r.route.state = move === 'undo' ? 'undone' : 'reassigned'
    let next: RouteView | undefined
    if (to) {
      r.route.reassigned_to = to.id
      next = { id: id('rt'), rule: 'owner', state: 'delivered', workspace: r.route.workspace, decision: { continue: { mate_id: to.id } }, ...(from ? { reassigned_from: from.id } : {}) }
      const res = send({ targets: { all: false, ids: [to.id], names: [] }, text: r.text }, next)
      demoRoutes.set(next.id!, { route: next, text: r.text, msg: messages.get(to.id)!.find((m) => m.id === res.deliveries[0]!.msg_id) })
    }
    if (r.msg) events.emit({ type: 'message', message: { ...r.msg, route: { ...r.route } } })
    events.emit({ type: 'route', route: { ...r.route } })
    return next ?? { route: { ...r.route }, text: r.text }
  }

  // ---- proposed mates (docs/PROJECTS-PHASE-4.md, 4.6) ------------------
  /** New work no mate covers: the demo router proposes a mate for it. */
  const PROPOSALS: [RegExp, { name: string; role: string }][] = [
    [/\b(stripe|billing|payments?|refunds?|invoices?)\b/i, { name: 'billing', role: 'payments, Stripe webhooks' }],
    [/\b(design|figma|mockups?|logo)\b/i, { name: 'design', role: 'UI design and Figma mockups' }],
  ]
  /** The pretend router proposes a mate when a keyword says so and nobody has that name. */
  function proposeDemo(kept: DemoRoute, text: string, roster: MateView[]): boolean {
    const p = PROPOSALS.find(([re]) => re.test(text))?.[1]
    if (!p || roster.some((c) => c.name === p.name)) return false
    kept.route = { ...kept.route, state: 'proposed', decision: { propose: { ...p } }, text }
    events.emit({ type: 'route', route: { ...kept.route } })
    return true
  }

  /** pm takes your message, then hands it to `billing2`, which nobody has: a proposal from pm. */
  function pmProposes(pm: MateView, text: string, route: RouteView) {
    const m = msg(pm.id, 'user', text, 0, { route })
    messages.get(pm.id)!.push(m)
    events.emit({ type: 'message', message: m })
    setTimeout(() => setStatus(pm, 'running', 'writing the spec'), 300)
    setTimeout(() => {
      const run = id('r')
      const task = 'set up Stripe webhooks for refunds'
      const context = 'Goal: a refund in Stripe marks the order refunded.\nAcceptance:\n- [ ] charge.refunded handled\n- [ ] signature checked'
      const r: RouteView = { id: id('rt'), rule: 'handoff', state: 'proposed', workspace: pm.workspace, decision: { propose: { name: 'billing2', role: task } }, from: pm.id, text: task }
      demoRoutes.set(r.id!, { route: r, text: task, handoff: { from: pm, task, context, run } })
      note(pm, `Proposed a new mate \`billing2\` to the owner: ${task}`, run)
      reply(pm, 'Proposed a new mate, billing2, for the refund webhooks. It gets the spec once you accept.')
      events.emit({ type: 'route', route: { ...r } })
    }, 1500)
    return { mate_id: pm.id, msg_id: m.id }
  }

  /** Your answer to a proposal, as ttyld's: start the mate, give it to one there is, or put it back. */
  function answerProposal(r: DemoRoute, move: string, body: unknown): UndoneRoute | RouteView {
    const d = r.route.decision
    if (r.route.state !== 'proposed' || !d || !('propose' in d)) throw new Error(d && 'propose' in d ? 'it was already accepted' : 'it proposes no new mate')
    const n = r.route.workspace ?? 1
    const done = (state: RouteView['state']) => {
      r.route = { ...r.route, state }
      delete r.route.text
    }
    if (move === 'undo') {
      done('undone')
      events.emit({ type: 'route', route: { ...r.route } })
      const h = r.handoff
      if (h) setTimeout(() => reply(h.from, `OK, nobody took "${h.task}". I'll keep it on my list.`), 900)
      return { route: { ...r.route }, text: r.text }
    }
    const pick = (body as { mate_id?: string } | undefined)?.mate_id
    const given = pick ? mates.get(pick) : undefined
    if (pick && !given) throw new Error('no open mate')
    // An import's proposal (5.7) has no message to give.
    if (pick && r.route.rule === 'import') throw new Error('the import proposed this mate with no message, so there is nothing to give; accept or decline it')
    const who = (c: MateView) => (c.name ? `#${c.number} ${c.name}` : `#${c.number}`)
    const clash = [...mates.values()].find((c) => c.name === d.propose.name && inRoster(c, n))
    const instead = r.route.rule === 'import' ? 'decline this one' : 'give it the message instead'
    if (!given && clash) throw new Error(`${who(clash)} is in workspace ${n} now, so a new \`${d.propose.name}\` can't start there; ${instead}`)
    const to = given ?? create(d.propose.name, n)
    if (!given) Object.assign(to, { role: d.propose.role || null })
    let next: RouteView
    if (given) {
      done('reassigned')
      r.route.reassigned_to = to.id
      next = { id: id('rt'), rule: 'owner', state: 'delivered', workspace: n, decision: { continue: { mate_id: to.id } } }
    } else {
      done('delivered')
      r.route.decision = { propose: { ...d.propose, mate_id: to.id } }
      next = r.route
      emitMate(to)
    }
    if (r.handoff) {
      handoff(r.handoff.from, to, r.handoff.task, r.handoff.context, r.handoff.run)
      setStatus(to, 'running', 'reading the spec')
    } else if (r.route.rule === 'import') {
      // Nothing to give: it starts and waits for you.
      setTimeout(() => setStatus(to, 'waiting', null), 600)
    } else {
      const res = send({ targets: { all: false, ids: [to.id], names: [] }, text: r.text }, next)
      demoRoutes.set(next.id!, { route: next, text: r.text, msg: messages.get(to.id)!.find((m) => m.id === res.deliveries[0]!.msg_id) })
    }
    events.emit({ type: 'route', route: { ...r.route } })
    return { ...next }
  }

  // ---- proposed teams -------------------
  // `?imported`: project 3, shop, came in from an import with no mate, and
  // the import proposes its team, one card per mate.
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('imported')) {
    wsSettings.set(3, { name: 'shop', dirs: ['~/code/shop'], worktrees: false, context: '', env: {} })
    const team = [
      { name: 'ui', role: "the app's views and styles" },
      { name: 'release', role: 'the release script, signing and the changelog' },
      { name: 'checkout', role: 'the cart, payments and order emails' },
    ]
    for (const p of team) {
      const r: RouteView = { id: id('rt'), rule: 'import', state: 'proposed', workspace: 3, decision: { propose: { ...p } } }
      demoRoutes.set(r.id!, { route: r, text: '' })
    }
  }

  // ---- reassign a session or a run's step (docs/PROJECTS-PHASE-4.md, 4.7) ----
  /** The session holding message `id`, whichever mate has it now. */
  const sessionOfMessage = (msgId: string): SessionView | undefined => {
    for (const [mid, box] of messages) {
      const m = box.find((x) => x.id === msgId)
      const c = mates.get(mid)
      if (m && c) return sessionsOf(c).find((s) => s.id === m.session)
    }
    return undefined
  }

  /**
   * `POST /v1/sessions/:id/reassign`, as ttyld's rules: the demo's mates
   * wrap up at once, so the session moves now, its messages after the new
   * mate's own, and that mate goes there and picks it up.
   */
  function reassignSession(sid: string, body: unknown): SessionView {
    const refuse = (why: string): never => {
      throw new Error(why)
    }
    const to = mates.get((body as { mate_id?: string } | undefined)?.mate_id ?? '') ?? refuse('no open mate')
    const from = [...mates.values()].find((c) => sessionsOf(c).some((s) => s.id === sid)) ?? refuse(`no session \`${sid}\``)
    const s = sessionsOf(from).find((x) => x.id === sid)!
    const n = s.workspace ?? from.workspace ?? 1
    if (to.parent) refuse(`${labelOf(to)} is a helper: give the session to a mate`)
    if (to.id === from.id) refuse(`it is already ${labelOf(to)}'s session`)
    if (!inRoster(to, n)) refuse(`${labelOf(to)} isn't in workspace ${n}'s roster: invite it there first`)
    // Its mate clears into a new session first when it is working in it.
    if (from.session === sid) {
      const fresh = newSession(from, 'New session', n)
      sessions.set(from.id, [fresh, ...sessionsOf(from)])
      from.session = fresh.id
      events.emit({ type: 'session', session: { ...fresh } })
    }
    s.outcome ??= outcomeOf(from, sid)
    sessions.set(from.id, sessionsOf(from).filter((x) => x !== s))
    const said = (messages.get(from.id) ?? []).filter((m) => m.session === sid)
    messages.set(from.id, (messages.get(from.id) ?? []).filter((m) => m.session !== sid))
    // The new mate leaves its own session for it.
    const theirs = sessionsOf(to)
    const left = theirs.find((x) => x.id === to.session)
    if (left) (left.state = 'waiting', (left.outcome ??= outcomeOf(to, left.id)))
    Object.assign(s, { mate_id: to.id, state: 'active', updated_at: now() })
    sessions.set(to.id, [s, ...theirs])
    to.session = s.id
    for (const x of [left, s]) if (x) events.emit({ type: 'session', session: { ...x } })
    const box = messages.get(to.id) ?? []
    messages.set(to.id, box)
    for (const m of said) {
      m.mate_id = to.id
      box.push(m)
      events.emit({ type: 'message', message: { ...m } })
    }
    const line = msg(to.id, 'system', `Reassigned from ${labelOf(from)} by the owner`, 0, { session: sid })
    box.push(line)
    events.emit({ type: 'message', message: line })
    const gone = msg(from.id, 'system', `Reassigned “${s.title}” to ${labelOf(to)}`, 0, { session: from.session })
    messages.get(from.id)!.push(gone)
    events.emit({ type: 'message', message: gone })
    emitMate(from)
    emitMate(to)
    setStatus(to, 'running', `reading “${s.title}”`)
    setTimeout(() => reply(to, `Picked up “${s.title}” from ${labelOf(from)}. I've read where it stands and I'm carrying on from there.`), 1400)
    return { ...s }
  }

  // ---- the backlog ----------------------
  /** Sessions an import brought in from other agents, with no mate until one picks one up. */
  const backlog: SessionView[] = []
  /** Each backlog session's history: in nobody's box yet. */
  const backlogSaid = new Map<string, MessageView[]>()
  const imported = (agent: string, title: string, folder: string, ago: number, said: [MessageView['role'], string][], from: Partial<ImportedFrom> = {}) => {
    const sid = id('se')
    // Resumable unless the fixture says otherwise (#1080): the folder is
    // there, the history was read and no mate has carried it on.
    const was: ImportedFrom = { agent, folder, last_active: now() - ago, gone: false, kept: true, untouched: true, resume: { kind: 'native' }, ...from }
    backlog.push({ id: sid, title, state: 'backlog', agent, mate_id: null, run_id: null, updated_at: now() - ago, last_message: said.at(-1)![1], workspace: 1, imported: was })
    backlogSaid.set(sid, said.map(([role, text], i) => msg('', role, text, ago + (said.length - 1 - i) * 600_000, { session: sid })))
  }
  imported('codex', 'The hub reconnect test fails one run in ten', '~/code/ttyl', 2 * 86_400_000, [
    ['user', 'The hub reconnect test fails one run in ten. Find out why.'],
    ['mate', 'It races the heartbeat: the test closes the socket before the first ping lands. Waiting 50 ms hides it; the real fix is to await the welcome frame.'],
    ['user', 'Do the real fix.'],
    ['mate', 'The test now awaits the welcome frame. Locally 200 of 200 pass; I haven’t run it on CI yet.'],
  ])
  // Its history never came back, so a pickup replays nothing (#1080).
  imported('gemini', 'Which SQLite tokenizer for recall?', '~/code/ttyl', 5 * 86_400_000, [
    ['user', 'Which SQLite tokenizer for recall?'],
    ['mate', 'trigram finds parts of words and costs about 3× the index; unicode61 with prefix indexes is smaller and enough for whole words.'],
  ], { kept: false, resume: { kind: 'history', why: 'history_pending' } })
  // The folder it ran in is gone, so it never resumes natively.
  imported('claude', 'Dark mode for the settings window', '~/code/ttyl/app', 9 * 86_400_000, [
    ['user', 'Dark mode for the settings window'],
    ['mate', 'Done for the tabs and lists. The color pickers still draw on white.'],
  ], { gone: true, resume: { kind: 'history', why: 'folder_gone' } })

  // ---- the project view (docs/PROJECTS-PHASE-6.md, 6.3) -----------------
  // `?many=500`: project 1 gets 500 more backlog sessions and 500 more done
  // ones, spread over its mates, for the view's first-paint measure.
  const many = typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get('many') ?? 0) : 0
  if (many > 0) {
    const agents = ['claude', 'codex', 'gemini']
    const own = [...mates.values()].filter((c) => !c.parent && (c.workspace ?? 1) === 1)
    for (let i = 0; i < many; i++) {
      const ago = (i + 1) * 3_600_000
      const agent = agents[i % agents.length]!
      backlog.push({ id: id('se'), title: `Imported session ${i + 1}: ${['flaky test', 'CSV export', 'login redirect', 'docs pass'][i % 4]}`, state: 'backlog', agent, mate_id: null, run_id: null, updated_at: now() - ago, last_message: null, workspace: 1, imported: { agent, folder: i % 5 ? '~/code/ttyl' : '~/code/ttyl/app', last_active: now() - ago, gone: i % 17 === 0 } })
      const c = own[i % own.length]!
      const s = { ...newSession(c, `Earlier work ${i + 1}: ${['release notes', 'router tweak', 'inbox copy', 'dock icons'][i % 4]}`), state: 'done' as const, updated_at: now() - ago - 1_800_000 }
      sessionsOf(c).push(s)
    }
  }

  // ---- `?tabs`: nine workspaces, as docs/designs/tabs.html draws them ----
  // One running, one in error, empty ones with and without a backlog, so the
  // tab row shows every outline and folds into "…" in a narrow window.
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('tabs')) {
    for (const [n, name] of [[3, 'hollowcrown'], [4, 'arcade'], [5, 'rare-ui'], [6, 'notes'], [7, 'dotfiles'], [8, 'infra'], [9, 'scratch']] as const)
      wsSettings.set(n, { name, dirs: [`~/code/${name}`], worktrees: false, context: '', env: {} })
    for (const [num, name, status, note, n] of [
      [13, 'lore', 'running', 'reading 4 files', 3],
      [14, 'art', 'waiting', null, 3],
      [15, 'build', 'waiting', null, 4],
      [16, 'scribe', 'waiting', null, 6],
      [17, 'ops', 'error', 'the release script failed', 8],
    ] as const) {
      const c = { ...newMate(num, name, status, note), workspace: n }
      mates.set(c.id, c)
      messages.set(c.id, [])
    }
    for (const [n, count] of [[5, 38], [7, 12]] as const)
      for (let i = 0; i < count; i++)
        backlog.push({ id: id('se'), title: `Imported session ${i + 1}`, state: 'backlog', agent: 'claude', mate_id: null, run_id: null, updated_at: now() - (i + 1) * 3_600_000, last_message: null, workspace: n })
  }

  // ---- `?switcher`: a long session switcher (docs/PROJECTS-PHASE-6.md, 6.4) ----
  // research has 200 sessions and project 1's backlog 500, for the switcher's perf box.
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('switcher')) {
    const research = mates.get('c_demo1')!
    const list = sessionsOf(research)
    for (let i = 1; i <= 200; i++)
      list.push({ ...newSession(research, `Saved session ${i}: ${['tray', 'release', 'recall', 'vibrancy', 'pricing'][i % 5]} notes`), state: 'done', outcome: `What session ${i} left: notes and a next step.`, updated_at: now() - (i + 60) * 3_600_000 })
    for (let i = 1; i <= 500; i++)
      imported(['claude', 'codex', 'gemini'][i % 3]!, `Backlog ${i}: ${['flaky test', 'docs pass', 'perf trace', 'login bug', 'csv export'][i % 5]}`, '~/code/ttyl', (i + 12) * 3_600_000, [
        ['user', `What is left in backlog ${i}?`],
        ['mate', 'A short answer.'],
      ])
  }

  /**
   * `POST /v1/sessions/:id/pickup`, as ttyld's rules: the demo's mates move
   * in at once, the line first, then what was said outside ttyl.
   */
  function pickUpSession(sid: string, body: unknown): SessionView {
    const refuse = (why: string): never => {
      throw new Error(why)
    }
    const to = mates.get((body as { mate_id?: string } | undefined)?.mate_id ?? '') ?? refuse('no open mate')
    const s = backlog.find((x) => x.id === sid) ?? refuse(`session \`${sid}\` isn't in the backlog`)
    checkPickUp(to, s)
    giveBacklog(to, s)
    moveIn(to, s)
    return { ...s }
  }

  /** Refuses `to` picking up backlog session `s`, as ttyld's `check_target`: a helper, or a mate outside its project's roster. */
  function checkPickUp(to: MateView, s: SessionView) {
    const n = s.workspace ?? 1
    if (to.parent) throw new Error(`${labelOf(to)} is a helper: give the session to a mate`)
    if (!inRoster(to, n)) throw new Error(`${labelOf(to)} isn't in workspace ${n}'s roster: invite it there first`)
  }

  const agentLabel = (agent: string) => DEMO_AGENTS.find((a) => a.id === agent)?.label ?? agent
  const untilOf = (s: SessionView) => new Date(s.imported!.last_active).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

  /** Backlog session `s` becomes `to`'s, waiting: its line, then what was said outside ttyl, in `to`'s box. The rows it added. */
  function giveBacklog(to: MateView, s: SessionView): MessageView[] {
    backlog.splice(backlog.indexOf(s), 1)
    Object.assign(s, { mate_id: to.id, state: 'waiting', updated_at: now() })
    sessions.set(to.id, [s, ...sessionsOf(to)])
    events.emit({ type: 'session', session: { ...s } })
    const box = messages.get(to.id) ?? []
    messages.set(to.id, box)
    const line = msg(to.id, 'system', `Picked up “${s.title}” from the backlog: it ran in ${agentLabel(s.imported!.agent)} until ${untilOf(s)}`, 0, { session: s.id })
    const rows = [line, ...(backlogSaid.get(s.id) ?? [])]
    for (const m of rows) {
      m.mate_id = to.id
      box.push(m)
      events.emit({ type: 'message', message: { ...m } })
    }
    backlogSaid.delete(s.id)
    emitMate(to)
    return rows
  }

  /** `to` moves into `s`, wrapping up the session it leaves, and carries the work on, answering `asked` when a message waited there. */
  function moveIn(to: MateView, s: SessionView, asked?: MessageView) {
    const left = sessionsOf(to).find((x) => x.id === to.session && x !== s)
    if (left) (left.state = 'waiting', (left.outcome ??= outcomeOf(to, left.id)))
    s.state = 'active'
    to.session = s.id
    for (const x of [left, s]) if (x) events.emit({ type: 'session', session: { ...x } })
    setStatus(to, 'running', `reading “${s.title}”`)
    // On the session's own agent it continues that conversation; otherwise it has the history and a brief.
    const from = s.imported!
    const agent = agentLabel(from.agent)
    const native = (DEMO_AGENTS.find((a) => a.id === to.model?.split('/')[0])?.id ?? 'claude') === from.agent
    const said = native ? `I'm back in the ${agent} conversation itself, where you left it on ${untilOf(s)}.` : `I've read what was said in ${agent} and where ${from.folder} stands now.`
    setTimeout(() => !(asked && withdrawn.has(asked.id)) && reply(to, `${said} Carrying on from there.`, asked ? { reply_to: asked.id } : {}), 1400)
  }

  /** `to` hadn't moved into `s`: it goes back to the backlog with its history, and the pickup's `rows` and message `sent` leave `to`'s box. */
  function shelve(to: MateView, s: SessionView, rows: MessageView[], sent: MessageView) {
    const box = messages.get(to.id)!
    for (const m of [...rows, sent]) {
      const at = box.indexOf(m)
      if (at >= 0) box.splice(at, 1)
      events.emit({ type: 'message_deleted', id: m.id, mate_id: to.id })
    }
    backlogSaid.set(s.id, rows.filter((m) => m.role !== 'system').map((m) => ({ ...m, mate_id: '' })))
    sessions.set(to.id, sessionsOf(to).filter((x) => x !== s))
    Object.assign(s, { mate_id: null, state: 'backlog', updated_at: s.imported!.last_active })
    backlog.push(s)
    events.emit({ type: 'session', session: { ...s } })
    setStatus(to, 'waiting', null)
  }

  /** The backlog session in project `n` whose title shares two of `words`, if any: what the demo router picks up (5.6). */
  function backlogHit(n: number, words: string[]): SessionView | undefined {
    return backlog.find((s) => (s.workspace ?? 1) === n && words.filter((w) => s.title.toLowerCase().includes(w)).length >= 2)
  }

  /**
   * The demo router picks `s` up for `to`:
   * the message waits after its history while `to` wraps its own session up,
   * so Mod+Z puts it back and Mod+R gives it to another mate.
   */
  function pickUpRouted(kept: DemoRoute, to: MateView, s: SessionView, text: string, rule: RouteView['rule'] = 'router') {
    const route: RouteView = {
      ...kept.route,
      state: 'delivered',
      rule,
      decision: { pick_up: { mate_id: to.id, session_id: s.id } },
      session_title: s.title,
      picked_up_from: s.imported!.agent,
    }
    const rows = giveBacklog(to, s)
    const m = msg(to.id, 'user', text, 0, { route, session: s.id })
    messages.get(to.id)!.push(m)
    events.emit({ type: 'message', message: m })
    // Long enough to try Mod+Z and Mod+R before it moves in.
    const leaving = sessionsOf(to).find((x) => x.id === to.session && x !== s)
    const wait = leaving ? 15_000 : 0
    if (leaving) setStatus(to, 'running', `wrapping up “${leaving.title}”`)
    Object.assign(kept, { route, msg: m, pickup: { session: s, rows, moves: setTimeout(() => ((kept.pickup!.moved = true), moveIn(to, s, m)), wait) } })
    events.emit({ type: 'route', route: { ...route } })
    return route
  }

  if (team) {
    for (const c of [...mates.keys()]) {
      mates.delete(c)
      messages.delete(c)
      // The team's mates reuse these ids: they start with no sessions.
      sessions.delete(c)
    }
    approvals.clear()
    teamWs.add(1)
    wsSettings.set(1, { name: 'web', dirs: ['~/code/web'], worktrees: true, context: '', env: {} })
    apps.add('github')
    for (const k of ['pm/linear', 'pm/github', 'eng/github', 'review/github']) conns.set(k, 'connected')
    const triage = id('r')
    routines.set(triage, {
      id: triage, mate: 'pm', profile: 'pm', workspace: 1, schedule: '0 9 * * 1-5',
      prompt: 'Triage: look in Linear for the highest-priority issue assigned to me that nobody has started.',
      enabled: true, created_at: now() - 86_400_000, next_run_at: now() + 64_800_000, last_run_at: null, last_result: null,
    })
    const pm = newMate(1, 'pm', 'waiting')
    const eng = newMate(2, 'eng', 'waiting')
    const review = newMate(3, 'review', 'ask', 'waiting for your merge')
    const research = newMate(4, 'research', 'waiting')
    for (const c of [pm, eng, review]) Object.assign(c, { profile: c.name, role: TEAM_BLURBS[c.name!] })
    for (const c of [pm, eng, review, research]) {
      mates.set(c.id, c)
      messages.set(c.id, [])
    }
    const done = 'r_done'
    messages.get(pm.id)!.push(msg(pm.id, 'user', 'take LIN-38', 7_400_000))
    handoff(pm, eng, 'LIN-38: retry routine runs that hit the rate limit', 'spec', done, 7_300_000)
    handoff(eng, review, `Review https://github.com/${REPO}/pull/54`, 'context', done, 6_000_000)
    merges.set('pr_done', {
      id: 'pr_done', mate_id: review.id, run: done, repo: REPO, number: 54, url: `https://github.com/${REPO}/pull/54`,
      summary: 'Retries rate-limited runs once.', state: 'merged', note: '9f3c2a1d', created_at: now() - 5_500_000, resolved_at: now() - 5_400_000,
      title: 'Retry rate-limited routine runs once', additions: 48, deletions: 6, files: 2, review_state: 'approved', ci_state: 'green', score: 0.8, scorer: 'evals',
    })
    const run = 'r_now'
    messages.get(pm.id)!.push(msg(pm.id, 'user', 'take LIN-42', 1_900_000))
    handoff(
      pm,
      eng,
      'LIN-42: CSV export on the reports page',
      'Goal: download the current report as CSV.\nAcceptance:\n- [ ] "Export CSV" button next to the date filter\n- [ ] respects the active filters\n- [ ] UTF-8 with a header row\nWhere: app/src/views/Reports.tsx, follow the PDF export.\nOut of scope: scheduled exports.',
      run,
      1_800_000,
    )
    messages.get(pm.id)!.push(msg(pm.id, 'mate', 'Handed LIN-42 to eng: CSV export on reports. Spec is on the issue.', 1_790_000))
    messages.get(eng.id)!.push(msg(eng.id, 'mate', 'PR #57 is up: CSV export on reports. 212 passed, 1 skipped.', 600_000))
    handoff(eng, review, `Review https://github.com/${REPO}/pull/57`, 'Adds an Export CSV button that reuses the report query. Risk: large reports stream in memory. 212 passed.', run, 590_000)
    messages.get(review.id)!.push(msg(review.id, 'mate', 'One round of changes (escape commas in names), now good. CI green. Asked you to merge.', 120_000))
    askMerge(review, 57, 'CSV export on the reports page, respecting filters, with the API endpoint it calls in acme/api#31. I ran 212 tests on the branch and exported a 40k-row report.', run, 110_000, {
      title: 'Export CSV on reports',
      additions: 212,
      deletions: 40,
      files: 6,
      review_state: 'approved',
      ci_state: 'green',
    })
    talk('recall', eng, null, 'report export', 1_700_000)
    talk('consult', eng, pm, 'Should the CSV keep the filters the page shows?', 1_500_000)
    talk('read_box', review, eng, 'LIN-42', 500_000)
    talk('consult', review, eng, 'Does the export stream, or build the whole file in memory?', 30_000)
    // One consult still open, as ttyld's `talking` event sends it (#874): it lights the header chip and the strip.
    if (!storyOn) setTimeout(() => events.emit({ type: 'talking', talk: { id: id('lt'), kind: 'consult', workspace: eng.workspace ?? 1, from_id: pm.id, from_label: labelOf(pm), to_id: eng.id, to_label: labelOf(eng), summary: 'Is the CSV endpoint ready for the page?', started_at: now() - 9_000 } }), 1_500)
    // The run touched two repositories from one branch, so the card is a set.
    const open = [...merges.values()].find((m) => m.number === 57)!
    open.set = [
      { repo: 'acme/api', number: 31, url: 'https://github.com/acme/api/pull/31', title: 'CSV endpoint for reports', state: 'open', green: false },
      { repo: REPO, number: 57, url: `https://github.com/${REPO}/pull/57`, title: 'Export CSV on reports', state: 'open', green: true },
    ]
    // A single pull request too (#915), so the router's slim card shows both shapes.
    askMerge(review, 61, 'Faster cold start for ttyld: lazy-loads the model list. 188 passed.', 'r_solo', 80_000, {
      title: 'Faster cold start for ttyld',
      additions: 212,
      deletions: 40,
      files: 6,
      review_state: 'approved',
      ci_state: 'green',
      score: 0.88,
      scorer: 'eng-pr',
    })
    // An everyday handoff outside the team, which the Team tab leaves out.
    const home = newMate(5, 'home', 'waiting')
    mates.set(home.id, home)
    messages.set(home.id, [])
    handoff(home, research, "Sam asks: how's the heater today?", 'context', 'r_home', 300_000)
    // eng fixed a login redirect loop last week: the router can send it back there.
    sessionsOf(eng).push({ ...newSession(eng, 'login redirect loop'), state: 'done', updated_at: now() - 5 * 86_400_000, last_message: 'Fixed the redirect, #57.' })
    // pm set aside a spec it hadn't finished: one to reassign from its session menu.
    sessionsOf(pm).push({ ...newSession(pm, 'Spec for CSV import'), state: 'waiting', outcome: 'Drafted the import spec; open question on duplicate rows.', updated_at: now() - 3 * 3_600_000, last_message: 'Open question: skip or merge duplicate rows?' })
    // What the router's peek shows of eng's turn: its steps so far (R3 7).
    turns.set(eng.id, [{ turn: 'demo-eng', started_at: now() - 240_000, entries: ['Read crates/ttyld/src/share.rs', 'Edit crates/ttyld/src/share.rs', 'Bash cargo test -p ttyld share'].map((text, i) => ({ kind: 'tool' as const, text, at: now() - 200_000 + i * 20_000 })) }])
    // `?story`: start from rest. No earlier runs, merge cards or consults in the router, and two more eng mates for the three lanes.
    if (storyOn) {
      merges.clear()
      handoffs.length = 0
      talks.length = 0
      mates.delete(home.id)
      Object.assign(review, { status: 'waiting', status_note: null })
      for (const c of mates.values()) c.unread = 0
      for (const [i, name] of ['eng-2', 'eng-3'].entries()) {
        const c = newMate(5 + i, name, 'waiting')
        Object.assign(c, { profile: 'eng', role: TEAM_BLURBS.eng })
        mates.set(c.id, c)
        messages.set(c.id, [])
      }
    }
    // `?team=setup`: the workspace before its team is set up.
    if (new URLSearchParams(location.search).get('team') === 'setup') teamWs.delete(1)
  }

  // Phone access (docs/SPEC.md, "Remote access"): a pretend tailnet.
  const remote: RemoteView = { enabled: false, port: 37130, listening: [], devices: [] }
  const pairingCode = (code: string) => ({
    code,
    expires_at: Date.now() + 5 * 60_000,
    url: `ttyl://pair?host=demo-mac.tail1234.ts.net&port=37130&code=${code}`,
    qr_svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/><path d="M1 1h7v7H1zM13 1h7v7h-7zM1 13h7v7H1z" fill="none" stroke="#000"/><path d="M3 3h3v3H3zM15 3h3v3h-3zM3 15h3v3H3zM10 10h2v2h-2zM13 13h2v2h-2zM16 16h2v2h-2z"/></svg>',
  })
  if (settingsSeeded()) {
    remote.enabled = true
    remote.tailnet = { dns_name: 'demo-mac.tail1234.ts.net', ips: ['100.101.102.103'], login: 'you@example.com' }
    remote.listening = ['100.101.102.103:37130']
    remote.pairing = { ...pairingCode('K7QM4XRP'), expires_at: Date.now() + 4 * 60_000 }
    remote.devices = [
      { id: 'dev_phone', name: 'iPhone 17 Pro', login: 'you@example.com', created_at: Date.now() - 86_400_000, last_seen_at: Date.now() },
      { id: 'dev_watch', name: 'Apple Watch', login: 'you@example.com', created_at: Date.now() - 86_400_000, last_seen_at: Date.now() - 12 * 60_000 },
    ]
  }
  const remoteApi = (method: string, sub: string | undefined, id: string | undefined, body: unknown): RemoteView => {
    const emit = () => events.emit({ type: 'remote', remote: { ...remote } })
    if (!sub && method === 'PUT') {
      remote.enabled = (body as { enabled?: boolean } | undefined)?.enabled ?? !remote.enabled
      // Like ttyld: no listening until Tailscale is up and signed in.
      const ts = demoTailscale.check
      if (remote.enabled && ts.state !== 'ok') {
        remote.error = !ts.installed ? "Tailscale isn't installed on this Mac." : "Tailscale isn't running on this Mac."
        delete remote.tailnet
        remote.listening = []
      } else if (remote.enabled) {
        delete remote.error
        remote.tailnet = { dns_name: 'demo-mac.tail1234.ts.net', ips: ['100.101.102.103'], login: 'you@example.com' }
        remote.listening = ['100.101.102.103:37130']
      } else {
        delete remote.error
        remote.listening = []
        delete remote.pairing
      }
    } else if (sub === 'pair' && method === 'POST') {
      remote.pairing = pairingCode('K7QM4XRP')
      // Pretend a phone scans it a few seconds later.
      setTimeout(() => {
        if (!remote.pairing) return
        delete remote.pairing
        remote.devices = [...remote.devices, { id: `dev_${Date.now()}`, name: 'iPhone', login: 'you@example.com', created_at: Date.now(), last_seen_at: Date.now() }]
        emit()
      }, 6000)
    } else if (sub === 'pair' && method === 'DELETE') {
      delete remote.pairing
    } else if (sub === 'devices' && method === 'DELETE') {
      remote.devices = remote.devices.filter((d) => d.id !== id)
    }
    if (method !== 'GET') emit()
    return { ...remote }
  }

  /** Invites (`POST /v1/workspaces/:n/roster`) and removals, refused as ttyld refuses them. */
  function rosterApi(method: string, n: number, mateId: string): MateView {
    const c = mates.get(mateId)
    if (!c) throw new Error(`no open mate \`${mateId}\``)
    const who = c.name ? `#${c.number} ${c.name}` : `#${c.number}`
    const ws = (k: number) => `workspace ${k}${wsSettings.get(k)?.name ? ` (${wsSettings.get(k)!.name})` : ''}`
    if (method === 'POST') {
      if (!c.global) throw new Error(`${who} isn't a global mate: make it global first`)
      if (!inRoster(c, n) && c.name && [...mates.values()].some((m) => m.id !== c.id && !m.parent && m.name === c.name && inRoster(m, n)))
        throw new Error(`${ws(n)} already has a mate named \`${c.name}\`; rename one first`)
      if (!inRoster(c, n)) c.invited = [...(c.invited ?? []), n].sort((a, b) => a - b)
      if (!wsSettings.has(n)) wsSettings.set(n, { name: null, dirs: [], worktrees: false, context: '', env: {} })
    } else {
      if ((c.workspace ?? 1) === n) throw new Error(`${ws(n)} is ${who}'s own workspace`)
      const current = sessions.get(c.id)?.find((s) => s.id === c.session)
      if (current?.workspace === n) throw new Error(`${who} is working in ${ws(n)} now: clear it or switch it to another session first`)
      c.invited = (c.invited ?? []).filter((x) => x !== n)
    }
    emitMate(c)
    return { ...c }
  }

  // The call's room: its whiteboard, pointers, feeds and saved transcript.
  const demoCall = createDemoCall({
    emit: (ev) => events.emit(ev),
    roster: (n) => [...mates.values()].filter((c) => !c.parent && inRoster(c, n)).sort((a, b) => a.number - b.number),
    folder: (n) => `/Users/you/ttyl/memory/projects/${n}`,
  })

  // The import sheet.
  // Each workspace's crew map, its proposal and its editor's checks (H8, C9).
  const demoCrewMap = createDemoCrewMap()
  // `?crew&captain=s3|s4|s6`: the Steering frames' Captain chat (docs/CREW-STEERING.md).
  const steerStory = () => (typeof location !== 'undefined' && crewOn() && captainOn() ? new URLSearchParams(location.search).get('captain') : null)
  const demoBounds = createDemoBounds((e) => events.emit(e), steerStory, {
    who: (name) => mate(name)?.id,
    undo(mateId, steer) {
      const c = mates.get(mateId)
      if (!c) return
      if (steer.field === 'model') c.model = steer.from || null
      else if (steer.field === 'effort') c.effort = steer.from || null
      else c.permission_mode = steer.from as MateView['permission_mode']
      c.steer = { by: 'owner', at: Date.now(), pinned: true }
      emitMate(c)
    },
  })
  /** S4's mates (`?crew&captain=s4`): eng (code) and review (inbox) as the Captain left them, pm (research) pinned by you. */
  let s4Done = false
  const steerS4 = () => {
    if (s4Done || steerStory() !== 's4') return
    const code = mate('code')
    const inbox = mate('inbox')
    const research = mate('research')
    if (!code || !inbox || !research) return
    s4Done = true
    const t = now()
    Object.assign(code, { effort: 'xhigh', steer: { by: 'captain', at: t - 3 * 60_000, pinned: false } })
    Object.assign(inbox, { model: 'codex/gpt-5.5', effort: 'high', steer: { by: 'captain', at: t - 2 * 60_000, pinned: false } })
    Object.assign(research, { steer: { by: 'owner', at: t - 50 * 60_000, pinned: true } })
    const note = (c: MateView, ago: number, text: string): MessageView => ({ id: `s4n${c.id}`, mate_id: c.id, role: 'system', text, group: null, recipients: null, reply_to: null, file: null, created_at: t - ago * 60_000 })
    messages.set(code.id, [...(messages.get(code.id) ?? []), note(code, 3, 'Captain raised effort High → XHigh · bounced twice')])
    messages.set(inbox.id, [...(messages.get(inbox.id) ?? []), note(inbox, 2, 'Captain switched model Gemini 2.5 Pro → GPT-5.5 · Gemini at its cap')])
  }

  const demoImport = createDemoImport({
    emit: (ev) => events.emit(ev),
    createWorkspace: (name, dir) => (workspaceApi('POST', undefined, { name, dirs: [dir] }) as { workspace: WorkspaceView }).workspace.n,
  })

  const protoBoard = demoPrototypes({
    emit: (ev) => events.emit(ev),
    seeded: typeof location !== 'undefined' && new URLSearchParams(location.search).get('seed') === 'prototypes',
    pageOf: (aid) => {
      const a = artifacts.get(aid)
      return a && { view: a.view, text: a.bodies.get(a.view.latest) ?? '' }
    },
  })
  const prototypesApi = protoBoard.api

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    await new Promise((r) => setTimeout(r, 30))
    const parts = path.split('?')[0]!.split('/').filter(Boolean)
    const [, res, rid, sub] = parts
    const fail = (m: string) => {
      throw new Error(m)
    }
    if (res === 'mates' && sub === 'tree') {
      const at = new URLSearchParams(path.split('?')[1] ?? '').get('path') ?? ''
      return (parts[4] === 'read' ? demoRead(rid!, at) : demoTree(rid!, at)) as T
    }
    if (sub === 'studio' && (res === 'mates' || res === 'workspaces')) return demoStudio(res === 'mates' ? rid! : captainScope(Number(rid))) as T
    if (res === 'mates' && sub === 'terms') {
      return (method === 'POST' ? demoTerms.open(rid!, body as { kind?: string; command?: string; title?: string }) : demoTerms.list(rid!)) as T
    }
    // The Captain's own: its workspace's folders and terminals (lib/scope.ts).
    if (res === 'workspaces' && sub === 'tree') {
      const at = new URLSearchParams(path.split('?')[1] ?? '').get('path') ?? ''
      return (parts[4] === 'read' ? demoRead(captainScope(Number(rid)), at) : demoTree(captainScope(Number(rid)), at)) as T
    }
    if (res === 'workspaces' && sub === 'terms') {
      return (method === 'POST' ? demoTerms.open(captainScope(Number(rid)), body as { kind?: string }) : demoTerms.list(captainScope(Number(rid)))) as T
    }
    if (res === 'terms') {
      if (method === 'DELETE') demoTerms.close(rid!)
      if (sub === 'input') demoTerms.write(rid!, (body as { data: string }).data)
      return null as T
    }
    if (res === 'workspaces' && sub === 'team') return teamApi(method, Number(rid), body) as T
    if (res === 'talks' && method === 'GET') {
      const q = new URLSearchParams(path.split('?')[1] ?? '')
      const n = Number(q.get('workspace') ?? 1)
      const who = q.get('mate')
      const all = !team && n === 1 && crewOn() ? [...crewTalksDemo(), ...talks] : talks
      const list = all.filter((x) => (x.workspace ?? 1) === n && (!who || x.from_id === who || x.to_id === who))
      return { talks: list.slice().reverse().slice(0, Number(q.get('limit') ?? 100)) } as T
    }
    if (res === 'workspaces' && sub === 'call') return demoCall.api(method, parts, body) as T
    if (res === 'workspaces' && sub === 'memory') return { path: `/Users/you/ttyl/memory/projects/${rid}` } as T
    if (res === 'workspaces' && sub === 'roster') return rosterApi(method, Number(rid), method === 'POST' ? (body as { mate_id: string }).mate_id : parts[4]!) as T
    // `?team`: the router's chat in workspace 1, for the R3 frames: a run in flight with a peek-able mate, and a bounce past its limit.
    // `?team`: the router's chat in workspace 1, for the R3 frames: a run in flight with a peek-able mate, and a bounce past its limit.
    // It takes the owner's words with their attachments (#914's contract), and the demo router acknowledges.
    // The story plays in its own workspace only: another one reads the plain demo, and so does a run it never played.
    const inStory = !!story && res === 'workspaces' && story.owns(Number(rid))
    if (story && inStory && sub === 'router' && parts[4] === 'chat') {
      if (method === 'POST') {
        const b = body as { text: string }
        story.goal(b.text)
      }
      return { workspace: Number(rid), messages: story.chat(Number(rid)) } as T
    }
    if (story && inStory && sub === 'router' && parts[4] === 'asks' && method === 'POST') {
      story.answer((body as { text: string }).text, parts[5])
      return { ok: true } as T
    }
    if (story && inStory && sub === 'crew' && parts[4] === 'map' && !parts[5] && method === 'GET') return story.map(Number(rid)) as T
    if (res === 'workspaces' && sub === 'router' && (parts[4] === 'steer' || (parts[4] === 'asks' && steerStory() === 's4'))) return demoBounds.api(method, Number(rid), parts, body) as T
    if (res === 'workspaces' && ((sub === 'crew' && parts[4] === 'bounds') || (sub === 'router' && parts[4] === 'bounds'))) return demoBounds.api(method, Number(rid), parts, body) as T
    if (res === 'workspaces' && sub === 'crew' && parts[4] === 'map') return demoCrewMap.api(method, Number(rid), parts[5] ?? '', body) as T
    if (res === 'workspaces' && sub === 'router' && parts[4] === 'map' && parts[5]) return demoCrewMap.api(method, Number(rid), 'answer', body) as T
    if (story && res === 'crew' && story.owns(Number(new URLSearchParams(path.split('?')[1] ?? '').get('workspace') ?? 1))) {
      const q = new URLSearchParams(path.split('?')[1] ?? '')
      const ws = Number(q.get('workspace') ?? 1)
      if (rid === 'debug') return { ...story.debug(Number(q.get('tail') ?? 1)), talking: [] } as T
      if (rid === 'events') return story.page(Number(q.get('after') ?? 0), Number(q.get('limit') ?? 100)) as T
      if (rid === 'scores') return { scores: story.scores(ws) } as T
      if (rid === 'touches') return { touches: [] } as T
      if (rid === 'runs' && parts[4] === 'score') {
        const sc = story.score(parts[3] ?? '')
        if (!sc) fail('not scored yet')
        return sc as T
      }
    }
    // `?crew`: one mate's Feed (C5).
    if (res === 'crew' && method === 'GET' && rid === 'feed' && typeof location !== 'undefined' && new URLSearchParams(location.search).has('crew')) return demoCrewFeed(path, (name) => mate(name)?.id ?? name) as T
    // `?crew` without the story: work in every column of the Board's Tasks view (H7, frame B2).
    if (res === 'crew' && method === 'GET' && (rid === 'debug' || rid === 'events') && typeof location !== 'undefined' && new URLSearchParams(location.search).has('crew')) {
      const q = new URLSearchParams(path.split('?')[1] ?? '')
      // Only the first workspace has Crew on (C10's Crew off is any other).
      if (Number(q.get('workspace') ?? 1) !== 1) return (rid === 'events' ? { events: [], cursor: 0, more: false } : { crew: false, stages: [], queue: [], warnings: [], events: [], last_seq: 0, talking: [] }) as T
      const st = crewState()
      if (st === 'down') {
        // The tab's first look gets the board; ttyld is gone after that.
        if (rid === 'debug' && !q.has('since')) crewOpened = now()
        else if (rid === 'events' || now() - crewOpened > 1000) fail('ttyld is not answering')
      }
      if (rid === 'events') return { events: [], cursor: st ? 0 : 29, more: false } as T
      return (st ? crewStatesDemo(st) : crewBoardDemo()) as T
    }
    // Its scores (C6): the merged run's rubric and its review stage's; no evals grades.
    if (res === 'crew' && method === 'GET' && (rid === 'scores' || rid === 'runs') && typeof location !== 'undefined' && new URLSearchParams(location.search).has('crew')) {
      if (rid === 'scores') return { scores: [] } as T
      if (parts[3] !== 'r_48' || parts[4] !== 'score') fail('not scored yet')
      const crit = (id: string, label: string, hint: string, score: number) => ({ id, label, hint, score })
      return {
        workspace: 1,
        run: 'r_48',
        scored_at: now() - 150 * 60_000,
        sampling: 'every',
        run_score: {
          rubric: 'eng-pr',
          score: 0.84,
          passing: 0.7,
          pass: true,
          criteria: [
            crit('scope', 'Scope matches the issue', 'Only the share sheet and its test changed.', 0.92),
            crit('tests', 'Tests cover the change', 'No test for the toast timeout that review asked for.', 0.62),
            crit('diff', 'Small, reviewable diff', '+148 −22 in 9 files.', 0.88),
            crit('checks', 'Ran the AGENTS.md checks', 'bun test src, typecheck, both green.', 1),
          ],
        },
        stages: [{ stage: 'review', rubric: 'review', score: 0.83, passing: 0.7, pass: true, criteria: [crit('real', 'Caught a real problem', 'The toast that never closed.', 0.9), crit('why', 'Said why, with a fix', 'Named the file, not the line.', 0.75)] }],
      } as T
    }
    // `?crew` alone: the Captain asks inbox (the review stage's mate) a question, live until Stop or Esc ends it (R2, K2).
    if (res === 'workspaces' && sub === 'router' && parts[4] === 'consults' && parts[6] === 'cancel' && method === 'POST') {
      const live = crewConsult?.id === parts[5] && crewConsult.ended_at === undefined ? crewConsult : null
      if (!live) return { stopped: false } as T
      const t = now()
      crewConsult = { ...live, ended_at: t, ok: false }
      events.emit({ type: 'talking', talk: crewConsult })
      const said: RouterChatLine[] = [
        { id: id('rcx'), role: 'router', text: `You stopped asking ${live.to_label}`, tasks: [], created_at: t, kind: 'status', state: 'stopped', to_label: live.to_label },
        { id: id('rcr'), role: 'router', text: `${shortName(live.to_label)} didn’t get to answer, so I can’t say why it came up. Ask me again to try once more.`, tasks: [], created_at: t + 1 },
      ]
      routerSaid(live.workspace).push(...said)
      for (const message of said) events.emit({ type: 'router_chat', workspace: live.workspace, message })
      return { stopped: true } as T
    }
    if (res === 'workspaces' && sub === 'router' && parts[4] === 'chat') {
      const n = Number(rid)
      const inbox = mate('inbox')
      if (!team && n === 1 && crewOn() && !captainOn() && !crewConsult && inbox) {
        crewConsult = { id: id('lt'), kind: 'consult', workspace: 1, from_id: 'router', from_label: 'Router', to_id: inbox.id, to_label: labelOf(inbox), summary: 'which reviewed #588 where it came up', started_at: now() - 12_000 }
        const talk = crewConsult
        setTimeout(() => events.emit({ type: 'talking', talk }), 300)
      }
      const seeded = (): RouterChatLine[] => {
        // `?seed=prose`: a prose-only transcript for selection and clipboard checks, in `?team` too.
        if (n === 1 && proseSeeded()) return captainProse()
        // `?seed=markdown`: every markdown piece the panel renders, in `?team` too.
        if (n === 1 && markdownSeeded()) return captainMarkdown()
        // `?crew` alone: C7's bounce card, LIN-57 back in implement with code, perf free to take it.
        if (!team && n === 1 && (steerStory() === 's3' || steerStory() === 's6')) return demoBounds.story(now())
        if (!team && n === 1 && steerStory() === 's4') return demoBounds.steers(now())
        if (!team && n === 1 && crewOn() && captainOn()) return new URLSearchParams(location.search).get('captain') === 'r3' ? captainR3((name) => mate(name)?.id) : captainR1((name) => mate(name)?.id)
        if (!team && n === 1 && crewOn()) return [{ ...crewBounce, mate_id: mate('code')?.id }]
        if (!team || n !== 1) return []
        const eng = [...mates.values()].find((c) => c.name === 'eng')
        const t = now()
        return [
          { id: 'rc1', role: 'owner', text: 'Is the rate limit going to be in Friday’s build?', tasks: [], created_at: t - 300_000 },
          { id: 'rc2', role: 'router', text: 'Rate limit /share', tasks: [], created_at: t - 240_000, kind: 'task', run: 'r_73', run_tag: 'LIN-73', state: 'running', mate_id: eng?.id, since: t - 240_000 },
          { id: 'rc2r', role: 'router', text: 'queued writes', tasks: [], created_at: t - 200_000, kind: 'recall', to_label: 'eng', state: '1' },
          { id: 'rc2p', role: 'router', text: 'review has no free mate: 2 waiting, the oldest for 14 min. Start review-2?', tasks: [], created_at: t - 100_000, kind: 'status', state: 'proposal', to_label: 'review' },
          { id: 'rc3', role: 'router', text: 'LIN-57 went implement → review 3 times. Limit is 2.', tasks: [], created_at: t - 60_000, kind: 'bounce', run: 'r_57', run_tag: 'LIN-57', from_label: 'eng', to_label: 'review' },
          ...(heldCatalog()
            ? [
                {
                  id: 'rc4',
                  role: 'owner',
                  text: 'Draft the release notes for Friday',
                  tasks: [],
                  created_at: t - 20_000,
                  state: 'model_held',
                  answer: 'The current Codex connection denied codex/gpt-5.5. Choose another model or the provider default to send this request.',
                  attachments: [{ path: '/demo/notes.md', name: 'notes.md' }],
                } as RouterChatLine,
              ]
            : []),
        ]
      }
      if (method === 'POST') {
        const b = body as { text: string; attachments?: { path: string }[]; artifacts?: (string | { id: string; version: number })[] }
        const t = now()
        // As ttyld pins them: each artifact by id and version, with the file it was published from.
        const pinned = (b.artifacts ?? []).map((r) => {
          const ref = typeof r === 'string' ? { id: r, version: undefined } : r
          const a = artifacts.get(ref.id)
          if (!a || a.view.workspace_id !== n || !a.bodies.has(ref.version ?? a.view.latest)) throw new Error(`no matching version of artifact \`${ref.id}\` in this workspace`)
          return { path: `/demo/artifacts/${a.view.id}/v${ref.version ?? a.view.latest}`, name: a.view.title, artifact: a.view.id, artifact_version: ref.version ?? a.view.latest, artifact_source: a.view.name }
        })
        const attachments = [...(b.attachments ?? []).map((a) => ({ path: a.path, name: a.path.split('/').pop() ?? a.path })), ...pinned]
        const said: RouterChatLine[] = [
          { id: id('rcs'), role: 'owner', text: b.text, tasks: [], created_at: t, ...(attachments.length ? { attachments } : {}) },
          { id: id('rcr'), role: 'router', text: attachments.length ? `Got it, with ${attachments.length === 1 ? 'the file' : `${attachments.length} files`}.` : 'Got it.', tasks: [], created_at: t + 1 },
        ]
        routerSaid(n).push(...said)
        // ttyld streams each line as `router_chat`; a transcript already mounted relies on it.
        for (const message of said) events.emit({ type: 'router_chat', workspace: n, message: { ...message } })
      }
      if (method === 'GET' || method === 'POST') return { workspace: n, messages: [...seeded(), ...routerSaid(n), ...demoBounds.said(n)].sort((a, b) => a.created_at - b.created_at) } as T
    }
    // A project's sessions, `?state=backlog` for its backlog.
    if (res === 'workspaces' && sub === 'routes' && method === 'GET') {
      // The project's routing history, newest first: what the demo router placed.
      const n = Number(rid)
      return [...demoRoutes.values()]
        .filter((r) => (r.route.workspace ?? 1) === n)
        .reverse()
        .map((r) => ({ route: { ...r.route }, sent: r.text, created_at: r.msg?.created_at ?? Date.now(), ...(r.msg ? { msg_id: r.msg.id } : {}) })) as T
    }
    if (res === 'workspaces' && sub === 'sessions' && method === 'GET') {
      const q = new URLSearchParams(path.split('?')[1] ?? '')
      const state = q.get('state')
      // Pages as ttyld's: newest first, up to `limit` (at most 500) that changed before `before`.
      const before = Number(q.get('before') ?? Infinity)
      const limit = Math.min(500, Number(q.get('limit') ?? 100))
      // The project view lists every mate's current session (docs/PROJECTS-PHASE-6.md, 6.3).
      if (!state) for (const c of mates.values()) if (!c.parent && !c.session && (c.workspace ?? 1) === Number(rid)) (sessionsOf(c), emitMate(c))
      return [...backlog, ...[...sessions.values()].flat()]
        .filter((s) => (s.workspace ?? 1) === Number(rid) && (!state || s.state === state) && s.updated_at < before)
        .sort((a, b) => b.updated_at - a.updated_at)
        .slice(0, limit)
        .map((s) => ({ ...s })) as T
    }
    if (res === 'workspaces') return workspaceApi(method, rid, body) as T
    if (res === 'import') return demoImport.api(method, path, body) as T
    if (res === 'github' && rid === 'issues') {
      const [, , , owner, name, num, action] = parts
      const issue = demoIssue(`${owner}/${name}`, Number(num))
      if (!issue) fail(`${owner}/${name}#${num} isn't an issue ttyl can see`)
      if (action === 'state') {
        const b = body as { state: 'open' | 'closed'; reason?: string }
        return { ...issue!, state: b.state, state_reason: b.state === 'closed' ? b.reason ?? 'completed' : null } as T
      }
      return issue as T
    }
    if (res === 'github' && rid === 'pulls') {
      // /v1/github/pulls/:owner/:repo/:n[/comment|review|merge]
      const [, , , owner, name, num, action] = parts
      const pr = demoPull(`${owner}/${name}`, Number(num))
      if (!pr) fail(`${owner}/${name}#${num} isn't a pull request ttyl can see`)
      if (action === 'merge') await new Promise((r) => setTimeout(r, 600))
      if (action === 'merge') return { ...pr!, state: 'merged' } as T
      if (action === 'comment') {
        const b = body as { body: string }
        return { ...pr!, timeline: [...pr!.timeline, { kind: 'comment', author: 'you', body: b.body, created_at: new Date().toISOString() }] } as T
      }
      return pr as T
    }
    if (res === 'github') {
      if (rid === 'clone') await new Promise((r) => setTimeout(r, 900))
      return githubApi(method, rid, body) as T
    }
    if (res === 'plugins') return pluginsApi(method, rid, body) as T
    if (res === 'custom-apps') {
      await new Promise((r) => setTimeout(r, 400))
      return customApi(method, rid, body) as T
    }
    if (res === 'artifacts') {
      if (!rid) {
        const mate = new URLSearchParams(path.split('?')[1] ?? '').get('mate')
        return [...artifacts.values()].map((a) => a.view).filter((a) => !mate || a.mate_id === mate) as T
      }
      const a = artifacts.get(rid)
      if (!a) fail('no such artifact')
      if (sub === 'comments') return (method === 'POST' ? addComment(rid, body as { version: number; line: number; body: string }) : [...(docComments.get(rid) ?? [])]) as T
      if (sub === 'edit') return ownerEdit(rid, body as { base: number; text: string }) as T
      if (sub === 'changes') {
        const q = new URLSearchParams(path.split('?')[1] ?? '')
        const from = Number(q.get('from'))
        const to = Number(q.get('to'))
        const x = a!.bodies.get(from)
        const y = a!.bodies.get(to)
        if (x == null || y == null) fail('no such artifact version')
        return { from, to, diff: unifiedDiff(x!, y!, from, to) } as T
      }
      return a!.view as T
    }
    if (res === 'prototypes') return prototypesApi(method, path, rid, sub, body) as T
    if (res === 'skills') {
      if (rid === 'preview') await new Promise((r) => setTimeout(r, 500))
      return skillsApi(method, rid, sub, body) as T
    }
    // Plan usage (docs/SPEC.md, "Usage"): `?usage=limited` starts with the 5-hour limit hit.
    if (res === 'usage' && method === 'GET') {
      const limited = new URLSearchParams(location.search).get('usage') === 'limited'
      const reset = new Date()
      reset.setHours(reset.getHours() + 2, 30, 0, 0)
      const week = Date.now() + 3 * 86_400_000
      return (
        limited
          ? {
              windows: [
                { kind: 'five_hour', status: 'limited', used: 100, resets_at: reset.getTime(), updated_at: Date.now() },
                { kind: 'seven_day', status: 'allowed', used: 46, resets_at: week, updated_at: Date.now() },
              ],
              limited_until: reset.getTime(),
            }
          : {
              windows: [
                { kind: 'five_hour', status: 'allowed', used: 72, resets_at: reset.getTime(), updated_at: Date.now() },
                { kind: 'seven_day', status: 'allowed', used: 41, resets_at: week, updated_at: Date.now() },
              ],
            }
      ) as T
    }
    if (res === 'agents' && method === 'GET') return demoAgents() as T
    if (res === 'routes' && method === 'GET' && rid === 'asking') return [...demoRoutes.values()].filter((r) => r.route.state === 'asking').map((r) => ({ ...r.route })) as T
    if (res === 'routes' && method === 'GET' && rid === 'proposed') return [...demoRoutes.values()].filter((r) => r.route.state === 'proposed').map((r) => ({ ...r.route })) as T
    if (res === 'routes' && method === 'POST') return moveRoute(rid!, sub!, body) as T
    // The demo's ttyld keeps the appearance in this browser.
    if (res === 'appearance') {
      if (method === 'PUT') localStorage.setItem('ttyl.demo.appearance', JSON.stringify(parseAppearance(body)))
      return parseAppearance(JSON.parse(localStorage.getItem('ttyl.demo.appearance') ?? 'null')) as T
    }
    if (res === 'defaults') {
      if (method === 'PUT') {
        const next = body as Defaults
        if (next.profile && !profiles.includes(next.profile)) fail(`no profile named \`${next.profile}\``)
        defaults = next
      }
      return { ...defaults } as T
    }
    if (res === 'version' && method === 'GET') return { version } as T
    if (res === 'router') {
      if (method === 'PATCH') {
        const patch = body as { pick?: RouterPick | null; ask?: boolean }
        if (patch.pick !== undefined) routerPick = patch.pick
        if (patch.ask !== undefined) routerAsk = patch.ask
      }
      return { pick: routerPick, auto: { agent: 'claude', model: 'haiku' }, answer_ms: { claude: 2510, gemini: 2400, antigravity: 7560 }, ask: routerAsk } satisfies RouterView as T
    }
    if (res === 'remote') return remoteApi(method, rid, parts[3], body) as T
    if (res === 'sessions' && rid === 'settled' && method === 'GET')
      return [...sessions.values()]
        .flat()
        .filter((s) => s.state === 'done' && s.mate_id && mates.has(s.mate_id))
        .sort((a, b) => b.updated_at - a.updated_at)
        .map((s) => ({ ...s })) as T
    if (res === 'sessions' && rid && sub === 'reassign' && method === 'POST') return reassignSession(rid, body) as T
    if (res === 'sessions' && rid && sub === 'pickup' && method === 'POST') return pickUpSession(rid, body) as T
    // The `?crew` bounce card's Pause, Resume and Give it to: the card says what was done.
    if (res === 'runs' && rid === crewBounce.run && crewOn() && method === 'POST' && (sub === 'hold' || sub === 'reassign')) {
      const b = body as { held?: boolean; mate_id?: string }
      if (sub === 'hold') crewBounce.state = b.held ? 'held' : 'resumed'
      else Object.assign(crewBounce, { state: 'reassigned', answer: mates.get(b.mate_id ?? '')?.name ?? undefined })
      return (sub === 'hold' ? { held: !!b.held, released: [] } : { ok: true }) as T
    }
    if (res === 'runs' && rid && sub === 'reassign' && method === 'POST') {
      const run = runsView().find((r) => r.id === rid) ?? fail(`no run \`${rid}\``)!
      return reassignSession(run.active?.id ?? fail(`no run \`${rid}\``)!, body) as T
    }
    if (res === 'archived' && method === 'GET') return archivedMates.filter((c) => !mates.has(c.id)) as T
    if (res === 'mates' && !rid && method === 'GET') steerS4()
    if (res === 'mates' && !rid && method === 'GET')
      return [...mates.values()].sort((a, b) => a.number - b.number) as T
    if (res === 'mates' && !rid && method === 'POST')
      return create((body as { name?: string })?.name ?? null, (body as { workspace?: number })?.workspace, (body as { model?: string })?.model) as T
    if (res === 'mates' && rid && sub === 'reopen' && method === 'POST') {
      const gone = archivedMates.find((x) => x.id === rid) ?? fail('no recently archived mate with that id')!
      archivedMates.splice(archivedMates.indexOf(gone), 1)
      return create(gone.name, undefined, '') as T
    }
    if (res === 'mates' && rid) {
      const c = mates.get(rid) ?? fail('no open mate')!
      if (sub === 'messages') {
        if (!c.session) (sessionsOf(c), emitMate(c))
        return [...(messages.get(rid) ?? [])] as T
      }
      if (sub === 'sessions' && method === 'GET') return sessionsOf(c).map((s) => ({ ...s })) as T
      if (sub === 'memory' && method === 'GET') {
        if (c.parent) fail('a helper has no memory of its own')
        return { path: `/Users/you/ttyl/memory/mates/${c.id}` } as T
      }
      if (sub === 'clear' || (sub === 'sessions' && parts[5] === 'resume')) {
        const list = sessionsOf(c)
        const from = list.find((s) => s.id === c.session)!
        // A clear can start the new session in a project the mate is invited into.
        const into = sub === 'clear' ? (body as { workspace?: number } | undefined)?.workspace : undefined
        if (into != null && !inRoster(c, into)) fail(`it isn't in workspace ${into}'s roster: invite it there first`)
        const to = sub === 'clear' ? newSession(c, 'New session', into ?? c.workspace ?? 1) : (list.find((s) => s.id === parts[4] && s.id !== c.session) ?? fail('no such session'))!
        from.outcome ??= outcomeOf(c, from.id)
        from.state = 'waiting'
        to.state = 'active'
        to.updated_at = now()
        sessions.set(c.id, [to, ...list.filter((s) => s !== to)])
        c.session = to.id
        for (const s of [from, to]) events.emit({ type: 'session', session: { ...s } })
        emitMate(c)
        return { ...to } as T
      }
      if (sub === 'helpers' && method === 'POST') {
        const b = body as { task?: string; name?: string; model?: string }
        const task = String(b?.task ?? '').trim() || fail('say what the helper should do')!
        return startHelper(rid, task, b.name, b.model) as T
      }
      if (sub === 'turns') return (turns.get(rid) ?? []).map((x) => ({ ...x, entries: [...x.entries] })) as T
      if (sub === 'subagents') {
        const list = subagents.get(rid) ?? []
        if (method === 'GET') return list.map((a) => ({ ...a, entries: [...a.entries] })) as T
        const a = list.find((x) => x.id === parts[4]) ?? fail('no such subagent')!
        if (parts[5] === 'stop') {
          if (a.status !== 'running') fail('it has already finished')
          a.status = 'stopped'
          a.ended_at = Date.now()
          const { entries: _all, ...view } = a
          events.emit({ type: 'subagent', mate_id: rid, subagent: view })
          return undefined as T
        }
        // A note goes to the mate, which passes it on.
        const text = String((body as { text?: string })?.text ?? '').trim() || fail('the note is empty')!
        const m = msg(rid, 'user', `For your subagent "${a.description}": ${text}`)
        messages.get(rid)?.push(m)
        events.emit({ type: 'message', message: m })
        if (a.status === 'running') {
          const at = Date.now()
          a.entries.push({ kind: 'text', text: `${c.name ? `#${c.number} ${c.name}` : `#${c.number}`} passed on your note: ${text}`, at })
          const { entries: _all, ...view } = a
          events.emit({ type: 'subagent', mate_id: rid, subagent: view, entries: [a.entries[a.entries.length - 1]!] })
        }
        return { group: null, deliveries: [{ mate_id: rid, msg_id: m.id }], created: [] } as T
      }
      if (sub === 'stop' || sub === 'queue') {
        // Stop, and the queue's Send now / Edit / Remove (docs/SPEC.md, "Stopping and the queue").
        const q = c.queued ?? []
        const note = (text: string) => {
          const m = msg(c.id, 'system', text)
          messages.get(c.id)?.push(m)
          events.emit({ type: 'message', message: m })
        }
        if (sub === 'stop') {
          if (c.status !== 'running' && c.status !== 'stalled') fail("it isn't working on anything")
          note('Stopped')
          const next = q.shift()
          c.queued = q
          if (next) setStatus(c, 'running', 'on your next message')
          else setStatus(c, 'waiting', null)
          return c as T
        }
        const item = q.find((x) => x.id === parts[4]) ?? fail('the mate already started on it')!
        c.queued = q.filter((x) => x !== item)
        if (parts[5] === 'steer') {
          // It joins the running turn: out of the queue, nothing stopped.
          emitMate(c)
          return c as T
        }
        if (parts[5] === 'now') {
          note('Stopped to take your next message')
          setStatus(c, 'running', 'on your next message')
          return c as T
        }
        messages.set(c.id, (messages.get(c.id) ?? []).filter((m) => m.id !== item.id))
        events.emit({ type: 'message_deleted', id: item.id, mate_id: c.id })
        emitMate(c)
        return item as T
      }
      if (sub === 'restart') {
        setStatus(c, 'running', 'starting')
        setTimeout(() => setStatus(c, 'waiting', null), 1200)
        return c as T
      }
      if (method === 'GET') return c as T
      if (sub === 'archive' && method === 'POST') {
        // Archiving a mate archives its helpers.
        for (const x of [rid, ...[...mates.values()].filter((h) => h.parent === rid).map((h) => h.id)]) {
          mates.delete(x)
          events.emit({ type: 'mate_closed', id: x })
        }
        return null as T
      }
      if (method === 'PATCH') {
        const p = body as {
          name?: string
          read?: boolean
          dismiss_suggestion?: boolean
          window?: unknown
          workspace?: number
          model?: string
          effort?: string
          permission_mode?: MateView['permission_mode']
          later?: LaterReq
          global?: boolean
          role?: string
          pinned?: boolean
        }
        if (p.global !== undefined && p.global !== !!c.global) {
          if (c.parent) fail("a helper can't be global")
          if (!p.global && c.invited?.length) fail(`it is invited into workspace ${c.invited.join(', ')}: remove it there first`)
          c.global = p.global
        }
        if (p.workspace !== undefined) {
          if (!(Number.isInteger(p.workspace) && p.workspace >= 1)) throw new Error('workspaces are numbered from 1')
          c.workspace = p.workspace
          wsSeq = Math.max(wsSeq, p.workspace)
        }
        if (p.role !== undefined) {
          if (p.role.trim().length > 200) fail('a role is up to 200 characters')
          c.role = p.role.trim() || TEAM_BLURBS[c.profile] || null
        }
        if (p.model !== undefined) c.model = p.model.trim() || null
        if (p.effort !== undefined) c.effort = p.effort.trim() || null
        if (p.permission_mode !== undefined) c.permission_mode = p.permission_mode
        // As ttyld: the owner steering by hand pins the mate, so the Captain leaves it alone.
        if (p.model !== undefined || p.effort !== undefined || p.permission_mode !== undefined) c.steer = { by: 'owner', at: Date.now(), pinned: true }
        if (p.pinned !== undefined) c.steer = { ...(c.steer ?? { by: '', at: 0 }), pinned: p.pinned }
        if (p.name !== undefined) {
          c.name = p.name ? p.name.toLowerCase() : null
          c.suggested_name = null
        }
        if (p.read) {
          c.unread = 0
          c.back = false
        }
        if (p.later === 'off') delete c.later_until
        else if (p.later === 'changes') Object.assign(c, { later_until: 0, back: false })
        else if (p.later) Object.assign(c, { later_until: p.later.until, back: false })
        if (p.dismiss_suggestion) c.suggested_name = null
        emitMate(c)
        return c as T
      }
    }
    if (res === 'messages' && method === 'POST') return send(body as SendMessage) as T
    if (res === 'messages' && sub === 'rating' && method === 'PUT') {
      const m = [...messages.values()].flat().find((x) => x.id === rid)
      if (!m) fail(`no message ${rid}`)
      if (m!.role !== 'mate') fail("only a mate's reply takes a rating")
      const rating = (body as { rating: MessageView['rating'] | null }).rating
      if (rating) m!.rating = rating
      else delete m!.rating
      events.emit({ type: 'message_rated', id: m!.id, mate_id: m!.mate_id, rating: rating ?? null })
      return { ...m! } as T
    }
    if (res === 'uploads' && method === 'POST') {
      const { name, data_b64 } = body as { name: string; data_b64: string }
      const a: Attachment = {
        name,
        path: `/Users/you/Library/Application Support/ttyl/uploads/${id('u')}/${name}`,
        kind: /\.(png|jpe?g|gif|webp)$/i.test(name) ? 'image' : 'file',
        size: Math.round((data_b64.length * 3) / 4),
      }
      uploaded.set(a.path, a)
      if (a.kind === 'image') previewData.set(a.path, data_b64)
      return a as T
    }
    if (res === 'files' && sub === 'preview' && method === 'GET') {
      const f = sentFiles.get(rid!) ?? fail('no such file')!
      const ext = f.name.split('.').pop()!.toLowerCase()
      if (!['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) fail('previews are for images only')
      return { mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, data_b64: f.data_b64 } as T
    }
    if (res === 'previews' && method === 'POST') {
      const { path } = body as { path: string }
      const data = previewData.get(path) ?? fail('previews are for attached images only')!
      const ext = path.split('.').pop()!.toLowerCase()
      return { mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, data_b64: data } as T
    }
    if (res === 'runs') {
      const teamOnly = new URLSearchParams(path.split('?')[1] ?? '').get('team') === 'true'
      const isTeam = (mid: string) => {
        const c = mates.get(mid)
        return !!c && ['pm', 'eng', 'review'].some((r) => c.name === r || c.profile === r)
      }
      const all = runsView()
      return (teamOnly ? all.filter((r) => r.merges.length || r.steps.some((h) => isTeam(h.from_id) || isTeam(h.to_id))) : all) as T
    }
    if (res === 'cleanup') {
      if (method === 'POST') await new Promise((r) => setTimeout(r, 500))
      return {
        last_run: method === 'POST' ? now() : now() - 5 * 3_600_000,
        removed: method === 'POST' ? [] : ['~/ttyl/profiles/eng/workspaces/c_7/api', '~/ttyl/profiles/eng/workspaces/c_7/web', '~/ttyl/profiles/eng/workspaces/c_9/api'],
        deleted_branches: method === 'POST' ? [] : ['~/code/acme/api: ttyl/receipts'],
        kept: [
          { mate_id: 'c_8', workspace: 1, path: '~/ttyl/profiles/eng/workspaces/c_8/web', branch: 'ttyl/csv', reason: 'uncommitted changes' },
          { mate_id: 'c_6', workspace: 1, path: '~/code/acme/api', branch: 'ttyl/spike', reason: 'unpushed commits' },
        ],
      } as T
    }
    if (res === 'merges' && !rid) return [...merges.values()] as T
    if (res === 'merges' && rid) {
      const m = merges.get(rid) ?? fail('no such merge request')!
      if (m.state !== 'open') fail(`${m.repo}#${m.number} is already ${m.state}`)
      const { action, note: why, scope } = body as { action: 'merge' | 'decline'; note?: string | null; scope?: 'all' | 'green' | 'wait' }
      const review = mates.get(m.mate_id)
      if (action === 'decline') {
        Object.assign(m, { state: 'declined', note: why ?? undefined, resolved_at: now() })
        events.emit({ type: 'merge', merge: { ...m } })
        if (review) {
          setStatus(review, 'running', 'reading your note')
          setTimeout(() => reply(review, 'Got it. Sent it back to eng with your note.'), 1200)
        }
        return { ...m } as T
      }
      const open = (m.set ?? []).filter((p) => p.state === 'open' || p.state === 'draft')
      if (open.length && !open.every((p) => p.green) && !scope) fail('only some pull requests in this set are green')
      if (open.length && scope === 'wait' && !open.every((p) => p.green)) {
        m.waiting = true
        events.emit({ type: 'merge', merge: { ...m } })
        // The red one goes green a little later, and the set merges itself.
        setTimeout(() => {
          if (merges.get(m.id) !== m) return
          for (const p of m.set ?? []) p.green = true
          events.emit({ type: 'merge', merge: { ...m } })
          setTimeout(() => {
            if (merges.get(m.id) !== m) return
            m.waiting = false
            for (const p of m.set ?? []) p.state = 'merged'
            Object.assign(m, { state: 'merged', resolved_at: now() })
            events.emit({ type: 'merge', merge: { ...m } })
            if (review) setStatus(review, 'waiting', null)
          }, 900)
        }, 4000)
        return { ...m } as T
      }
      m.state = 'merging'
      events.emit({ type: 'merge', merge: { ...m } })
      await new Promise((r) => setTimeout(r, 900))
      if (merges.get(rid) !== m) fail('no such merge request')
      if (open.length && scope === 'green') {
        for (const p of open) if (p.green) p.state = 'merged'
        const left = open.filter((p) => p.state !== 'merged').map((p) => `${p.repo}#${p.number}`)
        Object.assign(m, { state: 'open', note: `Merged ${open.filter((p) => p.state === 'merged').map((p) => `${p.repo}#${p.number}`).join(', ')}. Still open: ${left.join(', ')}.` })
        events.emit({ type: 'merge', merge: { ...m } })
        return { ...m } as T
      }
      for (const p of m.set ?? []) p.state = 'merged'
      Object.assign(m, { state: 'merged', note: 'a41c09e7', resolved_at: now() })
      events.emit({ type: 'merge', merge: { ...m } })
      if (review) setStatus(review, 'waiting', null)
      const pm = mate('pm')
      if (pm) {
        setStatus(pm, 'running', 'closing the issue')
        setTimeout(() => reply(pm, `Shipped: ${m.repo}#${m.number} is merged and the issue is closed. Nothing left over.`), 1500)
      }
      return { ...m } as T
    }
    if (res === 'factory' && rid === 'activity') return activityView(Number(new URLSearchParams(path.split('?')[1] ?? '').get('workspace')) || 1) as T
    if (res === 'approvals' && !rid) return [...approvals.values()] as T
    if (res === 'approvals' && rid) {
      const a = approvals.get(rid) ?? fail('that approval is no longer pending')!
      approvals.delete(rid)
      const behavior = (body as { behavior: 'allow' | 'deny' }).behavior
      events.emit({ type: 'approval_resolved', id: rid, mate_id: a.mate_id, behavior })
      const c = mates.get(a.mate_id)!
      setStatus(c, 'running', behavior === 'allow' ? 'pushing' : null)
      setTimeout(
        () =>
          behavior === 'allow'
            ? reply(c, 'Pushed. The PR link is waiting for you on GitHub.')
            : reply(c, 'Okay, not pushing. What should I do instead?', {
                options: ['open a draft PR', 'keep it local', 'push to a fork'],
              }),
        1400,
      )
      return null as T
    }
    if (res === 'integrations') {
      const q = new URLSearchParams(path.split('?')[1] ?? '')
      const b = (body ?? {}) as { profile?: string; client_id?: string; profiles?: string[] | null; enabled?: boolean }
      const profile = q.get('profile') ?? b.profile ?? 'default'
      if (!rid && method === 'GET') return CATALOG.map(([iid]) => integrationView(iid, profile)) as T
      if (!CATALOG.some((c) => c[0] === rid)) fail(`no integration named \`${rid}\``)
      if (sub === 'connect') {
        const v = integrationView(rid!, profile)
        if (v.needs_app) fail(`${v.name} needs an OAuth app first`)
        if (profile === '*') {
          if (b.profiles) only.set(rid!, b.profiles)
          else only.delete(rid!)
        }
        if (v.sign_in === 'github_app' && !github.signed_in) {
          // The ttyl GitHub App: a device code, then connected once GitHub says yes.
          const g = (github.pending ? { ...github } : githubApi('POST', 'login', null)) as GithubView
          conns.set(`${profile}/${rid}`, 'connecting')
          emitIntegration(rid!, profile)
          const wait = setInterval(() => {
            if (conns.get(`${profile}/${rid}`) !== 'connecting') return clearInterval(wait)
            if (!github.signed_in) return
            clearInterval(wait)
            conns.set(`${profile}/${rid}`, 'connected')
            emitIntegration(rid!, profile)
          }, 250)
          return { auth_url: g.pending!.verification_uri, user_code: g.pending!.user_code } as T
        }
        if (v.sign_in === 'none' || v.sign_in === 'github_app') {
          conns.set(`${profile}/${rid}`, 'connected')
          emitIntegration(rid!, profile)
          return { auth_url: '', done: true } as T
        }
        conns.set(`${profile}/${rid}`, 'connecting')
        emitIntegration(rid!, profile)
        setTimeout(() => {
          if (conns.get(`${profile}/${rid}`) !== 'connecting') return
          conns.set(`${profile}/${rid}`, 'connected')
          emitIntegration(rid!, profile)
        }, 2500)
        return { auth_url: `https://example.com/oauth/${rid}` } as T
      }
      if (sub === 'profiles' && method === 'PUT') {
        if (!conns.has(`*/${rid}`)) fail(`${rid} isn't connected for every profile`)
        if (b.profiles && !b.profiles.length) fail('pick at least one profile, or every profile')
        if (b.profiles) only.set(rid!, [...b.profiles].sort())
        else only.delete(rid!)
        emitIntegration(rid!, '*')
        return integrationView(rid!, '*') as T
      }
      if (sub === 'app' && method === 'PUT') {
        if (!b.client_id?.trim()) fail('the client id is empty')
        apps.add(rid === 'slack' || rid === 'github' ? rid! : rid === 'outlook' ? 'microsoft' : 'google')
        const shared = rid === 'slack' || rid === 'github' || rid === 'outlook' ? [rid!] : ['gmail', 'drive']
        for (const s of shared) emitIntegration(s, '*')
        return shared.map((s) => integrationView(s, 'default')) as T
      }
      if (!sub && method === 'PATCH') {
        const v = integrationView(rid!, profile)
        if (v.state === 'disconnected') fail(`${v.name} isn't connected`)
        const scope = v.shared || profile === '*' ? '*' : profile
        if (b.enabled === false) off.add(`${scope}/${rid}`)
        else off.delete(`${scope}/${rid}`)
        emitIntegration(rid!, scope)
        return integrationView(rid!, profile) as T
      }
      if (method === 'DELETE') {
        off.delete(`${profile}/${rid}`)
        conns.delete(`${profile}/${rid}`)
        emitIntegration(rid!, profile)
        return integrationView(rid!, profile) as T
      }
    }
    if (res === 'profiles' && method === 'GET') return profileViews() as T
    if (res === 'profiles' && method === 'POST') {
      const { name } = body as { name: string; from?: string }
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) fail('profile names are 1 to 32 characters: a letter, then letters, digits or dashes')
      if (profiles.includes(name)) fail(`a profile named \`${name}\` exists`)
      profiles.push(name)
      return profileViews().find((p) => p.name === name) as T
    }
    if (res === 'profiles' && sub === 'key') {
      if (!profiles.includes(rid!)) fail(`no profile named \`${rid}\``)
      if (method === 'PUT') {
        const key = (body as { key?: string }).key?.trim() ?? ''
        if (!key || /\s/.test(key)) fail('paste the key on its own, like sk-ant-…')
        savedKeys.add(rid!)
      } else savedKeys.delete(rid!)
      return profileViews().find((p) => p.name === rid) as T
    }
    if (res === 'profiles' && method === 'PATCH') {
      if (!profiles.includes(rid!)) fail(`no profile named \`${rid}\``)
      const { mode } = body as { mode?: ProfileMode }
      if (mode) modes.set(rid!, mode)
      return profileViews().find((p) => p.name === rid) as T
    }
    if (res === 'profiles' && method === 'DELETE') {
      const p = profileViews().find((x) => x.name === rid) ?? fail('no such profile')!
      if (p.open + p.routines) fail(`\`${rid}\` is in use`)
      profiles.splice(profiles.indexOf(rid!), 1)
      savedKeys.delete(rid!)
      return null as T
    }
    if (res === 'routines') {
      if (!rid && method === 'GET') return [...routines.values()] as T
      if (!rid && method === 'POST') {
        const b = body as Partial<RoutineView>
        if (!b.mate || !/^[a-z][a-z0-9-]{0,15}$/.test(b.mate)) fail('names start with a letter: letters, digits or dashes, up to 16')
        if (!b.workspace) fail('missing field `workspace`')
        const r: RoutineView = {
          id: id('r'),
          mate: b.mate!,
          profile: b.profile ?? 'default',
          workspace: b.workspace!,
          schedule: b.schedule!,
          prompt: b.prompt!,
          enabled: true,
          created_at: now(),
          next_run_at: now() + 9 * 3_600_000,
          last_run_at: null,
          last_result: null,
          ...(b.title?.trim() ? { title: b.title.trim() } : {}),
        }
        routines.set(r.id, r)
        events.emit({ type: 'routine', routine: { ...r } })
        return r as T
      }
      const r = routines.get(rid!) ?? fail('no such routine')!
      if (sub === 'run') {
        const target = [...mates.values()].find((c) => c.name === r.mate && (c.workspace ?? 1) === r.workspace) ?? create(r.mate, r.workspace)
        const m = msg(target.id, 'user', r.prompt, 0, { routine: r.id })
        messages.get(target.id)!.push(m)
        events.emit({ type: 'message', message: m })
        setStatus(target, 'running', 'reading the inbox')
        setTimeout(() => reply(target, '3 emails need you: the lease renewal, Ana re: launch date, and a failed card payment. The rest can wait.'), 1600)
        Object.assign(r, { last_run_at: now(), last_result: 'sent' })
        events.emit({ type: 'routine', routine: { ...r } })
        return r as T
      }
      if (method === 'PATCH') {
        Object.assign(r, body)
        if (!r.title?.trim()) delete r.title
        r.next_run_at = r.enabled ? now() + 9 * 3_600_000 : null
        events.emit({ type: 'routine', routine: { ...r } })
        return r as T
      }
      if (method === 'DELETE') {
        routines.delete(rid!)
        events.emit({ type: 'routine_deleted', id: rid! })
        return null as T
      }
    }
    throw new Error(`demo: ${method} ${path} not handled`)
  }

  // Voice, simulated: a hold "hears" the next canned phrase; open mic hears
  // a short scripted scene, addressed and not.
  const voice = new Bus<VoiceEvent>()
  // Push to talk, so the bar's hotkey and each panel's mic hear a phrase in the browser.
  let voiceMode: VoiceMode = 'push_to_talk'
  let held: ReturnType<typeof setInterval> | null = null
  let heardAt = 0
  let scene: ReturnType<typeof setTimeout>[] = []
  const phrases = ['research what changed in whisper.cpp this month', 'code run the linter too', 'remind me to call the bank']
  let phrase = 0
  const levels = (ms: number) => {
    const t = setInterval(() => voice.emit({ kind: 'level', level: 0.02 + Math.random() * 0.12 }), 60)
    setTimeout(() => clearInterval(t), ms)
    return t
  }
  const setVoice = (mode: VoiceMode) => {
    scene.forEach(clearTimeout)
    scene = []
    voiceMode = mode
    voice.emit({ kind: 'state', mode, live: mode === 'open_mic' })
    if (mode !== 'open_mic') return
    const script: [number, string][] = [
      [2500, 'did anyone feed the cat'],
      [6000, 'hey research, find the whisper large v3 turbo benchmarks'],
      [10000, 'and compare them with base'],
    ]
    for (const [at, text] of script) {
      scene.push(setTimeout(() => levels(1200), at - 1300))
      scene.push(setTimeout(() => voice.emit({ kind: 'final', text, mode: 'open_mic' }), at))
    }
  }

  // Voice output, through the browser's own speech synthesis when it has one.
  const speechBus = new Bus<SpeechEvent>()
  let speechPrefs: SpeechPrefs = settingsSeeded() ? { ...DEFAULT_SPEECH, mode: 'in_call', rate: 180 } : { ...DEFAULT_SPEECH }
  let alertPrefs: AlertPrefs = settingsSeeded() ? { ...DEFAULT_ALERTS, notes: false } : { ...DEFAULT_ALERTS }
  let openAtLogin = settingsSeeded()
  let menuBar = true
  let autoUpdate = true
  const synth = typeof speechSynthesis === 'undefined' ? null : speechSynthesis
  const say = (mateId: string | null, text: string, voice: string | null) => {
    if (!synth) return
    synth.cancel()
    const u = new SpeechSynthesisUtterance(text.replace(/```[\s\S]*?```/g, ' The code is in the box. ').replace(/[*_`#>]/g, ''))
    const v = synth.getVoices().find((x) => x.name === voice)
    if (v) u.voice = v
    u.rate = speechPrefs.rate / 195
    u.onend = () => speechBus.emit({ kind: 'idle' })
    speechBus.emit({ kind: 'speaking', mate_id: mateId })
    synth.speak(u)
  }

  return {
    demo: true,
    api,
    onEvent: (cb) => events.on(cb),
    onConnection: (cb) => {
      setTimeout(() => cb(true), 0)
      return () => {}
    },
    setTarget: (t) => targets.emit(t),
    onTarget: (cb) => targets.on(cb),
    onShow: () => () => {},
    openSettings: async () => false,
    onSettings: () => () => {},
    toMain: () => {},
    onForward: () => () => {},
    windowShows: (ids) => void (shown = new Set(ids)),
    openFile: async () => {},
    artifactBytes: async (aid, version) => {
      const body = artifacts.get(aid)?.bodies.get(version) ?? protoBoard.page(aid, version)
      if (body == null) throw new Error('no such artifact version')
      return new TextEncoder().encode(body)
    },
    // A booted iPhone, whose screen the side panel draws itself (components/Simulator.tsx).
    simulatorState: async () => ({ udid: 'DEMO-0000', name: 'iPhone 17 Pro' }),
    simulatorFrame: async () => new Uint8Array(),
    simulatorAct: async () => {},
    // The demo has no Finder or save sheet; copy is the one that does something.
    artifactFile: async (aid, version, _name, action) => {
      if (action === 'copy') await navigator.clipboard?.writeText(artifacts.get(aid)?.bodies.get(version) ?? '').catch(() => {})
      return true
    },
    // No scheme in a browser: the frame stays empty, but a page of the Prototypes board, which needs none, shows.
    artifactFrameUrl: async (aid, version) => {
      const page = protoBoard.page(aid, version)
      return page == null ? `ttyl-artifact://${aid}/${version}` : `data:text/html;charset=utf-8,${encodeURIComponent(page)}`
    },
    openTerminal: async () => {},
    openMateFolder: async () => {},
    revealTreeFile: async () => {},
    fileDiagram: async (source) => `<!doctype html><pre>${source.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</pre>`,
    openMemory: async () => {},
    onFocusChange: () => () => {},
    windowControl: async () => {},
    onFileDrop: () => () => {},
    onSnapshot: () => () => {},
    // Never called: the demo gets no path drops.
    uploadPath: async (path) => fromPath(path),
    openUrl: async (url) => {
      // The demo has no browser sign-in; the connect call simulates one.
      if (!url.startsWith('https://example.com/')) window.open(url, '_blank', 'noopener')
    },
    appVersion: async () => version,
    updateCheck: async () => ({ state: 'current', version }),
    updateInstall: async () => {},
    updateBanner: async () => null,
    updateRestart: async () => {},
    onUpdateBanner: () => () => {},
    updateAuto: async () => ({ on: autoUpdate, signed: true }),
    updateSetAuto: async (on) => {
      autoUpdate = on
    },
    resetReady: async () => ({ ready: true }),
    resetMac: async (typed) => {
      if (typed.trim().toLowerCase() !== 'reset') throw new Error('type reset to confirm')
      try {
        localStorage.clear()
      } catch {
        // No storage: the reload alone starts over.
      }
      location.reload()
    },
    copyText: async (text) => {
      await navigator.clipboard?.writeText(text).catch(() => {})
    },
    pasteText: async () => (await navigator.clipboard?.readText().catch(() => '')) ?? '',
    // The demo has no Finder: a picked folder is always the same project.
    pickFolder: async () => '~/code/ttyl',
    // Files come from the bar's <input type=file> here; a folder is pretend.
    pickFiles: async (folders) => (folders ? ['/Users/you/code/ttyl'] : null),
    pickFile: async () => '~/code/acme/acme.code-workspace',
    inspectFolder: async (dir) => {
      const known = /\/(ttyl|app|clippy)$/.test(dir.replace(/\/+$/, ''))
      return { exists: dir.startsWith('~/') || dir.startsWith('/'), git: known, env_files: known ? ['.env', '.env.local', '.env.example'] : [] }
    },
    readEnvFile: async (_dir, name) =>
      name === '.env.local'
        ? 'API_BASE=http://localhost:3000\nDEBUG=1\n'
        : '# ttyl demo\nDATABASE_URL=postgres://localhost/ttyl\nAPI_BASE=https://api.ttyl.sh\nSTRIPE_SECRET_KEY="sk_test_123"\nnode_env=development\n',
    voiceSetMode: async (mode) => setVoice(mode),
    voicePtt: async (down) => {
      if (voiceMode === 'open_mic') return
      if (down && !held) {
        heardAt = now()
        voice.emit({ kind: 'state', mode: voiceMode, live: true })
        held = levels(60_000)
        const text = phrases[phrase++ % phrases.length]!
        const words = text.split(' ')
        let shown = 0
        const partials = setInterval(() => {
          if (!held) return clearInterval(partials)
          shown = Math.min(words.length, shown + 2)
          voice.emit({ kind: 'partial', text: words.slice(0, shown).join(' ') })
        }, 350)
      } else if (!down && held) {
        clearInterval(held)
        held = null
        voice.emit({ kind: 'state', mode: voiceMode, live: false })
        if (now() - heardAt < 300) return
        const text = phrases[(phrase - 1) % phrases.length]!
        setTimeout(() => voice.emit({ kind: 'final', text, mode: 'push_to_talk' }), 250)
      }
    },
    voiceState: async () => ({ mode: voiceMode, live: voiceMode === 'open_mic' || !!held }),
    voiceSetMates: async () => {},
    voiceWords: async () => voiceWords,
    voiceSetWords: async (words) => {
      voiceWords = [...new Set(words.map((w) => w.trim()).filter(Boolean))]
      return voiceWords
    },
    onVoice: (cb) => voice.on(cb),
    speechPrefs: async () => speechPrefs,
    speechSetPrefs: async (p) => {
      speechPrefs = p
      speechBus.emit({ kind: 'prefs', prefs: p })
    },
    speechVoices: async () =>
      speechPrefs.provider === 'system'
        ? (synth?.getVoices() ?? []).filter((v) => v.lang.startsWith('en')).map((v) => ({ id: v.name, name: v.name }))
        : speechPrefs.provider === 'openai'
          ? ['nova', 'onyx', 'coral', 'echo', 'sage'].map((v) => ({ id: v, name: v }))
          : [],
    speechAssigned: async () => [...mates.values()].map((c) => [c.id, null] as [string, string | null]),
    speechRead: async (cid, text, speak) => say(cid, speak ?? text, null),
    speechPreview: async (v, text) => say(null, text, v),
    speechStop: async () => {
      synth?.cancel()
      speechBus.emit({ kind: 'idle' })
    },
    speechSetCall: async () => {},
    speechKeys: async () => ({ openai: false, elevenlabs: false }),
    speechSetKey: async () => {
      throw new Error('demo: keys are only kept in the app')
    },
    onSpeech: (cb) => speechBus.on(cb),
    alertPrefs: async () => alertPrefs,
    alertSetPrefs: async (p) => {
      alertPrefs = p
    },
    alertTest: async () => {},
    setLanguage: async () => {},
    openAtLogin: async () => openAtLogin,
    menuBar: async () => menuBar,
    setMenuBar: async (on) => {
      menuBar = on
    },
    setOpenAtLogin: async (on) => {
      openAtLogin = on
    },
    termAttach: (tid, onData) => demoTerms.attach(tid, onData),
    termWrite: (tid, data) => demoTerms.write(tid, data),
    browserAttach: (ws, onMsg) => demoBrowser.attach(ws, onMsg),
    browserSend: (ws, msg) => demoBrowser.send(ws, msg),
    // No native webviews in a browser: the Browser surface says the pages open in the app.
    pages: null,
    ...demoSetup(voice),
  }
}

function demoAgent(id: string, installed: CheckState, signed_in: CheckState, method?: string): AgentCheck {
  const info = DEMO_AGENTS.find((a) => a.id === id)!
  return {
    id,
    label: id === 'claude' ? 'Claude Code' : info.label,
    maker: info.maker,
    installed,
    signed_in,
    method,
    detail: signed_in === 'unknown' && installed === 'ok' ? 'No provider signed in yet. OpenCode can also use keys from your shell.' : undefined,
    install: id === 'claude' ? 'curl -fsSL https://claude.ai/install.sh | bash' : `brew install ${id}`,
    login: `${id} login`,
  }
}

/**
 * A first run in the browser: the service, the speech model and
 * sign-in start missing, and each fix lands a moment later.
 */
function demoSetup(voice: Bus<VoiceEvent>): Pick<
  Shell,
  | 'setupStatus'
  | 'tailscaleStatus'
  | 'setupRun'
  | 'permissionStatus'
  | 'requestPermission'
  | 'openPermissionSettings'
  | 'setupNeeded'
  | 'setupFinish'
> {
  const status: SetupStatus = {
    tools: [
      { id: 'claude', state: 'ok', path: '~/.local/bin/claude', version: '2.1.330 (Claude Code)' },
    ],
    agent: { id: 'ttyld', state: 'missing', detail: 'Not set to start at login yet.' },
    daemon: false,
    model: { id: 'model', state: 'missing', detail: 'About 140 MB, downloaded once. Voice works without the internet after that.' },
    auth: { state: 'ok', method: 'claude.ai' },
    agents: [
      demoAgent('claude', 'ok', 'ok', 'claude.ai'),
      demoAgent('codex', 'ok', 'missing'),
      demoAgent('opencode', 'ok', 'unknown'),
      demoAgent('gemini', 'missing', 'missing'),
      demoAgent('cursor', 'missing', 'missing'),
      demoAgent('copilot', 'missing', 'missing'),
      demoAgent('goose', 'missing', 'missing'),
      demoAgent('qwen', 'missing', 'missing'),
      demoAgent('kimi', 'missing', 'missing'),
    ],
    get tailscale() {
      return demoTailscale.check
    },
    set tailscale(v: TailscaleCheck) {
      demoTailscale.check = v
    },
  }
  const perms = new Map<string, PermissionState>([
    ['notifications', 'unknown'],
    ['terminal', 'unknown'],
    ['microphone', 'not_determined'],
    ['input-monitoring', 'not_determined'],
    ['screen-recording', 'not_determined'],
  ])
  const later = (ms: number, f: () => void) => new Promise<void>((r) => setTimeout(() => (f(), r()), ms))
  return {
    setupStatus: async () => structuredClone(status),
    tailscaleStatus: async () => structuredClone(status.tailscale),
    setupRun: async (action) => {
      if (action.startsWith('install:')) {
        const id = action.slice('install:'.length)
        setTimeout(() => {
          const t = status.tools.find((x) => x.id === id)
          if (t) Object.assign(t, { state: 'ok', version: id === 'tmux' ? 'tmux 3.5a' : '1.0', install: undefined })
        }, 2500)
      } else if (action === 'agent') {
        await later(700, () => {
          status.agent = { id: 'ttyld', state: 'ok', path: '/Applications/ttyl.app/Contents/MacOS/ttyld' }
          status.daemon = true
        })
      } else if (action === 'model') {
        for (let i = 1; i <= 10; i++) await later(250, () => voice.emit({ kind: 'model', progress: i / 10 }))
        status.model = { id: 'model', state: 'ok', path: '~/Library/Application Support/ttyl/models/ggml-base.en.bin' }
      } else if (action === 'sign-in') {
        setTimeout(() => (status.auth = { state: 'ok', method: 'claude.ai' }), 3000)
      } else if (action.startsWith('install-agent:') || action.startsWith('login:')) {
        const [kind, id] = action.split(':')
        setTimeout(() => {
          const a = status.agents.find((x) => x.id === id)
          if (!a) return
          if (kind === 'login') a.signed_in = 'ok'
          else Object.assign(a, { installed: 'ok', signed_in: id === 'goose' || id === 'kimi' ? 'unknown' : 'missing' })
        }, 2500)
      } else if (action === 'tailscale:install') {
        setTimeout(() => (status.tailscale = { state: 'problem', installed: true, backend: 'NeedsLogin', detail: 'Sign in to Tailscale to put this Mac on your tailnet.' }), 2500)
      } else if (action === 'tailscale:open') {
        setTimeout(
          () => (status.tailscale = { state: 'ok', installed: true, backend: 'Running', dns_name: 'studio.tail4e2a.ts.net', login: 'you@example.com' }),
          2000,
        )
      }
    },
    permissionStatus: async (id) => perms.get(id) ?? 'unknown',
    requestPermission: async (id) => {
      const next: PermissionState = id === 'input-monitoring' ? 'denied' : id === 'notifications' ? 'unknown' : 'granted'
      perms.set(id, next)
      return next
    },
    openPermissionSettings: async () => {},
    // `?sheet=setup` shows Setup in the demo instead.
    setupNeeded: async () => false,
    setupFinish: async () => {},
  }
}
