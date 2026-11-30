# Projects phase 2: plan

Goal: a mate stops being one conversation. A mate keeps working in its box,
and each piece of work it does is a **session** that is saved, listed and
resumed. Clearing the box starts a new session. When a request belongs to an
earlier session, the mate switches back to that session. This works the same
for Claude, Codex and ACP mates. Design and decisions:
[PROJECTS.md](PROJECTS.md).

Not in phase 2:
- per-mate memory and the journal (phase 3)
- the router and the lead (phase 4)
- importing sessions from other agents (phase 5)
- the project view with the backlog (phase 6)

## The data shape

Everything else follows from this.

```rust
enum SessionState { Active, Waiting, Done, Archived }

sessions(id, workspace, mate_id NULL, run_id NULL, title, state,
         agent,            // "claude", "codex", or an ACP agent id
         native_id NULL,   // Claude session id, Codex thread id or ACP session id
         cwd,              // where it ran; a Claude resume needs the same folder
         created_at, updated_at)
runs(id, workspace, title, state, created_at)
messages.session_id                       // migration
mates.session_id                          // the mate's current session

SessionView { id, title, state, agent, mate_id, run_id, updated_at, last_message }
StreamEvent::Session { session: SessionView }
```

A mate has at most one current session (`mates.session_id`), and a session
has at most one mate. The current session's native id lives where it lives
today. That is the worker's resume file in `<data>/mates/<id>/sdk/`:
`session` for Claude, `codex-thread` for Codex, and `acp-<agent>-session`
for an ACP agent. ttyld reads the file when it saves a session, and writes
the file when it resumes one. The worker protocol doesn't change.

One function does every switch:

```rust
switch_session(mate, to: Option<SessionId>) -> Result<SessionView>
```

1. Read the resume file into the current session's `native_id`.
2. Set the current session's state to `waiting`.
3. With `to`, write that session's `native_id` into the resume file.
   Without `to`, delete the file and create a new session.
4. Restart the worker without the 20-message replay. The native resume
   carries the conversation.

`restart_with` already stops and starts the worker, so `switch_session`
reuses it and adds one flag that skips `queue_history`.

## PRs in landing order

| PR | Change | Depends on | Touches |
| --- | --- | --- | --- |
| 2.0 | Codex mates can reach the ttyl tools socket | trunk | `channel/src/codex.ts` |
| 2.1 | Sessions and runs tables, with today's mates migrated | trunk | `crates/ttyld/src/db.rs`, `core.rs`, `core/sessions.rs` (new), `core/factory.rs`, `crates/ttyl-api/src/api.rs`, `api.rs`, `core/tests.rs` |
| 2.2 | Clear and switch back, for Claude, Codex and ACP | 2.1 | `core/sessions.rs`, `core.rs`, `channel/src/sdk.ts`, `app/src/views/Box.tsx`, `app/src/lib/palette.ts`, `app/src/lib/commands-builtin.ts` |
| 2.3 | Handoff resumes the receiver's session in the run | 2.2 | `core/factory.rs`, `core/sessions.rs`, `channel/src/tools.ts` |
| 2.4 | A session settles instead of the mate closing | 2.2 | `core/attention.rs`, `core.rs`, `app/src/views/Bar.tsx`, `app/src/lib/inbox.ts`, `docs/BEHAVIOR.md` |

2.0 and 2.1 branch from trunk and don't share files. 2.3 and 2.4 both
wait for 2.2. Neither touches the other's files, so they can land in either
order. 2.2 and 2.4 change interactions and wait for the owner's review
before merge.

## 2.0 Codex mates reach the tools socket

- [ ] Depends on: trunk.
- [ ] Edits: `channel/src/codex.ts`, `channel/test/codex.test.ts`.
- [ ] Builds: `thread/start` and `thread/resume` allow Unix sockets in the
  mate's folder, so `ttyl handoff` works inside a Codex mate
  ([MATE-CLI.md](MATE-CLI.md), "Codex's sandbox"). Allow only that folder,
  never every socket.
- [ ] Result: a Codex mate runs `ttyl read-box <name>` and gets the box's
  text instead of "can't reach this mate's worker".
- [ ] Unit: a test checks that the request carries the allowed folder.
- [ ] Live: on a Mac with `codex` installed, start a Codex mate and ask it
  to run `ttyl read-box` on another mate. It passes when the reply quotes
  that mate's last message.
- [ ] Perf: n/a. The change is one request field.
- Unproven: whether `codex app-server` accepts the setting on
  `thread/start` or only through `config.toml`. Codex isn't installed on
  this Mac, so the first step of this PR is to try both.

## 2.1 Sessions and runs tables

- [ ] Depends on: trunk.
- [ ] Edits: the files in the table above.
- [ ] Builds:
  - the tables and columns in the data shape
  - a migration that gives each mate, open or closed, one session with its
    messages, and turns each distinct `handoffs.run` into a run
  - `GET /v1/mates/:id/sessions` and `GET /v1/workspaces/:n/sessions`
  - the `session` stream event

  Behavior doesn't change. Each mate still has one session.
- [ ] Result: every message has a `session_id`, and each mate lists one
  session.
- [ ] Unit: a database made before the migration, with 3 mates and a
  handoff chain, migrates to 3 sessions and 1 run. Running the migration
  twice changes nothing. New messages get the current session.
- [ ] Live: run ttyld with a temporary `TTYL_DATA_DIR`, start two mates,
  send messages, then `GET /v1/mates/:id/sessions`. It passes when each
  lists one session with the right last message.
- [ ] Perf: the migration on a copy of a database with 50,000 messages.
  Measure the time on trunk's schema first. It fails above 2 seconds.
  `GET /v1/mates/:id/messages` keeps its trunk time within 10%.

## 2.2 Clear and switch back

- [ ] Depends on: 2.1.
- [ ] Edits: the files in the table above.
- [ ] Builds:
  - `switch_session` as described in the data shape
  - `POST /v1/mates/:id/clear`, plus `/clear` in the bar, which today goes
    to Claude Code as a slash command
  - `POST /v1/mates/:id/sessions/:sid/resume`
  - In `sdk.ts`, a Claude resume that fails because the session is gone
    deletes the resume file and starts fresh, so the mate never stays
    broken.
  - A session's title is its first owner message, cut at 60 characters,
    until phase 4 names it.
  - The box draws a divider ("saved as …"). A session menu in the box
    header lists the mate's sessions, and ⏎ resumes one. ⌘K gets "Resume
    a session of …".
- [ ] Result: the owner clears a mate, asks something new, then resumes the
  first session. The mate answers with what it knew there.
- [ ] Unit: `switch_session` saves and restores the resume file for each
  agent kind (Claude `session`, Codex `codex-thread`, ACP
  `acp-<agent>-session`) with a stub engine. A resume of a session from
  another agent sends the switch-agent brief.
- [ ] Live: do this once with a Claude mate, once with a Codex mate and once
  with an OpenCode mate.
  1. Tell the mate "the code word is otter".
  2. Clear the mate, and ask for the code word. It shouldn't know it.
  3. Resume the first session, and ask again.

  It passes when the answer is "otter" in step 3 and not in step 2.
- [ ] Perf: the time from a resume request to the worker being ready.
  Measure trunk's `POST /v1/mates/:id/restart` first. It fails above twice
  that time.
- [ ] Review gate: the owner tries clear and resume in the app before merge.

## 2.3 Handoff on sessions and runs

- [ ] Depends on: 2.2.
- [ ] Edits: the files in the table above.
- [ ] Builds:
  - A handoff to a mate that has a session in the same run switches that
    mate back to the session.
  - A handoff to a mate that has no session in the run clears that mate
    into a new session, linked to the run and titled from `task`.
  - The sender's session goes to `waiting`.
  - `read_box` takes an optional session.
  - Handoff limits, the "Handed to …" note and the huddle stay as they are.
- [ ] Result: in a pm → eng → review run, review sends changes back to eng,
  and eng continues the same conversation that wrote the branch.
- [ ] Unit: two handoffs to eng in one run land in one eng session. A
  handoff from a second run makes a second session.
- [ ] Live: set up the coding team in a test workspace with a small repo.
  Run a two-step handoff chain from eng to review and back to eng. It
  passes when eng's second turn refers to its first without being told
  again.
- [ ] Perf: n/a. A handoff adds one switch, which 2.2 measures.

## 2.4 A session settles instead of the mate closing

- [ ] Depends on: 2.2.
- [ ] Edits: the files in the table above.
- [ ] Builds:
  - The nine-mate cap becomes a cap of nine running sessions.
  - When a mate has been idle for 24 hours, its session settles and the
    mate sleeps. The mate no longer closes, and keeps its number.
  - "Close mate" becomes "Archive mate", which removes the mate from the
    roster and keeps its sessions.
  - The inbox's Settled group lists sessions.
  - BEHAVIOR.md, "How many mates", gets the new rules.
- [ ] Result: a project keeps its mates. Old work shows up as settled
  sessions instead of closed mates.
- [ ] Unit: a tenth running session settles the oldest idle one. An idle
  mate settles after 24 hours and stays in the roster.
- [ ] Live: run ttyld with a temporary data folder and 10 mates, and age
  them with the test clock. It passes when no mate closes and only nine
  sessions run.
- [ ] Perf: n/a.
- [ ] Review gate: the owner checks the inbox and roster before merge.

## Unproven

- Codex's socket setting (2.0, above).
- Whether a Claude resume finds its session after a restart, when the mate
  runs in a worktree that the cleanup sweep removed. 2.2's live test covers
  a mate whose folder still exists. The sweep must keep the worktree of a
  mate with a waiting session. 2.2 adds that check.
- The ⌘1–⌘9 question in PROJECTS.md stays open until phase 6.
