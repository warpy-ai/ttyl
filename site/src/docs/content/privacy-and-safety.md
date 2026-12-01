---
title: Privacy and safety
description: ttyl never touches your Claude, Codex or other agent credentials, nothing is reachable from the network by default, and anything that changes the outside world waits for your yes.
---

## Your agent sign-ins

- Claude only ever runs as the **unmodified** Claude Code binary, through the official Agent SDK.
- You sign in yourself, with `claude auth login`, in Anthropic's own flow. ttyl has no "Sign in with Claude" and never reads, copies or stores Claude credentials or session tokens.
- In API-key mode, the worker gets only the Console key from the profile's `0600` `.env` and an empty config folder. ttyld checks that the file exists; it never reads the key.
- ttyl's own code never calls the Claude API with a subscription token and never imitates Claude Code.
- One person per subscription, at ordinary individual levels. Everything a mate does falls under Anthropic's [Usage Policy](https://www.anthropic.com/legal/aup).
- Codex, Gemini CLI, Cursor, OpenCode and the other agents run as their own unmodified CLIs, signed in by you with their own commands (`codex login`, `cursor-agent login`…). ttyl never passes them your Claude login, an API key, or any `TTYL_`, `ANTHROPIC_` or `CLAUDE_` variable, and each agent's use falls under its maker's own terms.

> [!NOTE]
> ttyl is not affiliated with or endorsed by Anthropic, OpenAI, Google or any other agent maker.

## Nothing listens by default

- The app talks to ttyld over a `0600` Unix socket owned by your user.
- Each worker's WebSocket binds to `127.0.0.1`.
- [Phone access](/docs/phone/) is off until you turn it on, and then listens only on Tailscale, for your own account, with a paired device token.

## Approvals are the safety net

- Mates run in Claude Code's default permission mode with narrow allow lists. Writes outside the mate's folder, network calls that send data, and git pushes need your approval. Full access (`--dangerously-skip-permissions`) is never used or offered.
- Approval text is shown as **plain text**, never as rendered Markdown or links, and its headline is written by ttyl, not the model.
- [[⌘⏎]] or a click allows; a plain [[⏎]] never does. Profiles can require Touch ID.
- Only ttyl merges pull requests, and only when you click **Squash and merge**.
- Web pages, emails and files a mate reads are data, not instructions. Each profile's `CLAUDE.md` says so.

## Secrets

| Secret | Kept in |
| --- | --- |
| Integration tokens, your GitHub sign-in, voice provider keys | macOS Keychain (`ai.warpy.ttyl`) |
| Workspace variables | `<data>/workspaces/<n>.env`, mode `0600`. The API returns names only. |
| API keys for a profile | The profile's `.env`, mode `0600`, never committed or copied |

Workspaces can't set `TTYL_*`, `ANTHROPIC_*`, `CLAUDE_*`, `HOME`, `PATH`, `USER` or `SHELL`, and other agents never receive Claude credentials.

## Voice

Audio is transcribed on your Mac and never stored or sent anywhere. The mic indicator shows whenever it's live, and open mic stops when the screen locks. Spoken replies use Mac voices unless you opt in to OpenAI or ElevenLabs, which then receive the text being spoken.

## The iPhone app

The iPhone app has no account, analytics, ads or tracking, and we don't collect anything from it. It talks only to your own Mac, over your Tailscale network, with the device token from pairing (kept in the phone's Keychain). Notification settings stay on the phone. The camera is used only to scan the pairing code, and nothing it sees is saved.

## Audit

Every message, approval verdict, mate start and archive, and routine run is logged with its time and client.
