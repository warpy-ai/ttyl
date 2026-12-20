---
title: Why ttyl: a crew, not a cockpit
description: What ttyl is, why it exists, and where it sits among the IDEs, agent control rooms and AI companions fighting over how we work with coding agents.
date: 2026-12-02
author: Lucas Oliveira
---

Coding agents got good enough to hand work to. Not "autocomplete the next line" good: "take this issue, find the bug, write the test, open the PR" good. Once that happened, the hard part of my day stopped being typing code. It became keeping track of five agents at once: which one finished, which one is stuck, which one is waiting on a yes from me, and which one I forgot about an hour ago.

Every tool I tried answered that question the same way: give me another screen to watch. ttyl is my attempt at a different answer. Hand it off, and hear back later.

## What ttyl is {#what-ttyl-is}

ttyl (*talk to you later*) is an open-source desktop app (macOS, Windows and Linux) that turns your coding agents into a crew. Every conversation is a **mate**: a real agent session running on your own machine, with a name, a number, a tint and a status you can read at a glance.

- **One input bar for everyone.** `@code fix the flaky test`, `⌘2 run it again`, `@all how is everyone doing?`. Who hears you is part of the sentence.
- **Status, not transcripts.** Each mate is `running`, `waiting`, `ask`, `stalled` or `error`. The [inbox](/docs/inbox/) sorts them into *Needs you*, *Working*, *Later* and *Settled*, so you look at the ones that need you and ignore the rest.
- **Asks, with a real yes.** Mates do reversible, local work on their own. Anything that sends, deletes, pushes or spends waits for you, and approving takes [[⌘ ⏎]] so finishing a sentence can't accept one by accident.
- **Voice.** Push-to-talk or open mic, transcribed locally by Whisper. Nothing you say leaves the Mac to be understood.
- **The agents you already pay for.** A mate can run Claude Code, Codex, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code, Kimi Code or Antigravity, and one crew can mix them. Each one is the unmodified CLI, signed in by you. ttyl never reads, copies or stores their credentials.
- **A coding team, if you want one.** Three mates, [pm, eng and review](/docs/coding-team/), take an issue to a pull request. You touch the merge.

Here is what that looks like, in about a minute:

```figure crew-replay
```

It is free, Apache 2.0, and it runs on your Mac. There is no ttyl cloud in the middle.

## The agent wars, roughly {#the-agent-wars}

Everyone building in this space agrees that agents are the future of programming. They disagree about where you, the human, should sit. I see three camps.

**The IDE camp.** The agent lives inside the editor. Cursor made this famous, and now every editor has a chat panel and an agent mode. This is the cockpit model: you sit in front of the code, the agent sits next to you, and you both look at the same file. It is great when you want to be in the code. It is a strange fit when you have four agents working on four different things and you are in a meeting.

**The control-room camp.** The newer wave runs many agents in parallel, each in its own worktree, with a dashboard of sessions: the Claude Code and Codex desktop apps, Conductor, Orca, t3code, herdr and others. These are good at orchestration. They start agents, isolate them, show diffs and help you merge. But they are still screens of transcripts. To know what is going on, you go and look.

**The companion camp.** On the other side are persistent assistants with a name, a face and a memory, that live where you chat: xAI's Grok Bot, Hermes Agent, OpenClaw. They feel like someone. They message you, remember you and show up in Slack. But they mostly run in someone else's cloud, on that company's model, and they are not the coding CLIs you already set up on your machine.

There is also a fourth, quieter fight underneath all three: each model lab would like you to use only its own agent, in its own app.

## Two questions {#two-questions}

When we mapped about twenty of these tools, two questions sorted them better than any feature list:

1. **Orchestration.** How well does it run many agents at once? Separate worktrees, handing work between agents, routing a message to one, some or all, a merge you approve.
2. **Presence.** Does it feel like a crew you can talk to, or a tool you operate? Names, status you can read without opening anything, voice, asks that find you at the right time, memory.

```figure where-ttyl-sits
```

IDEs and control rooms are strong on orchestration and weak on presence. Companions are the opposite. ttyl was built for the top-right corner from day one: the orchestration of a control room, with mates that behave like colleagues.

That corner is getting busier, and that is a good sign. Companions are learning to code, and control rooms are learning to have a personality. So being there is not the whole argument. What makes ttyl different is *how* it gets there.

## What we're betting on {#what-were-betting-on}

**Your agents, not ours.** ttyl doesn't ship a model or an agent. It runs the agents you already chose and already pay for, each signed in with its own CLI. When a better agent shows up next month, it becomes one more option in `/model`, not a reason to switch apps.

**Your machine.** Mates run on your Mac, in your directories, with your tools. Profiles, memory, skills and routines are plain files you can read and version. Speech is transcribed locally.

**Open source.** Apache 2.0, from the daemon to the website you're reading. As far as we can tell, ttyl is the only open-source, local, multi-agent tool in that top-right corner.

**Attention is the scarce thing.** The point isn't to watch more agents. It's to watch *fewer* of them, and to trust that the one that needs you will say so.

## What ttyl is not {#what-ttyl-is-not}

- **Not an IDE.** A session has terminals and Neovim in tabs because sometimes you want to look, but ttyl is not trying to replace your editor.
- **Not a model or a cloud.** No tokens go through us. Your agents talk to their own providers, the same way they do in your terminal.
- **Not a chat-app bot.** Your mates live on your Mac, not in a Telegram or Slack channel. Phone access goes over your own Tailscale, to your own Mac.
- **Not a fleet manager.** ttyl is built for a crew you can know by name, not for a hundred headless agents.

## Where it falls short today {#where-it-falls-short}

Being honest about the gaps: the iPhone app is on its way, though pairing works in the desktop app today. Windows and Linux builds are newer than the macOS one and not signed yet. Claude mates are the most complete; the other agents get the same input bar, status and asks, but fewer of the extras. It's early software, and it moves fast.

## Why "talk to you later" {#why-the-name}

Because that's the whole interaction. You say what you want, to one mate or to everyone, and you go do something else. They work, they ask when they need to, and they tell you when it's done.

If that's how you'd like to work with agents, [get ttyl](/#start), read the [docs](/docs/), or come build it with us on [GitHub](https://github.com/warpy-ai/ttyl). This blog is where we'll write about what we ship, what we learn and what we change our minds about.

Talk to you later.
