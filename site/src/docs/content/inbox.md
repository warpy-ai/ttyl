---
title: Inbox
description: Every mate sits in one of four groups. ⌘B shows them as a column on the left; ⌘0 opens them above the bar so you can work through them like email.
---

## Four groups

ttyl sorts your mates for you. [Helpers](/docs/helpers/) show on their parent's row.

| Group | Who's in it |
| --- | --- |
| **Needs you** | An approval, question, merge or error; a reply you haven't seen; back from Later; or stalled for 10 minutes. |
| **Working** | Running, or stalled for under 10 minutes. Background sends land here. |
| **Later** | Put off with [[⌘L]]. Its notifications wait until the time comes, or until it replies, asks or fails. |
| **Settled** | Idle with its last reply read, then settled sessions (newest first), then mates archived in the last 30 days. |

Later mates wear a small sand crescent on their icon. Settled icons fade until you hover or target them. A mate settled for a day settles its session and sleeps; it stays in the roster, and your next message wakes it in that session.

## The Inbox column

[[⌘B]], or the sidebar button in the title bar, shows the Inbox as a column on the left of the window: every workspace's mates, in their four groups. Click one to open its session. The sessions make room while it shows; [[⌘B]] again hides it. It starts closed.

![The Inbox column on the left of the window: Needs you, Working, Later and Settled, beside three mate sessions](/shots/guide/inbox-groups.webp)

## Open the stack

[[⌘0]], the `2 need you ⌘0` chip at the left of the bar, or **Inbox** in the [[⌘K]] palette. The stack opens directly above the bar with *Needs you* expanded and the other groups folded to one line.

Each row shows the mate, its workspace and one line: the question, the error, or the first line of its reply. **The highlighted row is the bar's target**, so typing replies to it; it then moves to Working and the highlight passes to the next row.

![The inbox stack above the bar with Needs you open and the other groups folded](/shots/guide/inbox-stack.webp)

## Work through it

| Keys | Do |
| --- | --- |
| [[↑]] [[↓]] | Move the highlight, and the target with it. |
| Type, then [[⏎]] | Reply to the highlighted mate. |
| [[⌘O]] | Open its session and mark it read. [[⏎]] on an empty field does the same, resumes a settled session, and reopens an archived mate. |
| [[⌘⏎]] / [[⌘⌫]] / [[⌥1]]–[[⌥9]] | Allow, deny or pick an answer, through the ask strip under the stack. |
| [[⌘E]] | Settle it: mark it read and bring it out of Later. |
| [[⌘L]] | Put it off until later. |
| [[⇥]] / [[⇧⇥]] | Next or previous group with rows. |
| [[Esc]] | Close the stack. |

Click a row to highlight it, double-click to open it, click a group's line to open or fold it. [[↑]] prompt history waits until the stack closes.

## Talk to you later

[[⌘L]] puts a mate off: **in 1 hour**, **this evening** (offered before 17:00), **tomorrow at 9:00**, or **until it changes**. Pick with [[1]]–[[4]], the arrows and [[⏎]]. A mate already in Later also gets **Back now**.

- Its notifications wait. An approval still shows on its icon, so nothing gets stuck.
- When the time comes, or it replies, asks or fails, it comes back to Needs you marked `back`, with one notification.

![The Later choices: 1 hour, This evening, Tomorrow 9:00, When it changes](/shots/guide/inbox-later.webp)

## Send to the background

[[⏎]] sends and shows you the mate. [[⌘⏎]] sends with nothing opening, so you can fire off the next task straight away.

| Target | What [[⌘⏎]] does |
| --- | --- |
| None, or `@name:N` | Starts the mate unseen in the current workspace (or `N`). Its icon joins the row, running. |
| A mate | Sends, and tucks its session away if it was showing. |
| A busy mate | Queues behind its turn. [[⌥⏎]] still steers. |
| `@all` | Sends without opening the huddle. |

The bar empties and says who took it:

```text
↗ #8 scout is on it in workspace 2 · ⌘8 opens
```

When the mate replies it moves to Needs you and notifies like any reply.

> [!NOTE]
> On an **empty** field, [[⌘⏎]] allows a pending approval instead. With text in the field it always sends, so finishing a sentence never approves anything.

## Settled by a merge

When a mate links a pull request, a chip for it sits in the session header: green while open, grey as a draft, purple once merged, red if closed. When the last open one merges and the mate is idle, it settles by itself, with one quiet line in its conversation saying which pull request did it. No notification: finished work shouldn't tap you on the shoulder.

![A session header with pull request chips #76 and #71](/shots/guide/inbox-pr-chips.webp)
