<!-- The crew plan (2026-12-13): the source for the crew epics #552-#593. The user-facing format reference is docs/crew.md. -->
# Mates can't see the crew's stages today. Handoffs push work to a name.

Each mate knows the pipeline only from the prose in its own role prompt. Nothing shared tells every mate the stages, who owns each one, when work moves on, or who is free right now.

So work can't wait for "whoever is free at review", a mate can't pull the next task, and the choice between a subagent, a helper and another mate is one vague sentence. Most of the plumbing for the fix already exists: runs, per-run sessions, handoffs, proposals and helpers.

[How handoffs work today](#how-a-handoff-works-today) [What's missing](#whats-missing-for-async-crews) [Proposed crew map](#proposed-a-crew-map-every-mate-reads) [For You feed](#each-mate-gets-a-for-you-feed-not-a-broadcast) [Router chat](#the-router-gets-its-own-chat-and-runs-the-crew) [Parallel sessions](#sessions-are-the-backend-one-mate-several-lanes) [Open Factory Spec](#warps-open-factory-spec-vs-our-crew-map) [Review answers](#review-answers-what-changed-in-the-plan) [Build plan](#build-plan)

## How a handoff works today

Today every arrow is a push to a named mate. The chain of handoffs is one run; each mate keeps a session per run. Drawn from `core/factory.rs`, `channel/src/tools.ts` and the pm, eng and review profiles on main (06d65b8).

### What a mate is told

- Its own role prompt names the other two roles and its next step ("hand off to review"). The three prompts are separate copies, so a fourth mate in the workspace is invisible to them.
- The workspace context adds one line: which issue tracker the team uses.
- The handoff tool's description lists `pm, eng, review` as examples. If a name is wrong, the error lists the mates in the workspace, which is the only roster a mate ever sees.
- The router, which places your un-addressed messages, does get a full roster with roles and sessions. Mates don't.

### What a mate can do about others

- `read_box`, `consult` and `recall`: look at another mate's messages, ask it a question, search everyone's memory.
- `start_helper`: up to 4 child mates that report back. Claude Code's own subagents run inside the mate, and background ones become helpers.
- After a handoff the sender's session waits in the run and the sender goes idle. It gets new work only when someone pushes it.
- One worker per mate, so a mate works one session at a time. A handoff to a busy mate queues behind its turn.

## What's missing for async crews

| What you want | Today | Gap |
| --- | --- | --- |
| Every mate sees the stages and who owns them | No | Stages live as prose in three role prompts. There is no shared map in the workspace. |
| A mate checks if the next step needs another mate | Partly | Only by its own prompt's fixed next step. No rule says "plan only when it touches more than one service". |
| Hand to a stage, not a person | No | Handoff targets a name or number. If eng is busy, the task waits for that eng, even if another eng is idle. |
| Pick up another task while waiting | No | The sender's session parks, but there is no queue to pull from. The mate idles until pushed. |
| Work on another session in parallel | No | One worker per mate. Switching sessions stops the worker (sessions database gap 3). |
| Choose subagent, helper or new mate | Vague | One sentence: a helper is "a long or separate piece of work the person may want to watch". |
| See runs moving through stages | Partly | Runs, handoffs and a stand-up exist, but only for mates named pm, eng or review. |

## Proposed: a crew map every mate reads

One map per workspace: stages, the role that works each one, what goes in and out, where work goes next and when, and when to split work off. Handoffs go to a stage. Each stage has a queue, and any free mate with that role pulls from it.

Squares are runs waiting in each stage's queue; amber means it came back from review. "pm idle" and "eng busy, eng-2 free" are the live status every mate sees through one tool. The routing rules are the map's, not each prompt's.

### The map as a file

```
stages:
  triage:
    role: pm
    in: an issue, a message or a routine
    out: a spec, or an answer
    to:
      - stage: plan
        when: touches more than one service
      - stage: implement
        when: small and well understood
      - stage: end
        when: the answer is the whole deliverable
  implement:
    role: eng
    split:
      subagent: quick read-only lookups
      helper: long work the owner may watch
    to:
      - stage: review
        when: PR open and tests pass
```

The default map is today's pm, eng and review flow, so nothing changes until someone edits it.

### What changes for a mate

- **Context:** it joins with the map and a line on which stages its role serves, instead of a hard-coded team description.
- **crew tool:** the map plus live status: each stage's mates, busy or idle, and its queue.
- **handoff to a stage:** `handoff(to: "review")` goes to the stage's queue, or straight to a free mate. Names still work.
- **next tool:** after handing off, or when idle, the mate pulls the oldest run from a stage it serves. Its earlier session stays waiting in its run.
- **Split rules:** the stage says when to use a subagent, a helper, or hand to another stage, so the choice isn't guessed.
- **Guards stay:** 12 handoffs a run, 30 an hour, merge only by card.

### What already exists that this reuses

| Piece | Today | In the crew map |
| --- | --- | --- |
| Runs | A chain of handoffs | The squares moving through stages |
| Sessions per run | A mate keeps one per run, waiting or active | Parked work a mate returns to |
| Handoffs table | Mate to mate | Edges between stages, counted per stage |
| Proposal cards | Unknown name, owner accepts a new mate | A stage with no mate asks to start one |
| Helpers | Up to 4 child mates | The stage's split rule |
| Router | Places un-addressed owner messages | Puts new tasks into the first stage |

## Each mate gets a "For You" feed, not a broadcast

With dozens of mates, sending every message and status change to everyone bloats each mate's context, breaks prompt caching and gets ignored. With pull only, mates miss the bigger picture. Instead, every change goes into one event log, a fast classifier scores it for each mate in the background, and each mate gets a short ranked feed of what matters to its work.

Most events never reach a model: the free filter drops them. The classifier scores only what's left, for the mates it might matter to. What the mate opens or cites feeds back into its ranking.

### Why it keeps context and cache healthy

- The crew map and the role prompt sit in the stable, cached part of the prompt. The feed only ever appends at a turn boundary, so the cache survives.
- A digest has a hard budget (about 5 items, one line each, with ids to open more), so context grows by lines, not by other mates' transcripts.
- Items decay and are deduplicated per run: ten CI updates on one PR become one line.

### How it fits ttyl

- The event log is the same one stage queues and claims need. Mates keep a cursor, like Vercel Board.
- The free filter reuses what exists: runs, the recall keyword index, and the session-touches table from the sessions plan.
- The classifier uses the router's quick-call setup (Claude's fastest model on Auto), batched every few seconds.
- The router chat is just your own feed: the same scoring, tuned to "needs the owner".

## The router gets its own chat and runs the crew

Today the router is one quick call that places a message and disappears, and a "lead" mate does the rest. Instead, each workspace gets a router chat: you talk to it like a coordinator, it puts work into the crew map, watches the stage queues, and only speaks up when something needs you. The mates stay noisy in their own boxes; the router chat stays quiet.

The router is the crew map's foreman: it feeds the first stage and watches the rest, while mates pull work from their stages. It replaces the "lead" mate.

### What reaches you there

- Asks a mate can't answer, merge cards and new-mate proposals.
- One line when a run finishes, with the PR or the answer.
- A run stuck in a stage too long, or bouncing between implement and review.
- Nothing about progress: that stays in the mates' boxes, which you open from any run.

### How it fits what exists

- Today's router (fixed rules first, then one quick call) stays as how it places a message no rule can.
- It reads runs, sessions and stage queues, and acts through the same handoff and proposal paths, with the same limits.
- It has no worktree and never edits code, so it can run on a fast model.
- In the app: one chat per workspace above its mates, like a project's main chat over its threads.

## Sessions are the backend: one mate, several lanes

A mate is an identity: role, memory, profile and agent. A session is one piece of work: a claimed task, its conversation, its checkout and, while it runs, its own worker. The crew map routes tasks to roles, a mate with a free lane claims them, and each claim opens or resumes a session. The full gap list is in the sessions database plan, and slots come from the worktree rework. Neither is in the repo yet.

A parked session costs nothing but a row and a branch: only running lanes hold a worker and a checkout. Lanes cap per mate, and MAX_RUNNING (9 today) caps the machine.

### How the pieces line up

- **Claims belong to sessions, not mates.** Phase 2 stores the session on every claim from day one, with one lane per mate. Phase 6 only raises the lane count, so nothing in the queue model changes.
- **Feed scores per session.** The mate has one feed, but each lane's digest is filtered to its own run and files, so lane 1 never reads lane 2's CI noise.
- **Memory is the mate's, conversation is the session's.** Lanes share what the mate learned; each keeps its own transcript and cache.
- **Clash warnings** come from session touches: two lanes, or two mates, editing the same files get flagged in their feeds before they collide.

### Sessions plan gaps, placed in the phases

| Gap | Phase |
| --- | --- |
| 1 Session touches table | 2 (feeds the free filter and clash warnings) |
| 2 Query API, tool, MCP | 2 (the `crew` and `feed` tools read it) |
| 3 Worker per session | 6 |
| 4 Checkout per running session (slots) | 6, with the worktree rework |
| 5 Limits and clash warnings | 3 (warnings in the feed), 6 (lane limits) |
| 6 App lanes | 7 |
| 7 Parallel wrap-up | 6 |
| 8 Knowledge graph edges | after 7 |

## Warp's Open Factory Spec vs our crew map

The [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) (v0.1, MIT) is the format behind the Blueprint screenshot that started this thread. Its blueprint is almost our crew map: stages, a worker per stage, ordered `to` edges with prose `when`, first match wins. The difference is the runtime: Warp's foreman pushes each stage as a child run in a cloud sandbox; ttyl has persistent mates with memory that pull from queues on your Mac. Decision (Lucas, 11 December): ttyl keeps its own format. The crew map is written for software engineers, prose first, and ttyl aims to be a software factory runtime of its own. We borrow ideas from the spec, not its file layout.

| Open Factory Spec | ttyl today or in this plan | Borrow the idea? |
| --- | --- | --- |
| `factory.yaml` blueprint: stages, `to`/`when`, nested scopes, `inputs`/`outputs` | The crew map (phase 1); no nested scopes | Already ours, in our own format |
| Foreman worker, exactly one | Router chat (phase 4) | Yes: router = foreman |
| `workers/<name>/worker.md`: frontmatter + prompt, model or harness, MCP servers, repos | Profiles: `profiles/<role>/CLAUDE.md` + `ttyl.json`, agent per mate | No, profiles stay as they are |
| Stage on the same worker runs inline in its session; another worker gets a child run | Not in the plan | Yes: it is session affinity, stated in the map |
| Human `gates` on a stage, edges can read the answer | Merge cards and asks, outside the map | Yes: a gate shows as an ask or merge card |
| `skills/` shared + per worker | Shared plugins, huddle | Already ours (SKILL.md) |
| `automations/`: cron, events, webhooks, target a worker or a stage | Routines target a mate | Yes: let a routine target a stage |
| `scorers/`: LLM-as-judge rubrics per worker, stage or task | Nothing | Yes, new phase after 3 |
| `benchmarks/`: replay tasks at pinned SHAs across model configs | Nothing | Later |
| `runners/`: Linux, macOS, Windows cloud sandboxes | Your Mac, worktree slots, Hosts over Tailscale | Map runners to Hosts later |
| `networkPolicy`, secret names, cloud identity | Profile settings, Keychain | Partly, when Hosts lands |
| Nothing: transitions are prose and the foreman pushes | Queues, leased claims, priority and affinity, `needs`, guards, lanes, feed | Ours: the runtime part |

## Review answers: what changed in the plan

Each risk raised in the 10 December review, with the decision now built into the phases below.

| Risk | Decision | Phase |
| --- | --- | --- |
| FIFO ignores rework and warm context | Queues order by priority, then age: rework first (bounced from review), then runs another task `needs`, then new work. A bounced run is offered first to the session that last held it, for 10 minutes if its mate has a free lane; after that any idle mate of the role can claim it. | 2 |
| Prose `when:` invites routing drift | Edges are read top to bottom and the first match wins. Prose `when:` stays advisory. A new `guard:` holds deterministic checks ttyld runs itself before a run enters a stage (`pr_open`, `ci_green`, `needs_done`, or a command); a failed guard refuses the handoff with the reason. | 1 (syntax), 2 (enforced) |
| The feed is a mini recommender | v1 is the free filter (same run, file overlap, mentions, `needs`) plus a static fast-model score, no feedback loop. Every dropped event is logged with its reason, and the digest ends with "N more held, call feed", so nothing vanishes silently. Learned ranking only if noise shows up in real use. | 3 |
| Urgent vs caching undefined | Urgent means exactly: an @mention, a block or failure on a run this session needs, a file clash with another session, or the owner. It arrives as the next message at the turn boundary, like the digest, so the cache holds. Only the owner's stop or steer interrupts a turn, as today. | 3 |
| Zombie workers after a lost lease | ttyld renews the lease itself while the session's worker is in a turn, so a slow tool call can't lose it. Each claim has an epoch; push, handoff, complete and `request_merge` carry it, and ttyld refuses a stale one. A lost claim stops the worker and a hook blocks `git push` from that session. | 2 |
| Fanout deadlock | A slice that fails or blocks makes everything that `needs` it blocked with kind `needs_failed`. The router chat shows it with three choices: retry the slice, continue without it, or cancel the run. | 2, 4 |
| Router chat feels like a dumb dispatcher | The router answers codebase questions by calling `recall` and `consult` on the mate that knows, and says whose answer it is. Anything that needs code reading becomes a task. | 4 |
| Observability too late | Phase 2 ships `ttyl crew`: queues, priorities, active leases and epochs, and an event log tail. Phase 3 ships `ttyl feed <mate> --why`: scores, reasons and drop reasons. Phase 7 stays the polished view. | 2, 3 |

## Build plan

**1. Map and crew tool**

Map in ttyl's own prose-first format, stored per workspace with the pm, eng, review default. Edges read first match wins, with prose `when:` and deterministic `guard:`. Mates get it in context; a read-only `crew` tool shows stages and who is busy. Medium.

**2. Event log, queues and claims**

One event log with cursors. Handoff to a stage, a queue per stage, leased claims held by a session, `needs`, priority (rework first) and 10-minute affinity, epoch fencing, `needs_failed`, a `next` tool, session touches, enforced guards, and the `ttyl crew` debug command. Large.

**3. For You feed**

v1: free filter plus a static fast-model score, no feedback loop. Urgent and digest both land at the turn boundary; the rest via `feed`. Drop reasons logged, `ttyl feed --why`. Medium.

**4. Router chat**

A chat per workspace with the router as foreman, fed by the owner's own feed. Answers questions through `recall` and `consult`, resolves blocked fanouts. Replaces the lead mate. Medium to large.

**5. Map view in the app**

The blueprint in workspace settings: stages with run counts and queued squares, and an editor for the file. Medium.

**6. Sessions as the backend**

Several lanes per mate: a worker and a warm checkout slot per running session, lane limits, parallel wrap-up. Claims already sit on sessions from phase 2, so this only raises the lane count. Large.

**7. Crew and feed visualization**

A live view of the whole system in the app: the crew graph with runs moving between stages, the event log streaming, and each mate's For You feed with scores and the one-line why, so you can see what every mate knows and tune it. Design first, then build. Medium to large.

Phases 1 and 2 give you async mates: mates hand to stages and idle mates pull. Phase 3 keeps a big crew informed without flooding anyone. Phase 4 is the quiet chat where you talk to the whole workspace. Phase 6 turns sessions into the backend, so one mate runs several runs at once. Phase 7 makes all of it visible and debuggable.

### What changes in the huddle skills

Each change ships in the same PR as the phase that adds its tool, so a skill never names a tool mates don't have yet.

| Skill | Today | Change | Phase |
| --- | --- | --- | --- |
| huddle-mode | Ladder: yourself, subagent, helper, mate by name, knowledge | Read the crew map first. Rung 4 becomes "hand to the next stage"; a named mate only when that mate's memory matters. The stage's split rules decide subagent vs helper. New "when idle" rule: read your feed digest, then `next`. | 1, 2 |
| relay | Fixed legs pm, eng, review, merge | Legs are the map's stages and edges, so a fourth stage (qa, design) just works. Hand to a stage, not a role name. The "two rounds" rule counts bounces on the map edge. | 1, 2 |
| fanout | Splitter hands off slices and waits for report messages | Slices become tasks with `needs`; the merge step is a task that becomes ready when all slices finish, so the splitter pulls other work meanwhile instead of waiting. | 2 |
| worker.md | Report shape PASS, ISSUES, BLOCKED as a message | The same report settles the claim: PASS completes it, ISSUES fails it, BLOCKED blocks it with the kind (needs input, awaiting approval). Renew the lease on long work. | 2 |
| pickup playbook | Rebuild state from read_box and recall | Start from the claimed task's thread and the event log since its cursor. | 2 |
| babysit playbook | Hand a ready PR to the review mate | Put it in the review stage's queue. | 2 |
| New: idle playbook | None: a free mate waits to be pushed | Read the feed, pull `next` from a stage you serve, or pause cleanly when nothing is ready. | 2, 3 |
| All skills | Pull context with read_box and recall | Treat the feed digest as the first source; read_box only for an item's details. | 3 |