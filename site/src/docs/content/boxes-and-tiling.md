---
title: Boxes and tiling
description: Every open mate gets a box. Boxes tile themselves above the bar, never overlap, and you only ever nudge them.
---

## The box

Each open mate has a solid box with a hairline in its tint along the top.

- **Header**: the mate's glyph, `#3 research`, its status in words (`running · reading 4 files`), pull request chips, then minimize, focus, expand and close. The header is the drag handle.
- **Messages**: yours right-aligned in a bubble; the mate's as plain text with Markdown, so long answers read like notes. Replies stream in word by word. Code blocks are highlighted, with a copy button.
- **Status line**: while the mate works, an animated status at the foot of the conversation ("Analyzing · reading the tiling code · 42s"). A reply that took more than five seconds gets a quiet `Worked for 1m 04s`.
- **Rail**: once there are three messages, a dash per message runs down the right edge instead of a scrollbar. Dashes grow as the pointer nears; click one to jump to that message.
- **Footer**: approval and question cards, and chips for [helpers and subagents](/docs/helpers/).

### Developer-friendly text

A mate's words are a developer's notes, so the box picks out what you'd want to click or read as code, even without backticks:

| Text | Shows as |
| --- | --- |
| `lib/ops`, `~/Library/Caches`, `CLAUDE.md` | Inline code (paths and file names) |
| `--strict`, `mate_id`, `open()`, `core::helpers` | Inline code (flags, identifiers, calls) |
| `#10` | Opens that helper's tab in the side panel |
| `#3` | Opens that mate's box |
| `#880`, `owner/repo#880` | Opens on GitHub, in the repo of the PR the mate linked last |
| `https://…` | Opens in the browser, shown short (`owner/repo#79`) |

Every link shows where it goes on hover, and nothing opens without a click. Approval cards stay plain text.

## Tiling

Opening a box gives it a share of the screen; the others slide over to make room.

- A box gets a column of its own while one still fits at **320 pt** wide. After that it joins the column with the fewest boxes and they stack.
- Hiding or closing a box gives its space back to its neighbours.
- Boxes glide into place on a quick curve with a soft landing, and new ones pop in.

![Three mate boxes tiled in three equal columns above the input bar](/shots/guide/tiles-three.webp)

## Swap and resize

| Input | Do |
| --- | --- |
| Drag a header onto a box | Swap their places. Let go anywhere else and it slides back. |
| Drag the gap between boxes | Move the split. No box narrower than 320 pt or shorter than 200 pt. |
| Drag a box's outer edge | Pull that side of the tiling area in or out, e.g. to keep a column free for your editor. Each screen remembers its own edges. |
| [[⌥⌘A]] | Even out every share, give each screen its full area back, put an expanded box back. |
| [[⌥⌘M]] | Hide every box. Press it again, with none showing, and the same boxes come back where they were. |
| [[⌥⌘G]] | Gather the current workspace's open boxes on the bar's screen. Press it again to send each back to its screen. |

![A mate box being dragged by its header over another box to swap them](/shots/guide/tiles-drag-swap.webp)

## Expand one box

[[⌘⇧E]], a double-click on the header, or the expand button makes one box cover the whole tiling area. The others keep their places behind it. Again, or [[⌥⌘A]], puts it back. Want one mate right above the bar and nothing else? That's [focus mode](/docs/focus-mode/).

![One mate box expanded over the whole area above the input bar](/shots/guide/tiles-expanded.webp)

## Keys

| Keys | Do |
| --- | --- |
| [[⌘`]] | Focus the next open box. |
| [[⌘W]] / [[⌘M]] | Hide the focused box. The mate keeps working. |
| [[⌘⇧W]] or [[⌥]]-click `×` | Close the mate (asks once, then it saves its memory). |
| [[⌘J]] | Move the keyboard into the addressed mate's box; arrows, Page Up/Down and Space scroll. Again to come back. |
| [[⌘L]] | Back to the input bar. |

## Screens and desktops

Boxes are ordinary windows. Each screen tiles its own boxes, and each box lives on one macOS desktop.

- Drag a header to another screen and the box joins that screen's tiling.
- Move a box to another desktop with Mission Control; it gives its space back where it was.
- [[⌥Space]] (or clicking any box) brings every box on this desktop forward.
- **Keep mates on top** in the menu bar menu makes boxes, the bar and its pill float over every app. Off by default.
- Boxes reopen on the screen they were last on. An unplugged screen's boxes move to the bar's screen.
