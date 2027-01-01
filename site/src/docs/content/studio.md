---
title: Studio
description: Look at a game's characters, art, screens and design docs in the side panel, and run its commands, while your mates work on it.
---

Studio is a tab of the [side panel](/docs/boxes-and-tiling/#the-side-panel), in every mate's session and in the Captain's. Open the panel with [[⌥⌘B]] and press [[S]].

The list on the left has everything the game names: [[↑]] [[↓]] or [[K]] [[J]] walk it, and each thing shows on the right as you reach it. Small pixel art grows in whole steps, so it stays sharp; click a picture to see it up close.

## Set up a game

A game shows up once its folder has a `studio.json`. With none there, Studio has one button that asks the mate to write it. It looks like this, with paths relative to the game's folder:

```json
{
  "name": "Pixel Duel",
  "items": [
    { "id": "ember", "name": "Ember", "kind": "Fighters", "path": "art/ember.png", "note": "Fast. Many small hits." },
    { "id": "title", "name": "Title", "kind": "screen", "path": "docs/title.png" },
    { "id": "design", "name": "Game design", "kind": "doc", "path": "docs/design.md" }
  ],
  "commands": [
    { "name": "Play", "run": "godot --path game" },
    { "name": "Test the fighters", "run": "sh test.sh" }
  ]
}
```

- `kind` is the heading an item goes under. `art`, `screen` and `doc` have names of their own; anything else is shown as you wrote it. Leave it out and ttyl goes by the file's type.
- `note` is one line shown above the item.
- A workspace can be one game, or a folder with a game in each folder inside it.
- Pictures show up to 16 MB, and docs up to 2 MB.

## Commands

A command runs in the game's folder, in a terminal tab of its own, when you click it. A mate can't run one from Studio.

## When a mate shows you something

Claude, Codex and ACP mates all have a `studio` tool. With it a mate opens one thing in its own Studio tab, with a line on what changed. It works for any file in the mate's folders, listed or not. It never takes the keyboard, and if you have used the panel during that turn, the tab waits behind a dot.
