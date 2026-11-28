---
title: Quick start
description: Start a mate, talk to two at once, answer an approval and put work off until later, in about five minutes.
---

## Open the bar

Press [[⌥Space]] from any app. The input bar appears at the bottom centre of the screen, above the Dock, with the caret in it. Press it again (or [[Esc]] on an empty bar) to hide it; a small pill stays above the Dock.

## Start a mate

Type a message and press [[⏎]]. With nobody addressed, a new mate starts, opens a box above the bar and answers there.

```text
what changed in the last 10 commits of ~/code/api?
```

After its first reply the mate suggests a name in its header ("call me `api-log`?"). Click to accept, or name it yourself: double-click the name, type `/rename api`, or say `your name is api`.

## Talk to the right mate

```text
@api which of those touched auth?        mention a mate anywhere
api, run the tests                       or start with its name and a comma
⌘2                                       or switch to mate 2
@all stand-up please                     or talk to every open mate
```

The chips on the left of the bar always show who the next message goes to. A switch sticks until you change it, and [[⌘N]] clears it so the next message starts a new mate.

## Answer an approval

When a mate wants to do something that needs permission (push a branch, edit a file outside its folder, send data to the internet), its icon breathes amber and an approval card appears in its box.

```text
?  api wants to run a command
   Bash  git push origin fix/auth-tests
   [ Deny ⌘⌫ ]                    [ Allow ⌘⏎ ]
```

[[⌘⏎]] allows, [[⌘⌫]] denies and lets you say what to do instead. A plain [[⏎]] never approves anything. See [answering asks](/docs/answering-asks/).

## Send work to the background

[[⌘⏎]] with text in the field sends it without opening anything:

```text
scout, find every TODO in the repo and group them by owner   ⌘⏎
↗ #4 scout is on it in workspace 1 · ⌘4 opens
```

## Work through what needs you

[[⌘0]] opens the [inbox](/docs/inbox/) above the bar. [[↑]] [[↓]] move through mates, typing replies to the highlighted one, [[⌘E]] settles it and [[⌘L]] puts it off until later.

## Next

- Group mates by project with [workspaces](/docs/workspaces/).
- Pick a model, effort and permission mode per mate in [models and agents](/docs/models-and-agents/).
- Add [plugins](/docs/plugins/) every mate can use, like you would in Claude Code.
