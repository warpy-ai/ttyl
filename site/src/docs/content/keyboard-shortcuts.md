---
title: Keyboard shortcuts
description: Every ttyl shortcut in one place, grouped by where you use it.
---

The short version: [[⌥Space]] to bring the window up and type, `@name` or [[⌘1]]–[[⌘9]] to pick a mate, [[⌘0]] for what needs you, [[⌥1]]–[[⌥9]] or [[⌘⏎]] to answer one, [[⌘K]] for everything else. The [[⌘K]] palette shows each action's shortcut, so it teaches you the keys as you go.

## The window and the input bar

| Keys | Do |
| --- | --- |
| [[⌥Space]] | Bring the window forward from any app, with the input bar ready. Again, while it has the keyboard, to put it away. |
| [[⌘Tab]] / the Dock icon | Bring ttyl's window forward. |
| [[⌘B]] | Show or hide the Inbox column. |
| [[⌘L]] | Back to the bar from a session, a sheet or the huddle. |
| [[⌘K]] | The command palette. |
| [[⌘J]] | Move the keyboard into the addressed mate's session to scroll it. Again to come back. |
| [[Esc]] | Clear what you typed, then the target, then close the huddle. |

## Pick a mate

| Keys | Do |
| --- | --- |
| `@name` anywhere / `name,` at the start | Talk to that mate; the bar stays on it. |
| [[⌘1]]–[[⌘9]] | Switch to mate 1–9 and open its session. |
| `@all` | Every open mate in every workspace, in a huddle. |
| `@workspace:N` | Every mate in workspace N only (or `@workspace:name`), in a huddle. |
| [[⌘0]] | The Captain, pinned or not, in a workspace with Crew on; again from its panel to close it. Elsewhere, the inbox. |
| [[⌘N]] | Clear the target: the next message starts a new mate. |
| [[@]] | The picker. [[↑]] [[↓]] move, [[⇥]] or [[⏎]] pick. |
| [[⌫]] on an empty field | Remove the last target chip. |

## Write and send

| Keys | Do |
| --- | --- |
| [[⏎]] | Send. To a busy mate it queues. |
| [[⇧⏎]] | New line. |
| [[⌥⏎]] | Steer the running turn instead of queueing. |
| [[⌘⏎]] | Send to the background. On an empty field: allow, or merge. |
| [[⌘.]] | Stop the addressed mate's turn. |
| [[↑]] / [[↓]] | On an empty field, walk earlier prompts to this mate. |
| [[⌥↑]] | Take the newest queued message back to edit. |
| [[⌘S]] | Stash the field; on an empty field, restore the newest stash. |
| [[⌘V]] / [[⌘⇧V]] | Paste (long text becomes a file) / paste inline anyway. |

## Answer a mate

| Keys | Do |
| --- | --- |
| [[⌥1]]–[[⌥9]] | Pick a suggested answer. In a session, plain [[1]]–[[9]] too. |
| [[⌘⏎]] | Allow, or merge. In the bar, only on an empty field. |
| [[⌘⌫]] | Deny and say what to do instead, or send a merge back. In the bar, only on an empty field. |

## Inbox

| Keys | Do |
| --- | --- |
| [[⌘0]] | Open or close the stack above the bar. The highlighted row is the target. |
| [[⌘B]] | The Inbox column on the left. |
| [[↑]] [[↓]] | Move the highlight. |
| [[⌘O]] | Open the highlighted mate's session and mark it read. |
| [[⌘E]] | Settle it. |
| [[⌘L]] | Later: 1 hour, this evening, tomorrow 9:00, or until it changes ([[1]]–[[4]]). |
| [[⇥]] / [[⇧⇥]] | Next or previous group. |

## Sessions

| Keys | Do |
| --- | --- |
| [[⌘`]] | Focus the next open session. |
| [[⌘W]] / [[⌘M]] | Hide the focused session. |
| [[⌥⌘B]] | Open or close the [side panel](/docs/boxes-and-tiling/#the-side-panel), a mate's or the Captain's. |
| [[⌥⌘E]] | The side panel over the whole conversation, or back. |
| [[⌘T]] | A new terminal tab in the side panel. With the panel open, its `+` list. |
| [[⌃Tab]] | The next tab of the side panel. |
| [[⌘W]] in the side panel | Close the tab in front. |
| [[⌘⇧T]] | Bring back the tab you closed last. |
| [[⌘⇧E]] | Expand over the tiling area, or put it back. |
| [[⌘⇧F]] | Focus mode on, or off. |
| [[⌥⌘A]] | Even out every session and put an expanded one back. |
| [[⌥⌘M]] | Hide every session. Again, with none showing, bring the same sessions back. |
| [[⌘]]] / [[⌘[]] | Open (or next tab of) / close the side panel. |
| [[⌘⇧W]] | Archive the mate (confirm in the card). On a terminal tab: close the tab. |

## Voice

| Keys | Do |
| --- | --- |
| [[⌃⌥Space]] (hold) | Push to talk; let go to send. |
| [[⌥⌘V]] | Open mic on or off. |
| [[Esc]] | Cancel during the send window. |

## Linux on Wayland

Wayland desktops such as Hyprland and GNOME don't let an app take keys from other apps, so ttyl can't register its global keys there. Bind keys to these commands in your desktop instead. They reach the running app through ttyld, so the app must be open.

| Command | Does |
| --- | --- |
| `ttyl app toggle` | What [[⌥Space]] does: the window with the input bar ready, or away when it has the keyboard. |
| `ttyl app talk start` | Push to talk: start recording. |
| `ttyl app talk stop` | Stop recording and send. |
| `ttyl app talk toggle` | Start, or stop and send: for a desktop that can't run a command when you let go of a key. |
| `ttyl app open-mic` | What [[⌥⌘V]] does: open mic on or off. |

### Hyprland and Omarchy

Add these lines to `~/.config/hypr/hyprland.conf` (on Omarchy, `~/.config/hypr/bindings.conf`):

```ini
bind = ALT, SPACE, exec, ttyl app toggle
bind = CTRL ALT, SPACE, exec, ttyl app talk start
bindr = CTRL ALT, SPACE, exec, ttyl app talk stop
```

`bind` runs on press and `bindr` on release, so holding Ctrl+Alt+Space records and letting go sends. If Hyprland can't find `ttyl`, write its full path.

### GNOME

1. Open Settings → Keyboard → View and Customize Shortcuts → Custom Shortcuts.
2. Add a shortcut with the command `ttyl app toggle` and press Alt+Space. GNOME uses Alt+Space for the window menu, so replace that one or pick another key.
3. Add another with the command `ttyl app talk toggle` and press Ctrl+Alt+Space.

GNOME's custom shortcuts run only on key press, so push to talk works as a toggle there: press once to talk, again to send.

## Mouse

| Input | Do |
| --- | --- |
| Click a mate's icon in the title bar | Switch to it and open its session. |
| [[⌘]]-click an icon | Add it to a group target. |
| Right-click an icon | Rename, Minimize, Move to workspace, Archive mate. |
| Click a workspace's name | Show that workspace. Right-click for its settings. |
| Drag a header onto a session | Swap them. |
| Drag the gap between sessions | Move the split. |
| Drag an icon onto the bar | Attach that mate's session as context. |

## These docs

| Keys | Do |
| --- | --- |
| [[⌘K]] or [[/]] | Search. |
| [[⌘\]] | Hide or show the sidebar. |
