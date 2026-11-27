---
title: Answering asks
description: Approvals, questions and merge cards, how they escalate, and how to answer each from the keyboard.
---

A mate needs you in three ways:

- **An approval**: Claude Code wants to run a tool that needs permission.
- **A question**: the mate chose to ask before going on, often with suggested answers.
- **A merge**: a reviewed pull request is ready (see [coding team](/docs/coding-team/)).

All three put the mate in `ask` and into the inbox's *Needs you* group.

## How it escalates

The signal goes only as far as it needs to, and never steals focus:

1. The icon gets an amber `?` badge and a breathing ring; the menu bar badge count goes up.
2. If the box is open, the card appears in its footer. A minimized box stays minimized.
3. If the box isn't visible, a notification is shown.
4. After 5 minutes with no answer, one reminder. Then it stays quiet; the badge stays.

## The approval card

```text
┌───────────────────────────────────────────────────┐
│ ?  research wants to run a command                │
│    Bash  git push origin feat/receipts            │
│    Push the receipts branch so you can open a PR. │
│                                         [details] │
│    [ Deny  ⌘⌫ ]                [ Allow  ⌘⏎ ]      │
└───────────────────────────────────────────────────┘
```

- The first line is written by ttyl from the tool's category ("wants to run a command", "wants to edit a file outside its workspace", "wants to send data to the internet"), **never from model text**.
- The second line is the tool and its arguments, as plain text. **Details** shows the full input; nothing in it is a link or rendered Markdown.
- The third line, if present, is the mate's own reason, labelled as its words.
- After **Deny**, the bar targets the mate with "Tell research what to do instead…".
- Profiles can require Touch ID for **Allow**.

## The ask strip

When the bar targets one mate that is waiting on you, a strip above the bar shows that one thing, most urgent first: an approval, then a merge, then the suggested answers under its latest question.

![The ask strip above the input bar: inbox wants to use Bash, with ⌘⌫ Deny and ⌘⏎ Allow](/shots/guide/ask-strip.webp)

## Keys

| Keys | Where | Do |
| --- | --- | --- |
| [[⌥1]]–[[⌥9]] | Bar or box | Pick that suggested answer. In a box, plain [[1]]–[[9]] work too. |
| [[⌘⏎]] | Bar (empty field) or box | Allow, or merge. |
| [[⌘⌫]] | Bar (empty field) or box | Deny and say what to do instead, or send the merge back. |

> [!IMPORTANT]
> Plain [[⏎]] never approves anything, and in the bar [[⌘⏎]] and [[⌘⌫]] only answer on an **empty** field. With text in it, [[⌘⏎]] sends that text to the background and [[⌘⌫]] behaves as usual.

## Questions

A question is an ordinary message with up to three suggested answers as chips. Click one (or press its number) to send it. If the mate has a default, a timer chip says so: "I'll go with A in 10 min unless you say otherwise".

## The merge card

```text
┌───────────────────────────────────────────────────┐
│ ⑂  #3 review asks you to merge                    │
│    warpy-ai/ttyl#57 ↗                           │
│    CSV export on the reports page. CI green.      │
│    [ Not yet ]               [ Squash and merge ] │
└───────────────────────────────────────────────────┘
```

**Squash and merge** turns into `Merging…`, then `✓ Merged warpy-ai/ttyl#57 a41c09e`. **Not yet** asks "What should change?" and the note goes back to the mate. If GitHub refuses (a failing required check, say), the card stays with the reason and can be tried again.

When a mate in a [multi-repo workspace](/docs/workspaces/) opened pull requests in several repositories from one branch, the card lists all of them with a green or red dot each and merges them together. If only some are green, you choose: **Merge the green ones now**, **Wait until all are green** (ttyl merges them all the moment the last one goes green) or **Merge all anyway**.

## From elsewhere

- The CLI: `ttyl approvals`, `ttyl allow <id>`, `ttyl deny <id>`, `ttyl team merge <id>`. See [CLI](/docs/cli/).
- A paired [phone](/docs/phone/) can answer approvals, questions and merge cards.
- An [MCP client](/docs/mcp-server/) can answer approvals only if you start it with `--allow-approvals`. Merges never.
