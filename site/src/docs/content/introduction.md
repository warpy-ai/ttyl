---
title: Introduction
description: ttyl puts a crew of Claude Code sessions on your Mac, each one a "mate" you can talk to from a single input bar, by typing or by voice.
---

ttyl (*talk to you later*) is a desktop app for macOS. Every conversation is a **mate**: a real Claude Code session running on your own machine, with its own box on screen, its own status and its own number. You talk to one mate, several, or all of them from one input bar at the bottom of the screen, and they keep working while you do something else.

```text
┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│ #1 research  │ │ #2 code      │ │ #3 review    │   mate boxes, tiled
│ …            │ │ …            │ │ …            │
└──────────────┘ └──────────────┘ └──────────────┘
   ┌────────────────────────────────────────┐ ┌─────────────────┐
   │ @code fix the flaky test         opus  │ │ 1 ●●●   2 ●     │  input bar · workspaces
   └────────────────────────────────────────┘ └─────────────────┘
```

## What a mate is

A mate is one Claude Code session plus a little identity: a number from `1` to `9`, a name it suggests for itself (`invoices`, `tray-repro`), a tint, and a status you can read at a glance.

| Status | What it means |
| --- | --- |
| `running` | Working on a turn. The ring orbits. |
| `waiting` | Idle, ready for you. |
| `ask` | Needs a yes, an answer or a merge. The ring breathes amber. |
| `stalled` | No progress for a while. A hollow ring. |
| `error` | Something failed. A red badge. |

Mates run through the official Claude Agent SDK, driving the `claude` binary you already have installed and signed in with `claude auth login`. There is no terminal window to babysit, and ttyl never reads, copies or stores your Claude credentials.

## The pieces

- **[Input bar](/docs/input-bar/)**: one field for every mate. `@name`, `⌘1`–`⌘9`, `@all` or a leading `name,` decide who hears you.
- **[Boxes](/docs/boxes-and-tiling/)**: one per open mate. They tile themselves above the bar and never overlap.
- **[Workspaces](/docs/workspaces/)**: numbered groups of mates beside the bar, each with its own folder, git worktrees, environment and a context note.
- **[Inbox](/docs/inbox/)**: [[⌘0]] sorts every mate into *Needs you*, *Working*, *Later* and *Settled*.
- **[Helpers](/docs/helpers/)**: mates that other mates start for part of their work, shown in a side panel.
- **[Profiles](/docs/profiles/)**: the folder a mate runs in: persona, memory, skills, connectors and permissions as plain files.
- **[Plugins](/docs/plugins/)**, **[integrations](/docs/integrations/)** and **[routines](/docs/routines/)**: what mates can use, and when they run without you.

## Where to go next

1. [Install ttyl](/docs/installation/) and run first-run setup.
2. Follow the [quick start](/docs/quick-start/) to start your first mates.
3. Keep the [keyboard shortcuts](/docs/keyboard-shortcuts/) open in a tab. Press [[⌘K]] here any time to search the docs.

> [!NOTE]
> ttyl, powered by Claude. ttyl is not affiliated with Anthropic. Claude Code runs unmodified and signed in by you; see [privacy and safety](/docs/privacy-and-safety/).
