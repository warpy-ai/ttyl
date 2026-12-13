---
name: fanout
description: Split a task into independent slices and run them in parallel across subagents, helpers and other ttyl mates, then collect and verify one result. Use for /huddle:fanout, "split this", "do these in parallel", or any task with slices that touch disjoint files.
---

# Fanout

You split it, so you own the result. Workers report to you; you check and summarise.

## 1. Frame

- Write the done check: what must be true, and the command or artifact that proves it.
- List the slices. A slice is independent when it writes files no other slice writes. Anything two slices would both write is a blocking step: do it first, yourself or with one owner, before fanning out.
- Pick the shape: **partition** (each slice a different piece) or **race** (the same brief to N workers; say up front whether the first pass wins or you rank all).

## 2. Pick an owner per slice

Use the delegation ladder in `../huddle-mode/SKILL.md`:

| Slice needs | Owner |
| --- | --- |
| A bounded read or edit only you need | subagent |
| A longer run the person may want to watch | helper (`start_helper`, at most 4) |
| Another role, its memory, its worktree, or another vendor's agent | mate (`handoff`) |

More than 5 slices, or a run expected over an hour: post the plan as an artifact and tell the person before spawning.

## 3. Write the briefs

Every brief stands alone. The worker knows only what you write.

```
Read <absolute path to huddle-mode>/worker.md before anything else.
Goal: <the whole task, one line, so the slice makes sense>
Slice: <exactly what this worker does>
Where: <repo, branch to create from origin/main or the branch to use, worktree, paths>
Shape: <the data shape or interface this slice must match>
Not yours: <files and branches other slices own; do not touch>
Done when: <the check, with the exact command>
Report to: <your mate name, or "return it" for a subagent>, in worker.md's report shape
Chain: <the chain you received, plus you; e.g. #22 skills -> #23 review>
```

Add the repo facts the slice needs from **checks** (AppleDouble cleanup, throwaway ttyld env, Tauri shell steps). Never inline long context; give paths.

### On a crew with stage queues

When the `crew` tool shows stages with queues, slices for another role are tasks, not mate-to-mate handoffs:

- One `handoff(to: <stage>)` per slice. Each answers with a task id; the slice waits in the stage's queue until a free mate of that role pulls it (a claim, held while the mate works).
- The merge step is one more `handoff`, to the stage that merges, with `needs: [<slice task ids>]`. It waits out of the queue and becomes ready only when every slice completed.
- A slice that ends `failed` or `blocked` blocks the merge step (kind `needs_failed`). The person decides: retry the slice, continue without it, or cancel the run. Report it to them; don't route around it.
- Slices share the run, so put each slice's `Not yours:` list in its `task` text, the same as for a helper.

## 4. Launch together

- Subagents: all in one message, so they run at once.
- Helpers: one `start_helper` per slice.
- Mates: one `handoff` per mate (a stage with a queue: see above), only if the chain has fewer than two mate-to-mate handoffs and the mate is not already in it. Handing off finishes your part of that slice, so the brief must say to report back to you.
- Then `set_status` working with a short note, and wait. Do not poll. Reports arrive as messages.

## 5. Collect

- A report without evidence in the shape asked for: send it back once with what is missing. A second miss is a gap, and a gap is not a pass.
- Read each diff yourself. Rerun the done check on the combined result, not only per slice.
- A worker dropped out: finish with the rest and name the gap.

## 6. Report

One summary to whoever gave you the task: a table of slice, owner, verdict, evidence link; then the combined check result; then gaps. Long tables go in an artifact.
