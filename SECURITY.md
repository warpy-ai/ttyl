# Security

## Important

We do not accept AI-generated security reports. We get a large number of
them and we do not have the resources to review them. Submitting one is an
automatic ban from the project.

## Threat model

### Overview

ttyl runs coding agents on your machine. A mate can reach your files, your
terminal, and the accounts you connect. Each agent (Claude Code, Codex, and
the others) is that agent's own program, with its own tools.

### Approvals are not a sandbox

Permission prompts, approval cards, and an agent's own sandbox exist so you
can see and allow what a mate is about to do. A mate runs as your user, with
the same reach as the rest of your account.

If you need real isolation, run ttyl inside a VM.

### Local API and phone access

The desktop app, the CLI, and `ttyl mcp` talk to ttyld over a Unix socket
owned by your user (`0600`). Anything that can already act as your user can
use that socket. That is expected.

Phone access is off until you turn it on. When it is on, ttyld listens only
on the Mac's Tailscale addresses, and every request has to come from your
own Tailscale account and a paired device token. Securing that tailnet is
your responsibility. Calling the phone API after you enabled it and paired
a device is expected behavior.

### Out of scope

| Category | Rationale |
| --- | --- |
| **Phone API after you opt in** | Once phone access is on and a device is paired, that access is how the feature works |
| **Escaping an approval prompt or an agent's sandbox** | Those controls are not a security boundary (see above) |
| **Model provider data handling** | What an agent sends to its maker is governed by that provider |
| **The agents ttyl runs** | Claude Code, Codex, and the other CLIs belong to their own projects |
| **MCP servers and integrations you connect** | Slack, Google, Linear, Jira, and any MCP server you configure are outside our trust boundary |
| **Malicious profiles or config** | You control profiles, skills, and config; changing them is not an attack |
| **Someone who already has your user account** | They can already do what ttyl can do |

### In scope

The desktop app, `ttyld`, the `ttyl` CLI, the channel, the iPhone app, and
the release and CI setup in this repository.

## Reporting a vulnerability

Please don't open a public issue, pull request, or discussion. Report it
privately through GitHub:

**[Report a vulnerability](https://github.com/warpy-ai/ttyl/security/advisories/new)**

Include what you found, how to reproduce it, and the version or commit you
tested. We'll acknowledge the report within 6 business days, keep you
posted until it's fixed, and may ask for more. Once a fix ships we publish
an advisory, crediting you if you'd like.

## Escalation

If you do not receive an acknowledgement within 6 business days, add a
comment on the same advisory and say it is a follow-up. The advisory is
the only channel for a report.

## Supported versions

Only the latest release gets security fixes.
