---
title: herdr alternative: ttyl and herdr compared
description: ttyl and herdr both help you run several coding agents at once. herdr is a terminal multiplexer; ttyl is a desktop app for macOS, Windows and Linux built around mates, one input bar and a router. A fair comparison, with the differences stated plainly.
date: 2026-12-19
author: Lucas Oliveira
---

[herdr](https://github.com/herdrdev/herdr) and ttyl solve the same problem: you run several coding agents and you lose track of which one needs you. They solve it in different places. herdr lives in your terminal. ttyl is a desktop app.

This comparison is based on herdr's own README and our docs on the date above. We build ttyl, so read it with that in mind, and check herdr's [docs](https://herdr.dev/docs/) for anything that has changed since.

## The short version {#short-version}

- Pick **herdr** if you work in a terminal, want tmux-style panes, want sessions that keep running after you close the client or lose an SSH connection, or want one binary on a remote machine.
- Pick **ttyl** if you want a desktop window where every agent is a named mate, you talk to them from one input bar, and a router decides who hears a message you did not address.
- They are not exclusive. Both run the coding agents you already have, signed in by you.

## Side by side {#side-by-side}

| | herdr | ttyl |
| --- | --- | --- |
| What it is | Terminal multiplexer for coding agents | Desktop app for macOS, Windows and Linux |
| Where it runs | Your terminal; a Rust binary | A desktop window |
| License | Apache 2.0 | Apache 2.0 |
| Agents | Runs the agent CLIs you use in its panes (Claude Code, Codex, Cursor, OpenCode and others) | Runs Claude Code, Codex, Gemini CLI, Cursor, OpenCode and others as mates, through the Claude Agent SDK, `codex app-server` or the Agent Client Protocol |
| Your credentials | Agents are unmodified | Agents are unmodified; ttyl never reads or stores their credentials |
| Seeing who needs you | Each pane is marked working, blocked or idle | Each mate has a status; an `ask` outlines its tab in amber; the inbox sorts them |
| Talking to agents | You type in the pane of the agent | One input bar: `@name`, `⌘1`–`⌘9`, `@all`, or let the router choose |
| Staying alive when you leave | A background server keeps terminals running when you detach or lose SSH | Mates run in the background on your machine; there is no terminal to detach from |
| Several machines | Local and saved SSH machines in one window | Mates can run on [other hosts](/docs/hosts/): your own machines on your own Tailscale account |
| Agents driving the tool | CLI and socket API; agents can spawn panes and prompt each other | Mates can start [helpers](/docs/helpers/) and hand work to each other in a coding team; there is a [CLI](/docs/cli/) and an [MCP server](/docs/mcp-server/) |
| Pipeline | Not a stated feature | Crew map: stages, roles and where work goes next, for a coding team |
| Voice | Not a stated feature | Push-to-talk or open mic, transcribed locally |
| Phone | Not a stated feature | Pair a phone over Tailscale to read mates and answer asks |
| Platforms | macOS, Linux and Windows (beta), per its README | macOS, Windows and Linux builds on the [download page](/download/); Windows and Linux are in beta |
| Extending | Plugins; a marketplace is announced | [Plugins](/docs/plugins/), [routines](/docs/routines/) and [profiles](/docs/profiles/) |

"Not a stated feature" means we did not find it in herdr's README, not that it is impossible. If we got a row wrong, [open an issue](https://github.com/warpy-ai/ttyl/issues) and we will fix it.

## Where herdr is ahead {#where-herdr-is-ahead}

- **It lives where terminal people already work.** Close the client, reconnect later, keep your layout.
- **Remote work.** Keeping local and SSH machines in one window is a core idea, not an add-on.
- **Small and fast.** One Rust binary, no desktop shell.
- **Keyboard first, mouse too.** tmux-style prefix keys and click-and-drag, both.

## Where ttyl is ahead {#where-ttyl-is-ahead}

- **Presence over panes.** A mate has a name, a number, a status and a conversation. You read the inbox, not a wall of terminals.
- **One input bar and a router.** You say what you want; who hears it is part of the sentence, or the router works it out. See [how the router decides](/blog/the-router/).
- **A coding team.** pm, eng and review mates that take an issue to a pull request, with you touching the merge. See [coding team](/docs/coding-team/).
- **Voice and phone.** Talk to your mates, and answer an ask from your phone.

[Download ttyl](/download/), or read [why ttyl is a crew, not a cockpit](/blog/why-ttyl/).

> ttyl is not affiliated with herdr or any agent maker. Names belong to their owners.
