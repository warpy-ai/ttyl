---
title: Your old sessions, a new crew
description: How ttyl finds the agent sessions you already have, keeps them in a backlog, hands them to mates, and proposes the mates a project needs.
date: 2026-12-08
author: Lucas Oliveira
---

By the time you try a tool like ttyl, you already have weeks of work sitting in other tools. Claude Code sessions, Codex threads, a few Gemini CLI chats, each one in a folder on your disk, each one holding a decision or half a refactor you'd rather not explain again.

Starting a crew from nothing would throw all of that away. So the first thing ttyl can do is go and find it. This post is how that works: how we import sessions, how a session ends up with a mate, and how ttyl proposes the mates a project needs.

## Finding what you already have {#finding-your-sessions}

The scan reads the session files that Claude Code, Codex and Gemini CLI already keep on your Mac, **in place**. For agents that speak the Agent Client Protocol it asks the agent itself, with `session/list`. Nothing is copied out of those folders, and the scan never reads the account ids some of those files carry.

Every session records the folder it ran in. ttyl walks up from that folder to the nearest `.git`, and that checkout is the project. A linked worktree counts toward the checkout it was made from, so five worktrees of one repo are one project, not five. We never run `git` to find this out; we read `.git` directly.

You see the candidates, tick the ones you want, and the import runs in the background:

```figure import-flow
```

An import only looks at the last 30 days, takes at most the newest 100 conversations per project, and keeps the latest 200 messages of each. Every session is saved in its own transaction, so an import you interrupt picks up where it stopped. Importing twice refreshes what changed and skips the rest.

## The backlog {#the-backlog}

An imported session belongs to nobody yet. It sits in the project's **backlog** with its history and a note of where it came from: which agent, which folder, when it was last active outside ttyl.

The history is stored, but it doesn't show up in any mate's box, unread count or inbox. It isn't anyone's conversation. It is still searchable: the recall index that mates use to find who knows what covers backlog sessions too, which is what lets the [router](/blog/the-router/) find a backlog session when a message continues its work.

One rule we're strict about: ttyl never imports its own sessions back in. Every session id that one of ttyl's workers made is remembered, so the next scan can't mistake it for yours.

## Giving a session to a mate {#assigning-sessions}

A mate **picks up** a backlog session when you drag it onto the mate, or when the router decides a message continues it. Either way, a mate runs one session at a time, so the pickup waits for the mate to be idle, then the mate wraps up the session it was in and moves into the new one.

How it continues depends on what's possible:

- **Same agent, same folder, quiet transcript.** The mate resumes the agent's own conversation, in the folder it ran in. "Quiet" means nobody has written to the transcript for 10 minutes. That is how we make sure you and a mate never write to one file at once.
- **Anything else.** A Codex session given to a Claude mate, a folder that no longer exists, a transcript still being written. The mate gets the history and a short brief instead of a native resume. It reads the same story, it just isn't the same conversation.

Changed your mind? **Reassign** gives a session, with its whole history, to another mate. If the session is its mate's current one, that mate wraps it up and clears first, and the move waits for it.

```figure assign-replay
```

## A project with no mates {#proposing-mates}

The first import into a project is the awkward one: lots of history, nobody to hand it to. When a project has no open mate and at least five sessions with a title, ttyl makes **one** quick call. It reads the project's name and its newest session titles, and answers with one to three mates, each with a short name and a role of three to eight words, named after an area those sessions keep coming back to.

Each one waits as an **offer**. You accept or decline them one by one. Nothing starts until you say so, and an answer that doesn't parse, an error or a missed deadline just means no offers; the import tells you why.

```figure offer-team
```

An accepted mate starts with nothing to do and a role. The backlog is still there, ready for the first message to find the right session.

## Where it falls short today {#where-it-falls-short}

- **Thirty days, a hundred conversations.** Older history stays where it is. These are limits we chose to keep imports fast.
- **Resuming is picky.** A native resume needs the same agent, the same folder and a quiet transcript. A Claude mate also needs to be on your own plan, so it can reach the transcript.
- **One session at a time.** A mate has one current session. The others wait in its list. That is the part I want to change.
- **macOS only,** like the rest of ttyl.

## Where this goes {#where-this-goes}

These are plans, not features that exist today.

Sessions already live in a real table in ttyl's database, with states, runs, a backlog and an owner. The next step is to treat that table as the project's memory of its own work: a mate running **several sessions in parallel** instead of one at a time, and a record of what each session touched, so you can ask which session changed a file, or what is running on a branch.

That also means rethinking worktrees, because one checkout per mate stops making sense when a mate has three sessions open. That is a separate piece of work, and I'm still exploring it.

If you want to try the import today, [get ttyl](/#start) and open a project you've worked on with another agent. Next up: [how the router decides who hears you](/blog/the-router/).
