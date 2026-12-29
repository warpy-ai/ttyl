# Crew map

One map per workspace names the stages of the pipeline, the role that works
each stage, and where work goes next. The default map is today's pm, eng,
review flow. A coding-team workspace sends it to its mates even before anyone writes a map; the flow it describes is the one they already follow.

Design background (feed, router chat, sessions) and the decisions made while
building live in [CREW-PLAN.md](CREW-PLAN.md). This file describes what has shipped.

## Switching it on

Crew is off in every workspace until the owner turns it on: `crew` in
`PUT /v1/workspaces/{n}` (`{"crew": true}`), readable as `crew` on the
workspace. Off, a coding team's mates get the fixed pm, eng and review text
they always had, whatever map file exists, and the `crew` tool answers that
there is no crew. On, the workspace's map drives that context and the tool.
The flag is read each time a context is built, so it applies to new sessions
and to a running mate's next context without restarting ttyld. Later Crew
features (stage queues, leases, the owner feed) check the same flag so each
ships dark. A workspace without a coding team has no crew, flag or not.

## Baseline

`ttyl crew baseline [--workspace N] [--days D] [--json]` prints how the
team flow went before the flag was switched on, and with it on, side by
side with the change. ttyld stores when the flag went on and off. Before
the first switch-on, the last `D` days (30 by default) are the baseline.

Everything comes from data ttyld already keeps:

- handoffs and runs, and handoffs per run (`handoffs`);
- handoff to the receiver's first reply, median and p90, and handoffs never
  answered (`messages`);
- how long a handoff waited before it reached the receiver's session, median
  and p90: the work waiting while the mate was busy, asleep or stopped
  (`messages.delivered_at`);
- per day: session errors, stall restarts, restarts and stall nudges
  (`audit_log`; nudges are only logged from #603 on);
- runs that reached a merge card, cards merged, and the time from a run's
  first handoff to its card and to its merge (`merges`).

"Idle with work waiting" is the delivery wait above: ttyld keeps no history
of a mate's derived status, so a mate's idle time is not measured directly.

## Looking inside

`ttyl crew debug [--workspace N] [--tail K] [--json]` (owner's shell, also
`GET /v1/crew/debug`) prints each stage with its mates (busy or idle, and the
run), the queues in the order they drain (rework, then needs, then new, then
age, with the mate a bounced run waits for), the latest claims and the last
`K` events of the log (20 by default). Leases, epochs and blocked tasks join
it when claims carry them (#561).

Inside a mate, `ttyl crew` with no subcommand does what the `crew` tool does
(the map and who works each stage), for when the MCP server is down. The
other `crew` subcommands are the owner's and stay blocked in a mate.

## The owner feed

`ttyl feed <mate> [--run R] [--held N] [--why] [--json]` (owner's shell, also
`GET /v1/crew/feed?mate&run&held`) prints what the Crew Feed (#667) made of
events for that mate: the urgent ones (reached it as a message), the digest
(rides with its next turn) and what was held, with the code each held item
got — `filtered` (the free filter dropped it: not the mate's run, stage or
files), `low` (scored under the digest's threshold), `folded` (several CI or
pull-request updates on the same one became a single line) or `slots` (the
digest was already full). `--held` caps how many held items are listed (up
to 200; 0 for counts only), `--run` keeps one run's events, and `--why` adds
each item's one-line reason. Like `ttyl crew`, it is the owner's and stays
blocked inside a mate; a mate reads its own feed with the `feed` tool.

## Where it lives

`<ttyld data dir>/crew/<workspace>.yml`. Edit it as a file, or in the app:
the Crew tab's Map view shows the map as written and edits it as a form or
as the raw file. Each draft is checked as it changes, and an invalid one is
not saved; Reset to default deletes the file. The app uses
`GET`/`PUT`/`DELETE /v1/workspaces/{n}/crew/map` and
`POST /v1/workspaces/{n}/crew/map/check` (check without saving). A save or
reset reaches the workspace's live mates in their context right away. A
form save rewrites the file without its comments. A coding-team workspace sends the map to each mate in its
context, with the stages the mate's role serves.

If the file is missing, the default map applies. If it is unreadable or
invalid, the default map applies too, and the error is logged and kept with
the loaded map for the `crew` tool, the mate's context and the Map view to
show. A broken map never blocks a run.

## Map mode, pinned lines and scans

A scan drafts a map from the workspace's mates, repos, CLAUDE.md and
AGENTS.md (`Core::scan_crew_map`). What happens to the draft is the
workspace's **map mode** (`GET`/`PUT /v1/workspaces/{n}/crew/map/settings`):

- **propose** (the default) posts a card in the router chat: Accept, Edit or
  Not now (`POST /v1/workspaces/{n}/router/map/{id}`).
- **auto** saves a valid draft and posts one line with an undo
  (`POST .../crew/map/undo`).
- **manual** never scans on its own.

An invalid draft is never applied, in any mode: it becomes a card that names
the problem.

Lines the owner edits by hand are **pinned**: a scan keeps them and says how
many on its card. A save in the editor pins the lines it changed (against the
file in use, or against the proposal for Edit); applying a draft pins
nothing. `PUT .../settings {"unpin": ["triage.out"]}` lets a line go. A
deleted line or a removed stage is not pinned, so a scan may bring it back.
On first sight, a hand-written map has every line that differs from the
default pinned and is not scanned over.

A scan runs when crew is on and the workspace still has the default map
(the first time, which is also the one-off backfill), when a mate is added,
removed or renamed or a repo is added or removed (after the change has
settled for 10 s), and on a Rescan: `POST .../crew/map/rescan`, or "map this
workspace again" to the router. `POST .../crew/map/scan` returns the draft
without doing anything; `POST .../crew/map/apply` saves it (or a given text).
A role left with no mate keeps its waiting runs in the queue; the card says
so.

Once a week the router also checks the map against the crew log and tasks
(#786) and posts at most one card, state `map_drift`, with what it found:
handoffs sent straight to a mate outside any stage, a stage nothing entered
for 3 weeks, a stage 3 or more runs came back to more than once, or one with 3 or
more ready or claimed tasks over a day old. It only proposes; it never edits the map. It
skips a workspace in `manual` mode. Ask for it any time with
`POST .../crew/map/drift`. When the Captain itself looked at the workspace in
that week (below), it had the same findings and could act on them, so the
card is not posted.

The app shows all of this in Settings, Workspaces, Crew map: an Auto / Propose /
Manual picker, a source line ("From scan, 15 Dec 2026 · 2 pinned lines" or
"Default, provisional"), Rescan and Edit map, and a … menu with Raw file, Undo
the last automatic change and Reset to default. Each stage shows the mates who
fill its role and the scan's reason; a pin marks a pinned line, and a click on
it lets the line go. A waiting proposal shows as a diff card with Accept,
Edit and Not now; Edit opens the editor on the proposal without answering
the card (Cancel keeps it) and its save passes `base_card`.
`GET .../crew/map/settings` also returns `proposal: {card, text}` (the open
card and the map it holds, however far the router chat has moved on) and
`can_undo`.

An import into a project with no mate (the call for its team) also drafts a
map: the scanner reads the repos as if the proposed mates were open, with the
built-in `pm` and `review` standing in when the call proposed no planner or
reviewer. With crew on and the map mode not Manual, it posts one map
proposal card beside the mate offers, and the import's `team` progress says
`map: true`. The owner takes the mates with or without it. Accepting the map
before the mates it names are on the project is refused (409) with the names
to accept first. A scan with too little signal posts no card; the `team_map`
audit line says why.

## Syntax

```yaml
stages:
  triage:
    role: pm
    in: an issue, a message or a routine
    out: a spec, or an answer
    to:
      - stage: implement
        when: the spec is ready
        guard: the spec names the files
      - stage: end
        when: the answer is the whole deliverable
  implement:
    role: eng
    split:
      subagent: quick read-only lookups
      helper: long work the owner may watch
      mate: work that needs another mate's memory
    to:
      - stage: review
        when: PR open and tests pass
```

- `stages`: ordered; the first stage is where new work enters.
- `role`: required. Must be a built-in role or the name or profile of a mate
  in the workspace.
- `in`, `out`: prose, optional.
- `to`: ordered edges. **The first edge whose `when` holds wins.** `stage:`
  is another stage or `end`. `when` is optional prose. `guard` is an extra
  condition on the edge: see "Guards" below.
- `split`: when to use a `subagent`, a `helper` or another `mate`.
- `stuck_after`: top level, `30m`, `1h`, `4h` or `off` (default `1h`). A claim
  held longer posts one amber note in the router chat ("… in review for 2h 05m
  · limit 1h", with the holder and when it was last active).
- `bounces` on an edge: how many times a run may come back to the stage it
  points at before the router posts the same kind of note. No limit by default.
- `gates`: reserved. It parses, but Crew 1 does not enforce it; ttyld logs
  "gates not enforced in Crew 1" so nobody thinks it protects them.

Only this subset of YAML is read: maps, `- key: value` lists and plain text,
two-space indentation, `#` comment lines, no tabs.

## Validation

A map is rejected, with the line number where there is one, for: no stages,
a duplicate stage, a stage named `end`, a missing `role` or `to`, an unknown
role, an edge to an unknown stage, a stage unreachable from the first, or a
stage that can never reach `end`.

## Guards

A `guard:` is checked by ttyld before a run enters the next stage. A handoff
whose guard fails is refused with the reason, so the sender fixes it and
hands off again; each refusal is logged as `guard_failed` (see
`ttyl crew debug`). It is a comma-separated list, and every check must hold:

| Check | Holds when |
| --- | --- |
| `pr_open` | the branch has an open pull request that is not a draft |
| `ci_green` | every check of that pull request passed (a pending one fails) |
| `needs_done` | every other task of the run completed |
| `cmd: <command>` | the command exits 0 in the sender's folder (30 s limit); it takes the rest of the line |

The pull-request checks ask `gh` in the sender's folder and in each git folder
just below it. Any other text stays prose for the reader and is not enforced,
so existing maps keep working. Guards only run in a workspace with Crew on.

For handoffs to `review`, the `app`, `ttyld`, `ios`, `channel`, and `site`
lanes require GitHub CI in addition to their map guards. Other review edges can
opt in with `ci_green`. Put the GitHub PR links in the handoff so ttyld can check
each PR's head and the required status checks on its base branch. The handoff
stays attached to the implementation claim while checks run or GitHub cannot
verify them. The destination task is queued once, with the verified heads in its
context, after every required check passes. A repository with no configured
required checks needs a branch rule before ttyld can release the handoff.

## Limits are not guards

The handoff limits (12 handoffs a run, 30 an hour per mate, merges only by
card) are separate from the map and still apply. In code they are "limits";
`guard:` only means a condition on a map edge.

## The `next` tool

A mate that is free calls `next` to pull work instead of waiting for a
handoff: it claims the oldest, highest-priority task waiting in a stage its
role serves (same order and offers as the queue's own drain: rework first, a
bounced run waits for the mate that held it). The task arrives as the mate's
next message once its turn ends. `next` is refused while the mate still holds
a stage (hand off, `complete` or `wait` first) and with a stale claim epoch;
with nothing waiting it says so.

## Waiting

A claimed task that can't go on until something else happens waits: it keeps
its claim, epoch and session, never lapses, and leaves its mate free to take
other work. What it can wait on:

| Waits on | Starts when | Ends when |
| --- | --- | --- |
| the owner | the mate reports `blocked`, or replies with options | the owner answers, on the card in the router chat or in the mate's box |
| a merge | the mate calls `request_merge` | the card is merged or declined |
| required CI | a review handoff is held for it | the handoff goes on, or a check fails |
| other tasks | the mate calls `wait` with `needs` | they all ended, or after a day (or `minutes`) |
| a time | the mate calls `wait` with `minutes` | it comes |

A task that waits on the owner always has a card in the router chat, also when
its mate only reported `blocked` and never replied. When a wait ends, the mate
hears of it in the task's own session, which it goes back to once its running
turn ends. If the mate is gone, the task goes back to the front of its stage
queue with the answer in its context. A mate that reports `blocked` after its
claim lapsed gets the task back while it is still queued.

A review handoff held for required CI closes its task by itself: `complete`
leaves the task open and says so while CI can still pass. When CI failed or
the pull request isn't ready, `complete` is refused with the reason; the mate
fixes it, or ends the task as `blocked` or `failed`, which calls the review
off. With the pull request merged or closed the task closes as usual.

A mate that splits its task up passes `keep: true` with each `handoff`, so its
own task stays with it, and then waits on the task ids. A permission prompt
isn't a wait: it stops the turn midway, so its mate stays busy.

Queued work follows the map: when a stage changes role, its queued tasks move
to the new role, and those of a stage the map no longer has go to the first
stage. A role nobody fills gets its "Start one?" card at once.

`ttyl crew decide <task> cancel` drops a task no mate has started, and only
that one; a paused run is forgotten with its last task. A task that needs it
asks the owner, as after a failure.

## Several tasks per mate

A mate works on one task at a time. **Tasks per mate** (Settings › Workspaces ›
Crew map on the Mac, the project's screen on the iPhone; `mate_tasks` in
`PUT /v1/workspaces/{n}`, 1, the default, to 3) lets a busy one take more, each
in a worker of its own beside it (`core/second.rs`). A phone may change only
that number (`PUT /v1/workspaces/{n}/mate-tasks`). A task only starts one when
no mate of its role is free: first the free mates, then a second worker that is free, then a new
one beside the mate the run was with before, or the one with the fewest.

A second worker is the same mate on another task:

- it works its mate's stages, and holds claims, hands on and closes tasks
  itself. Its name is the mate's with a letter (`eng-b`), it is in `/v1/mates`
  with the mate as `parent` and `second_worker` set, and it asks for its own
  approvals. It runs on the mate's profile, model, effort and mode;
- it has a session, a folder and worktrees of its own. Without worktrees it
  works in the workspace's folders, as every mate there does. Two tasks that
  change the same files can still conflict when they merge;
- it reads and writes the mate's memory, its sessions are in the mate's
  journal, and what it spends and weighs counts in the mate's budget and memory
  cap;
- what one of them handed on or let lapse isn't offered to the other.

It counts as a running session. With no room for one more on this machine, or
the mate past a memory cap or budget, nothing starts and the task stays queued.

It closes 10 minutes after it has nothing left: no open task (one that waits
counts), message, approval or merge card. That way a review that comes back
finds it; later the mate itself takes it, with the memory of both. Once the
setting is back to 1, or the mate's model, effort or mode changed, it takes no
more work and closes when it is done. One the owner wrote to stays open.
Closing the mate closes it too. As when any mate is closed with a task open,
that task ends with it and isn't queued again.

## The `crew` tool

Read-only, and available to every mate; in a workspace without a coding team it answers that there is no crew map. Otherwise it returns the map and, per stage, its mates with busy or idle and
the run they are on.

## The router chat

One chat per workspace with the router, the crew's foreman (#574). Only a
workspace with Crew on has one. `GET /v1/workspaces/{n}/router/chat` returns
the latest 50 lines, oldest first; `POST` the same path with `{"text": …}`
says something and returns the chat once the router has answered.

The router is the **Captain**, an agent (`core/captain.rs`). Its objective is
to get the tasks worked on, without asking the owner. Its chat has no tools
and no folder; code it writes in a coding turn of its own (`code`, below). It
works in rounds on the owner's pick
of agent and model in Settings, else the fastest installed: it reads the crew,
answers with one JSON object of words and actions, ttyld runs the actions, and
it is asked again with what came of them, up to four calls. The same actions
are available on Claude, Codex and ACP agents.

What it reads (`core/captain_sense.rs`): the crew map and its pinned lines,
the latest 20 tasks, its own latest coding turns with their results, and the
last lines of the chat; per stage what is queued,
since when, in hand and by whom; which mates are free and for how long; what
each stage finished, timed out or got back in 14 days; the latest sessions and
their outcome; and earlier map changes with what the owner made of them.

What it can do:

- `tasks`: up to three, each a new run queued as from "Router". Clear work
  goes straight to the stage it names, or to the free mate it names; the rest
  enters the first stage. A stage behind a guard can't be named.
- `look`: search earlier sessions and the mates' memory, or read a run or a
  stage.
- `give`: hand queued work to a free mate, whatever stages it works. The mate
  is told to do the whole task as far as it can. Not a run or stage the owner
  holds, not a stage behind a guard, and not back to the mate that sent it.
  Where a mate may have several tasks, a busy one takes it in a second worker.
- `move`: put queued work in another stage, never around a guard and never
  work a mate has in hand.
- `map`: add, change or remove stages. Below.
- `start` and `close`: add a mate, or close an idle one. Below.
- `code`: make one self-contained change itself, in its own worktrees
  (`core/captain_coding.rs`), on whatever agent it runs. It is offered only
  with a repository in the workspace, a model within the bounds and no coding
  turn of its own running. If the coding turn fails before its message is
  saved, the work is queued for the crew. Once saved, the message stays with
  the Captain through delivery retries. The owner can say who should do it.
- `consult`: ask mates. It weighs what they answer, says whose answer it went
  with and names what stays open.
- `bounds`, `route` and `refs`, as before.

A call that fails or runs past `TTYL_ROUTER_CHAT_DEADLINE_MS` (45 s) is said
in the chat, and queues nothing.

### The Captain shapes the map

A `map` action names the stages to set or remove and why; what it leaves out
stays. The workspace's map mode is its mandate: **auto** applies it with the
usual line and undo, **propose** and **manual** post it as a map card. ttyld
checks each change whatever the model says:

- the map must parse, with roles there are;
- a stage with work in hand isn't removed; queued work of a removed stage goes
  to the first stage;
- when the owner's message asks for something a pinned line or a guard stands
  against, it is a card in every mode.

For a map change the owner didn't ask for, ttyld holds it to more: one a day,
none over an open proposal, pinned lines and guards stay, no stage for a mate
that isn't there, never the same map the owner undid or turned down, and none
at all in **manual**.

### The Captain starts and closes mates

When the owner asks for that very mate, it starts one for any role (on the
model they name, if its agent is installed and the crew's bounds allow it) and
closes any mate of the workspace with nothing in hand: no open task, unanswered
message, running command, or question or merge that waits for the owner. Its
answer marks those with `asked`. With no room on this Mac for one more session,
the mate waits for another to finish, and the Captain says so.

What it comes up with itself, in an answer to the owner too, goes only as far
as the work needs (`core/captain_crew.rs`):

- it **starts** a mate for a role of the map when no mate is free for a task
  there: at once in an answer to the owner, else after the task waited 5
  minutes (2 when nobody fills the role). One mate per waiting task, only with
  room on this Mac for one more session, and at most 3 of its own open at a
  time. It runs on the profile and model of the role's other mates;
- it **closes** a mate that had nothing to do for 3 days, or for 2 hours when
  the Captain started it by itself. Never the lead, a global or pinned mate,
  the last mate of a stage, one a routine writes to, or one in a terminal;
- in map mode **manual** it does neither.

Each is a `steer` line in the chat, field `open`, with a button that takes it
back (`POST .../router/steer/{id}/undo`) for a day. A mate it closed stays in
the archive for 30 days like any other, with its sessions, and its worktree is
kept while it has uncommitted changes. When the owner closes a mate it
started, it starts no other of that role by itself for a day; a mate the owner
brings back is pinned, so the Captain leaves it alone. `captain_crew` keeps
each start and close.

### It looks by itself

- **Work waits.** A task queued for 2 minutes whose stage's mates can't take
  it, while any other mate is free, calls the Captain, in every map mode. It
  gives the work out and tells the owner after. What it leaves beside a free
  mate goes back to it once, and again each time the wait doubles.
- **Nobody is free.** Work that only another mate would get going calls it, to
  start one.
- **A mate rests.** At most once an hour, outside **manual**: a mate it may
  close.
- **The map may be wrong.** At most once an hour, outside **manual**: three
  timeouts in a stage in a day, or a finding of the weekly check. The same
  trouble doesn't call it twice while it lasts.

It starts no new tasks then. The "no free mate… Start lead-2?" card is posted
only when no mate is free and the Captain may not start one, or when it
couldn't run (its agent didn't answer) for 5 minutes. It closes when nothing
waits in its stage.

When a mate or repo is added or removed and the map in use is one the Captain
shaped, it is called in to look again instead of a scan drawing the map
afresh. `captain_changes` keeps every change with its reason and its card.

It can't give a mate another role, or drop a task: it says so to the owner.

In the app it is the Crew tab's first view, Chat (#578): the owner's line
shows at once while the router thinks, and the tasks an answer queued show
under it with their stage and run.

### The lead it stands in for

With Crew on, the router chat does the lead's job: it takes the owner's asks
and hands them out (#578). So a lead whose role works no stage of the crew
map (a mate called `lead` beside pm, eng and review) is retired there:

- ttyld names it in `WorkspaceView.retired_lead`, and the router no longer
  places messages with it, nor falls back to it;
- the app leaves it out of the workspace's roster, its Mod keys and the lead
  badge, and nobody leads there.
- with it as the only mate, the router has nobody to place with, so a
  message there goes as in a workspace with no mate: a new mate is proposed.
- a map edit or reset tells the app at once (a `Workspace` event).

Nothing is stored or deleted: it is worked out from the flag, the map and
the lead each time. Turning Crew off brings the lead back as it was, and so
does editing the map so its role works a stage, or picking a lead that
works one. The mate itself stays open, with its sessions and memory; the
palette and a name typed in the bar still reach it. Workspaces with Crew off
keep their lead.

Not built yet: the owner feed (#575), `recall`/`consult` answers (#576) and
retry/continue/cancel in the chat (#577).

## Scores

A finished run is graded once it has been quiet for a minute. The judge reads
the run's tasks with what was handed on, and its pull requests from GitHub
(text, checks, reviews and the diff, cut to size; three at most). A criterion
none of that shows is left ungraded: the score leaves it out and the chat line
names it. A run with nothing to grade gets no score.
