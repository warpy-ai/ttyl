---
title: Notifications
description: What ttyl notifies you about, the rules that keep it quiet, and how to tune it.
---

Native macOS notifications appear only when the mate's box **isn't visible**. Clicking one opens the box.

## What you'll see

| Event | Title | Sound |
| --- | --- | --- |
| Reply | `research` + first line | Pop |
| Approval | `research needs a yes` | Glass |
| Question | `research has a question` | Glass |
| Reminder | `research is still waiting` | Glass |
| Error | `research hit a problem` | Basso |
| Routine done | `morning-brief is ready` | Pop |
| Routine skipped | `Routine for morning-brief didn't run` | Pop |
| Heads-up | `research: Deploy` (a mate's `notify`) | Pop |
| Integration | `Linear is connected` / `Slack needs you to sign in again` | Pop, or Basso on failure |

ttyld decides what's worth a notification, so a paired [phone](/docs/phone/) notifies for the same things. The Mac only decides whether to show each one.

## Noise rules

- Replies to one `@all` message produce a single notification: "4 mates replied".
- A question and the reply that carries it are the same news; the second within 15 seconds is dropped.
- At most **six a minute** across all mates. Errors and approvals always get through.
- A question or approval gets **one** reminder after 5 minutes, then nothing more.
- A mate's own heads-ups (`notify`) are limited to one every two minutes and six an hour, and are only for time-sensitive news, never results or progress.
- Mates in [Later](/docs/inbox/#talk-to-you-later) hold their notifications until they come back.
- A pull request merging [settles](/docs/inbox/#settled-by-a-merge) its mate without a notification.

## Settings

**Settings › Voice & alerts** (or **Voices and notifications…** in the menu bar menu): a master switch, then switches for replies, questions and approvals, problems, routines, heads-ups and sound, plus **Send a test**. Whether macOS lets ttyl notify at all is part of [first-run setup](/docs/installation/#first-run-setup).
