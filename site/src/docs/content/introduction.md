---
title: Introduction
description: ttyl puts a crew of coding agents on your desktop (Claude Code, Codex, Gemini CLI, Cursor, OpenCode and more), each one a "mate" you can talk to from a single input bar, by typing or by voice.
---

ttyl (*talk to you later*) is a desktop app for macOS, Windows and Linux: one window, like a terminal multiplexer where every session is a mate. Every conversation is a **mate**: a real coding agent session running on your own machine, with its own session in the window, its own status and its own number. You talk to one mate, several, or all of them from one input bar along the bottom of the window, and they keep working while you do something else.

A mate can run on any of the coding agents you already pay for, and one crew can mix them:

| Agent | Maker | Pick it with |
| --- | --- | --- |
| Claude Code (default) | Anthropic | `/model opus`, `sonnet`, `haiku` |
| Codex | OpenAI | `/model codex` |
| Antigravity | Google | `/model antigravity` |
| Gemini CLI | Google | `/model gemini` |
| Cursor | Anysphere | `/model cursor` |
| OpenCode | SST | `/model opencode` |
| GitHub Copilot | GitHub | `/model copilot` |
| Goose | Block | `/model goose` |
| Qwen Code | Alibaba | `/model qwen` |
| Kimi Code | Moonshot AI | `/model kimi` |

Each agent runs on your own subscription, signed in once with its own CLI. See [models and agents](/docs/models-and-agents/#other-agents).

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

A mate is one coding agent session plus a little identity: a number from `1` to `9`, a name it suggests for itself (`invoices`, `tray-repro`), a tint, and a status you can read at a glance.

| Status | What it means |
| --- | --- |
| `running` | Working on a turn. The icon's border fills and empties. |
| `waiting` | Idle, ready for you. |
| `ask` | Needs a yes, an answer or a merge. The ring breathes amber. |
| `stalled` | No progress for a while. A hollow ring. |
| `error` | Something failed. A red badge. |

Claude mates run through the official Claude Agent SDK, driving the `claude` binary you already have installed and signed in with `claude auth login`. Codex mates run through `codex app-server`, and the others through the Agent Client Protocol, each on its own CLI and its own sign-in. There is no terminal window to babysit, and ttyl never reads, copies or stores any agent's credentials.

## The pieces

- **[Input bar](/docs/input-bar/)**: one field for every mate. `@name`, `⌘1`–`⌘9`, `@all` or a leading `name,` decide who hears you.
- **[Sessions](/docs/boxes-and-tiling/)**: one per open mate, with its conversation and a side panel for terminals, files and pull requests. They tile themselves side by side and never overlap.
- **[Workspaces](/docs/workspaces/)**: numbered groups of mates in the title bar, each working in your own directories, with an environment and a context note.
- **[Inbox](/docs/inbox/)**: [[⌘B]] or [[⌘0]] sorts every mate into *Needs you*, *Working*, *Later* and *Settled*.
- **[Helpers](/docs/helpers/)**: mates that other mates start for part of their work, shown in a side panel.
- **[Profiles](/docs/profiles/)**: the folder a mate runs in: persona, memory, skills, connectors and permissions as plain files.
- **[Plugins](/docs/plugins/)**, **[integrations](/docs/integrations/)** and **[routines](/docs/routines/)**: what mates can use, and when they run without you.

## Where to go next

1. [Install ttyl](/docs/installation/) and run first-run setup.
2. Follow the [quick start](/docs/quick-start/) to start your first mates.
3. Keep the [keyboard shortcuts](/docs/keyboard-shortcuts/) open in a tab. Press [[⌘K]] here any time to search the docs.

> [!NOTE]
> ttyl is not affiliated with Anthropic, OpenAI, Google or any other agent maker. Every agent runs unmodified and signed in by you; see [privacy and safety](/docs/privacy-and-safety/).
