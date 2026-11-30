# Importing projects from other agents: how T3 Code does it

Research notes, 2026-11-30, read from T3 Code at `df2cbe3961` (`/Volumes/WD_2TB/reverse/t3code`). How ttyl uses this is in [PROJECTS.md](PROJECTS.md).

## Summary

T3 Code finds projects in two different ways:

1. **It reads the agents' own session files.** This works for Claude Code, Codex and Pi. A scanner lists each agent's transcripts on disk, reads the working directory (`cwd`) each session ran in, maps that folder to its git checkout, and merges the results into one list of candidate projects. Importing a project then copies its last 30 days of sessions in as threads. Each thread is tied to the original session id, so the next message resumes the real session.
2. **It asks ACP agents.** There's no file scanning for ACP agents. If an agent advertises `session/list` in `initialize`, T3 calls `session/list {cwd: <project root>}` and shows the sessions. Importing one creates a thread bound to that session id, opens it with `session/load` or `session/resume`, and copies the replayed history into the thread.

The first way is what onboarding uses ("Import projects and their threads"). The second only exists as a per-project list on the ACP agent's settings page.

Main files:

| What | Where (in t3code) |
| --- | --- |
| Scan and thread reading | `apps/server/src/project/AgentSessionScanner.ts` |
| Import into threads | `apps/server/src/project/AgentSessionImporter.ts` |
| Wire types | `packages/contracts/src/agentSessions.ts` (`agentSessions.scan`, `agentSessions.import`) |
| ACP list and import | `apps/server/src/provider/AcpRegistrySessions.ts`, `ws.ts` (`listAcpRegistrySessions`), `packages/provider-acp-registry/src/server/probe.ts` |
| Onboarding UI | `apps/web/src/components/onboarding/WelcomePage.tsx`, `apps/web/src/onboarding/projectImport.logic.ts` |
| ACP sessions UI | `apps/web/src/components/settings/AcpSessionManagementSection.tsx` |

## 1. Where each agent keeps its sessions

The scanner runs once for each enabled provider instance. An instance can point at another home, through settings or `CLAUDE_CONFIG_DIR` / `CODEX_HOME`. Homes are deduped by inode. Each source can list up to 5,000 transcripts, and that budget is split between its homes; budget a small home doesn't use goes to the homes that ran out.

| Agent | Files | Where the cwd comes from | Title | Excluded |
| --- | --- | --- | --- | --- |
| Claude Code | `~/.claude/projects/<slug>/<sessionId>.jsonl`, project folders read newest first by mtime | The `cwd` field on records. The folder slug is lossy, so T3 never decodes it. | The latest `customTitle` (a rename), else `aiTitle`, else the first user line, up to 100 characters | `isSidechain`, `isMeta` and `isCompactSummary` records; command blocks, shell output and `<wake>` envelopes; session ids that aren't UUIDs (they can't be resumed); model `<synthetic>` |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`, or `.jsonl.zst` for older compressed ones; newest first | `payload.cwd` on `session_meta`. A chat started in a scratch folder takes its project root from `~/.codex/state_5.sqlite` (`threads` joined to `project_roots`), because the Codex app files a chat under a project without changing the rollout's cwd. | The newest `thread_name` in `session_index.jsonl` (the last 1 MB is read), else the first request, skipping Codex's `<environment_context>`, AGENTS.md and similar preamble | Subagent rollouts (`session_meta.payload.source.subagent`). Rewound rollouts are stitched back onto the prefix they inherit (`history_base.thread_id` and `end_byte_offset`). |
| Pi | `~/.pi/agent/sessions/<dir>/*.jsonl`, or a flat `PI_CODING_AGENT_SESSION_DIR` | The `cwd` on the `type: "session"` record | First user line | Abandoned branches. Pi stores a tree, and only the active branch is kept (from the last entry back to the root). |

Reading cwds is cheap and bounded. T3 streams each file from the top with a JSON selector that keeps only the `cwd` fields, so a record carrying a big image is never held in memory. Claude writes `cwd` before `message`, so a read stops as soon as it finds one. Each source has its own limits: 64 MB of metadata reads, 1 MB of cwd fields per file, and 100,000 records. Transcripts that were already imported and haven't changed reuse their stored cwd and cost nothing. If any budget runs out, the result carries `truncated: true` and the UI says the list may be incomplete.

## 2. From a cwd to a project

Every cwd goes through `resolveDirectoryProjects`:

- **Exclusions.** These are never offered as projects: the home folder, `/tmp`, `/private/tmp`, the OS temp folder, anything under `~/Downloads` or `~/Documents/Codex`, and T3's own data and worktree folders, including any path with `/.t3/worktrees/`. The check runs again after resolving symlinks, so a link can't sneak a worktree in.
- **Git identity is read from files, not `git`.**
  - When `.git` is a folder, the directory is a repository.
  - When `.git` is a file, it's a gitfile pointer. A pointer into `…/worktrees/<name>` marks a linked worktree. The scanner reads that folder's `commondir` to find the main repository, then `config` to get `origin`, which gives `remoteKey` and `owner/repo`.
  - A linked worktree counts toward its main checkout, unless the repository is bare. A bare repository has no main checkout, so each of its worktrees stands alone.
- **Project key.** A project is identified by `inode:<dev>:<ino>`, with the real path as a fallback. Two symlinked paths to the same folder therefore merge into one project.
- **Merging.** Candidates from all sources merge by key. Each project gets its list of sources, its total thread count, and its latest activity.
- **Already imported.** A candidate whose path or inode matches an existing project is flagged `alreadyImported`. It's still listed, with that project's id.
- **Order.** Newest activity first.

One detail worth copying: git files are read by running `cat --` with a 2-second timeout, 16 at a time, instead of through the libuv thread pool. A path that times out is skipped for 5 minutes. This keeps a FIFO or a macOS privacy prompt from blocking every file read the server makes.

What a candidate looks like on the wire:

```ts
{ path, title /* basename */, projectId?, sources: ("claudeAgent"|"codex"|"pi")[],
  threadCount, lastActiveAt, alreadyImported, git: { remoteKey, repository } | null }
```

## 3. Importing a project's threads

`agentSessions.import {projectId, expectedWorkspaceRoot}` runs after the client has created the project. If the project's root changed since the scan, the import is refused.

- **Which sessions.** Transcripts belonging to that root (its linked worktrees included) whose mtime falls in the last 30 days, newest first. There are four limits:
  - at most 100 transcripts
  - at most 200 messages per thread: the first user message plus the most recent ones, with a "history truncated" marker for the rest
  - 32 MB of history held in memory
  - 4 GB read in total
- **What a thread holds.**
  - It's stopped and marked settled, with the agent's model (or the default) and the session's title.
  - A session that ran in a linked worktree keeps that `worktreePath` and the branch read from the worktree's `HEAD`.
  - Messages are written as run-less history (`historyOrigin: "v1_import"`).
- **Resume binding.** The thread id is `import:<instanceId>:<sessionId>`, so importing twice can't create duplicates. The runtime row stores how to resume the native session:
  - Claude: `{resume: sessionId}`
  - Codex: the thread id
  - Pi: the session file path
  - The cwd is stored too: the worktree or root the session ran in.

  The thread's first new message therefore continues the real session.
- **Dedup and re-sync.** Each imported transcript is recorded by file identity: path, size, mtime, dev, inode and birthtime.
  - A file that hasn't changed counts as `AlreadyImported`.
  - A file that changed refreshes the thread's messages, as long as the thread has had no runs of its own.
  - Once the owner has used the thread, it's left alone.
- **Permissions.** Imported threads start in full access, or in the project's default mode when a managed policy caps the mode.

## 4. The ACP path

- **Capabilities.** When T3 probes an ACP agent (it runs `initialize`), it records `nativeSessions {canList, canLoad, canResume, canDelete}`:
  - `canList`: `sessionCapabilities.list`
  - `canLoad`: `loadSession`
  - `canResume`: `sessionCapabilities.resume`
  - `canDelete`: `sessionCapabilities.delete`

  Listing never installs or starts an agent that hasn't been probed yet.
- **Listing.** T3 starts a short-lived management connection to the agent and sends `initialize`, then `session/list {cwd: project.workspaceRoot, cursor?}`.
  - It keeps up to 256 sessions per page, each with `sessionId`, `cwd`, `title`, `updatedAt` and `additionalDirectories`.
  - The UI pages through the rest with `nextCursor`.
  - Each session is marked with the thread it was imported into, if any.
- **Import.** The thread id is derived from (driver, instance, sessionId).
  - T3 launches a thread carrying `importedNativeThread {nativeId: sessionId}`.
  - It opens the session, which replays the history through `session/update`, with a 2-minute timeout.
  - It reads the adapter's snapshot and commits the user, assistant and reasoning messages as history.
  - If that history copy fails, the thread stays "history pending", and pressing Import again repairs it.
- **Global discovery.** T3 never lists ACP sessions without a project. In ACP v1, `cwd` is only an optional filter on `session/list`, so calling it with no `cwd` would return sessions from every folder, which could be grouped into projects exactly like the file scan. The cost is starting each installed agent once.

## 5. The UI

- **Onboarding.**
  - The scan runs once the owner enables a provider that can be imported.
  - The checklist preselects projects that are new and were active in the last 30 days; older ones are listed unticked.
  - The button reads "Import N projects and start". It creates the projects, imports each one's threads, then lands in the project with the most recent imported history.
  - Choices persist per environment, so a retry resumes the import instead of creating the projects again.
- **ACP settings.** Pick a project, list its sessions, then press Import (or Delete) on a row.

## 6. What this means for ttyl

ttyl doesn't copy this one to one. Importing every session as a thread would
mean a mate per session. Instead, imported sessions go into a project's
backlog, and persistent mates take them on. The design, the decisions and what
was measured on the owner's Mac live in [PROJECTS.md](PROJECTS.md), under
"Importing from other agents".

Two of T3's choices carry over as they are:
- the git-identity grouping and its exclusions (section 2)
- binding each imported session to its native id, so continuing it resumes the
  real session (section 3)

Two things go further than T3:
- **ACP agents.** ACP makes `cwd` an optional filter on `session/list`, so ttyl
  lists each agent's sessions globally instead of per project.
- **Gemini CLI.** It can't list its sessions, so ttyl reads its files.
