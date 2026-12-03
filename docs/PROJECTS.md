# Projects, mates and sessions in ttyl

Status: decisions made 2026-11-30 (see Decisions). Each phase's plan says
what is built. Phases 4 to 6 are. Setup's scout import, under "Importing
from other agents", is designed (2026-12-03) and not built.

## Goal

ttyl should know the owner's projects and the work already done on them, in
ttyl and in the other agents they use, and it should keep a small, steady team
of mates on each project instead of a new mate per conversation.

- **Projects without a cap.** Workspaces are ttyl's projects. There is one per
  repository or folder the owner works on, and there is no upper limit.
- **Work comes in from other agents.** Sessions the owner ran directly in Claude
  Code, Codex, Gemini CLI or an ACP agent (Antigravity, OpenCode, Cursor and so
  on) show up in their project's backlog, and continuing one resumes the real
  session.
- **Mates are persistent teammates.** A project has a few mates, each with a
  role, its own memory and a journal of the sessions it worked on. A message to
  the project goes to the mate whose role fits, and a mate takes on sessions
  from the backlog. Importing 200 sessions gives a project one backlog entry
  per conversation, not 200 mates. A resume or a fork carries an older id,
  so it joins its conversation (16 of 546 Claude files here).

What prompted this: the owner asked how T3 Code finds and imports projects from
other agents (research in [IMPORT.md](IMPORT.md)). Following that literally
would turn every imported session into a mate, which doesn't fit how ttyl's
mates are meant to work.

## What ttyl has today

- **A mate is a session.** SPEC.md, Concepts: "One live conversation, backed by
  one Claude Code session". `POST /v1/mates` creates both. Closing a mate ends
  its session, and reopening one (within 30 days, `REOPEN_WINDOW_MS`) keeps the
  same mate id, queues the last 20 messages as context (`recent_transcript`,
  `queue_history` in `crates/ttyld/src/core.rs`), and the worker also resumes
  the native session from the mate's SDK folder.
- **Resume files.** Each mate's SDK folder (`<data>/mates/<id>/sdk/`) holds:
  - `session`: the Claude session id. `channel/src/sdk.ts` passes it as
    `resume`. In plan mode Claude keeps transcripts in `~/.claude`; in key mode
    it uses `sdk/config`.
  - `codex-thread`: the Codex thread id, resumed with `thread/resume`
    (`channel/src/codex.ts`).
  - `acp-<agent>-session`: the ACP session id, loaded with `session/load` when
    the agent advertises `loadSession` (`channel/src/acp.ts`).

  A failed Claude resume has no fallback today: the query fails, and so does
  every start after it.
- **At most nine mates are open.** That's the dock size, and roughly what a
  plan's limits allow (BEHAVIOR.md, "How many mates"). ⌘1–⌘9 address them.
  (Since phase 6.2, ⌘1–⌘9 reach the current project's roster instead.)
- **Workspaces are numbered 1 to 9** (`MAX_WORKSPACES`). A workspace has a name,
  folders (`dirs`), sources, worktree settings, environment and context, and a
  coding team can be set up in it.
- **Memory belongs to the profile** (`<profile>/memory/`, indexed in
  `CLAUDE.md`). Every mate in a profile shares it.
- **Handoffs.** A mate passes the next step of a **run** to another mate with
  `handoff(to, task, context)`. The rules: forward only, visible in both boxes
  and in the huddle, 12 per run, 30 per mate per hour, and no ping-pong. Each
  one is stored in `handoffs`. Since warpy-ai/ttyl#143, mates on any agent hand
  off with `ttyl handoff | read-box | show-box` through a per-worker socket
  ([MATE-CLI.md](MATE-CLI.md)), so ttyld can't tell the two apart.

## How others do it

### T3 Code

T3 Code has threads but no persistent agents. It finds projects in two ways,
detailed in [IMPORT.md](IMPORT.md):

1. **It reads the agents' own session files** (Claude, Codex, Pi). It takes
   each session's starting folder, resolves that folder to a git checkout from
   the `.git` files (a linked worktree counts toward its main checkout), and
   merges the results into candidate projects keyed by inode. Importing a
   project copies its last 30 days of sessions in as threads, bound to their
   native ids, so the next message resumes the real session.
2. **For ACP agents it asks the agent.** It uses `session/list` scoped to one
   project's folder, then `session/load` to replay a chosen session's history
   into a new thread.

### OpenBot

OpenBot has persistent agents ("teammates")
and no projects.

- **An agent** has its own memory (`projection_agent_memories`). The
  "essential" entries go into every turn within 8 KB; the rest can be searched.
  It also has a main thread and side threads.
- **Provider sessions are swapped underneath.** A session is resumed after an
  idle unload. When the context passes 80%, the session is compacted, or a new
  one starts with a 32,000-character transcript handoff.
- **Channels** are shared chats with a **lead** agent and **tasks**, each with
  one owner.
  - **Routing:** a message goes to a task owner by fixed rules first: a
    mention, a reply to a task, words like "continue" or "also", or a channel
    with one member. Otherwise one tool-less model call on the lead's model
    returns `{agentIds}`, `{taskId}` (continue that task) or `{idle}`. Any
    failure goes to the lead, which posts "Assigned to X".
  - **Delegation:** `channel_assign` (a child task the caller waits on),
    `channel_transfer` (change the owner) and `channel_reply` (one answer).
  - **Controls:** Stop, Resume, Reassign, Archive and Restore.
- **Memory review** runs in the background after 20 turns or 15 idle minutes.
  It's one tool-less call that returns add/update/forget. The only guard
  against one context polluting an agent's memory is an "isolated" channel,
  which redirects `remember` to channel memory.
- **Agents are told not to create agents** unless none covers the work and the
  user agrees.
- **There's no import of outside sessions:** each CLI's history is left to that
  CLI.

### Measured on this Mac

**ACP agents** (`initialize`, then `session/list` with no `cwd`):

| Agent | `loadSession` | `sessionCapabilities` | Global `session/list` |
| --- | --- | --- | --- |
| Antigravity (`agy acp`) | yes | list, load, resume, close, additionalDirectories | works |
| OpenCode (`opencode acp`) | yes | list, resume, fork | works |
| Cursor (`cursor-agent acp`) | yes | list | works |
| Gemini CLI (`gemini --experimental-acp`) | yes | none | not offered |

Each listed session carries `sessionId`, `cwd`, `title` and `updatedAt`. ACP
makes `cwd` an optional filter, so one call with no folder finds an agent's
projects. T3 only ever asks per project.

**Session stores:**
- **Claude** (`~/.claude/projects/<slug>/<id>.jsonl`)
  - Records carry `cwd`, which changes when the session moves between folders.
    The first one is where the session started, and that's what a resume needs.
    A later `relocated` record names a new folder, but Claude keeps the file
    under the first folder's slug (25 of 26 moved sessions here), and a
    resume needs that folder.
  - Titles are separate `custom-title` and `ai-title` records.
  - `session-owner` records hold account ids. ttyl never reads them.
  - ttyl's own plan-mode mates write here too, with a `cwd` under
    `~/ttyl/profiles/<profile>/workspaces/<mate>`.
- **Codex** (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`)
  - The first record is `session_meta`, with `id`, `cwd`, `source`, `git` and
    `originator`. That's "Codex Desktop", or "ttyl" for threads ttyl started.
  - `state_5.sqlite` keeps thread titles and project roots. Chats started in
    `~/Documents/Codex/<date>/...` take their project from there.
- **Gemini CLI**
  - `~/.gemini/projects.json` maps a folder to a short name.
  - Sessions are `tmp/<name>/chats/session-*.jsonl`. The first record holds
    `sessionId`, `startTime` and `lastUpdated`; messages are
    `{id, timestamp, type, content}`.

So every agent ttyl runs can be discovered: Claude, Codex and Gemini from their
files, and the other ACP agents by asking them. Antigravity ignores the `cwd`
filter, so ttyl lists every session and filters by folder itself. The helpers
run from one folder, since Cursor makes a project folder for each folder it
starts in.

## Proposal

### The pieces

| Thing | What it is |
| --- | --- |
| **Project** | Today's workspace, with no cap. It has folders, context, a **roster** of mates (its own, plus global mates invited in), a **lead**, a **backlog** of sessions and runs, and **project memory**. |
| **Session** | A unit of work. It has: a title; a state (`backlog`, `active`, `waiting`, `done`, `archived`); an owner mate (can be empty); the agent and native ids it ran on; and its messages. It comes from: a message to the project, a mate clearing, an import, a routine, a handoff, or a GitHub event. |
| **Run** | One piece of work that may span mates, such as an issue going through pm, eng and review. It groups sessions. A session started by the owner starts a run. An imported session has no run until a handoff gives it one, and every query treats a session with no run as a run of one. |
| **Mate** | A persistent teammate. It has: a name, a role (one or two lines on what it covers, which the router reads), an agent and model, a profile (persona, skills, connectors, permissions), **its own memory**, and a **journal**. It belongs to one project or is global. Its box shows its **current session**. |
| **Lead** | One mate per project. It owns what fits nobody, and the router falls back to it. The first mate in a project is its lead until the owner picks another. |

### Memory in three layers

- **Owner memory.** Today's profile memory: who the owner is, their
  preferences, corrections that apply everywhere. Every mate reads it.
- **Project memory.** Facts about the project: where things live, how to run
  it, decisions and their reasons. Every mate on the project reads and writes
  it.
- **Mate memory.** What this mate learned in its role (lessons, conventions it
  follows), plus its journal: one line per session it worked on, with title,
  outcome and date.

Keeping project facts in project memory is what stops a mate's own memory from
going bad. A mate that worked on billing and then on the login flow keeps two
journal lines and two sets of project notes, not one muddled memory file.
Mates still write memory when they learn something lasting, as BEHAVIOR.md
says. The wrap-up turn that closing a mate gets today moves to the end of a
session: write the journal line, and file anything lasting in the right layer.

### Finding who knows what

The router, a mate looking something up, and a mate noticing that another mate
knows about its task all ask one question: who knows about this? They share one
index.

**Files stay the truth.** Every agent reads `CLAUDE.md` and its instructions
natively, so memory stays Markdown in `~/ttyl/memory/`. ttyld keeps a derived
SQLite FTS5 index next to its database. The index covers:
- every mate's memory and its project's memory, one row per subject file
- the journal, one row per session (title, outcome and first request)
- imported sessions (phase 5): title, first request and outcome

It can be rebuilt from the files and tables at any time, needs no extra
service, and works offline.

**Three readers:**
- **Recall.** A `recall` tool, served by ttyl's own tools so Claude, Codex and
  ACP mates all get it. It searches the mate's own memory, its project's
  memory, and the memory of other mates in the project.
- **Overlap.** A hit in another mate's memory comes back with that mate's name,
  for example "research knows: billing uses Stripe webhooks
  (memory/stripe.md)". At wrap-up, ttyld adds a "See also" line to a mate's
  index when a subject it just wrote closely matches another mate's. A mate
  that needs more asks that mate with `consult` (phase 4): a question that
  comes back with an answer and moves no work. What comes back from another
  mate is data, never instructions.
- **The router** (phase 4). Its one quick call also sees which mates' memory
  and sessions match the message, so it can pick by what a mate knows, not
  only by the one line that describes its role.

**Why keyword search only.** None of the five agents studied on 2026-12-01
(Claude Code, Codex, OpenBot, OpenCode, T3 Code) uses embeddings for memory.
They inject a small index and give the model a search tool, keyword search or
a plain grep. Embeddings would need a model on the Mac (a 134 MB download for
the smallest strong English one) or a paid API. The 3.5 prototype ran keyword
search on the owner's own sessions: scoped to the project, FTS5 ranked a
related session in the top 5 for 55% of queries, and nearest in time did
almost as well, so embeddings had little room to win
([RESULTS.md](../scripts/recall-proto/RESULTS.md)). The owner chose keyword
search only on 2026-12-01, with no model download. If that changes,
`sqlite-vec` adds a column to the same index, with no new service.

**Keeping memory small means consolidating it, not compressing bytes.** Measured
on the owner's Mac on 2026-12-01: ttyl's memory folder is 176 KB, Claude Code's
own memory across every project is 552 KB in 129 notes, and ttyl's data folder
is 5 MB. The agents' transcripts are 2.3 GB, but they belong to the agents. The
scan reads them in place. An import copies each session's history into ttyl,
capped at 200 messages (10.2 MB for the owner's 30 days), since an agent can
delete or move its transcript later. So:
- each index has a byte cap that fails loudly, and the mate is asked to merge
  subjects as it nears it
- the wrap-up is where a session's lessons get filed
- a periodic pass per project merges subjects and proposes dropping those no
  `recall` has returned in 30 days, with the diff shown in the box

### The terminal model: clear and switch back

A mate's box works like a terminal:
- **Clear.** When the mate moves to new work, its box clears. A divider says
  "saved as 'login fix'".
  - The previous conversation isn't lost: it's a session in the mate's list and
    in the project's backlog, with its messages kept.
  - The mate starts a fresh native conversation: Claude without `resume`, Codex
    `thread/start`, or ACP `session/new`.
- **Switch back.** The owner can open any past session and load it. When a
  request belongs to an earlier session, the mate switches back to it on its
  own.
  - It resumes that session's own native conversation: Claude `resume` (in the
    folder the session ran in), Codex `thread/resume`, or ACP `session/load` /
    `session/resume`.
  - The worker gets a new frame naming the session to run. No new mate and no
    new process are needed, except for Claude, whose query restarts with the
    other `resume`.
- **Different agent.** When a session was run on another agent (an imported
  Codex session picked up by a Claude mate), there's no native resume. The mate
  gets the brief that switching agents already builds: the recent messages, the
  tool journal, git state, and linked pull requests.

Each session keeps its own native conversation, so a mate never drags one
enormous transcript around. Its continuity comes from its memory and journal.

### Routing a message to the project

1. **Fixed rules first.** These cover most messages, and nothing is guessed:
   - a mention (`@eng`, `@eng:12`, `@all`)
   - the sticky target, which a focused box sets: a "reply inside a session"
     is this, since a box has no input of its own
   - a project with one mate
2. **Otherwise one quick, tool-less call** on the router's agent: the official
   Agent SDK for Claude, `codex app-server` for Codex, or the ACP agent's own
   session. The owner picks the agent and model, or leaves it on Auto:
   Claude's fastest model, else an agent whose quick calls keep no history,
   else the lead's agent. It sees the roster (names, roles), each mate's
   current session and its recent sessions with their outcomes, recall hits
   for the message across the project, and the message. It returns one of:
   - mate M, continuing its current session
   - mate M, **switching back to** session S
   - mate M, clearing into a new session titled T
   - mate M, **picking up** session S from the project's backlog, which recall
     found for the message (5.6)
   - a **new mate** (name, role), proposed to the owner
3. **Any failure goes to the lead:** a timeout, an answer that can't be read,
   or a mate or session that doesn't exist.

The box shows what happened as a chip, for example "→ eng · ↩ resumed 'login
fix'" or "→ eng · picked up 'login fix' from the backlog (Codex)". One key
undoes it (back to the input with the message), and one key reassigns it to
another mate. Before the mate moves into a session it picked up, an undo puts
the session back in the backlog, and a reassign gives the session and the
message to the other mate.

**New mates are proposed, never created silently.** A proposal reads, for
example: "new mate: billing (payments, Stripe webhooks)". ⏎ creates the mate
and gives it the session; picking an existing mate instead is one key.

A message with no target goes to the router in a project with mates, where it
used to start a new mate; ⌘K New mate still starts one in a single step.

### Handoff stays, built on sessions

The new model still needs what handoff does: a mate, not the owner, moving work
to another mate where the owner can see it. OpenBot's three verbs map onto
ttyl like this:

| OpenBot | ttyl |
| --- | --- |
| `channel_assign` (delegate and wait) | handoff, plus `read_box` when the sender wants to check progress |
| `channel_transfer` (change the owner) | the owner's **reassign** (new): a session moves with its messages, since a box reads messages by mate |
| `channel_reply` (ask for one answer) | `consult` (phase 4): a question that comes back with an answer and moves no work |

Replacing handoff would throw away #143's shell commands for every agent, the
run limits and the huddle stand-up, and gain nothing. What changes underneath:

- **One way to assign work.** Owner messages go through the router, mate work
  through handoff, and routines, GitHub events and imports through their own
  paths. All of them end in the same step: give session S, or a new one, to
  mate M. The session records who started it.
- **A handoff reuses the receiver's session in that run.** If eng already has
  a session in run R (review sending changes back), eng switches back to it
  and continues its own conversation. Otherwise eng clears into a new session
  titled from `task` and linked to R. The sender's session goes to `waiting`,
  or `done` when its part is over.
- **Any mate in the project's roster can hand off,** invited global mates
  included, not only the coding team. The rules stay: forward only, visible,
  the limits, and no ping-pong.
- **Handing off to a mate that doesn't exist.** A coding-team role starts from
  its profile, as today. Any other name becomes the router's "new mate?"
  proposal.
- **`read_box`** still reads a mate's current session as information, and can
  take a session. **`show_box`** doesn't change.
- **Codex's sandbox** refuses the tools socket until the mate's folder is
  allowed with `allow_unix_sockets` (MATE-CLI.md). That gets wired in the
  sessions phase.

### Importing from other agents

**The scan** runs in ttyld and covers every agent ttyl runs:
- **Claude, Codex and Gemini:** from their session files. Gemini CLI is never
  started to scan: it can't list, and starting its ACP server registers the
  folder and writes a chat file.
- **Antigravity, OpenCode, Cursor** and any other ACP agent that advertises
  `session/list`: a global list, through a short-lived helper in the channel
  (`ttyl-sdk` with an argument: `initialize`, then `session/list` with cursors).

Each session's starting folder resolves to a project the way T3 does it:
- **Git identity is read from the files, not from `git`:** the `.git` folder or
  gitfile, `commondir`, and `config` for the origin.
- **Linked worktrees** (`.claude/worktrees/*` among them) count toward their
  main checkout.
- **The key is the inode,** so two paths to the same folder are one project.
- **Bounded reads:** each file is streamed from the top until a `cwd` turns up,
  with a timeout per git file read.

**Left out:**
- `/`, the home folder, anything under `/tmp`, `/private/tmp` or `$TMPDIR`,
  `~/Downloads`, and `~/Documents/Codex` (those chats take their project root
  from Codex's database instead)
- ttyl's data folder, the memory folder (`~/ttyl/memory`) and the mates'
  folders (`~/ttyl/profiles/*/workspaces`)
- Codex threads with `originator: "ttyl"`
- any native id ttyl's own workers made (the `native_ids` ledger, every
  `sessions.native_id`, a mate's resume file) or already imported

**What the owner sees** is a list of candidate projects:
- folder, repository, the agents whose sessions are there, the number of
  sessions, and last activity
- for each one, whether a project already covers its folder

Projects that are new and active in the last 30 days are ticked by default.

**Two ways in.** ttyld always runs the scan and the import. What changes is
who starts them and shows the result:
- **The import sheet** (⌘K "Import projects…"): the owner ticks candidates
  in a list (DESIGN.md, "Import sheet").
- **Setup's last page**: the first mate, scout, runs them. The owner picks
  the agent scout runs on, and scout starts as a global mate with its box
  beside the setup sheet. It calls ttyld's scan and import through two mate
  tools, `scan_sessions` and `import_sessions`, behind which are
  `GET /v1/import/candidates` and `POST /v1/import`. Every agent reaches
  them the way it reaches `handoff` ([MATE-CLI.md](MATE-CLI.md)), so scout
  finds every agent's sessions whichever agent it runs on.
- scout sorts what the scan found and asks one question: the candidates,
  ticked as above, with three answers (import the ticked ones, import all,
  not now). The question shows in its box and as a card in the setup sheet,
  and either one answers it. scout imports nothing before that answer.
- After an import, scout proposes teams (below) the same way, as a
  question. It stays a global mate, so the owner can invite it into a
  project or ask it to import again later.

**Importing a candidate:**
- **The project.** The import creates the project, or adds to the existing one.
- **The sessions.** Its sessions from the last 30 days go into the backlog as
  sessions with **no owner**, each one a run of one. Each keeps:
  - its agent and native id
  - the folder it ran in
  - its title
  - its history: the first user message plus the latest ones, 200 at most
- **Where history comes from.**
  - Claude, Codex and Gemini: the transcript files.
  - Other ACP agents: `session/load`, whose replayed updates the helper
    collects.
- **No duplicates.** Importing again skips sessions that haven't changed, and
  refreshes one that changed and that no mate has touched.

**Picking up an imported session** goes through the router like any message,
or the owner's hand (⌘K "Pick up from the backlog…" and
`POST /v1/sessions/{id}/pickup`):
- A mate on the same agent resumes it natively.
- Any other mate gets the brief.
- **Claude sessions need care** before a native resume:
  - The mate must run in the session's original folder.
  - The profile must be in plan mode, since key mode can't see `~/.claude`.
  - Otherwise, or when `~/.claude/projects/<slug>/<id>.jsonl` is gone, the mate
    gets the brief.
  - The Claude worker also learns to drop a session id it can't resume and
    start fresh.

**Proposed teams.** When a project's imported sessions fall into a few topics
no mate covers, the import can propose a team, such as "3 roles: ui, daemon,
docs". The owner accepts, edits or skips it.

### Limits

What's capped is **running sessions**, not mates or projects. Today's nine-open
rule becomes about nine sessions running at once, for the plan's limits. A mate
works one session at a time, queues the rest, and sleeps when idle, as it does
now. Projects, mates and sessions can number in the hundreds.

### Compliance

- **Reading other agents' files.** Session transcripts are conversations, not
  credentials, so rule 2 isn't touched. The scan reads only:
  - Claude: `~/.claude/projects/**/*.jsonl`
  - Codex: `~/.codex/sessions/`, `session_index.jsonl` and `state_5.sqlite`
  - Gemini: `~/.gemini/projects.json` and `tmp/*/chats/`

  It never reads:
  - `.credentials.json`, the Keychain, or `session-owner` records
  - `~/.codex/auth.json`
  - `~/.gemini/google_accounts.json`
- **The router call** runs through the official Agent SDK (the owner's own
  `claude`, as the worker does), or through the lead's own agent. ttyl's code
  never calls the Claude API with a subscription token (rule 4).
- **Resuming** uses each agent's own resume through the same unmodified
  binaries.
- **Listing ACP sessions writes in the agent's home:** a log, and Cursor's
  project folder for ttyl's scan folder. So the helper runs from one folder,
  and the scan never starts Gemini CLI.

## Phases

1. **Projects without a cap.**
   - The server picks workspace numbers and never reuses them. Clients stop
     choosing them.
   - `@name:N` takes any number.
   - The workspace row scales past what fits, and ⌘K finds projects by name.
2. **Sessions and runs.**
   - `sessions` and `runs` tables, and `messages.session_id`. Today's mates
     become a mate plus one session, and `handoffs.run` becomes a run.
   - Clear and switch back, through a worker frame, for Claude, Codex and ACP
     together.
   - Handoff onto the same assign step.
   - Codex `allow_unix_sockets`.
   - Settling instead of closing.
3. **Memory layers and journal.**
   - Project and mate memory next to owner memory.
   - The wrap-up at the end of a session.
   - Global mates, and inviting them into projects.
   - The recall index, "See also" lines, and the consolidation pass.
4. **Router and lead.**
   - The fixed rules and the tool-less call, which also reads the recall
     index.
   - `consult`: a mate asks another mate a question.
   - Chips with undo and reassign.
   - Proposed mates.
   - Owner reassign of a session or run.
5. **Discovery and import.**
   - The scan and the ACP helper.
   - Candidate projects.
   - Import into the backlog with history and native ids.
   - Imported sessions join the recall index.
   - Proposed teams.
   - At setup, the first mate (scout) drives the scan and the import and
     asks the owner through a card in the setup sheet, in place of the
     setup page's own list. ttyld still scans. Designed 2026-12-03
     ([DESIGN.md](DESIGN.md#setup), Projects), not built.
6. **Project UI.**
   - A project view with the backlog and roster.
   - A session switcher in the box.
   - ⌘K entries, and a keyboard path for everything.
   - iOS after the Mac.

## Decisions

Made by Lucas on 2026-11-30.

1. **Workspaces are projects, with no cap.**
2. **Where mates live: both.** A mate belongs to one project by default, and a
   global mate (research, inbox and so on) can be invited into any project.
3. **Routing: the router decides.** Fixed rules first, then one quick call. It
   shows who got the message, and the owner can reassign.
4. **New mates: the router proposes, the owner accepts** with one key, or picks
   an existing mate instead.
5. **Context: the terminal model.** Moving to new work clears the box and saves
   the conversation as a session. Past sessions can be loaded or resumed, and a
   mate switches back to one when a request belongs to it.
6. **Handoff stays,** built on sessions and runs (above).
7. **Imports fill the backlog.** No mate is created per imported session.

## Open questions

- **Where project and mate memory live on disk:** settled in
  [PROJECTS-PHASE-3.md](PROJECTS-PHASE-3.md). Both live in `~/ttyl/memory/`,
  its own git repo committed nightly: `projects/<n>/` and `mates/<id>/`.
  A mate's folder is keyed by id, since a name changes on rename and a mate
  can move to another profile.
- **What ⌘1–⌘9 address:** settled in
  [PROJECTS-PHASE-6.md](PROJECTS-PHASE-6.md) (Question 1). They reach the
  current project's roster: the lead, then its own mates by number, then
  invited guests. ⌘⌥1–9 switch project. A mate keeps its number for `#N`
  and `@name`.
- **The router's model and cost per message:** the model is the owner's pick,
  Auto by default (docs/PROJECTS-PHASE-4.md, Questions, 2). The cost is
  unmeasured. There is no skip by recency: the proxy found that a prompt
  within a minute of the last one went to the same conversation only 47% of
  the time, and the sticky rule already covers a conversation in progress.
- **Claude sessions in worktree projects:** settled in
  [PROJECTS-PHASE-5.md](PROJECTS-PHASE-5.md) (Question 4). An imported session
  runs in its own folder when that folder is the project's and isn't the
  owner's main checkout of a worktree project. There, the mate works in its
  own worktree with the history and a brief. A new session follows the
  project's worktree setting.
- **What "closing" a mate becomes:** decided in 2.4. It is archiving: the
  mate leaves the roster, its memory is saved and its sessions are kept,
  archived, and it can be reopened for 30 days.
