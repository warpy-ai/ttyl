---
title: Profiles and memory
description: A profile is a folder of plain files that decides who a mate is: persona, memory, skills, connectors and permissions.
---

## What a profile is

Claude Code loads everything a mate knows from its profile's folder, so a profile is just files you can read, edit and version. Many mates can run in the same profile at once.

```text
~/ttyl/profiles/research/
  CLAUDE.md               persona, rules, and an index of memory files
  ttyl.json               {"mode": "subscription" | "api_key", "model"?}
  memory/                 notes mates write and reread
  .claude/settings.json   permission allow and deny lists, sandbox settings
  .claude/skills/         skills this profile can use
  .mcp.json               connectors (MCP servers)
  .env                    API key, for api-key mode only (0600)
  workspaces/<mate-id>/   scratch space and worktrees, one per mate
```

ttyl installs two on first run: `default` (general chat, web search, notes) and `code` (repo checkouts, tests, PR drafts, with Claude Code's sandbox on).

## Manage profiles

In the app: **Profiles…** in the menu bar menu, or **Settings › Profiles**. A new profile copies another's persona, skills, connectors and settings, never its memory or tokens.

```sh
ttyl profiles                          # list
ttyl profiles new work --from code     # copy persona, skills, connectors (not memory)
ttyl profiles rm old                   # move it to the trash folder
ttyl move research work                # restart mate "research" in profile "work"
```

## Persona and spice

The profile's `CLAUDE.md` sets who its mates are. Mates are useful first, brief, opinionated and allowed one dry line of wit, never at your expense. The `spice` level tunes that:

| Level | Name | What changes |
| --- | --- | --- |
| 0 | Plain | No humour. Neutral and short. Good for work profiles. |
| 1 | Warm | Friendly, the occasional light touch. |
| 2 | Witty | Default. One dry line when the mood allows. |
| 3 | Unhinged-lite | Roasts your code (affectionately). Never for profiles that touch other people. |

Change it mid-conversation: `dial it down`, `spice 3` or `be boring` sets it for that mate until it's archived.

## Memory

Memory belongs to the profile, so what one mate learns the next one knows.

- **Remembered**: lasting facts about you and your work (people, projects, preferences, decisions and why), and corrections, so no mate repeats a mistake.
- **Never remembered**: secrets, tokens, anything you mark private, one-off task details.
- Each write shows a small `noted` chip in the box. Hover to see what was noted; click to open the file.
- Archiving a mate gives it one last turn to save anything lasting.
- `forget that` or `forget what you know about X` removes the entry and says what was removed.

Memory is plain Markdown in `memory/`, one file per subject, indexed from `CLAUDE.md`.

> [!TIP]
> ttyld commits `~/ttyl/profiles` to a local git repository every night (after 03:00), so you can review or roll back what mates learned. `.env` files and workspaces are ignored, so keys never enter history.

```sh
cd ~/ttyl/profiles && git log --stat -5
```

## Permissions and skills

- `.claude/settings.json` holds Claude Code's allow and deny lists. Read-only tools and named test commands are allowed; writes outside the mate's folder, network calls that send data and git pushes need [your approval](/docs/answering-asks/).
- `.claude/skills/` holds standard Claude Code skills.
- `.mcp.json` lists connectors. ttyld passes them to each session, so they load without Claude Code's project-approval prompt. Built-in services are [integrations](/docs/integrations/); shared commands and agents are [plugins](/docs/plugins/).

## Plan or API key

Every mate runs headless through the Claude Agent SDK. A profile's mode decides how it signs in:

| | Subscription (default) | API key |
| --- | --- | --- |
| Runs | Your installed `claude`, on the login from `claude auth login` | The SDK's own Claude Code |
| Billing | Your plan's usage limits | Per token on your Console organization |
| Key | – | `ANTHROPIC_API_KEY` in the profile's `.env` |

```sh
ttyl profiles mode work api-key          # or: subscription
printf 'ANTHROPIC_API_KEY=sk-ant-...\n' > ~/ttyl/profiles/work/.env
chmod 600 ~/ttyl/profiles/work/.env
```

You can switch it in **Settings › Profiles** too. ttyld only checks that the key file exists; it never reads the key, the nightly snapshot never commits it, and a profile copy never takes it.
