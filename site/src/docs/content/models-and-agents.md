---
title: Models and agents
description: Pick a model, effort and permission mode per mate, run mates on Codex or other coding agents, and keep an eye on your plan's usage.
---

## Model, effort and permissions

The small mono button at the right of the bar shows the addressed mate's model. Click it for one menu with all three settings.

| Setting | Options | Applies |
| --- | --- | --- |
| **Model** | Default, Opus, Sonnet, Haiku, or another agent | The mate restarts on it with its recent conversation: at once if idle, after its turn if busy. |
| **Effort** | Default, Low, Med, High, XHigh, Max | From the mate's next step. No restart. |
| **Permissions** | Auto (default where the agent has it), Ask first, Accept edits, Plan only | From the mate's next step. No restart. |

![The model menu with Model, Effort (High picked) and Permissions (Plan only picked)](/shots/guide/commands-effort.webp)

- The button shows whatever isn't default: `Opus · high · plan only`.
- With no mate addressed, the menu sets the model of the next new mate.
- **Plan only** reads and plans but changes nothing. **Auto** allows safe actions and asks about the rest. New mates start in Auto on Claude Code, Codex and Antigravity; on other agents, which have no Auto, they start in Ask first. Mates you already have keep the mode they have, and Settings → General sets the default.
- Full access is never offered: the [ask strip](/docs/answering-asks/) is ttyl's safety net.

From the bar or the API:

```text
/model opus
/model default
```

```http
PATCH /v1/mates/3   {"model": "opus"}     "" goes back to the profile's default
```

A profile's default model lives in its `ttyl.json`:

```json title="~/ttyl/profiles/work/ttyl.json"
{ "mode": "subscription", "model": "sonnet" }
```

## Other agents

A mate can run on another coding agent instead of Claude Code. The model menu lists the ones installed on your Mac, each under its maker's icon.

| Model | Runs |
| --- | --- |
| `codex` / `codex/gpt-5.5` | Codex, on its default model or the one named |
| `antigravity` | Antigravity (Google's `agy acp`) |
| `gemini` | Gemini CLI |
| `opencode`, `cursor`, `copilot`, `goose`, `qwen`, `kimi` | OpenCode, Cursor, GitHub Copilot, Goose, Qwen Code, Kimi Code |

```text
/model codex
/helper codex fix the build
```

![The model menu with Claude models, then Codex and Gemini CLI](/shots/guide/commands-agents.webp)

- Each agent uses **its own sign-in**, made once in Terminal (`codex login`, `gemini`…). ttyl never passes your Claude login, an API key, or any `TTYL_`, `ANTHROPIC_` or `CLAUDE_` variable to it.
- Codex runs through `codex app-server`; the others through the Agent Client Protocol.
- Queue, stop, approvals and replies work the same. Steering works on Codex; the others queue.
- Switching a mate to another agent starts a fresh conversation there. The profile's `CLAUDE.md` goes along as instructions.
- For now other agents answer in plain text: no ttyl tools, plugins or connectors yet.

## Usage meter

Your Claude plan's limits, as Claude Code reports them to your mates. It stays out of sight until you need it.

- Once a window is half used, a small ring and `72%` sit left of the model picker, amber when Claude Code says you're getting close.
- Hover for every window: `5-hour: 72% used, resets 20:30`, `Weekly: 41% used, resets Sun 18:45`.
- ttyl never reads your credentials for this. Before a mate has run there's nothing to show, and API-key profiles report nothing.

![The input bar with a 72% usage ring beside the model picker](/shots/guide/commands-usage.webp)

### Send when the limit resets

When a limit is hit, the meter becomes a chip: `● Sends at 20:30`. [[⏎]] then holds the message and ttyl sends it a minute after the reset, whether you're there or not. Queue up the night's work and go to bed.

- A held message shows in the queue as `at 20:30`, with **Send now**, **Edit** and `×`.
- Click the chip to switch to `Limit until 20:30`: messages then go at once and fail as they would.

## Plan or API key

Each [profile](/docs/profiles/#plan-or-api-key) runs its mates on your Claude plan (the default) or on a Console API key, billed per token.
