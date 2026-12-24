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
`POST .../crew/map/drift`.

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

A mate that splits its task up passes `keep: true` with each `handoff`, so its
own task stays with it, and then waits on the task ids. A permission prompt
isn't a wait: it stops the turn midway, so its mate stays busy.

Queued work follows the map: when a stage changes role, its queued tasks move
to the new role, and those of a stage the map no longer has go to the first
stage. A role nobody fills gets its "Start one?" card at once.

`ttyl crew decide <task> cancel` drops a task no mate has started, and only
that one; a paused run is forgotten with its last task. A task that needs it
asks the owner, as after a failure.

## The `crew` tool

Read-only, and available to every mate; in a workspace without a coding team it answers that there is no crew map. Otherwise it returns the map and, per stage, its mates with busy or idle and
the run they are on.

## The router chat

One chat per workspace with the router, the crew's foreman (#574). Only a
workspace with Crew on has one. `GET /v1/workspaces/{n}/router/chat` returns
the latest 50 lines, oldest first; `POST` the same path with `{"text": …}`
says something and returns the chat once the router has answered.

The router has no mate, no folder and no tools, so it never edits code and
never wakes a sleeping mate. Each message is one quick call on the router's
agent and model (the owner's pick in Settings, else the fastest installed),
with the crew map, the latest 20 tasks and the last lines of the chat. It
answers `{"reply": …, "tasks": [{"task": …}]}`:

- an ask for work becomes up to three tasks, each a new run in the map's
  first stage, queued as from "Router" and taken by a free mate of that role
  like any handoff;
- "where is X" is answered from the listed tasks, naming the task and its
  state; a question that needs the code read becomes a task;
- a call that fails or runs past `TTYL_ROUTER_CHAT_DEADLINE_MS` (45 s) is
  said in the chat, and queues nothing.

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
