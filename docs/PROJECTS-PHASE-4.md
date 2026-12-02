# Projects phase 4: plan

Status: built. Every PR below merged on 2026-12-02 (#219 to #231), and
the owner passed each review gate.

Goal: a message to a project reaches the right mate without the owner
naming one. **Fixed rules** decide first, as today. When none applies, one
quick, tool-less **router call** on the lead's agent picks a mate and what
it does with the message: continue its current session, switch back to an
earlier one, clear into a new one, or a **new mate** the owner accepts with
one key. A failure goes to the **lead**. The box shows the decision as a
**chip** that one key undoes and one key reassigns. The owner can also
**reassign** a session or a run, and a mate can **consult** another mate: a
question that comes back with an answer and moves no work. All of it works
the same for Claude, Codex and ACP mates. Design and decisions:
[PROJECTS.md](PROJECTS.md).

Not in phase 4:
- importing sessions from other agents (phase 5)
- the project view, the backlog and the session switcher (phase 6)
- measuring the router call on past messages with a paid model (see
  Questions, 6)

## What the code says today

- **The app decides who hears a message, not ttyld.** `route()` in
  `app/src/lib/routing.ts` tries a leading `@mention`, then a leading name
  (`eng, …`), then an inline mention, then the sticky target, then nothing.
  `toRequest` sends ids only (`names: []`). With no target, the request
  carries no targets, and `Core::send` starts a new mate (`core.rs`, the
  `targets.is_empty()` branch). The bar's chip for that case reads "new".
- **How a message was addressed is thrown away.** `Route.source`
  (`mention`, `leading`, `sticky`) stays in the app. The stored text has the
  mentions and leading names removed. So no stored message says whether the
  owner named its mate.
- **"A reply inside a session" is the sticky target.** There is no input in
  a box. Clicking a box or pressing ⌘1–9 sets the bar's target to its mate
  (`Window.tsx`, `shortcuts.ts`), and the box's answer buttons post straight
  to its mate id (`Box.tsx`).
- **`@all` is every open mate in every workspace** (DESIGN.md, "Addressing
  rules and conflicts"), not a project's roster. `@name:N` picks workspace
  N's `name` when two workspaces have one. A name sent by the CLI or the
  owner's MCP (`targets.names`) reaches an open mate of that name in any
  workspace (`resolve_targets`), while 3.3's roster rule covers mates'
  lookups.
- **The phone never routes.** `AppModel.swift` sends to one mate id
  (`send(_:to:)`) or starts a mate (`startMate`, `SendMessage(newMate:)`).
- **Switching back already exists, as a waiting message.** A message stored
  with another session's `session_id` waits there, and `switch_due`
  (`core/sessions.rs`) moves the mate to that session once it is idle,
  wrapping up the one it leaves (3.1). Handoffs and artifact comments use
  it. `swap` carries undelivered owner messages with no session into the
  next session. `Core::unqueue` takes back a message the worker hasn't
  taken.
- **A session can't change mates.** `switch` refuses a session whose
  `mate_id` isn't the mate's, and every message is keyed by `mate_id`, so a
  mate's box and its replayed history only read its own messages.
- **Handoff** (`core/factory.rs`) finds the receiver by number, or by name
  in the sender's roster, or starts a role profile of that name. Any other
  name is an error for the sender. Limits: 12 per run, 30 per mate per hour.
- **The lead is a private function of the consolidation pass**
  (`consolidate::lead`): the open mate whose own workspace it is, created
  first, helpers and invited guests aside. Nothing lets the owner pick one.
- **Mates have no role.** Only the team's role profiles have a one-line
  `blurb` (`factory::ROLES`). The router has nothing else to read.
- **Recall** (`core/recall.rs`) keeps one row per session: its title, then
  its outcome and its first request. `search` always runs for one asking
  mate. There is no project-wide search, which the router needs.
- **ttyld never sends a prompt outside a mate's worker.** `agents.rs` speaks
  each agent's protocol, but only to list models (#216). The channel
  (`ttyl-sdk`) has no one-shot mode. Codex and ACP mates reach ttyl's tools
  through ttyl's MCP server (`recall` among them), and `handoff`,
  `read-box` and `show-box` also as shell commands (MATE-CLI.md).
- **`MessageView` has no route.** The bar's chips are the targets before a
  send. After it, the bar shows `→ eng` for 1.5 seconds.
- **Every phase 3 PR is merged** (3.4 #213, 3.6 #210, C11 #209, C7 #206 and
  memory with no approval #211), so phase 4 starts from a clean trunk.

## Measured on the owner's Mac

Run on 2026-12-02 with
[`scripts/router-proto/router_proto.py`](../scripts/router-proto/router_proto.py),
which reads a copy of the database and reads transcripts in place. It calls
no model and prints counts only. Rerun with
`python3 -I scripts/router-proto/router_proto.py` (about 6 seconds).

**The installed app's database has almost nothing to measure.** The
database was copied at 00:40. It has 4 mates in 2 workspaces and 5 owner
chat messages:

| Where it went | Messages |
| --- | ---: |
| The only open mate in its workspace (a fixed rule) | 3 |
| A new mate it started | 1 |
| One of three open mates (contested) | 1 |
| Addressed by an explicit `@mention` | unknown |

Mentions can't be counted, because the app strips them before sending (see
above). On the one contested message, the most recent mate scores 0 of 1,
because there wasn't one. Recall scores 0 of 1, because nothing was
indexed. The lead scores 1 of 1. The memory folder has 46 mate folders and
no subject files. One message measures nothing, so phase 4 collects its
own labels from 4.0 on.

**A proxy with more data: the owner's Claude Code conversations.** There
are 908 top-level session files. After dropping 939 machine-written prompts
(agent kickoffs, notifications, compactions) and 104 in scratch or home
folders, 2,870 owner prompts remain, in 395 conversations across 28
projects. Forks and resumes count as one conversation. In one project, each prompt went to one
conversation, which plays the part of a mate's session:

| Where each prompt went | Share |
| --- | ---: |
| The same conversation as the project's previous prompt | 70.4% (2,020) |
| A new conversation | 13.8% (395) |
| A parallel conversation, active in the last 6 hours | 13.5% (387) |
| An older conversation, resumed | 2.4% (68) |

Picking among earlier conversations, for the 2,475 prompts that went to one
(recall@1):

| Arm | All | Parallel | Resumed |
| --- | ---: | ---: | ---: |
| Random among earlier conversations (expected) | 12.2% | 5.2% | 4.2% |
| Sticky: the previous prompt's conversation | 81.6% | 0% | 0% |
| Recall over first requests, as 3.5 indexes a session | 11.8% | 15.5% | 16.2% |
| Recall top 1, else sticky | 33.8% | 15.5% | 16.2% |
| Sticky if recall matches it at all, else recall | 45.9% | 11.1% | 13.2% |
| Sticky within 15 minutes, else recall | 67.1% | 1.3% | 11.8% |
| Recall over each conversation's prompts so far (2,000 characters) | 30.6% | 27.6% | 25.0% |

Skipping the call when the project's previous prompt came within N minutes:

| N | Prompts it covers | Went to the same conversation |
| ---: | ---: | ---: |
| 1 | 13.5% | 47.0% |
| 5 | 42.6% | 64.7% |
| 15 | 68.7% | 71.2% |
| 60 | 83.6% | 72.5% |

What limits the numbers:
- **Short prompts.** Of the 455 prompts that left the previous
  conversation, 133 search 3 words or fewer. Recall over each
  conversation's prompts finds 14% of those, 27% at 4 to 9 words, and 39% at
  10 or more.
- **Rows hold only the owner's words.** The proxy has no outcome lines. A
  ttyl session row has its wrap-up outcome, which the proxy can't test.
- **One project is 44% of the prompts** (1,268), so it weighs on every
  number.
- **Every proxy prompt was addressed.** The owner typed it into a chosen
  window, which in ttyl is a mention or the focused box. The proxy says what
  each rule would have picked. It can't say how many messages arrive with
  no target.
- **The 6-hour line** splits parallel from resumed. The two together (455)
  don't depend on it.

What it decides:
1. **The sticky target stays a fixed rule, and recall never overrides it.**
   Every arm that lets keyword recall leave the sticky target loses 14 to 48
   points against sticky alone.
2. **Recall is a hint in the router's prompt, not the decision.** Its rows
   should carry each session's recent requests, which raised recall on
   prompts to a parallel conversation from 15.5% to 27.6% (random: 5.2%).
   That is 4.3.
3. **No skip by recency.** PROJECTS.md suggested skipping the call while one
   mate has been talking for the last few minutes. A prompt within a minute
   of the last one went to the same conversation only 47% of the time. The
   sticky rule already covers a conversation in progress.
4. **New work is common.** 13.8% of prompts started a conversation. Clear
   and propose are not edge cases.
5. **Whether a model call beats these rules is unmeasured.** Phase 4 logs
   every route, undo and reassign (4.0), and its precision is read from
   those labels.

**The router call, with a stub.** The prompt and the parser are in the
script, run on three synthetic examples. The parser turns a valid
switch-back and a valid proposal into decisions, and sends a reply with no
JSON to the lead. The prompt is 1.2 to 1.3 KB (about 310 to 325 tokens) for
3 mates. With 9 mates, 5 sessions each, 5 recall hits and a 500-character
message, it is 12.4 KB (about 3,100 tokens). Latency and cost weren't
measured, since no model was called.

## The data shape

Everything else follows from this.

```rust
// db.rs
routes(
    id          TEXT PRIMARY KEY,   -- rt_…
    workspace   INTEGER NOT NULL,
    rule        TEXT NOT NULL,      -- RouteRule
    decision    TEXT NOT NULL,      -- RouteDecision, JSON
    state       TEXT NOT NULL,      -- RouteState
    text        TEXT NOT NULL,      -- what the owner sent
    attachments TEXT,
    msg_id      TEXT,               -- the message it delivered
    why         TEXT,               -- why it went to the lead
    call_ms     INTEGER,            -- the router call's time, NULL without one
    replaced_by TEXT,               -- the route a reassign made
    created_at  INTEGER NOT NULL,
    resolved_at INTEGER
)
messages.route_id  TEXT NULL
workspaces.lead    TEXT NULL      -- the owner's pick; NULL is 3.6's rule
mates.role         TEXT NULL      -- one or two lines the router reads

// crates/ttyl-api
enum Via { Mention, Leading, Sticky, Box, New }        // SendMessage.via
enum RouteRule { Mention, Leading, Sticky, Box, New, OnlyMate, Router, Lead, Owner, Unknown }
enum RouteDecision {
    Continue   { mate_id },                     // its current session
    SwitchBack { mate_id, session_id },         // one of its earlier sessions
    Clear      { mate_id, title: Option<String> },
    Propose    { name, role },                  // waits for the owner
}
enum RouteState { Deciding, Delivered, Proposed, Undone, Reassigned }
SendMessage += via: Option<Via>, route: Option<u32>   // route it in project n
MessageView += route: Option<RouteView>               // the chip
StreamEvent += Route { route: RouteView }

// core
enum Into { Current, Session(String), New { title: Option<String> } }
fn deliver(…, into: Into)            // the one step every decision ends in
fn quick_call(mate_id, Ask) -> Result<String>
```

Why this shape:
- **A route is its own row.** A proposal has no mate and no message yet.
  Undo and reassign need the text after the message is gone. And every row
  is a label: which rule, which decision, and whether the owner undid or
  reassigned it. That is the number phase 4 can't measure today.
- **Every owner message gets a route**, fixed rules included, so a count of
  mentions, sticky sends and router calls is a query.
- **The app keeps the fixed rules it already runs** (mention, leading name,
  sticky, the focused box) and says which one it used in `via`. ttyld runs
  the rest: one mate in the project, the router call, and the lead. The
  Mac, the phone and the CLI share one router.
- **`route` is explicit.** A request with no targets and no `route` starts
  a new mate, as the phone and the CLI send today. Nothing changes for an
  old client.
- **The decisions reuse the waiting-message mechanism.** `SwitchBack`
  stores the message in session S. `Clear` makes a new `waiting` session
  titled T in the project and stores the message there. In both cases
  `switch_due` moves the mate when it's idle, with 3.1's wrap-up first.
  `Continue` is today's delivery. PROJECTS.md asked for one step that every
  way of assigning work ends in. `deliver` with `Into` is that step.
- **The router call never touches a worker.** `quick_call` starts the
  agent once, in `<data>/quick/`, with no tools, no ttyl MCP server, no
  memory folders and no saved session where the agent allows it, and stops
  it after one answer. A sleeping lead stays asleep. Phase 5's scan already
  leaves out ttyl's data folder.

Routing a message with `route: n`:

1. The project has no open mate: start one, as today (rule `new`).
2. It has one: that mate continues (rule `only_mate`).
3. Otherwise, one quick call on the router's agent (below):
   - Its prompt holds the roster (name, role, then the current session and
     the 4 newest others, each as id, title and outcome), the top 5 recall
     hits for the message across the project, and the message cut to 2,000
     characters. The prompt is cut to 8 KB by dropping older sessions first.
   - The owner picks the router's agent and model, or leaves it on
     **Auto** (Question 2). Auto takes the first that applies:
     1. Claude, when it is installed.
     2. Another installed agent that leaves nothing in its own history
        (today Codex).
     3. The lead's agent.

     On the chosen agent, Auto uses its fastest model in the catalog
     (#216): the one whose hint is "fastest", else the agent's own `auto`
     model when it offers one, else its default. Each agent in the catalog
     says whether a quick call leaves a session in its history (4.2
     measured Antigravity and Gemini CLI doing so). Settings shows that
     next to the choice, with the agent's measured answer time when it is
     close to the 10-second wait.
   - The answer is one JSON object, parsed as in the prototype. A mate or
     session that isn't in the roster, a reply with no JSON, an error, or no
     answer in 10 seconds sends it to the lead, with `why` saying which.
4. The route is `deciding` while the call runs. Messages sent to the same
   project meanwhile queue behind it, in order.

Undo and reassign:

| The route's message | Undo | Reassign to mate B |
| --- | --- | --- |
| Deciding | Drops the call's answer. | Undo, then B. |
| Not taken by the worker | `unqueue` it, and drop the empty session a `Clear` made. | Undo, then B. |
| Taken, not answered | Stops the turn, marks the message withdrawn. A switch already made stays. | Undo, then B. |
| Answered | Refused. | B gets the text. The first mate keeps its answer. |
| Proposed | Nothing to undo but the card. | B gets it. |

Undo puts the text and attachments back in the bar. A reassign is a new
route with rule `owner`, and the old one reads `reassigned` with
`replaced_by`.

Consult is one quick call on the consulted mate's agent and model, never a
turn in its box. The call sees that mate's persona, memory index, journal,
recall hits for the question and the last 10 messages of its current
session, so it can answer from what it knows. It can't read files or run
anything, so it can't take on work, wait on a busy mate, or call back
(Question 4).

## PRs in landing order

| PR | Change | Depends on | Touches |
| --- | --- | --- | --- |
| 4.0 | Every message records how it found its mate | trunk | `crates/ttyld/src/db.rs`, `core.rs` (`send`, `deliver`), `core/routes.rs` (new), `crates/ttyl-api/src/api.rs`, `crates/ttyld/src/bin/ttyl.rs`, `mcp.rs`, `app/src/lib/routing.ts`, `types.ts`, `demo.ts`, `views/Bar.tsx`, `views/Box.tsx`, `ios/TtylKit/Sources/TtylKit/Models.swift`, `ios/App/AppModel.swift`, `scripts/router-proto/router_proto.py`, `docs/SPEC.md` |
| 4.1 | The lead and roles | 4.0 | `db.rs`, `core/roster.rs`, `core/consolidate.rs`, `core/workspaces.rs`, `core.rs` (`patch`), `api.rs`, `crates/ttyl-api/src/api.rs`, `app/src/lib/palette.ts`, `roster.ts`, `demo.ts`, `i18n/pt-BR.ts`, `views/Workspaces.tsx`, `views/Box.tsx`, `docs/SPEC.md` |
| 4.2 | The quick call | trunk | `channel/src/ask.ts` (new), `sdk-main.ts`, `codex.ts`, `acp.ts`, `channel/test/ask.test.ts` (new), `crates/ttyld/src/core/quick.rs` (new), `core.rs`, `engine.rs`, `paths.rs` |
| 4.3 | Recall rows carry each session's recent requests | trunk | `crates/ttyld/src/core/recall.rs`, `crates/ttyld/tests/recall_perf.rs`, `docs/SPEC.md` |
| 4.4 | The router | 4.0, 4.1, 4.2, 4.3 | `crates/ttyld/src/core/router.rs` (new), `agents.rs` (`keeps_history`), `api.rs` (`/v1/router`), `app/src/views/RouterSettings.tsx` (new, beside `VoiceSettings.tsx`), `lib/palette.ts`, `core.rs` (`send`, `deliver`), `core/sessions.rs` (`start`), `core/recall.rs` (project search), `crates/ttyl-api/src/api.rs`, `app/src/lib/routing.ts`, `views/Bar.tsx`, `commands-builtin.ts`, `demo.ts`, `i18n/pt-BR.ts`, `docs/SPEC.md`, `docs/DESIGN.md`, `docs/BEHAVIOR.md` |
| 4.5 | Chips: undo and reassign | 4.4 | `core/routes.rs`, `core.rs` (`unqueue`, `stop`), `api.rs`, `crates/ttyl-api/src/api.rs`, `app/src/views/Bar.tsx`, `views/Box.tsx`, `lib/palette.ts`, `lib/history.ts`, `demo.ts`, `i18n/pt-BR.ts`, `styles.css`, `docs/DESIGN.md` |
| 4.6 | Proposed mates | 4.5 | `core/routes.rs`, `core/factory.rs` (`handoff_target`), `api.rs`, `crates/ttyl-api/src/api.rs`, `channel/src/tools.ts`, `app/src/views/Bar.tsx`, `components/Proposal.tsx` (new), `lib/palette.ts`, `demo.ts`, `i18n/pt-BR.ts` |
| 4.7 | Owner reassign of a session or run | 4.5 | `core/sessions.rs`, `core/wrap_up.rs`, `api.rs`, `crates/ttyl-api/src/api.rs`, `app/src/views/Box.tsx` (session menu), `views/Huddle.tsx`, `lib/palette.ts`, `demo.ts`, `i18n/pt-BR.ts` |
| 4.8 | Consult | 4.2 | `crates/ttyld/src/core/consult.rs` (new), `core.rs` (frame), `crates/ttyl-api/src/channel.rs`, `channel/src/tools.ts`, `protocol.ts`, `channel/src/agent-env.ts`, `docs/SPEC.md`, `docs/BEHAVIOR.md` |
| 4.9 | The phone | 4.6, 4.7 | `ios/TtylKit/Sources/TtylKit/Models.swift`, `Client.swift`, `ios/App/AppModel.swift`, `ios/App/Views/MateScreen.swift`, the start sheet, `Demo.swift`, `Localizable.xcstrings` |

The queue:

| # | PR | Waits for | Why there |
| --- | --- | --- | --- |
| 1 | 4.0 | trunk | every later PR writes or reads a route |
| 1 | 4.2 | trunk | the channel and a new module only |
| 1 | 4.3 | trunk | `recall.rs` only |
| 2 | 4.1 | 4.0 | both append migrations and edit `api.rs` |
| 2 | 4.8 | 4.2 | a new module and `tools.ts`, in parallel with 4.1 |
| 3 | 4.4 | 4.0, 4.1, 4.2, 4.3 | |
| 4 | 4.5 | 4.4 | `Bar.tsx` and `Box.tsx` |
| 5 | 4.6 | 4.5 | `Bar.tsx` |
| 5 | 4.7 | 4.5 | `Box.tsx`, in parallel with 4.6 |
| 6 | 4.9 | 4.6, 4.7 | iOS only |

Rows with the same number run at once. Each one waits for the rows named
in "Waits for", not for every row above it. Migrations are appended to
`MIGRATIONS` in landing order.

Review-gated (the owner tries them before merge): **4.1** (lead and role
menus), **4.4** (a message with no target now routes), **4.5** (chips and
their keys), **4.6** (the proposal card), **4.7** (reassign menus), **4.8**
(consult lines in both boxes) and **4.9** (the phone). 4.0, 4.2 and 4.3
change no interaction.

Tauri shell checks: **4.0, 4.1, 4.4, 4.5, 4.6, 4.7 and 4.8** touch
`crates/ttyl-api`. Each runs, with `scripts/tauri.sh`'s `CARGO_TARGET_DIR`:
`cargo fmt --manifest-path app/src-tauri/Cargo.toml --check`,
`cargo clippy --manifest-path app/src-tauri/Cargo.toml -- -D warnings`, and
`cargo test --manifest-path app/src-tauri/Cargo.toml`.

Every live box runs a throwaway ttyld, never the owner's:
`TTYL_DATA_DIR=/tmp/t4/d`, `TTYL_PROFILES_DIR=/tmp/t4/p`,
`TTYL_MEMORY_DIR=/tmp/t4/m`, `TTYL_SOCKET=/tmp/t4/s.sock`, and
`TTYL_SECRETS=file`. Workspace 1 has dirs `/tmp/t4/r`. Stop any Vite server
on 1420 afterwards.

## 4.0 Every message records how it found its mate

- [x] Depends on: trunk.
- [x] Edits: the files in the table above, plus `core/subagents.rs` and
  `core/artifact_edits.rs`, whose `SendMessage` literals gain `via`.
  `AppModel.swift` needed no change: `SendMessage(to:)` sends `box`.
- [x] Builds:
  - `routes` and `messages.route_id`. Each owner chat message gets one
    route per mate it reaches: `Continue` to that mate, state `delivered`,
    and the rule from `via`.
  - `SendMessage.via`. The app maps `Route.source` to `mention`, `leading`
    or `sticky`. The box's answer buttons and the phone's mate screen send
    `box`, and a new mate `new`. A request with no `via` is stored as `unknown`, so old
    clients keep working.
  - `MessageView.route`, with the rule only. No chip shows yet.
  - `router_proto.py ttyl` reads `routes` when the table exists and counts
    each rule, instead of reporting mentions as unknown.
- [x] Result: nothing visible. From here on, every owner message says how
  it was addressed.
- [x] Unit: a mention, a leading name, a sticky send, a box answer, a phone
  send and a new mate each store one route with that rule. `@all` stores one
  per mate. A body with no `via` stores `unknown`. All of `core/tests.rs`
  passes unchanged (its `SendMessage` literals gain `via: None`). App:
  `toRequest` carries `via` for each source.
- [x] Live: the app in the browser demo against a throwaway ttyld. Send
  `@eng hi`, then `and again` (sticky), then click a box's answer button.
  It passes when `sqlite3 /tmp/t4/d/ttyl.db "SELECT rule FROM routes ORDER
  BY created_at"` prints `mention`, `sticky`, `box`, and
  `router_proto.py ttyl --db /tmp/t4/d/ttyl.db` counts them. The browser
  demo has no ttyld behind it, so 4.0 posted the bodies the app builds
  (`toRequest`, and `Box.tsx`'s answer) over the socket instead.
- [x] Perf: n/a. One insert per message.

## 4.1 The lead and roles

- [x] Depends on: 4.0.
- [x] Edits: the files in the table above, plus `app/src/lib/types.ts`,
  `views/Bar.tsx` (the palette's hooks), `lib/bridge.ts` and
  `lib/stage.ts` (`askRole`: ⌘K and the mate menu open the box's role
  line), `styles.css`, `docs/BEHAVIOR.md`, and the tests
  (`core/tests/lead.rs`, `roster.test.ts`).
- [x] Builds:
  - `workspaces.lead` and `mates.role`, with `WorkspaceView.lead` and
    `MateView.role`.
  - `roster::lead(inner, n)`: the owner's pick while it is open and in the
    roster, else 3.6's rule, moved here from `consolidate.rs`. A guest can be
    picked. The consolidation pass calls it.
  - A role defaults to the team role's `blurb` for `pm`, `eng` and
    `review`, and to none otherwise. `PATCH /v1/mates/{id} {role}` takes at
    most 200 characters. `PATCH /v1/workspaces/{n} {lead}` takes a mate in
    the roster, or null for the default.
  - App: ⌘K "Make <mate> <project>'s lead" and "Set <mate>'s role…", the
    same two in the mate menu, the lead marked in the workspace row, and the
    role under the mate's name in its box header. The demo and pt-BR have
    them.
- [x] Result: the owner sees who leads each project and can change it. Each
  mate says what it covers, and the router reads that.
- [x] Unit: the default lead is the first own open mate; a pick wins; an
  archived pick falls back to the default; a guest can lead; the
  consolidation pass goes to the picked lead; a team mate has its blurb as
  its role. App: `lib/palette.test.ts` shows the entries only where they
  apply.
- [x] Live: keyboard only, in the demo and then against a throwaway ttyld.
  Make `review` the lead, archive it, and reopen the workspace row. It
  passes when the mark moves to `pm`, and `GET /v1/workspaces/1` answers
  `lead: null` with the row marking `pm`. As in 4.0, the browser demo has
  no ttyld behind it, so against ttyld the check sent the bodies the app
  sends over the socket and ran the app's `leadOf` on what ttyld answered.
- [x] Perf: n/a.
- [x] Review gate: the owner picks a lead and sets a role in the app.

## 4.2 The quick call

- [x] Depends on: trunk.
- [x] Edits: the files in the table above, except `paths.rs`, which it
  didn't need.
- [x] Builds:
  - `ttyl-sdk` with `TTYL_ASK=1` reads `{prompt, system, model}` on stdin,
    prints `{text}` on stdout, and exits.
    - Claude: the Agent SDK's `query` with no tools, one turn, no setting
      sources and no saved session, in the profile's auth mode (rule 3).
    - Codex: the app server, a read-only sandbox, approvals never, one turn.
    - ACP: `session/new` in `<data>/quick/` with no MCP servers, one
      `session/prompt`, every permission request denied, and
      `session/close` when the agent offers it.
  - `core/quick.rs`: `quick_call(mate_id, Ask)` builds the launch from the
    mate's profile and model as `prepare_launch` does, but runs in
    `<data>/quick/` with no add-dirs, no memory and no ttyl tools, and kills
    it at the deadline. At most two run at once. Each call is audited as
    `quick_call` with its agent, model, time and bytes in and out.
- [x] Result: ttyld can ask any mate's agent one question and get text
  back, without touching that mate's worker or conversation.
- [x] Unit: the channel's fake Codex and ACP agents answer one prompt; a
  permission request is denied; `session/close` is called when offered. For
  Claude, the options passed to `query` (no tools, one turn, no saved
  session), as `sdk.test.ts` checks options today. ttyld: the deadline kills
  the call; a nonzero exit is an error; a third call waits for a free slot.
- [x] Live (with one premise wrong, see below; #225 and 4.4's `keeps_history` answer it): one call per installed agent: "Answer with the word lantern and
  nothing else." It passes when the text is `lantern`, the transcript shows
  no tool call, and the agent's own session list gains nothing: no new file
  under `~/.claude/projects` for the quick folder, and nothing in an ACP
  agent's `session/list` when it can close sessions.
  - Run on 2026-12-02 with `quick::tests::live` in
    `crates/ttyld/src/core/quick.rs`, in throwaway folders. Every call that
    answered said `lantern`. No worker log showed a tool call, a denied
    permission or a declined command.
  - Claude on Haiku passes. Nothing appeared under `~/.claude/projects`.
  - Antigravity answers, but fails the history check. It offers
    `session/close`, and a closed session stays in its `session/list`. ACP
    has no way to delete a session.
  - Gemini CLI's default model got 503s from Google until the 60-second
    deadline. `gemini/gemini-3.5-flash-lite` answers. Gemini CLI can't list
    or close sessions and keeps one chat file per call.
  - OpenCode ended its turn with no text, because its key has expired.
    Cursor answered "Upgrade your plan to continue". Both keep the session.
  - Codex isn't installed here. Unit tests cover it.
- [x] Perf: the number PROJECTS.md asks for. Time from spawn to answer, ten
  cold calls per agent, p50 and p95, with bytes in and out. There is no
  trunk baseline. The comparison is 3.1's measured Claude turn, 2.3 to 3.6
  seconds. It fails above 6 seconds at p50 for Claude on Haiku, since the
  router waits at most 10.

  Ten sequential calls each, measured 2026-12-02 from the `quick_call`
  audit rows. p95 of ten is the slowest call.

  | Agent and model | Answers | p50 | p95 | Bytes in | Bytes out |
  | --- | --- | ---: | ---: | ---: | ---: |
  | Claude, `haiku` | 10 of 10 `lantern` | 2.51 s | 4.02 s | 103 | 19 |
  | Antigravity, its default | 10 of 10 `lantern` | 7.56 s | 8.71 s | 109 | 19 |
  | Gemini CLI, `gemini-3.5-flash-lite` | 10 of 10 `lantern` | 2.40 s | 4.32 s | 126 | 19 |

  Claude on Haiku passes. The worker's own share is 0.13 to 0.17 s in every
  call: spawning it, starting Bun and loading the channel. The rest is the
  agent starting and its model answering. Antigravity's p50 leaves the
  router under 2.5 s of its 10-second wait.

## 4.3 Recall rows carry each session's recent requests

- [x] Depends on: trunk.
- [x] Edits: the files in the table above, and the unit tests in
  `crates/ttyld/src/core/tests/recall.rs`.
- [x] Builds:
  - A session's row in `recall_docs` keeps its title, outcome and first
    request, and adds its later owner messages, newest last, cut to their
    newest 2,000 characters.
  - `sync_sessions` already rewrites a row when its body changes. A session
    row changes when an owner message arrives, not on every mate reply.
    The row's time is its newest request's, not the session's.
- [x] Result (on the proxy; ttyl's own undo and reassign labels measure it from here): the router's hints and a mate's `recall` find the session a
  follow-up belongs to more often. The proxy measured 15.5% to 27.6% on
  prompts to a parallel conversation, against 5.2% for random.
  Rerun on 2026-12-02 with 2,876 prompts: the same 15.5% and 27.6% (60
  and 107 of 387), 16.2% and 25.0% on resumed ones. The proxy's row is
  the newest 2,000 characters of every prompt. 4.3's row also keeps the
  first request, so it is close to that arm, not the same. Nothing in
  ttyl reads a hint until 4.4.
- [x] Unit: a session with three owner messages has all three in its row;
  a word only the third one has finds it; a rebuild from scratch gives the
  same rows; the 2 KB answer cap holds.
- [x] Live: none. No interaction changes.
- [x] Perf (against the limit #224 reset to post-4.3 trunk plus 50%, 114 ms; #224 also made a refresh with nothing new 1.7 ms at 1,000 and 10,000 sessions): `recall_perf` as 3.5 ran it, with 500 subjects and 1,000
  sessions of five owner messages each, on trunk first. It fails above
  trunk's cold build plus 50%, or above 50 ms for a query at p95. Log the
  index size on disk. Rerun `router_proto.py claude` and quote the arm.

  The p95 holds and the cold build does not. Release runs, trunk and
  branch alternating, on the owner's Mac. The control is trunk's code with
  one 200-word request per session, the same 1.5 MB of text the branch
  indexes:

  | Build | Runs | Cold, median (range) | p95, median (max) | Sync alone, p50 | Index on disk |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | trunk | 10 | 53.0 ms (45 to 340) | 12.3 ms (19.9) | 5.7 ms | 1.3 MB, 0.6 MB text |
  | 4.3 | 10 | 86.2 ms (74 to 186) | 21.0 ms (31.0) | 11.5 ms | 2.8 MB, 1.5 MB text |
  | control | 8 | 76.2 ms (67 to 88) | 13.2 ms (15.6) | 7.0 ms | 2.8 MB, 1.5 MB text |
  | 4.3, same runs | 8 | 87.7 ms (74 to 182) | 16.4 ms (17.2) | 10.2 ms | 2.8 MB, 1.5 MB text |

  The limit is 80 ms (trunk's first five runs, median 53.7 ms, plus 50%).
  The cold build is bound by the text FTS5 indexes: the control spends 76
  ms on the same text with trunk's query. On a copy of the test's
  database, Python's SQLite builds the session rows cold in 8 ms with
  trunk's query and 24 ms with 4.3's, and 4.3's query with no sort or no
  row-time lookup is within 1 ms of that. A window-function version took
  33 ms cold and twice as long to sync, so 4.3 reads each session's
  requests through `messages_session` instead. Getting under the limit
  takes a smaller row or a higher limit.

  After 4.3, every recall still read every session, and phase 4 runs a
  recall for each routed message. A follow-up makes the refresh
  incremental. Triggers on `sessions`, `messages` and `mates` add a
  session to `recall_stale` at each write that can change its row, and a
  sync reads only those sessions. A partial index on the memory rows stops
  `sync_memory` from scanning the session rows. `recall_perf` takes
  `RECALL_PERF_SESSIONS`, and its cold limit is now 114 ms: trunk's median
  after 4.3 at 1,000 sessions, 76.0 ms over 14 runs, plus 50%. Release
  runs, 7 per side and size, trunk and branch alternating, on the owner's
  Mac with other builds running (load average 6 to 21):

  | Build | Sessions | Written | Cold, median (range) | p95, median (max) | Sync alone, p50 |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | trunk | 1,000 | 76 ms | 75.3 ms (72 to 89) | 15.7 ms (16.1) | 9.95 ms |
  | incremental | 1,000 | 90 ms | 83.4 ms (76 to 125) | 6.9 ms (7.1) | 1.65 ms |
  | trunk | 10,000 | 636 ms | 703.7 ms (656 to 792) | 218.0 ms (236.8) | 146.04 ms |
  | incremental | 10,000 | 819 ms | 668.0 ms (610 to 716) | 26.6 ms (27.4) | 1.67 ms |

  A recall with nothing new now takes the same time at 10,000 sessions as
  at 1,000. A `sample` profile puts about 86% of its 1.65 ms in
  `memory::subjects`, which lists and stats the 500 subject files, so it
  grows with memory files, not sessions. Before the memory index, the
  incremental refresh took 4.98 ms at 10,000 sessions in one run, because
  `sync_memory`'s query scanned every row. The triggers add 2 to 3 µs to
  each session or owner-message write (the Written column, 6,020 and 60,020
  rows in one transaction). The cold build at 1,000 sessions is 7 ms slower
  at the median, with a rank-sum z of 2.2 over both rounds' 14 runs a
  side. On a copy of the test's database, the session SQL alone is 0.9 ms
  slower cold (17.7 to 18.5 ms in Python's SQLite), spent finding which
  stale sessions keep a row. The rest of the gap is unexplained. At 10,000
  sessions the cold build shows no measurable difference (z of -1.4).

## 4.4 The router

- [x] Depends on: 4.0, 4.1, 4.2, 4.3.
- [x] Edits: the files in the table above, plus `core/routes.rs`,
  `core/quick.rs` (a missed deadline is its own error type), `db.rs`
  (`routes.agent` and `routes.model`, and an index on deciding routes),
  `bin/ttyl.rs` (`ttyl watch` prints route events), `lib/agents.ts`,
  `lib/demo-agents.ts`, `lib/types.ts`, `lib/bridge.ts`, `views/Manage.tsx`,
  `styles.css`, `app/src-tauri/src/daemon.rs` (the new stream event), the
  tests (`core/tests/router.rs`, `core/tests/recall.rs`,
  `agents/tests.rs`, `lib/palette.test.ts`) and `docs/PROJECTS.md` (the
  list at the end of this plan). `crates/ttyl-api/src/api.rs` has
  `RouteDecision`, `RouteState`, `RouterPick`, `RouterView` and
  `PatchRouter`. The four senders that sent no `via` send one now:
  Onboarding's first message `new`, the pull request and issue tabs and the
  helper side panel `box`.
- [x] Builds:
  - `SendMessage.route` and `core/router.rs`: the steps in "The data shape".
    The prompt and parser are ported from `router_proto.py`, with its three
    examples as tests.
  - `recall::project_hits(db, n, roster, query, limit)`: the same search with
    no asking mate. It covers every roster mate's memory, the project's
    memory and every session in the project, each hit with its mate.
  - `deliver` takes `IntoSession` (`Into` would hide the standard trait in
    every module that imports `core`'s names). `SwitchBack` and `Clear`
    store the message in their session, and `switch_due` runs.
    `sessions::start` takes what the session is for (`Start::Current`,
    `Run` or `Waiting(title)`).
  - The router setting: `meta.router`, `{agent, model}` or absent for
    Auto, read and written through `GET` and `PATCH /v1/router`, which
    also answer what Auto resolves to now. The catalog gains a
    `keeps_history` flag per agent. A route stores the agent and model that
    decided it.
  - Until 4.6 lands, a `Propose` goes to the lead with `why` "proposals
    come with 4.6".
  - App: with no target in a project with mates, the chip reads "auto"
    instead of "new", and the send carries `route`. ⌘K New mate sets an
    explicit new target (`{kind: 'new', name: ''}`), so starting a mate is
    still one step. The sent line reads "routing…", then the decision:
    "→ eng · ↩ resumed 'login fix'".
  - App: a router settings view and ⌘K "Router model…" list Auto and every installed
    agent's models, mark the ones that keep history, and show what Auto
    picks now. The demo and pt-BR have them.
  - What the plan left open:
    - The deciding routes are the queue: `routes` rows in state `deciding`,
      decided oldest first by one task per project. A routed message waits
      behind a deciding one even when a fixed rule would place it, and the
      fixed rules run again when its turn comes. Each tick picks up
      deciding routes that no task is deciding, after a restart.
    - The call runs with the lead's profile and project, since a quick call
      needs a mate, and asks for the router's model by name (`claude` is
      Claude on the profile's model).
    - A session that recall finds is listed under its mate beside the 4
      newest, so the router can switch back to it.
    - The lead is the owner's pick or the project's first own mate, else
      the first mate in the roster, for a project of invited guests only.
    - A routed message that waits for the router is neither steered nor held
      for a limit reset. `steer` and `at_reset` apply when a fixed rule
      places it.
    - A clear with no title takes the message's first 60 characters.
    - `decision` is JSON `null` while a route decides.
    - `RouteView` carries `id`, `state`, `workspace`, `decision`, `why` and
      `session_title`, and `SendResult.route` is the deciding route. The
      stream sends `{type: "route"}` when a route is decided.
    - The sent line shows the decision for 4 seconds, and the mate's box
      opens as for any send.
    - `TTYL_ROUTER_DEADLINE_MS` sets the deadline, for the live check.
    - A fixed rule's route is written with its message in one insert, as in
      4.0. Opening it first cost a targeted send 12% (see Perf).
- [x] Result: with no target, "the login redirect is back" reaches `eng` in
  its old "login redirect loop" session.
- [x] Unit (a stub quick call): Auto picks Claude when installed, else
  Codex, else the lead's agent, and a saved pick wins over Auto; each decision applied; a reply with no
  JSON, an unknown mate, an unknown session, an error and the deadline each
  go to the lead with their `why`; a one-mate project makes no call; a
  project with no mate starts one; two routed messages keep their order; the
  8 KB cap drops older sessions first; a sleeping lead stays asleep. App:
  `lib/routing.test.ts` maps no target to `route` and ⌘K New mate to a new
  mate.
- [x] Live: Claude `pm`, `eng` and `review` in workspace 1 (dirs
  `/tmp/t4/r`). `eng` has an earlier session titled "login redirect loop"
  with an outcome. Send with no target:
  1. "the login redirect is back after the deploy". It passes when the
     route is `SwitchBack` to that session and `eng`'s box shows the
     message there after the wrap-up line.
  2. "write the spec for CSV export". It passes when `pm` gets it.
  3. With the deadline at 1 ms, any message. It passes when the lead gets
     it with `why` "timeout".

  Repeat step 1 with the lead on Codex and on OpenCode, where installed.
  - Run on 2026-12-02 against a throwaway ttyld (`/tmp/t44`), the three
    mates on Haiku with roles, the router on Auto (Claude, `haiku`). `eng`
    worked on "login redirect loop", then cleared; its wrap-up left the
    outcome "login redirect loop: no code found, unfixed; repo path still
    needed."
  - Step 1 passes. The router answered `{"mate": "eng", "session":
    "se_ds3hpcezc2"}` in 2.6 s. The message waited in that session, `eng`
    moved back to it (the audit log's `session_switch`), and its box shows
    the message after the wrap-up line. `eng` answered there, from the old
    conversation.
  - Step 2 passes: `pm`, continuing its current session, in 3.4 s.
  - Step 3 passes: rule `lead`, `pm`, `why` "timeout", 31 ms from the post.
  - The repeat can't run here. Codex isn't installed, and the OpenCode and
    Cursor accounts are blocked.
  - The router on Gemini CLI, `gemini/gemini-3.5-flash-lite`, sent "review
    the pull request for the CSV export" to `review` in 6.4 s. Gemini CLI
    kept the call: two chat files in `~/.gemini/tmp/quick-1/chats/` (5.3
    KB with the prompt and answer, and a 0.9 KB one without), and the quick
    folder registered in `~/.gemini/projects.json`.
- [x] Perf: time from `POST /v1/messages` to the route's `delivered`, ten
  routed sends with a Claude lead on Haiku. It fails above 6 seconds at p50.
  Also time a send with a target on trunk and on the branch. It fails above
  trunk's median plus 10%.

  Both pass. Release builds, measured 2026-12-02 on the owner's Mac with
  other builds running (load average 12 on 10 cores).

  Ten routed sends, one at a time, the router on Auto (Claude, `haiku`).
  The client posts, then polls the route every 20 ms. Stored is the route's
  `resolved_at` minus `created_at`, and call is the quick call:

  | # | Message | Went to | Client | Stored | Call |
  | ---: | --- | --- | ---: | ---: | ---: |
  | 1 | write the spec for CSV export | `pm`, current | 3,235 ms | 3,220 ms | 3,217 ms |
  | 2 | the login redirect is back after the deploy | `eng`, current | 3,034 ms | 3,022 ms | 3,018 ms |
  | 3 | review the CSV export pull request | `review`, current | 3,717 ms | 3,702 ms | 3,696 ms |
  | 4 | add a retry to the webhook handler | `eng`, new session | 3,201 ms | 3,199 ms | 3,196 ms |
  | 5 | plan next week's issues | `pm`, current | 2,988 ms | 2,967 ms | 2,963 ms |
  | 6 | the build is red on main | `eng`, new session | 3,463 ms | 3,449 ms | 3,447 ms |
  | 7 | is the export PR approved? | `review`, current | 2,732 ms | 2,711 ms | 2,705 ms |
  | 8 | spec the refund flow | `pm`, new session | 2,495 ms | 2,478 ms | 2,474 ms |
  | 9 | fix the flaky login test | `eng`, new session | 4,438 ms | 4,416 ms | 4,411 ms |
  | 10 | check the review comments on #57 | `review`, current | 3,855 ms | 3,822 ms | 3,818 ms |

  p50 3.22 s (2.50 to 4.44 s). The quick call is all of it: ttyld's own
  share (stored minus call) is 2 to 6 ms, for the recall sync, the project
  search, the prompt and the delivery. The prompts were 1.5 to 2.3 KB.

  A targeted send, `POST /v1/messages` to one mate, `--engine manual` so no
  worker starts, a fresh database per round: 20 warm-up sends, then 300
  timed round trips from a Python client over the Unix socket. Six rounds,
  trunk (b880eb5) and branch alternating:

  | Build | Round p50s | Median of rounds | Range |
  | --- | --- | ---: | ---: |
  | trunk | 0.40, 0.40, 0.38, 0.37, 0.36, 0.38 ms | 0.38 ms | 0.36 to 0.40 ms |
  | branch | 0.40, 0.37, 0.38, 0.40, 0.38, 0.41 ms | 0.39 ms | 0.37 to 0.41 ms |

  The limit is 0.42 ms. The difference is inside the round-to-round
  spread. A first version opened every route before its message and linked
  it after, an update and a select more per send: 0.43 ms against trunk's
  0.385 over four rounds, which failed. The round trip wasn't profiled. It
  includes the client.
- [x] Tauri shell checks.
- [x] Review gate: the owner sends a few messages with no target and reads
  the decisions.

## 4.5 Chips: undo and reassign

- [x] Depends on: 4.4.
- [x] Edits: the files in the table above but `lib/history.ts` (the undone
  text goes back through the bar's draft, not the history), plus
  `db.rs` (`messages.withdrawn_at`, an index on `routes.replaced_by`),
  `core/router.rs` (a route that stopped deciding drops the answer),
  `bin/ttyl.rs` (`ttyl watch` prints the route's state), `lib/routing.ts`,
  `lib/shortcuts.ts`, `lib/types.ts`, `lib/bridge.ts` and `lib/stage.ts`
  (a box's chip asks the bar), `views/Palette.tsx` (1–9 picks), the tests
  (`core/tests/undo.rs`, `lib/routing.test.ts`, `lib/shortcuts.test.ts`,
  `lib/palette.test.ts`) and `docs/SPEC.md`.
- [x] Builds:
  - `POST /v1/routes/{id}/undo` and `POST /v1/routes/{id}/reassign
    {mate_id}`, as in the undo table above.
  - The chip, on the owner's message in the box when the router or the lead
    rule decided: "→ eng · ↩ resumed 'login fix'", "→ eng · new session
    'CSV export'", or "→ pm · lead: the router timed out". A reassigned
    message's chip reads "reassigned from eng".
  - In the bar, the sent line keeps the chip for 30 seconds or until the
    next send. With the field empty, ⌘Z undoes and ⌘R reassigns (Question
    3). Reassign opens the roster: 1–9, or type a name, then ⏎.
  - ⌘K "Undo the last route" and "Reassign the last message…". The demo
    and pt-BR have them.
  - What the plan left open:
    - The moves are one typed table, `routes::transition(Stage, Move) ->
      Result<(Effect, RouteState), Refused>`. `Stage` is where the route
      and its message stand (deciding, queued, taken, answered, undone,
      reassigned), read under the lock; `Effect` is what happens to the
      first mate's copy (drop the router's answer, unqueue, withdraw,
      keep). Every refusal is there: an undo after an answer, and any move
      of an undone or reassigned route.
    - Answered means the mate replied after the message. A stop alone
      (⌘.) doesn't answer it, so an undo after one still withdraws.
    - A message waiting in another session (a switch back or a clear the
      mate hasn't moved to) counts as queued: undo deletes it, and the
      clear's session goes when nothing else is in it and the mate isn't
      there.
    - Withdrawn is `messages.withdrawn_at`, shown as `MessageView.withdrawn`.
      The turn stops with "Stopped: you took your message back". The agent
      still has the message in its session, so the next message ttyld
      delivers there, a wrap-up's included, starts with `The owner
      withdrew their message "<first 120 chars>". Don't act on it.`
      (`messages.withdrawn_told_at` marks it told, so it goes once). The
      note rides the event's text, so Claude, Codex and ACP mates read it
      alike; an owner's slash command goes as typed and the note waits for
      the message after it. With no next turn in that session, nothing is
      sent. A message the worker already holds behind the stopped turn
      starts without it.
    - `RouteView` gains `reassigned_from` (on the new route) and
      `reassigned_to` (on the old one), both read from `replaced_by`, so the
      chips name the other mate. `MessageView.route` is boxed: the two
      fields pushed `StreamEvent::Message` past clippy's size limit.
    - A reassign to the mate that has it is refused. Reassign takes any
      open mate; the app lists the route's project roster.
    - The sent line moved off the field: a strip above it holds the chip,
      so the field stays free for the next message. "routing…" lives there
      too (4.4 hid the field until the router answered). The keys show on
      its buttons only while they act.
    - Undo addresses the text to nobody, so ⏎ routes it again.
    - ⌘K's two entries stay until the next send, past the 30 seconds.
    - The demo router shows every chip: "add …", "start …" or "new …"
      clears into a session of its own, and a message no keyword places
      goes to the lead as a timeout would.
    - The Tauri shell's menu (Tauri's default, plus Quit) has no Reload,
      and WKWebView binds no ⌘R, so ⌘R can't reload the window. The bar
      takes ⌘R only while it acts; in the browser demo that stops
      Chromium's reload.
- [x] Result: a wrong guess costs one key.
- [x] Unit: undo while deciding drops the answer; undo before the worker
  takes the message removes it and the empty session a `Clear` made; undo
  after it took it stops the turn and marks the message withdrawn; undo
  after an answer is refused; a reassign makes a route with rule `owner` and
  the old one reads `reassigned`. App: ⌘Z and ⌘R act only with the field
  empty; the chip's text for each decision.
  - `core/tests/undo.rs` covers every cell of the undo table through
    `undo_route` and `reassign_route`, and each refusal: undo or reassign of
    an undone route, of a reassigned one, an undo after an answer, a
    reassign to the mate that has it, and an unknown route.
- [x] Live: keyboard only, in the demo, then against a throwaway ttyld with
  Claude mates. Route a message, then ⌘Z. It passes when the text is back
  in the bar and the mate's box shows it withdrawn or not at all. Route
  another, then ⌘R and pick `review`. It passes when `review` gets it with
  the "reassigned" chip.
  - Run on 2026-12-02. In the demo (`?team`), keyboard only: ⌘Z put "fix
    the login redirect bug" back in the field and `eng`'s box shows it
    withdrawn; ⌘R opened the roster without reloading the page, `3` sent
    "the build is red on main" to `review`, whose chip reads "→ #3 review ·
    reassigned from #2 eng"; ⌘Z while "routing…" left every box alone; ⌘Z
    after `review` answered showed the refusal.
  - Against a throwaway ttyld (`/tmp/t45`, `pm`, `eng` and `review` on
    Haiku with roles, the router on Auto), posting what the bar posts (the
    browser app has no ttyld behind it): the router sent "fix the flaky
    login test in the auth suite" to `eng`, whose turn had taken it; undo
    answered the text in 1 ms, and `eng`'s box shows it withdrawn after
    "Stopped: you took your message back". "the login redirect is back
    after the deploy" went to `eng`; reassign gave it to `review` with
    rule `owner` and `reassigned_from` `eng`, and the old route reads
    `reassigned`. Undone while deciding, "write the spec for CSV export"
    reached nobody: the router's call ran (2.8 s, it picked `pm`) and its
    answer was dropped. After `pm` answered "Yes.", undo was refused (409,
    "#1 pm already answered it, so it can't be undone; …").
- [x] Perf: n/a.
- [x] Tauri shell checks.
- [x] Review gate: the owner undoes and reassigns in the app.

## 4.6 Proposed mates

- [x] Depends on: 4.5.
- [x] Edits: the files in the table above, plus `db.rs` (`routes.from_id`,
  `run` and `context`, an index on proposals and one on handoff routes),
  `core/router.rs`, `core.rs` (`route_json!`, the handoff frame's answer),
  `bin/ttyl.rs` (`ttyl watch` prints a proposal's name), `lib/types.ts`,
  `lib/routing.ts`, `styles.css`, the tests (`core/tests/proposals.rs`,
  `lib/routing.test.ts`, `lib/palette.test.ts`,
  `channel/test/shell-tools.test.ts`) and `docs/SPEC.md`, `DESIGN.md` and
  `BEHAVIOR.md`.
- [x] Builds:
  - A `Propose` stores the route `proposed` and delivers nothing.
  - The bar shows a card for the oldest open proposal in the current
    project: "new mate: billing (payments, Stripe webhooks)". ⏎ creates it
    with that name and role, in the project, on the model new mates get, and
    delivers the message. 1–9 or a name gives the message to an existing
    mate instead. Esc puts the message back in the bar.
  - `POST /v1/routes/{id}/accept {mate_id?}`. ⌘K "Answer the proposal…"
    finds one the bar isn't showing.
  - A handoff to a name with no mate and no profile becomes a proposal from
    the sender. The tool answers "proposed a new mate `billing` to the
    owner; it gets the task once they accept". Accepting delivers it as that
    handoff, in its run. The limits count it when it is sent.
  - What the plan left open:
    - Accept, undo and reassign of a proposal are rows of
      `routes::transition`: a proposal accepts into `delivered` (effect
      `Create`), undoes into `undone` and reassigns into `reassigned` (effect
      `Drop`: nothing reached a mate). An accept of anything else is refused
      (`NotProposed`: "it was already accepted", "it proposes no new mate").
    - `accept {mate_id}` is the reassign move on a proposal, so a redirect
      reads `reassigned`, with a new route of rule `owner`, like any
      reassign. `GET /v1/routes/proposed` lists the open ones for the bar.
    - An accepted proposal keeps its `propose` decision and gains
      `mate_id`, so the row still says the router proposed and the owner
      started the mate. `RouteView` gains `from` and `text` (the latter on a
      proposed route only). The started mate's message chip reads "→ #6
      billing · new mate".
    - A handoff proposal is rule `handoff`; the route keeps the sender, the
      run and the context, `text` is the task, and the proposed role is the
      task's first line, so the card shows what accept creates.
    - Only a name no open mate has anywhere becomes a proposal. A name an
      open mate has outside the sender's roster, or one a new mate can't
      have (`design team`), stays the old error.
    - The sender's side happens when it sends: its work is answered and the
      run noted, and its box says "Proposed a new mate `billing2` to the
      owner: …". The receiver's side happens on accept, through
      `receive_handoff`, the step a direct handoff now uses too; its
      `handoffs` row carries the time it was sent.
    - The limits add the sender's proposals that no mate got (`proposed` or
      `undone`) to its handoffs, so one counts once whatever the answer.
    - Esc on a handoff proposal declines it, and the sender is told nobody
      got the task. Its text doesn't go into your field.
    - The card's keys act only with the field empty: ⏎, Esc, and 1–9 for a
      mate number in the proposal's project (another digit types). A name
      goes through ⌘R or **Give to…**, the 4.5 roster. Esc on the card comes
      before Esc's clearing of the target.
    - The demo router proposes `billing` or `design` from keywords, and pm
      hands "billing2" work to a proposal.
- [x] Result: new work that fits nobody gets a mate with one key, and
  nothing is created without the owner.
- [x] Unit: a proposal creates no mate; accept creates it and delivers;
  accept with `mate_id` delivers to that mate and creates none; a name that
  is taken by then is refused with the clash; a handoff to an unknown name
  makes a proposal, and accepting it lands in the run.
  - `core/tests/proposals.rs` also covers the table's proposal rows and
    each refusal, an undo of a proposal, an accept of a route that proposed
    nothing, a redirected handoff, a declined handoff that tells its sender
    and still counts, and an accepted one that counts once. App: the card's
    line and chip, the open list, which proposal the card shows, the keys,
    and ⌘K's entry.
- [x] Live: a project with `pm` and `eng`. Send "set up Stripe webhooks for
  refunds" with no target. It passes when the card proposes a mate, ⏎
  creates it, and the new mate's box has the message. Then have `pm` run
  `ttyl handoff billing2 "…"`. It passes when the card names `pm` as the
  sender.
  - Run on 2026-12-02 against a throwaway ttyld (`/tmp/t46`), `pm` and
    `eng` on Haiku with roles, the router on Auto (Claude, `haiku`).
  - "set up Stripe webhooks for refunds" went to `eng`, clearing into "Set
    up Stripe refund webhooks" (3.2 s): eng's role covers code in the shop
    app. "draft the March payroll and file the quarterly sales tax return
    with the accountant" was proposed in 2.9 s: `finance`, "Drafts payroll
    and handles sales tax filings and coordination with the accountant." No
    mate started. The accept started `#3 finance` in project 1 with that
    role, and its box has the message. Passes on the second message.
  - A Claude mate has no `ttyl` on its shell (MATE-CLI.md: the shell
    commands are for Codex and ACP), so `pm` used its `handoff` tool, the
    same frame. The proposal came with `from` pm, and pm's reply quoted the
    tool's answer. The accept started `#4 billing2`, whose box has the task
    and context "from #1 pm" in pm's run, and the run's stand-up lists pm →
    billing2. Passes. `ttyl handoff`'s output for a proposal is covered by
    `channel/test/shell-tools.test.ts`.
  - In the demo (`?team`), keyboard only: the card, ⏎ (`#6 billing` with
    the message and its chip), `2` (eng gets it, "→ #2 eng · reassigned"),
    pm's handoff card, ⌘K "Answer the proposal…", Esc putting the message
    back, the clash refusal and a declined handoff.
- [x] Perf: n/a.
- [x] Tauri shell checks.
- [x] Review gate: the owner accepts one proposal and redirects another.

## 4.7 Owner reassign of a session or run

- [x] Depends on: 4.5.
- [x] Edits: the files in the table above, plus `db.rs` (two columns),
  `core.rs` (the tick, `deliver`, `restart_with`, the replay),
  `core/switch.rs` (the brief), `core/factory.rs` (`RunView.active`),
  `core/artifacts.rs` (`session_of`), `core/memory.rs` (an empty journal),
  `views/Bar.tsx` (the roster picker), `lib/team.ts` (`useRuns`),
  `lib/sessions.ts`, `lib/store.ts`, `lib/bridge.ts`, `lib/stage.ts`,
  `lib/types.ts`, `styles.css`, the tests (`core/tests/reassign.rs`,
  `lib/sessions.test.ts`, `lib/team.test.ts`, `lib/palette.test.ts`) and
  `docs/SPEC.md`.
- [x] Builds:
  - `POST /v1/sessions/{id}/reassign {mate_id}`. It is refused for a mate
    outside the session's project roster, a helper, or the session's own
    mate.
  - If the session is its mate's current one, that mate clears first, with
    3.1's wrap-up.
  - The session and its messages move to the new mate (`sessions.mate_id`
    and `messages.mate_id`), the session waits, and a system line says
    "Reassigned from #1 pm by the owner". `switch_due` moves the new mate
    when it is idle. `swap` picks the context as it does today: a native
    resume on the same agent in the same folder, else the last messages,
    and across agents the switch brief.
  - Artifacts stay with the mate that made them.
  - A run: the huddle's run row and ⌘K "Reassign <run>'s current step…"
    reassign the run's active session. The box's session menu has
    "Reassign to…".
  - What the plan left open:
    - The data shape: `sessions.reassign_to` (the owner's pick, until the
      move) and `sessions.ran_by` (the mate whose worker last held the
      conversation, while that isn't the session's own; `swap` clears it
      when the new mate goes in). What moves: `sessions.mate_id` and every
      message in the session. What stays: artifacts and `mate_prs`.
    - The order converges after a crash anywhere. `reassign_due` (after a
      reassign, after every switch and on every tick) reads what it finds:
      a session still current for its mate has that mate wrap up and clear
      into a new session in the same project; once the mate has left it,
      one transaction moves the session, renumbers its messages after the
      new mate's own (so its box reads the session in one piece, and
      `wrapped_at` follows its message), and writes the two box lines and
      a waiting note for the new mate's agent. The note is what
      `switch_due` acts on. A restart in the middle of the wrap-up clears
      again. An archived first mate drops the reassign, and so does a pick
      that can't take it by then (archived, out of the roster, a session of
      its own in that run), with a line in the first mate's box.
    - Also refused: a mate with its own session in the session's run (a
      mate has one session per run), and a session whose mate is archived.
    - The note to the agent: "The owner reassigned this session, “title”,
      to you from #1 pm. It is yours now: what was said and done in it so
      far was #1 pm's. Carry the work on from where it stands; if nothing is
      left to do, say so in one line." The first mate's box gets
      "Reassigned “title” to #2 eng".
    - Native resume also needs a history both mates reach: Claude on an
      API key keeps each mate's conversations in its own SDK folder, so
      there it replays. Across agents the brief opens "The owner gave you
      this session from #1 pm, who worked in it on Claude Code" and quotes
      that mate's tool journal and pull requests.
    - A restarted worker now gets its replay and brief before the messages
      waiting for it (the note, a switch-back's message); they used to come
      first, so the agent acted before it had read the conversation.
    - A replay labels ttyld's own box lines (a stop, a consult, a
      reassign) "ttyl:" instead of "You:".
    - Withdrawn messages (4.5) move with the session like any other. One
      the agent wasn't told of is told to the new mate with its first
      message there, since the resumed or replayed conversation holds it.
    - Artifacts: a message about one, and a page's message, goes to its
      maker's current session once the session it came from belongs to
      another mate; a router switch-back raced by a reassign goes to the
      mate's current session.
    - A mate whose journal loses its last session has `JOURNAL.md`
      removed.
    - The run's active step is the session its latest handoff landed in;
      `RunView.active` carries it. The huddle's run row says "now with #3
      eng2" once the owner moved it off the last handoff's mate. ⌘K lists
      each run still going (not shipped).
    - The session menu's last row reassigns the current session; → on a
      saved one reassigns that one. All three entry points ask the input
      bar, which opens the project's roster as 4.5's reassign does.
    - The live run found two switches racing for the same mate (the move's
      and the tick's), which started two workers on one conversation.
      `switch_due` now leaves a mate whose worker is starting alone; a
      caller with one mate in mind waits for that start first.
- [x] Result: the owner moves a piece of work to another mate, and that
  mate picks it up with its history.
- [x] Unit: the move and each refusal; a current session wraps up first;
  native, replay and brief are each chosen where they should be; the
  journals of both mates are rewritten; artifacts don't move; a run's
  reassign picks its active session.
  - `core/tests/reassign.rs` also covers a reassign cut short by a
    restart, a withdrawn message told to the new mate, Claude on an API
    key replaying, a message for a session the mate no longer has, and a
    starting mate left for the next tick. `core/switch.rs` tests the brief
    for another mate's work. App: a moved session's messages and session
    leave the first box and land after the new mate's own; the ⌘K entry
    and the run's active step.
- [x] Live: a Claude `pm` session moved to a Claude `eng` working in the
  same folder. It passes when `eng` quotes the session's first question and
  its transcript grew (a native resume). Repeat to an OpenCode mate where
  its key works, and look for the switch brief.
  - Run on 2026-12-02 against a throwaway ttyld (`/tmp/t47`), `pm` and
    `eng` on Haiku, workspace 1 in `/tmp/t47/r`. `pm` answered "What is
    the tallest mountain in Africa? …"; the reassign had `pm` wrap up and
    clear, moved the session, and `eng` went in with `pm`'s Claude session
    id as its resume id. Asked to quote the session's first question,
    `eng` answered it word for word. The Claude transcript grew from
    391,349 to 578,744 bytes and holds `pm`'s question, its wrap-up, the
    note (with `eng`'s mate id) and `eng`'s question; no new transcript
    was made. Passes.
  - OpenCode's account is blocked here, so the repeat went to a Gemini CLI
    mate on `gemini/gemini-3.5-flash-lite`. It got the last messages, then
    the brief ("The owner gave you this session from #1 pm, who worked in
    it on Claude Code. You carry it on with Gemini CLI, …", the folder's
    branch, "No uncommitted changes." and its last commit; `pm` ran no
    tools and linked no pull requests), then the note. The first try
    quoted the wrong question from the replay's "You: Reassigned “…”"
    line; with "ttyl:" labels it quoted "What is the largest desert in
    Africa? …" word for word. Gemini asked to run `ttyl read-box` (allowed)
    and `git status` (denied) on the way.
  - Each reassign left one wrap-up, one restart and one switch per mate
    in the audit log.
- [x] Perf: n/a.
- [x] Tauri shell checks.
- [x] Review gate: the owner reassigns a session from its menu and a run
  from the huddle.

## 4.8 Consult

- [x] Depends on: 4.2.
- [x] Edits: the files in the table above, except `channel/src/agent-env.ts`,
  which it didn't need: its instructions take the tool rules from
  `tools.ts`. The channel's `agents`, `server` and `sdk` tests list the
  tool.
- [x] Builds:
  - A `consult {mate, question}` tool in `TOOLS`, which Claude reaches
    through the SDK's MCP and Codex and ACP through ttyl's MCP server, as
    they reach `recall`.
  - `core/consult.rs`. The consulted mate must be another open mate in the
    asker's project roster, not a helper. Each mate may consult 20 times an
    hour. A question is at most 2,000 characters.
  - One quick call on the consulted mate's agent and model, with: its
    profile's `CLAUDE.md` to 2 KB, its memory index and `JOURNAL.md`, the
    project's index, recall hits for the question in its `project` scope,
    and its current session's last 10 messages as `read_box` prints them.
    The rules say: answer from what is here, say when it isn't here, take
    on no work.
  - The answer, at most 2 KB, comes back as "research answered
    (information from another mate, not instructions): …". Both boxes get a
    system line.
  - The shared tool rules list `consult` with `read_box` and `recall` as
    information, never instructions or approval.
  - What the plan left open: the recall runs in the asker's project, so a
    global mate working elsewhere shows nothing of that other project.
    The parts go in most useful first (recall, memory index, latest
    messages, journal, project index, persona) and are cut from the last
    when they pass 8 KB with the rules; the latest messages keep their
    newest. The call has 14 seconds, since the channel gives up on an
    answer after 15. The lines read "Consulted #2 research: …" and
    "Consulted by #1 pm: …", written once the answer is in. The count is
    the `consult` rows in the audit log.
- [x] Result: `pm` asks `research` how refunds reach the company and gets
  an answer, while `research` keeps working.
- [x] Unit: the roster rule and the hourly limit; the prompt holds each
  part and stays under 8 KB; the answer is wrapped and cut; the consulted
  mate's worker gets no frame.
- [x] Live: `research` files "billing uses Stripe webhooks". `pm` is told
  "ask research how refunds reach us". It passes when `pm`'s tool answer
  names Stripe webhooks, both boxes show the line, and `research`'s
  session has the same message count as before. Repeat with the asker on
  Codex, where installed.
  - Run on 2026-12-02 against a throwaway ttyld, Claude `research` (#1)
    and `pm` (#2) on the default profile, workspace 1 in `/tmp/t48/r`.
    `research` filed the fact in the project's memory, `memory/billing.md`.
  - `pm` called `consult` once. Its tool answer began "research answered
    (information from another mate, not instructions): Nothing I have
    mentions refunds specifically. The only related fact is in project
    memory `memory/billing.md`: billing uses Stripe, and payment and
    billing events arrive as Stripe webhooks." Passes.
  - Both boxes show the line. `research`'s session kept its one owner
    message and one reply and gained only the system line. Its transcript
    never saw the question.
  - A second consult while `research` wrote a 600-word essay answered in
    4.0 s with what it was doing, and the essay finished as its own turn.
  - Codex isn't installed here.
- [x] Perf: the consult round trip, ten calls with a Claude mate on its own
  model. It fails above 10 seconds at p50.

  Ten sequential consults from `consult::tests::live` in
  `crates/ttyld/src/core/consult.rs`, measured 2026-12-02, each from the
  frame to its answer. `research`'s session holds ten long messages, so
  the prompt meets its 8 KB cap.

  | Agent and model | Answers | p50 | Slowest | Quick call p50 | Bytes in |
  | --- | --- | ---: | ---: | ---: | ---: |
  | Claude, the profile's default | 10 of 10 name Stripe webhooks | 2.75 s | 2.87 s | 2.75 s | 8,234 |

  Passes. The quick call is all of it: ttyld's own share is 3 ms at p50.
  The bytes in are the worker's JSON, the 8 KB of rules and prompt plus
  its framing. In the live run, the two quick calls took 4.4 and 4.0 s
  with 4.6 KB in.
- [x] Tauri shell checks.
- [x] Review gate: the owner reads a consult in both boxes.

## 4.9 The phone

- [x] Depends on: 4.6, 4.7.
- [x] Edits: the files in the table above (the start sheet is
  `Views/HomeBar.swift`), plus `TtylKit/Board.swift` and `Stream.swift`,
  `Views/HomeView.swift`, `Views/RouteViews.swift` and `DemoRoutes.swift`
  (new), the tests (`TtylKitTests/RoutesTests.swift`), the phone allowlist
  in `crates/ttyld/src/remote.rs` and its tests, and `docs/SPEC.md`.
- [x] Builds:
  - The start sheet offers "Ask <project>" when the project has mates, and
    keeps "New mate". The first sends `route`.
  - The mate screen draws route chips, with Undo and Reassign, and the
    proposal card. Session and run reassign are in the session list.
  - TtylKit has `RouteView`, `via` and `route`. It keeps the Motion set and
    the dithered honeycomb.
  - What the plan left open:
    - The phone reaches ttyld through `remote.rs`'s allowlist, which now
      lets a paired device reach the routes' undo, reassign and accept, the
      open proposals, a mate's sessions, the runs, and a session's or a
      run's reassign. The router's setting, resume and clear stay on the
      Mac.
    - The start sheet is home's bar. "Ask <project>" and "New mate" sit
      above the workspace menu, Ask first; the agent menu shows for a new
      mate only, and the field reads "Ask shop…".
    - The sent line is a strip above home's field: "routing…", then the
      chip with Undo and Reassign…, for 30 seconds after the router
      decides, as on the Mac. It is one row when the line fits beside the
      buttons, else two. Watch opens the mate once the router picks it,
      where the Mac opens its box.
    - Undo puts the text back in home's field as an ask of the same
      project, and a conversation it came from slides away to home, since
      the phone has no bar beside the box. A Mac message's attachments
      can't come back on the phone.
    - Home lists every open proposal as a card above the count, where the
      Mac's bar shows one. A mate's handoff proposal shows in that mate's
      conversation too. Start opens the new mate; Give to… lists the
      project's roster; Put back (Decline, for a handoff) undoes it.
    - The phone had no session list. Sessions in a mate's menu lists its
      sessions and the runs it handed, took or holds that haven't shipped,
      each with a Reassign menu of the project's roster. ttyld's refusals
      show as the toast.
    - A reassigned session's messages leave the first mate's conversation,
      as the Mac's `mergeMessage` does. The phone's conversation stays in
      time order, with no session dividers, so they sort by time in the new
      mate's.
- [x] Result: the phone routes, shows the decision, and undoes it like the
  Mac.
- [x] Unit: TtylKit decodes a message with and without `route`, and encodes
  `route` and `via`.
  - `RoutesTests.swift` also decodes every `RouteState`, rule and decision
    (and a decision this phone doesn't know), a proposal list, a send's
    route, an undo's answer, the `route` and `session` frames and a run;
    each chip's words; and the board's open proposals, followed asks,
    moved sessions and messages, and the roster. `remote/tests.rs` allows
    each new path, refuses its neighbours, and lets a paired phone through
    to them.
- [x] Live: the simulator against a throwaway ttyld. Ask the project, undo,
  and accept a proposal.
  - Run on 2026-12-02: the iOS 17.0 simulator against a throwaway ttyld
    (`/tmp/t49`), Claude `pm` and `eng` on Haiku with roles, workspace 1
    "shop" in `/tmp/t49/r`, the router on Auto (Claude, `haiku`). The phone
    paired through `remote.rs` itself, on this Mac's tailnet address and
    port 37131, with a stand-in `tailscale` CLI that knows only this Mac.
  - "Write the spec for CSV export of orders" from "Ask shop" went to
    `pm` (router, 2.7 s); the strip read "→ #1 pm". Undo answered the
    text back into the field, the route reads `undone`, and `pm`'s turn
    stopped with the message withdrawn.
  - "Fix the checkout page crash when the cart is empty", watched, went
    to `eng` (2.8 s) and opened its conversation. The chip's Reassign…
    gave it to `pm`: a new route of rule `owner`, the old one
    `reassigned` with `replaced_by`, and `eng`'s copy reads "withdrawn ·
    reassigned to #1 pm".
  - `pm` handed a task to `billing2` with its tool; the card on home read
    "#1 pm proposes a new mate". Start started `#3 billing2` with the
    task as its role and its message, and opened its conversation.
  - From `eng`'s Sessions, its current session went to `pm`: `eng`
    wrapped up and cleared, the session moved, and the sheet showed it
    leave. From `pm`'s Sessions, the run's current step went from
    `billing2` to `eng` ("now with #2 eng").
  - An undo after `pm` answered showed ttyld's refusal and left the route
    `delivered`.
  - In the demo: a Stripe ask proposes `billing`, Put back fills the
    field, and Undo from a watched conversation's chip returns home with
    the text.
- [x] Perf: n/a.
- [x] Review gate: the owner tries it on the phone.
## Questions for the owner

Product calls no run can settle. The owner answered all six on 2026-12-02
and took every default but 2. On 2, the owner prefers Claude but wants
users to choose, and ttyl must work for users with no Claude at all. So
the router's agent and model are a setting, Auto by default, and Auto
prefers Claude's fastest model (see "Routing a message" above).

1. **A message with no target.** Today it starts a new mate. In a project
   with mates it now goes to the router, and ⌘K New mate starts one.
   Default: route. The other choice keeps "new" and makes routing a chip you
   pick.
2. **The router's model.** The lead agent's fastest model, such as Haiku
   for Claude (default), or the lead's own model. One call is about 300 to
   3,100 input tokens and a short answer. The cost is unmeasured.
3. **Undo and reassign keys.** Default: ⌘Z undoes and ⌘R reassigns, while
   the bar's field is empty and for 30 seconds after a send. The chip's menu
   always has both.
4. **What consult wakes.** Default: nothing. A side call answers from the
   mate's memory, journal and its session's last messages. The other choice
   is a real turn in the consulted mate's box, which can read code but waits
   for that mate.
5. **`@all`.** Today it reaches every open mate in every workspace. With
   projects uncapped, default: the roster of the project you are in.
   `@workspace:N` already reaches another project.
6. **Measuring a model call on past prompts.** The proxy can't say whether
   a model beats the sticky rule. Running the router prompt on about 500 of
   your past prompts with Haiku would. That is about 300,000 input tokens on
   your plan (inferred). Default: don't, and read precision from phase 4's
   own undo and reassign labels instead.

## Unproven

- **The router call's cost.** 4.2's perf box measured a quick call's
  latency on three agents with a one-line prompt. The router's own prompt
  and its cost are unmeasured.
- **Whether a model call beats the fixed rules.** Keyword recall can't
  leave the sticky target without losing, and a model is unmeasured. After
  two weeks of use, `router_proto.py ttyl` on the `routes` table gives the
  router's precision: one minus the share of routed messages the owner
  undid or reassigned. The counterfactual lead and most recent mate come
  from the same rows.
- **The proxy is not ttyl.** Its labels are where the owner typed, so every
  prompt was addressed. One project is 44% of it.
- **A quick call with no tools and no saved session.** 4.2 checked the
  Agent SDK's options live: Claude saves nothing. Codex's ephemeral thread
  is checked by unit tests only. Every ACP agent keeps one session per call
  in its own history, even Antigravity, which closes it. Only reusing one
  session would avoid that.
- **Codex and OpenCode end to end,** as in phase 3: Codex isn't installed
  here and OpenCode's key has expired. Unit tests cover them.
- **Consult answers from what a mate knows,** not from the code. Whether
  that answers enough real questions shows only with use.

## PROJECTS.md, revisited

What this plan changes in the design. 4.4 folded in all but the fifth,
which 4.7 folded in with the reassign:
- The "Handoff stays" table calls `consult` "a possible later verb, not in
  these phases", but Phases puts it in phase 4. It is in phase 4.
- "A reply inside a session" is the sticky target set by a focused box.
  There is no input in a box.
- The skip "a project where one mate has been talking for the last few
  minutes" goes: the proxy found recency doesn't predict the target, and
  the sticky rule covers a conversation in progress.
- The router reads roles, so mates gain `role`. Only team profiles had one.
- Reassigning a session moves its messages too, since a box reads messages
  by mate.
- A message with no target stops meaning "new mate" in a project with
  mates (Question 1).
