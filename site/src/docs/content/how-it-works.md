---
title: How it works
description: The app, the ttyld daemon, one worker per mate, and your own coding agents (Claude Code, Codex, Gemini CLI and more) doing the work.
---

## Architecture

The desktop app only ever talks to `ttyld`, and only the coding agents talk to their providers: Claude Code through the Agent SDK, Codex through `codex app-server`, and Gemini CLI, Cursor, OpenCode and the rest through the Agent Client Protocol. Everything runs on your Mac.

```text
┌────────────────────────── your Mac ───────────────────────────┐
│                                                               │
│  ttyl app (Tauri)          bar, boxes, voice, notifications   │
│      │  Unix socket (0600)                                    │
│      ▼                                                        │
│  ttyld (Rust, launchd)     mates, messages, routing, queue,   │
│      │                     approvals, routines, audit log     │
│      │  local WebSocket (127.0.0.1)                           │
│      ▼                                                        │
│  worker, one per mate      Claude Agent SDK  ─────────────────┼──▶ Anthropic API
│      │                                                        │     (your plan or
│      ▼                                                        │      your API key)
│  your installed `claude`   signed in by you                   │
└───────────────────────────────────────────────────────────────┘
```

| Piece | Where in the repo | Does |
| --- | --- | --- |
| App | `app/` (Tauri shell in `src-tauri`, React UI in `src`) | Menu bar, the one window (workspaces, sessions with terminal tabs, tiling, input bar), voice, notifications. Holds no agent credentials. |
| `ttyld` | `crates/ttyld` | The daemon: mate registry, message store, routing, approvals, scheduler, plugins, integrations, phone access, `ttyl mcp`. |
| Worker | `channel/` | One per mate. Runs the Agent SDK `query()` with the mate tools, relays approvals, reports status. |
| `ttyl` | `crates/ttyld/src/bin/ttyl.rs` | The [CLI](/docs/cli/). |

## A message, end to end

1. You press [[⏎]]. The app sends `POST /v1/messages` with the text and targets.
2. ttyld resolves the targets, stores the message, and queues it if the mate is busy.
3. The mate's worker hands it to its agent session (Claude Code, Codex, Gemini CLI…) as a turn.
4. Tool calls that need permission come back as approvals; the app shows a card.
5. The mate answers with its `reply` tool (or the turn's final text), sets its status as it goes, and ttyld streams it all to the app.

## Mate tools

Beside Claude Code's own tools, each mate gets ttyl's:

| Tool | Does |
| --- | --- |
| `reply`, `send_file` | Answer in the box; send a file as a chip. |
| `set_status` | The status line and note, with an optional emoji badge. |
| `notify` | A time-sensitive heads-up mid-task. Rate limited. |
| `pass` | Seen a group message, nothing to add. |
| `suggest_name` | The one-time "call me …?" chip. |
| `start_helper`, `message_helper`, `close_helper` | [Helpers](/docs/helpers/). |
| `handoff`, `request_merge` | The [coding team](/docs/coding-team/). |
| `start_branch` | One branch across every repository the mate has a worktree of. |
| `show_box`, `read_box` | Open a mate's session in the window; read another mate's conversation. |

## Engines

Every mate runs headless through the Agent SDK worker by default, so there's no terminal, tmux or channel dialog. A profile's [mode](/docs/profiles/#plan-or-api-key) only decides how that worker signs in.

| Engine | How | When |
| --- | --- | --- |
| `sdk` (default) | Agent SDK worker driving your `claude` | Always, unless you opt out. |
| `tmux` | An interactive `claude` per mate in tmux, through `ttyl-channel` | Opt in with `ttyld --engine tmux`. Each new mate asks once, in its terminal, to load the development channel. |
| `manual` | Nothing starts on its own | Developing the plumbing. |

## The session server

`ttyld` is a session server: it owns every mate, and everything else is a client that attaches and detaches. Quitting the app, closing a box or losing the phone's signal never stops a mate.

| Client | Reaches ttyld through |
| --- | --- |
| The desktop app | The Unix socket |
| The `ttyl` CLI and `ttyl mcp` | The Unix socket |
| A paired iPhone | Tailscale, port 37130, with its own device token ([Phone](/docs/phone/)) |

- **Reconnecting.** Every event on `/v1/stream` has a number, and ttyld keeps the last 4,096. A client that drops (a phone in a tunnel, a Mac waking up) reconnects and gets only what it missed; after a ttyld restart it gets a fresh snapshot instead.
- **Restarts.** When ttyld restarts, each mate picks its agent session back up where it left off.
- **Staying awake.** While any mate is running, ttyld keeps the Mac from idle-sleeping, and lets go two minutes after the last one stops.

Coming next, from the [session server spec](https://github.com/warpy-ai/ttyl/blob/main/docs/SESSION-SERVER.md): clients that know who else is attached, a versioned API that describes itself, terminals in a mate's session that any client can attach to and that survive a restart, and the desktop app attaching to ttyld on another machine.

## The API

ttyld's HTTP API on its Unix socket is what the app, the CLI, `ttyl mcp` and a paired phone all use. Changes stream as events (`GET /v1/stream`). See `docs/SPEC.md` in the repository for every route.
