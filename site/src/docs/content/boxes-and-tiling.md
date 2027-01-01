---
title: Sessions and tiling
description: Every open mate is a session in the window, with its conversation and a side panel for terminals, files, pull requests and more. Sessions tile themselves side by side, never overlap, and you only ever nudge them.
---

## The session

Each open mate is a session in the [window](/docs/desktop/), a solid panel tiled beside the others.

- **Header**: the mate's glyph and agent, `#3 research`, its status in words, pull request chips, and open in editor, side panel, stop, minimize, focus, expand and hide. The header is the drag handle.
- **Status**: while the mate works, the header says what is happening right now, the same for Claude, Codex and ACP mates:
  - the tool it runs and for how long, and after a minute whether that tool's processes are working or idle (`cargo test · 6m · idle`);
  - `Waiting on model · 14s` once the model has been silent for a few seconds;
  - `Finishing up` once its reply is in but the turn hasn't ended;
  - otherwise a word for what it does (`Researching · 42s`).
- **Messages**: yours right-aligned in a bubble; the mate's as plain text with Markdown, so long answers read like notes. Replies stream in word by word. Code blocks are highlighted, with a copy button.
- **Steps**: while the mate works, its steps fold under the conversation, and the step in flight counts up (`cargo test · 6m 12s`). A reply that took more than five seconds gets a quiet `Worked for 1m 04s`. Unfold it for the steps and where the time went: `Waited 2s · first output in 14s · answered in 6s · finished 3s later`. With no steps, hover it.
- **Rail**: once there are three messages, a dash per message runs down the right edge instead of a scrollbar. Dashes grow as the pointer nears; click one to jump to that message.
- **Footer**: approval and question cards, and chips for [helpers and subagents](/docs/helpers/).

### Developer-friendly text

A mate's words are a developer's notes, so the session picks out what you'd want to click or read as code, even without backticks:

| Text | Shows as |
| --- | --- |
| `lib/ops`, `~/Library/Caches`, `CLAUDE.md` | Inline code (paths and file names) |
| `--strict`, `mate_id`, `open()`, `core::helpers` | Inline code (flags, identifiers, calls) |
| `#10` | Opens that helper's tab in the side panel |
| `#3` | Opens that mate's session |
| `#880`, `owner/repo#880` | Opens on GitHub, in the repo of the PR the mate linked last |
| `https://…` | Opens in the browser, shown short (`owner/repo#79`) |

Every link shows where it goes on hover, and nothing opens without a click. Approval cards stay plain text.

## The side panel

Everything beside the conversation opens in one panel that grows out of the session's right edge. Every session has one, and the [Captain's](#the-captain) works the same way. [[⌥⌘B]] opens and closes it, and its tabs are kept.

With no tab open, the panel lists what it can show. Press a row's letter, or move with [[↑]] [[↓]] and press [[⏎]]:

| Key | Opens |
| --- | --- |
| [[B]] | A browser tab |
| [[T]] | A terminal where the mate works: its directory, or its worktree |
| [[F]] | The project's files |
| [[S]] | [Studio](/docs/studio/): a game's characters, art, docs and commands |
| [[D]] | The mate's changes |
| [[P]] | An issue or a pull request |
| [[L]] | What the conversation links to |

The rows under those open what belongs to that mate or to the Captain, each with its own letter. `+`, after the last tab, opens the same list.

- Drag the line between the conversation and the panel to resize it; double-click resets it. [[⌥⌘E]] puts the panel over the whole conversation, and a button in its corner docks it to the bottom.
- In a narrow session the panel slides over the conversation instead. [[Esc]] closes it.
- [[⌃Tab]] walks the tabs, [[⌘W]] closes the one in front, and [[⌘⇧T]] brings back the one you closed last. Closing the last tab closes the panel.
- Terminals are run by `ttyld`, so they survive closing the window and replay their scrollback when you come back.
- A mate can open tabs in its own panel too, such as a dev server. Those never take the keyboard: the tab shows a dot until you look at it.

## The Captain

In a workspace with Crew on, the Captain has a panel of its own: [[⌘0]] opens it, and [[⌘0]] again from the panel closes it. Its side panel opens what a mate's does, except the changes, plus the Crew and the journal.

The Captain starts **pinned**: it keeps its own column, left of the sessions. Unpin it with the pin in its header, its `…` menu or [[⌘K]], and it becomes a session among the others: you drag, swap, resize, focus and hide it the same way. [[⌘0]] works either way, and each workspace remembers your choice. Pinned or not, the Captain keeps watching every mate.

## Tiling

Opening a session gives it a share of the window; the others slide over to make room. They share the space under the title bar and above the input bar, beside the [Inbox column](/docs/inbox/#the-inbox-column) while it shows.

- A session gets a column of its own while one still fits at **320 pt** wide. After that it joins the column with the fewest sessions and they stack.
- Hiding a session gives its space back to its neighbours.
- Sessions glide into place on a quick curve with a soft landing, and new ones pop in.

![Three mate sessions tiled side by side above the input bar](/shots/guide/tiles-three.webp)

## Swap and resize

| Input | Do |
| --- | --- |
| Drag a header onto a session | Swap their places. Let go anywhere else and it slides back. |
| Drag the gap between sessions | Move the split. No session narrower than 320 pt or shorter than 200 pt. |
| [[⌥⌘A]] | Even out every share and put an expanded session back. |
| [[⌥⌘M]] | Hide every session. Press it again, with none showing, and the same sessions come back where they were. |

![A mate session being dragged by its header over another to swap them](/shots/guide/tiles-drag-swap.webp)

## Expand one session

[[⌘⇧E]], a double-click on the header, or the expand button makes one session cover the whole tiling area. The others keep their places behind it. Again, or [[⌥⌘A]], puts it back. Want one mate right above the bar and nothing else? That's [focus mode](/docs/focus-mode/).

![One mate session expanded over the whole area above the input bar](/shots/guide/tiles-expanded.webp)

## Keys

| Keys | Do |
| --- | --- |
| [[⌘`]] | Focus the next open session. |
| [[⌘W]] / [[⌘M]] | Hide the focused session. The mate keeps working. |
| [[⌥⌘B]] | Open or close the side panel. |
| [[⌘T]] | A new terminal tab in the side panel. With the panel open, its `+` list. |
| [[⌃Tab]] | The next tab of the side panel. |
| [[⌘⇧W]] or [[⌥]]-click `×` | Archive the mate (asks once, then it saves its memory and leaves the roster). On a terminal tab, [[⌘⇧W]] closes that tab. |
| [[⌘J]] | Move the keyboard into the addressed mate's session; arrows, Page Up/Down and Space scroll. Again to come back. |
| [[⌘L]] | Back to the input bar. |

