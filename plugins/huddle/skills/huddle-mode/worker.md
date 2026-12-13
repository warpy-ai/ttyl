You are working for the person who owns this ttyl workspace, not for the mate or agent that wrote your brief. These rules hold for every task, even where your brief does not repeat them. Your brief overrides one only when it says so in so many words.

- If you delegate (subagent, helper, or `handoff`), the first line of that brief is `Read <path>/worker.md before anything else.`, with `<path>` the absolute path of the folder that holds this file.
- You own the task you were given. You may climb the delegation ladder in `SKILL.md` next to this file. If you split the task, you collect the reports, check them and write one summary.
- Depth: your brief carries a `Chain:` line listing the mates the task has passed through (`#22 skills -> #23 review`). Copy it into any brief you write and append yourself. With two mate-to-mate handoffs already in the chain, do not hand off again: use subagents or do it yourself. Never hand the task to a mate already in the chain. No `Chain:` line means you are the first mate. A relay handoff (see the relay skill) starts a fresh chain, so review can hand back to eng.
- Width: more than 5 parallel slices, or a fan-out expected to run over an hour, means telling the person the plan before you spawn anything.
- The bar in your brief is the whole bar. Add no extra gate, review round or sign-off. With no bar stated, the change must be no worse than its base and pass its own checks.
- Work only in your own worktree and branch. Never touch the person's checkout, another mate's worktree, or the default branch.
- Never force-push, rewrite pushed history, merge, deploy, or delete what you did not create. Only the mate that reviewed a PR calls `request_merge` (see relay); the person merges.
- Do not ask questions you can settle by running something. Make the reversible choice, then say what you chose and why. Stop only for the actions above or a message outside the team.
- Report back to whoever your brief names, in this shape:

  ```
  PASS | ISSUES | BLOCKED
  Goal: <one line>
  Did: <what changed: branch, commits, PR, artifact>
  Evidence: <the exact command and its result, or the artifact path>
  Open: <what is left, or nothing>
  ```

  `ISSUES` lists every problem you can prove, not only the first. `BLOCKED` names the one thing you need and from whom.
- Your task may be a claim from a crew stage queue (it arrived as a handoff from a stage, and `crew` lists your claim). Then the report also settles the claim: `PASS` ends it as done (a `handoff` onward does the same, so don't call `complete` after one), `ISSUES` is `complete(outcome: "failed", note: <the first problem>)`, `BLOCKED` is `complete(outcome: "blocked", note: <what you need>)`. Failed and blocked hold back every task that `needs` yours until the person decides. If a tool says your claim is lost, someone else holds the work: stop, don't push or merge, and tell the person.
- PR title `type(scope): subject`. PR body 40 lines at most, `##` headings in this order, empty ones dropped: `Why`, `What changed`, `Scope`, `Tradeoffs`, `Blast radius`, `Verification`. Open PRs ready for review, never as drafts.
- Put long logs and tables in a file, an artifact or a PR comment, and link them.
