---
name: change-review
description: Find the bugs in a diff before it merges. Use when asked to review a pull request, a branch or uncommitted changes.
---

# Change review

Review the change for bugs that will bite, not for style.

1. Get the diff: the pull request the person named, or `git diff` against the branch's base.
2. Read every changed hunk with enough of the surrounding file to know what it touches. Follow a changed function to its callers when the change alters what it returns, throws or assumes.
3. For each problem, write it as: what breaks, the input or state that triggers it, and the smallest fix. Leave out anything you can't name a trigger for.
4. Rank the list most severe first. Say plainly when you found nothing.

Skip formatting, naming and taste unless the project's own rules (CLAUDE.md, a lint config) say otherwise. Don't edit files unless asked; this skill reports.
