---
title: Integrations
description: Connect Linear, GitHub, Slack, Gmail, Google Drive and Jira per profile. Sign-ins run in your browser and tokens stay in your Keychain.
---

Mates reach these services through each provider's own remote MCP server. ttyl adds no tools of its own; it handles the sign-in and hands each session a working server.

| Integration | MCP server | App setup |
| --- | --- | --- |
| Linear | `https://mcp.linear.app/mcp` | None |
| Jira (Atlassian) | `https://mcp.atlassian.com/v1/mcp` | None |
| GitHub | `https://api.githubcopilot.com/mcp/` | Your GitHub OAuth app |
| Slack | `https://mcp.slack.com/mcp` | Your Slack app, once |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | Your Google OAuth client, once |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | The same Google client |

## Connect

**Integrations…** in the menu bar menu, or **Settings › Integrations**. Pick the profile, then **Connect**: your browser opens, you sign in with the provider, and the row flips to **Connected** by itself.

```sh
ttyl integrations                                   # status in the default profile
ttyl integrations connect linear --profile work     # opens the browser
ttyl integrations disconnect linear --profile work
```

## One-time app setup

Slack, Gmail and Drive have no dynamic client registration, so they show **Needs a one-time app setup** until you save an OAuth app. **Set up…** walks through it: a link to the provider's console, the redirect URL, and fields for the client ID and secret.

Register the app with this redirect URL:

```text
http://localhost:47615/callback
```

For Google, create an OAuth client of type **Desktop app** and turn on the Gmail and Drive APIs. One Google client serves both.

```sh
TTYL_CLIENT_SECRET=... ttyl integrations app slack --client-id 123.456
```

The secret is read from `TTYL_CLIENT_SECRET` or stdin, never a flag.

## How it works

- **Per profile.** A work profile's Slack never reaches a personal profile. Copying a profile copies no sign-ins.
- **Sign-in** uses OAuth with PKCE (S256). The loopback listener on port 47615 lives only during the sign-in, ten minutes at most.
- **Tokens** go to the macOS Keychain (service `ai.warpy.ttyl`), never to a profile folder, its git history or its copies.
- **Sessions** get the server with a header helper that asks the running ttyld for a fresh token, refreshing it within two minutes of expiry. Claude Code's own credential storage is never used.
- **Expiry**: when a provider refuses a refresh, the integration turns `Sign in again` and you get a notification.
- **Approvals**: integration tools go through the normal approval card. Sending, posting and changing things always need a yes.

Integrations connected later reach mates started after that.
