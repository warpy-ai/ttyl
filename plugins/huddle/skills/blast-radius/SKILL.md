---
name: blast-radius
description: Find what a change could break outside its own diff and prove the one fact it is safe because of by running real code. Use for "blast radius of X", "what could this break", or a small diff you don't trust.
---

# Blast radius

Listing callers is not the job; grep does that. The job is the breakage grep won't show.

## Where ttyl breaks out of sight

- The wire: a `ttyl-api` struct read by ttyld, the Tauri shell (`app/src-tauri`), the React app, the channel worker and the iPhone app (`ios/TtylKit`). A rename compiles in one and breaks another.
- Agents: Claude (SDK worker), Codex and ACP mates take different paths through `channel/`. A change tested on one may break the others.
- Persisted state: files in the ttyld data dir written by an older version (`plugins.json`, `skills.json`, sessions). New code must read old files.
- i18n: a new UI string with no `pt-BR` entry.
- Timing: warm pools, pre-warm on open, reconnect after sleep.

## How sure are you

Get each fact the change depends on as far down this list as is cheap, and say where it stopped:

1. You said so. Worthless alone.
2. You pointed at the `file:line`.
3. You walked the failure step by step and it can't happen.
4. You ran a script or test against the real code that fails loudly if you're wrong.
5. You reproduced it in the running app.

## Steps

1. Read the change, including what it now does that the diff doesn't spell out.
2. Find the one fact it is safe because of. Spend your time there.
3. Look where grep stops: the list above, library source at its pinned version, another language reading the same bytes.
4. Prove that fact with a script or test. Paste what it printed.
5. Big or wide change: run **panel** in review mode.

## Report

What it does; the one safety fact, its level and its proof (or "unproven"); risks with `file:line`, likelihood and cost; what you checked and cleared; the cheapest test that would catch the real bug.
