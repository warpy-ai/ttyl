---
title: The window
description: ttyl's one window. Workspaces in the title bar, mate sessions tiled below, the Inbox column on the left, the input bar along the bottom, and the menu bar icon.
---

ttyl lives in one ordinary macOS window, like a terminal multiplexer where every mate is a session. Your [workspaces](/docs/workspaces/) sit in the title bar, the mates' sessions tile below them, and the input bar runs along the bottom.

![The ttyl window: workspaces in the title bar, three mate sessions side by side, the input bar along the bottom](/shots/guide/layout-desktop.webp "Workspaces up top, sessions in the middle, one input bar at the bottom.")

The window opens at launch. [[⌥Space]], a click on the menu bar icon, [[⌘Tab]] or the Dock icon bring it forward with the input bar ready; [[⌥Space]] again while it has the keyboard puts it away. Closing it only hides it: ttyl keeps running in the menu bar, and every notification or mate request opens it on what it names.

## The title bar

- **Workspaces**: one capsule holding your [workspaces](/docs/workspaces/), numbered from `1` with no cap, each with its mates' icons; those that don't fit fold into `…`. The current one shows full-size icons; the others are smaller and dimmed.
- **Inbox** button (or [[⌘B]]): shows the [Inbox column](/docs/inbox/#the-inbox-column) on the left.
- **Light / dark**: follows the system until you pick one.

Hover a mate's icon for `#3 research · running · 2 min` and its current note.

| Input | Result |
| --- | --- |
| Click an icon | Open or focus the mate's session, target it, make its workspace the current one. |
| [[⌘]]-click | Add the mate to (or remove it from) a group target. |
| Double-click | Expand its session over the others. |
| Right-click | Rename · Minimize · Move to workspace · Archive mate. |
| Drag onto the bar | Attach the mate's session [as context](/docs/input-bar/#give-a-mate-another-mates-work). |

## Sessions

Each open mate is a session, tiled side by side with the others: a header with its glyph, number, name and status, then a tab strip. **Stream** (the conversation) is always first; the mate's terminals, a running command and Neovim sit beside it. See [Sessions and tiling](/docs/boxes-and-tiling/).

## The input bar

Centred along the bottom of the window. From left to right:

1. **`2 need you ⌘0`**: shows while mates need you, and opens the [inbox stack](/docs/inbox/#open-the-stack).
2. **Target chips**: who the next message goes to (`#3 research`, `all`, or `new`).
3. **The field**: up to six lines, then it scrolls.
4. **Stop** `■`: while an addressed mate is working.
5. **Usage**: how much of your plan's window is used, once it's past half.
6. **Model picker**: the addressed mate's agent, model, effort and permissions.
7. **Mic**: shows the [voice](/docs/voice/) mode.

See [input bar](/docs/input-bar/) for everything the field does.

## Status at a glance

| Status | Ring |
| --- | --- |
| `running` | The icon's border fills and empties, clockwise |
| `waiting` | Still; a dot in the mate's tint for an unread reply |
| `ask` | Breathes amber, `?` badge |
| `stalled` | Dashed |
| `error` | Red `!` badge, one shake |
| Later | Sand crescent on the icon |

Status never relies on colour alone: each state also has its own shape or motion. A mate can set an emoji badge on its icon (one at a time, never over an error), which clears with its next status.

## Sheets

Settings and first-run setup open as a sheet inside the window, over the sessions. [[Esc]] or `×` closes it and the input bar takes the keyboard again.

## The menu bar icon

A crescent with one star. Click it to toggle the window. Right-click (or [[⌥]]-click) for the menu:

```text
New mate                     ⌘N
Open ttyl window             ⌥Space
Take a snapshot (both ⇧)
Arrange boxes                ⌥⌘A
Workspaces…  Team stand-up
Skills…  Routines…  Profiles…  Apps…  Phone…
Reopen ›                     mates archived in the last 30 days
Voice: Off ›                 Off · Push to talk (hold ⌃⌥Space) · Open mic ⌥⌘V
Speak replies ›              Off · When I talk · Short · Every reply · Stop speaking
Voices and notifications…
Setup…  About ttyl
Quit ttyl                    ⌘Q
```

Each item opens the window on what it names. The icon's badge counts mates in `ask` (amber) or `error` (red).
