# Pickup

**You own the resume point. Read the trail, don't redo it.**

1. Read the feed digest first — it's the first source of context, before any mate's box. On a crew with stage queues, start from the task you claimed: its brief, then the event log since your cursor (what `next` and your claim return), then `feed` for anything held back since. Otherwise find the trail: the feed digest and `feed`, then the branch and its PR. `read_box` only for an item's details, and `recall` for a named mate's sessions and memory, only when that mate's memory matters beyond the log. Read the last messages first, then scan back for decisions. A long trail goes to a subagent that returns a short timeline.
2. Rebuild state: branch, worktree, what landed (`git log`, `git diff` against `origin/main`), open todos, decisions made. The trail is authoritative. Don't re-derive it.
   On a crew with stage queues, `crew` also lists the run's claims and tasks: who holds which stage, what waits on what (`needs`), what is blocked. A claim whose holder is gone expires and its work goes back to the queue, so check before you redo a stage someone still holds.
3. Name the resume point: done versus pending.
4. Route the rest to the matching playbook.
5. If the work is yours to take from a stage queue, `next` claims it; don't hand-edit the queue or start a stage another claim holds. If a tool says your claim is lost, stop and say so.
6. Verify inherited claims on the real artifact before building on them. A prior "tests pass" is not proof at this head.

**Reply:** where it stopped, what you inherited, the resume point, what you do next.
