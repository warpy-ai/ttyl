---
name: open-pr
description: Open a pull request the ttyl way, one PR per area off main, never stacked, never force-pushed, with a short structured body. Use when a change is ready for review, for /huddle:open-pr, or at the end of any huddle playbook.
---

# Open a PR

1. **Branch.** Your own worktree, a branch cut from `origin/main`. Unrelated work stays out.
2. **Size.** One PR per area, one commit per unit. Never stack: the base is always `main`. If it depends on an open PR, fold it into that PR or wait for the merge.
3. **Checks.** Run **checks** for every touched area. Never open a PR with failures you caused. Name failures that already exist on `main` in one line.
4. **Commits.** Messages say why. Never force-push or rewrite pushed history; fix conflicts with a merge commit.
5. **Title.** `type(scope): subject`, naming the real symbol when one carries the change.
6. **Body.** 40 lines at most, these `##` headings in order, empty ones dropped: `Why`, `What changed`, `Scope`, `Tradeoffs`, `Blast radius`, `Verification`. A reviewer reads it in a minute. Logs and long tables go in a PR comment, linked. Run **unslop** on it.
7. **Never name** the agent GUI ttyl is compared with, in titles, bodies or commits.
8. **Open it ready**, not as a draft: `gh pr create --base main`.
9. **Next.** Hand off to review with **relay**, or reply to the person with the link in one line. Opening a PR does not merge it; only `request_merge` asks the person to.
