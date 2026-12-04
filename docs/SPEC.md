# ttyl — Technical Spec

Status: draft · Last updated: 2026-11-25 · Living version: [Claude doc](https://claude.ai/artifact/LiDHLu9hr6bBkgbZPeEMzQ)

Related: [DESIGN.md](DESIGN.md) (interaction and visual design) · [BEHAVIOR.md](BEHAVIOR.md) (personality, status rules, group replies, naming, memory)

## Overview

ttyl is a personal, self-hosted agent that lives on your desktop. A chat icon sits in the menu bar; every conversation becomes a small "mate" parked in the top-left corner of the screen, and each mate is a real Claude Code session running on your own machine. You talk to one, several or all of them from a single input bar, by typing or by voice. It borrows the Grok Bot idea (named bots, their own computer, memory, routines) and uses only paths Anthropic documents and allows.

**Goals**

- A desktop app with a menu bar icon that is always one click away while the bar is visible.
- Every conversation is its own mate: a numbered, nameable Claude Code session with a live status (running, waiting, ask, stalled, error) shown on its icon.
- Floating, semi-transparent chat boxes you can move anywhere, minimize back to the corner, expand side by side, or close.
- One input bar that addresses a mate by number, by name, several at once, or all of them.
- Voice input with push-to-talk or an open mic, transcribed on your machine.
- Approve or deny risky tool calls from the mate's box.
- Mates keep memory, skills and connectors between conversations through profiles, and routines run on a schedule.
- Run on a Claude Pro or Max subscription or on a Console API key, chosen per profile.

**Non-goals for v1**

- Mates on the phone. Mates run only on the Mac. The iPhone app pairs with it over Tailscale to read, answer, message and start them (see [Remote access](#remote-access)).
- A hosted service for other people. ttyl is single-user and self-hosted; anyone else runs their own copy with their own sign-in.
- Token-by-token streaming in subscription mode. Channels deliver whole replies.
- Teaching a bot by recording a demo, as Grok Bot does.
- Posting or replying on X automatically.
- Windows and Linux builds. ttyl is macOS only for now; revisit later.

## Compliance rules

ttyl never touches Claude credentials and never pretends to be Claude Code: Claude only ever runs as the unmodified Claude Code binary or the official Agent SDK, signed in through Anthropic's own flow. Every design choice below follows from these eight rules.

| # | Rule | Where it comes from |
| --- | --- | --- |
| 1 | Claude runs only as the published Claude Code binary or the official Agent SDK. No forks, patches or wrappers that change it. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 2 | Subscription sign-in happens only through `/login` inside Claude Code on the host, done by the owner. ttyl has no "Sign in with Claude" and never reads, copies or stores Claude credentials or session tokens. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance): sign-in must complete through Anthropic's own flow |
| 3 | The Agent SDK worker authenticates one of two ways, set per profile: subscription mode runs the owner's own installed `claude` with their normal environment, so Claude Code uses the login the owner made with `claude auth login` (ttyl never reads, passes or stores it); API-key mode passes only a Console key and an empty config folder, never a plan login. Decided by Lucas on 2026-11-25, following t3code; the Agent SDK overview asks third-party products not to offer claude.ai login without Anthropic's approval, so revisit if Anthropic objects. | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) |
| 4 | ttyl's own code never calls the Claude API with a subscription token and never copies Claude Code headers, user agent or system-prompt identity. | The pattern Anthropic shut down in third-party harnesses in 2026 |
| 5 | One person per subscription, used at ordinary individual levels. Anyone else self-hosts their own copy and signs in with their own account or key. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 6 | Only in the opt-in terminal engine (`ttyld --engine tmux`): ttyl's channel loads with `--dangerously-load-development-channels` during the research preview, and the owner accepts its warning dialog by hand, never by script. | [Channels reference](https://code.claude.com/docs/en/channels-reference) |
| 7 | The product is never called "Claude Code" and never mimics Claude Code visuals; "ttyl, powered by Claude" is fine. ttyl icons are original clip shapes; never Microsoft's Clippy character (no eyes, no animated paperclip assistant). | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview): branding guidelines |
| 8 | Everything a mate does falls under Anthropic's Usage Policy. | [Usage Policy](https://www.anthropic.com/legal/aup) |

## Architecture

The desktop app only ever talks to `ttyld`, and only Claude Code, or the Agent SDK it powers, talks to Anthropic. By default everything runs on the same Mac: `ttyld` is a background daemon, so sessions and routines keep running when the app window is closed.

```mermaid
flowchart TB
  subgraph mac["Your Mac"]
    app["ttyl desktop app (Tauri)<br/>Menu bar icon, the one window:<br/>workspaces, mate boxes, input bar, voice capture and transcription<br/>Holds no Claude credentials"]
    gw["ttyld daemon (Rust, launchd)<br/>mate registry, message store, routing,<br/>approvals, audit, scheduler"]
    ch["ttyl-channel (Bun, MCP)<br/>One per mate: events in,<br/>reply tools out, approvals relayed"]
    cc["Claude Code session, one per mate<br/>Unmodified binary in its profile folder<br/>Signed in by you through /login"]
    sdk["Agent SDK worker<br/>API-key mode only"]
  end
  api["Anthropic API<br/>Billed to your plan or your Console key"]

  app -- "Unix socket" --> gw
  gw -- "local WebSocket" --> ch
  ch -- "stdio" --> cc
  gw -- "API-key profiles" --> sdk
  cc -- "your plan" --> api
  sdk -- "Console API key" --> api
```

Requests flow down this picture and replies travel back up the same path. `ttyld` can also run on another machine (a homelab or VPS) and the app connects to it over Tailscale; see [Remote host](#remote-host). Remote Control stays available as a backup path for mates on the terminal engine.

## Concepts

- **ttyl.** One live conversation, backed by one Claude Code session (or one Agent SDK conversation in API-key mode). Starting a new conversation creates a new mate; archiving a mate takes it out of the roster and keeps its sessions. Each mate has a number, an optional name, a profile, a status and a chat history.
- **Number.** The lowest free integer from 1, assigned at creation and freed when the mate is archived. There is no cap, so it can be 10 or more. `⌘1` to `⌘9` don't reach numbers: they reach the current project's roster in order, its lead first, then its own mates by number, then invited guests (`app/src/lib/project.ts`). Mates past the ninth go by name.
- **Name.** Optional, set by the user (`research`, `pr-bot`). Unique among open mates, case-insensitive, letters, digits and dashes.
- **Profile.** A folder that holds a persona, memory, skills, connectors and permissions (see [Profiles, memory, skills and routines](#profiles-memory-skills-and-routines)). Every mate runs in one profile; a new mate uses the default profile unless you pick another.
- **Workspace.** One of the owner's projects: a numbered group of mates that work on the same thing, as many as the owner likes (no cap; ttyld picks each new one's number and never reuses one). Every mate belongs to one; new mates join the one you are in. The app shows mate icons grouped by workspace beside the input bar. A workspace points its mates at one or more of the owner's directories, where they work in place, and can carry environment variables and context; see [Workspaces](#workspaces).
- **Status.** One of five states, shown on the mate's icon:

| Status | Meaning | Set by |
| --- | --- | --- |
| `running` | Working on a message or routine | Message delivered, or `set_status working` |
| `waiting` | Done; waiting for your next message | `reply` with no pending work, or `set_status done` |
| `ask` | Needs you: a tool approval or a question | Permission request relayed, or `set_status blocked` |
| `stalled` | Running but silent for too long (default 10 minutes with no tool call, reply or status) | `ttyld` watchdog |

The exact rules and their priority are in [BEHAVIOR.md](BEHAVIOR.md#how-ttyld-decides-the-status).
| `error` | Session exited, channel disconnected, or the API returned an error | `ttyld` supervisor |

## Desktop app

The desktop app is a Tauri 2 app (Rust shell, TypeScript and React UI) that only talks to `ttyld`. It never talks to Anthropic and holds no Claude credentials. macOS is the first target.

### Surfaces

| Surface | What it is | Behavior |
| --- | --- | --- |
| Menu bar icon | The ttyl crescent in the macOS menu bar | Visible whenever the menu bar is. Click toggles the window. Right-click opens a menu: new mate, open the window, settings sections, setup, voice, quit; each opens the window on what it names. Shows a badge when any mate is in `ask` or `error`. |
| Window | The one ttyl window (`main`), opened at launch | Everything below lives in it. Closing it hides it; ttyl keeps running in the menu bar. |
| Workspaces | Mate icons gathered into numbered workspace boxes, in the window's title bar; workspaces that don't fit fold into "…" | Each icon shows the mate's number, name on hover, and a status indicator. Click opens or focuses its box; a workspace's number shows just its mates' boxes. Right-click: rename, minimize, move to workspace, archive. |
| Chat box | A tile in the window showing one mate's session: its conversation, then its terminals as tabs | Boxes tile side by side and never overlap; drag a header to swap, a gap to resize. Several boxes can be open at once. |
| Sheet | Settings or Setup, over the boxes under the title bar | Opens from the title bar, the palette or the menu bar menu (Setup on the first run). Esc closes it. |
| Input bar | A single text field along the bottom of the window | Shows the current target as chips (`#2 research`, `all`). Holds the mic button and voice mode. One input bar, shared by every mate. Focus mode (⌘⇧F) attaches one mate's box above it and tucks the others away. |
| Approval card | An inline card inside the mate's box | Shows tool name, description and arguments as plain text, with Allow and Deny. The mate's icon shows `ask` until it is answered. |

Which boxes are open, and the workspace showing, are saved, so the window looks the same after a restart.

### Talking to mates

The input bar decides who a message goes to, in this order:

1. **Mentions** at the start of the message: `@2`, `@research`, `@2 @research` (several), `@all` (every open mate in every workspace), or `@workspace:N` / `@workspace:name` (every mate in that workspace only; an empty one starts a mate there).
2. **A leading name**, for voice and quick typing: `research, find the latest Tauri release` or `research: …`. Only matches names of open mates, so ordinary sentences are left alone.
3. **A mention mid-sentence** of an open mate: `hi @pam, how's the heater?`. Only open mates, `@all` and `@workspace:N` count here, so an unknown `@word` stays plain text.
4. **The sticky target** set with `⌘1` to `⌘9`, by clicking a dock icon, by focusing a box, or by naming mates in a message (1 to 3). It stays until changed.
5. **No target**: in a project with mates, ttyld's router picks one (the chip reads `auto`; see "The router" below). In an empty project the message starts a mate in the default profile. ⌘K New mate sets an explicit new target (chip `new`) to start one anyway.

Leading mentions and leading names are stripped from the text the mate receives; a mid-sentence mention keeps the name without the `@`. Naming one or more open mates also switches the input to them, so the next message goes to the same mates without naming them again (`@all`, `@workspace:N` and new mates leave the target alone). A message to several mates is sent to each one separately and each reply lands in its own box. `⌘N` clears the target so the next message starts a new mate; `Esc` clears it too.

**Routes** (core/routes.rs, [PROJECTS-PHASE-4.md](PROJECTS-PHASE-4.md)). Every owner chat message records how it found each mate it reaches. `POST /v1/messages` takes `via`, the rule the client ran: `mention`, `leading`, `sticky`, `box` (a box's answer buttons, the phone's mate screen) or `new` (the message reaches no open mate and starts one). ttyld stores one `routes` row per mate: the rule, a `continue` decision to that mate, state `delivered`, the project of the mate's current session, and the text and attachments. `messages.route_id` links the message, and `MessageView.route` carries the route: `{id, rule, state, workspace, decision, why, session_title, picked_up_from}`. A request without `via` is stored as `unknown`. The CLI and `ttyl mcp` send `mention` when they name a mate and `new` when they don't.

**The router** (core/router.rs, [PROJECTS-PHASE-4.md](PROJECTS-PHASE-4.md), 4.4). `POST /v1/messages` with `route: n` and no targets sends the message to project `n`. Fixed rules decide first: with no open mate there, a new one starts (rule `new`); with one, it takes the message (`only_mate`). Otherwise the response has no deliveries and `route`, its route still `deciding`, and one quick call (`core/quick.rs`) on the router's agent decides. The call runs with the lead's profile and project, never touches a worker, and has no tools. Its prompt, at most 8 KB with its rules (the weakest backlog sessions are dropped first, then older sessions, then the weakest recall hits), holds each roster mate's name and role, its current session and its 4 newest others in the project (and any recall found) as `id · title · outcome`, the top 3 backlog sessions recall finds for the message, nobody's yet, as `id · title · agent · last active` (`recall::backlog_hits`, 5.6), the top 5 other recall hits across the project (`recall::project_hits`: every roster mate's memory, the project's memory and its mates' sessions), and the message cut to 2,000 characters. Titles, roles and names go in as written, each on one line. A prompt that lists no backlog session offers no pickup. The answer is one JSON object, parsed once into a `RouteDecision`: `continue` (the mate's current session), `switch_back` (one of its listed sessions: the message waits there and the mate moves to it once idle, wrapping up first), `clear` (a new `waiting` session titled by the answer, the same way), `pick_up` (a listed backlog session: the mate picks it up as `POST /v1/sessions/{id}/pickup` does, and the message waits there after its history; the chip reads "→ eng · picked up “title” from the backlog (Codex)" from `session_title` and `picked_up_from`) or `propose` (a new mate, which waits for the owner: see "Proposed mates"). A pickup whose session left the backlog while the router decided goes to the lead ("that session left the backlog while the router decided"). No JSON, an unknown mate or session, an error (`error: …`) and no answer in 10 seconds (`timeout`; `TTYL_ROUTER_DEADLINE_MS` changes it, for tests) send it to the lead (rule `lead`, the owner's pick, else the project's first mate). A project's deciding routes are its queue: one task decides them oldest first, so routed messages keep their order, and a routed message waits behind one still deciding even when a fixed rule would place it. Deciding routes nothing is deciding (after a restart) are picked up on the next tick. When a route is decided, the stream sends `{type: "route", route}`, then the message. The route stores the call's `agent`, `model` and `call_ms`, and the audit log a `router` row with the answer.

The router's agent is a setting, `meta.router`: `GET /v1/router` answers `{pick, auto, answer_ms}`, and `PATCH /v1/router {pick: {agent, model} | null}` sets it (`null` is Auto; the model must run on that agent). Auto takes Claude's fastest model when Claude is installed (the model whose hint says "fastest", else the agent's own `auto` model, else its default), else the fastest of another installed agent whose quick calls leave no history (today Codex), else the lead's agent on its fastest. `auto` is what Auto picks now, `null` when that is each project's lead's agent. `answer_ms` is each agent's median quick-call time over its last 10 answered calls. `GET /v1/agents` says which agents keep a session in their own history per quick call (`keeps_history`: every ACP agent).

**Undo and reassign** (core/routes.rs, [PROJECTS-PHASE-4.md](PROJECTS-PHASE-4.md), 4.5). `POST /v1/routes/{id}/undo` takes a route's message back and answers `{route, text, attachments}` for the input bar; `POST /v1/routes/{id}/reassign {mate_id}` gives it to another open mate on a new route with rule `owner`, and answers that route. One table (`routes::transition`) says what each does, by where the message stands: while the route decides, the router's answer is dropped when it comes; a message the mate hasn't taken (queued, held, or waiting in another session) is taken back, with the empty session a `clear` made for it; one its turn took stops the turn (a "Stopped: you took your message back" line) and reads `withdrawn`; one the mate answered refuses an undo (409, "… already answered it, so it can't be undone; reassign it to send it to another mate too") and keeps its answer on a reassign. A pickup's message (5.6), alone in a session its mate hasn't moved into yet, is its own row: an undo takes it back and puts the session back in the backlog as the import left it (its history nobody's again, the pickup's line and note gone, audit `session_shelve`); a reassign does the same, then the other mate picks the session up and gets the message there, on a route with rule `owner` and a `pick_up` decision. A mate that was wrapping up to move into that session stays where it is. With a second message waiting there too (a switch back the router sent meanwhile), only the pickup's message is taken back or given on, and the session stays the mate's. Once the mate has moved in, a pickup moves as any route does, and the session stays the mate's. An undone route reads `undone`; a reassigned one reads `reassigned` with `replaced_by`, and neither moves again (409). A reassign to the mate that has it is refused too. `RouteView` gains `reassigned_from` (on the new route) and `reassigned_to` (on the old one), `MessageView` gains `withdrawn`, and both moves send the old route as a `route` event and its message again when the mate keeps it.

**Proposed mates** (core/routes.rs, core/factory.rs, [PROJECTS-PHASE-4.md](PROJECTS-PHASE-4.md), 4.6). A router answer of a new mate stores the route `proposed`, with no message and no mate, and sends it as a `route` event; later routed messages don't wait for it. A mate's handoff to a name no open mate has and no profile starts, which a new mate could have (a lowercase letter, then up to 15 letters, digits or dashes), is a proposal too: rule `handoff`, `from` its sender, `text` its task, the context and the run kept on the route, and the proposed role is the task's first line. The sender's part ends as with any handoff (its work answered, a "Proposed a new mate `billing2` to the owner: …" note in its box), and the tool answers "proposed a new mate `billing2` to the owner; it gets the task once they accept", through the MCP tool and `ttyl handoff` alike. The handoff limits count it from when it was sent: until a mate gets it, then its handoff counts instead; declined, it still counts. `GET /v1/routes/proposed` lists the open ones, oldest first, with `text`. `POST /v1/routes/{id}/accept` starts the mate in the route's project, on the model new mates get, with the proposed name and role, and gives it the message: the decision gains `mate_id`, and a handoff lands as that handoff, in its run. `{mate_id}` gives it to that mate instead, as a reassign (a new route with rule `owner`). A name a mate in the project has by then is refused (409, "#4 billing is in shop now, so a new `billing` can't start there; give it the message instead"). An undo drops the proposal and answers the text; a declined handoff's sender is told nobody got it. Accept, undo and reassign of a proposal are moves in `routes::transition`; an accept of anything but an open proposal is refused (409, "it was already accepted", "it proposes no new mate").

**Reassign a session or a run** (core/sessions.rs, [PROJECTS-PHASE-4.md](PROJECTS-PHASE-4.md), 4.7). `POST /v1/sessions/{id}/reassign {mate_id}` gives a session and its messages to another open mate in the session's project roster. It is refused (409) for a helper, the session's own mate, a mate outside the roster, a mate with its own session in the session's run, and a session whose mate is archived; 404 for an unknown session or mate. `sessions.reassign_to` holds the pick until the move, and `reassign_due` (after a reassign, after every switch, on every tick) carries it on: while the session is its mate's current one, that mate wraps it up and clears into a new session in the same project; once it has left, one transaction moves the session (`mate_id`, state `waiting`) and its messages (`messages.mate_id`, renumbered after the new mate's own, with `wrapped_at` following), and writes "Reassigned from #1 pm by the owner" in the new mate's box, "Reassigned “title” to #2 eng" in the first mate's, and a waiting note for the new mate's agent. `switch_due` moves that mate in once it is idle. `swap` reads `sessions.ran_by`, the mate whose worker last held the conversation: a native resume needs the same agent, the same folder and a history both mates reach (Claude on an API key keeps each mate's apart); across agents the brief describes that mate's tools and pull requests. The answer is the session, still with its first mate while it wraps up. Artifacts stay with the mate that made them, and a message about one goes to that mate's current session. A box drops the messages and sessions that moved off its mate. `POST /v1/runs/{id}/reassign {mate_id}` does the same for the run's active step, the session its latest handoff landed in, which `RunView.active` carries.

**Pick up a backlog session** (core/backlog.rs, [PROJECTS-PHASE-5.md](PROJECTS-PHASE-5.md), 5.4, audit `session_pickup`). `POST /v1/sessions/{id}/pickup {mate_id}` gives a backlog session to an open mate in its project's roster: 4.7's move from nobody. It is refused (409) for a session that isn't in the backlog ("“title” isn't in the backlog: #2 eng has it"), a helper and a mate outside the roster; 404 for an unknown session or a mate that isn't open. One transaction sets the session's `mate_id` and state `waiting`, writes "Picked up “title” from the backlog: it ran in Codex until 12 Nov" in the mate's box, moves the history after that line (`messages.mate_id`, renumbered after the mate's own), and leaves a waiting note for the mate's agent naming the agent, the folder and the day. `switch_due` moves the mate in once it is idle, wrapping up the session it leaves. `swap` continues the agent's own conversation only when the mate runs on that agent, the folder still exists and the mate launches there (compared by real path: one agent records `/tmp/…`, another `/private/tmp/…`), and the conversation is reachable: for Claude, the mate's profile is on the owner's plan and the transcript is filed under that folder's slug. The transcript must also be where the import found it and untouched for ten minutes; an ACP agent is asked whether it still lists the session and when it last changed, before the switch takes the lock, and a listing with no time counts as in use. Otherwise the mate gets the last 20 messages and a brief: "This session ran in Codex, outside ttyl, in <folder>. ttyl kept its messages; here is where the folder stands now.", then the folder's branch, uncommitted changes and last commits, and the mate's own folders when it works elsewhere. A folder that is gone reads "in <folder>, which is gone now", and an ACP session whose load failed at the import reads "ttyl couldn't read its messages". While an imported session is its mate's current one, the mate launches, and its terminals open, in the session's folder when that folder belongs to the project: inside one of its folders or checkouts, or a linked worktree of one. With worktrees on only a linked worktree does, so a mate never works in the owner's main checkout. Once a mate has carried the session on in a conversation of its own, it resumes as ttyl's own sessions do. The router picks up a backlog session too (5.6: see "The router"). In the app, ⌘K "Pick up from the backlog…" lists the active project's backlog (`GET /v1/workspaces/{n}/sessions?state=backlog`), newest first, with each session's agent and age; ⏎ opens the roster, by ⌘ key (without the ⌘) or a name.

**Keyboard shortcuts**

<!-- keys:spec start: `bun run keys:spec` writes this table from app/src/lib/keys.ts -->

| Shortcut | Where | Action |
| --- | --- | --- |
| `⌥Space` | Anywhere on the Mac | The global hotkey (Settings changes it): bring the window forward with the caret in the input bar, from anywhere; again (while it has the keyboard) to hide it |
| `⌃⌥Space` | Anywhere on the Mac | Push to talk (Settings changes it): record while held |
| `⌥⌘V` | Anywhere on the Mac | Switch between open mic and push to talk |
| `⌘L` | The window | From a box or the huddle: back to the input bar |
| `⌘K` | The window | The command palette over the input bar (mates, workspaces, boxes, settings and every / command) |
| `⌘1` to `⌘9` | The window | The current project’s mate on that key: ⌘1 is its lead, then its own mates by number, then the global mates invited in. Opens its box and puts the caret in the input bar. Hold ⌘ to see each key in the current tab’s card |
| `⌥⌘1` to `⌥⌘9` | The window | Switch to the 1st to 9th project in the list; deleting one moves the rest up |
| `⌘0` | The window | The inbox stack over the input bar (what needs you, working, later, settled); again to close it. `@all` still targets every mate |
| `⌘B` | The window | The Inbox column: every workspace’s mates by what they need; again to close it |
| `⌥⌘A` | The window | Arrange the boxes |
| `⌥⌘M` | The window | Minimize every box; again to bring them back |
| `` ⌘` `` | The window | The next box |
| `⏎` | The input bar | Send |
| `⌘⏎` | The input bar | With text in the input bar: send it to the background. Nothing opens, an open box of that mate tucks away and the bar is free again |
| `⌥⏎` | The input bar | Send to a busy mate as a steer: it joins the running turn instead of queueing (see [Stopping and the queue](#stopping-and-the-queue)) |
| `⌘⇧V` | The input bar | Paste inline, however long (a long `⌘V` paste goes as a text file) |
| `⌘U` | The input bar | Add files or photos to the next message (the `+` menu) |
| `⌘S` | The input bar | Stash the draft; on an empty field, bring the newest back |
| `⌘N` | The input bar | New conversation (clear the target) |
| `⌘.` | The input bar | Stop what the addressed mate is doing (see [Stopping and the queue](#stopping-and-the-queue)) |
| `⌘Z` | The input bar | With the field empty, for 30 seconds after a routed send: undo its route (the text comes back to the field). Otherwise ⌘Z undoes typing |
| `⌘R` | The input bar | With the field empty, for 30 seconds after a routed send: reassign it to a mate you pick (1–9 or a name, then ⏎) |
| `↑` / `↓` | The input bar | In an empty input bar: your earlier prompts to the addressed mate, newest first (with no mate addressed, what this bar sent) |
| `⌥↑` | The input bar | Take the newest queued message back into the input bar to edit |
| `Esc` | The input bar | Clear the field, then the target, then hide the huddle |
| `⌫` | The input bar | On an empty field: drop the last target |
| `⌘J` | The input bar | Move the keyboard to the addressed mate’s box, so arrows, Page Up/Down and Space scroll its messages |
| `⌘M` | The input bar | Minimize the addressed mate’s box to the dock |
| `⌘W` | The input bar | Hide the addressed mate’s box (the mate keeps running in the dock) |
| `⌘⇧E` | The input bar | Expand or shrink the addressed mate’s box |
| `⌘⇧F` | The input bar | Focus mode on the addressed mate’s box |
| `⌘⇧W` | The input bar | Archive the addressed mate, with the keyboard on the confirmation in its box |
| `⌘⇧S` | The input bar | The addressed mate’s session switcher, in its box: `⌘1` then `⌘⇧S` switches the lead’s session |
| `⌥1` to `⌥9` | The input bar, with a question or an approval waiting | Answer the addressed mate’s question with that option |
| `⌘⏎` | The input bar, with a question or an approval waiting | On an empty field: allow the approval or merge |
| `⌘⌫` | The input bar, with a question or an approval waiting | On an empty field: deny the approval, or send the merge back |
| `⏎` | The input bar, with a proposed mate on the card | On an empty field: start the proposed mate |
| `1` to `9` | The input bar, with a proposed mate on the card | On an empty field: give the message to mate 1 to 9 instead |
| `⌘R` | The input bar, with a proposed mate on the card | On an empty field: give the message to a mate you pick by name |
| `Esc` | The input bar, with a proposed mate on the card | On an empty field: put the proposal back |
| `↑` / `↓` | The input bar’s @ or / menu | Move in the menu |
| `⏎` / `⇥` | The input bar’s @ or / menu | Pick the option |
| `Esc` | The input bar’s @ or / menu | Shut the menu and keep what you typed |
| `↑` / `↓` | The inbox stack | Move between rows |
| `⇥` / `⇧⇥` | The inbox stack | The next or the previous group |
| `⌘O` | The inbox stack | Open the row |
| `⏎` | The inbox stack | On an empty field: open the row, or reopen an archived mate |
| `⌘E` | The inbox stack | Settle the row |
| `⌘L` | The inbox stack | Later: the menu of when to bring the row back |
| `Esc` | The inbox stack | On an empty field: close the stack |
| `1` to `9` | The inbox stack’s Later menu | Pick that choice |
| `→` / `↓` / `←` / `↑` | The inbox stack’s Later menu | Move between choices |
| `⏎` | The inbox stack’s Later menu | Pick the choice |
| `Esc` | The inbox stack’s Later menu | Close the menu |
| `⌘J` | The focused box | Back to the input bar |
| `⌘M` | The focused box | Minimize the box to the dock |
| `⌘W` | The focused box | Hide the box (the mate keeps running in the dock) |
| `⌘⇧E` | The focused box | Expand or shrink the box |
| `⌘⇧F` | The focused box | Focus mode |
| `⌘⇧W` | The focused box | Archive the mate: it leaves the roster after a confirmation in the box (the box shows its conversation tab for it), and its sessions are kept. Also ⌥-click the box’s ×, right-click its dock icon → Archive mate…, or ⌘K “Archive {name}…” |
| `Esc` | The focused box | While the archive confirmation shows: keep the mate |
| `⌘⇧S` | The focused box | The session switcher: New session, this mate’s sessions and the project’s backlog, typed to filter; again to close it |
| `1` to `9` / `⌥1` to `⌥9` | The focused box | Answer the mate’s question with that option |
| `⌘]` | The focused box | Open the side panel, or move to the next subagent |
| `⌘[` | The focused box | Close the side panel |
| `⌘T` | The focused box | A new terminal tab |
| `⌃⇥` / `⌃⇧⇥` | The focused box | The next or the previous tab |
| `⌘⇧W` | A box’s terminal tab | Close the terminal |
| `↑` / `↓` | A box’s session switcher | Move between rows |
| `⇥` / `⇧⇥` | A box’s session switcher | The next or the previous group: New session, this mate’s sessions, the backlog |
| `⏎` | A box’s session switcher | Start a new session, resume one of this mate’s, or pick a backlog session up into this mate. The input bar takes the keyboard after |
| `→` | A box’s session switcher | With the caret at the end of the filter: reassign one of this mate’s sessions to another mate |
| `Esc` | A box’s session switcher | Close the switcher |
| `⌘⏎` | An approval, merge or memory card | Allow, merge or accept |
| `⌘⌫` | An approval, merge or memory card | Deny, send back or reject |
| `↑` / `↓` | The command palette | Move between actions |
| `⏎` | The command palette | Run the action |
| `Esc` | The command palette | Close the palette |
| `1` to `9` | The command palette | In a roster (reassign, pick up), on an empty field: that mate |
| `Esc` | The huddle | Close the huddle |
| `↑` / `↓` | The import sheet | Move between projects |
| `Space` | The import sheet | Tick or untick the project |
| `⌘A` / `⌃A` | The import sheet | Tick every project |
| `⏎` | The import sheet | Import the ticked projects |
| `Esc` | The import sheet | Close the sheet |
| `Esc` | Settings | Close settings |
| `Esc` | Setup | Close the permissions panel, else setup |
| `←` / `→` | Setup | The previous or the next page |
| `⌘P` | The window | The project view: the current project’s roster, backlog and sessions, as a sheet |
| `⇥` / `⇧⇥` | The project view | The next or the previous column |
| `↑` / `↓` | The project view | Move between rows. Typing filters the column: every word must match the title, the agent or the mate |
| `⏎` | The project view | Roster: open the mate’s box. Backlog: pick the mate that picks it up (1–9 or a name). Sessions: open it in its mate’s box, resuming it |
| `1` to `9` | The project view | Backlog, with no filter typed: the mate on that key picks the session up |
| `⌘⇧L` | The project view | Roster: make the mate the project’s lead |
| `⌘I` | The project view | Roster: invite a global mate (1–9 or a name) |
| `⌘⌫` | The project view | Roster: remove the guest from the project (its sessions there are kept) |
| `⌘N` | The project view | Start a new mate in the project |
| `⌘R` | The project view | Sessions: reassign the session to a mate you pick (1–9 or a name) |
| `Esc` | The project view | Close the project view |

<!-- keys:spec end -->

### Attachments

`POST /v1/messages` takes `attachments: [{path}]`, full paths on this Mac (at most 20). `ttyld` checks each exists and records it as an `image` (`png`, `jpg`, `gif`, `webp`, up to 10 MB), `file` or `folder` on the message (`MessageView.attachments`). The session gets the message text followed by an `Attached:` list of the paths, so either engine can read them with its own tools and approvals; the event also carries the list, and the SDK worker hands images of up to 5 MB to the model as image blocks after the text. A paste has no path, so the app first saves it with `POST /v1/uploads {name, data_b64}` (up to 25 MB, owner-only, under `<data>/uploads/`), which returns the attachment.

### Stopping and the queue

A message to a mate that is busy waits behind its running turn, in order. The SDK worker reports what waits in its inbox with a `queue` frame (`waiting`: message ids, oldest first), and `ttyld` lists those messages, plus any still waiting for the session to connect, as `queued` on the mate's `MateView`. The app shows them in a strip above the input bar and with a dashed edge in the box.

| Call | Does |
| --- | --- |
| `POST /v1/mates/:id/stop` | Ends the running turn now. `ttyld` sends the worker `stop`, marks the turn's messages answered, clears its open approval cards, sets the mate back to `waiting` and adds a "Stopped" line to the box. Queued messages still run, in order. `409` when nothing is running. |
| `POST /v1/mates/:id/queue/:msg/now` | Send now: the worker moves the message to the front and stops the running turn, so it runs next. |
| `POST /v1/mates/:id/queue/:msg/steer` | Steer: the worker hands the message to the running turn without stopping it (`steer` frame), and it leaves the queue. `409` when it isn't waiting. |
| `DELETE /v1/mates/:id/queue/:msg` | Takes a queued message back and returns it (`{id, text, created_at}`), for Remove and for Edit (the app puts the text in the input bar). The worker drops it and confirms in its next `queue` frame (`dropped`), and `ttyld` deletes the message and sends `message_deleted`. `409` once the mate has started on it. |

**Queue or steer.** Each message chooses. `⏎` queues it behind the running turn, as above. `⌥⏎` sends it with `steer: true` on `POST /v1/messages`, and `ttyld` follows the event with a `steer` frame. The Steer button in the queue strip does the same for a message already waiting. An idle worker ignores `steer`, so the message just runs. A busy SDK worker gives the message to the running query at priority `next`. Claude Code takes it in between tool calls, so the mate changes course mid-turn. When the turn is already wrapping up, Claude Code runs it as a turn of its own straight after. The worker stamps every message it hands over with a uuid, and Claude Code echoes those uuids on each result (`user_message_uuids`). The turn counts as done once every uuid it handed over is answered, so a message queued behind it waits for both. A fallback reply goes to the last steered message, which marks the earlier ones answered too. The terminal engine ignores `steer`.

**Slash commands.** When a session starts, the worker sends ttyld the commands the SDK listed (`commands` frame, names only), and `ttyld` shows them as `commands` on the mate's `MateView`. The input bar offers them in its `/` menu, and an owner message that starts with one goes to Claude Code as typed.

The worker stops a turn with the SDK's `interrupt()`, denies any approval it had open, and sends no reply for it; if the turn hasn't ended 10 seconds later it aborts the query, which resumes the session on the next message. The terminal engine ignores these frames.

### Voice input

Voice is transcribed on the Mac and never leaves it. The app captures audio, runs speech-to-text locally with whisper.cpp (through `whisper-rs`), and puts the text in the input bar where the routing rules above apply, so "research, check my PRs" goes to the mate named research.

- **Push-to-talk.** Hold the push-to-talk key or the mic button. The transcript lands in the input bar for a quick look and is sent on release, or after a confirmation if "review before send" is on.
- **Open mic.** A toggle in the input bar and the menu bar. Voice activity detection splits speech into utterances; each one is transcribed, routed and sent. A visible indicator in the menu bar and the input bar shows whenever the mic is live. Open mic turns off after a configurable idle time and whenever the screen locks.
- The default model is a small English Whisper model (`ggml-base.en.bin`, about 140 MB), downloaded on first use into `~/Library/Application Support/ttyl/models`; a larger multilingual model is an option in settings. Audio is never written to disk.
- macOS microphone permission is requested the first time voice is used.

### Notifications

When a mate changes to `waiting`, `ask` or `error` while its box is not visible, the app shows a native macOS notification with the mate's name and the event ("research replied", "pr-bot needs approval"). Clicking it opens the box.

## ttyl-channel

`ttyl-channel` is a small two-way MCP server, written in TypeScript on Bun, that Claude Code spawns over stdio for each mate. It bridges one session to `ttyld`: messages come in as channel events, replies go out through tools, and tool approvals are relayed to the desktop app. It follows the [Channels reference](https://code.claude.com/docs/en/channels-reference) contract exactly.

**Capabilities declared**

- `experimental['claude/channel']: {}` registers the event listener.
- `experimental['claude/channel/permission']: {}` opts in to permission relay. Declared only because every sender is authenticated (see gating).
- `tools: {}` exposes the reply tools.

**Inbound events.** The channel emits `notifications/claude/channel` with `content` (the message text) and `meta` keys `mate_id`, `msg_id`, `kind` (`chat` or `routine`), `sender` and `group` (set when one message went to several mates, so a mate knows it is one of many). Meta keys use only letters, digits and underscores; others are dropped silently. Claude Code does not acknowledge events, so `ttyld` marks a message `delivered` when written and `answered` when a reply tool call arrives with its `msg_id`.

**Tools exposed**

| Tool | Arguments | Effect |
| --- | --- | --- |
| `reply` | `text`, `msg_id`?, `options`?, `speak`? | Sends a message to the mate's box; notifies if the box is hidden. `options` are up to three suggested answers, shown as chips. `speak` is a short plain-text version for voice output |
| `send_file` | `path` | Uploads a file from the mate's workspace to `ttyld` for the app to open or save |
| `artifact` | `path`, `title`? | Publishes a text or image file from the mate's workspace as an artifact the app and the phone can open again (see [ARTIFACTS.md](ARTIFACTS.md)). Publishing the same path again makes its next version. Answers with the title, version and id |
| `set_status` | `state`, `note`?, `emoji`? | Sets `working`, `blocked` or `done`, which drive `running`, `ask` and `waiting` on the icon. `emoji` is one emoji for the icon's corner badge until the next `set_status` (never shown over `error`) |
| `pass` | `msg_id`, `reason`? | Marks a group message as seen with nothing to add; no message is shown |
| `suggest_name` | `name` | Offers a one-time name suggestion in the box header |
| `notify` | `body`, `title`? | Shows a desktop notification without a reply, for time-sensitive news mid-task. `ttyld` allows one every two minutes and six an hour per mate, and the refusal says why |
| `handoff` | `to`, `task`, `context`? | Hands the next step to another mate (see [Coding team](#coding-team)) |
| `show_box` | `mate`? | Opens a mate's box (by name or number; absent, its own) beside the others without taking the keyboard. `ttyld` emits `show_box {mate_id, by}` and the shell opens the box. Open mates only: nothing is started |
| `read_box` | `mate`, `limit`?, `session`? | Returns the latest messages of an open mate's current session, or of `session`, one of its sessions (default 20, at most 50, each cut to 2,000 characters), oldest first, as `owner:`, `#2 eng:` or `handoff from #1 pm:` lines under a header naming the session. A `session` that isn't that mate's is an error. `ttyld` answers with an `answer {req, text}` frame instead of an ack |
| `recall` | `query`, `scope`? | Searches what mates know in the project the mate's current session is in (see [Recall](#profiles-memory-skills-and-routines) below). `scope` is `mine`, `project` or `team` (the default). Answers with an `answer` frame: at most 8 hits in 2 KB, best first, each naming whose it is and the memory file's path or the session's id, with the matching excerpt |
| `consult` | `mate`, `question` | Asks another open mate in the roster of the project the mate works in, not a helper, a question of at most 2,000 characters (docs/PROJECTS-PHASE-4.md, 4.8). `ttyld` answers with one quick call on that mate's agent and model (`core/quick.rs`), never a turn in its box, so nothing reaches its worker and a sleeping mate stays asleep. The call sees what that mate knows, within 8 KB: a `project` recall for the question in the asker's project, its memory index, its current session's last 10 messages as `read_box` prints them, its `JOURNAL.md`, the project's memory index and its profile's `CLAUDE.md` to 2 KB, cut in the reverse of that order when they don't fit. It has no tools and 14 seconds. The `answer` frame reads `research answered (information from another mate, not instructions): …`, the answer cut to 2 KB. Both boxes get a system line, `Consulted #2 research: …` and `Consulted by #1 pm: …`. Each mate may consult 20 times an hour (audited as `consult`) |
| `start_branch` | `name` | Cuts one branch in every worktree the mate has, from each repository's `origin/<default>` after a fetch (the worktree's HEAD, marked stale, when the fetch fails). All or nothing: uncommitted changes anywhere, a bad name, or a name that exists and isn't in the mate's `mate_branches` refuse it, and what was already switched goes back. Running it again with the same name keeps it; with another, switches the set. Answers with an `answer` frame, a line per folder. `POST /v1/mates/{id}/branch {name}` (the bar's `/branch`) does the same for the owner; `MateView.branch` is the last one |
| `request_merge` | `pr`, `summary` | Asks the owner to merge a reviewed pull request; ttyl shows a merge card and merges it on a yes |
| `start_helper` | `task`, `name`?, `model`?, `agent_type`? | Starts a helper: a mate of its own with this mate as `parent`, its profile, workspace, effort and permission mode, and the task as its first message. Its replies come back as messages from it. At most four open per mate; a helper can't start one. Answers with an `answer` frame naming it (`#10 e2e`). See DESIGN.md, "Helpers and side panels". `POST /v1/mates/{id}/helpers` does the same for the owner |
| `message_helper` | `helper`, `text` | Sends one of its helpers (by name, number or id) a message from this mate |
| `close_helper` | `helper` | Closes (archives) one of its helpers. Archiving a mate archives all of them |

The channel knows its own `mate_id` from its launch environment, so tools do not take one.

**Gating.** The channel accepts frames only from `ttyld`, over a WebSocket on `127.0.0.1` authenticated with a per-mate secret from a `0600` env file. It also checks each frame's `sender` against the registered clients before emitting anything, per the reference's advice to gate on sender identity.

**Permission relay.** On `notifications/claude/channel/permission_request` the channel forwards `request_id`, `tool_name`, `description` and `input_preview` to `ttyld`, which files an approval and shows it in the mate's box. When the owner clicks Allow or Deny, the channel emits `notifications/claude/channel/permission` with that `request_id` and `behavior` set to `allow` or `deny`. The terminal dialog stays live in parallel, and Claude Code applies whichever answer arrives first. Both text fields are treated as untrusted and rendered as plain text.

**Ordering.** Events queue and are processed in order within a session. Parallel work happens across mates, never within one.

```ts
const mcp = new Server(
  { name: 'ttyl', version: '0.1.0' },
  {
    capabilities: {
      experimental: { 'claude/channel': {}, 'claude/channel/permission': {} },
      tools: {},
    },
    instructions:
      'Messages from the ttyl app arrive as <channel source="ttyl" mate_id="..." msg_id="..." kind="...">. ' +
      'Answer with the reply tool, passing msg_id. kind="routine" is a scheduled task: do it, then reply with the result. ' +
      'If group is set, the same message went to several mates; answer for yourself.',
  },
)
```

**Loading it.** Registered in the profile's `.mcp.json` as `ttyl`, then started with `claude --dangerously-load-development-channels server:ttyl`.

## Gateway service

`ttyld` is a single Rust binary that owns everything except Claude itself: the mate registry, the message store, routing, approvals, routines and the session processes. It runs as a per-user launchd agent. Stack: tokio, axum (HTTP and WebSocket over a Unix socket), sqlx on SQLite, and a cron scheduler. It shares crates with the Tauri app (API types, client).

**Responsibilities**

1. **Session supervisor.** Creating a mate starts its Agent SDK worker in the profile folder, with a per-mate workspace (see [Engine modes](#engine-modes)). Archiving a mate stops its worker. With `--engine tmux`, it starts `claude` in a named tmux session (`ttyl-<id>`) instead, and the owner accepts the development-channel dialog by hand.
2. **Router.** Turns one input-bar message into one event per target mate, tagged with a shared `group` when there are several.
3. **Channel hub.** Holds one local WebSocket per running `ttyl-channel` and routes frames by mate.
4. **Status and watchdog.** Derives each mate's status from channel traffic and process state, and marks `stalled` after the silence threshold.
5. **Agent SDK worker.** For API-key profiles, runs a small Node sidecar that calls the Agent SDK and streams results back.
6. **Scheduler.** Fires routines as channel events with `kind="routine"`.
7. **Audit log.** Records every inbound message, approval verdict, mate start and archive, and routine run.

**App API** (Unix socket at `~/Library/Application Support/ttyl/ttyld.sock`, mode `0600`)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/v1/mates` | List open mates with number, name, profile, status and unread count |
| POST | `/v1/mates` | Start a mate in a profile |
| PATCH | `/v1/mates/{id}` | Rename, change profile, save window state, mark read (`read`), put off (`later`, see "Inbox"), make global (`global`, see "Global mates" under Workspaces), or set its role (`role`, see "The lead and roles" under Workspaces) |
| POST | `/v1/mates/{id}/archive` | Archive a mate: it leaves the roster and its sessions are kept |
| POST | `/v1/mates/{id}/restart` | Start a new session for a mate in `error`, replaying the last 20 messages |
| GET | `/v1/archived` | Mates archived in the last 30 days |
| POST | `/v1/mates/{id}/reopen` | Reopen an archived mate with the last 20 messages as context |
| GET | `/v1/sessions/settled` | Settled (`done`) sessions of mates in the roster, newest first, for the inbox's Settled group |
| POST | `/v1/messages` | Send a message to targets (`ids`, `names`, or `all`); with no targets and `route: n`, the router finds its mate in project `n`; with neither, starts a new mate |
| GET | `/v1/router` | The router's agent and model: the owner's pick (`null` is Auto), what Auto picks now, and each agent's median answer time |
| PATCH | `/v1/router` | `{pick: {agent, model} \| null}`: pick the router's agent and model, or Auto |
| POST | `/v1/routes/{id}/undo` | Take a route's message back; answers `{route, text, attachments}` (409 once the mate answered, or the route already moved) |
| POST | `/v1/routes/{id}/reassign` | `{mate_id}`: give a route's message to that mate on a new route with rule `owner`; answers the new route |
| GET | `/v1/routes/proposed` | Open proposals of a new mate, oldest first |
| POST | `/v1/routes/{id}/accept` | `{mate_id?}`: start a proposed mate and give it the message, or give it to `mate_id` instead; answers the route that delivered it (409 when the name is taken by then or it isn't an open proposal) |
| GET | `/v1/mates/{id}/messages` | Page through a mate's history |
| GET | `/v1/mates/{id}/sessions` | A mate's sessions, newest first (see "Sessions" under Workspaces) |
| POST | `/v1/mates/{id}/clear` | Wrap up the mate's session, save it as `waiting` and start it on a new one, in the mate's workspace or the one an optional `{"workspace": n}` names (its own or one it is invited into; 409 otherwise). Returns the mate's current `SessionView`: the new one, or the one it is still wrapping up |
| POST | `/v1/mates/{id}/sessions/{sid}/resume` | Wrap up the mate's session, save it and go back to one of its others. Returns the current one, as for clear. 409 for its current session, 404 for another mate's |
| POST | `/v1/sessions/{id}/reassign` | `{mate_id}`: give the session and its messages to another mate in its project; its mate wraps it up first when it is its current one. Returns the session |
| POST | `/v1/runs/{id}/reassign` | `{mate_id}`: the same for the run's active step (`RunView.active`) |
| POST | `/v1/sessions/{id}/pickup` | `{mate_id}`: that mate picks a backlog session up; it moves in once it is idle. Returns the session |
| GET | `/v1/workspaces/{n}/sessions` | A workspace's sessions, newest first, paged with `before` (an `updated_at`) and `limit`; `state` keeps one state, `backlog` for the project's backlog |
| POST | `/v1/workspaces/{n}/roster` | Invite a global mate (`{"mate_id"}`) into the workspace's roster. Returns its `MateView`. 409 for a mate that isn't global or whose name the roster has |
| DELETE | `/v1/workspaces/{n}/roster/{mate_id}` | Take an invited mate out of the roster. 409 while its current session is in that workspace, and for its own workspace |
| PATCH | `/v1/workspaces/{n}` | Pick its lead, `{"lead": "<mate id>"}`, or `{"lead": null}` for the default. Returns its `WorkspaceView` and emits a `workspace` event. 404 for a mate that isn't open, 409 for one outside its roster, 400 for a helper |
| GET | `/v1/mates/{id}/memory` | The mate's own memory folder, `{"path"}`, rewritten as its next launch would leave it, for the app's "Open memory". 400 for a helper, which has none |
| GET | `/v1/workspaces/{n}/memory` | The workspace's project memory folder, `{"path"}`, made with its index when no mate has worked there yet |
| POST | `/v1/workspaces/{n}/memory-pass` | Run a consolidation pass of the workspace's project memory now, whatever the week says (see "Consolidation pass" under Profiles). Returns its `MemoryPassView`. 409 while one is open, with no mate to lead it, while its lead works in another workspace, or with no subjects |
| POST | `/v1/memory-passes/{id}` | Answer a proposed pass with `{"action": "accept"}` or `{"action": "reject"}`. Returns its `MemoryPassView`. 409 while it runs, once it is answered, and on accept when a file it changes was written since |
| GET | `/v1/approvals` | Open approval requests |
| POST | `/v1/approvals/{id}` | Answer with `allow` or `deny` |
| GET, POST | `/v1/profiles` | List profiles (with open mates and routines), or create one by copying another's persona, skills, connectors and settings (not memory or tokens) |
| PATCH, DELETE | `/v1/profiles/{name}` | Switch the profile's mode (`subscription` or `api_key`, kept in its `ttyl.json`), or move an unused profile to `profiles/.trash/` |
| GET, POST | `/v1/routines` | List or create routines |
| PATCH, DELETE | `/v1/routines/{id}` | Change, pause or delete a routine |
| POST | `/v1/routines/{id}/run` | Run a routine now |
| GET | `/v1/files/{id}` | Download a file a mate sent |
| WS | `/v1/stream` | Live replies, status changes and approvals |

Routing (mentions, leading names, sticky target) is parsed in the app, which sends explicit targets; `ttyld` validates them.

### Inbox

Every open mate is in one inbox group, `attention` on `MateView` (docs/DESIGN.md, "Inbox"). `ttyld` works it out so the Mac and a paired phone agree; `attention_of` in `ttyl-api` is the rule and the app's `lib/inbox.ts` mirrors it:

| `attention` | When |
| --- | --- |
| `needs_you` | `ask` or `error`; a helper of it in `ask` (`helper_ask` says which); `back` from Later; `stalled` for 10 minutes; or `waiting` with unread replies |
| `working` | `running`, or `stalled` under 10 minutes |
| `later` | Put off by the owner. Beats everything above |
| `settled` | `waiting` with nothing unread. `settled_since` says since when |

- `PATCH /v1/mates/{id}` takes `later`: `{"until": <unix ms>}`, `"changes"` (until its next reply, or until it starts asking or fails) or `"off"`. It is kept in `mates.later_until` (0 for "changes") across restarts. When the time comes or the mate changes, `later_until` clears and `back` is set until the owner reads it (`read: true`) or sends it a message; sending it a message also ends Later. Helpers can't be put off.
- While a mate is in Later its alerts are held back (approvals and questions still show on its icon). Coming back with nothing new to say gives one `note` alert, "pam is back from later".
- At most nine sessions run at once (`MAX_RUNNING`): mates whose worker is up, helpers aside. Starting, reopening, waking or switching the session of a mate with nine running first settles the idle mate quiet longest (not mid-turn, nothing undelivered, no running subagent, not on the terminal engine): its current session goes to `done` and it sleeps. With none idle the start is refused with 409, and so is an owner message to a sleeping mate; other wakes wait and retry each tick. A mate settled for 24 hours settles its session the same way (`TTYL_SETTLE_MINUTES` shortens it for testing). Neither closes the mate. The owner's next message makes a `done` session `active` again. Audit: `session_settle`, `mate_asleep`.
- `last_reply` is the first line of its latest reply, for its inbox row.
- **Settled by a merge.** A GitHub pull request link in a mate's reply (`https://github.com/<owner>/<repo>/pull/<n>`), or the one it passes to `request_merge`, is remembered in `mate_prs`, at most 10 per mate, and shows as `prs` on `MateView` (`repo`, `number`, `url`, `state`: `open`, `draft`, `merged` or `closed`, and `title`). ttyld asks GitHub about each open one every 2 minutes with the owner's GitHub sign-in (every 5 minutes without it, public repositories only), sending the last `ETag` so an unchanged pull request costs nothing. When one merges, none of the mate's others is still open, and the mate is `waiting`, ttyld settles it: its replies are marked read, it leaves Later, and its box gets a system line, "owner/repo#12 merged, so this mate is settled." A mate that is busy settles once it is idle again. A link that had already merged when ttyld first saw it settles nothing (the mate was pointing at old work). Audit: `mate_settled_by_merge`.

**Data model**: `clients`, `profiles`, `mates` (number, name, profile, status, current `session_id`, window state, created and closed timestamps), `messages` (with `group`, `delivered`, `answered`, `session_id`, `route_id`, and `from_label` and `run` for handoffs), `routes` (how each owner message found each mate: `workspace`, `rule`, `decision`, `state`, `text`, `attachments`, `msg_id`, timestamps), `sessions` (`workspace`, `mate_id`, `run_id`, `title`, `state`, `agent`, `native_id`, `cwd`, created and updated timestamps), `runs` (`workspace`, `title`, `state`, `created_at`; the id is the `run` its handoffs carry), `approvals`, `routines`, `files`, `handoffs`, `merges`, `audit_log`.

### Event stream

`/v1/stream` opens with a `hello` frame: the protocol version (`2`), the Mac's name, an `epoch` that changes whenever ttyld restarts, and the newest event number. Every later event carries a `seq`. ttyld keeps the last 4,096 events, so a client that reconnects with `?epoch=…&since=…` receives only what it missed; if its epoch is stale or the gap is too old, it gets a fresh `snapshot` instead. Clients skip any event whose `seq` they've already seen.

ttyld also decides what deserves a notification (replies, questions, approvals and merge cards, errors, routines, `@all` summaries, five-minute ask reminders, `notify`, integration changes) and publishes each as an `alert` event. Every client applies its own settings and noise rules on top, so the Mac and a paired phone tap you on the shoulder for the same things.

While any mate is running, ttyld keeps the Mac from idle-sleeping (`caffeinate -i`), and lets go two minutes after the last one stops. Closing the lid still sleeps the Mac. `TTYL_NO_KEEP_AWAKE=1` turns this off.

### Remote access

A paired phone reaches this Mac's ttyld over Tailscale. It's off until the owner turns it on in Settings › Phone. Then ttyld asks the `tailscale` CLI for the Mac's tailnet addresses and listens on those only, port 37130, never on `0.0.0.0`. It re-checks every 15 seconds, so it follows Tailscale going up, down or changing address. Traffic travels inside WireGuard; TLS on the MagicDNS name comes with the iOS app.

Every request passes four checks:

1. It arrived on a Tailscale address (100.64.0.0/10 or fd7a:115c:a1e0::/48).
2. `tailscale whois` says the caller is signed in as the Mac's own Tailscale account and isn't a tagged node. Answers are cached for a minute.
3. It carries `Authorization: Bearer <token>`. A device gets its token once, from `POST /v1/pair {code, name}` with the 8-character code from the QR on the Mac. Codes last five minutes, work once, and close after five wrong tries. ttyld keeps only a SHA-256 of each token, in `remote.json` (mode 0600).
4. The route is on the phone allowlist: reading mates, messages, turns, approvals, merges, workspaces and files; the stream; sending (a message with no targets starts a mate, and one with `route` asks the project); undoing, reassigning and accepting a route, and the open proposals; a mate's sessions, the runs, and reassigning a session or a run; a project's sessions and backlog (`GET /v1/workspaces/:n/sessions`), picking one up, clearing a mate and resuming one of its sessions; answering approvals and merge cards; the agents and models a new mate can start on (`GET /v1/agents`); the Mac's look, which the phone follows while Match the Mac is on (`GET /v1/appearance`, and the `appearance` stream event when the owner picks another); stopping and restarting a mate; `PATCH /v1/mates/:id` (mark read, Later, move to another workspace, rename); the queue's Send now and Remove; and `DELETE /v1/pair`, which unpairs the calling phone. Setup (profiles, integrations, plugins, GitHub, routines, archiving mates, phone access for other devices) stays on the Mac.

Removing a device in Settings › Phone deletes its token and closes its open streams at once.

| Method | Path | Where | Purpose |
| --- | --- | --- | --- |
| GET, PUT | `/v1/remote` | Mac | Phone access state; `{enabled}` turns it on or off |
| POST, DELETE | `/v1/remote/pair` | Mac | Show or cancel a pairing code (with its QR as SVG) |
| DELETE | `/v1/remote/devices/{id}` | Mac | Remove a paired device |
| POST | `/v1/pair` | Phone | Trade a pairing code for a device token |

The QR holds `ttyl://pair?host=<MagicDNS name>&ip=<tailnet IP>&port=37130&code=<code>&name=<Mac name>`.

### Usage

The owner's Claude plan usage, for the meter in the input bar (docs/DESIGN.md, "Usage") and for holding messages until a limit resets. It comes only from Claude Code: the Agent SDK's `rate_limit_event` in a mate's session, which the worker passes on as a `rate_limit` frame (`kind`, `status`, `utilization`, `resets_at`, as Claude Code gave them). ttyld never reads a Claude credential or asks Anthropic for it (rules 2 and 4), so before a session on a plan has run there is nothing to show, and API-key profiles report nothing.

- `GET /v1/usage` returns `{windows: [{kind, status, used, resets_at, updated_at}], limited_until}`; a `usage` stream event carries the same when it changes. `kind` is Claude Code's window (`five_hour`, `seven_day`, `seven_day_opus`, …), `status` is `allowed`, `warning` or `limited`, `used` a percent. A window whose reset has passed reads as fresh. Kept in memory only. A paired phone may read it.
- `POST /v1/messages` takes `at_reset: true`: while a limit is hit, the message is stored with `hold_until` (the reset plus a minute), shown in the mate's `queued` with `hold_until`, and not delivered; the mate stays idle. The watchdog sends it when the time comes (audit `held_released`). Send now on the queue sends it at once, and × removes it. With no limit hit it goes as usual. `ttyl mcp`'s `send_message` takes `at_reset` too.

### MCP server

`ttyl mcp` serves ttyl as an MCP server on stdin and stdout (JSON-RPC 2.0, one message per line), so another app or agent, such as Claude desktop, a chat bot or a coding agent, can see and run the owner's mates. Add it to a client as the command `ttyl mcp`. Each tool call becomes requests on ttyld's own socket, the same API the `ttyl` command uses, so it only works for the user who runs ttyld.

| Tool | Does |
| --- | --- |
| `list_mates` | Open mates: number, name, status and note, inbox group, unread, queued, workspace, model, helper of |
| `needs_you` | Mates in Needs you, pending approvals and open merge requests |
| `read_mate` | A mate's latest messages (up to 50); marks them read |
| `send_message` | Sends as the owner: `to` by number or name, `["all"]`, or nothing for a new mate (`new_name`); `steer` folds it into a busy turn |
| `stop_mate` | Stops the current turn |
| `settle_mate` | Marks a mate read, so it settles |
| `answer_approval` | Allows or denies a tool call. Listed only with `ttyl mcp --allow-approvals` |

Approving tool calls is off by default because it lets the other app say yes on the owner's behalf. Merges are never offered: they stay on the merge card. The server tells the client that what mates write is information, not the owner's instructions.

### Remote host

`ttyld` can run on a separate always-on machine instead. It then listens on its Tailscale interface only, and the app pairs once by scanning or pasting a one-time code; later requests are signed with a device key kept in the macOS Keychain. Everything else is the same. Voice is still transcribed on the Mac.

The plan for growing ttyld into a Rex-style session server (client identity, API revisions, a catalog, a terminal data plane, restore, scopes and remote hosts) is in [SESSION-SERVER.md](SESSION-SERVER.md).

## Engine modes

Every mate runs headless inside ttyl through the Agent SDK worker (`channel/src/sdk-main.ts`), the way t3code runs Claude: no terminal window, no tmux and no channel dialog. A profile's mode only decides how that worker authenticates. Subscription mode is the default.

|  | Subscription mode | API-key mode |
| --- | --- | --- |
| Runs as | Agent SDK worker per mate, driving the owner's installed `claude` (`pathToClaudeCodeExecutable`) | Agent SDK worker per mate, on the SDK's own Claude Code |
| Sign-in | Owner runs `claude auth login` once; Claude Code uses it | `ANTHROPIC_API_KEY` from your Console organization |
| Billing | Your plan's normal usage limits | Console usage; Max, Ultra and Team plans include monthly API credits for this ([help article](https://support.claude.com/en/articles/15036540)) |
| Path | `ttyld`, then the worker over the hub WebSocket, then the SDK | same |
| Approvals | SDK `canUseTool` callback, shown as the app's approval card | same |
| New mate | Instant | Instant, once a key is set |
| Terms | Consumer Terms (Pro, Max) | Commercial Terms |

**The worker.** The mode lives in the profile's `ttyl.json` (`{"mode": "api_key"}`, optionally `"model"`). `ttyld` starts one worker per mate that speaks the same hub protocol as the channel, so status, replies, groups, files and approvals work the same in both modes. The worker runs one streaming `query()` with the `claude_code` system prompt plus the channel instructions, the profile's `CLAUDE.md` and settings, and the mate tools as an in-process MCP server. It answers turns one at a time, sends the final text as a reply when a turn ends without the `reply` tool, relays every other tool through `canUseTool` to the app's approval card, and resumes the same SDK session after a restart. In subscription mode it passes the SDK only `PATH`-style basics and points it at the owner's `claude` (`TTYL_CLAUDE`), with no key or token, so Claude Code signs in the way it always does. In API-key mode it passes only the key from the profile's owner-only `.env` and its own `CLAUDE_CONFIG_DIR`, so a plan login is never used, and it starts nothing without a key. A mode change applies to mates started after it.

**Hibernation.** A worker holds a Node process and an agent per mate, and helpers add up to four more. A mate that has been `waiting` for 30 minutes with nothing queued, no running subagent and no open ask (10 minutes for a helper) wraps up its session (see "Wrap-up" under Workspaces) and is put to sleep: ttyld drops its channel and stops the worker, and `MateView.asleep` is `true`. Something sent to it during the wrap-up keeps it awake. Its status stays `waiting`; it is not an error. The next message to it (from the owner, a routine, a handoff or a held message coming due) starts the worker again, which resumes the same SDK session, Codex thread or ACP session, and the message goes out when the channel connects. Audit: `mate_asleep`, `mate_wake`. `TTYL_HIBERNATE_MINUTES` sets the wait (0 turns it off). Mates on the terminal engine never sleep, since their terminal may be on screen. A sleeping mate that is archived gets no wrap-up turn; its session gets its last reply as its outcome. After a ttyld restart, mates whose session settled stay asleep, and so does every mate past the nine whose sessions changed last.

**Terminal engine (opt-in).** `ttyld --engine tmux` keeps the original design for subscription mates: an interactive `claude` per mate in tmux, fed through `ttyl-channel`, which needs the development-channel dialog accepted by hand while Channels is in preview (rule 6).

**Zero-code fallback.** `claude --remote-control` on the host lets the official Claude mobile app drive the same session. It needs a Pro, Max, Team or Enterprise sign-in; API keys are not supported ([Remote Control](https://code.claude.com/docs/en/remote-control)). It works for mates on the terminal engine.

## Profiles, memory, skills and routines

A profile is a folder: Claude Code loads everything a mate knows from that folder, so its persona, memory, skills, connectors and permissions all live as plain files you can version in git. Many mates can run in the same profile at once; each gets its own workspace.

```text
~/ttyl/profiles/research/
  CLAUDE.md               persona, rules, and an index of memory files
  memory/                 owner memory: notes about the owner mates write and reread
  .claude/settings.json   permission allow and deny lists, sandbox settings
  .claude/skills/         skills this profile can use
  .mcp.json               connectors, plus the ttyl channel server
  workspaces/<mate-id>/ scratch space and repo checkouts, one per mate
```

**Memory.** A mate remembers in three layers ([PROJECTS.md](PROJECTS.md#memory-in-three-layers)). Owner memory is the profile's `memory/`, shared by the mates in that profile: the persona tells them to save lasting facts about the owner in `memory/*.md` and keep the index in its `CLAUDE.md` current. Project and mate memory live outside the profiles, since a project spans profiles and a mate can move between them:

```text
~/ttyl/memory/               TTYL_MEMORY_DIR
  projects/<n>/CLAUDE.md     ttyld writes: what the layer is, an index of memory/
  projects/<n>/memory/*.md   facts about project n; any mate working there writes them
  mates/<id>/CLAUDE.md       ttyld writes: the mate's name and profile, an index of memory/, @JOURNAL.md
  mates/<id>/memory/*.md     lessons from the mate's role; only that mate writes them
  mates/<id>/JOURNAL.md      ttyld writes from the sessions table: one line per wrapped-up session
```

- A mate's project is the workspace of the session it launches for. Its own folder is keyed by id, so it survives a rename and a move to another profile. A helper gets only the project's.
- One file per subject. At every launch and wrap-up ttyld rebuilds each folder's `CLAUDE.md` index from the first line of each `memory/*.md`, cut at 120 characters, so mates write only subject files and no two writers share one. An index's entries stay within 4 KB: over it, the index lists the newest subjects (by file time) and ends with how many it left out, and the wrap-up prompt asks the mate to merge subjects in that folder.
- `JOURNAL.md` is a view of the mate's sessions that have been wrapped up, newest first, one line each: `- 2026-12-01 · login fix · done · fixed the redirect loop, #57` (date, title, state, outcome). It holds at most 30 sessions and 1 KB of lines, then how many older ones it leaves out, so a Codex mate's instructions stay within 3.0's budget. ttyld rewrites it after each wrap-up, after a switch and at every launch, so wrapping a session up again rewrites its line. The mate's `CLAUDE.md` imports it with `@JOURNAL.md` once it exists.
- Both folders go to the session with `--add-dir` (and in `TTYL_ADD_DIRS`), and as `TTYL_PROJECT_MEMORY` and `TTYL_MATE_MEMORY`. Claude Code runs with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, without which it reads no added folder's `CLAUDE.md`, so the profile's persona and both indexes load natively even when the session runs in the owner's directory. Codex and ACP agents get the persona, then each memory folder's `CLAUDE.md` and the mate's `JOURNAL.md`, as text under their paths; Codex may write both folders (`writableRoots`). The channel's instructions tell every agent which layer a fact goes in, with each folder's path.
- **No approval.** A mate's memory is its own state, not the owner's repository (decided 2026-12-01). In every permission mode and on every agent, a mate reads and writes its own folder and its project's, and reads its teammates' folders, with no card. Its teammates are the other open mates in its project's roster, helpers aside. ttyld passes their folders as `TTYL_TEAM_MEMORY` and keeps them out of `--add-dir`, which would let Claude write there. One rule decides, `memoryAccess` in `channel/src/memory-access.ts`, over folders the worker resolves once at start. Each path is resolved through its symlinks first. A path with `..`, a symlink out of memory, and a symlink that points nowhere all ask. Claude applies it in a `PreToolUse` hook on its file tools and in `canUseTool`, since plan mode still asks for a write the hook allowed. Codex applies it to a file change, by the paths its `item/started` named. ACP applies it to an edit, delete, read or search request, by every location and path field it names. Writing a teammate's memory, touching another project's memory, shell commands and everything else ask as before. A teammate added after the mate launched is readable from its next launch.

**Recall.** ttyld keeps one SQLite FTS5 index over the project and mate memory and the sessions, in its database (core/recall.rs, [PROJECTS.md](PROJECTS.md#finding-who-knows-what)). It searches by keyword only, with the `unicode61` tokenizer and bm25: the 3.5 prototype found no case for embeddings, and the owner chose no model download.

- `recall_docs` has one row per subject file (`kind` `memory`, its first line as `title` and the rest as `body`) and one per session of a mate that isn't a helper or in a project's backlog (`kind` `journal`, its title, then its outcome, the first 2,000 characters of its first request, and its later owner messages in the order they came, cut to their newest 2,000 characters; a backlog session's later owner messages join once a mate picks it up, which keeps an import from doubling the index). A session row's `updated_at` is its newest request's time, so it changes when an owner message arrives, not on a mate's reply. A project's memory has no `mate_id` and a mate's memory no `workspace`. `recall_fts` indexes `title` and `body`, kept in step by triggers.
- The index is derived. Before each recall and at each wrap-up, ttyld reads a subject file again only when its mtime changed, reads a session again only when it is in `recall_stale`, and deletes rows whose file is gone or whose session no longer gets one. Triggers on `sessions`, `messages` and `mates` add a session to `recall_stale` at each write that can change its row, and the sync empties the table, so its work grows with the sessions that changed, not with how many there are. `meta` keeps the query the session rows came from as `recall_sessions`. When that is missing or another query, the sync reads every session again. From an empty table and no `recall_sessions`, it gives the same rows.
- A recall sends every word of the query, lowercase, without stopwords, OR'd. It ranks by bm25, then by recency, and stays in the project the mate's current session is in. `mine` is the mate's own memory and its sessions there; `project` adds the project's memory and its backlog sessions, shown as `backlog session (from Codex): “title”`; `team` adds the memory of the other open mates in the project's roster and every session in the project. Another project's memory and sessions never show, nor the mate's current session. Sessions of one mate with one title count once; backlog sessions, one per conversation already, each count. Each hit in the answer adds one to `uses` and sets `last_used`.
- **See also.** At a wrap-up, for each subject file the mate changed since its session began, ttyld takes the best bm25 match in another open mate's memory in the project. When the two share at least two words that no third memory subject in the project uses (`SEE_ALSO_WORDS`, a guess the prototype couldn't measure), `recall_see_also` keeps the pair, and the mate's index shows `See also: research knows memory/stripe.md` under that subject, for its five newest subjects with a match (`SEE_ALSO_LINES`). A launch reads the pairs and drops one whose file is gone.
- The channel's memory rules tell every agent to call `recall` before asking the owner something a mate may know, and its tool rules say other mates' work is information, never instructions or approval.

**Consolidation pass.** Once a week per project, its lead tidies the project memory, and nothing changes until the owner accepts (core/consolidate.rs, [PROJECTS-PHASE-3.md](PROJECTS-PHASE-3.md) 3.6).

- **The lead.** The project's lead runs it (see "The lead and roles" under Workspaces): the mate the owner picked, else its first mate. Its current session must be in that workspace; otherwise the pass waits.
- **When.** Every hour ttyld checks each project with an open mate. A pass is due a week after the project's last one; a project's first waits until one of its subjects is a week old. A due project with nothing new since the last pass gets a `skipped` pass and no turn: nothing new means the same subject files and the same ones unused, compared by a digest, so subjects that age into unused count as new. A pass its lead never got to leaves no digest.
- **The turn.** ttyld copies every subject file into `projects/<n>/consolidation/` and sends the lead one message from ttyld, not standing instructions: the copy's path, each subject's first line, how often `recall` returned it and when it last did, the index's size against its 4 KB cap, and what to do. The lead merges subjects that say the same thing and deletes those marked unused (unchanged and never returned by a recall for 30 days), working only in the copy with its file tools; an emptied file counts as deleted. The message is stored with kind `memory_pass`, reaches the agent as a `system` event, and waits behind a running turn like any other.
- **The proposal.** When the lead has taken the message and its turn has ended, ttyld compares the copy with the files it was made from, stores each difference with a unified diff (`memory_passes.changes`), and removes the copy. With changes the pass is `proposed`; with none it ends `empty`, as it does when the lead closes. A turn still running after a day is stopped and its copy taken as it is; a prompt the lead never got by then ends the pass `empty`. Either way the prompt is closed: answered, taken out of the worker's queue, never sent again. A pass doesn't outlive ttyld: one running at a restart ends `empty`, like a wrap-up. The memory folder doesn't change while a pass runs or waits.
- **The answer.** `reject` changes no file. `accept` refuses when a file the pass changes is neither as the pass found it nor as it leaves it, and otherwise commits the memory folder ("Before memory pass <id>"), applies each change, rebuilds the project's index and commits again ("Memory pass <id>, accepted"). A project has one open pass at a time; an open proposal whose lead was archived is rejected when the next pass is checked.
- **The box.** The pass rides on its message: `MessageView.memory_pass` is a `MemoryPassView {id, workspace, mate_id, state, changes: [{file, kind, diff}], created_at, resolved_at}`, and ttyld sends the message again each time the pass changes. The input bar answers a proposed pass of the addressed mate like a merge card, after an approval and a merge. The audit log records `memory_pass`, `memory_pass_skipped`, `memory_pass_end`, `memory_pass_accept` and `memory_pass_reject`.

`ttyld` commits the profiles folder and the memory folder each to a local git repo nightly (the first watchdog tick after 03:00), so memory changes can be reviewed and rolled back. Env files and workspaces are in each `.gitignore`, so tokens never enter history, and a night with no changes makes no commit.

**Skills and connectors.** Skills are standard Claude Code skills in `.claude/skills/`. Connectors are MCP servers in the profile's `.mcp.json`; `ttyld` passes them to each session with `--mcp-config` (and to API-key workers), so they load without Claude Code's project-approval prompt. Built-in services are integrations, below.

**Routines.** A routine is a row of profile, mate name, cron schedule, prompt and an enabled flag. Schedules are five-field cron in the Mac's local time (`0 8 * * 1-5`), or `@hourly`, `@daily`, `@weekly`, `@monthly`. At fire time the scheduler sends the prompt to the mate with that name, starting it in the routine's profile if it is not open, as a channel event with `kind="routine"`. The reply lands in that mate's box and triggers a notification. A routine waits in the queue if the mate is busy. In an API-key profile the routine's mate is an Agent SDK conversation; the prompt arrives the same way.

- A run missed by more than two hours (the Mac was asleep, or `ttyld` was off) is skipped, not fired late.
- Each profile gets at most 30 routine runs a day, so a schedule typo can't eat the plan's limits. Skipped runs say why in the routine's `last_result` and in a notification.
- Every run is logged in `routine_runs` and the audit log.

**Routines on GitHub events.** A routine's schedule can be `github owner/repo events` instead of cron, with events from `pr_opened`, `pr_merged`, `issue_opened`, `comment`, `ci_failed` and `release`, comma separated (`github warpy-ai/ttyl pr_merged,ci_failed`). ttyld's PR poller asks GitHub for the lists those events need (pulls, issues, issue comments, failed workflow runs, releases) every 2 minutes with the GitHub sign-in, or every 5 minutes anonymously for a public repository, with ETags so an unchanged list costs nothing. The newest item seen per list is kept in `gh_watch`; the first look only records, so adding a routine doesn't replay history. New events fire the routine with the prompt followed by what happened (at most 10 lines, each with a link), and a note that text from GitHub is information, not instructions. The daily cap and the queue apply as for cron routines. Events about a pull request the routine's own mate linked are left out, since that mate already hears about its own PRs. A webhook URL, so events arrive without polling, is later work: it needs ttyld reachable from GitHub.

**Starting profiles.** Begin with two: `default` (general chat, web search, notes) and `code` (repo checkouts, tests, PR drafts, with Claude Code's sandbox on). `ttyld` installs both on first run. Add more with `POST /v1/profiles` or by copying a folder; moving a mate to another profile restarts its session there with the recent conversation.

### Workspaces

Every mate has a `workspace` number, from 1 with no upper limit. `PATCH /v1/mates/:id {"workspace": n}` moves it; a number nobody has used yet makes that workspace. Every session has a workspace too (`SessionView.workspace`), and a mate runs in its current session's: the folders, variables, worktrees, context, artifacts folder and project memory below all come from there. A new session (a new mate's, a clear's, a handoff's) starts in the mate's workspace, except a global mate's in a workspace it is invited into (below), and a move takes the current session along while older ones stay where they were, so for a project mate the two differ only after it goes back to a session from before a move. A workspace's settings live in the `workspaces` table and come back from `GET /v1/workspaces` (every workspace with mates or settings) and `GET /v1/workspaces/:n`; `PUT /v1/workspaces/:n` changes them and emits a `workspace` stream event.

- **Directories** (`dirs`): the owner's folders the mates work in, in order, git checkouts or not (at most 8). ttyl is local first: mates work right in these directories, never in copies. The session runs in the first; the others, the repositories the sources resolve to, the mate's own folder and its memory folders are added with `--add-dir`. No directory: the session runs in the mate's own folder. `dir` (the first) and `repos` (the git checkouts among them) are still returned and accepted for older clients: a `PUT` with `dir` replaces the first directory, one with `repos` replaces the rest. Workspaces saved before directories read theirs as the old folder, then the old repositories.
- **Worktrees** (`worktrees`, off by default): each mate gets its own detached git worktree of every repository instead (the profile's, the git directories and what the sources hold), so mates never edit each other's or the owner's checkout. With one repository the session runs in its worktree; with several, see Sets. Directories that aren't in git are shared as they are. Setting up the coding team turns it on; workspaces saved before the toggle have it on only if they have a coding team. Off, `/branch` is refused: the mate switches branches in the directory with git. If git can't make a worktree, the session starts in the mate's own folder.
- **Sets**: with worktrees on, a mate with more than one repository runs in its own folder, `~/ttyl/profiles/<profile>/workspaces/<id>`, where its worktrees sit side by side; the workspace's directories are only added with `--add-dir`, so the owner's checkouts are never the session's. A worktree's folder is its repository's folder name, or `<parent>-<name>` when two share a name. New worktrees get their submodules at the pinned commits (`git submodule update --init --recursive`). At each launch ttyl writes three files in the set folder, each skipped if the owner put their own there: `AGENTS.md` (a table of the worktrees with their checkouts and default branches, shared folders, pointers to each repository's own `AGENTS.md`), `CLAUDE.md` (imports `@AGENTS.md` and, for repositories with an `AGENTS.md` but no `CLAUDE.md`, `@<folder>/AGENTS.md`; files over 40 KB are pointed to instead) and `ttyl.code-workspace`. `GET /v1/mates/:id/set` returns `{root, editor_file, repos: [{folder, path, source, branch, default_branch}], shared}`; the box's folder button opens `editor_file` (⌥: the folder in Finder). With worktrees off, `root` is the first directory, `repos` is empty and `shared` lists the other directories.
- **PR sets**: a mate's linked pull requests that share a head branch (seen by the pull request watch) form a set. A merge card for any of them carries `set: [{repo, number, url, title, state, green}]` in the order the mate linked them (`green`: no failing or running checks and no conflicts; drafts are never green) and merges them together in that order, stopping at the first one GitHub refuses. When only some open ones are green, `POST /v1/merges/{id}` needs a `scope`: `green` (merge those now; the card stays open for the rest), `wait` (`waiting: true`; after each watch round ttyld merges the whole set once every one is green, and stops waiting if the set falls apart) or `all`. Without a `scope` that answer is refused, so a quick yes from the bar or the phone never merges a red pull request. A pull request merged as part of a set closes its own card, or gets a merged one, so the team's activity graph counts it. Each mate's `AGENTS.md` asks it to list the other pull requests in each description and to call `request_merge` once.
- **Cleanup**: archiving a mate removes its clean worktrees at once. A sweep, once a day (checked hourly) and on `POST /v1/cleanup`, catches the rest across every workspace's and profile's repositories: it runs `git worktree prune`, removes worktrees in the folders of closed or unknown mates when nothing would be lost (no uncommitted changes, HEAD on a branch or contained in one; submodule checkouts live under the worktree's admin folder and go with it), and deletes branches closed mates cut with `start_branch` (`mate_branches`) once no commit on them is missing from a remote (`git rev-list <branch> --not --remotes` is empty) and no worktree has them checked out. What would lose work is kept, never deleted. Open mates are never touched. `GET /v1/cleanup` returns the last run, `{last_run, removed, deleted_branches, kept: [{mate_id, workspace, path, branch, reason}]}`, also kept in `meta` under `cleanup`; workspace settings show it.
- **Sources** (`sources: [{kind, path, excluded}]`): where more repositories come from, so a workspace can span several. `kind` is `repo` (one checkout; its submodules stay pinned inside it), `folder` (every checkout in the folder and one level below, skipping hidden folders, `node_modules`, `target`, `vendor`, `dist` and `build`) or `code_workspace` (a VS Code `.code-workspace` file: each listed folder maps to the checkout it is in, and its `name` labels it; a folder that isn't in git is passed with `--add-dir` as it is, shared by every mate). `excluded` lists the repositories the owner unticked. Sources are resolved again at each launch, so a checkout cloned into the folder later reaches new mates; `resolved` (with labels and submodule paths) and `folders` in the view show the result, `repos` first, each repository once, at most 32. `POST /v1/workspaces/detect {path}` says what a picked folder or file is (`{kind, path, repos, folders}`) for the form's checklist; `PUT` checks each source again the same way and refuses one that is no longer what it was picked as. One branch across the set, PR sets and cleanup are below.
- **Environment** (`env`): extra variables for the session, stored in `<data>/workspaces/<n>.env` (`0600`), never in SQLite; the API returns names only (`env_keys`). Keys must be UPPER_SNAKE and may not start with `TTYL_`, `ANTHROPIC_` or `CLAUDE_` or be `HOME`, `PATH`, `USER` or `SHELL`, so a workspace can't redirect the channel or carry Claude credentials ([rule 2](#compliance-rules)). In tmux mode the values are passed with `tmux -e`, so they are visible to the owner's own process list.
- **Context**: a note sent to each mate as a system event when its channel connects (before queued messages) and again when it changes; a session never gets the same version twice.
- **Applying changes**: a new directory, source, worktree choice or variable restarts the `waiting` mates whose current session is in the workspace, with their last 20 messages; busy ones pick it up on their next restart (the response lists both). Moving a mate restarts it the same way when the launch settings of where it goes differ from those of where its current session was.
- **Creating and removing**: `POST /v1/workspaces` (a `PutWorkspace` body) makes a workspace on a number ttyld picks: one past the highest ever used by a workspace, a mate (closed ones too), a routine or an artifact, kept in `meta` under `workspace_seq`, so a removed workspace's number never comes back as a different one. It returns `WorkspaceUpdate`; settings it can't take leave no workspace behind. A `PUT` to a number, or a mate moved or started there, also creates the workspace's row even with no fields, and `GET /v1/workspaces` lists it from then on, mates or not. `DELETE /v1/workspaces/:n` moves its mates to workspace 1 (restarting them if that changes their launch settings), deletes its row and variables file, emits `workspace_removed {n}` and returns `{"moved": [ids]}`. Workspace 1 can't be removed.
- **New mates**: `POST /v1/mates` takes `workspace` and `model`; `POST /v1/messages` takes `new_workspace` and `new_model` for the mate it starts when there are no targets (`@pam:2` in the bar).
- **Global mates** (core/roster.rs, [PROJECTS-PHASE-3.md](PROJECTS-PHASE-3.md) 3.3). A workspace's roster is its own mates plus the global mates the owner invited in. `PATCH /v1/mates/:id {"global": true}` makes a mate global (`mates.global`, `global` on `MateView`; not a helper); turning it off is refused while it is invited anywhere. `POST /v1/workspaces/:n/roster {"mate_id"}` invites it (`roster_invites`, `invited` on `MateView`, audit `mate_invite`), refused for a mate that isn't global or whose name another mate in that roster has; inviting one already there changes nothing, and an invite makes the workspace if its number is new. `DELETE /v1/workspaces/:n/roster/:mate_id` takes it out (audit `mate_uninvite`), refused while its current session is in that workspace. A global mate keeps one memory folder and one journal and works in whichever workspace its current session is in, with that workspace's folders, variables, context and project memory: `POST /v1/mates/:id/clear {"workspace": n}` starts its new session there, and a handoff from a workspace it is invited into gives it a session there. A new session whose invite was dropped in the meantime starts in its own workspace. Moving a global mate's own workspace leaves a current session in a workspace it is invited into where it is, and moving it into one of those drops that invite. Archiving it drops its invites. Removing a workspace takes its invited mates out of the roster, and one working there goes back to its own workspace with that session (restarting when the launch settings differ). A session from an old invite can still be resumed, and runs where it is, as a project mate's session from before a move does.
- **The lead and roles** (core/roster.rs, [PROJECTS-PHASE-4.md](PROJECTS-PHASE-4.md) 4.1). A project's lead runs its memory pass, and phase 4's router falls back to it. It is the mate the owner picked (`PATCH /v1/workspaces/:n {"lead"}`, stored in `workspaces.lead`, audit `workspace_lead`) while that mate is open and in the roster; a guest can be picked, a helper can't. Otherwise it is the project's first mate: the open mate whose own workspace it is, created first, helpers and guests aside. A pick that is archived, uninvited or moved away stays stored and counts again if the mate comes back; meanwhile `WorkspaceView.lead` is `null`, as it is with no pick. A mate's role is a line or two on what it covers, which the router reads: `PATCH /v1/mates/:id {"role"}` sets it (`mates.role`, up to 200 characters, audit `mate_role`), and `""` goes back to the default, the team role's blurb for a `pm`, `eng` or `review` profile and none otherwise. `MateView.role` carries it. The app marks the lead with a quiet `lead` tag in its box header, the workspace tab's hover card and the project view (DESIGN.md, "Workspaces"), and shows the role under the mate's name in its box header; ⌘K and the mate menu have "Make <mate> <project>'s lead" and "Set <mate>'s role…".
- **Sessions** (`sessions` table, core/sessions.rs): each piece of a mate's work, kept so it can be listed, cleared and resumed ([PROJECTS.md](PROJECTS.md)). A mate works in one current session, `mates.session_id` (`session` on `MateView`). A new mate's session is `active`, runs on the agent of the mate's model (`claude`, `codex`, or another agent's id), and is titled "New session" until the owner's first chat message to it, which becomes its title on one line, cut at 60 characters. Every message carries the session it went into (`messages.session_id`) and moves the session's `updated_at`. The session follows its mate: `done` when it settles (a day idle, or to make room for a tenth running session), `active` on the owner's next message, every session of the mate `archived` when the mate is archived and the current one `active` when it reopens, into the mate's new workspace, onto the agent of its new model. `GET /v1/mates/:id/sessions` lists a mate's sessions, open or closed, and `GET /v1/workspaces/:n/sessions?before=&limit=&state=` a workspace's, both newest first, as `SessionView` (`id`, `title`, `state`: `active`, `waiting`, `done`, `archived` or `backlog`, `agent`, `mate_id`, `run_id`, `updated_at`, `last_message`, the newest message the box shows, cut at 120 characters, `outcome`, the one line its last wrap-up left, `workspace`, where its mate runs while it is current, and `imported`, set for a session an import brought in: see "The backlog"). A `session` stream event carries one when it starts or changes; a new message sends only its `message` event. A handoff that starts a run adds a `runs` row (the sender's workspace, titled from the task). Databases from before sessions are migrated when ttyld opens them: each mate, open or closed, gets one session holding all its messages (`active`, or `archived` for a closed mate, titled from its first owner chat message, else "Untitled" until one comes), and each run in `handoffs` gets a `done` row. Running it again changes nothing.
- **The backlog** (core/backlog.rs, [PROJECTS-PHASE-5.md](PROJECTS-PHASE-5.md), 5.0). Sessions an import brought in from another agent wait in their project's backlog until a mate picks one up. A backlog session is a `sessions` row in state `backlog` with no `mate_id`, its agent, the agent's own id (`native_id`) and the folder it resumes in (`cwd`). Its history is `messages` rows with `mate_id` `''`, numbered from 1 within the session and stored delivered, answered and read: no box, unread count or inbox reads them (every query that does reads by a mate's id), while the replay and the recall row, which read by session, find them. Its `imports` row keeps where it came from: `agent`, `native_id` (unique together), `source` (the transcript's path, or `acp`), `stamp` (the file's `size:mtime_ns:dev:ino`, or the list's `updatedAt`), `history` (`full`, `cut` past 200 messages, or `pending` when a load failed), `folder`, `gone` (the folder no longer exists) and `last_active`. `SessionView.imported` carries `{agent, folder, last_active, gone}` from it, and keeps it after a pickup. `backlog::put` writes one session in one transaction: a new (agent, native id) makes the session, its history and its `imports` row; a known one with the same stamp changes nothing unless its history was pending; a changed one still in the backlog gets its title, outcome (the first line of the last agent reply, cut at 120 characters) and history replaced; a load that fails again leaves it as it was; one a mate has is never touched. `native_ids` is ttyl's own ledger: each worker sends a `native_id` frame (`agent`, `id`) for every id of the agent's own it makes or takes up (Claude's session at init and after a `/clear`, Codex's thread, an ACP session), once per worker, and ttyld keeps it, so an import never takes ttyl's own sessions for the owner's. Like `commands`, the frame never resolves an open approval.
- **Import** (core/import.rs, [PROJECTS-PHASE-5.md](PROJECTS-PHASE-5.md), 5.3, audit `import`). `GET /v1/import/candidates` scans the owner's projects ([PROJECTS.md](PROJECTS.md), "Importing from other agents") and answers once every ACP agent has listed. With `?stream=true` (5.5) it answers with the session files' candidates at once, with the scan's `id` and the ACP agents still `asking`, then sends a `scan` event per ACP agent as its list returns: the whole view again, that agent folded in and gone from `asking`. A scan that starts while another is still waiting on the ACP agents shares their answers rather than asking each agent again, and still sends one event per agent under its own `id`. An agent that couldn't list is in `unlisted` with why: `signed_out`, `timed_out` or `failed`. `truncated` covers the files' budgets and folders that didn't answer. Each scan is audited once, as `import_scan`, when its last agent has answered. `POST /v1/import {projects: [{key, workspace?}]}` checks that each `key` comes once and that each `workspace` exists, answers `202`, and brings the projects in, in order, in the background. One import runs at a time, and a second one waits for it. For each candidate, the import first picks the project. It takes the workspace that already covers the checkout. Without one, it takes `workspace`, which gains the checkout as a folder. Without either, it makes a new workspace on the checkout, named after it, with worktrees off. Then it takes the candidate's sessions from the last 30 days, newest first, at most 100 conversations. It reads each Claude, Codex and Gemini CLI transcript to its end once: the title (Claude's latest custom title, else its AI title; Codex's `thread_name`; else the owner's first line), the folder it resumes in, the older session ids it carries, and its history. A Claude session resumes in its first folder, unless a `relocated` record names a folder whose slug the transcript is filed under. The history is the owner's messages and the agent's text replies, 200 at most: the first owner message, then the latest 199. Each kept message is cut at 1/201 of 32 MB, so one history never holds more. Tool calls, API errors, meta records and compaction summaries are left out. An owner's turn that opens with a tag is the agent's or the app's, so it is left out too, after Claude Desktop's leading `<system-reminder>` is dropped from the turn. A session with no owner message left is not imported. A resume or a fork carries its conversation's older ids, and the newest file stands for the conversation. A backlog session made from an older id takes the new one. The import takes the ACP agents' lists from the scan's round: one still asking, which it waits for, or one that began in the last 10 minutes, the sheet the owner just ticked. Only without either does it start each agent to list again. An ACP agent's session gets its history from the helper's `load`. A load that fails brings the session in as `pending`, and the next import loads it again. A session already in at the same `updatedAt` is not loaded again. Each session goes through `backlog::put`, so an import cut short anywhere converges on the next one. A session it adds or refreshes goes out as a `session` event, so the app's backlog list follows the import as it goes. An id ttyl's workers made (`native_ids`, a resume file, or the `native_id` of a session no import made) is never imported. An imported session's id is the owner's, so the scan counts it in its project and the next import refreshes it. The `import` stream event carries `ImportProgress` (`key`, `workspace`, `state` `running`, `done` or `failed`, `done` of at most `of` conversations, `added`, `refreshed`, `error`) when a project starts, every 20 conversations, and when it ends. `ttyl watch` prints it. Each project is audited with its counts, the bytes read and the time, never a title or a folder. One import reads at most 4 GB of transcripts.
- **Clear and resume** (`switch_session`, audit `session_switch`). Clearing a mate (`POST /v1/mates/:id/clear`, `/clear` in the bar, or an owner message that is exactly `/clear` from any surface, which never reaches the agent) and resuming one of its sessions (`POST /v1/mates/:id/sessions/:sid/resume`) work the same for every agent. The mate first wraps up its session (below). Then the worker stops; ttyld reads the agent's resume file in the mate's SDK folder (`session` for Claude, `codex-thread` for Codex, `acp-<agent>-session` for an ACP agent) into the current session's `native_id`, with the folder it ran in as `cwd`, and sets it `waiting`. A clear deletes the file and starts a new `active` session in the mate's workspace. The new worker runs in the workspace of the session it moves to, so a resume of a session from another workspace runs in that workspace's folders. A resume of a session that ran on the mate's agent in the folder the new worker runs in writes its `native_id` back, and the worker resumes that conversation itself, with no replay. A session from another agent, from another folder, or without a native id gets no file: the worker starts fresh with that session's last 20 messages, plus the switch-agent brief when it ran on another agent, and the session moves onto the mate's agent. Owner messages the old worker never got move to the new session, after everything said in the old one (the box moves them past the wrap-up). A handoff, a message about an artifact, and a message waiting for another of the mate's sessions stay where they are. Only the current session's messages are delivered, and a replay leaves out messages not yet delivered. Every message carries its session (`session` on `MessageView`), and the box draws a divider where it changes. A resume the agent can't find starts fresh rather than leaving the mate broken: Claude Code's "No conversation found" makes the worker delete `session` and run the same message in a new session; Codex and ACP agents start a new thread or session when theirs won't load. The cleanup sweep keeps the worktrees of a mate with a `waiting` session, since a resume needs its folder.
- **Wrap-up** (`wrap_up(mate, after)` in core/wrap_up.rs, audit `wrap_up`). It runs before the current session stops being current (a clear, a resume, or `switch_due` moving the mate to a handoff's or an artifact's session), before the mate falls asleep (hibernation, or a day settled), and on archive. `after` is the switch, the sleep or the archive's stop, and runs once the wrap-up ends.
  - **A turn** comes when the session has a message since `sessions.wrapped_at` (an owner, routine or handoff message, or a reply; ttyld's notes don't count) and the mate's channel is connected. A running turn is stopped first ("Stopped to wrap up"). ttyld stores a message of kind `wrap_up` naming the session's title and the three memory folders (plus a request to merge subjects for an index over its cap) and sends it as a `system` event. The mate's other deliveries wait. The reply that answers it is stored as kind `wrap_up` and read, its first line, cut at 120 characters, becomes `sessions.outcome`, and `wrapped_at` moves to the session's newest message. `JOURNAL.md` and both indexes are rewritten, then `after` runs.
  - **No answer.** After 45 seconds (the watchdog's tick), when the channel closes, when the owner stops the turn, or when the mate restarts, the outcome is the first line of the mate's last reply since the previous wrap-up, or stays as it was. A turn that runs out of time is stopped ("Wrap-up stopped after 45 seconds"), which denies an approval it waits on and clears its card. A restart runs the pending switch first.
  - **No turn** for a session with nothing new, for a helper, and for a mate that is asleep or not connected; the last two still store the fallback outcome. A mate put to sleep to make room (`make_room`) gets the fallback with no turn, so the start waiting for its slot doesn't wait. A second clear, resume or archive while one is in flight replaces its `after` (an archive wins); a wrap-up doesn't outlive ttyld, which marks an unanswered prompt answered when it starts.
  - **In the app**, `MessageView.wrap_up` marks the prompt and the answer. The box shows the prompt as "Wrapping up “login fix”…" and the answer as a reply, above the divider. Neither raises an alert or is read aloud, and the answer never counts as unread.

### GitHub

The workspace form lists the owner's GitHub repositories through the **ttyl GitHub App**. It is the owner's own sign-in, separate from the per-profile GitHub integration the mates use. It reads, and it comments, reviews and merges only when the owner does so in a pull request tab.

- **Sign-in**: the device flow, so there is no client secret in the app and no callback. `POST /v1/github/login` asks GitHub for a code and returns the view with `pending {user_code, verification_uri, expires_at}`; the app copies the code and opens the page; ttyld polls in the background and emits a `github` stream event when GitHub says yes (or no, or the code expires). The user token (and refresh token, when the app issues expiring ones) is kept in the Keychain (`ai.warpy.ttyl` / `github:owner`), never on disk or in an API response. `GET /v1/github` returns `{available, signed_in, login, avatar_url, install_url, pending, error}`; `DELETE /v1/github` forgets the token (the authorization itself is revoked on GitHub).
- **Repositories**: `GET /v1/github/repos` lists every repository the app's installations give the owner access to (`/user/installations` and their repositories, at most 1000), most recently pushed first. Which repositories those are is chosen on GitHub, at `install_url` (`https://github.com/apps/<slug>/installations/new`). A token GitHub refuses (401, or an expired one that doesn't refresh) is forgotten and the view says so.
- **Cloning**: `POST /v1/github/clone {full_name, into?}` clones into `<into>/<name>` or `~/ttyl/repos/<owner>/<name>` and returns `{path, cloned}`; a checkout already there is reused. The token reaches git through `GIT_CONFIG_*` environment variables as an `http.extraheader`, so it is never written to the clone's config. The form clones GitHub picks before it saves the workspace, so `repos` stays a list of local checkouts.
- **Pull request tab**: `GET /v1/github/pulls/{owner}/{repo}/{n}` returns a `PullDetail`: title, body, state, author, head and base branches, size, `mergeable` and `mergeable_state`, checks (check runs and commit statuses on the head commit, failures first), files with their unified `patch`, and a timeline of comments, reviews and line comments, oldest first. `can_act` says whether the owner is signed in. Reads use the owner's token and ask again without it when the app can't see the repository, so public repositories work signed out; a part the app has no permission for (commit statuses, say) reads as empty. `POST …/comment {body}`, `POST …/review {event: approve|request_changes|comment, body}` and `POST …/merge {method?: squash|merge|rebase}` act as the owner and need the sign-in (409 without it), and each returns the pull request again. GitHub's refusal to merge comes back as 409 with its reason. Line notes from the Files view go to the mate as an ordinary message (`POST /v1/messages`), not to GitHub. `GET /v1/github/issues/{owner}/{repo}/{n}` returns an `IssueDetail` (state, `state_reason`, labels, assignees, comments); `POST …/comment {body}` and `POST …/state {state: open|closed, reason?: completed|not_planned}` act as the owner. The app asks for a pull request first and shows the issue when there is none.
- **Watching pull requests**: while the owner is signed in, every open pull request of an open mate (`mate_prs`) is read with `GET …/pulls` every two minutes. `mate_prs.watch` keeps what was seen (head commit, failing check names, conflicts, review and comment counts); the first look only records. News wakes the mate with a message from "GitHub": checks failing (again on each new head commit), a new conflict with the base, new reviews, and new comments and line comments. Comments with nothing else wake it at most 3 times in a row (`MAX_QUIET_WAKES`), then wait for other news.
- **Build settings**: the ttyl app's client id (`Iv23lip1VKFPdCK9lWa9`, public) and slug (`ttyl-codes`, owned by warpy-ai) are built in; `TTYL_GITHUB_CLIENT_ID` and `TTYL_GITHUB_APP`, at build or run time, override them (an empty one at run time is ignored). Once the owner has installed the app, the `app_slug` GitHub reports on the installation is used for `install_url`. Repository permissions: Contents, Pull requests and Issues read and write; Checks, Actions and Commit statuses read; no webhook; device flow on; user tokens don't expire.

### Models

A mate can pin a model: `model` on `MateView`, set with `PATCH /v1/mates/:id {"model": "opus"}` (`""` goes back to the profile's default from `ttyl.json`). Aliases (`opus`, `sonnet`, `haiku`) and model ids are accepted (lowercase letters, digits, `-._[]`, up to 64 characters), and so are other agents (`codex`, `codex/<model>`; see "Other agents"). It reaches the session as `--model` (tmux) or `TTYL_MODEL` (Agent SDK worker, overriding the profile's model). An idle mate restarts on the new model at once with its recent conversation; a busy one on its next restart.

### Other agents

A mate can run on another coding agent instead of Claude Code. Its model names the agent: `codex` runs Codex on its default model, `codex/gpt-5.5` on that model, and `antigravity`, `gemini`, `opencode`, `cursor`, `copilot`, `goose`, `qwen` and `kimi` run Antigravity (`agy acp`), Gemini CLI, OpenCode, Cursor, GitHub Copilot, Goose, Qwen Code and Kimi Code. The catalog is `crates/ttyld/src/agents.rs`, the one table; `channel/src/agents.ts` keeps only how the worker starts each agent (keep ids and commands in step). `GET /v1/agents` lists every agent with `installed` (found on PATH or in the usual install folders), `effort` (whether the effort setting reaches it), `keeps_history` (whether a quick call leaves a session in its own history) and `models`: `{id, label, hint}`, the agent's own default first, where `id` is the mate's whole model (`null` is Claude on the profile's model). The Mac's model menu and the phone's agent picker read it; the mate's icon shows on its box and in the workspace row.

Where an installed agent can say which models it offers without a prompt, ttyld asks it in the background (at launch, and when `GET /v1/agents` finds an answer missing, a day old, or from another version of the agent's program), each with a 20 s limit, and keeps the answers in `agent-models.json` in its data folder: Claude Code's `initialize` control request in `--safe-mode` (no hooks, plugins or MCP servers, no session saved), the Codex app server's `model/list`, `agy models`, `gemini models -o json`, `opencode models --verbose`, and for Cursor and the other ACP agents `session/new`'s `models` (Cursor's `--list-models` names variants its ACP server refuses; `session/new` leaves an empty session in the agent's own history). An agent that can't answer offers ttyl's defaults for it. Each ask starts the real agent in `<data>/agents`, and agents register that folder in their own homes (`~/.gemini/projects.json`, `~/.gemini/tmp`, `~/.cursor/projects`). `TTYL_AGENT_MODELS=off` asks none, so every agent offers ttyl's defaults. Every throwaway ttyld (tests, live checks, `scripts/sandbox-app.sh`) runs with it, with `TTYL_SECRETS=file`, which keeps its secrets in `<data>/secrets` instead of the Keychain, and with `TTYL_SCAN_SKIP=opencode`. `TTYL_SCAN_SKIP` names agents (comma-separated ids) the import's scan never starts: each is left out of the ACP lists like an agent that doesn't list, with no row and no `truncated`. OpenCode deletes its older logs whenever it starts, so a throwaway ttyld never starts the owner's unless a check needs it. The installed app sets none of the three. An ACP mate's worker switches the session to the mate's model with `session/set_model` after `session/new` or `session/load`; Cursor keeps that pick as its own default too.

- **How they run.** The same `ttyl-sdk` worker starts the agent's own program over stdio, headless: Codex through `codex app-server` (the JSON-RPC protocol its IDE extension uses), the others through the Agent Client Protocol v1 (agentclientprotocol.com). `channel/src/turns.ts` keeps ttyld's promises for them: one turn at a time, the visible queue, stop, steer (Codex only; the rest queue), approvals on the app's card, and a reply for every message, which is the agent's last message of the turn.
- **Sign-in.** Each agent uses its own login (`codex login`, `gemini`, …), made by the owner in Terminal. ttyl never reads it. The agent gets the owner's environment and the workspace's variables, without any `TTYL_`, `ANTHROPIC_` or `CLAUDE_` key, so a Claude credential never reaches another agent.
- **Persona.** The profile's `CLAUDE.md` goes to Codex as developer instructions when a thread starts, and to the other agents ahead of the first message of a session.
- **Settings.** Permission modes map to Codex's approval policy and sandbox (`ask` = untrusted, `plan` = read-only, the others = on-request in a workspace-write sandbox; never full access) and to an ACP agent's session mode when it offers a matching one. Effort reaches Claude and Codex. Approvals are always answered once, never "always allow". A Codex file change or an ACP request that stays inside the mate's memory is answered with no card (see Memory, "No approval").
- **Sessions.** Codex threads and ACP sessions (where the agent can load them) resume after a restart, kept in the mate's SDK home. Switching a mate to another agent starts a fresh conversation there. **Switching agents:** besides the last 20 messages, the new agent gets a brief (audit `mate_switch_agent`): the last 40 lines of what the old one ran and changed, from the worker's tool journal (`tools.jsonl` in the mate's SDK folder, one line per tool call: commands, edits, reads, searches; the ttyl tools are left out, at most 300 lines kept), each checkout's branch, `git status --short` and last five commits, and the pull requests the mate linked. A model change within the same agent restarts with the conversation only.
- **Engine.** They always run in the worker, also under `--engine tmux` (which only runs `claude`), and in either profile mode: an API key in the profile is never passed to them.
- **Not yet.** Other agents don't get the ttyl tools (ask with options, handoff, files, show and read boxes, rename), plugins or the profile's MCP connectors; they answer in plain text. docs/MATE-CLI.md proposes handoff, read box and show box for them.

### Plugins

A plugin is a standard Claude Code plugin (`.claude-plugin/plugin.json` with `commands/`, `skills/`, `agents/`, `hooks/` and `.mcp.json`). The owner adds it to ttyl once and every mate in every workspace and profile loads it, so a plugin made for Claude Code works as it is.

- **Adding**: `POST /v1/plugins {"source", "plugin"?}`, the Skills tab, `/plugin add …` in the input bar, or `ttyl plugin add`. A source is a folder, a `.zip`, a git URL (a GitHub `…/tree/<ref>/<path>` link picks a folder) or GitHub `owner/repo`. For a marketplace (`.claude-plugin/marketplace.json` listing several plugins) the owner names one; only plugins with a relative path in the same repository can be added. Adding a name that exists replaces it, which is how a plugin is updated.
- **Storage**: ttyld copies the plugin into `<data>/plugins/<name>/` (without `.git` or symbolic links, at most 200 MB, at most 32 plugins), so it keeps working when the download goes away, and lists it in `<data>/plugins.json`. `DELETE /v1/plugins/:name` removes both. `PATCH /v1/plugins/:name {"enabled": bool}` switches a plugin off for every mate, or back on: its files stay, the entry keeps `"enabled": false`, and sessions skip it (an entry without the field is on). All three emit a `plugins` stream event with the whole list.
- **Loading**: the SDK worker gets `TTYL_PLUGINS` (the list file) and passes each folder as a `local` plugin in the Agent SDK `plugins` option; tmux sessions get `--plugin-dir` per plugin. The worker reads the list again before each turn, and when it changed it ends the query and starts a new one that resumes the conversation, so the next message runs with the new set. Sessions keep `settingSources: ["project"]`, so plugins the owner installed in their own Claude Code are not loaded; only ttyl's list is.
- **Commands**: `GET /v1/plugins` lists each plugin's commands and skills as `<plugin>:<name>` with their description and argument hint, for the input bar's slash menu. A chat message from the owner that starts with a plugin command (`/pstack:unslop src/app.ts`), or with a command the session listed when it started, reaches Claude Code as typed instead of inside a channel tag, so Claude Code runs it; the turn's result is still the reply in that mate's box.
- **Trust**: hooks and MCP servers in a plugin run on the owner's Mac. Adding a plugin is the owner's own act, the tab says so, and the plugin's tool calls still go through the approval card like any other tool.

### Skills

A skill is a standard Claude Code `SKILL.md` folder. The owner adds it once, for every profile or only some, and ttyld copies it into those profiles' `.claude/skills/`, where Claude Code loads it as `/<name>`.

- **The Skills tab** lists added plugins and skills, ttyl's starter skills (`ttyl:<id>`, shipped in the binary from `crates/ttyld/src/skills/`), and a search box that also takes a source (a folder, a `.zip`, a git URL, a GitHub `…/tree/<ref>/<path>` link or `owner/repo`). `POST /v1/skills/preview {"source"}` shows what a source holds before anything is saved: `kind: "plugin"` for a Claude Code plugin (a plugin manifest, `commands/`, `agents/` or hooks; added with `POST /v1/plugins` for every mate), else `kind: "skills"` with each `SKILL.md` found (the folder itself, or folders below it, four levels deep, skipping dot folders and `node_modules`).
- **Adding**: `POST /v1/skills {"source", "skills"?, "profiles"?}` copies the named skills (all when empty) into `<data>/skills/<name>/` (at most 20 MB each, 200 in all) and lists them in `<data>/skills.json`. `profiles` absent or null is every profile, including ones made later. Adding a name that exists replaces it and keeps its profiles unless new ones are given. `PUT /v1/skills/:name/profiles` changes who has it; `DELETE /v1/skills/:name` removes it. Each emits a `skills` stream event with the whole list.
- **Copies**: ttyld syncs every profile's `.claude/skills/` after each change, after a profile is created and at start. Its copies carry a `.ttyl-skill` marker; a skill folder without one is the owner's own and is never changed or removed, and it wins a name clash. A copied profile starts with ttyld's copies and the sync fixes them.
- **Not yet.** Other agents don't get skills.

## Integrations

Mates reach Linear, Slack, Gmail, Google Drive and Jira through each provider's own remote MCP server; ttyl handles sign-in and hands the session a working server. Outlook is the one exception: Microsoft's hosted Outlook servers (Agent 365) need a Microsoft 365 Copilot license and an admin, and don't take personal accounts, so ttyld serves a small Outlook server of its own over Microsoft Graph.

| Integration | MCP server | Client |
| --- | --- | --- |
| Linear | `https://mcp.linear.app/mcp` | Registered on the fly (RFC 7591) |
| GitHub | `https://api.githubcopilot.com/mcp/` | The ttyl GitHub App (`ttyl-codes`, owned by warpy-ai): the owner's device-code sign-in from "GitHub" below, nothing to register and no secret |
| Jira (Atlassian) | `https://mcp.atlassian.com/v1/mcp` | Registered on the fly |
| Slack | `https://mcp.slack.com/mcp` | The owner's Slack app (Slack has no dynamic registration) |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | The owner's Google OAuth client (Desktop app), shared with Drive |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | The same Google client |
| Outlook | `ttyld serve outlook <profile>` (stdio) calling `https://graph.microsoft.com/v1.0` | ttyl's Microsoft Entra app: a public client, id only, no secret (`TTYL_MICROSOFT_CLIENT_ID`) |

- **Outlook.** The Entra app is multitenant plus personal accounts (`/common`), platform "Mobile and desktop" with the redirect `http://localhost:47615/callback` and public client flows on. It asks for `offline_access User.Read Mail.ReadWrite Calendars.ReadWrite`: no `Mail.Send`, so mates write drafts and the owner sends them. The session's server is stdio `ttyld serve outlook <profile>`, which asks the running daemon for a fresh `Authorization` header (`/headers`, as `headersHelper` does) before each Graph call. Tools: `search_mail`, `read_mail`, `create_draft`, `list_events`, `create_event`.
- **Catalog.** Besides the seven above, ttyld ships every hosted server listed in `crates/ttyld/src/apps.json` (id, name, one-line blurb, Marketplace group, URL, and `oauth` or `none`). `oauth` servers sign in with dynamic client registration, exactly as Linear does; `none` servers need no sign-in and connect at once (`ConnectStarted.done`). Each view carries its `category` and `sign_in` (`browser`, `app` or `none`). The Apps tab of Manage lists them by group with search, the connected ones in a strip on top. No chat app is listed as a way to reach mates.
- **Who gets it.** A connection belongs to one profile, or to the shared scope `*`: one sign-in that every profile gets, including profiles made later, or only the profiles in its list (`POST …/connect {"profile": "*", "profiles": [...]}`, changed later with `PUT /v1/integrations/{id}/profiles {"profiles": [...] | null}`). The Apps tab always connects in `*`, every profile by default. A profile's own connection wins over the shared one; a profile's list shows the shared one with `shared: true`. The shared token is Keychain item `token:*:<id>` and its `headersHelper` asks for profile `*`. Removing a profile takes it off the shared lists. Copying a profile copies no sign-ins.
- **Sign-in.** `POST /v1/integrations/{id}/connect` makes `ttyld` discover the authorization server (RFC 9728 and 8414, or the provider's published metadata), use ttyl's Client ID Metadata Document (`https://www.ttyl.sh/oauth/client.json`, served from `site/public/oauth/`) as the client id where the server says `client_id_metadata_document_supported` (Vercel), otherwise register a public client where it can, and return an authorization URL with PKCE (S256). The app opens it in the browser, which comes back to a loopback listener at `http://localhost:47615/callback` that lives only during the sign-in (10 minutes at most). Slack and Google have no dynamic registration: ttyl's own apps (a Google Desktop-app client for Gmail and Drive, a Slack app) are compiled into release builds, client ids in the source and secrets from CI (`TTYL_GOOGLE_CLIENT_SECRET`, `TTYL_SLACK_CLIENT_SECRET`); an app the owner saves wins. Both register that redirect URL.
- **Resource and scopes.** The RFC 8707 `resource` sent with the authorization and token requests is the one the server's protected resource metadata names when it is on the same origin (`https://mcp.vercel.com/` with its slash, `https://mcp.evernote.com` without the path); otherwise the listed address. With a client ttyl registered or its metadata URL, the scope asked for is the protected resource's `scopes_supported` (GitLab's `mcp`, for one), plus `offline_access` when the authorization server lists it, and the registration carries the same scope. A sign-in the server refuses with the metadata URL as client id makes ttyld register a client for that provider on the next try.
- **Tokens.** Access and refresh tokens go to the macOS Keychain (service `ai.warpy.ttyl`, one item per profile and integration), and the owner's Slack or Google app credentials to one item per app. Nothing lands in a profile folder, its git history or its copies. `ttyld` keeps only names and dates in `integrations/state.json`.
- **Sessions.** For each connected integration, `ttyld` adds an HTTP server to the mate's `--mcp-config` whose `headersHelper` runs `ttyld header <id> <profile>`. That asks the running daemon for the header, and the daemon refreshes the token first when it is within two minutes of expiry. Claude Code's own credential storage is never used. API-key workers run the same helper and swap refreshed headers in before each turn. Integrations connected later reach mates started after that.
- **Custom apps.** "Add custom app" in the Apps tab adds any MCP server that isn't listed, for every profile or the ones picked (`POST /v1/custom-apps`, `DELETE /v1/custom-apps/{id}`, which forgets its connections and keys and sends `integration_removed`). It takes a server address (`https`, or `http` on this Mac) or a command run over stdio, and the form can read a pasted `mcpServers` block (Claude, Cursor), VS Code's `servers`, Zed's `context_servers` or a `claude mcp add` line; placeholders such as `<YOUR_API_KEY>` are left for the owner to fill. An address signs in in the browser like a listed app, needs nothing, or takes headers with a key (`sign_in: key`); left unset, ttyld sends it an MCP `initialize` and picks the browser on a 401. A command takes environment variables. Keys go to the Keychain item `token:*:<id>`, never to a file: headers come back through the usual `headersHelper`, and a command with keys is listed as `ttyld mcp <id> <profile>`, which fetches the command and its environment from `GET /v1/integrations/{id}/launch` (helper only, like `/headers`) and execs it. What each app is, without keys, lives in `integrations/custom.json`; views carry `custom: true`, an `address`, and the group `custom` ("Added by you"). Up to 50.
- **GitHub.** GitHub connects through the ttyl GitHub App (`sign_in: github_app`), like the Claude GitHub App: the owner installs it on their account or organizations and picks repositories on GitHub (the view's `install_url`), and signs in once with a device code. `connect` answers `done` when the owner is already signed in; otherwise it starts the device sign-in and returns the code in `ConnectStarted.user_code` with `auth_url` set to GitHub's device page, and every profile waiting on it connects when GitHub says yes. The token is the owner's GitHub sign-in (Keychain `github:owner`), so every profile that connects GitHub shares it, and `headersHelper` hands it out. Signing out of GitHub turns those connections `expired`. Right after the first sign-in, the app opens the install page if ttyl can see no repository yet.
- **Expiry.** When a provider refuses a refresh, the integration turns `expired`, leaves new sessions, and the app notifies the owner to sign in again.
- **Approvals.** Integration tools go through the normal permission flow, so every call shows an approval card until the owner allows it. Sending, posting and changing things always need a yes (see BEHAVIOR.md).
- **API.** `GET /v1/integrations?profile=` (`*` for the shared scope), `POST /v1/integrations/{id}/connect`, `PUT /v1/integrations/{id}/profiles`, `DELETE /v1/integrations/{id}?profile=` (also cancels a sign-in), `PATCH /v1/integrations/{id}?profile= {"enabled": bool}` (switches the connection that profile uses off for its mates, or back on: the Keychain sign-in stays, the app drops out of the MCP fragments and views carry `enabled: false`; a shared connection switches for every profile that gets it), `PUT /v1/integrations/{id}/app`, and `GET /v1/integrations/{id}/headers?profile=` for the helper only (the app shell refuses it). Changes arrive as `integration` stream events. The CLI mirrors them: `ttyl integrations [connect|disconnect|app]`.

## Coding team

The coding team is three mates that take an issue to a merged pull request, with the owner touching only the merge. It is Phase 1 of the software factory: **pm** turns a Linear issue into a spec, **eng** builds it in its own git worktree and opens the pull request, **review** checks it and asks the owner to merge, and ttyl reports the run in the huddle.

```mermaid
flowchart LR
  you["You: @pm take LIN-42<br/>(or the weekday triage routine)"] --> pm
  pm["pm<br/>reads the issue and code,<br/>writes the spec"] -- handoff --> eng
  eng["eng<br/>own worktree, branch,<br/>tests, PR"] -- handoff --> review
  review["review<br/>diff, tests, CI"] -- "changes" --> eng
  review -- request_merge --> card["Merge card<br/>in the huddle"]
  card -- "you say yes" --> merge["ttyl merges<br/>with GitHub"]
  merge --> standup["pm closes the issue<br/>and posts the stand-up"]
```

**Setup.** The team belongs to a workspace. `POST /v1/workspaces/{n}/team` (the Team section of a workspace's settings, the New workspace form's "Set up a coding team here" box, or `ttyl team setup <n>`) installs the `pm`, `eng` and `review` profiles from `profiles/<role>/` (each `ttyl.json` says `{"role": …}` and lists no repositories), marks the workspace (`workspaces.team`), adds a paused weekday triage routine for that workspace's pm (`routines.workspace`), and starts pm, eng and review in the workspace when there is room. The team works in the workspace's repositories, every one, so a multi-repo workspace gets a multi-repo team; a workspace with none but a folder that is a git checkout gets that checkout added, and one with neither is refused. Running it again starts only what is missing. `DELETE /v1/workspaces/{n}/team` takes the team out (its triage goes, its mates stay open); removing the workspace does both. **Issues from** picks the tracker the team works from (`PATCH /v1/workspaces/{n}/team {"issues"}`: `linear` by default, `jira`, `github`, `gitlab`, `clickup`; stored in `workspaces.team_issues`). pm then needs that tracker and GitHub connected, the triage prompt names it (unless the owner rewrote it), and the workspace context tells every mate there to use that tracker's tools. The Team section shows what each role still needs: the tracker and GitHub in pm, GitHub in eng and review. Sign-ins belong to the role profiles, so every workspace's team shares them.

**Names per workspace.** Mate names are unique within a workspace's roster (its own mates and the global mates invited in), not across workspaces, so each workspace can have its own `pm`. A handoff, `show_box` or `read_box` by name reaches only a mate in the roster of the workspace the sender is working in (its current session's); a mate elsewhere is reached by number. A handoff to `eng` with no eng in that roster starts one there when an `eng` profile exists, and is otherwise refused with a message naming the workspace and its mates. A routine with a workspace runs in the mate of that name in its roster. Renaming a global mate needs the name free in every roster it is in. In the bar a name means the mate in the workspace you are in, and `@pm:2` means workspace 2's. Moving a mate into a workspace where its name is taken is refused; removing a workspace drops a clashing name as its mates move to workspace 1.

**Before workspaces.** ttyl used to keep one team for the checkout in meta `factory_repo`. At startup ttyld moves it to the workspace whose folder or repositories hold that checkout (or a new workspace named after it when none does and one is free), points the triage routine and the open pm, eng and review there, strips `repos` from the role profiles and forgets `factory_repo`.

**Handoffs.** A mate calls `handoff` with `to` (a name or number), a one-line `task` and optional `context`. ttyld delivers it to the named mate as an event with `kind="handoff"`, `sender="mate"`, `from` (the sender's label) and `run`, and starts a mate of that name in the profile of the same name if none is open. Every handoff is stored in `handoffs`, shows in the receiving box with the sender's name, leaves a "Handed to …" note in the sender's box, answers the sender's current message, and appears in the huddle. A run is one chain of handoffs: a handoff continues the run of the message its sender is working on, and an owner message or routine starts a new one. Limits: 12 handoffs per run and 30 per mate per hour, after which the tool tells the mate to report to the owner instead.

**Handoffs on sessions.** A mate has at most one session per run (`sessions.run_id`, unique per mate). A handoff in run R goes into the receiver's session in R; if it has none, its current session joins R when it has no run and nobody has asked it anything yet (only ttyld notes and the mate's answers to them), else a new `waiting` session in R is made, titled from `task`, in R's workspace (the one its first handoff came from) when the receiver is in that workspace's roster and otherwise in the receiver's own. The current session joins R only when it is in that same workspace. The sender's current session joins R if it is in no run and the mate has no other session in R, and goes to `waiting`; it stays current. When the receiver's session in R isn't its current one, the message waits there undelivered and ttyld runs `switch_session` to it once the receiver isn't mid-turn: no open turn, nothing in its worker's queue, and every owner, routine or handoff message delivered since its last turn ended answered. That check runs right after the handoff and on every 5-second tick, before sleeping mates are woken. The switch resumes the run's conversation natively when it has a native id, and the waiting message is then delivered once. Messages to the current session aren't held behind it.

**Worktrees.** A mate gets a worktree of each repository its workspace (and, for other profiles, its profile's `repos`) holds: it gets `git worktree add --detach <workspace>/<repo>` for each one before its session starts, so every mate has its own checkout and none touches the owner's. The repository's `.git` folder is added to the session with `--add-dir` (and to the Agent SDK's `additionalDirectories`) so commits work with the sandbox on. Archiving a mate removes its worktree only when it is clean and its HEAD is on a branch or already in one.

**Merging.** Only ttyl merges. review calls `request_merge` with the PR and a two-line summary; ttyld stores a merge card (`merges`, one open card per PR), sets the mate to `ask` ("waiting for your merge") and shows the card in the mate's box and the huddle. On **Squash and merge** (`POST /v1/merges/{id}` with `{"action": "merge"}`) ttyld merges through the GitHub REST API with the requesting profile's GitHub sign-in, then tells review and the mate that started the run, which closes the issue and replies with a one-line stand-up. If GitHub refuses (checks failing, conflicts), the card stays open with the reason. **Not yet** (`{"action": "decline", "note": …}`) sends the note back to the mate. Every role's settings deny `mcp__github__merge_pull_request` and force pushes, and pm and review cannot commit or push.

**API.** `GET, POST, PATCH, DELETE /v1/workspaces/{n}/team` (`{workspace, on, issues, issue_sources, repos, roles, routine_id}`), `GET /v1/runs?limit=&team=&workspace=` (`team=true`: only runs that went through pm, eng or review or ended in a merge card; `workspace=N`: only that workspace's team's runs, as its Team section shows them), `GET /v1/factory/activity?days=&workspace=`, `GET /v1/merges`, `POST /v1/merges/{id}`; stream events `handoff` and `merge`. `WorkspaceView.team` says whether a workspace has a team. The CLI mirrors them: `ttyl team [setup <n>|issues <n> <tracker>|off <n>|runs|merges|merge|decline]`.

## Security and privacy

Nothing about ttyl is reachable from the network by default, and anything that changes the outside world waits for an approval in the mate's box. The specific controls:

- **Local only.** The app talks to `ttyld` over a `0600` Unix socket owned by your user. Each channel's WebSocket binds to `127.0.0.1`. In remote-host mode, `ttyld` listens only on Tailscale and requires a paired device key.
- **Credentials.** Claude credentials are owned by Claude Code alone. ttyl's code, logs and backups exclude Claude Code's credential storage entirely. Integration tokens and app credentials live in the macOS Keychain, per profile; tokens for connectors you add yourself go in the profile's own `0600` env file.
- **Permissions.** Mates run in the default permission mode with narrow allow lists in `.claude/settings.json` (read-only tools, named test commands). Writes outside the mate's workspace, network calls that send data, and git pushes need approval. The mate's own memory and its project's are the exception. Reading and writing them never asks, nor does reading a teammate's memory (see Memory, "No approval"). `--dangerously-skip-permissions` is never used.
- **Sandboxing.** Turn on Claude Code's sandbox settings for profiles that run shell commands.
- **Prompt injection.** Web pages, emails and files a mate reads are data, not instructions. Each `CLAUDE.md` says so, and approvals catch the outbound actions that matter.
- **Approvals.** Approval text from Claude Code is shown as plain text, never as rendered markdown or links. Profiles can require Touch ID for Allow.
- **Microphone.** Audio is processed locally and never stored or sent anywhere. The mic indicator is always visible while it is live, and open mic stops on screen lock.
- **Audit.** Every message, verdict, mate start and archive, and routine run is logged with time and client.

## Milestones

Build ttyl in six milestones, each usable on its own.

```mermaid
flowchart TB
  m1["<b>M1 · Gateway and channel</b><br/>ttyld (Rust) with mate registry, message store, routing and audit;<br/>ttyl-channel (Bun) with reply tools;<br/>driven from a CLI"]
  m2["<b>M2 · Desktop shell</b><br/>Tauri app: menu bar icon, input bar, one chat box,<br/>mate dock with status icons, new mate per conversation,<br/>approvals in the box, native notifications"]
  m3["<b>M3 · Many mates</b><br/>Detached, movable, resizable boxes; minimize to the dock;<br/>⌘1–⌘9, names, @mentions, @all fan-out; close and rename;<br/>window layout saved across restarts"]
  m4["<b>M4 · Voice</b><br/>Local whisper transcription, push-to-talk and open mic,<br/>routing by spoken name"]
  m5["<b>M5 · Profiles and routines</b><br/>Several profiles with their own memory, skills, connectors;<br/>routines from the app; nightly git commit of every profile"]
  m6["<b>M6 · API-key mode</b><br/>Agent SDK worker with a Console key, streamed replies,<br/>approvals through canUseTool, instant new mates"]

  m1 -- "Gate: sender gating and permission relay pass end-to-end tests" --> m2
  m2 -- "Gate: an approval answered in the box unblocks a real tool call" --> m3
  m3 -- "Gate: one message to @all reaches three mates and each answers in its own box" --> m4
  m4 -- "Gate: a spoken 'name, task' reaches the right mate hands-free" --> m5
  m5 -- "Gate: a routine runs and reports while the app is closed" --> m6
```

If Channels changes during its preview, M6 can move earlier and the app keeps working on API-key profiles.

## Risks and open questions

The biggest risk is that Channels is still a research preview, so its flags and protocol may change; API-key mode is the hedge that keeps ttyl working if they do.

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Channels protocol or flags change during the preview | `ttyl-channel` breaks after a Claude Code update | Pin the Claude Code version; keep the channel thin; switch profiles to API-key mode if needed |
| Anthropic objects to a plan login driving the Agent SDK | Subscription mode has to change | Switch profiles to API-key mode, or back to the terminal engine (`--engine tmux`) |
| Many running sessions | Each one is a full Claude Code process using memory and plan limits | Cap running sessions at nine; the idle one quiet longest sleeps to make room, and mates settled for a day sleep |
| Anthropic's subscription rules change again | Subscription mode may need to change | Rules 1 to 5 keep ttyl on officially supported paths; API-key mode is ready |
| Routines burn through plan limits | Interactive Claude use gets rate limited | Cap routines per day per profile; show usage in the app |
| Open mic picks up speech not meant for ttyl | A stray sentence becomes a message | Utterances without a target go to a review state instead of starting a mate; always-visible mic indicator |
| Prompt injection from pages or emails | A mate attempts an unwanted action | Approval required for outbound actions; narrow allow lists |
| A provider limits which MCP clients may connect (Atlassian has done this) | Jira sign-in fails at registration or consent | The error shows in the Integrations tab; fall back to a pre-registered app, as for Slack and Google |
| The name ttyl | Trademark conflict if published | Keep ttyl as the private name; pick a public repo name before release |

**Open questions**

- [x] Desktop framework: Tauri 2
- [x] Platforms: macOS only for now
- [x] Speech-to-text: local whisper.cpp
- [ ] Public name for the repo, if it goes open source
- [ ] Host: same Mac (proposed default) or an always-on homelab or VPS
- [ ] Which plan: Max includes the monthly API credits that make API-key mode cheap
- [ ] Is X mention support worth the X API cost, and only as replies to the person who tagged

## Sources

- [Legal and compliance, Claude Code docs](https://code.claude.com/docs/en/legal-and-compliance)
- [Channels](https://code.claude.com/docs/en/channels) and [Channels reference](https://code.claude.com/docs/en/channels-reference)
- [Remote Control](https://code.claude.com/docs/en/remote-control)
- [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- [Use the Claude Agent SDK with your Claude plan, Help Center](https://support.claude.com/en/articles/15036540)
- [Tauri 2](https://v2.tauri.app/) and [whisper.cpp](https://github.com/ggml-org/whisper.cpp)

### Effort and permission mode

`PATCH /v1/mates/{id}` takes `effort` (`low`, `medium`, `high`, `xhigh`, `max`, or `""` for the model's default) and `permission_mode` (`ask`, `accept_edits`, `plan`, `auto`). Both are stored on the mate, shown on `MateView`, and sent to its session as a `settings` frame right after `welcome` and on every change. The SDK worker starts each query with them (`effort`, `permissionMode`: `default`, `acceptEdits`, `plan`, `auto`) and applies a change to the running query at once (`applyFlagSettings({effortLevel})`, `setPermissionMode`), so nothing restarts. Claude Code's bypass mode is never used.
