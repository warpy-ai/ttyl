---
title: Privacy and safety
description: ttyl never touches your Claude, Codex or other agent credentials, nothing is reachable from the network by default, and anything that changes the outside world waits for your yes.
---

## Your agent sign-ins

A mate runs on Claude Code, Codex, or an agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (Gemini CLI, Cursor, OpenCode, Antigravity and others). The same rules hold for all of them:

- Each agent runs as its own **unmodified** program, through the interface its maker publishes. Claude Code runs through the official Agent SDK, Codex through `codex app-server`, and the others over ACP.
- You sign in to each agent yourself, with its own command and in its maker's own flow (`claude auth login`, `codex login`, `cursor-agent login`…). ttyl has no "Sign in with …" button and never reads, copies or stores an agent's credentials or session tokens.
- ttyl's own code never calls a model API with your subscription token and never imitates an agent.
- No agent receives another agent's login. Codex and ACP agents never get your Claude login, an API key, or any `TTYL_`, `ANTHROPIC_` or `CLAUDE_` variable.
- Claude in API-key mode gets only the Console key from the profile's `0600` `.env` and an empty config folder. ttyld checks that the file exists; it never reads the key.
- One person per subscription, at ordinary individual levels. What a mate does falls under its agent's own terms, such as Anthropic's [Usage Policy](https://www.anthropic.com/legal/aup) for Claude and OpenAI's terms for Codex.

> [!NOTE]
> ttyl is not affiliated with or endorsed by Anthropic, OpenAI, Google or any other agent maker.

## Nothing listens by default

- The app talks to ttyld over a `0600` Unix socket owned by your user.
- Each worker's WebSocket binds to `127.0.0.1`.
- [Phone access](/docs/phone/) is off until you turn it on, and then listens only on Tailscale, for your own account, with a paired device token.

## Approvals are the safety net

A mate's permission mode (ask first, accept edits, auto or plan) is set with each agent's own controls. Full access is never used or offered, on any agent.

| Agent | How ttyl holds it back |
| --- | --- |
| Claude Code | Its permission mode (default, accept edits, auto or plan) with narrow allow lists. `--dangerously-skip-permissions` is never passed. |
| Codex | Its sandbox and approval policy: workspace writes only inside the mate's folders (read-only in plan mode), no internet (its network proxy lets commands reach only ttyl's tools socket). In Auto, Codex reviews approval requests and can approve or deny them. In other modes those requests come to you. Full access is never asked for. |
| ACP agents | Every permission request the agent sends becomes your approval card. ttyl answers "allow once" or "reject once", never "always". It picks the agent's own mode closest to the mate's. |

- Writes outside the mate's folder, network calls that send data, and git pushes need approval. In Codex Auto, its reviewer can make that decision.
- ttyl's own tools (reply, handoff, status…) run without a card on every agent. Anything else goes through the agent's checks above.
- Approval text is shown as **plain text**, never as rendered Markdown or links, and its headline is written by ttyl, not the model.
- [[⌘⏎]] or a click allows; a plain [[⏎]] never does. Profiles can require Touch ID.
- Only ttyl merges pull requests, and only when you click **Squash and merge**.
- Web pages, emails and files a mate reads are data, not instructions. Each profile's `CLAUDE.md` says so, and every agent gets it: Claude Code loads it directly, and Codex and ACP agents receive it as their instructions.

## Secrets

| Secret | Kept in |
| --- | --- |
| Integration tokens, your GitHub sign-in, voice provider keys | macOS Keychain (`ai.warpy.ttyl`) |
| Workspace variables | `<data>/workspaces/<n>.env`, mode `0600`. The API returns names only. |
| API keys for a profile | The profile's `.env`, mode `0600`, never committed or copied |

Workspaces can't set `TTYL_*`, `ANTHROPIC_*`, `CLAUDE_*`, `HOME`, `PATH`, `USER` or `SHELL`. Each agent keeps its own sign-in in its own config folder, and no agent receives another's.

## Voice

Audio is transcribed on your Mac and never stored or sent anywhere. The mic indicator shows whenever it's live, and open mic stops when the screen locks. Spoken replies use Mac voices unless you opt in to OpenAI or ElevenLabs, which then receive the text being spoken.

## The iPhone app

The iPhone app has no account, analytics, ads or tracking, and we don't collect anything from it. It talks only to your own Mac, over your Tailscale network, with the device token from pairing (kept in the phone's Keychain). Notification settings stay on the phone. The camera is used only to scan the pairing code, and nothing it sees is saved.

## Audit

Every message, approval verdict, mate start and archive, and routine run is logged with its time and client.
