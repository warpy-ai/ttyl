<!-- The crew plan: the source for the crew epics #552-#593. First written 2026-12-10, updated 2026-12-14 with what was built and every decision that changed it. The user-facing reference for what has shipped is docs/crew.md; the UI frames are in the design brief (PR #644, docs/designs/ on branch docs/crew-router-brief). -->
# Crew: mates hand work to stages, not names

Before the crew, each mate knew the pipeline only from the prose in its own role prompt. Nothing shared told every mate the stages, who owns each one, when work moves on, or who is free right now. So work couldn't wait for "whoever is free at review", a mate couldn't pull the next task, and the choice between a subagent, a helper and another mate was one vague sentence.

The crew fixes that with one map per workspace, stage queues that free mates pull from, a feed that tells each mate what matters to its work, and a router chat where the owner talks to the whole workspace.

[Where it stands](#where-it-stands-2026-12-14) [Before the crew](#before-the-crew) [The crew map](#the-crew-map) [For You feed](#each-mate-gets-a-for-you-feed-not-a-broadcast) [Router chat](#the-router-gets-its-own-chat-and-runs-the-crew) [Parallel sessions](#sessions-are-the-backend-one-mate-several-lanes) [Open Factory Spec](#warps-open-factory-spec-vs-our-crew-map) [Review answers](#review-answers-what-changed-in-the-plan) [Changes since the plan](#changes-since-the-plan) [Build plan](#build-plan)

## Where it stands (2026-12-14)

| Phase | Epic | State |
| --- | --- | --- |
| 1. Map and `crew` tool | #553 | Done |
| 2. Event log, queues and claims | #558 | Done; #722 (ACP touches) left |
| 3. For You feed | #567 | Engine and view done; #569, #571, #572, #699 left |
| 4. Router chat | #573 | Chat, stuck note and proposal done; #575-#577, #659/#660 buttons, #663, #717, #719 and #720 left |
| 5. Map view in the app | #579 | Done (all sub-issues closed) |
| 6. Sessions as the backend | #582 | Engine done as second workers, off by default |
| 7. Crew and feed visualization | #587 | Done |
| 8. Scorers | #590 | Score store (#646), rubrics (#591) and run scoring (#592) done |
| 9. Factory mode | #593 | Closed, not planned |
| Adaptive map (new) | #706 | Backlog, after #582 |

Crew ships dark: it is off in every workspace until the owner turns it on, and every crew feature checks the same flag.

## Before the crew

This is how handoffs worked on main at 06d65b8 (December 10), from `core/factory.rs`, `channel/src/tools.ts` and the pm, eng and review profiles. It is still how a workspace behaves with Crew off.

- Every arrow was a push to a named mate. The chain of handoffs is one run; each mate keeps a session per run.
- A mate's role prompt named the other two roles and its next step ("hand off to review"). The three prompts were separate copies, so a fourth mate was invisible to them.
- The handoff tool listed `pm, eng, review` as examples. A wrong name returned the workspace's mates, the only roster a mate ever saw. The router, which places the owner's un-addressed messages, had a full roster; mates didn't.
- `read_box`, `consult` and `recall` let a mate look at another's messages, ask it something, or search everyone's memory. `start_helper` gave up to 4 child mates.
- After a handoff the sender went idle until someone pushed it. One worker per mate, so a handoff to a busy mate queued behind its turn.

| What you want | Before | Now |
| --- | --- | --- |
| Every mate sees the stages and who owns them | Prose in three role prompts | The map in every mate's context, and the `crew` tool |
| A mate checks if the next step needs another mate | Its prompt's fixed next step | Ordered edges with `when` and enforced `guard` |
| Hand to a stage, not a person | Name or number only | `handoff(to: "review")` queues for any free mate of the role |
| Pick up another task while waiting | Idle until pushed | `next` pulls the oldest, highest-priority task |
| Work on another session in parallel | One worker per mate | Not yet: phase 6 |
| Choose subagent, helper or another mate | One vague sentence | The stage's `split` rules |
| See runs moving through stages | Only for pm, eng and review | The Crew tab: graph, lanes, stream, run detail |

## The crew map

One map per workspace: stages, the role that works each one, what goes in and out, where work goes next and when, and when to split work off. Handoffs go to a stage. Each stage has a queue, and any free mate with that role pulls from it. The router is the crew's foreman: it puts new work into the first stage and watches the rest.

### The map as a file

It lives at `<ttyld data dir>/crew/<workspace>.yml`, in ttyl's own prose-first format (a small YAML subset). This is the default map, which matches the pm, eng and review flow:

```yaml
stages:
  triage:
    role: pm
    in: an issue, a message or a routine
    out: a spec, or an answer
    to:
      - stage: implement
        when: the spec is ready
      - stage: end
        when: the answer is the whole deliverable
  implement:
    role: eng
    in: a spec
    out: a pull request with passing tests
    split:
      subagent: quick read-only lookups
      helper: long work the owner may watch
    to:
      - stage: review
        when: PR open and tests pass
  review:
    role: review
    in: a pull request
    out: an approval and a merge card, or changes asked for
    to:
      - stage: implement
        when: changes are needed
      - stage: end
        when: approved and the merge card is asked
```

What a map can say, beyond the stages:

- **Edges:** read top to bottom; the first whose `when` holds wins. `when` is prose for the mate.
- **`guard`:** deterministic checks ttyld runs before a run enters the next stage: `pr_open`, `ci_green`, `needs_done`, or `cmd: <command>` (exits 0 in the sender's folder, 30 s). A failed guard refuses the handoff with the reason. Guards apply on every way into a stage: a handoff by stage, by a mate's name or number, and the fallback to a role's own mate (#655). A queued task already passed them, so `next` and the drain don't check again. Other guard text stays prose.
- **`split`:** when to use a `subagent`, a `helper`, or another `mate` (work that needs that mate's memory).
- **`stuck_after`** (top level): `30m`, `1h`, `4h` or `off`, default `1h`. A claim held longer posts one amber note in the router chat (#659).
- **`bounces`** (on an edge): how many times a run may come back to the stage it points at before the router posts the same note (#659).
- **`gates`:** reserved. It parses, but isn't enforced; ttyld logs that. Merge stays by card.

A broken or unreadable map never blocks a run: the default applies, and the error is shown in the `crew` tool, the mate's context and the Map view. Every key above parses (`stuck_after` and `bounces` since #659); any other key still makes the map invalid, so the default applies.

### The map fits the project, and changes with it

Decided 2026-12-14 (#706). A fixed pm, eng and review map is only the starting point:

- **From the import.** When the owner imports sessions from a project, ttyl already proposes mates for it. It will also draft a map from what that work actually was (UI, backend, iOS, docs, releases, how often review and CI show up), shown as a proposal next to the mate cards. Nothing applies until the owner accepts.
- **When the scope shifts.** The router watches the crew log for drift: a new kind of work with no stage, a stage idle for weeks, a role that keeps bouncing or is always the bottleneck, a new repo in the workspace. It proposes a map change as a diff card (accept, edit, not now), at most about once a week unless asked.
- **The owner's edits win.** Lines the owner edited by hand are pinned; a proposal never undoes them, and nothing applies without a yes.

This comes after the sessions backend (#582), which gives it the data to draft from.

### What a mate gets

- **Context:** with Crew on, a coding team's mates join with the map and the stages their role serves, instead of the fixed team text. A map save reaches live mates right away.
- **`crew` tool:** the map plus, per stage, its mates (busy or idle, and their run).
- **Handoff to a stage:** `handoff(to: "review")` goes to the stage's queue, or straight to a free mate. Names still work, and go through the same guards.
- **`next` tool:** a free mate pulls the oldest, highest-priority task from a stage its role serves. Refused while it still holds a stage; it hands off or calls `complete` first.
- **`complete` tool:** ends the mate's claim on a stage without handing off. An answer alone leaves the stage with the mate: the message that brings the work says so, and a mate that stops with it open is asked once, 20 seconds later, to close it. After 10 idle minutes the work goes back to the queue.
- **Limits stay:** 12 handoffs a run, 30 an hour, merges only by card. In code these are "limits"; `guard` only means a condition on an edge.

### Switching it on, and the owner's tools

- Off by default per workspace (`{"crew": true}` on `PUT /v1/workspaces/{n}`). Off, mates get the fixed team text whatever map exists. The Crew tab shows in every workspace so Crew off is visible (C10).
- `ttyl crew baseline` compares the team flow before and after the switch from data ttyld already keeps: handoffs per run, reply times, delivery waits, errors and merges.
- `ttyl crew debug` (also `GET /v1/crew/debug`) prints stages, queues in drain order, claims with leases and epochs, and the event log tail. Inside a mate, a bare `ttyl crew` does what the `crew` tool does.
- The map is edited in the Crew tab's Map view, as a form or as the raw file, checked as you type (`/v1/workspaces/{n}/crew/map` and `.../check`).

## Each mate gets a "For You" feed, not a broadcast

With dozens of mates, sending every message and status change to everyone bloats each mate's context, breaks prompt caching and gets ignored. With pull only, mates miss the bigger picture. So every change goes into one event log, ttyld scores it for each mate, and each mate gets a short ranked feed of what matters to its work.

### How v1 works (#673)

- **No model call.** The plan had a fast-model score; v1 is a deterministic local scorer in `core/crew_feed.rs`. A free filter drops most events first. What's left is scored on signals: the mate's own run, a mention, references, the stage, a file clash, and words from the task. The weights are constants, to tune with real traffic. Whether a model score (#569) is needed at all is decided after real use.
- **Urgent (0.9 and up)** arrives as the mate's next message at the turn boundary.
- **Digest (0.6 and up, 5 slots)** is appended to the next message, one line per item.
- **A handoff is never urgent.** Whoever it is for gets it as a message of its own. To the others it is at most a digest line, and the feed tells them not to start a task they only read about there: as an urgent message, one task was sometimes done by two mates.
- **Held items** carry a code: `filtered`, `low`, `folded` (ten CI updates on one PR become one line) or `slots` (past the digest's 5). The `feed` tool with `why` shows them, so nothing vanishes silently.
- The mate's own CI events are skipped, because the PR watcher already wakes it. Stale urgent items fall to the digest.
- ttyld has no per-lane feed yet: a run filter stands in until phase 6.

### Why it keeps context and cache healthy

- The crew map and role prompt sit in the stable, cached part of the prompt. The feed only ever appends at a turn boundary, so the cache survives.
- The digest has a hard budget, so context grows by lines, not by other mates' transcripts.

### Still to do

- `ttyl feed <mate> --why` on the CLI (#571); the `feed` tool and `GET /v1/crew/feed` already exist.
- The huddle skills read the feed first, and `read_box` only for an item's details (#572).
- Feed view gaps: a lane filter, a mate chip on each item, translated reason lines (#699).

## The router gets its own chat and runs the crew

Before the crew, the router was one quick call that placed a message and disappeared, and a "lead" mate did the rest. Now each workspace with Crew on has a router chat: the owner talks to it like a coordinator, it puts work into the crew map, and it only speaks up when something needs the owner. The mates stay noisy in their own boxes; the router chat stays quiet.

### How it works (#574, #649)

- One quick call per message, on the router's agent and model (the owner's pick in Settings, else the fastest installed). It gets the crew map, the latest 20 tasks and the last lines of the chat.
- It has no mate, no folder and no tools, so it never edits code and never wakes a sleeping mate.
- An ask for work becomes up to 3 tasks, each a new run in the map's first stage, queued as from "Router". "Where is X" is answered from the listed tasks. A question that needs code read becomes a task.
- A failed call, or one past 45 s, is said in the chat and queues nothing.
- It answers through the mates (#576): the prompt lists them and what a keyword search of their memory and sessions finds, each hit under its mate. When that doesn't settle it, the router names a mate and a question in `consult` (up to 2); the mate's agent answers from its own memory with no tools, the mate gets a line in its box and stays asleep, and the router replies once more, saying whose answer it is. 20 an hour for the router.
- Lines are typed: text, task, handoff, status, answer. Rows update in place as a run moves, and the router never posts progress.

### It replaces the lead only where Crew is on (#578)

Decided 2026-12-13: with Crew on, a lead whose role works no stage of the map is retired there. The router no longer places messages with it, and the app leaves it out of the roster and the lead badge. Nothing is stored or deleted. Turning Crew off, or a map where the lead's role works a stage, brings it back. The mate itself stays open with its sessions and memory.

### What reaches the owner there

- Asks a mate can't answer, merge cards and new-mate proposals.
- One line when a run finishes, with the PR or the answer.
- Both cover every crew run of the workspace, not only those the router started (#575): an ask from a mate holding any claim is relayed, and a run that ended without a router row gets its finish line once, if it ended within the day and wasn't handed straight to a mate.
- A run stuck in a stage past `stuck_after`, or bouncing past an edge's `bounces` (#659).
- A stage with work waiting and every mate of its role busy: "review has no free mate: 2 waiting, the oldest for 5 min. Start review-2?" First after 5 minutes, then only when the wait doubles (#660).
- Nothing about progress: that stays in the mates' boxes.

### In the app

Decisions from the design brief (#644) and the Quiet frames:

- **Closed by default.** The router panel opens only when the owner asks (Mod+0), and the open state is saved per workspace (#688).
- **Chat with:** a workspace chats with its mates or with the router (`chat_with`), and a new workspace can be Router only (#679).
- The panel shows delegation rows and finish notes (#677), amber stuck and no-free-mate cards with Peek (#716), and merge asks as the merge card (#721).
- Still to build: Nudge and Release on the stuck card (#659), Start / Send to another mate / Not now on the proposal card (#660), the relayed ask (#717), the blocked fanout card (#719), and the header's stage, duration and limit (#720).

### Still to do in ttyld

- Blocked fanout decisions: retry the slice, continue without it, or cancel the run (#577).
- A run handed straight to a mate by name never reaches done in the chat (#675).

## Sessions are the backend: one mate, several lanes

A mate is an identity: role, memory, profile and agent. A session is one piece of work: a claimed task, its conversation, its checkout and, while it runs, its own worker. The crew map routes tasks to roles, a free mate claims them, and each claim opens or resumes a session.

A mate works on several tasks at once through second workers ([crew.md](crew.md), "Several tasks per mate"), off by default. The first try at this, a worker per session inside one mate (`core/lanes.rs`), was never used and is gone: a second worker is a mate row under its mate, as a helper is, so it has its own session, checkout, approvals and place in the apps already.

### How the pieces line up

- **Claims belong to sessions, not mates.** Phase 2 stores the session on every claim.
- **Event cursors are per session** (#704), so a mate that clears doesn't re-read the whole log. Cursors idle for 30 days are dropped so they don't pin retention (#711).
- **Feed scores per session.** Each lane's digest will be filtered to its own run and files.
- **Memory is the mate's, conversation is the session's.**
- **Clash warnings** come from session touches (#714): two lanes or two mates editing the same files get flagged before they collide.

### Sessions plan gaps, placed in the phases

| Gap | Phase | State |
| --- | --- | --- |
| 1 Session touches table | 2 | Done (#714); ACP edit paths, subagent branches and the 200-character clip left (#722) |
| 2 Query API, tool, MCP | 2 | The `crew` and `feed` tools read the log; touches not yet read |
| 3 Worker per session | 6 | Done as second workers |
| 4 Checkout per running session (slots) | 6 | Done: each second worker has its own worktrees |
| 5 Limits and clash warnings | 3, 6 | Limit done (`mate_tasks`); two workers of one mate on the same files still only show as a clash |
| 6 App lanes | 7 | Lanes view built (#633); the setting has no switch in the apps yet |
| 7 Parallel wrap-up | 6 | A second worker files its outcome with no wrap-up turn |
| 8 Knowledge graph edges | after 7 | Not filed |

## Warp's Open Factory Spec vs our crew map

The [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) (v0.1, MIT) is almost our crew map: stages, a worker per stage, ordered `to` edges with prose `when`, first match wins. The difference is the runtime: Warp's foreman pushes each stage as a child run in a cloud sandbox; ttyl has persistent mates with memory that pull from queues on your Mac. Decision (Lucas, December 11): ttyl keeps its own format, prose first, written for software engineers. We borrow ideas from the spec, not its file layout.

| Open Factory Spec | ttyl | State |
| --- | --- | --- |
| `factory.yaml` blueprint: stages, `to`/`when`, nested scopes, `inputs`/`outputs` | The crew map; no nested scopes | Built |
| Foreman worker, exactly one | The router chat | Built |
| `workers/<name>/worker.md` | Profiles: `profiles/<role>/CLAUDE.md` + `ttyl.json` | Profiles stay as they are |
| Same-worker stages run inline; another worker gets a child run | Affinity: a bounced run is offered first to the mate that held it, while that mate is free | Built (#656) |
| Human `gates` on a stage | Merge cards and asks; `gates:` reserved in the map | Parses, not enforced |
| `skills/` shared + per worker | Shared plugins, huddle | Built |
| `automations/`: cron, events, webhooks, target a worker or a stage | Routines can target a mate, a stage or the router | Built (#705, #712) |
| `scorers/`: LLM-as-judge rubrics per worker, stage or task | Score store, 1-5 per subject (#646) | Rubrics built (#591: `crew/<n>.rubrics.yml`, `GET /v1/crew/rubrics`); scoring of finished runs built (#592: `GET /v1/crew/runs/{run}/score`, one router chat line) |
| `benchmarks/`: replay tasks at pinned SHAs | Nothing | Later |
| `runners/`: cloud sandboxes | Your Mac, worktree slots, Hosts over Tailscale | Map to Hosts later |
| `networkPolicy`, secrets, cloud identity | Profile settings, Keychain | Partly, when Hosts lands |
| Transitions are prose and the foreman pushes | Queues, leased claims, priority and affinity, `needs`, guards, feed | Ours: the runtime part |

## Review answers: what changed in the plan

Each risk raised in the December 10 review, the decision, and what was built.

| Risk | Decision | Built |
| --- | --- | --- |
| FIFO ignores rework and warm context | Queues order by priority, then age: rework first (bounced from review), then runs another task `needs`, then new work. A bounced run is offered first to the mate that last held it, for 10 minutes, but only while that mate is free; otherwise any free mate of the role takes it. | #627, #639; `needs` priority fixed in #654; affinity only for a free holder in #656 |
| Prose `when:` invites routing drift | First match wins; `when` stays advisory; `guard:` holds deterministic checks ttyld runs itself. | #639; enforced on every way into a stage in #655 |
| The feed is a mini recommender | v1 is the free filter plus a fixed score, no feedback loop and, in the end, no model call. Every held item is logged with its reason. | #673 |
| Urgent vs caching undefined | Urgent means an @mention, a block or failure on a run this session needs, a file clash, or the owner. It arrives at the turn boundary, so the cache holds. Only the owner's stop or steer interrupts a turn. | #673 |
| Zombie workers after a lost lease | ttyld renews the lease while the worker is in a turn. Each claim has an epoch that push, handoff, complete and `request_merge` carry; ttyld refuses a stale one. A lost claim tells the worker at once (`claim_lost`) and blocks `git push` for every agent type. | #627; immediate block for Claude, Codex and ACP in #657 |
| Fanout deadlock | A failed or blocked slice marks what `needs` it as blocked with kind `needs_failed`; the router chat offers retry, continue or cancel. | Blocking in #635; the chat decision is #577 |
| Router chat feels like a dumb dispatcher | The router answers codebase questions through `recall` and `consult` and says whose answer it is; code reading becomes a task. | #576 |
| Observability too late | `ttyl crew debug` in phase 2, `ttyl feed <mate> --why` in phase 3, the polished view in phase 7. | `ttyl crew debug` (#622); the Crew tab views (#624-#680); the feed CLI is #571 |

## Changes since the plan

Decisions made while building, which the sections above now include:

- **Crew is a per-workspace flag, off by default** (#553), so every phase shipped dark.
- **The router chat replaces the lead only where Crew is on,** and only a lead whose role works no stage (#578). It was planned as a full replacement.
- **The feed scorer is deterministic** (#673). The fast-model score is open (#569).
- **Affinity holds only while the last holder is free** (#656). Planned as a flat 10 minutes, which made idle mates wait for a busy one.
- **Guards apply to handoffs by name too** (#655). Planned for stage handoffs only, which let a name skip them.
- **Runs that another task `needs` queue at the `needs` priority** (#654); they had been queued as new work.
- **A lost claim blocks `git push` at once, for every agent** (#657); it had waited for the next refused call, and only for Claude.
- **The map gained `stuck_after` and `bounces`** (#659), and the router posts a note past either.
- **No-free-mate proposals** (#660): the router proposes another mate when a stage's work waits on busy mates, not only when a role has no mate.
- **Routines target a stage or the router** (#661), from the spec's automations.
- **The router panel is closed by default** and opens on request (#688), per the Quiet frames.
- **The map should fit the project** and adapt as its scope shifts, always as a proposal (#706).
- **Factory mode** (#593) is not planned.
- **Issue status:** mates set GitHub status to In progress when they start an issue and In review when its PR opens.

## Build plan

**1. Map and crew tool (#553): done.** Map in ttyl's own format per workspace, defaulting to pm, eng, review. Edges first match wins, prose `when:`, deterministic `guard:`. Mates get the map in context; the read-only `crew` tool shows stages and who is busy. Plus the Crew flag and `ttyl crew baseline`.

**2. Event log, queues and claims (#558): done.** One event log with per-session cursors. Handoff to a stage, a queue per stage, leased claims held by a session, `needs`, priority (rework first), affinity, epoch fencing with `claim_lost`, `needs_failed`, the `next` and `complete` tools, session touches, enforced guards, and `ttyl crew debug`. Left: #722.

**3. For You feed (#567): engine done.** Free filter plus a fixed score; urgent and digest both land at the turn boundary; the rest via `feed`, with held reasons. Left: #569, #571, #572, #699.

**4. Router chat (#573): partly done.** A chat per workspace with the router as foreman, typed lines, stuck and bounce notes, no-free-mate proposals, and the lead retired where Crew is on. Left: the owner feed (#575), fanout decisions (#577), the card buttons (#659, #660), the rest of the panel (#663, #717, #719, #720), and #675.

**5. Map view in the app (#579): done.** The map in the Crew tab with live counts, a form and raw editor, and the workspace's Routines tab.

**6. Sessions as the backend (#582): engine done, off by default.** Several tasks per mate through second workers. Left: the switch in the apps, and whether it should be on.

**7. Crew and feed visualization (#587): done.** The Crew tab: graph, lanes, event stream, feed with scores and reasons, the full view and run detail.

**8. Scorers (#590).** Rubrics per stage, mate or run (#591), and scoring finished runs (#592: a background judge on the router's agent, 0 to 1 per criterion, stored in `crew_run_scores`, one line in the router chat). The score store exists (#646). The score view in the Crew tab reads `GET /v1/crew/runs/{run}/score` (#872).

**Adaptive map (#706).** Draft the map from the import and propose changes as the scope shifts. After phase 6.

Remaining order: finish Round 4 (phase 4's buttons and panel), then Round 5 (the rest of phases 3 and 4), Round 6 (phase 6), Round 7 (phase 8 and the adaptive map).

### What changes in the huddle skills

Each change ships in the same PR as the phase that adds its tool, so a skill never names a tool mates don't have yet.

| Skill | Change | State |
| --- | --- | --- |
| huddle-mode | Read the crew map first. Hand to the next stage; a named mate only when that mate's memory matters. The stage's split rules decide subagent vs helper. When idle: read the feed digest, then `next`. | Map and `next` done (#557, #566); the feed step is #572 |
| relay | Legs are the map's stages and edges, so a fourth stage (qa, design) just works. The "two rounds" rule counts bounces on the map edge. | Done (#557, #566) |
| fanout | Slices become tasks with `needs`; the merge step becomes ready when all slices finish, so the splitter pulls other work meanwhile. | Done (#566) |
| worker.md | The PASS, ISSUES, BLOCKED report settles the claim. Renew the lease on long work. | Done (#566) |
| pickup playbook | Start from the claimed task's thread and the event log since its cursor. | Done (#566) |
| babysit playbook | Put a ready PR in the review stage's queue. | Done (#566) |
| idle playbook (new) | Read the feed, pull `next` from a stage you serve, or pause cleanly. | Added (#566); reading the feed is #572 |
| All skills | Treat the feed digest as the first source; `read_box` only for an item's details. | #572 |
