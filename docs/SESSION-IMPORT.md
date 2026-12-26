# Session import and pickup

## From candidates to backlog

Open **Import projects…** from the command palette. ttyl groups sessions by
their starting folder, folding linked Git worktrees into their main checkout.
The scan reads local transcript files or asks installed ACP agents for
`session/list`. Selecting a candidate imports its sessions from the last
30 days into the project's backlog. Backlog sessions have no mate yet.

For file-based agents, ttyl reads the transcript. For ACP agents, ttyl calls
`session/load` in the session's original folder and keeps the owner and agent
text it receives. The ACP import helper sends no prompts. If a load fails,
the backlog entry stays available with its history marked **pending**.

## Reimporting

- **New.** A session ttyl hasn't seen gets a backlog entry.
- **Refreshed.** A changed session still in the backlog gets updated when its
  history can be read. A successful retry also fills in pending history even
  when the source timestamp hasn't changed.
- **Unchanged.** ttyl leaves an unchanged entry alone. If a load fails again,
  ttyl keeps the existing entry and retries on a later import.
- **Taken.** A session a mate has already picked up is left alone. The ACP
  path skips loading it and counts that skip as unchanged.

## From backlog to pickup

Use **Pick up from the backlog…** from the command palette or ask the router to
assign a backlog session. ttyl can resume the original conversation when the
mate uses the same agent, launches in the original folder, can access the
conversation, and the source has been quiet for at least ten minutes. For
ACP sessions, ttyl checks the source agent's listing for the last update.

Otherwise, the mate gets a brief and a replay of the saved text. A pending
entry has no transcript text for the replay. The ACP results below describe
history recovery during import. Native resume at pickup has its own checks.

## Measured ACP capabilities

Measured on the owner's Mac on 2026-12-26. Unmeasured agents were not
installed on that Mac. ttyl never launches the file-based agents for import.

| Agent | `session/list` | `session/load` |
| --- | --- | --- |
| Antigravity | Succeeded | Succeeded |
| Cursor | Succeeded | Succeeded |
| OpenCode | Succeeded | Failed with `Internal error: Internal service failure` |
| GitHub Copilot | Unmeasured | Unmeasured |
| Goose | Unmeasured | Unmeasured |
| Qwen Code | Unmeasured | Unmeasured |
| Kimi Code | Unmeasured | Unmeasured |
| Claude Code | Reads local transcript files | Reads local transcript files |
| Codex | Reads local transcript files | Reads local transcript files |
| Gemini CLI | Reads local transcript files | Reads local transcript files |
