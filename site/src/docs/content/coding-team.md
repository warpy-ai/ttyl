---
title: Coding team
description: Three mates, pm, eng and review, take an issue to a merged pull request. You only touch the merge.
---

```text
you: @pm take LIN-42
  │
  ▼
 pm ── reads the issue and the code, writes a spec ──handoff──▶ eng
                                                                │
       own worktree, branch, smallest change, tests, PR ◀───────┘
                                                                │
 review ◀──────────────────────────handoff──────────────────────┘
  │  reads the diff, runs the tests, checks CI
  ├── changes needed ──▶ eng (same branch)
  └── request_merge ──▶ merge card ──you: Squash and merge──▶ merged
                                                     pm closes the issue
```

## Set it up

A team belongs to a [workspace](/docs/workspaces/) and works in that workspace's repositories. Open the workspace's settings and press **Set up a team here** in its **Coding team** section, tick **Set up a coding team here** when you create a workspace, or:

```sh
ttyl team setup 2              # workspace 2
ttyl team                      # each workspace's team and what its roles still need
```

This installs the `pm`, `eng` and `review` [profiles](/docs/profiles/), starts the three mates in that workspace, and adds a **paused** weekday 09:00 triage routine for its pm. Each workspace can have its own team: names only need to be unique inside a workspace, so `@pm` means the pm in the workspace you are in, and `@pm:3` the one in workspace 3. `ttyl team off 2` takes the team out of workspace 2.

pm takes issues from Linear unless you pick another tracker under **Issues from** in the same section: Jira, GitHub Issues, GitLab or ClickUp (`ttyl team issues 2 jira`). The triage routine and the table below follow the choice. Then connect what each role needs in [integrations](/docs/integrations/):

| Role | Needs |
| --- | --- |
| pm | The workspace's tracker (Linear by default) and GitHub |
| eng | GitHub |
| review | GitHub |

## Run it

```text
@pm take LIN-42
```

`@pm` with no pm open starts pm in its own profile. From there, mates pass the work along with `handoff`; you watch it happen.

| Role | Does | Never |
| --- | --- | --- |
| **pm** | Reads the issue and code, writes a spec (goal, acceptance criteria, where, out of scope, how to verify), comments it on the issue, hands it to eng. Closes the issue with a stand-up when the PR merges. | Edits code, commits or pushes. |
| **eng** | Branches in its own worktree, makes the smallest change that meets the spec, runs the repo's checks, opens the PR, hands it to review. Fixes review's points on the same branch. | Opens a second PR for the same issue, force-pushes, merges. |
| **review** | Reads the diff and CI, runs the tests on the branch, sends specific changes back to eng, or asks you to merge once CI is green. | Edits, pushes or merges. |

## Handoffs

- A handoff lands in the receiving box marked `from #1 pm` and leaves a `Handed to #2 eng: …` note in the sender's box. Nothing passes between mates that you can't read.
- A run starts with you (or a routine). Each handoff continues it.
- **A handoff is a task, not your approval.** Pushes, PRs and issue updates still show approval cards.
- No ping-pong: after two rounds on the same thing between the same two mates, the mate asks you instead. ttyld stops a run after **12 handoffs**, and a mate after **30 an hour**.

## Merging

Only ttyl merges, and only when you say so. review calls `request_merge`; a [merge card](/docs/answering-asks/#the-merge-card) appears in its box and the huddle. **Squash and merge** merges through GitHub with the profile's sign-in; **Not yet** sends your note back. Every role is denied GitHub's merge tool and force pushes.

```sh
ttyl team merges               # merge requests waiting for you
ttyl team merge <id>
ttyl team decline <id> tests are missing for the empty state
ttyl team runs                 # who handed what to whom
```

## The stand-up

The huddle doubles as the team's stand-up: a header with the task ("Team · LIN-42: CSV export"), one row per handoff (`pm to eng · 30 min`), the merge card, and a footer (`2 handoffs · in progress`, `waiting for your merge`, or `shipped`). **Team stand-up** in the menu bar menu opens it any time. Each workspace's Coding team section shows an activity graph of handoffs and merges per day, from ttyl's own records.
