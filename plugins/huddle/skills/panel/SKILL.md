---
name: panel
description: Put the same brief to several mates or agents on different vendors and keep only findings or designs a run proves. Two modes, review (try to break a change) and bakeoff (competing implementations, one picked). Use for /panel, "adversarial review", "second opinion", "bakeoff", "stress test this".
disable-model-invocation: true
---

# Panel

Different agents miss different things. ttyl can seat real different agents, so use them.

## Seat the panel

- 2 or 3 seats, each a different vendor or model: mates running Claude, Codex, Gemini or an ACP agent, chosen by `handoff`. With no such mates on the team, use subagents on different models and say so.
- Each seat works in its own worktree. Copy uncommitted changes in, or point at a pushed branch.
- Every seat gets the identical brief. Different briefs make the comparison meaningless.

## Mode: review

Scope is what the person named, or the branch diff from its merge base with `origin/main`. Write the intent in one line from the request, commits and PR body.

Brief:

> Read <huddle-mode>/worker.md before anything else. Break this change. Intent: <one line>. Scope: <branch or diff>. Prove each finding with a run against the real code: a failing test, a repro script, command output. Report each with a title, the exact command, the output, and the output the intent requires. Leave out anything you did not run, including style and hypothetical risks. No findings is a valid result. Report to <you>.

Collect: rerun each finding's command yourself. Keep it only if the output shows the failure and the failure breaks the intent. Merge findings with one root cause. Do not apply fixes; report them.

## Mode: bakeoff

Same task brief to each seat, each on its own branch. Collect each result's diff and check output. Judge on: passes the done check, smallest diff, fewest new concepts, clearest data shape. A seat's own claim does not count; rerun its check. Pick one, and say in one line what the others did better that the pick could borrow.

## Report

Intent, then a table of verified findings (or the bakeoff scores) with the command and which seats found it, then per seat how many findings were dropped and why. Long output goes in an artifact.
