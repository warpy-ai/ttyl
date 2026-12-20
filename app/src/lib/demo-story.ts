// The scripted story for the launch recording (#928), behind `?crew&team&story`:
// one goal into the router, the crew map lights up, three lanes work in
// parallel, one asks the owner a question, and the run comes back scored with
// a merge card. Every name, repo and path is invented, and nothing in it
// reads the machine, so it plays the same on a fresh clone.
//
// It owns the crew side of the demo daemon: the board and event log the Crew
// tab polls, the run's score, and the router chat lines. The daemon asks it
// for those, and gives it the two things only it can do: say who a mate is,
// and open a merge card.

import type { CrewBoard, CrewEvent, CrewLease, CrewScore, RunRubricScore } from './crew.ts'
import type { CrewMapFile } from './crewMap.ts'
import type { RouterChatLine } from './routerChat.ts'
import type { MergeView } from './types.ts'

/** The lane that asks, and the pull request that comes back. */
const ASKER = 'r_81'
const PR = 58

type Lane = { run: string; tag: string; mate: string; task: string; step: string }
const LANES: Lane[] = [
  { run: 'r_81', tag: 'LIN-81', mate: 'eng', task: 'Rate limit /share', step: 'editing share.rs' },
  { run: 'r_82', tag: 'LIN-82', mate: 'eng-2', task: 'Document the /share limit', step: 'editing docs/share.md' },
  { run: 'r_83', tag: 'LIN-83', mate: 'eng-3', task: 'Tests for the limiter', step: 'running share tests' },
]

export type StoryHooks = {
  workspace: number
  now(): number
  /** The id of the demo mate with this name. */
  mateId(name: string): string | undefined
  /** The pull request's repo, `owner/name`. */
  repo: string
  emit(ev: { type: 'router_chat'; workspace: number; message: RouterChatLine }): void
  /** Open the merge card the owner sees, for `run`. */
  askMerge(number: number, run: string, summary: string, title: string): void
  /** Take the merge card for `run` away: a new goal starts over. */
  dropMerge(run: string): void
  /** Wait `ms`, as a timer the story can cancel when a new goal starts. */
  later(fn: () => void, ms: number): ReturnType<typeof setTimeout>
}

export type DemoStory = ReturnType<typeof createDemoStory>

export function createDemoStory(h: StoryHooks) {
  let seq = 0
  let n = 0
  let events: CrewEvent[] = []
  let lines: RouterChatLine[] = []
  let leases: CrewLease[] = []
  let queue: CrewBoard['queue'] = []
  let busy = new Map<string, string | null>()
  let scored: RunRubricScore | null = null
  let scores: CrewScore[] = []
  let timers: ReturnType<typeof setTimeout>[] = []
  let asked: RouterChatLine | null = null
  let released: (() => void) | null = null
  let choice = 'Per user'
  let carded = false

  const id = (m: string) => h.mateId(m) ?? m
  const ref = `${h.repo}#${PR}`

  const log = (kind: string, mate: string | null, run: string | null, detail: string) => {
    events.push({ seq: ++seq, at: h.now(), kind, mate_id: mate ? id(mate) : null, run, detail })
  }
  const say = (line: Omit<RouterChatLine, 'id' | 'created_at' | 'tasks'> & { id?: string }): RouterChatLine => {
    const l: RouterChatLine = { tasks: [], created_at: h.now(), ...line, id: line.id ?? `story${++n}` }
    lines.push(l)
    h.emit({ type: 'router_chat', workspace: h.workspace, message: { ...l } })
    return l
  }
  const change = (l: RouterChatLine, patch: Partial<RouterChatLine>) => {
    Object.assign(l, patch)
    h.emit({ type: 'router_chat', workspace: h.workspace, message: { ...l } })
  }
  const at = (ms: number, fn: () => void) => timers.push(h.later(fn, ms))
  // A fresh claim, as ttyld takes it: epoch 1, a 5-minute lease.
  const lease = (stage: string, run: string, run_tag: string, mate: string, task: string): CrewLease => ({ stage, run, run_tag, mate_id: id(mate), epoch: 1, task, claimed_at: h.now(), lease_until: h.now() + 5 * 60_000 })
  const start = (l: Lane) => {
    busy.set(l.mate, l.run)
    leases.push(lease('implement', l.run, l.tag, l.mate, l.task))
    queue = queue.filter((q) => q.run !== l.run)
  }
  const stop = (mate: string, run: string, stage = 'implement') => {
    busy.set(mate, null)
    leases = leases.filter((x) => !(x.run === run && x.stage === stage))
  }

  // `seq` is never reset: the Crew tab polls with a cursor, and a log that
  // restarted at 1 would sit behind it and hide every lane of the new run.
  function reset() {
    if (carded) h.dropMerge(ASKER)
    carded = false
    choice = 'Per user'
    for (const t of timers) clearTimeout(t)
    timers = []
    events = []
    lines = []
    leases = []
    queue = []
    busy = new Map()
    scored = null
    scores = []
    asked = null
    released = null
  }

  /** The owner says a goal: the story plays from here. Returns the lines to show now. */
  function goal(text: string): RouterChatLine[] {
    reset()
    say({ role: 'owner', text })
    const tasks = new Map<string, RouterChatLine>()
    at(700, () => {
      say({ role: 'router', text: 'Splitting that into three lanes: the limiter, its docs, and its tests.' })
      for (const l of LANES) {
        queue.push({ stage: 'implement', role: 'eng', kind: 'new', run: l.run, run_tag: l.tag, from: 'router', task: l.task, enqueued_at: h.now() })
        log('handoff', null, l.run, `router to stage implement, queued: ${l.task}`)
        tasks.set(l.run, say({ role: 'router', text: l.task, kind: 'task', run: l.run, run_tag: l.tag, state: 'ready', since: h.now() }))
      }
    })
    LANES.forEach((l, i) => {
      at(2200 + i * 900, () => {
        start(l)
        log('claim', l.mate, l.run, `took stage implement, epoch 1`)
        log('status', l.mate, l.run, `Working: ${l.step}`)
        change(tasks.get(l.run)!, { state: 'running', mate_id: id(l.mate), since: h.now() })
      })
    })
    // The docs and test lanes finish on their own.
    for (const [i, ms] of [[1, 19_000], [2, 25_000]] as const) {
      const l = LANES[i]!
      at(ms, () => {
        log('status', l.mate, l.run, `Done: ${l.task}`)
        log('claim_done', l.mate, l.run, 'implement done')
        stop(l.mate, l.run)
        change(tasks.get(l.run)!, { state: 'done', since: h.now() })
        say({ role: 'router', text: `${l.task} is done.`, kind: 'status', run: l.run, run_tag: l.tag, state: 'done' })
      })
    }
    // The limiter lane needs a decision, and waits for the owner.
    at(14_000, () => {
      const a = LANES[0]!
      log('ask', a.mate, a.run, 'asks: limit per IP or per user?')
      log('status', a.mate, a.run, 'Blocked: waiting for your answer')
      asked = say({
        role: 'router',
        text: 'Should /share limit per IP or per user?',
        kind: 'ask',
        id: `story-ask-${++n}`,
        from_label: LANES[0]!.mate,
        mate_id: id(a.mate),
        options: ['Per IP', 'Per user'],
        state: 'open',
        run: a.run,
        run_tag: a.tag,
      })
      released = () => finish(tasks.get(a.run)!)
    })
    return [...lines]
  }

  /** The owner answers the ask: the limiter lane goes on, opens its PR, and review scores it. */
  function answer(text: string, askId?: string): RouterChatLine | null {
    // An answer addressed to an earlier goal's ask must not release this one.
    if (!asked || asked.state === 'answered' || (askId !== undefined && askId !== asked.id)) return null
    choice = text === 'Per IP' ? 'Per IP' : 'Per user'
    log('reply', 'eng', ASKER, `owner: ${text}`)
    log('status', 'eng', ASKER, `Working: ${choice === 'Per IP' ? 'keying the limit by IP' : 'keying the limit by user'}`)
    change(asked, { state: 'answered', answer: text })
    const go = released
    released = null
    go?.()
    return asked
  }

  function finish(task: RouterChatLine) {
    const a = LANES[0]!
    const by = choice === 'Per IP' ? 'IP' : 'user'
    at(3500, () => {
      log('pr', a.mate, a.run, `${ref} opened`)
      log('ci', a.mate, a.run, `${ref} running`)
    })
    at(6500, () => {
      log('ci', a.mate, a.run, `${ref} passing`)
      log('handoff', a.mate, a.run, `to stage review, queued: Review ${ref}`)
      stop(a.mate, a.run)
      queue.push({ stage: 'review', role: 'review', kind: 'new', run: a.run, run_tag: a.tag, from: 'eng', task: `Review ${ref}`, enqueued_at: h.now() })
    })
    at(8000, () => {
      queue = queue.filter((q) => q.stage !== 'review')
      busy.set('review', a.run)
      leases.push(lease('review', a.run, a.tag, 'review', `Review ${ref}`))
      log('claim', 'review', a.run, 'took stage review, epoch 1')
      log('status', 'review', a.run, 'Working: reading the diff')
    })
    at(12_000, () => {
      const at0 = h.now()
      const crit = (cid: string, label: string, hint: string, score: number) => ({ id: cid, label, hint, score })
      scored = {
        workspace: h.workspace,
        run: a.run,
        scored_at: at0,
        sampling: 'every',
        run_score: {
          rubric: 'eng-pr',
          score: 0.86,
          passing: 0.7,
          pass: true,
          criteria: [
            crit('scope', 'Matches the ask', 'The change does what the goal said and no more', 0.9),
            crit('tests', 'Tests cover the change', 'New behaviour has a test that fails without it', 0.85),
            crit('ci', 'CI is green', 'Every required check passed', 1),
            crit('diff', 'Small, readable diff', 'A reviewer can follow it in one sitting', 0.7),
          ],
        },
        stages: [
          { stage: 'implement', rubric: 'implement', score: 0.84, passing: 0.7, pass: true, criteria: [crit('plan', 'Followed the owner’s answer', `Limits per ${by}, as answered`, 0.9), crit('tests', 'Ran its tests', '9 passed', 0.78)] },
          { stage: 'review', rubric: 'review', score: 0.9, passing: 0.7, pass: true, criteria: [crit('read', 'Read the whole diff', 'Every file opened', 0.9), crit('notes', 'Findings are specific', 'Two nits, both with a line', 0.9)] },
        ],
      }
      scores = [{ subject: a.run, scorer: 'evals', mate_id: id('review'), score: 4, reason: 'Matches the ask, tests cover the limiter, CI green', at: at0 }]
      log('status', 'review', a.run, 'Done: approved')
      log('claim_done', 'review', a.run, 'review done')
      stop('review', a.run, 'review')
      log('status', 'review', a.run, `Done: Review ${ref}`)
      change(task, { state: 'done', since: at0 })
      say({ role: 'router', text: `Rate limit /share is ready to merge: scored 0.86, passing is 0.70.`, kind: 'status', run: a.run, run_tag: a.tag, state: 'scored' })
      carded = true
      h.askMerge(PR, a.run, `Limits /share to 30 requests a minute per ${by} and sends Retry-After. Docs and tests ride the same branch. CI green.`, 'Rate limit /share')
    })
  }

  /** The merge the owner clicked: the log and the chat say so. */
  function merged(m: MergeView) {
    if (!carded || m.run !== ASKER || m.state !== 'merged') return
    log('merge', 'review', ASKER, `merged ${ref}`)
    say({ role: 'router', text: `Merged ${ref}. Rate limit /share is live.`, kind: 'status', run: ASKER, run_tag: 'LIN-81', state: 'done' })
  }

  const board = (): CrewBoard => ({
    crew: true,
    stages: [
      { stage: 'implement', role: 'eng', queued: queue.filter((q) => q.stage === 'implement').length, mates: ['eng', 'eng-2', 'eng-3'].map((m) => ({ mate_id: id(m), label: m, busy: !!busy.get(m), run: busy.get(m) ?? null })), to: [{ stage: 'review' }] },
      { stage: 'review', role: 'review', queued: queue.filter((q) => q.stage === 'review').length, mates: [{ mate_id: id('review'), label: 'review', busy: !!busy.get('review'), run: busy.get('review') ?? null }], to: [{ stage: 'end', when: 'approved' }, { stage: 'implement', when: 'changes requested', bounces: 2 }] },
    ],
    queue: queue.map((q) => ({ ...q })),
    leases: leases.map((x) => ({ ...x })),
    max_running: 9,
    warnings: [],
  })

  /** The map file the settings tab shows: the board's stages, as ttyld would parse them. */
  const map = (workspace: number): CrewMapFile => ({
    workspace,
    text: 'stages:\n  - stage: implement\n    role: eng\n    to: review\n  - stage: review\n    role: review\n    to:\n      - stage: end\n        when: approved\n      - stage: implement\n        when: changes requested\n        bounces: 2\n',
    stored: true,
    stages: [
      { stage: 'implement', role: 'eng', in: null, out: null, to: [{ stage: 'review' }], split: { subagent: null, helper: null, mate: null } },
      { stage: 'review', role: 'review', in: null, out: null, to: [{ stage: 'end', when: 'approved' }, { stage: 'implement', when: 'changes requested', bounces: 2 }], split: { subagent: null, helper: null, mate: null } },
    ],
    error: null,
    warnings: [],
    roles: ['eng', 'review', 'pm'],
  })

  return {
    goal,
    answer,
    merged,
    map,
    board,
    chat: (workspace: number = h.workspace) => (workspace === h.workspace ? [...lines] : []),
    /** `GET /v1/crew/debug`: the board and the newest `tail` events. */
    debug: (tail: number) => ({ ...board(), events: events.slice(-tail), last_seq: seq }),
    /** `GET /v1/crew/events`: what came after `after`. */
    page: (after: number, limit: number) => {
      const rest = events.filter((e) => e.seq > after)
      const page = rest.slice(0, limit)
      return { events: page, cursor: page.length ? page[page.length - 1]!.seq : after, more: rest.length > page.length }
    },
    /** The run's score, or null for a run this story never played. */
    score: (run: string) => (scored && scored.run === run ? scored : null),
    scores: (workspace: number) => (workspace === h.workspace ? scores : []),
    /** Whether `GET .../workspaces/{n}/...` is the workspace the story plays in. */
    owns: (workspace: number) => workspace === h.workspace,
    reset,
  }
}
