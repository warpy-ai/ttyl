---
title: Input bar
description: Attachments, long pastes, quotes and notes, a draft per mate, the stash, prompt history, and choosing between queueing and steering.
---

## Attach files and images

Anything you can drag from Finder or copy to the clipboard can go with a message. It waits in a strip above the bar until you send.

| Input | Do |
| --- | --- |
| Drag from Finder | Drop files, folders or images. They go **by path**, so the mate reads the real file. |
| [[⌘V]] | Paste a screenshot or a copied file. ttyl saves it first, then attaches it. |
| `×` on a chip | Drop that attachment. |
| [[⏎]] | Send. The message can be empty apart from attachments. Up to 20 per message. |

Images show as previews in the strip and again in the mate's box, and reach Claude as images.

![A screenshot preview and crash-log.txt waiting in a strip above the input bar](/shots/guide/input-attach.webp)

## Long pastes become a file

A paste of **800 characters or 6 lines** is attached as a `Pasted text` chip (a `.txt` file, with a short preview) instead of flooding the field. [[⌘⇧V]] pastes it inline anyway.

## Quote a reply

Select text in a mate's reply and a **Quote** button appears. It puts the selection in the bar as a Markdown quote, addresses that mate and leaves the caret after it:

```md
research said:
> the cache key ignores the locale
why would that matter for /pricing?
```

## Leave notes on a reply

Beside **Quote** is **Note**. Select, click **Note**, type your thought and press [[⏎]]. Notes wait in a strip and all go with your next message to that mate, each as a quote with your note under it, ahead of what you typed. Good for reviewing a long answer in one pass.

![A note on #1 research waiting above the input bar](/shots/guide/input-notes.webp)

## A draft per mate, and a stash

Switching mates never loses what you typed. Each mate keeps its own draft, and drafts survive restarting the app.

| Keys | Do |
| --- | --- |
| [[⌘S]] | Stash the field (text and attachments) and clear it. |
| [[⌘S]] on an empty field | Bring the newest stash back, to whichever mate you're on. |
| `2 stashed` | Click to list the stash: pick one to restore, `×` to delete. Up to 20 are kept. |

Wrote a prompt for the wrong mate? [[⌘S]], switch, [[⌘S]].

## Give a mate another mate's work

Drag a mate's icon from the workspace row onto the bar. A `Context: #2 code` chip joins the strip, and your next message tells the mate to read that box first (with `read_box`). Handy for "review what code just did".

![A Context: #2 code chip above the input bar addressed to #1 research](/shots/guide/input-context.webp)

## Earlier prompts

Like a shell. In an empty field, [[↑]] brings back your last prompt to the addressed mate, again for the one before, and [[↓]] goes forward. Editing a recalled prompt makes it a new draft.

## Queue or steer

A message to a busy mate **queues** behind its current turn. Sometimes you want to change the work in flight instead: that's a **steer**. The empty field reminds you: `⏎ queues, ⌥⏎ steers the current turn`.

| Keys | Do |
| --- | --- |
| [[⏎]] | Queue. In the box, a queued message has a dashed edge until the mate starts on it. |
| [[⌥⏎]] | Steer: hand it to the running turn without stopping it (`use bun, not npm`). |
| **Send now** | On a queued message: stop the current turn and run this next. |
| **Steer** | On a queued message: give it to the current turn. |
| **Edit** / [[⌥↑]] | Take a queued message back into the field. |
| `■` / [[⌘.]] / `/stop` | Stop the current turn. Anything queued still runs. |

When the bar targets one busy mate, a strip above it lists what waits, oldest first.

![Two queued messages above the bar, each with Send now, Steer, Edit and ×](/shots/guide/input-queue.webp)

## Send to the background

[[⌘⏎]] sends with nothing opening, so you can fire off the next task straight away. See [inbox › send to the background](/docs/inbox/#send-to-the-background).

## Slash commands and the palette

A line starting with `/` is a command; [[⌘K]] opens the command palette over the bar. See [commands](/docs/commands/).
