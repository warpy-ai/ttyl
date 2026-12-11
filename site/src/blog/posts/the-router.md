---
title: How the router decides who hears you
description: What happens when you type into a project without naming a mate: the fixed rules, the one quick call, the five answers it can give, how it fails, and how to undo it.
date: 2026-12-08
author: Lucas Oliveira
---

I don't want to remember which mate was working on what. I want to type into the project, "the bar still snaps back on my second screen", and have it reach whoever has been working on the bar.

A router that guesses wrong is worse than no router, though. So this is how ours works, how it fails, and what you can do when it's wrong.

## Rules first {#rules-first}

Most messages don't need a model. When you send a message to a project, ttyl checks a handful of fixed rules, in order:

1. You **@mentioned** a mate, or named one mid-sentence.
2. The message **starts with a name**: `eng, run the tests again`.
3. The input bar has a **sticky target**, the mate you were last talking to.
4. The project has **only one mate** open. It hears you.

A project with no open mate starts one. All of this is free and instant. Only a message that no rule could place goes to the router.

## One quick call {#the-call}

The router is one short call to an agent, built like a form with four parts:

- **The roster.** Every mate in the project, with its role and its sessions: the current one first, then earlier ones, each as title and outcome.
- **The recall hits.** A keyword search over every mate's memory and every session in the project, best match first. It is plain keyword search on purpose: when we tested it, nothing showed that embeddings would do better, and it needs no model download.
- **Backlog sessions** that recall found for this message, if any, so a message can continue imported work.
- **The message**, cut to 2,000 characters.

The whole prompt is capped at 8 KB. When it's too big, the weakest backlog sessions go first, then the oldest sessions, then the weakest recall hits.

The answer is one JSON object, parsed once. It can be one of five things:

```figure router-flow
```

Which agent makes the call is up to you. On **Auto**, ttyl uses Claude's fastest model when Claude is installed, otherwise another installed agent whose quick calls leave no history in your own sessions, otherwise the project lead's agent. We measured ten cold calls each: Claude on Haiku answered in 2.5 seconds at the median and 4.0 at the slowest, Antigravity in 7.6 and 8.7. The router waits at most 10 seconds.

## What the data said {#what-the-data-said}

Before building it I measured what routing even looks like, on my own Claude Code history: 2,870 prompts in 395 conversations across 28 projects. Within its project, each prompt went to:

| Where the prompt went | Share |
| --- | ---: |
| Same conversation as the previous prompt | 70.4% |
| A new conversation | 13.8% |
| A parallel conversation, active in the last 6 hours | 13.5% |
| An older conversation, resumed | 2.4% |

That's why the prompt tells the router to **keep the current session** unless the message belongs to a listed earlier one, or is new work. Most of the time, the right answer is "the same one".

The other 30% is where routing gets hard: new work, a parallel conversation, an older one. For a prompt that went to a parallel or resumed conversation, picking one at random would be right about 5% of the time. Searching over each conversation's earlier prompts found it 28% of the time. That is better, and it is not good enough to skip the model. This is one person's history, and a proxy for ttyl's own routes. I did not measure whether the model call beats the rules; ttyl stores every route so we can.

## When it's wrong {#when-its-wrong}

Every route is stored: the rule that placed it, the router's decision, its reason, how long the call took, and which agent and model made it. A route is `deciding`, then `delivered`.

- **Undo** takes the message back, as long as the mate hasn't answered. Once it has, undo is refused: the reply already exists.
- **Reassign** gives the message to another mate. If the router had picked up a backlog session for it, that session goes along with it. An undo, on the other hand, puts the session back in the backlog.
- **Failure** never loses the message. An answer that isn't JSON, a mate or session that doesn't exist, an error, a missed deadline: the message goes to the mate you messaged last in that project, or to the **lead** if you haven't messaged one, with the reason shown next to it.

The lead is the mate you picked, or the project's first mate.

## Proposing a mate {#proposing-a-mate}

The fifth answer is the interesting one: `new_mate`, with a name and a role. The prompt only allows it when no mate's role or memory covers the message.

The message then **waits** with no mate. You can accept, and the new mate starts with the message. You can give the message to a mate that already exists, or put it back. Nothing starts without you.

Mates can trigger the same thing: when a mate hands work to a name that nobody has, that handoff waits as a proposal from that mate.

## Where it falls short today {#where-it-falls-short}

- **We haven't proven it beats the rules.** The data above says the easy cases are easy. How well the model does on the hard 30% is what the stored routes are for.
- **It doesn't learn from your corrections yet.** Undo and reassign are saved, but nothing feeds them back in.
- **It routes to a mate, not to a slot.** A mate runs one session at a time today.

## Where this goes {#where-this-goes}

Plans, not features. Two things would change what the router does. When a mate can run **several sessions at once**, the question becomes "which mate, and which of its running sessions", and the router should answer both. And if the database records what each session touched, the router can use more than titles: "this message mentions `Bar.tsx`, and these two sessions touched it."

The first part is in [the post on sessions](/blog/your-old-sessions/). If you try the router, tell us which routes you undo. Those are the ones we most want to see.
