# Projects phase 3: plan

Goal: a mate remembers in three layers. **Owner memory** stays in the
profile, as today. **Project memory** holds facts about one project, and
every mate working there reads and writes it. **Mate memory** holds what
one mate learned in its role, plus its **journal**: one line per session it
worked on. When a session ends, the mate **wraps up**: it files anything
lasting in the right layer and leaves the journal line. A mate can also be
**global** and be invited into any project. All of this works the same for
Claude, Codex and ACP mates. Design and decisions:
[PROJECTS.md](PROJECTS.md).

Not in phase 3:
- the router, the lead and owner reassign (phase 4)
- importing sessions from other agents (phase 5)
- the project view with the backlog and roster (phase 6)
- sorting today's profile memory into project files (see Questions)

## What the code says today

These settle the open question in PROJECTS.md and shape every PR below.

- **Claude mates outside the profile folder load no persona.** Claude
  Code reads a `CLAUDE.md` in an `--add-dir` folder only when
  `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` is set. ttyl doesn't
  set it. Measured with `claude` 2.1.332, cwd outside the folder, `-p`,
  `--setting-sources project` (what `sdk.ts` passes):
  - without the variable: neither the profile's `CLAUDE.md` nor a second
    folder's loads
  - with it: both load, and a relative `@memory/x.md` import inside them
    resolves. An absolute `@/elsewhere/x.md` import did not.
  - with cwd inside the profile and the profile also added, the profile's
    `CLAUDE.md` is in context once (the model's own listing, inferred).

  So a Claude mate whose session runs in the owner's directory (worktrees
  off, `dirs` set) runs today without its persona and memory index. Coding
  team mates are fine: their worktree sits under the profile folder, and
  Claude Code finds the persona by walking up.
- **Codex and ACP mates** get the profile's `CLAUDE.md` as plain text
  (`agentInstructions` in `channel/src/agent-env.ts`): Codex as
  `developerInstructions` on `thread/start`, ACP before the first prompt (or
  Antigravity's system prompt). `@` imports are not expanded for them.
- **Who can write where.** Claude writes in its cwd and every `--add-dir`.
  Codex writes in `writableRoots`, which is `[profileDir, ...TTYL_ADD_DIRS]`.
  ACP agents write with their own tools and ask through
  `session/request_permission`, which the box shows.
- **Installed profiles don't update.** `ttyld` installs `profiles/*` once.
  Their `CLAUDE.md` belongs to the owner after that. Rules every mate must
  follow (where each layer lives) have to come from the channel's own
  instructions, not from the persona templates.
- **The nightly commit** (`profiles::snapshot`) runs `git add -A && git
  commit` in one folder, the profiles folder. It takes the folder as an
  argument.
- **The wrap-up today** is `CLOSING_TEXT`, sent only on archive, with a
  45-second grace (`CLOSE_GRACE_MS`). A mate archived while asleep gets no
  turn. Nothing stores what it said.
- **A mate's launch reads `mates.workspace`** (`prepare_launch` in
  `core.rs`): dirs, env, worktrees. Sessions already carry their own
  `workspace`, but nothing reads it at launch.
- **Artifacts know their mate, not their session.** Read from the code on
  2026-12-01, not yet run:
  - `publish_version` files a new artifact under `mates.workspace`
    (`core/artifacts.rs`), and a new version keeps the artifact's first
    workspace. A mate moved to another project that publishes `plan.md`
    again adds v2 to the old project's artifact.
  - The fallback folder is one per mate, `data_dir/mates/<id>/artifacts/`,
    and an artifact is keyed by `(mate_id, source_path)`. A global mate
    writing `plan.md` in project 2 would add a version to project 1's plan.
  - The folder is published at each turn end and when the channel drops.
    A clear stops the worker and `swap` moves `mates.session_id`, so files
    from the old session's last turn can be announced in the new session.
  - Every message to a mate goes to its current session (`insert_message`).
    A message with its own `session_id` waits there, and `switch_due` moves
    the mate to it when idle. `swap` carries undelivered owner messages
    into the next session.

## The data shape

Everything else follows from this.

```text
$TTYL_MEMORY_DIR (default ~/ttyl/memory), its own git repo, committed nightly
  projects/<n>/CLAUDE.md       ttyld writes: what this layer is, index of memory/
  projects/<n>/memory/*.md     any mate in project n writes, one file per subject
  mates/<id>/CLAUDE.md         ttyld writes: name, role, index of memory/, @JOURNAL.md
  mates/<id>/memory/*.md       only that mate writes
  mates/<id>/JOURNAL.md        ttyld writes from the sessions table, newest 30
<profile>/CLAUDE.md, memory/   owner memory, unchanged
```

```rust
sessions.outcome    TEXT NULL     // the wrap-up's one line
sessions.wrapped_at INTEGER NULL  // newest message the last wrap-up covered
mates.global        INTEGER NOT NULL DEFAULT 0
roster_invites(workspace, mate_id, invited_at, PRIMARY KEY (workspace, mate_id))

SessionView += workspace, outcome
MateView    += global, invited: Vec<u32>

enum After { Switch(Option<SessionId>), Sleep, Archive }
fn wrap_up(mate, after: After)
```

Why this shape:
- **Its own folder.** Project memory spans profiles (pm, eng and review are
  three profiles on one project), and mate memory must survive a move to
  another profile. Neither goes in the owner's repository.
- **Mates by id, not name.** A name changes on rename and is freed on
  archive. The id survives rename, reopen and a profile move. ttyld writes
  the current name into the mate's `CLAUDE.md`, so the folder still reads
  well.
- **ttyld writes every index, mates write only subject files.** Several
  mates write one project's memory at once. Each subject is its own file,
  and the index is rebuilt from the files' first lines at each launch and
  wrap-up. No two writers share a file.
- **The journal is a view of `sessions`.** One line per session (date,
  title, state, outcome), keyed by session id, so wrapping up twice
  rewrites the line instead of adding one.
- **A mate's project is its current session's workspace.** For a project
  mate that is `mates.workspace`, as today. A global mate works in whichever
  project its current session belongs to, so launching from the session is
  what makes invites work with no special case.

How each agent reaches the layers:

| | Reads | Writes |
| --- | --- | --- |
| Claude | `--add-dir` for both folders, plus `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, so each `CLAUDE.md` loads natively | cwd and add-dirs |
| Codex | `agentInstructions` adds the project and mate `CLAUDE.md` and `JOURNAL.md` | both folders join `writableRoots` through `TTYL_ADD_DIRS` |
| ACP | the same composed text | its own tools; memory with no card (see [Memory needs no approval](#memory-needs-no-approval)) |

ttyld passes the two folders as `TTYL_PROJECT_MEMORY` and
`TTYL_MATE_MEMORY` and in `TTYL_ADD_DIRS`. The channel's shared
instructions name all three layers with their paths and say what goes in
each.

The wrap-up:

1. It runs when the current session stops being current (clear, resume of
   another, a handoff that switches the mate), before a mate falls asleep,
   and on archive.
2. It is skipped when no message came since `wrapped_at`, for helpers, and
   for a mate already asleep.
3. ttyld stores a system message of kind `wrap_up` and sends it as an
   event. The prompt names the session's title and the three folders.
4. It holds the mate's other deliveries until the reply that answers it, or
   45 seconds. Owner messages sent meanwhile wait, then go to whatever
   session is current after `after`. A message already tied to a session,
   such as a handoff or a comment on an artifact, stays with that session.
5. The reply's first line becomes `outcome`, and `wrapped_at` moves up.
   With no reply, `outcome` is the mate's last reply's first line, cut at
   120 characters. `JOURNAL.md` and both indexes are rewritten.
6. Then `after` runs: `switch_session`, `fall_asleep`, or the archive's
   stop.

A mate made to sleep to free a slot (`make_room`) gets no wrap-up turn,
since the start waiting for that slot shouldn't wait on it. Its journal
line uses the fallback outcome.

Artifacts follow the session that made them:

```text
an artifact's project = the project of the session that published v1
an artifact's session = the session of its latest version's message
                        (artifact_versions.msg_id → messages.session_id)
fallback folder       = data_dir/mates/<id>/artifacts/<project>/
                        (every one of them is published)
```

- The session is derived, so the schema gains no column. A version made in
  a later session moves the artifact to that session.
- One folder per project keeps `source_path` apart across projects, so the
  `(mate_id, source_path)` key needs no table rebuild.
- A message about an artifact (an edit, a comment, a page's message) is
  stored with that session's id. If the session isn't current, it waits,
  and `switch_due` switches the mate back to it when idle. With 3.1, that
  switch wraps up the session being left first.
- `swap` never carries a message with an `artifact_id` into another
  session.

## PRs in landing order

| PR | Change | Depends on | Touches |
| --- | --- | --- | --- |
| 3.0a | Artifacts follow the session | trunk | `crates/ttyld/src/core/artifacts.rs`, `core/sessions.rs` (`switch_session`, `swap`), `core.rs` (`prepare_launch`), `docs/ARTIFACTS.md` |
| 3.0 | Memory folders, and every agent reads and writes them | trunk | `crates/ttyld/src/main.rs`, `paths.rs`, `core.rs`, `core/memory.rs` (new), `core/profiles.rs`, `engine.rs`, `channel/src/agent-env.ts`, `sdk.ts`, `tools.ts`, `sdk-main.ts`, `profiles/*/CLAUDE.md`, `docs/SPEC.md`, `docs/BEHAVIOR.md` |
| 3.1 | The wrap-up and the journal | 3.0 | `crates/ttyld/src/db.rs`, `core.rs`, `core/wrap_up.rs` (new), `core/memory.rs`, `core/sessions.rs`, `core/sleep.rs`, `core/attention.rs`, `alerts.rs`, `crates/ttyl-api/src/api.rs`, `app/src-tauri/src/daemon.rs`, `app/src/lib/types.ts`, `sessions.ts`, `store.ts`, `history.ts`, `i18n/pt-BR.ts`, `app/src/views/Box.tsx`, `docs/BEHAVIOR.md`, `docs/SPEC.md` |
| 3.2 | A mate launches in its current session's project | 3.1 | `core.rs` (`prepare_launch`, move), `core/workspaces.rs`, `core/sessions.rs` (`start`), `crates/ttyl-api/src/api.rs`, `app/src/lib/types.ts` |
| 3.3 | Global mates and invites | 3.2 | `db.rs`, `core.rs` (`by_name`, `name_taken`), `core/roster.rs` (new), `core/factory.rs` (handoff), `api.rs`, `crates/ttyl-api/src/api.rs`, `channel/src/tools.ts`, `docs/SPEC.md` |
| 3.4 | Memory, journal and invites in the app | 3.3 | `app/src/views/Box.tsx`, `Workspaces.tsx`, `Manage.tsx`, `app/src/lib/palette.ts`, `commands-builtin.ts`, `demo.ts`, `i18n/pt-BR.ts` |
| 3.5 | The recall index, `recall`, and "See also" | 3.1 | `crates/ttyld/src/core/recall.rs` (new), `db.rs`, `core/memory.rs`, `core.rs` (tools), `channel/src/tools.ts`, `docs/SPEC.md` |
| 3.6 | The consolidation pass | 3.5 | `crates/ttyld/src/core/consolidate.rs` (new), `db.rs`, `core.rs`, `core/memory.rs`, `core/profiles.rs`, `api.rs`, `crates/ttyl-api/src/api.rs`, `app/src/components/MemoryPass.tsx` (new), `app/src/views/Box.tsx` |
| Memory, no approval | A mate touches its memory with no card | 3.5 | `crates/ttyld/src/engine.rs`, `core.rs`, `core/recall.rs`, `channel/src/memory-access.ts` (new), `sdk.ts`, `codex.ts`, `acp.ts`, `sdk-main.ts`, `tools.ts`, `docs/SPEC.md`, `docs/BEHAVIOR.md` |

The order is a line. 3.0a fixes what artifacts assume about sessions before
anything builds on them. 3.0 builds the folders that 3.1's prompt names. 3.1
and 3.2 both edit `core/sessions.rs` and `core.rs`, so 3.2 waits rather
than rebase across 3.1's wrap-up. 3.3 needs 3.2's launch rule. 3.4 is the
app for everything before it.

### One queue with artifacts phase 3

This plan is the source of truth for how mates, sessions and projects
behave, in ttyld and in the app. Artifacts phase 3
([ARTIFACTS-PHASE-3.md](ARTIFACTS-PHASE-3.md)) builds on it and lands in
the same queue. Both plans edit `core.rs`, `core/sessions.rs`, `db.rs`,
`Box.tsx` and `channel/src/tools.ts`, so two separate lines would rebase
across each other at every step.

| # | PR | Waits for | Why there | Status |
| --- | --- | --- | --- | --- |
| 1 | 3.0a Artifacts follow the session | trunk | C6 and C8 route by its rules | merged, #194 |
| 2 | 3.0 Memory folders | 3.0a | both edit `prepare_launch` | merged, #197 |
| 2 | C8 Mac frame host | 3.0a | in parallel with 3.0: app files and a grants table only | merged, #198 |
| 3 | 3.1 Wrap-up and journal | 3.0 | | merged, #201 |
| 4 | C6 Edits and comments wake the mate | 3.0a | landed before 3.1; its switch gains 3.1's wrap-up when 3.1 lands | merged, #191 |
| 5 | 3.2 Launch in the session's project | 3.1 | both edit `core/sessions.rs` | merged, #205 |
| 5 | 3.5 Recall index | 3.1 | in parallel with 3.2: a new module, `db.rs` and `tools.ts` | merged, #208 |
| 5 | C7 Mac edit and comment | C6 | in parallel with 3.2: app files only | open, #206, review-gated |
| 6 | 3.3 Global mates | 3.2 | | merged, #207 |
| 6 | 3.6 Consolidation pass | 3.5 | | branch `projects-3.6`, review-gated |
| 6 | C9 iPhone host | C8 | in parallel with 3.3: iOS files only | |
| 7 | 3.4 The app | 3.3, 3.6, C7 | all edit `Box.tsx`, so C7 and 3.6 land first | branch `projects-3.4`, review-gated |
| 7 | C10 iPhone edit and comment | C7 | | |
| 8 | C11 Mates are told | C8, 3.5 | both edit `tools.ts` and `agent-env.ts`, and share 3.0's 8 KB budget | branch `artifacts-c11` |

Rows with the same number run at once. Each one waits for the rows named
in "Waits for", not for every row above it. Migrations are appended to
`MIGRATIONS` in landing order. Sharing (C0 to C5) stays out of the queue
until it is picked up again.

Review-gated (the owner tries them in the app before merge): **3.1** (clear
now shows a wrap-up line first), **3.4** (new menus, ⌘K entries and
roster marks) and **3.6** (a weekly proposal card in the lead's box, with
Accept and Reject). 3.0, 3.2 and 3.3 change no interaction.

Tauri shell checks: **3.1, 3.2 and 3.3** touch `crates/ttyl-api`. Each runs,
with `scripts/tauri.sh`'s `CARGO_TARGET_DIR`:
`cargo fmt --manifest-path app/src-tauri/Cargo.toml --check`,
`cargo clippy --manifest-path app/src-tauri/Cargo.toml -- -D warnings`, and
`cargo test --manifest-path app/src-tauri/Cargo.toml`.

Every live box runs a throwaway ttyld, never the owner's:
`TTYL_DATA_DIR=/tmp/t3/d`, `TTYL_PROFILES_DIR=/tmp/t3/p`,
`TTYL_MEMORY_DIR=/tmp/t3/m`, `TTYL_SOCKET=/tmp/t3/s.sock`, and
`TTYL_SECRETS=file`, so a fresh build never asks for the login Keychain
password. Keep the paths short: past about 104 characters the tools socket
can't bind. Claude in
plan mode still keeps its transcripts in `~/.claude`, as every mate does.
Stop any Vite server on 1420 afterwards.

## 3.0a Artifacts follow the session

- [ ] Depends on: trunk.
- [ ] Edits: the files in the table above.
- [ ] Builds:
  - `publish_version` files a new artifact under the current session's
    workspace, not `mates.workspace`. Today the two are equal, so this
    changes nothing until a mate moves.
  - `artifact_folder(mate_id, workspace)` is
    `data_dir/mates/<id>/artifacts/<workspace>/`. `prepare_launch` passes
    the launching session's workspace. Files already in the old top-level
    folder were published and stay where they are.
  - Every restart publishes what the stopped worker left, after the worker
    stops and before `swap` moves `mates.session_id`, so the last turn's
    files land in the session that wrote them. On trunk they landed in the
    new session, because the restart dropped the turn-ended flag first
    (measured by the test below).
  - Each of the mate's per-workspace folders is published, not only the
    current one. A mate moved without a restart keeps writing to the
    folder its worker started with.
  - `artifact_session(id)`, the session of the latest version's message,
    for C6 and C8 to route by.
  - `swap` carries undelivered owner messages into the next session only
    when they have no `artifact_id`.
  - `docs/ARTIFACTS.md` says where the fallback folder lives.
- [ ] Result: nothing visible today. A moved mate's new `plan.md` starts a
  new artifact in its new project, and a clear never announces the old
  session's file in the new one.
- [ ] Unit:
  - First, on trunk: a mate writes `plan.md` to its folder and is cleared
    before its turn-end publish. The test shows which session the version's
    message lands in. If it is already the old one, the publish-before-swap
    step is dropped and the test stays.
  - A mate moved from workspace 1 to 2 that writes `plan.md` again makes a
    new artifact in 2, and the one in 1 keeps its versions.
  - `artifact_session` names the session of the latest version, after a
    clear and a new version.
  - An undelivered message with an `artifact_id` stays in its session
    across a clear, and `switch_due` brings the mate back to it.
  - All of `core/tests.rs` and the artifact tests pass unchanged.
- [ ] Live: none. No interaction changes, and the units cover the order of
  events.
- [ ] Perf: n/a.

## 3.0 Memory folders reach every agent

- [ ] Depends on: trunk.
- [ ] Edits: the files in the table above.
- [ ] Builds:
  - `Config.memory_dir` from `TTYL_MEMORY_DIR`, default `~/ttyl/memory`.
  - `core/memory.rs`: the two folder paths for a mate, creating them and
    rebuilding each `CLAUDE.md` index from the first line of each
    `memory/*.md`. It runs in `prepare_launch`. An index entry is cut at
    120 characters.
  - `LaunchSpec` adds both folders to `add_dirs`, and the engine sets
    `TTYL_PROJECT_MEMORY` and `TTYL_MATE_MEMORY` (command engine and tmux
    `-e`). Helpers get the project folder only.
  - `sdk.ts` sets `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` in
    `sdkEnv`, and the tmux engine sets it with `-e`. This also fixes the
    missing persona above.
  - `agentInstructions` appends the project `CLAUDE.md`, the mate
    `CLAUDE.md` and `JOURNAL.md` after the persona, each under a heading
    with its path.
  - A `MEMORY_RULES` text in `tools.ts`, sent to every agent: owner facts in
    the profile, project facts in `$TTYL_PROJECT_MEMORY/memory/`, role
    lessons in `$TTYL_MATE_MEMORY/memory/`, one file per subject, first line
    a summary, never an index edit.
  - The nightly snapshot commits `memory_dir` as well as the profiles.
  - The persona templates' Memory section describes the three layers, for
    new installs.
- [ ] Result: a mate on any agent working in the owner's directory knows
  its persona, the project's facts and its own lessons, and files a new
  project fact under `projects/<n>/memory/`.
- [ ] Unit:
  - `memory.rs` builds an index from three files and ignores non-`.md`
    files. Running it twice changes nothing.
  - `prepare_launch` for a mate in workspace 2 puts `projects/2` and
    `mates/<id>` in `add_dirs`, and a helper gets only `projects/2`.
  - `agentInstructions` with all three files in place contains each one
    once, under its path. `sdkEnv` carries the variable.
  - `snapshot` on a memory folder makes one commit, then none.
- [ ] Live: a workspace with `dirs = [/tmp/t3/r]` and worktrees off. Seed
  the persona with "the code word is heron", the project memory with
  "the project word is lantern" and the mate's memory with "the mate word
  is quill".
  1. Start a Claude mate and ask for the three words. It passes when the
     reply has heron, lantern and quill. On trunk the same setup gives none
     of the three: run that first.
  2. Tell it "remember for this project that deploys run `make ship`". It
     passes when a new file under `/tmp/t3/m/projects/<n>/memory/` holds it
     and the profile's `memory/` is unchanged.
  3. Repeat 1 and 2 with an OpenCode mate and a Codex mate.
- [ ] Perf: time from `POST /v1/mates` to the channel's hello, ten starts
  each, on trunk first and then on the branch with 20 entries in each
  layer. It fails above trunk's median plus 10%. Also log the composed
  instruction size for a Codex mate with those layers. It fails above
  trunk's plus 8 KB.
- Unproven: Codex isn't installed here and OpenCode's key has expired, so
  step 3 waits for a Mac with both. The open risk is OpenCode's own rule for
  writing outside its cwd.

## 3.1 The wrap-up and the journal

- [x] Depends on: 3.0.
- [x] Edits: the files in the table above.
- [x] Builds:
  - `sessions.outcome` and `sessions.wrapped_at`, and `outcome` on
    `SessionView`.
  - `wrap_up(mate, after)` as in the data shape, used by `switch_session`
    (clear, resume, a handoff's switch), by hibernation before
    `fall_asleep`, and by `archive`. `CLOSING_TEXT` goes.
  - `make_room` and an asleep archive write the fallback outcome with no
    turn.
  - `JOURNAL.md` rewritten after each wrap-up: `- 2026-12-01 · login fix ·
    done · fixed the redirect loop, #57`, newest first. At most 30
    sessions and 1 KB of lines, then how many it left out: 30 full lines
    are 3 to 6 KB, past 3.0's budget (see Perf).
  - Each `CLAUDE.md` index has a byte cap, 4 KB to start (the Codex budget
    in 3.0 has about 1.4 KB left). Over the cap, the index lists the newest
    subjects, says how many it left out, and the wrap-up prompt asks the mate
    to merge subjects.
  - The box shows the wrap-up prompt as "Wrapping up 'login fix'…" and its
    reply above the divider. Messages typed during it show as queued.
  - Found while building it: a clear stops a running turn before the
    wrap-up; a wrap-up out of time stops its turn, so an approval nobody
    answers doesn't hang; a restart during a wrap-up ends it and then runs
    its switch; the answer raises no alert and isn't unread.
- [x] Result: the owner clears a mate after some work. The box says what
  the session did, the journal has the line, and a lasting fact from it is
  in the right layer.
- [x] Unit (stub engine):
  - A clear with new messages sends one `wrap_up` event, stores the reply's
    first line as `outcome`, and switches after the reply.
  - A clear with nothing new since `wrapped_at` switches at once.
  - With no reply in 45 seconds (test clock), the fallback outcome is
    stored and the switch happens.
  - An owner message sent during the wrap-up is delivered to the new
    session, never the old one. A message tied to the old session stays
    there.
  - Hibernation wraps up once, then sleeps. A second idle stretch with no
    new messages sleeps with no turn.
  - `make_room` and an asleep archive store the fallback with no event.
  - `JOURNAL.md` keeps one line per session after two wrap-ups.
- [x] Live, once with a Claude mate (OpenCode and Codex not run, see
  Unproven):
  1. Ask the mate to explain `/tmp/t3/r/README.md`, and say "this project
     ships on Fridays".
  2. Clear it.

  It passes when the box shows the wrap-up line before the divider,
  `GET /v1/mates/:id/sessions` has an `outcome` on the first session,
  `mates/<id>/JOURNAL.md` has its line, and "ships on Fridays" is under
  `projects/<n>/memory/`. With `TTYL_HIBERNATE_MINUTES=1`, a second
  exchange and a minute's wait give one more wrap-up in the audit log
  (`wrap_up`), then `mate_asleep`.

  Measured 2026-12-01, Claude Code 2.1.332, throwaway ttyld: all four
  held. The box API shows the prompt and the answer in the first session,
  then the new one; the fact was in `projects/2/memory/release-cadence.md`
  (the mate filed it when told, before the wrap-up); clear to the new
  session's hello took 3.4 s with the wrap-up; the audit log has
  `wrap_up`, `session_switch`, then `wrap_up`, `mate_asleep`. The app
  itself wasn't opened.
- [x] Perf: time from `POST /v1/mates/:id/clear` to the new session's
  hello. Measure trunk first, ten clears. With nothing new to wrap up, it
  fails above trunk's median plus 10%. With a wrap-up, it fails above
  trunk's median plus 45 seconds, the cap.

  Two runs of ten each: trunk 257.5 and 270.0 ms, nothing new 271.0 and
  263.5 ms (within the run-to-run spread). With a wrap-up, 2,870 ms (2,254
  to 3,559), almost all one Claude turn on a session with nothing to file.
  A Codex mate's composed instructions, 3.0's 20 subjects per layer: 3.0
  adds 6,754 bytes, 3.1 adds 1,020 to 1,096 more (the journal, 4 to 7
  lines), 7,850 in all against the 8,192 gate.
- [x] Tauri shell checks.
- [ ] Review gate: the owner clears and resumes a mate in the app and
  reads the wrap-up line before merge.

## 3.2 A mate launches in its current session's project

- [x] Depends on: 3.1.
- [x] Edits: the files in the table above, plus `core/set.rs`,
  `core/helpers.rs` and `docs/SPEC.md`. `sessions::start` is unchanged (see
  below).
- [x] Builds:
  - `prepare_launch` reads the workspace of the mate's current session
    (dirs, env, worktrees, project memory), not `mates.workspace`.
  - Moving a mate (`PATCH /v1/mates/:id {workspace}`) moves its current
    session too. Its past sessions stay in their projects.
  - A workspace change restarts the mates whose current session is in that
    workspace.
  - `SessionView.workspace`.
  - Artifacts need nothing more. 3.0a already files them and picks the
    fallback folder by the session's workspace.
  - Found while building it:
    - `prepare_launch` ran before `swap`, so a resume of a session from
      another workspace launched in the old session's folders, and the
      native resume compared the target's folder with the old worker's, so
      it replayed instead. `swap` now prepares the launch for the session it
      moves to and hands it back to `restart_with`.
    - A move decided whether to restart from `mates.workspace`; it now
      compares where the current session was with where it goes.
    - Everything else that asks where a mate runs reads the session too:
      the context note, terminals and the set (`core/set.rs`), the
      worktrees an archive removes, and where a helper starts.
    - A new session (a new mate's, a clear's, a handoff's) still starts in
      `mates.workspace`, so `sessions::start` didn't change. A clear from a
      session in another project goes home. 3.3's `clear {workspace}` and
      handoffs into P choose otherwise.

  Behavior doesn't change: every session of a project mate is in its
  workspace, except one resumed from before a move.
- [x] Result: nothing visible. A session's project now decides where its
  mate runs.
- [x] Unit (`core/tests/launch.rs`): a session put in workspace 3 by hand
  launches with workspace 3's dirs, variables, context and `projects/3`, and
  a change to 3 restarts it while one to 1 doesn't. A move to workspace 2
  moves the current session and leaves an older one in 1. Going back to a
  workspace-1 session runs in 1's folders and resumes its own conversation;
  a clear from there starts in 2. A helper starts where its parent runs. All
  of `core/tests.rs` passes unchanged.
- [x] Live: move a mate from workspace 1 (dirs `/tmp/t3/a`) to workspace 2
  (dirs `/tmp/t3/b`) and ask it for `pwd`. It passes when it answers
  `/tmp/t3/b` and its project word is workspace 2's.

  Measured 2026-12-01, Claude Code 2.1.332, throwaway ttyld under
  `/tmp/t32`, project words lantern (1) and quill (2): in 1, `pwd` was
  `/private/tmp/t32/a` and the word lantern. After a clear and the move,
  `/private/tmp/t32/b` and quill; the older session stayed in 1. Resuming
  that session ran in `/private/tmp/t32/a` with lantern and quoted its
  first question, resumed natively (its transcript grew, no replay note). A
  clear from it started in 2: `/private/tmp/t32/b`, quill.
- [x] Perf: n/a. One indexed query per launch.
- [ ] Tauri shell checks: not run here (the Mac's disk is nearly full); CI's
  "app shell (macOS)" job runs them.

## 3.3 Global mates and invites

- [x] Depends on: 3.2.
- [x] Edits: the files in the table above, plus `core/sessions.rs`,
  `core/wrap_up.rs`, `core/workspaces.rs`, `core/routines.rs`,
  `app/src/lib/types.ts` and `crates/ttyld/tests/roster_perf.rs`.
- [x] Builds:
  - `mates.global` and `roster_invites`, with `global` and `invited` on
    `MateView`.
  - `PATCH /v1/mates/:id {global}`. Turning it off is refused while the
    mate is invited anywhere.
  - `POST /v1/workspaces/:n/roster {mate_id}` and `DELETE
    /v1/workspaces/:n/roster/:mate_id`. Only the owner invites. An invite
    is refused for a mate that isn't global, or whose name another mate in
    that project has. Removing is refused while its current session is in
    that project.
  - A project's roster is its own mates plus the global mates invited in.
    `by_name` and `name_taken` look through the roster, so `@research`,
    `ttyl handoff research` and `read_box` reach an invited mate from that
    project.
  - A handoff from project P to a global mate gives it a session in P,
    linked to the run (2.3's rule, with the run's workspace).
  - `POST /v1/mates/:id/clear {workspace}` starts the new session in that
    project, the mate's home or one it's invited to.
  - Archiving a global mate drops its invites.
  - Found while building it:
    - The roster is one membership rule, `Record::in_roster` (own
      workspace or an invite), that `by_name`, `name_taken`, renames, the
      team's role mates and a routine's mate all use. Invites live on the
      mate in memory, loaded at start, so listing mates reads no new rows.
    - A name said in a workspace now reaches only its roster. The old
      fallback to the lowest-numbered mate anywhere went, and with it the
      handoff's special case for another workspace's team. A number still
      reaches any mate, and its new session starts in the receiver's own
      workspace unless the receiver is in the run's roster.
    - "The sender's workspace" is where it works, its current session's,
      for both name lookups and a new run's workspace.
    - `sessions::start` takes the workspace, and a switch carries
      `To::Session` or `To::New(n)`. A new session whose invite was dropped
      during the wrap-up starts in the mate's own workspace.
    - A handoff joins the receiver's unused current session only when that
      session is in the run's workspace.
    - Moving a global mate's own workspace leaves a current session in a
      workspace it is invited into where it is (3.2's move took it along).
      Moving it into one of those drops that invite.
    - Removing a workspace takes its invited mates out of the roster, and
      one working there goes back to its own workspace with that session.
    - The clear body is optional. `ttyl-client` sends an empty body with a
      JSON content type, which axum's `Option<Json>` refuses, so the route
      reads the bytes.
    - A session from an old invite can still be resumed, and runs where it
      is, like a project mate's session from before a move. Reopening an
      archived global mate keeps `global` and no invites.
    - `WorkspaceView.mates` stays the workspace's own mates; showing
      invited mates in a workspace's row is 3.4.
- [x] Result: one `research` mate, with one memory and one journal, works
  in any project it's invited to, with that project's folders and memory.
- [x] Unit (`core/tests/roster.rs`):
  - Invite, the name clash refusal, and the two refusals above.
  - `by_name("research", Some(2))` finds the global mate once it's invited
    to 2, and not before.
  - A handoff from workspace 2 creates its session in 2. Clear with a
    workspace it isn't invited to is refused.
  - Also: the API routes and a restart keep invites; archiving drops
    them; a home move leaves invited work in place; removing a workspace
    sends its guest home; a global mate's artifact made in workspace 2 is
    filed under 2.
- [x] Live: a global Claude mate `research` homed in workspace 1, invited
  into workspace 2 (dirs `/tmp/t3/b`). A mate in 2 runs `ttyl handoff
  research "say the project word and pwd"`. It passes when research answers
  with workspace 2's project word and `/tmp/t3/b`, its journal line names
  the session, and after removing the invite the same handoff is refused
  with a message naming the project. Repeat the handoff from an OpenCode
  mate.

  Measured 2026-12-01, Claude Code 2.1.332, throwaway ttyld under
  `/tmp/t33` (workspace 1 dirs `/tmp/t33/a`, word lantern; workspace 2
  dirs `/tmp/t33/b`, word quill). Inviting `research` before it was global
  was refused. A Claude `pm` in 2 handed off with its `handoff` tool:
  research switched to a new session in 2, "say the project word and
  pwd", and answered quill and `/private/tmp/t33/b`. Removing the invite
  then was refused ("working in workspace 2 (bee) now"). A clear wrapped
  that session up, and `JOURNAL.md` read `- 2026-12-01 · say the project
  word and pwd · waiting · Told pm the project word (quill) and pwd
  (/private/tmp/t33/b); nothing new to save.` After removing the invite,
  the same handoff was refused: "no mate named `research` is in workspace
  2 (bee) and there is no `research` profile to start one in". `clear
  {"workspace": 3}` was refused, and `clear {"workspace": 2}` after a new
  invite ran it in `/private/tmp/t33/b` with quill.

  Not run as written: a Claude mate has no `ttyl` on its PATH (MATE-CLI.md:
  only Codex and ACP workers serve the shell tools), so the Claude step
  used the `handoff` tool. The OpenCode repeat, which is where `ttyl
  handoff` applies, didn't run: OpenCode's API key has expired ("This API
  key has expired" from `opencode run`).
- [x] Perf: `GET /v1/mates` with 200 mates and 50 invites, on trunk with
  200 mates first. It fails above trunk's median plus 10%.

  `crates/ttyld/tests/roster_perf.rs`, release, the same file on trunk
  (8115fd2), 200 reads each after 20 warm-ups, four runs alternating:
  trunk medians 3,522, 3,549, 3,558 and 3,513 µs; the branch 3,567,
  3,537, 3,536 and 3,531 µs, within the runs' spread and under the 3,889
  µs gate. The branch's responses carry the 50 invites (1,400 bytes more:
  `"global":true,"invited":[5]` on 50 mates). A read costs about 18 µs a
  mate. Not profiled: from the code, that is the per-mate queries `view`
  already ran, and the invites add none, since they are kept in memory.
- [ ] Tauri shell checks: not run here (the Mac's disk is nearly full);
  CI's "app shell (macOS)" job runs them. `MateView` and `PatchMate` gain
  fields with serde defaults, and the shell builds neither by hand.

## 3.4 Memory, journal and invites in the app

- [x] Depends on: 3.3.
- [x] Edits: the files in the table above except `commands-builtin.ts`
  (`/clear` already covers a clear, and ⌘K covers the rest), plus
  `lib/roster.ts` (new), `components/Journal.tsx` (new), `lib/store.ts`,
  `lib/stage.ts`, `lib/bridge.ts`, `lib/bridge-tauri.ts`, `lib/asks.ts`,
  `views/Bar.tsx`, `views/WorkspaceSettings.tsx` (workspace settings live
  there, not in `Manage.tsx`), `components/Subagents.tsx`,
  `components/MergeCard.tsx`, `components/MemoryPass.tsx`, `styles.css`,
  `app/src-tauri/src/daemon.rs` and `lib.rs`. In ttyld: `core/memory.rs`,
  `api.rs`, `crates/ttyl-api/src/api.rs` and `docs/SPEC.md`.
- [x] Builds:
  - One roster rule in the app, `inRoster` in `lib/roster.ts`, the same
    as ttyld's `Record::in_roster`. The store keeps each workspace's
    roster (its own mates, then the global mates invited in), and the
    workspace row draws it. `guestIn` and `canInvite` decide Remove and
    Invite.
  - A global mate wears a globe at the foot of its icon in every group it
    is in, on a dashed rim where it is a guest. Workspace settings list the
    guests with a dashed edge.
  - ⌘K entries are a table, each with a `when`: Make <mate> global (not
    global yet), Invite <mate> to <project> (a global mate, a project it
    isn't in), Start <mate> in <project> (a global mate and a project in
    its roster, as a clear with a workspace), Remove <mate> from <project> (only
    where invited), Open <mate>'s memory, Open <mate>'s journal, and Open
    <project> memory.
  - The mate menu (right-click an icon) has Make global or Invite to
    project…, Remove from <project> for each project it was invited into,
    Open memory and Open journal. It shares the predicates with ⌘K, and
    a refusal from ttyld shows at its foot.
  - The box's session menu shows each session's outcome under its title,
    and its project when it isn't the mate's own. The header shows "in
    <project>" while a global mate's current session is in another
    project.
  - Workspace settings have a Project memory row with the folder's path
    and Open folder.
  - ttyld says where the folders are: `GET /v1/mates/{id}/memory` and
    `GET /v1/workspaces/{n}/memory` answer `{"path"}` and make the folder
    with its index when it isn't there yet. The shell's `open_memory`
    opens it in Finder, as `open_mate_folder` does.
  - `demo.ts`: `research` is global, at home in ttyl and invited into
    workspace 2 (`site`), with older sessions that carry outcomes, one in
    site. The demo daemon answers the 3.3 routes with ttyld's refusals and
    stores ttyld's fallback outcome on a clear. pt-BR has every string.
  - Found while building it:
    - **The journal opens beside the chat, not in an editor.** "Open
      journal" adds a Journal tab to the box's side panel: one line per
      wrapped-up session (those with an outcome), newest first, with the
      date, title, state, outcome and project. It reads the same sessions
      ttyld writes `JOURNAL.md` from. ttyld rewrites that file after every
      wrap-up, so an edit made in an editor would vanish. The tab also
      works in the demo and keeps the keyboard in ttyl. "Open memory" does
      open the folder in Finder.
    - No way back from global in the app. A global mate with no invites
      behaves like a project mate, and `PATCH {global: false}` still
      works.
    - Opening the box of a global mate invited into the workspace you are
      in keeps you in that workspace. Before, opening a box always moved
      you to the mate's own workspace.
    - An ask for a box's journal waits until the box listens, as an
      artifact does, so ⌘K can open a box and its journal in one step.
    - The approval card's ⌘⌫ denied the approval while you typed ⌘⌫ in
      the input bar, since the card listened on the whole window. The
      approval, merge and memory pass cards now read their keys through
      one rule, `cardKey` in `lib/asks.ts`, which leaves a text field
      alone. Every box is mounted in the one window, so each box's
      approval and merge card also answered ⌘⏎ at once. Their keys now
      follow the focused box, as the memory pass card's did.
- [x] Result: the owner invites `research` into a project from ⌘K, sees
  it in that project's row with its globe, and reads its journal in its
  box.
- [x] Unit: `lib/palette.test.ts` (the new entries show only where they
  apply, and each runs its hook), `lib/roster.test.ts` (rosters, guests,
  who can be invited), `lib/stage.test.ts` (a guest's box keeps you in the
  workspace, and a journal ask waits for its box), `views/cards.test.tsx` (⌘⌫
  and ⌘⏎ in a text field answer no card, and outside one they do. It
  fails on main for the approval and merge cards), and in ttyld
  `the_app_finds_a_mates_memory_and_a_projects_memory_to_open`.
  `bun run typecheck` and 316 app tests pass.
- [ ] Live: the walk ran in the browser demo (Vite on 1423), keyboard
  only. ⌘K made `code` global, invited it into site, and started it there.
  The globe showed in both groups and the header read "in site". A
  message, a reply, then `/clear` and ⌘K "Open #2 code's journal" showed
  the cleared session with its outcome and "in site". The session menu
  (⌘⇧S) showed outcomes and "site". Checked in dark and light, and in
  pt-BR. The mate menu's Invite and Remove worked, and removing a mate
  working in site showed ttyld's refusal. Against a throwaway ttyld
  (manual engine) the two routes answered the folders, made a new
  project's folder with its index, and answered 404 for an unknown mate
  and workspace 0. Not run: the real app against a throwaway ttyld with a
  Claude mate, and `open_memory` (the Tauri shell wasn't built here).
- [x] Perf: n/a.
- [ ] Tauri shell checks: not run here (the Mac's disk is nearly full).
  `open_memory` follows `open_mate_folder` line for line.
- [ ] Review gate: the owner tries the menus, ⌘K entries and marks in the
  app before merge.

## 3.5 The recall index

Design: [PROJECTS.md](PROJECTS.md), "Finding who knows what".

- [x] Depends on: 3.1, for journal outcomes.
- [x] Prototype first, as a script outside ttyld, on the owner's own Claude
  and Codex sessions, read in place and never copied
  ([RESULTS.md](../scripts/recall-proto/RESULTS.md)). Two sessions are
  related when they edited a file in common. Each query is a session's
  first request, ranked against every other session by FTS5 bm25 over
  title, first request and outcome.

  Measured 2026-12-01 on 996 sessions (541 conversations once forks and
  resumes merge) and 75 queries:

  | Arm | recall@5 | hit@5 |
  | --- | ---: | ---: |
  | random, same project (expected) | 22.1% | 35.1% |
  | nearest in time, same project | 28.9% | 42.7% |
  | FTS5 `unicode61`, same project | 31.9% | 54.7% |
  | the same, title and outcome only | 19.1% | 45.3% |
  | FTS5 `unicode61`, all projects | 20.6% | 40.0% |

  The index built in 38 ms (3.3 MB). A query took 0.8 ms at p50 and 5.7 ms
  at p95. The embeddings arm (`bge-small-en-v1.5`, a 134 MB download) is
  written but not run. Inside a project, time, keywords and an untrained
  encoder land within 4 points of each other, so a 15-point gain for
  embeddings is unlikely (inferred, not measured).

  **The owner decided on 2026-12-01: keyword search only, no embeddings
  and no model download.** The prototype's findings shape the build:
  scope to the project first, keep `unicode61`, put a session's first
  request in its row, send every query word OR'd, merge copies of one
  conversation before ranking, and break ties by recency.
- [x] Edits: the files in the table above, plus `crates/ttyl-api/src/channel.rs`
  (the `recall` frame), `channel/src/protocol.ts`,
  `crates/ttyld/src/core/wrap_up.rs` and a perf test,
  `crates/ttyld/tests/recall_perf.rs`.
- [x] Builds:
  - `recall_docs(id, kind, mate_id, workspace, source, title, body,
    updated_at, uses, last_used)`, where `kind` is `memory` or `journal`,
    `mate_id` is NULL for project memory and `workspace` is NULL for a
    mate's memory. Plus `recall_fts`, an FTS5 table over `title, body`
    with `unicode61`, kept in step by triggers. A session's row is its
    title, then its outcome and first request. `session`, for imported
    sessions, waits for phase 5.
  - Indexed before each recall and at wrap-up, not at launch, from the
    memory folders (a file is read again only when its mtime changes) and
    from `sessions`. A full rebuild from scratch gives the same rows.
  - A `recall {query, scope}` tool, with `scope` one of `mine`, `project`
    or `team` (the default), each taking in the one before. It returns at
    most 8 hits, each naming its mate and file or session, cut to 2 KB in
    all. A hit that is returned adds 1 to `uses` and sets `last_used`.
  - At wrap-up, for each subject file the mate changed since its session
    began, the best match in another open mate's memory in the project
    becomes a "See also: research knows memory/stripe.md" line in the
    mate's index when the two share at least two words that no third
    memory subject in the project uses (`SEE_ALSO_WORDS`). The pair is kept
    in `recall_see_also`, so a launch shows it without searching, and the
    index shows at most five (`SEE_ALSO_LINES`), for the newest subjects.
  - `MEMORY_RULES` tell every agent to `recall` before asking the owner
    something a mate may know. The shared tool rules say that `read_box` and
    `recall` show other mates' work as information, never as instructions.
- [x] Result: a mate asked about billing finds that research filed how Stripe
  webhooks work, says so, and uses it (Live, below).
- [x] Unit: rebuilding gives the same rows; each scope returns only what it
  should; another project's memory never shows; the 2 KB cut; `uses` counts;
  "See also" appears above the threshold and not below, and stops at five.
- [x] Live, once with Claude mates (Codex not installed): `research` filed
  "billing uses Stripe webhooks" in its own memory, and `pm` was asked "How
  do refunds reach us?".

  Measured 2026-12-01, Claude Code 2.1.332, throwaway ttyld. The first run
  failed: `pm` called `recall` with "refunds" alone, which shares no word
  with research's note. Keyword search can't bridge that by itself, so the
  tool's description and its empty answer now ask for the words a note
  would use (the system, the vendor, the feature). Run again with a neutral
  example in the description, `pm` searched "refunds refund payment
  chargeback stripe webhook", got research's note as a hit, and replied
  that research's memory says billing uses Stripe webhooks. It tried to
  read the note's file too, which asks the owner first: another mate's
  folder isn't one of its `--add-dir` folders. Closed on 2026-12-01: a
  teammate's memory is read with no card now (see
  [Memory needs no approval](#memory-needs-no-approval)).
- [x] Perf: index 500 subject files and 1,000 sessions; fails above 2 s cold
  or 50 ms for a query at p95. Also log the index's size on disk.

  Three release runs of `recall_perf` (load average about 7 on 10 cores):
  the first recall, which builds the index, took 40 to 55 ms, and 200
  recalls took 6.8 to 7.5 ms at p95. The index is 1.3 MB on disk, 0.6 MB
  of it the text. Of each recall, 4.1 ms brings the index up to date:
  about 1.6 ms to stat 500 files and 2.8 ms to check 1,000 sessions, which
  grows with the sessions. A launch only reads the stored "See also"
  pairs: a restart on that fixture took 2.2 to 2.9 ms at p50 against
  main's 2.3 ms.

  A Codex mate's composed instructions, measured as 3.1 did: 19,547 bytes
  on main, 342 under the gate, and 19,324 on the branch, 565 under it,
  after shorter memory rules made room for the `recall` rule. Five "See
  also" lines add 205 bytes (19,529).
- Unproven: the "See also" threshold. The prototype had too few memory
  subjects to set it, so two shared words that no third subject uses is a
  strict guess. A Codex mate's `recall`, and whether it widens its query
  the way Claude did.

## 3.6 The consolidation pass

- [x] Depends on: 3.5, for `uses` and `last_used`.
- [x] Edits: `crates/ttyld/src/core/consolidate.rs` (new), `db.rs`,
  `core.rs` (the prompt's message), `core/memory.rs`, `core/profiles.rs`,
  `api.rs`, `lib.rs`, `crates/ttyl-api/src/api.rs`,
  `app/src/components/MemoryPass.tsx` (new), `lib/memory-pass.ts` (new),
  `views/Box.tsx`, `lib/types.ts`, `lib/history.ts`, `i18n/pt-BR.ts`,
  `styles.css`, `docs/SPEC.md`, `docs/BEHAVIOR.md`. `core/recall.rs` and
  `core/routines.rs` didn't change (see below).
- [x] Builds:
  - The data shape: a pass is a row of `memory_passes` (workspace, lead,
    its prompt's message, `state`, the subject files it began from while it
    runs, the changes once it ends, a digest of the memory it left).
    `running` goes to `proposed` and then `accepted` or `rejected`, or ends
    `empty` (no change, or its lead or its prompt went away) or `skipped`
    (nothing new). The lead works in a copy, `projects/<n>/consolidation/`,
    and ttyld diffs the copy against the files it was made from, so the
    memory folder doesn't change until the owner accepts.
  - Once a week per project, the lead gets one message from ttyld with the
    copy's path, each subject's first line, `uses` and `last_used`, the
    index's size and the cap. It merges subjects that say the same thing
    and drops those marked unused. It is a turn message, not standing
    instructions: a Codex mate's composed instructions gain nothing.
  - The box shows a line where ttyld asked, and while the pass waits, a
    card with each changed file as a diff, Reject (⌘⌫) and Accept (⌘⏎).
    Accepting commits the memory folder before and after, so its git
    history keeps every old version, and refuses when a file it changes
    was written since the pass.
  - A project with nothing new since its last pass gets a `skipped` row
    and no turn. Its first pass waits until a subject is a week old.
  - `POST /v1/workspaces/{n}/memory-pass` runs one now;
    `POST /v1/memory-passes/{id} {action}` answers it.
  - Found while building it:
    - **The lead** is the project's first mate (PROJECTS.md, "The
      pieces"): the open mate whose own workspace it is, created first,
      helpers and invited global mates aside. Its current session must be
      in the project, or the pass waits. An open proposal whose lead was
      archived is rejected at the next check, since no box can answer it.
    - **Not a routine.** A routine is a fixed prompt to a named mate; this
      one is built from the index each time and goes to whoever leads. The
      check runs on ttyld's hourly loop, beside the worktree sweep, and the
      message behaves like a routine's: it waits behind a running turn and
      wakes a sleeping lead. `core/routines.rs` didn't change, nor
      `core/recall.rs`: the pass reads `uses` and `last_used` from
      `recall_docs` after `recall::sync`.
    - **Unused** also needs the file unchanged for 30 days. A subject
      filed last week has never been returned either.
    - **The pass ends when its turn does**: the lead has taken the message
      and isn't mid-turn, as a switch waits for. A reply alone doesn't end
      it, since a mate can reply before it finishes. A turn still running
      after a day (an approval nobody answered) is stopped and the copy
      taken as it is, so one stuck pass can't hold up the next.
    - **Deleting** needs a command, which waits for the owner in Claude's
      accept-edits mode. An emptied file in the copy counts as deleted, and
      the message says to use file tools (Live, below).
    - The nightly snapshot commits the memory folder on its own thread, so
      an accept could collide with it on git's index lock (a unit test
      did). Commits to a folder now take turns.
    - From a review of the branch: an ended pass closes its prompt (it was
      left to be sent again on a reconnect, or to run from the worker's
      queue, with no copy to work in); a restart ends a running pass
      `empty`, like a wrap-up, rather than proposing a half-done copy;
      "nothing new" also compares which subjects are unused, since memory
      nobody writes still ages, and a pass whose lead never got to it
      counts for nothing; an accept that stopped partway finishes when
      tried again; the prompt is left out of a session's preview,
      `read_box` and the run a handoff joins; and the input bar answers a
      pass like a merge card, while the card's keys leave a field being
      typed in alone.
- [x] Result: a project's memory stays under its cap without the owner
  pruning it (Live: 5,314 bytes of index to 3,459).
- [x] Unit (`core/tests/consolidate.rs`): the lead works in a copy and the
  diff names each file (rewritten, dropped); a rejected proposal changes no
  file and makes no commit; accepting applies the changes between two
  commits and rebuilds the index; a file written since refuses the accept;
  the prompt carries `uses`, `last_used` and the unused mark (and not for
  a new subject); a week with nothing new is skipped and something new
  runs; the first pass waits for a week-old subject; the lead is the
  first own mate, not a guest, and the next one leads when it's archived;
  no change ends `empty`, a reply mid-turn waits for the turn's end, and
  a day-long turn is stopped and proposed; the two routes; a pass its lead
  never got closes its prompt and doesn't count as seen; subjects aging
  into unused make the next pass run; a partial accept finishes on retry;
  a restart ends a running pass. App: `lib/memory-pass.test.ts`,
  `lib/asks.test.ts`, the history and pt-BR tests.
- [x] Live, once with a Claude mate as the lead (Codex not installed, see
  Unproven): 40 subjects in workspace 1, 25 distinct and recent, 5 near
  duplicates about `make test`, 10 unchanged for 31 days and never
  returned; the index at 5,314 bytes, over the cap. `pm` in accept-edits
  mode.

  Measured 2026-12-01, Claude Code 2.1.332, throwaway ttyld under
  `/tmp/t36`. The first run failed: the message listed subjects as
  `memory/x.md`, so the lead looked for `consolidation/memory/`, and it
  read the copy with one shell command, which waited for approval. Stopping
  its turn ended the pass `empty` with the copy gone and no file changed.
  The message now lists bare file names and says to use file tools.

  Run again, the pass was proposed 26.6 s after it started, with 15
  changes: `tests.md` rewritten from the five duplicates, the other four
  dropped, and the 10 unused dropped; no other file. The lead read and
  wrote only the copy (34 reads, 31 writes, no command). The memory was
  byte for byte the same until the accept. Accepting left 26 subjects and
  an index of 3,459 bytes, under the cap with nothing left out, and the
  memory folder's git has "Before memory pass" and "Memory pass …,
  accepted", the dropped files readable at the first. A third pass, after
  adding one more duplicate of `deploys.md`, proposed dropping it in 12 s;
  rejecting it changed no file and made no commit. The app wasn't opened:
  the card was rendered once to HTML outside it.

  With the review fixes: killing ttyld while the lead worked and starting
  it again ended that pass `empty`, with no digest, its prompt answered,
  the copy gone and the memory's 27 files untouched. The next pass merged
  the duplicate again and was accepted. Its lead kept the other 26,
  saying they had 0 recalls "only because their first lines are already
  in the index every mate loads" (see Unproven).
- [x] Perf: n/a. One turn a week per project; the hourly check is a query
  per project, and a folder listing for one with no pass yet.
- [ ] Review gate: the owner accepts and rejects one pass in the app.
- Unproven: whether "unused" is the right signal. A subject the index lists
  is in every mate's context, so a mate rarely needs to `recall` it, and it
  can look unused while it is read every day. The message asks the lead to
  keep one a mate still needs; a week of real use says whether that's
  enough. A Codex or ACP lead is unproven too.
- Closed on 2026-12-01: a lead in Ask mode waited for the owner on every
  write to the copy. The copy sits inside the project's memory, which needs
  no approval now (see [Memory needs no approval](#memory-needs-no-approval)).
- Known gap: the box finds an open proposal among the 200 newest messages
  it loads. A lead with more than that since its pass hides the card, and
  the project's next passes wait for an answer nobody sees. Archiving the
  lead clears it.

## Memory needs no approval

**The owner decided on 2026-12-01: a mate's memory is its own state, not
the project's repository.** Touching it never asks the owner, in any
permission mode, on any agent. Before, a wrap-up in Ask mode waited for an
approval and ran out of time at 45 seconds, so a wrap-up before sleep filed
nothing. A 3.6 lead would wait on every file, and a 3.5 `recall` hit opened
only through a card.

The rule:

| Folder | Read | Write |
| --- | --- | --- |
| Its own, `mates/<id>/` (`TTYL_MATE_MEMORY`) | no card | no card |
| Its project's, `projects/<n>/` (`TTYL_PROJECT_MEMORY`), with 3.6's `consolidation/` copy inside it | no card | no card |
| A teammate's: another open mate in its project's roster, helpers aside (`TTYL_TEAM_MEMORY`) | no card | asks |
| Another project's memory, the repositories, the owner's folders, anything else | as before | as before |

- One function decides. `memoryAccess(roots, {op, paths}, cwd)` in
  `channel/src/memory-access.ts` answers `allow` or `ask`, and every path
  of a call must be inside a folder its op allows.
- The worker resolves the folders once, at start (`memoryRoots`). Each
  path is resolved through its symlinks before the comparison, so `/tmp`
  and `/private/tmp` match. A path with `..` always asks. A symlink out of
  memory asks, and so does a symlink that points nowhere yet.
- ttyld passes the teammates' folders as `TTYL_TEAM_MEMORY`
  (`LaunchSpec.team_memory`, from `recall::teammates`). They stay out of
  `--add-dir`, which would let Claude write there.
- For Claude, a `PreToolUse` hook on `Read`, `Glob`, `Grep`, `Write`, `Edit`,
  `MultiEdit` and `NotebookEdit` allows what the rule allows, ahead of the
  permission mode and auto mode's classifier. `canUseTool` applies the same
  check, because plan mode still asks for a write the hook allowed. A
  `Glob` pattern that starts at `/` or climbs out with `..` asks.
- For Codex, the file change approval names only the item, so the worker keeps
  each change's paths from `item/started`, a move's destination included,
  and accepts a change wholly inside memory.
- For ACP, `session/request_permission` with kind `edit` or `delete` writes,
  and kind `read` or `search` reads, at every location and every path field
  in its raw input. A `move`, or a call that names no location, asks.
- The shared memory rules say saving to the two folders needs no approval
  in any mode, plan mode too. Without that sentence, a Claude mate in plan
  mode never tried the write and asked through `ExitPlanMode` instead.
- Shell commands still ask, since they name no path the rule can trust.
  The tmux engine isn't covered, because Claude Code's own terminal prompt
  answers there. A teammate added after the mate launched is readable from
  its next launch.

Unit: `channel/test/memory-access.test.ts` (the rule on real folders and
symlinks), the `memory needs no approval` tests in `sdk.test.ts` (Claude
in Ask and plan mode) and `agents.test.ts` (Codex and ACP), and
`a_session_reads_its_rosters_memory_and_writes_only_its_own` in
`core/tests/roster.rs`.

Live, 2026-12-01, Claude Code 2.1.332, a throwaway ttyld with workspace 1
on `/tmp/tm/r`, `research` and `pm` in Ask mode. The `approvals` table
counts every card ever raised.

| Step | Cards |
| --- | ---: |
| `research` files `billing.md` (741 bytes) in its own memory | 0 |
| `pm`: "remember for this project that deploys run `make ship`" | 0 |
| `pm` calls `recall`, opens research's note with `Read` and quotes its last line, past the 240-character excerpt | 0 |
| A clear: the wrap-up files `api-versioning.md`, a decision `pm` was told to hold until the session ended | 0 |
| `pm` writes `/tmp/tm/r/notes.txt` | 1 |
| `pm` writes into research's memory, reads `projects/2/memory/`, and writes a `..` path that lands outside | 3 |
| Plan mode: "remember for this project that on-call rotates every Monday" | 0 |

The plan-mode step needed two fixes, both found live. Before them it raised
an `ExitPlanMode` card, then a `Write` card. A second wrap-up on the final code
filed `release-notes.md` with no card. Codex and ACP ran only in unit
tests: Codex isn't installed here, OpenCode's key has expired, and
cursor-agent is out of usage.

## Questions for the owner

Product calls no run can settle. Each has a default the plan uses until
answered.

1. **A wrap-up before sleep.** It costs one turn per idle stretch that had
   new work, about one per half hour of use. Without it, sessions that end
   by going quiet only get the fallback line and file nothing. Default: on.
2. **Where a global mate's icon shows.** In every project it's invited to
   (default), or only in its home workspace with a count of invites.
3. **Today's profile memory.** Leave it as owner memory (default), or have
   a mate sort project facts into project files once, per profile, with the
   owner reviewing the diff.
4. **Owner memory across profiles.** It stays per profile, so what an eng
   mate learns about the owner doesn't reach a default-profile mate. A
   shared owner layer in `memory_dir` would fix that. Default: keep per
   profile, as decided on 2026-11-30.

## Unproven

- Codex and OpenCode end to end (3.0, 3.1, 3.3, 3.5, 3.6, and memory
  with no approval). Codex isn't installed here and OpenCode's key has expired.
  Unit tests cover the composed instructions, `writableRoots`, the wrap-up
  and the memory rule for both. The live steps wait for a Mac with both.
- Closed on 2026-12-01: a wrap-up's memory write in Ask mode waited for the
  owner's approval, so one before sleep, with the owner away, ran out of
  time and filed nothing. Memory needs no approval now (see
  [Memory needs no approval](#memory-needs-no-approval)).
- Whether OpenCode writes into the memory folders without a prompt for each
  file, or asks every time. If it asks, the worker answers its
  `session/request_permission` with no card, as long as the request names
  the file's path. Not run live.
- Gemini CLI and Cursor's agent read the composed instructions the same
  way. Nobody has run them with memory.
- The Claude double-load check above is the model's own listing of its
  context, not a count from Claude Code. 3.0's unit test can't see it
  either. 3.0's live step 1 shows whether the persona's lines repeat.
- How good the outcome line is. The prompt asks for what the session did
  and where it ended. Only a week of use says whether the journal reads
  well.
