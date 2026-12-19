---
title: A Claude Code desktop app: what ttyl adds to the CLI
description: ttyl is a desktop app that runs the Claude Code you already have, unmodified, and adds a crew of mates, one input bar, a router, a crew map and phone access. What it adds, what it doesn't change, and who it is for.
date: 2026-12-19
author: Lucas Oliveira
---

If you use Claude Code, you already have the part that matters: the agent. ttyl does not replace it. It is a desktop app for macOS, Windows and Linux that runs the `claude` you have installed and signed in with `claude auth login`, through the Claude Agent SDK, and puts it in a window with a few other things around it.

This page is about those other things. It is not a review of the Claude Code CLI, which does what Anthropic says it does.

## What stays the same {#what-stays-the-same}

- **Claude Code is the agent.** ttyl drives your own `claude` binary. It ships no model and no agent of its own.
- **Your subscription.** You sign in once with Claude Code. ttyl never reads, copies or stores credentials.
- **Your machine.** Sessions run on your machine, in your directories.
- **Free and open source.** Apache 2.0. There is no ttyl cloud in the middle.

## What ttyl adds {#what-ttyl-adds}

**A crew, not one session.** Every conversation is a *mate*: a Claude Code session with a number, a name, a tint and a status (`running`, `waiting`, `ask`, `stalled`, `error`). You can have several at once, in one window, tiled side by side. The [inbox](/docs/inbox/) sorts them into *Needs you*, *Working*, *Later* and *Settled*.

**One input bar.** `@code fix the flaky test`, `⌘2 run it again`, `@all how is everyone doing?`. Who hears you is part of the sentence. See the [input bar](/docs/input-bar/).

**A router.** Type into a project without naming anyone and a few fixed rules, then one short call to an agent, decide who hears you, or whether to start a new mate. [How it decides](/blog/the-router/), including how it fails and how to undo it.

**A crew map.** In a [coding-team](/docs/coding-team/) workspace, a crew map names the stages (triage, implement and review by default), who works each one and where work goes next, and the Crew view shows runs moving through them. Crew is on by default; Settings has the switch.

**Asks that find you.** A mate that needs a yes, an answer or a merge outlines its tab in amber. Approving takes [[⌘ ⏎]], so finishing a sentence can't accept one by accident.

**Voice.** Push-to-talk or open mic, transcribed locally with Whisper.

**Your phone.** Pair a phone over Tailscale to read your mates and answer their asks while you are away from your computer. It is off until you turn it on. See [phone access](/docs/phone/).

**Other agents in the same crew.** Codex, Gemini CLI, Cursor, OpenCode and more run as mates beside Claude Code, each on its own CLI and sign-in. You can ignore this and use only Claude Code.

## What ttyl does not do {#what-it-does-not}

- It does not change how Claude Code works inside a session. Anything Claude Code can do on its own, a Claude mate does the same way.
- It is a desktop app, not a terminal program. If you want your agents in a terminal, you will not get that from ttyl; look at a multiplexer such as [herdr](/blog/herdr-alternative/).
- The iPhone app is not out yet; phone pairing and the phone API are in the desktop app today.
- It is beta software.

## Who it is for {#who-it-is-for}

If you run one Claude Code session at a time in one terminal and that works for you, you may not need this. If you keep losing track of which of several agents finished, got stuck or is waiting on you, that is the problem ttyl is built for: hand it off, and hear back later.

[Download ttyl](/download/) or read the [introduction](/docs/introduction/).

> ttyl is not affiliated with Anthropic. Claude Code is Anthropic's product; ttyl runs it unmodified.
