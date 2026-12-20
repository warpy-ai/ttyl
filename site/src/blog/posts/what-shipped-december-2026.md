---
title: What shipped in December 2026
description: The crew map and its views, lanes, the router panel, run scoring, hosts, and Windows and Linux builds: what changed in ttyl from December 1 to 19, in plain words.
date: 2026-12-19
author: Lucas Oliveira
---

ttyl shipped 31 beta releases between December 1 and 19. The latest is `0.1.3-beta.8`. This is what changed for you, grouped by what you will notice. Every item is in the app today; the release notes have the full list.

## A crew map {#crew-map}

A coding team is three mates, pm, eng and review, that take an issue to a pull request. This month ttyl got a **crew map** behind it: a map that names the stages, the role that works each one and where work goes next.

- The **Crew tab** shows it four ways: a **Graph** of the stages with live run counts, a **Stream** of what is happening, a **Feed** for each mate, and a **Lanes** view of runs in progress.
- A **full view** opens a run's detail, and **Settings › Workspaces › Crew map** edits the map.
- Work waits in **stage queues** with priority, and a claim on a task is **leased**, so two mates do not take the same one.
- Crew is on by default now. Settings keeps the switch.

## The router panel {#router}

Type into a project without naming a mate and the router picks who hears you. This month it got its own panel and chat.

- A **router chat** per workspace, open by default when Crew is on. Close it and it stays closed.
- **Talk chips and a strip** on each mate's panel, and a **bounce limit** so a message does not go back and forth forever.
- Attachments work in the router chat.

How it decides is in [how the router decides who hears you](/blog/the-router/).

## Scoring {#scoring}

Finished runs are now **scored**, and the results show in the Crew view. A score uses a **rubric per stage, mate or run**, so review is judged on review work.

## Hosts {#hosts}

Mates can now run on more than one of your machines and show up in one input bar, one inbox and one phone. A mate can move to another host. Hosts are your own machines on your own Tailscale account. See [hosts](/docs/hosts/).

## Windows and Linux {#windows-linux}

Release builds now include:

- a **Windows** installer, `x64` and `arm64`, and a CLI zip;
- on **Linux**, a `.deb`, an `AppImage` and an Arch package, plus CLI tarballs, and ttyld can run as a systemd user service.

They are beta, like the macOS build, and the installers are not signed yet. Download from [ttyl.sh/download](/download/).

## Quieter and faster {#quieter-and-faster}

- A **quiet look**: flat panels, one column, inline status on a running turn.
- A **desktop redesign** with settings in their own window.
- Idle mates **sleep** after five minutes and wake on your next message; a memory-based cap decides how many run at once.
- Cursor and Grok Build sessions can be **imported**.

## What's next {#whats-next}

We are fixing and polishing for the January launch. The iPhone app is not out yet. Tell us what is rough in [an issue](https://github.com/warpy-ai/ttyl/issues).

[Download ttyl](/download/).
