---
title: Helpers and subagents
description: A mate can split its work into helpers and subagents. Watch each one in a side panel joined to its box, and talk to it there.
---

There are two kinds of help a mate can bring in:

| Kind | What it is |
| --- | --- |
| **Helper** | A full mate started for part of another mate's work. Its own session, any model or agent, and an input you can talk to directly. |
| **Quick agent** | One of Claude Code's own subagents (the Agent tool), including ones plugins define. ttyl tracks it so you can watch it. |

## Chips in the box

Everything a mate has handed off shows as a chip in its box's footer, with a status dot.

- **Helpers** come first: a solid edge and the agent's mark. The dot pulses while working, amber when it needs a yes, red on a problem, green when idle. `×` closes the helper.
- **Quick agents**: a grey dot pulses while it runs; green is done, red failed. Finished ones stay for ten minutes, at most four chips, then `+N`.

## The side panel

Click a chip and a panel grows out of the box's right edge. It's part of the same window, with no gap; other boxes make room.

![A mate box with a side panel on its right showing a subagent's prompt and transcript](/shots/guide/helpers-panel.webp)

| Input | Do |
| --- | --- |
| [[⌘]]] | Open the panel, or move to the next tab. |
| [[⌘[]] | Close it. The room goes back to the other boxes. |
| Drag the hairline | Resize box and panel against each other (panel from 260 pt, conversation never under 320 pt). Double-click resets to 360 pt. The width is remembered. |
| [[←]] [[→]] on the hairline | Nudge it; with [[⇧]] for bigger steps. |
| `■` | Stop that subagent. |

Each subagent is a tab: what it was asked, its transcript and tool calls, a live summary while it runs, and its report at the end. Type `#10` in a mate's message, or click it in a reply, to jump to that helper's tab.

> [!NOTE]
> Claude Code takes no messages into a quick agent directly, so notes you type there go through the mate (`via #1 research`), which passes them on.

## Start a helper

```text
/helper write a failing test for the tray bug        on the mate's model
/helper codex fix the build                          on Codex
/helper sonnet summarise the open issues             on Sonnet
```

Type it with one mate addressed. Mates can also start helpers themselves (`start_helper`), and a background Agent call in a Claude mate (`run_in_background: true`, which plugins like huddle's fanout and panel use) becomes a helper you can steer.

- A helper takes its parent's profile, workspace, effort and permissions.
- Its first message is the task, shown `from #1 research`. Each reply also reaches the parent.
- Its tab has the conversation, its approval card (the tab opens by itself when one arrives) and a **direct** input that talks to the helper as is. While it works, that's a steer.
- The parent can `message_helper` and `close_helper` by name or number.

## Where helpers live

Helpers stay with their parent so they don't crowd the window.

- They take the first free number from `10` and don't count against the cap on running sessions. They aren't in the workspace row, the palette or `@all`.
- Up to four open helpers per mate, and a helper can't start its own.
- Anything that would open a helper's box opens its parent's. Archiving a mate closes its helpers.
- A helper that asks for something shows on its parent's row in the [inbox](/docs/inbox/).

## When a helper closes

A helper is finished once it has reported back and nothing is pending: no unanswered message, approval or merge card, and no turn running. Ten minutes after that, or after you last answer its report, ttyl closes it.

- Closing frees its place among the four. Its reports stay in its parent's conversation.
- It stays open while its parent hasn't answered its report, so the parent can still follow up with it.
- A helper you wrote to directly stays open until you or its parent close it.
- To close one sooner, click `×` on its chip or **close helper** in its tab. Its parent can call `close_helper`.
