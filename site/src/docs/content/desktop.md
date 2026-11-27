---
title: The desktop
description: The input bar, the workspace row beside it, mate boxes above, the pill when the bar is hidden, and the menu bar icon.
---

ttyl has no main window. Everything lives on the screen your Dock is on, in three layers: the input bar at the bottom, your mates beside it, and their boxes above.

![Two mate boxes side by side above the input bar, with two workspaces of mate icons beside the bar](/shots/guide/layout-desktop.webp "Boxes tiled above the bar; workspaces 1 and 2 on the right.")

## The input bar

720 px wide, centred, just above the Dock. It follows the Dock from screen to screen; with the Dock hidden it opens on the screen under the pointer. Drag the grip on its left to put it on any other screen; it stays there while that screen is plugged in, and a double-click on the grip sends it back to the Dock's screen.

The bar is an ordinary window: bring another app forward and it goes behind, like the boxes. [[⌥Space]], [[⌘Tab]] or ttyl's Dock icon bring it back to the front. From left to right:

1. **Target chips**: who the next message goes to (`#3 research`, `all`, or `new`).
2. **The field**: up to six lines, then it scrolls.
3. **Stop** `■`: while an addressed mate is working.
4. **Model picker**: the addressed mate's model, effort and permissions.
5. **Mic**: shows the [voice](/docs/voice/) mode.

See [input bar](/docs/input-bar/) for everything the field does.

## The workspace row

On the right of the bar, one glass capsule holds your [workspaces](/docs/workspaces/), numbered `1`–`9`. Each shows its mates' icons with their number and a status ring. The current workspace shows full-size icons; the others are smaller and dimmed. Hover an icon for `#3 research · running · 2 min` and the mate's current note.

| Input | Result |
| --- | --- |
| Click an icon | Open or focus the box, target that mate, switch to its workspace. |
| [[⌘]]-click | Add the mate to (or remove it from) a group target. |
| Double-click | Expand its box over the others. |
| Right-click | Rename · Minimize · Move to workspace · Close mate. |
| Drag onto the bar | Attach the mate's box [as context](/docs/input-bar/#give-a-mate-another-mates-work). |

## Status at a glance

| Status | Ring | Pill dot |
| --- | --- | --- |
| `running` | Orbits in the mate's tint | Blue |
| `waiting` | Still | Faint grey |
| `ask` | Breathes amber, `?` badge | Amber |
| `stalled` | Hollow | Hollow ring |
| `error` | Red badge, one shake | Red |
| Later | Sand crescent on the icon | Sand ring |

Status never relies on colour alone: each state also has its own shape or motion. A mate can set an emoji badge on its icon (one at a time, never over an error), which clears with its next status.

## The pill

Hide the bar ([[⌥Space]], or [[Esc]] on an empty bar) and a small pill stays where it was: a `⌥` keycap, the word `space`, and one dot per mate.

![The ⌥ space pill above the macOS Dock with five status dots](/shots/guide/pill.webp)

- Boxes and the huddle hide with the bar and come back in their places when it opens.
- Click the pill to open the bar. It never takes focus from the app you're in.
- When something needs you, hovering it grows the [island](/docs/inbox/#the-island).

## The panel

Settings, first-run setup, the workspace form and [focus mode](/docs/focus-mode/) all open in the same place: a panel directly above the bar, as wide as it. [[Esc]] or `×` closes it.

## The menu bar icon

A crescent with one star. Click it to toggle the bar. Right-click (or [[⌥]]-click) for the menu:

```text
New mate                     ⌘N
Show input bar               ⌥Space
Arrange boxes                ⌥⌘A
Keep mates on top
Workspaces…  Team…  Team stand-up
Plugins…  Routines…  Profiles…  Integrations…  Phone…
Reopen ›                     closed mates from the last 30 days
Voice: Off ›                 Off · Push to talk (hold ⌃⌥Space) · Open mic ⌥⌘V
Speak replies ›              Off · When I talk · Short · Every reply · Stop speaking
Voices and notifications…
Setup…  About ttyl
Quit ttyl                    ⌘Q
```

Its badge counts mates in `ask` (amber) or `error` (red).
