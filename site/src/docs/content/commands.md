---
title: Commands and palette
description: Slash commands in the input bar, Claude Code's own commands, plugin commands, and the ⌘K command palette.
---

## Slash commands

A line that starts with `/` is a command, not a message, as in Claude Code. Typing `/` opens a list of every command; after the name it offers the arguments. A short note above the bar says what happened.

| Command | Does |
| --- | --- |
| `/workspace create [name]` | Open the [New workspace](/docs/workspaces/#create-a-workspace) form. |
| `/workspace <n>` | Switch to workspace `n`. |
| `/workspace settings [n]` | Open its settings. |
| `/workspace remove <n>` | Remove it; its mates move to 1. |
| `/model opus\|sonnet\|haiku\|default` | Switch the addressed mate's model. Also `codex`, `gemini`… |
| `/stop` | Stop the addressed mate's turn, like [[⌘.]]. |
| `/rename <name>` | Rename the addressed mate. `/rename -` takes the name away. |
| `/branch <name>` | One branch across every repository the addressed mate has a worktree of (workspaces with worktrees on). |
| `/helper [model] <task>` | Start a [helper](/docs/helpers/) for the addressed mate. |
| `/settings [tab]` | Open the settings panel. |
| `/plugin` | List [plugins](/docs/plugins/). |
| `/plugin add <source> [plugin]` | Add a Claude Code plugin for every mate. |
| `/plugin remove <name>` | Remove it. |

![The slash menu: /plugin, huddle commands, /goal, /compact, /clear, /context, /btw, /review](/shots/guide/commands-slash.webp)

To send a line that starts with `/` as plain text, start it with `\`:

```text
\/etc/hosts is wrong on the CI box
```

## Claude Code's own commands

The commands each mate's Claude Code session reports are in the list too. The line goes to the addressed mates as typed and Claude Code runs it.

| Command | Does |
| --- | --- |
| `/goal <criteria>` | Keep working across turns until the criteria are met. `/goal` shows it, `/goal clear` drops it. |
| `/compact` | Summarise the conversation to free up context. |
| `/clear` | Start a fresh session. The box keeps its history. |
| `/context` | Show how much of the context window is used. |
| `/btw <question>` | A quick side question that doesn't change the task. |

```text
/goal all tests pass and the PR is open
```

Terminal-only commands (`/login`, `/config`) and ones ttyl has its own of (`/model`) are left out.

## Plugin commands

[Plugins](/docs/plugins/) add their commands and skills as `/<plugin>:<name>`, listed under the built-ins with their argument hints:

```text
/huddle:unslop src/app.ts
```

They go to the addressed mate as typed, and Claude Code runs them.

## The command palette

[[⌘K]] from any ttyl window opens one searchable list of everything the app can do, right over the input bar.

| Section | Actions |
| --- | --- |
| Mates | Talk to a mate, open its box, stop it or archive it; start a new one; the inbox; message every mate. |
| Workspaces | Switch, create or set up a workspace. |
| Windows | Arrange, minimize or cycle boxes. |
| Settings & commands | Every settings tab and every `/` command. Picking a command puts it in the field for its arguments. |

Type to filter: every word has to match, and labels that start with what you typed come first. [[↑]] [[↓]] move, [[⏎]] runs, [[Esc]] or [[⌘K]] closes.

![The ⌘K palette over the input bar](/shots/guide/commands-palette.webp)
