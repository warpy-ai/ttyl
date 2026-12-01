---
title: Workspaces
description: A workspace is a set of mates working on the same thing, in one or more of your directories, with environment variables and a note every mate reads first.
---

## In the title bar

Workspaces are your projects, as many as you like. They sit in the window's title bar, numbered from `1`, in one capsule like tabs. The current one shows its mates' icons full size; the others show theirs small and dimmed. When the row runs out of room, icons fold into `+N`, and a hidden mate that needs you turns its workspace's `+N` amber. With more workspaces than fit, the rest fold into `…` (amber when one of them needs you), and [[⌘K]] finds any workspace by number or name.

![The workspace row in the title bar, with a hover label under it reading #2 code, running, analyzing](/shots/guide/workspaces-row.webp)

New mates start in the workspace you're in: the one you last picked, or the one holding the mate you're talking to. `@name:2` starts a mate in workspace 2.

To talk to a whole workspace, start with `@workspace:2` (or the workspace's name, `@workspace:my-app`): every mate in it gets the message and the replies gather in the huddle, the same way `@all` does for every workspace. With nobody in it yet, the message starts a mate there.

## Switch workspace

Click a workspace's name: its mates' sessions open and tile, and every other session tucks away. The other mates keep working.

```text
/workspace 2              switch to workspace 2
/workspace settings 2     open its settings
```

![Workspace 2 shown: its mates' sessions fill the window above the bar](/shots/guide/workspace-switch.webp)

## Move mates around

Right-click a mate's icon in the title bar and pick **Move to workspace**: any other workspace, or a new one. Moving a mate into a workspace with different directories or variables restarts it there, with its recent conversation.

![A mate's right-click menu: Rename, Minimize, Move to workspace, New workspace, Archive mate](/shots/guide/workspace-move-menu.webp)

## Create a workspace

Type `/workspace create [name]`, or use `+` in workspace settings. The form opens in the window, above the bar.

| Field | What it does |
| --- | --- |
| **Name** | Shown in tooltips and the Move menu. |
| **Directory** | Where its mates work, right in place. Type a path or **Choose…**; ttyl checks whether it exists, whether it's a git checkout, and which `.env` files it has. |
| **More directories** | Other folders or repositories to work across: your [GitHub repositories](/docs/github/) or **Add a folder…**. Type to filter, [[↑]] [[↓]] and [[⏎]] to pick. |
| **Each mate in its own git worktree** | Off by default. See below. |
| **Environment** | `KEY` / value rows. |
| **Context** | Markdown every mate here reads before anything else. |

[[⌘⏎]] creates it and switches to it. ttyl picks its number, never one a removed workspace had. [[Esc]] cancels.

![The New workspace form: name, folder, the repository list, environment and context](/shots/guide/new-workspace.webp)

### Your directories, as they are

ttyl works locally: mates work **right in your directories**. Their sessions start in the first one and reach the others beside it, so one directory is a project and two or more make a workspace that spans repositories.

Tick **Each mate in its own git worktree** to give every mate its own worktree of each repository instead, so mates never step on each other's work or on your checkout. The [coding team](#a-coding-team-per-workspace) turns it on. Clean worktrees are removed when the mate is archived.

### Bring your .env

When the folder has `.env` files, **Import .env** reads one in (a menu when there are several; `.env` first, examples last). `export`, quotes and comments are understood; a key already there takes the new value. Pasting `KEY=value` lines into a name field splits them into rows. Values stay hidden as dots until you click the eye.

```sh title=".env"
export DATABASE_URL="postgres://localhost/app"
STRIPE_KEY=sk_test_...   # comments are fine
```

![Three variables imported from .env, shown as dots](/shots/guide/new-workspace-env.webp)

## Workspace settings

Right-click a workspace's name, or **Workspaces…** in the menu bar menu. Its settings open in the Settings sheet, with a tab per workspace and the same fields as the form.

- **Directory** empty: each mate works in its own folder.
- **Environment** values are write-only: a saved one shows as dots, typing replaces it, `×` removes it. They're stored in `<data>/workspaces/<n>.env` with mode `0600`, never in the database.
- **Remove** moves the workspace's mates to workspace 1. Workspace 1 always exists.
- **Cleanup** shows what ttyl tidied last. Once a day it removes the worktrees archived mates left behind (their submodule checkouts go with them) and deletes the branches they cut once every commit on them is pushed. Anything with uncommitted or unpushed work is kept and listed here instead. **Clean up now** runs it at once. Mates in the roster are never touched.

![The workspace settings in the Settings sheet](/shots/guide/workspace-settings.webp)

## A coding team per workspace

The **Coding team** section of a workspace's settings sets up [pm, eng and review](/docs/coding-team/) there. They work in the workspace's repositories, show up in the title bar with its other mates, and keep their runs and weekday triage to this workspace. Another workspace can have a team of its own.

## What saving does

A new folder, repository or variable needs a fresh session, so ttyl restarts mates where it safely can:

- Idle mates restart straight away, keeping their last 20 messages.
- Busy mates finish what they're doing and pick the change up on their next restart. The panel says which.
- A new **context** note reaches every mate without a restart.

> [!WARNING]
> Variables starting with `TTYL_`, `ANTHROPIC_` or `CLAUDE_`, and `HOME`, `PATH`, `USER` and `SHELL`, are refused, so a workspace can't change how mates sign in to Claude. Names must be `UPPER_SNAKE`.

## From the API

Workspaces are plain rows in ttyld. Over its socket:

```http
GET    /v1/workspaces          every workspace with mates or settings
GET    /v1/workspaces/2
PUT    /v1/workspaces/2        {"name","dir","repos","env","context"}
DELETE /v1/workspaces/2        moves its mates to 1
PATCH  /v1/mates/:id           {"workspace": 2}
POST   /v1/workspaces/2/team   set up a coding team here
DELETE /v1/workspaces/2/team   take it out; its mates stay open
```
