---
title: Skills and plugins
description: Add skills and Claude Code plugins once, for every profile or only some: commands, skills, agents, hooks and MCP servers.
---

A plugin is a standard Claude Code plugin, so one made for Claude Code works in ttyl as it is:

```text
my-plugin/
  .claude-plugin/plugin.json
  commands/      slash commands
  skills/        skills
  agents/        subagents
  hooks/         hooks
  .mcp.json      MCP servers
```

## Add a plugin

From the input bar, **Settings › Skills**, or the CLI. In the Skills tab, paste the source in the search box and press **Look**: ttyl shows what it found before anything is saved. A source can be a folder, a `.zip`, a git URL, a GitHub `…/tree/<ref>/<path>` link, or `owner/repo`:

```text
/plugin add owner/repo
/plugin add ~/code/my-plugin
/plugin add https://github.com/acme/plugins/tree/main/review
/plugin add acme/marketplace review          # a marketplace: name the plugin
/plugin                                      # list
/plugin remove review
```

```sh
ttyl plugin                      # list
ttyl plugin add owner/repo
ttyl plugin add ./my-plugin.zip
ttyl plugin rm my-plugin
```

Adding a name that already exists replaces it, which is how you update a plugin.

![The slash menu listing huddle plugin commands beside /goal and /compact](/shots/guide/commands-slash.webp "Plugin commands join the slash menu as /plugin:name.")

## Single skills

The Skills tab also adds single skills: a `SKILL.md` folder rather than a whole plugin. Paste a link to a folder of skills (for example `anthropics/skills`), pick the ones you want and who gets them (every profile, or only some), and ttyl copies each into those profiles' `.claude/skills/`. A mate calls it as `/<name>`.

ttyl also ships a few starter skills (`/change-review`, `/release-notes`, `/standup`, `/plain-edit`) you can add with one click. **Who…** on an added skill changes which profiles have it. Skills you wrote yourself in a profile's `.claude/skills/` stay as they are.

## How mates load them

- ttyld copies each plugin into `<data>/plugins/<name>/` (without `.git` or symlinks, at most 200 MB, at most 32 plugins), so it keeps working when the download goes away.
- Each mate's worker reads the list before every turn. When it changed, the session restarts and resumes its conversation, so the **next message** already has the new set. No mate restart needed.
- Only ttyl's list is loaded. Plugins you installed in your own Claude Code aren't, so your terminal setup and your mates stay separate.

## Commands and skills

A plugin's commands and skills join the [slash menu](/docs/commands/#plugin-commands) as `/<plugin>:<name>` with their description and argument hint. The line goes to the addressed mate as typed and Claude Code runs it; the result is the reply in that mate's box.

```text
/huddle:unslop src/app.ts
```

Plugins that fan work out to background agents (like huddle's fanout and panel) get [helpers](/docs/helpers/) you can watch and steer.

> [!WARNING]
> Hooks and MCP servers in a plugin run on your Mac. Add plugins you trust. A plugin's tool calls still go through the approval card like any other tool.
