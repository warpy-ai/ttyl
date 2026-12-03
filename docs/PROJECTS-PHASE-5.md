# Projects phase 5: plan

Status: built. Every PR below merged by 2026-12-03 (#233 to #247, with
#236 and #240 keeping test runs out of the agents' homes), each
review-gated one after the owner's review.

Goal: ttyl finds the projects the owner already works on with other agents
and brings their recent work in. A **scan** reads Claude Code's, Codex's and
Gemini CLI's session files and asks each ACP agent that can list its
sessions (Antigravity, OpenCode, Cursor and the rest) for them. Each
session's folder resolves to a **candidate project**: its git checkout,
with linked worktrees counted toward the main one. The owner ticks
candidates, and the **import** puts each one's sessions from the last 30
days into the project's **backlog**: sessions with no mate yet, each with
its agent, native id, folder, title and history (the first owner message
plus the latest, 200 at most). Backlog sessions join the recall index. A
mate **picks one up** later, from the router or by the owner's hand. On the
same agent, in the session's folder, it resumes the real session.
Otherwise it gets the history and a brief. An import into a project with
no mates can **propose a team**, which the owner accepts one mate at a
time. Every agent ttyl runs gets the same treatment. Design and decisions:
[PROJECTS.md](PROJECTS.md), "Importing from other agents" and
"Compliance". T3 Code's version: [IMPORT.md](IMPORT.md).

Not in phase 5:
- the project view, a backlog list and the session switcher (phase 6)
- the phone (phase 6 brings the backlog to iOS after the Mac)
- importing Pi or other agents ttyl doesn't run
- a background rescan (see Questions, 6)

## What the code says today

- **There is no backlog and no ownerless session.** `SessionState` is
  `active`, `waiting`, `done` or `archived` (`crates/ttyl-api/src/api.rs`).
  `sessions.mate_id` may be NULL in the schema and in `SessionView`, but
  every writer sets it (`sessions::start`, `of_run`, the reassign's
  `move_rows`). An unknown state parses as `done` in ttyld and on the phone
  (`SessionState(rawValue:) ?? .done`).
- **Every message belongs to a mate.** `messages.mate_id` is `NOT NULL`. The
  box, unread counts and the inbox read messages by mate. The replay a
  restarted worker gets (`recent_transcript`) and a session's recall row
  read them by `session_id`.
- **4.7 already moves a session and its messages between mates.**
  `reassign_session` and `move_rows` (`core/sessions.rs`) set
  `sessions.mate_id`, renumber the session's messages after the new mate's
  own, write a box line and a waiting note, and `switch_due` moves the mate
  in when it is idle. A pickup is that move from nobody.
- **`swap` picks native resume, replay or the brief.** Native when the
  session ran on the mate's agent, in the folder the mate launches in
  (`ran_in == launch.cwd`), and the history is reachable
  (`shares_history`: not Claude in API-key mode). Otherwise the last 20
  messages, plus `switch::brief` when the agent differs. The launch folder
  is the workspace layout's (`workspaces::layout`): its first folder, or
  the mate's own worktree when worktrees are on. A session never pins its
  own folder.
- **A failed native resume starts fresh, without context.** Claude's worker
  drops a session Claude Code calls gone (`startOver` in
  `channel/src/sdk.ts`), Codex's starts a new thread when `thread/resume`
  fails, and the ACP worker starts a new session when `session/load` fails.
  None of them asks ttyld for the replay.
- **The ACP worker ignores updates outside a turn** (`if (!turn) return` in
  `createAcp`), so the history a native `session/load` replays never echoes
  into the box.
- **Recall skips sessions without a mate.** `STALE_WITH_ROWS`
  (`core/recall.rs`) inner-joins `mates`. A row with no `mate_id` reads as
  the project's memory in `SEARCH` and in `project_hits`.
- **Quick calls need a mate.** `quick_call(mate_id, Ask)` builds its launch
  from the mate's profile. The router borrows the lead's. A project with no
  mate has no profile to ask with.
- **Proposals exist** (4.6): a `routes` row in state `proposed` with a
  `Propose { name, role }` decision, a card in the bar, and
  `POST /v1/routes/{id}/accept`. Every proposal so far carries a message.
- **ttyl's own sessions are known by id.** `sessions.native_id` (written
  when a mate leaves a session) and each mate's resume file
  (`<data>/mates/<id>/sdk/session`, `codex-thread`, `acp-<agent>-session`).
  Codex threads ttyl starts carry `originator: "ttyl"`. Claude sessions
  ttyl's mates run say `entrypoint: "sdk-ts"`, as any Agent SDK app's do.
- **The catalog** (`agents.rs`) has `keeps_history` per agent and no flag
  for listing sessions. `agents.ts` starts Gemini CLI as an ACP agent
  (`gemini --experimental-acp`).
- **Nothing scans or imports.** No module reads another agent's files, and
  the app has no import view. Projects are created with
  `POST /v1/workspaces` (`PutWorkspace`, with `dirs`), numbered by ttyld.
- **Phase 4 is merged** (#219 to #232), so phase 5 starts from a clean
  trunk, 034a65a or newer.

## Measured on the owner's Mac

Run on 2026-12-02 with
[`scripts/import-proto/import_proto.py`](../scripts/import-proto/import_proto.py).
It reads only the paths PROJECTS.md's "Compliance" lists, skips
`session-owner` records without decoding them, copies Codex's
`state_5.sqlite` and ttyl's database before opening them, and prints counts
only. The ACP part ran each agent from a throwaway folder under `/tmp/t5`
and never called `session/new` or `session/load` on the owner's sessions.
Rerun with `python3 -I scripts/import-proto/import_proto.py acp`, then
`scan --acp /tmp/t5/acp.json` and `history`.

**Sessions per agent.** All time, with the last 30 days in parentheses
where they differ. Antigravity, OpenCode and Cursor are what `session/list`
returned. Codex's are the Codex Desktop app's files: the `codex` CLI isn't
installed.

| Agent | Sessions | ttyl's own (by id) | Excluded folder | Folder gone | In a project | Via a linked worktree |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Claude Code | 914 (662) | 7 | 75 | 34 | 798 (546) | 28 (25) |
| Codex | 87 (4) | 4 | 31 | 0 | 52 (0) | 3 (0) |
| Gemini CLI | 7 | 0 | 3, and 1 with no folder | 0 | 3 | 0 |
| Antigravity | 17 | 0 | 13 | 0 | 4 | 0 |
| OpenCode | 12 | 0 | 12 | 0 | 0 | 0 |
| Cursor | 3 | 0 | 3 | 0 | 0 | 0 |

- **1,040 sessions, 857 in a project, 553 of them from the last 30 days.**
- **Excluded folders: 137.** 100 under `/tmp` or `$TMPDIR`: 72 Claude, 13
  Antigravity, 9 OpenCode, 3 Cursor and 3 Gemini CLI sessions. 26 of those
  are in ttyl's own live-check folders (`/tmp/t<N>`). Then 31 Codex chats
  in `~/Documents/Codex` with no project root in `state_5.sqlite`, 3 Claude
  sessions in the home folder, and 3 OpenCode sessions at `/`.
- **ttyl's own by id: 11.** 7 Claude ids from ttyl's database and resume
  files, 4 Codex threads with `originator: "ttyl"`.
- **Folder gone: 34 Claude sessions.** 25 of them sit under a checkout that
  still exists, mostly deleted `.claude/worktrees/*` folders. 9 have
  nothing above them.
- **How Claude sessions came in,** of the 798 in a project: the desktop
  app 689, the Agent SDK (`sdk-ts`) 76, the VS Code extension 27, the CLI 6.
  66 of the 76 SDK sessions are in one project no ttyl workspace covers.
- **Titles.** Claude: 377 renamed by the owner, 114 with an AI title, 307
  (38%) with none. Codex: 2 of 52 in `session_index.jsonl`. Gemini: none.
  Antigravity: all 4 from `session/list`.
- **Moved sessions.** 26 Claude sessions have a `relocated` record. None
  moves to another project. 25 of the 26 files stay under the slug of the
  first folder, so the first folder is the one a resume needs.
- **Forks and resumes.** 546 Claude files in the slice are 530
  conversations: 16 files carry an older session's id.

**Candidate projects: 22.** Every one has a session in the last 30 days.
One is already a ttyl workspace.

| What | Count |
| --- | ---: |
| Git checkouts | 20 |
| Plain folders with no git | 2 |
| Projects reached through linked worktrees too | 6 (1 to 8 worktrees each) |
| Projects with sessions from more than one agent | 4 |
| Projects with sessions from more than one folder | 6 (up to 9 folders) |
| Sessions per project in the slice | p50 10, p95 70, max 247 |

**Scan time.** 1,008 session files, 1.97 GB, and 40 git files read. Three
runs per mode, in four processes:

| Mode | What it reads | Time |
| --- | --- | ---: |
| Cold | every file from the top until its folder (line 3 at the median, 46 at most) | 66 to 75 ms; the first run of a process 75 to 426 ms |
| Warm | a stat per file; unchanged files reuse what the last scan found | 10 to 14 ms |
| Deep | every Claude file to the end, for `relocated` and titles | 3.8 to 6.4 s |

The OS page cache can't be emptied without sudo, so only the first run of
the day read the disk (426 ms). The cold scan's cost is opening 1,008
files. The deep scan's is reading 1.97 GB.

**History, 200 messages at most.** The first owner message plus the
latest: owner text and the agent's text replies, tool calls and preamble
left out. Sessions in a project from the last 30 days, read in place:

| Agent | Sessions | Read time | Messages | Over 200 | Kept text |
| --- | ---: | --- | --- | ---: | --- |
| Claude Code | 546 | p50 3.5 ms, p95 24 ms, max 180 ms, 4.3 s in all (1.3 GB) | p50 6, p95 112, max 457 | 12 | p50 6 KB, p95 76 KB, max 539 KB, 10.2 MB in all |
| Codex (all time) | 52 | p50 0.5 ms, max 7.6 ms | p50 9, p95 690, max 785 | 13 | 3.2 MB in all |
| Gemini CLI | 3 | under 2 ms | 2 each | 0 | 14 KB at most |

Kept text is 0.5% of a Claude file at the median, so the history costs the
read, not the storage.

**ACP agents.** Each started in `/tmp/t5/acp/<agent>`, then `initialize`,
`session/list` with no folder (paged), the same again, and a list scoped to
the throwaway folder:

| Agent | `initialize` | `session/list` | Sessions | Scoped list | Capabilities |
| --- | ---: | ---: | ---: | --- | --- |
| Antigravity | 474 ms | 1,520 ms, then 5 ms | 17 | all 17: it ignores `cwd` | list, load, resume, close, additionalDirectories |
| OpenCode | 1,014 ms | 47 ms | 12 | 0 | list, resume, fork |
| Cursor | 503 ms | 16 ms | 3 | 0 | list |
| Gemini CLI | 1,292 ms | not offered | | | none |

Every listed session had a folder, a title and a time. No listing added a
session, since each count was the same before and after. Starting an agent
does write in its home:
- **Gemini CLI**, on `initialize` alone, registered the folder in
  `~/.gemini/projects.json` and made `tmp/<name>/` with a chat file and
  `history/<name>/`.
- **Cursor:** `~/.cursor/projects/<slug of the folder>`.
- **Antigravity:** a log and an `implicit/*.pb` file per start, and
  rewrites of its summary databases.
- **OpenCode:** a log, and rewrites of its plugin `bun.lock` and
  `package.json` and of `storage/project/global.json`.

**Loading a session.** On a throwaway Antigravity session made in
`/tmp/t5` with two one-line turns (7.96 and 5.14 s), `session/load` in a
second process took 1,207 ms and replayed 2 `user_message_chunk` and 2
`agent_message_chunk` updates. The session's `updatedAt` and its place in
`session/list` didn't change. OpenCode's key has expired and Cursor's plan
refuses prompts, so neither was loaded.

The probes' leftovers that name `/tmp/t5` were deleted: the throwaway
Antigravity session's three entries, Gemini's two folders and its
`projects.json` entry, Cursor's project folder, and two logs. Three
Antigravity logs and three `implicit/*.pb` files don't name the folder and
stay, as do the agents' rewrites of files they already had.

What it decides:
1. **The scan reads only the top of each file and keeps a cache.** 70 ms
   cold and 12 ms warm leave nothing to gain from a background scan. Titles
   and `relocated` records need the whole file, so the import reads them,
   one project at a time.
2. **A project is a checkout keyed by inode.** Linked worktrees fold into
   their main checkout (6 projects), and plain folders count (2).
3. **A session runs from its first folder.** Claude files a moved session
   under its first folder in 25 of 26 cases.
4. **One backlog entry per conversation.** 16 files in the slice are a
   resume or fork of another. The newest file stands for its conversation.
5. **The history is copied into ttyl.** 10.2 MB of text for the owner's 30
   days, read in 4.3 s. An agent can delete or move its transcript later,
   and the recall row and the replay need it.
6. **ACP agents are listed globally from one fixed folder, and ttyl filters
   by folder itself.** Antigravity ignores `cwd`, and Cursor leaves a
   project folder per folder it starts in. ttyld runs them in
   `<data>/scan/`, which its own exclusions cover.
7. **The scan never starts Gemini CLI.** It can't list, and starting it
   registers a project. Its files have everything.
8. **ACP history comes from `session/load` at import,** about 1.2 s a
   session (one throwaway measured), so ACP sessions get the same history
   and recall rows as the file agents.
9. **ttyl's own sessions need a ledger.** The scan found 11 by id. 26
   more sit in ttyl's live-check folders under `/tmp`, excluded by folder
   only, and the 76 SDK sessions can't be told apart from another app's.

## The data shape

Everything else follows from this.

```rust
// db.rs (5.0)
imports(
    session_id  TEXT PRIMARY KEY,   -- the backlog session it made (sessions.id)
    agent       TEXT NOT NULL,
    native_id   TEXT NOT NULL,
    source      TEXT NOT NULL,      -- the transcript's path, or 'acp'
    stamp       TEXT NOT NULL,      -- size:mtime_ns:dev:ino of the file, or the list's updatedAt
    history     TEXT NOT NULL,      -- 'full', 'cut' (over 200) or 'pending' (a load failed)
    gone        INTEGER NOT NULL,   -- its folder no longer exists: never a native resume
    imported_at INTEGER NOT NULL,
    UNIQUE (agent, native_id)
)
native_ids(agent TEXT, native_id TEXT, PRIMARY KEY (agent, native_id))  -- every id ttyl's workers made
sessions.state  += 'backlog'       -- mate_id NULL until a pickup
messages.mate_id = ''              -- a backlog session's history: nobody's box

// crates/ttyl-api
enum SessionState { Active, Waiting, Done, Archived, Backlog }
SessionView += imported: Option<ImportedFrom>   // { agent, folder, last_active, gone }
struct Candidate {
    key: String,                    // inode:<dev>:<ino> of the checkout
    path: String, name: String,
    repo: Option<String>,           // owner/name from the origin
    agents: Vec<AgentCount>,        // { agent, sessions, recent }
    sessions: u32, recent: u32,     // all, and the last 30 days
    last_active: i64,
    worktrees: u32,
    workspace: Option<u32>,         // a project already covers it
    ticked: bool,                   // new and active in the last 30 days
}
struct ScanView { candidates: Vec<Candidate>, agents: Vec<AgentScan>, took_ms: u64, truncated: bool }
struct ImportRequest { projects: Vec<ImportProject> }   // { key, workspace: Option<u32> }
StreamEvent += Import { progress: ImportProgress }      // per project: done, of, state
RouteDecision += PickUp { mate_id, session_id }         // 5.6
RouteRule += Import                                     // 5.7's proposals

// core
mod scan;      // Found { agent, native_id, folder, resume_folder, conversation, last, source, stamp }
mod backlog;   // put(db, Found, History) -> Put { New, Refreshed, Unchanged, Taken }
fn pick_up(&self, session: &str, mate: &str) -> Result<SessionView>   // 5.4
```

Why this shape:
- **A backlog session is a session.** It has a workspace, a title, an
  agent, a native id and a folder, which `sessions` already holds, and the
  router, recall and 4.7's move already read sessions. Only the owner is
  missing, so `mate_id` is NULL and the state says why.
- **Its history is messages with no mate.** `messages.mate_id` is
  `NOT NULL`, and rebuilding the biggest table to drop that costs more than
  it buys. `''` matches no mate, so no box, unread count or inbox shows the
  rows, while the replay and the recall row, which read by session, find
  them. A pickup is 4.7's `move_rows` from `''` to the mate. History rows
  are stored delivered and answered, so nothing reads them as new work.
- **`imports` is the import's memory.** The unique (agent, native id) makes
  a second import skip what it has. The stamp tells a changed file from an
  unchanged one. A session whose `mate_id` is set is never refreshed again:
  the mate owns it.
- **`native_ids` is ttyl's own ledger.** Each worker reports every native
  id it makes (Claude's `session_id` at init and after `/clear`, Codex's
  thread, an ACP session), and the scan skips them along with
  `sessions.native_id` and the resume files. That is the only way to tell
  ttyl's Agent SDK sessions from another app's.
- **No run per imported session.** PROJECTS.md says "a run of one". A
  session with no run already is one in every query, and a run row would
  only matter for handoffs, which give it a run when they happen.

**The scan** (5.1, 5.2) reads, per agent:

| Agent | Where | Folder | Title | Skipped |
| --- | --- | --- | --- | --- |
| Claude Code | `~/.claude/projects/*/*.jsonl` (`CLAUDE_CONFIG_DIR` when set) | the first `cwd`; the transcript's slug picks between it and a `relocated` one | the latest custom title, else the AI title, else the first owner line, 60 characters | ids that aren't UUIDs, sidechains, `session-owner` records (never decoded) |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` (`CODEX_HOME`) | `session_meta.cwd`; a chat in `~/Documents/Codex` takes its project's first root from a copy of `state_5.sqlite` | the newest `thread_name` in the last 1 MB of `session_index.jsonl` | `originator: "ttyl"`, subagent rollouts, `.zst` files |
| Gemini CLI | `~/.gemini/tmp/*/chats/*`, folders from `projects.json` (a folder's name, or the sha256 of its path) | the folder `projects.json` names | the first owner line | chats with no owner message |
| ACP agents that list | `session/list` with no folder, paged, from `<data>/scan/` | the session's `cwd` | the list's `title` | |

Then, for every agent:
- Exclusions, checked on the path as given and again with symlinks
  resolved: `/`, the home folder, `/tmp`, `/private/tmp`, `$TMPDIR`,
  `~/Downloads`, `~/Documents/Codex`, ttyl's data folder, `~/ttyl/memory`,
  `~/ttyl/profiles`. `TTYL_SCAN_ALLOW` names one folder the exclusions skip,
  for the live checks.
- ttyl's own: the `native_ids` ledger, `sessions.native_id`, the resume
  files, and what `imports` already holds.
- The folder resolves as T3 does it: walk up to the nearest `.git`; a
  gitfile into `<common>/worktrees/<name>` is a linked worktree, and counts
  toward the checkout `commondir` names unless that repository is bare.
  `.git`, `commondir` and `config` are read on a blocking thread with a
  2-second timeout, and a path that times out is skipped for 5 minutes.
  The key is the checkout's inode.
- A folder that is gone joins the nearest checkout above it, marked
  `gone`, when there is one (Question 2).
- The cache, `<data>/scan-cache.json`, keeps each file's stamp and what was
  found in it. An unchanged file costs a stat.

**Picking up a backlog session** (5.4) is one step, `pick_up(S, M)`, which
the owner's ⌘K entry, `POST /v1/sessions/{id}/pickup` and the router (5.6)
all end in:
1. Refused unless S is in the backlog and M is an open mate in S's project
   roster, not a helper.
2. One transaction: `sessions.mate_id = M`, state `waiting`, the history's
   rows move to M and renumber after M's own, a box line "Picked up
   “title” from the backlog: it ran in Codex until 12 Nov", and a waiting
   note for M's agent: "The owner gave you this session from the project's
   backlog. It ran in Codex, outside ttyl, in <folder> until <date>. Carry
   the work on from where it stands; if nothing is left to do, say so in
   one line."
3. `switch_due` moves M in when it is idle, with 3.1's wrap-up of the
   session it leaves.
4. `swap` resumes it natively when all of these hold, and otherwise
   replays the last 20 history messages and adds the brief:
   - M runs on the session's agent;
   - the session's folder still exists and M launches there (below);
   - Claude: M's profile is in plan mode, and the transcript is still under
     `~/.claude/projects/<slug>/`;
   - Codex: the rollout file still exists; ACP: the agent still lists the
     session;
   - the transcript hasn't changed in the last 10 minutes, so the owner
     isn't still in it (Question 3).
5. The brief for an imported session opens "This session ran in Codex,
   outside ttyl, in <folder>. ttyl kept its messages; here is where the
   folder stands now." and adds the folder's branch, uncommitted changes
   and last commits, as `switch::brief` does. There is no tool journal.

**An imported session runs in its own folder.** `launch_in` uses an
imported session's folder as the launch folder while it is the mate's
current session, when the folder exists and belongs to the project (one of
its folders, a checkout among them, or a linked worktree of one). With
worktrees on, only a linked worktree qualifies, so a mate never works in
the owner's main checkout (Question 4). It is read from the session row on
every launch, so a restart keeps it. ttyl's own sessions keep today's
layout.

## PRs in landing order

| PR | Change | Depends on | Touches |
| --- | --- | --- | --- |
| 5.0 | The backlog | trunk | `crates/ttyld/src/db.rs`, `core/backlog.rs` (new), `core/recall.rs`, `core/sessions.rs` (`SELECT_SESSIONS`, `backfill`), `core.rs` (queries across mates), `channel/src/sdk.ts`, `codex.ts`, `acp.ts`, `protocol.ts` (report ids), `crates/ttyl-api/src/api.rs`, `crates/ttyl-api/src/channel.rs`, `app/src/lib/types.ts`, `ios/TtylKit/Sources/TtylKit/Models.swift`, `crates/ttyld/tests/recall_perf.rs`, `docs/SPEC.md` |
| 5.1 | The scan | trunk | `crates/ttyld/src/core/scan.rs` (new), `core/scan/claude.rs`, `codex.rs`, `gemini.rs`, `resolve.rs` (new), `api.rs` (`/v1/import/candidates`), `crates/ttyl-api/src/api.rs`, `paths.rs`, `scripts/import-proto/import_proto.py` |
| 5.2 | The ACP helper | 5.1 | `channel/src/sessions.ts` (new), `sdk-main.ts`, `acp.ts`, `channel/test/sessions.test.ts` (new), `crates/ttyld/src/core/scan/acp.rs` (new), `core/quick.rs` (a run without a mate), `agents.rs` (`lists_sessions`) |
| 5.3 | Import | 5.0, 5.2 | `crates/ttyld/src/core/import.rs` (new), `core/backlog.rs`, `core/scan.rs`, `core/workspaces.rs`, `api.rs` (`/v1/import`), `crates/ttyl-api/src/api.rs`, `bin/ttyl.rs` (`ttyl watch`), `app/src-tauri/src/daemon.rs`, `docs/SPEC.md` |
| 5.4 | Pick up | 5.3 | `core/backlog.rs` (`pick_up`), `core/sessions.rs` (`swap`, `move_rows`), `core.rs` (`launch_in`), `core/switch.rs` (the brief), `api.rs`, `crates/ttyl-api/src/api.rs`, `app/src/lib/palette.ts`, `views/Bar.tsx`, `views/Box.tsx`, `lib/demo.ts`, `lib/i18n/pt-BR.ts`, `docs/SPEC.md` |
| 5.5 | The import sheet | 5.3 | `app/src/views/Import.tsx` (new), `views/Onboarding.tsx`, `lib/palette.ts`, `lib/types.ts`, `lib/bridge.ts`, `lib/demo.ts`, `lib/i18n/pt-BR.ts`, `styles.css`, `docs/DESIGN.md` |
| 5.6 | The router picks from the backlog | 5.4, 5.7 | `core/router.rs`, `core/routes.rs`, `core/recall.rs` (`project_hits`), `core/sessions.rs` (`swap`), `crates/ttyl-api/src/api.rs`, `ios/TtylKit/Sources/TtylKit/Models.swift`, `ios/App/Views/RouteViews.swift`, `app/src/views/Bar.tsx`, `views/Box.tsx`, `lib/routing.ts`, `lib/demo.ts`, `lib/i18n/pt-BR.ts`, `scripts/router-proto/router_proto.py`, `docs/PROJECTS.md` |
| 5.7 | Proposed teams | 5.3 | `core/import.rs`, `core/routes.rs`, `core/quick.rs`, `core/router.rs` (the pick), `crates/ttyl-api/src/api.rs`, `app/src/components/Proposal.tsx`, `lib/routing.ts`, `lib/demo.ts`, `lib/i18n/pt-BR.ts` |

The queue:

| # | PR | Waits for | Why there |
| --- | --- | --- | --- |
| 1 | 5.0 | trunk | every later PR writes or reads a backlog session |
| 1 | 5.1 | trunk | a new module, read-only |
| 2 | 5.2 | 5.1 | merges its sessions into the scan's candidates |
| 3 | 5.3 | 5.0, 5.2 | writes backlog sessions from every agent's scan |
| 4 | 5.4 | 5.3 | its live check picks up an imported session |
| 4 | 5.5 | 5.3 | app views only, beside 5.4 (both add to `palette.ts`) |
| 4 | 5.7 | 5.3 | `core/import.rs` and the proposal card |
| 5 | 5.6 | 5.4, 5.7 | `router.rs` and `routes.rs`, after 5.7's rule |

Rows with the same number run at once. Each one waits for the rows named
in "Waits for", not for every row above it. Migrations are appended to
`MIGRATIONS` in landing order.

Review-gated (the owner tries them before merge): **5.4** (⌘K pick up and
the box's line), **5.5** (the import sheet), **5.6** (a pickup's chip, undo
and reassign) and **5.7** (team proposal cards). 5.0 to 5.3 change no
interaction. 5.3's endpoint has no client until 5.5.

Tauri shell checks: **5.0, 5.1, 5.3, 5.4, 5.6 and 5.7** touch
`crates/ttyl-api`. Each runs, with `scripts/tauri.sh`'s `CARGO_TARGET_DIR`:
`cargo fmt --manifest-path app/src-tauri/Cargo.toml --check`,
`cargo clippy --manifest-path app/src-tauri/Cargo.toml -- -D warnings`, and
`cargo test --manifest-path app/src-tauri/Cargo.toml`.

Every live box runs a throwaway ttyld, never the owner's or `~/ttyl`:
`TTYL_DATA_DIR=/tmp/t5/d`, `TTYL_PROFILES_DIR=/tmp/t5/p`,
`TTYL_MEMORY_DIR=/tmp/t5/m`, `TTYL_SOCKET=/tmp/t5/s.sock`,
`TTYL_SECRETS=file`, `TTYL_AGENT_MODELS=off`, `TTYL_SCAN_SKIP=opencode`,
and `TTYL_SCAN_ALLOW=/tmp/t5/r` so the throwaway projects under
`/tmp/t5/r*` count. OpenCode deletes its older logs whenever it starts,
and the owner's can't be restored: only a box that needs OpenCode leaves
`TTYL_SCAN_SKIP` unset, and says so. Nothing uses port 1420: stop any Vite
server on it afterwards. A live box that makes sessions in an agent's home
ends by listing and deleting what names `/tmp/t5`: Claude's
`~/.claude/projects/-private-tmp-t5-*/`, Gemini's `tmp/<name>/`,
`history/<name>/` and its `projects.json` entry, Antigravity's
`conversations/`, `annotations/` and `brain/` entries for the session's id,
Cursor's `~/.cursor/projects/private-tmp-t5-*`, and Codex rollouts whose
`cwd` is under `/tmp/t5`.

## 5.0 The backlog

- [x] Depends on: trunk.
- [x] Edits: the files in the table above, and `channel/src/sdk-main.ts`
  (the Codex and ACP workers' id reports), `core/wrap_up.rs`
  (`first_line`), `app/src/components/Journal.tsx` and
  `app/src/lib/i18n/pt-BR.ts` (the state's label).
- [x] Builds:
  - `SessionState::Backlog` in Rust, TypeScript and TtylKit, and the
    `imports` and `native_ids` tables.
  - `backlog::put(db, found, history)`: one transaction per session. A
    new (agent, native id) makes a `backlog` session with no mate in the
    project, its history as `messages` rows with `mate_id ''` (delivered
    and answered at their own times), and its `imports` row. A known one
    with the same stamp is `Unchanged`. A changed one still in the backlog
    has its title, outcome and history replaced (`Refreshed`). One a mate
    has is `Taken` and left alone. The outcome is the first line of the
    last agent reply, 120 characters, as a wrap-up's fallback is.
  - Recall: a backlog session gets a row once it has a first request, with
    no mate, as kind `journal`. `STALE_WITH_ROWS` left-joins `mates` and
    keeps a session that has no mate only while it is in the backlog.
    `search` shows it at `project` scope and up, rendered "backlog session
    (from Codex): title". `project_hits` returns it with `session` set and
    no mate. The row holds the title, outcome and first request; the later
    owner messages join at a pickup, since with them the perf box's cold
    build doubled.
  - Every query that reads messages across mates skips `mate_id = ''`:
    the inbox, search and unread counts. The PR lists each one it found.
  - The workers report every native id they make (Claude's `session_id`
    from init and after a `/clear`, Codex's thread, an ACP session) as a
    channel frame, and ttyld adds it to `native_ids`.
  - `GET /v1/workspaces/{n}/sessions` already lists by workspace, so it
    returns backlog sessions with `imported` set.
- [x] Result: nothing visible. ttyld can hold sessions nobody owns yet, with
  their history, and recall finds them.
- [x] Unit (`core/tests/backlog.rs`): a put makes a backlog session whose
  messages appear in no box, unread count, inbox or search; a second put
  of the same stamp changes nothing; a changed stamp replaces the history
  while in the backlog and not after `mate_id` is set; a crash between two
  sessions' puts leaves whole sessions only (each is one transaction); a
  `recall` at `project` scope finds a backlog session by a word of its
  first request; `mine` scope doesn't; `project_hits` returns it with no
  mate; a worker's id frame lands in `native_ids`. App and TtylKit decode
  `backlog`. Channel: each backend sends the frame on a new id.
- [x] Live: none. No interaction changes.
- [x] Perf: `recall_perf` with its 1,000 sessions plus 600 backlog sessions
  of 100 history messages each (the slice is 553), run on trunk first
  without them. It fails above trunk's cold build plus 50% or above 50 ms
  for a query at p95. Log the index size on disk. Measured: cold 61.7 ms
  on trunk, 82.4 ms with the backlog (median of 10 runs each, in turn);
  query p95 7.0 ms; index 3.3 MB on disk, 2.8 MB on trunk.
- [x] Tauri shell checks.

## 5.1 The scan

- [x] Depends on: trunk.
- [x] Edits: the files in the table above, plus `core.rs`, the crate's
  `Cargo.toml` and `core/scan/tests.rs` (#234).
- [x] Builds:
  - `scan::run(cfg) -> ScanView`: the file readers and the folder
    resolution in "The data shape", ported from `import_proto.py`, with the
    cache in `<data>/scan-cache.json` (written to a temporary file and
    renamed).
  - Claude: the first `cwd` from the top of the file, and its
    `entrypoint`. The import, which reads each file to the end, merges the
    files that share a session id into one conversation. Codex: the
    `session_meta` record and the copy of `state_5.sqlite`, taken into
    `<data>/scan/`. Gemini: `projects.json` and the first record of each
    chat.
  - Candidates merge by key across agents: path, name, origin repository,
    per-agent counts, the last 30 days, last activity, linked worktrees,
    and the project that already covers the folder (a workspace whose
    folders resolve to the same key). New and active in the last 30 days
    are ticked. Newest activity first.
  - Budgets, as T3 keeps them: 5,000 files per agent, 64 MB of reading per
    scan, 1 MB per file before a folder turns up. Past one, the view says
    `truncated`.
  - `GET /v1/import/candidates`. Each scan is audited as `import_scan`
    with its counts and time, never a folder name.
  - `import_proto.py scan --ttyl SOCKET` prints the prototype's counts next
    to ttyld's.
- [x] Result: ttyld lists the owner's projects from every file-based agent,
  without writing anywhere but its own data folder.
- [x] Unit (fixture homes under a temporary folder): each agent's reader on
  a small transcript, including a `session-owner` line that must never be
  decoded (the test checks the decoder is never called on it), a
  `relocated` record, a fork carrying an older id, a Codex chat whose
  project comes from the database, a ttyl thread, and a Gemini chat with
  no owner message; the resolver on a checkout, a linked worktree, a bare
  repository's worktree, a submodule, a plain folder, a symlinked path to
  the same checkout (one key), a deleted worktree under a checkout, and
  every exclusion; a gitfile that never answers is skipped within its
  timeout; the cache makes an unchanged file cost no read; a native id in
  `native_ids` is skipped.
- [x] Live: a throwaway ttyld, read-only against the owner's real agent
  homes. It passes when `GET /v1/import/candidates` lists 22 projects or
  the prototype's count on that day, with the same per-agent session
  counts as `import_proto.py scan --ttyl /tmp/t5/s.sock`, and
  `find ~/.claude ~/.codex ~/.gemini -newer <marker>` lists nothing ttyld
  wrote. Then `claude -p "say lantern"` in `/tmp/t5/r1` (a `git init`
  folder) and a rescan: the candidate list gains `/tmp/t5/r1` with one
  Claude session. Delete its transcript afterwards.
  Measured in two parts. #234: 22 of 22 candidates with the prototype's
  per-agent counts, and the rescan step with a throwaway `CLAUDE_CONFIG_DIR`,
  since `claude -p` was refused there. The writes `find -newer` found came
  from the agent catalog at startup, which #236 turned off for test runs.
  The real `claude -p` step ran in 5.3's and 5.4's live boxes: the scan
  listed the new folder with its Claude session, and the agent homes matched
  their before lists once each box's own sessions were moved out.
- [x] Perf: the scan on the owner's Mac, 10 runs each, against the
  prototype on the same day (66 to 75 ms cold, 10 to 14 ms warm). It fails
  above twice the prototype's median cold or warm, or above 1 second for
  the first run of the process. Profile the cold run before quoting it:
  the prototype's limiter was opening 1,008 files.
- [x] Tauri shell checks.

## 5.2 The ACP helper

- [x] Depends on: 5.1.
- [x] Edits: the files in the table above, and `core/scan.rs` (the fold),
  `api.rs` (the handler awaits the scan) and `agents/tests.rs`.
- [x] Builds:
  - `ttyl-sdk` with `TTYL_SESSIONS=1` reads `{agent, op, session?, cwd?}`
    on stdin. `list`: `initialize`, then `session/list` with no folder and
    every `nextCursor`, printing `{lists, sessions: [{id, cwd, title,
    updated_at}]}`, `lists` false and nothing asked when `initialize`
    offers no list. `load`: `initialize`, then `session/load {sessionId,
    cwd: <the session's folder>, mcpServers: []}`, collecting the replayed
    `user_message_chunk` and `agent_message_chunk` text into messages,
    printing `{messages: [{role, text}]}`. Every request from the agent is
    refused. It never calls `session/new` or `session/prompt`.
  - It runs in `<data>/scan/` with the agent's own environment, through the
    quick-call runner, which now takes a profile instead of a mate (the
    default profile here). At most two run at once; `list` has 60 seconds
    and `load` 120 seconds, as T3 gives a load.
  - The catalog learns `lists_sessions` from `initialize` and keeps it with
    the agent's models answer. The scan asks every installed agent that
    lists, never Gemini CLI, and filters each session by folder itself,
    since Antigravity ignores `cwd`. Each agent in the table says where
    the scan finds its sessions (`Sessions::Files` for Claude Code, Codex
    and Gemini CLI, never started; `Sessions::Acp` for the rest). An ACP
    models ask learns `lists_sessions` from its `initialize`; the helper's
    own `initialize` answers it too, so with `TTYL_AGENT_MODELS=off` the
    first scan starts an unknown agent once and remembers, per program
    version.
  - The ACP sessions join 5.1's candidates through the same exclusions and
    resolution. An agent that couldn't list marks the view `truncated`
    and gets no row; 5.5 says why.
- [x] Result: the candidates include what Antigravity, OpenCode, Cursor and
  any other listing ACP agent remember.
- [x] Unit: the channel's fake ACP agent lists two pages and the helper
  returns both; a `load` collects user and agent text and ignores tool
  calls; a permission request from the agent is refused; `session/new`
  and `session/prompt` are never sent. ttyld: a list folds into the
  candidates; a session in an excluded folder is dropped; an agent that
  doesn't list isn't started; a helper past its deadline is killed with
  what it started.
- [x] Live: a throwaway ttyld. The candidates count Antigravity's 4
  sessions in a project, or what `import_proto.py acp` counts that day,
  and OpenCode's and Cursor's sessions, where they list. Then on
  Antigravity only, with the prototype's `acp-load` making a throwaway
  session in `/tmp/t5/r2`, the helper's `load` returns its two turns, and
  `session/list` shows the same `updatedAt` before and after. It passes
  when no list adds a session, `~/.cursor/projects` gains at most one
  folder for `<data>/scan/`, and Gemini CLI never starts (no new
  `~/.gemini/tmp/*` folder). Delete the throwaway session's entries.
  Measured 2026-12-02: 22 candidates; Antigravity 4 of 17 in a project and
  13 excluded, OpenCode 12 and Cursor 3, all excluded, the same as the
  prototype's classification of the same lists. Counts held over 3 scans
  and 5 lists each. The throwaway (in `/tmp/t5/acp-load`, the prototype's
  folder) loaded as 4 messages, user, agent, user, agent, in 1,484 ms,
  with the same `updatedAt` and place in the list. `~/.cursor/projects`
  gained one folder, for `<data>/scan/`; nothing new under `~/.gemini/tmp`,
  `history` or `projects.json`.
- [x] Perf: `list` per agent, 5 runs, against the prototype (Antigravity
  474 + 1,520 ms, OpenCode 1,014 + 47 ms, Cursor 503 + 16 ms). It fails
  above the prototype's total plus 1 second for any agent. Measured, a
  fresh helper per run: Antigravity p50 1,584 ms (max 2,700, the first),
  OpenCode 946 (max 1,821), Cursor 571 (max 821). About 200 ms of each is
  the worker starting with no agent.

## 5.3 Import

- [x] Depends on: 5.0, 5.2.
- [x] Edits: the files in the table above, and `core.rs` (the import's
  lock), `core/scan/claude.rs`, `codex.rs`, `gemini.rs` (each transcript
  read to its end) and `acp.rs` (the list's title).
- [x] Builds:
  - `POST /v1/import {projects: [{key, workspace?}]}`. For each project,
    in order, in the background:
    1. The project: the existing workspace that covers the key, else
       `workspace` when given, else a new one (`create_workspace`, its
       folder the checkout, named after it, worktrees off).
    2. Its sessions from the last 30 days (Question 1), newest first, one
       per conversation, skipping ttyl's own and chats with no owner
       message. Each file is read to the end once: the title, a
       `relocated` record, the session ids it carries, and the history.
       ACP sessions get theirs from the helper's `load`; a failed load
       imports the session with `history: 'pending'`, and the next import
       tries again.
    3. Each session goes through `backlog::put`, so a crash anywhere
       converges on the next run: what is in stays, and the rest is
       added.
  - The resume folder: Claude's first folder, unless the transcript sits
    under the slug of a `relocated` one. A gone folder under a checkout
    joins that project with `gone` set (Question 2).
  - Progress on the stream, `{type: "import", progress}`, per project and
    per 20 sessions. `ttyl watch` prints it.
  - Limits, as T3 keeps them: 100 sessions per project per import (the
    newest), 32 MB of history held at once, 4 GB read in all.
  - Each import is audited as `import` with its counts, never a title.
  - Choices the plan left open: a project named in `workspace` gains the
    checkout as a folder, so it covers the candidate from then on. A resume
    or fork made after an import takes over the backlog session of the
    older id it carries. The scan's "ttyl's own" is the `native_ids`
    ledger, the resume files and the `native_id` of sessions no import
    made: an imported id is the owner's, so the next import refreshes it.
    An owner's turn that opens with a tag is left out, after Claude
    Desktop's leading `<system-reminder>` is dropped. API error records
    are left out too.
- [x] Result: a project's recent work from every agent sits in its backlog,
  with history and native ids, and recall finds it.
- [x] Unit (`core/tests/import.rs`, fixture homes): an import makes the
  project and one backlog session per conversation, with the title, the
  resume folder and at most 200 messages (the first owner message, then
  the latest 199); a second import adds nothing; a changed transcript
  refreshes its session while it is in the backlog; an import into an
  existing project adds to it; ttyl's own sessions and empty chats are
  skipped; a load that fails leaves `pending` and the next import fills
  it; a crash after any session resumes without duplicates. Also: an
  imported id isn't ttyl's own, so the scan counts it and a changed
  transcript refreshes it, while the ledger's, a ttyl session's and a
  resume file's ids stay out.
- [x] Live: a throwaway ttyld. In `/tmp/t5/r3` (a `git init` folder): a
  Claude session (`claude -p`), a Gemini CLI session
  (`gemini -m gemini-3.5-flash-lite -p`), a Codex one where installed, and
  an Antigravity session made there the way the prototype's `acp-load`
  makes one. Import the candidate. It passes when `GET /v1/workspaces/{n}/sessions` lists one
  backlog session per agent with its title and agent, `sqlite3
  /tmp/t5/d/ttyl.db "SELECT count(*) FROM messages WHERE mate_id = ''"`
  matches the histories, a `recall` for a word of the Gemini prompt finds
  it, a second import changes nothing, and one more `claude -p --resume`
  turn refreshes the Claude session's history. Delete the agents'
  sessions afterwards.
  Measured 2026-12-02 in `/tmp/t53/r3`. The Claude CLI's login had
  expired, so `claude -p` and each `--resume` wrote a real transcript with
  the owner's message and an authentication error, which the history
  leaves out. Gemini CLI answered one turn, and Antigravity two (made the
  way `acp-load` makes one). Codex isn't installed. The import made
  project 1, `r3`, with worktrees off, and one backlog session per agent
  with its title. The 8 history rows match the transcripts counted apart:
  Claude 2 owner messages, Gemini 1 and 1, Antigravity 4. A mate's recall
  at `project` scope for "lighthouse" found the Gemini session. A second
  import changed no row and loaded nothing (1 ms). After one more
  `--resume` turn, the next import refreshed the Claude session to 3
  messages. The run's sessions, Gemini's registration, Cursor's 5 scan
  folders and the logs that name `/tmp/t53` were deleted. 22 Antigravity
  logs that don't name it stay, and OpenCode's rotation dropped 4 of its
  older logs.
- [x] Perf: importing the owner's largest project (247 sessions in the
  slice, capped at 100 per import) into a throwaway ttyld, reading the
  owner's files read-only. Log the time, the history bytes and the
  database's growth. It fails above 15 seconds for the 100 sessions, or
  when the database grows by more than three times the kept text. The
  prototype read the whole slice's 546 Claude sessions in 4.3 s.
  Measured, 3 runs into a fresh throwaway ttyld each, on the largest
  candidate (269 sessions in 30 days): the 100 newest conversations in
  238 to 459 ms (the first run slowest), 232.6 MB read with the page
  cache warm. A second import reads every file again in 214 to 226 ms and
  adds nothing. 1,459 history rows hold 857 KB of text, and the database
  grew 1.32 MB, 1.54 times the kept text. From the `POST` to the audit
  row, with the ACP agents' lists and the scan, took 1.8 to 3.1 s.
- [x] Tauri shell checks.

## 5.4 Pick up

- [x] Depends on: 5.3.
- [x] Edits: the files in the table above but `views/Box.tsx`, which
  shows the line and the history as they are; and `core/set.rs` (the
  terminals' folder), `core/workspaces.rs`, `core/wrap_up.rs`,
  `core/scan.rs`, `scan/acp.rs` (the list check), `scan/claude.rs` and
  `scan/resolve.rs` (shared), `app/src/lib/backlog.ts` (new) and
  `channel/src/acp.ts` (a load is logged).
- [x] Builds:
  - `pick_up(S, M)` and `POST /v1/sessions/{id}/pickup {mate_id}`, as in
    "Picking up a backlog session". It reuses 4.7's `move_rows` and
    `switch_due`.
  - `swap`'s rule for an imported session and the launch in the session's
    own folder, as in "The data shape". The workers' fresh starts stay as
    they are: `swap` checks the transcript before it chooses native.
  - The brief for an imported session (`switch::brief` with no tool
    journal and the agent named).
  - App: ⌘K "Pick up from the backlog…" lists the project's backlog,
    newest first, with title, agent and age, typed to filter. ⏎ opens the
    project's roster as 4.5's reassign does (1–9 or a name). The box shows
    the history after the line "Picked up “title” from the backlog: it ran
    in Codex until 12 Nov". The demo and pt-BR have them.
  - Choices the plan left open: the line comes first in the box, then the
    history (Live step 1 said the other order). The project's backlog is
    `GET /v1/workspaces/{n}/sessions?state=backlog`. A session that ran in
    a subfolder of the project, or in a linked worktree of one of its
    checkouts, counts as the project's. The import's rule holds while the
    session's conversation is still the one the import found; once a mate
    carries it on in one of its own, it resumes as ttyl's own sessions do.
    An ACP agent's list is asked from a thread of its own, before the
    switch takes the lock, with a 10-second deadline.
- [x] Result: the owner hands an imported session to a mate, and the mate
  carries it on: natively on the same agent, else with its history and a
  brief.
- [x] Unit (`core/tests/pickup.rs`): each refusal (not in the backlog, a
  mate outside the roster, a helper, an archived mate); the move and its
  lines; native chosen only when every condition holds, and each failed
  condition gives replay and the brief (another agent, a gone folder,
  Claude in key mode, a missing transcript, a transcript changed 5
  minutes ago, a transcript under another folder's slug, an ACP session
  changed 5 minutes ago or listed with no time); the brief says when the
  folder is gone or no messages were kept; asking an ACP agent leaves
  the runtime's other tasks running; the launch folder is the session's
  while it is current and the layout's after a clear, and the project's
  folder named through a link adds no folder; with worktrees on, a main
  checkout isn't used and a linked worktree is. An import puts each
  session it adds or refreshes on the stream. App: the ⌘K entry lists
  only the backlog, the list keeps what the stream said while it loads,
  and the roster picker sends the pickup.
- [x] Live: a throwaway ttyld with a Claude `eng` (plan mode) whose project
  is `/tmp/t5/r3`, after 5.3's import.
  1. Pick up the Claude session. It passes when `eng` quotes the
     session's first question, the transcript under
     `~/.claude/projects/-private-tmp-t5-r3/` grew and no new one appeared
     (a native resume), and the box shows the history then the line.
  2. Pick up the Gemini CLI session with the same `eng`. It passes when
     its first message carries the history and the brief names Gemini CLI.
  3. Pick up the Antigravity session with an Antigravity mate. It passes
     when the worker loads it natively (its log says so) and the box shows
     no replayed text twice.
  Delete the agents' sessions afterwards.
  Measured 2026-12-02 in `/tmp/t54/r3`, with a real Claude Code, Gemini
  CLI and Antigravity session made there and imported (project 1, one
  backlog session each, 8 history rows), and picked up once each had been
  still ten minutes. Antigravity recorded the folder as `/tmp/t54/r3`, the
  other two as `/private/tmp/t54/r3`. 1: the resume file held the imported
  id, `eng` quoted the first question word for word, and the transcript
  grew from 408,599 to 658,142 bytes, still the only one in its folder;
  leaving later kept the same id. 2: the same `eng` wrapped up, moved in,
  and got the replay with the history, then the brief ("This session ran
  in Gemini CLI, outside ttyl, in /private/tmp/t54/r3…" with the branch
  and last commit), then the note. 3: the pickup asked Antigravity's list,
  the worker logged `loaded <id>` and no failed load, and the box showed
  the line and the 4 history messages once each; the mate's answer knew
  them. Each pickup was audited `session_pickup`. The run's Claude, Gemini
  CLI, Antigravity and Cursor entries that name `/tmp/t54` went to the
  Trash; 4 Antigravity `implicit/*.pb` files that don't name it stay.
- [x] Perf: n/a. One transaction, then 4.7's switch.
- [x] Tauri shell checks.
- [x] Review gate: the owner picks up an imported session from ⌘K.

## 5.5 The import sheet

- [x] Depends on: 5.3.
- [x] Edits: the files in the table above, and `core/scan.rs`,
  `core/scan/acp.rs` and `api.rs` (the streamed scan),
  `crates/ttyl-api/src/api.rs`, `app/src-tauri/src/daemon.rs` and
  `bin/ttyl.rs` (the `scan` event), `lib/stage.ts`, `views/Window.tsx`,
  `views/Bar.tsx`, `main.tsx` and `onboarding/steps.ts` (the sheet and the
  step), `lib/import.ts`, `lib/demo-import.ts` (new) and `docs/SPEC.md`.
- [x] Builds:
  - ⌘K "Import projects…" opens a sheet that scans (`GET
    /v1/import/candidates`) and lists the candidates, newest first: name,
    folder, repository, an icon per agent with its count, the last 30
    days' count, last activity, and "already a project: shop" where one
    covers it. New projects active in the last 30 days are ticked.
  - Keys: ↑↓ move, space ticks, ⌘A ticks all, ⏎ imports the ticked
    ("Import 5 projects"). Progress shows per project from the stream.
    Esc closes; an import keeps going.
  - Onboarding gains the same list as a step after the agents are found,
    skippable.
  - The list streams (owner's call, 2026-12-02, after 5.2 measured a
    full scan at 1.3 to 2.9 s against 32 ms for the files alone). The
    file agents' candidates paint at once; each ACP agent's sessions fold
    in as its list returns, with a quiet "asking Antigravity…" line until
    then. ttyld serves this as the files' candidates first and one update
    per ACP agent (`scan.rs`, `api.rs`), not one answer after the slowest
    agent.
  - The data shape: `GET /v1/import/candidates?stream=true` answers with
    the files' `ScanView`, its `id` and the ACP agents still `asking`;
    each agent's answer is a `scan` stream event carrying the whole view
    again with that agent folded in and gone from `asking`. The app
    already reads the stream, so no new transport: the view with fewer
    agents asking is the newer, and an event that beats the GET waits
    for its id. `unlisted` names an agent that couldn't list, with
    `signed_out`, `timed_out` or `failed`, and `truncated` keeps to the
    files' budgets and slow folders. Without `stream` the answer waits
    for every agent, as before (`import_proto.py scan --ttyl` reads it).
    The scan is `Scan::files`, `fold` per listing (only new folders are
    resolved) and `survey`; an import still runs them in one go.
  - A truncated scan says the list may be incomplete. An agent that
    couldn't list says why (signed out, timed out).
  - The demo has candidates from four agents. pt-BR has the strings.
- [x] Result: the owner sees the projects ttyl found and brings them in
  with one key.
- [x] Unit: `lib/import.test.ts`: which candidates start ticked, the
  button's count, the agents' line, the "already a project" label; the
  palette entry. Also: ⌘A, a candidate an agent adds later, the newer of
  two views, the quiet lines, and an import's rows from its events.
  ttyld: a streamed scan answers with the files before a slow agent,
  then one event per agent with the same id, and audits once; folding
  one list at a time ends where one run does; a sign-in error reads as
  `signed_out` and a missed deadline as `timed_out`.
- [x] Live: keyboard only, in the demo, then against a throwaway ttyld with
  `/tmp/t5/r3`'s sessions. It passes when ⌘K opens the sheet, `/tmp/t5/r3`
  is ticked, ⏎ imports it with progress, and reopening the sheet marks it
  "already a project". The browser demo has no ttyld behind it, so against
  ttyld the check posts the bodies the sheet sends, as 4.0 did.
  Measured 2026-12-02 in `/tmp/t55/r3` with one `claude -p` session. The
  demo, keyboard only: ⌘K "import" ⏎ opened the sheet with "asking
  Antigravity and Cursor…", Cursor folded in as signed out at 1.5 s and
  Antigravity's candidate at 4 s; ↓ space, ⌘A twice and ⏎ worked; rows
  showed "waiting…", "importing… 10 of 25" and "done"; Esc and ⌘K again
  marked them "already a project". Against ttyld: the streamed answer
  came in 385 ms (a debug build's first scan) with 23 candidates and `/tmp/t55/r3` ticked, then
  Cursor's event and Antigravity's; the sheet's body imported it (202,
  running 0/1, done 1/1, one backlog session), and the next scan marked
  it "already a project: r3" through the app's own `alreadyLabel`.
  Only Claude made a session there; the scan listed Antigravity's and
  Cursor's real sessions and imported none of them. The run's Claude
  transcript and session-env entry and Cursor's two scan folders were
  deleted; 20 Antigravity logs that don't name `/tmp/t55` stay.
  Choices the plan left open: the step comes after This Mac, since the
  scan needs the background service, and waits for it there. ⌘A again
  unticks all. A row sent from the open sheet shows how its import
  ended; a reopened sheet shows the scan's "already a project" instead,
  and an import still going. A row is unticked once ttyld takes its
  import, and one ttyld refused stays ticked to send again. A row whose
  import is going can't be ticked, so ⏎ never sends it twice. ⏎ sends
  64 projects to a request, as ttyld takes them. The cursor keeps its
  row when an agent adds a newer project above it. A scan that starts
  while another still waits on the ACP agents shares their answers, so
  a reopened sheet, Setup's Back and Continue, or React's development
  double mount don't start every agent again.
  Review fixes, measured 2026-12-02: two streamed scans 0.3 s apart on a
  throwaway ttyld each answered at once (0.17 s and 0.48 s) and got one
  event per agent under its own id, while the worker ran once for
  Antigravity and once for Cursor; a third scan after they ended ran
  each again. In the demo, keyboard only: Antigravity's newer project
  folded in above the cursor and the cursor stayed; space on a row
  being imported did nothing, ⌘⇧A ticked only the others ("Import 2
  projects"); Tab then space on the button sent them and the keyboard
  came back to the list; each import showed its last step 700 ms before
  "done".
- [x] Perf: the sheet's first paint after ⌘K, against the file scan's own
  time (not the ACP agents'). It fails above the file scan's time plus
  200 ms.
  Measured with a release ttyld, 11 scans in a row: the files' answer
  took p50 15 ms over the socket (12 to 29, `took_ms` p50 14) and 293 ms
  on the first scan of a fresh data folder, which builds the cache.
  Cursor's event came at 0.5 to 0.6 s and Antigravity's at 1.1 to 1.6
  s; the answer that waits for both took 1.11 to 1.24 s. In the demo the
  rows were in the page 42 to 79 ms after ⏎, of which 30 ms is the
  demo's own delay, so the sheet adds 12 to 49 ms (a development build
  with React's double mount). Put together, not measured end to end
  (the browser has no ttyld, and the shell's IPC is left out): first
  paint is about the files' time plus 50 ms, under the 200 ms bar.
- [x] Review gate: the owner imports real projects from the sheet.

## 5.6 The router picks from the backlog

- [x] Depends on: 5.4, 5.7.
- [x] Edits: the files in the table above but `views/Box.tsx` and
  `views/Bar.tsx`, which show the chip and run ⌘Z and ⌘R as they are; and
  `core/backlog.rs` (`take_up`, `shelve`), `core/wrap_up.rs` and
  `core/sessions.rs` (`swap`: a switch whose session left the mate),
  `core.rs` and `core/factory.rs` (a reassign's decision),
  `core/tests/undo.rs`, `core/tests/backlog.rs`, `lib/types.ts`,
  `lib/routing.test.ts`, `docs/SPEC.md`, and the iPhone's chip
  (`ios/TtylKit/Sources/TtylKit/Models.swift`, `Agents.swift`,
  `ios/App/Views/RouteViews.swift`, `HomeBar.swift`,
  `Localizable.xcstrings`, `RoutesTests.swift`).
- [x] Builds:
  - The router's prompt gains a section after the roster: "Backlog
    sessions recall found for this message, nobody's yet (id · title ·
    agent · last active)", the top 3 backlog hits. The answer
    `{"mate": "<name>", "session": "<a backlog id listed above>"}` parses
    to `PickUp`. The 8 KB cap drops backlog lines before older sessions.
  - Landing a `PickUp` runs `pick_up(S, M)` and stores the message in S, so
    `switch_due` moves M in and the message follows the history.
  - The chip: "→ eng · picked up “login fix” from the backlog (Codex)",
    on the Mac and the iPhone.
  - Undo and reassign are rows of `routes::transition`:

    | The pickup's message | Undo | Reassign to mate B |
    | --- | --- | --- |
    | Deciding | Drops the answer. | Undo, then B. |
    | Not taken (M hasn't moved in), the only message waiting in S | Unqueue it, and S goes back to the backlog with its history. | S and the message go to B. |
    | Not taken, with a second message waiting in S | Unqueue it. S stays M's. | Unqueue it, then B. S stays M's. |
    | Taken, not answered | Withdraw it. S stays M's. | Undo, then B. |
    | Answered | Refused. | B gets the text. M keeps S. |

  - `router_proto.py llm` gains a backlog example.
  - The data shape: `RouteDecision::PickUp { mate_id, session_id }`, and
    `RouteView.picked_up_from` (the agent the session ran on) beside
    `session_title`, both read from the decision's session. The second row
    of the table is its own stage, `Stage::PickedUp`: the message is
    undelivered, its session is M's but not M's current one, and no other
    message waits there (ttyld's note about the pickup aside). With a
    second one waiting there, a switch back the router sent while M
    wrapped up, the pickup's message is `Stage::Queued`. Its undo is
    `Effect::Shelve` and its reassign `Effect::PassOn`. The other rows are
    4.5's stages as they were. A reassign's route stores the decision it
    makes (`About::Reassign` carries it), so the passed-on route is a
    `PickUp` for B, and B's own undo shelves the session again.
  - The prompt is built with `format!`, and every title, role, outcome and
    name in it is collapsed to one line, as `core/team.rs` does since
    #241. A title holding `{message}` or `{recall}` used to be rewritten by
    the chained `.replace`.
  - Choices the plan left open: backlog hits are their own recall search
    (`recall::backlog_hits`), and `project_hits` no longer returns them, so
    a backlog session isn't listed twice or read as the project's memory.
    The section, its answer and a rule ("Pick up a backlog session when the
    message continues its work and no mate's own session does…") are in
    the prompt only when recall found a backlog session, so a project with
    no backlog sends the prompt it sent before. A pickup whose session left
    the backlog while the router decided goes to the lead ("that session
    left the backlog while the router decided"). An undo shelves the
    session as the import left it: its history nobody's again, its
    `updated_at` its last turn outside ttyl, and the pickup's line and note
    deleted (audit `session_shelve`). A mate that was wrapping up to move
    into the session stays where it is: `run_after` checks the session is
    still the mate's when the wrap-up ends, and `swap` checks again under
    the lock, since an ACP agent is asked about the transcript and the
    worker stops outside it. Abandoned there, the switch restarts the
    worker on the mate's own conversation. Once M has moved in, a pickup
    moves as any route does. The router's audit row counts the backlog
    lines it listed. In the demo (`?team`), "the hub reconnect test is
    flaky again" picks up the Codex session for `eng`, which wraps up for
    15 s first so ⌘Z and ⌘R can be tried.
- [x] Result: "the login redirect is back" reaches `eng` in the session the
  owner left in another agent, which nobody in ttyl had touched. Measured
  with a Gemini CLI session, since Codex isn't installed here.
- [x] Unit (`core/tests/router.rs`, `core/tests/undo.rs`, a stub call): a
  backlog hit is listed after the roster and a `PickUp` lands its message
  after the history; a backlog id that wasn't listed, or one a mate took
  while the router decided, goes to the lead; the prompt stays under 8 KB
  with three long backlog lines, which go before any older session; each
  cell of the table, through `undo_route` and `reassign_route`, and the
  table itself; an undo or a reassign while ttyld asks an ACP agent about
  the transcript, before the mate moves in (a stub that holds the ask),
  leaves the mate in its own session; with a second message waiting in S,
  an undo or a reassign moves only the pickup's message. Also: a title
  with `{message}`, `{recall}`, `{project}` or a newline reaches the
  prompt as written, on one line (it fails on the chained `.replace`);
  `backlog_hits` finds a backlog session and `project_hits` no longer
  does. App: the chip, a pickup's mate, and a
  reassigned pickup's chips (`lib/routing.test.ts`). iPhone: TtylKit
  decodes a pickup route and its chip (`RoutesTests.swift`).
- [x] Live: a throwaway ttyld, Claude `pm` and `eng` on Haiku with roles,
  the router on Auto, and an imported Codex or Gemini session titled
  "login redirect loop" in the backlog. Send "the login redirect is back
  after the deploy" with no target. It passes when the route is `PickUp`
  for `eng`, `eng`'s box shows the history, the line and the message, and
  ⌘Z before `eng` moves in puts the session back in the backlog.
  Measured 2026-12-02 in `/tmp/t56/r1`, a git checkout with one Gemini CLI
  session whose first line was "login redirect loop", imported into
  project 1 (2 history messages). `eng` had answered one message first, so
  it had a session to wrap up. The route was `PickUp` for `eng` in 3,311
  ms, with 1 backlog line in a 1,721-byte call. `eng`'s box showed "Picked
  up “login redirect loop” from the backlog: it ran in Gemini CLI until 2
  Dec", the two history messages, then the message, while it wrapped up.
  The undo (`POST /v1/routes/{id}/undo`, what ⌘Z sends) left the session
  in the backlog with no mate and its 2 messages only, and `eng` stayed in
  its own session after the wrap-up. The same send again picked it up for
  `eng` (3,376 ms), and a reassign to `pm` before `eng` moved in gave `pm`
  the session and the message on a `PickUp` route from `eng`. `pm` moved in,
  got the history, the brief ("This session ran in Gemini CLI, outside
  ttyl, in /private/tmp/t56/r1…") and the note, and answered with the cause
  at `src/auth.js:5`. `eng`'s box had none of it. The scan skipped
  Antigravity and Cursor (`TTYL_SCAN_SKIP=opencode,antigravity,cursor`).
  The run's two Claude project folders, two `session-env` entries, Gemini's
  `tmp/r1` and `history/r1` and its `projects.json` entry went to the Trash.
  The chip, the undo and the reassign were checked in the demo too.
- [x] Perf: ten routed sends with a backlog of 100 imported sessions,
  against 4.4's measured p50 of 3.22 s. It fails above 3.72 s at p50.
  Log the prompts' sizes.
  Passes: p50 3.49 s. A release ttyld, the router on Auto (Claude's
  Haiku), `pm`, `eng` and `review` with roles, and 4.4's ten messages, one
  at a time. The 100 backlog sessions are synthetic rows in the throwaway
  database (each with its `imports` row and 2 to 4 history messages), not
  100 agent runs; 30 of their titles share words with the messages. Each
  send was followed by the same message in a control project with the
  same three roles and no backlog:

  | Project | Sends | Client p50 (range) | Call p50 | Call input |
  | --- | ---: | --- | ---: | --- |
  | 100 backlog sessions | 10 | 3,489 ms (2,121 to 4,438) | 3,472 ms | 2,187 to 3,013 bytes, 3 backlog lines each |
  | No backlog | 10 | 2,872 ms (2,289 to 4,269) | 2,856 ms | 1,381 to 1,825 bytes |

  A second round with the order swapped measured 2,950 ms with the backlog
  and 3,194 ms without, so the first round's gap is noise: the
  send-to-send spread (2.1 to 4.4 s) is larger than any cost of the
  section. Over both rounds, 3,372 and 2,928 ms. The quick call is all of
  it: ttyld's own share (stored minus call) was 4 to 43 ms, median 7, for
  the recall sync, both searches, the prompt and the delivery. The backlog
  adds about 0.5 KB to the prompt (the header, three lines, an answer and
  a rule); the rest of the gap in bytes is project 1's longer roster.
  Three sends picked up a backlog session (the webhook handler, the red
  build and the flaky login test, each for `eng`).
- [x] Tauri shell checks.
- [x] Review gate: the owner sends a message that a backlog session should
  get, and undoes one pickup.

## 5.7 Proposed teams

- [x] Depends on: 5.3.
- [x] Edits: the files in the table above, `core/team.rs` (new: the
  prompt, the parse and the call), `views/Bar.tsx` (the card's keys) and
  `bin/ttyl.rs` (`ttyl watch` prints the call).
- [x] Builds:
  - After an import into a project with no open mate and at least 5
    imported sessions with a title (Question 5), one quick call on the
    router's pick (Auto: Claude's fastest model when installed), with the
    project's name and up to 100 newest session titles, 60 characters
    each, within 8 KB. The answer is `{"mates": [{"name", "role"}]}`, 1
    to 3 of them, parsed as 4.4's proposals are.
  - Each mate is a 4.6 proposal: a `routes` row in state `proposed`, rule
    `import`, with no message. The quick call runs on the default
    profile, through 5.2's runner.
  - The card reads "The import proposes a new mate for shop: ui (the app's
    views and styles)". ⏎ creates the mate in the project; Esc declines.
    A second ⏎ or Esc before the first lands does nothing. Give to… isn't
    offered, since there is no message to give. ⌘K "Answer the proposal…"
    lists them, as for any proposal.
  - A reply with no JSON, an error or the deadline proposes nothing, and
    the import's progress says so.
  - Choices the plan left open: the call runs only when the import added
    a session to the project and no offer of an earlier call still waits,
    so an import that brings nothing new asks nothing. A session with no
    title comes in as "Untitled", which tells the call nothing, so it
    neither counts nor goes in the prompt. The calls run one at a time
    after every project of the request is in and the import's turn has
    ended, so they hold up no import, the next one included, and leave
    the router a slot. A call checks the project again before it offers:
    a mate, or another call's offers, that came while it ran stand, and
    the progress says so. Its offers go in together or not at all. Its
    deadline is 30 seconds, since nothing waits on it. The progress
    carries `team`: `asking`, then `proposed {mates}` or `failed {why}`.
    In the routes table an offer is its own stage: accept starts the mate
    with nothing to do, undo declines it, and a reassign is refused. Once
    accepted it is final: an undo, a reassign or a second accept is
    refused. The call is audited as `team` with its time, prompt size and
    counts, never a title or a role. The demo's `?imported` (with `?team`
    for room under 9 mates) adds project 3, shop, with three offers.
- [x] Result: a project the import created gets a few mates the owner
  accepts one key at a time, and nothing is created without the owner.
- [x] Unit (`core/tests/team.rs`, `lib/routing.test.ts`): a project with a
  mate gets no call; a call's three mates become three proposals; accepting
  one creates it with that role and delivers nothing; a declined one
  creates nothing; a bad answer proposes nothing; the prompt stays under 8
  KB with 100 long titles. Also: four sessions get no call and a fifth
  does; an import that adds nothing, or one while offers wait, asks
  nothing; the owner's router pick is the call's model; an offer can't be
  given to a mate there is; the card's line and keys. After the review:
  an accepted offer can't be undone, reassigned or accepted again; one
  whose name a mate took is refused with "decline this one"; untitled
  sessions neither count nor reach the prompt; a title holding
  `{project}` or a newline reaches the prompt as written, on one line; a
  mate, or another call's offers, that came while a call ran stand.
- [x] Live: a throwaway ttyld importing `/tmp/t5/r4`, a folder with 6
  Claude sessions on two subjects (three about its CSS, three about its
  release script). It passes when the bar shows 2 or 3 proposals with
  roles that name those subjects, ⏎ on one creates it, and Esc on another
  leaves no mate. Delete the agents' sessions afterwards.
  Measured 2026-12-02 in `/tmp/t57/r4`, six `claude -p` turns on Haiku.
  Every import proposed 2 mates, one for the release script and one for
  the CSS, such as `release` ("release scripts, tagging, signing,
  changelog generation") and `css-layout` ("CSS layout, responsive grids,
  dark mode styling"). Accepting one started it in project 1 with that
  role, waiting, with an empty box; undoing the other left no mate, and
  no proposal stayed. The card, the accept and the decline were checked
  in the demo (`?team&imported`) with the keys. The run's 6 transcripts,
  their `session-env` entries and 12 Cursor scan folders that name
  `/tmp/t57` were deleted; the Antigravity logs and caches the scans left
  don't name it and stay.
- [x] Perf: the quick call's time, 5 imports, against 4.4's router call
  (p50 3.22 s). Log the prompt's size. It fails above 10 seconds at p50.
  Measured, 5 imports of `/tmp/t57/r4` into a fresh throwaway ttyld each,
  Auto on Claude's Haiku: 2,592 to 3,305 ms, p50 2,712 ms; the prompt is
  997 bytes with 6 titles. One import of the owner's largest project (100
  titles) made a 3,979-byte prompt and answered in 2,745 ms with 3 mates.
- [x] Tauri shell checks.
- [x] Review gate: the owner accepts one proposed mate and declines
  another.

## Questions for the owner

Product calls no run can settle. Each has a default the plan follows
unless the owner says otherwise.

1. **Which sessions to import.** Default: every conversation from the last
   30 days, 100 per project per import, newest first. On this Mac that is
   553 sessions in 22 projects (p50 10 a project, 247 in the largest). The
   other choice is the newest 20 per project, with ⌘K to bring in more.
2. **Sessions whose folder is gone.** 34 Claude sessions, 25 of them under
   a checkout that still exists (mostly deleted `.claude/worktrees/*`).
   Default: those 25 join the checkout's project and a pickup gets the
   history and a brief, never a native resume; the 9 with nothing above
   are left out. The other choice leaves all 34 out.
3. **Resuming the owner's own session.** A native resume continues the
   same transcript, so the agent's own app later shows ttyl's turns in it.
   Default: continue it, as PROJECTS.md decided, but give the brief
   instead when the transcript changed in the last 10 minutes, so two
   writers never share one. Forking keeps the original untouched, but
   only Claude, Codex and OpenCode can fork, so it isn't the same for
   every agent.
4. **Worktree projects.** A session that ran in the owner's main checkout,
   picked up in a project with worktrees on. Default: the mate works in
   its own worktree with the history and a brief, so it never edits the
   owner's checkout. A session from a linked worktree resumes there. The
   other choice resumes in the owner's checkout.
5. **Proposed teams.** Default: after importing a project with no mates
   and at least 5 sessions, one quick call on the router's model proposes
   up to 3 mates. The other choice is no call, and ⌘K "Propose a team…"
   on demand.
6. **When the scan runs.** Default: when the sheet or onboarding opens,
   and never in the background. A cold scan takes about 70 ms here. The
   other choice is a daily scan with a "3 new projects found" mark.
7. **Agent SDK sessions.** 76 sessions in projects came through the Agent
   SDK (`sdk-ts`), 66 in one project no ttyl workspace covers. ttyl's
   mates write `sdk-ts` too, and only the ids ttyl recorded can be told
   apart. Default: import them, and from 5.0 on ttyl records every id its
   workers make. The other choice skips every `sdk-ts` session.

## Unproven

- **`session/load` on the owner's real ACP sessions.** One throwaway
  Antigravity session kept its `updatedAt` and place in the list. OpenCode
  and Cursor were never loaded (an expired key, a plan that refuses
  prompts), and no real session was.
- **A 200-message ACP history.** The one load replayed 4 messages in 1.2
  s. How it grows with length is unmeasured.
- **Codex end to end.** The `codex` CLI isn't installed, so a native
  `thread/resume` of an imported rollout is covered by unit tests only.
  The 52 Codex sessions here are from Codex Desktop and older than 30
  days.
- **A disk-cold scan.** The page cache can't be emptied without sudo. The
  first run of the day took 426 ms.
- **macOS privacy prompts.** The prototype ran from a terminal that already
  has access. ttyld stat-ing folders on external volumes or in
  `~/Documents` may prompt the owner the first time. 5.1's timeout keeps a
  prompt from blocking the scan; whether one appears needs the installed
  app.
- **Where the 76 SDK sessions came from** (Question 7).
- **Owner message counts.** By the prototype's count, 259 of the 546
  Claude sessions in the slice have one owner message. The desktop app may
  store queued follow-ups another way, so the count may be low. It doesn't
  change a decision: the history cap and recall row don't depend on it.
- **Whether a model groups sessions into useful roles** (5.7). The owner
  accepts or declines each proposal, so a bad one costs a key. Haiku split
  the throwaway CSS and release sessions the same way in 10 of 10 calls, and
  gave the owner's largest project 3 mates for 3 distinct areas; whether
  those are the mates the owner wants is the review gate's call.
- **Claude's slug for 11 files** differs from the simple rule (non-letters
  to dashes). Those sessions were never moved, so they resume from their
  first folder either way.

## PROJECTS.md, revisited

What this plan changes in the design. 5.6 folded these into PROJECTS.md:
- "An imported session is a run of one": it has no run until a handoff
  gives it one. Every query already treats a session with no run that way.
- "imports read them in place, capped at 200 messages per session": the
  scan reads in place, and the import copies the capped history into
  ttyl (10.2 MB for the owner's 30 days), since an agent can delete or
  move its transcript later.
- "A later `relocated` record moves it": Claude keeps a moved session's
  file under its first folder in 25 of 26 cases, and a resume needs that
  folder.
- "the other ACP agents by asking them": Antigravity ignores the `cwd`
  filter, so ttyl filters itself, and the helpers run from one fixed
  folder because Cursor makes a project folder per folder it starts in.
- "Gemini: from their session files": also never start it to scan.
  Starting its ACP server registers the folder and writes a chat file.
- "Left out: any native id already in a mate's SDK folder or already
  imported": also every `sessions.native_id` and the new `native_ids`
  ledger.
- "Importing 200 sessions gives a project 200 backlog entries": one per
  conversation. Resumes and forks carry an older id (16 of 546 here).
- "Picking up an imported session goes through the router like any
  message": also by the owner's hand (⌘K and `POST
  /v1/sessions/{id}/pickup`), which 5.4 builds before the router's.
- Compliance gains a line: starting an ACP agent to list its sessions
  writes in its home (a log, and Cursor's project folder for ttyl's scan
  folder), so the helper runs from one folder and never starts Gemini CLI.
- Open question "Claude sessions in worktree projects": an imported session
  runs in its own folder when it is the project's and isn't the owner's
  main checkout of a worktree project (Question 4).
