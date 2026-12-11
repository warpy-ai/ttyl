---
title: Talking to mates
description: How the input bar decides who hears a message, how @all and @workspace:N become a huddle, and how mates are named.
---

## Who gets the message

ttyl resolves targets in this order, and shows the result as chips before you press [[⏎]]:

1. **Mentions**: `@research` anywhere in the text, `@3`, `@all`, or `@workspace:2`.
2. **A leading name**: `research, …` or `research: …` (it gets a tinted underline as you type).
3. **The sticky target**: whoever you last addressed.
4. **Nobody**: a new mate starts.

```text
hi @pam, how's the heater?      → pam, and the bar stays on pam
pam, check the heater           → pam
research, code: compare notes   → both research and code
@invoices draft the March run   → a new mate named invoices
@invoices:2 …                   → a new mate in workspace 2
@all stand-up please            → every open mate in every workspace, in a huddle
@workspace:2 rebase on main     → every mate in workspace 2 only
@workspace:my-app status?       → the same, by the workspace's name
```

| Keys | Do |
| --- | --- |
| [[⌘1]]–[[⌘9]] | Target mate 1–9 and open its box. |
| [[⌘N]] | Clear the target; the next message starts a new mate. |
| [[@]] | Open the picker: open mates, then `all`, then workspaces (type `@w`, a workspace's name, or `@workspace:`), then "new mate named …". [[↑]] [[↓]] move, [[⇥]] or [[⏎]] picks. |
| [[⌫]] on an empty field | Remove the last chip. |
| Click an icon / [[⌘]]-click | Target one mate / build a group. |

### Edge cases

| Case | Rule |
| --- | --- |
| Mention plus a sticky target | The mention wins and becomes the new sticky target. `@all`, `@workspace:N` and new mates leave it alone. |
| `@workspace:N` with nobody in it | Starts a new mate in workspace N. |
| `@workspace:name` that matches no workspace | Stays plain text. Names are matched ignoring case, with spaces as dashes ("My App" is `my-app`). |
| `@word` mid-sentence that names nobody | Stays plain text. Only a *leading* unknown mention starts a mate. |
| A leading name that's also a word (`note, buy milk`) | Routes to `note`. Start with a space or `\note,` to send it literally. |
| A number whose mate was just archived | Reserved for 10 minutes, so [[⌘3]] never lands on a stranger. |
| A target is archived while you type | Its chip turns red and sending is blocked until you remove it. |

## Many mates, one message

When a message goes to several mates (`@all`, `@workspace:2`, `@2 @4`, or a group target), each one is told who else got it and answers only its part, in about three lines. A mate with nothing to add calls `pass` and stays quiet.

Replies land in the **huddle**, a single panel above the bar: the original message, then one row per mate with the first two lines of its reply, `working…` or `passed`. Click a row to open that mate's box at the full reply. One notification covers the group: "3 replied, 1 passed".

> [!TIP]
> [[⌘⏎]] on an `@all` or `@workspace:N` message sends it without opening the huddle. Replies still show up in the [inbox](/docs/inbox/).

## Names

A new mate only has its number. After its first reply it suggests a name once (`call me invoices?` in its header); click to accept.

- Rename it from its icon's menu, by double-clicking or right-clicking the name in its header, with `/rename X`, or by sending `your name is X` or `call yourself X`. It keeps its number, conversation and routines.
- Names are 1–16 characters: a letter, then letters, digits or dashes. Unique among open mates, ignoring case.
- `all`, `new`, `everyone` and `mate` are reserved.
- A [routine](/docs/routines/) owns its mate's name, so `morning-brief` is the same mate every day.

## How many mates

As many as you like. A mate stays in the roster, with its number, until you archive it. Numbers past `9` work too: [[⌘1]]–[[⌘9]] reach `1` to `9`, and higher ones go by name, [[⌘K]] or `@name`.

What's capped is running sessions: as many as your Mac's free memory holds, about 300 MB each, at least three and at most 32 ([helpers](/docs/helpers/) don't count). While macOS reports memory pressure, no more start than already run, apart from those three. At critical pressure, not even those start. When a mate needs to start or wake at the cap, the one that has been idle longest settles its session and goes to sleep. It keeps its number and its place, and your next message wakes it in the same session. If none is idle, a new mate opens asleep, and a message to a sleeping mate waits its turn: its status says why (`memory is tight; 2 mates finishing first`), and it wakes when a running mate finishes.

Under memory pressure, ttyl also puts idle mates to sleep, the one you used longest ago first, even if you used it a minute ago. It puts one to sleep at a time and keeps the three you used most recently loaded. At critical pressure it puts two at a time to sleep, those three included. It stops once the pressure eases. A mate with an ask, a message, or a background command waiting never goes to sleep. Under pressure, opening a sleeping mate's box doesn't wake it. Your message wakes it once there is room, and until then its status says `memory is under pressure`.

A mate idle for a day settles the same way. Its session moves to the inbox's [Settled group](/docs/inbox/), and the mate sleeps until you write to it.

Archiving a mate ([[⌘⇧W]]) takes it out of the roster. It saves anything worth remembering first, and its sessions are kept. Archived mates stay in the Settled group for 30 days; reopening one starts a new session with its last 20 messages as context.
