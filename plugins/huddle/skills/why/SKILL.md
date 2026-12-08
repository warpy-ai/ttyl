---
name: why
description: Explain why code is shaped the way it is, from commits, PRs, mate memory and past sessions rather than guessing from the code. Use for "why does X work this way", "why did we pick Y", regressions and postmortems.
---

# Why

Answer from the record, not the code.

1. `recall` the subject. Project memory and other mates' sessions often hold the decision.
2. `git log -S '<symbol>'` and `git log -L` on the lines in question. Read the commits that introduced the target and each later change.
3. `gh pr view <n> --comments` for each PR those commits came from. Read the discussion, not only the description.
4. Cite what the authors wrote (commit, PR, memory file). Mark your own inferences as inferences. Say what the record does not answer.
5. If you learn a decision that was not written down anywhere, save it to project memory.
