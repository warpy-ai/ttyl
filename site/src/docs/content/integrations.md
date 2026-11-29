---
title: Apps
description: Connect 55 hosted apps, from Linear and GitHub to Notion, Sentry and Stripe, or add any MCP server of your own, once for every profile or only the ones you pick. Sign-ins run in your browser and keys stay in your Keychain.
---

Mates reach apps through each provider's own remote MCP server. ttyl adds no tools of its own; it handles the sign-in and hands each session a working server. **Settings › Apps** lists them by group (Coding, Docs & files, Work & meetings, Design, Research, Data, Business, Automation), with search and the connected ones on top. Most sign in with your browser and nothing else; a few, like Context7 and DeepWiki, need no sign-in at all.

These seven have their own setup:

| Integration | MCP server | App setup |
| --- | --- | --- |
| Linear | `https://mcp.linear.app/mcp` | None |
| Jira (Atlassian) | `https://mcp.atlassian.com/v1/mcp` | None |
| GitHub | `https://api.githubcopilot.com/mcp/` | None: the ttyl GitHub App |
| Slack | `https://mcp.slack.com/mcp` | Your Slack app, once |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | Your Google OAuth client, once |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | The same Google client |
| Outlook | Served by ttyl over Microsoft Graph | None: ttyl's Microsoft app |

## Connect

**Apps…** in the menu bar menu, or **Settings › Apps**. Click **Connect** on an app, choose who can use it, then **Connect** again: your browser opens, you sign in with the provider, and the app flips to **Connected** by itself.

**Who can use it** is **Every profile** by default, including profiles you add later. Pick **Only some profiles** to keep, say, a work Slack away from a personal profile. You can change it later without signing in again. A profile that signed in on its own keeps its own sign-in.

```sh
ttyl integrations --profile '*'                     # apps shared by every profile
ttyl integrations                                   # status in the default profile
ttyl integrations connect linear --profile work     # opens the browser
ttyl integrations disconnect linear --profile work
```

## GitHub

GitHub works like the Claude GitHub App: there is nothing to register. Click **Connect** on GitHub and ttyl shows a short code. Click **Copy code and open GitHub**, paste it on GitHub's "Authorize your device" page and say yes. The first time, ttyl then opens the page where you install the ttyl GitHub App on your account or organizations and pick the repositories mates can work in. Change that any time with **Choose accounts and repositories** under GitHub.

One GitHub sign-in serves every profile and the New workspace form's repository list. No client secret is ever stored or shipped.

## Add an app of your own

Any MCP server that isn't listed works too. Click **+ Add custom app** next to the search, then pick how to add it:

- **Server address**: a remote server's URL (`https`, or `http` on this Mac). For **Sign-in**, leave **Find out** and ttyl asks the server whether it wants a browser sign-in, or pick **In the browser**, **API key** (a header such as `Authorization: Bearer …`) or **None**.
- **Command**: a server that runs on this Mac, like `npx -y @acme/mcp-server`. Tick the box to add the environment variables it needs, such as an API key.
- **Paste config**: paste what the app's docs show and ttyl fills in the form. It reads an `mcpServers` block (Claude, Cursor), VS Code's `servers`, Zed's `context_servers`, or a `claude mcp add` line. Placeholders like `<YOUR_API_KEY>` are left empty for you to fill.

Choose who can use it, as for any app, and click **Add**. Your apps sit in **Added by you** at the top of the list; **Remove** forgets the app and its keys.

Keys you paste go to the macOS Keychain, never to a file. A remote server gets its headers from ttyl on each start, and a command with keys is started by ttyl, which hands it its environment. Only add servers you trust: a mate can call any tool they offer, after you approve it.

## Outlook

Outlook covers mail and calendar for work, school and personal Microsoft accounts (outlook.com, Hotmail). Microsoft's own hosted Outlook server needs a Microsoft 365 Copilot license, so ttyl runs a small Outlook server itself over Microsoft Graph, signed in with your Microsoft account. Mates can search and read mail, write drafts, list events and add them. They never send mail: drafts wait in your Outlook Drafts folder for you to send.

To use your own Microsoft app instead, register one in Microsoft Entra for **any organization and personal Microsoft accounts**, add the platform **Mobile and desktop applications** with the redirect URL `http://localhost:47615/callback`, turn on **Allow public client flows**, and paste its **Application (client) ID**. It needs no secret.

## Slack, Gmail and Drive

Slack, Gmail and Drive have no dynamic client registration, so ttyl ships its own OAuth apps for them: one Google client for Gmail and Drive, and one Slack app. They connect with one click, like the rest.

### Using your own app

You can still use an OAuth app of your own, for example when your Google Workspace only allows approved apps, or in a build without ttyl's apps (where these rows show **Needs a one-time app setup**). An app you save wins over ttyl's. **Set up…** walks through it: a link to the provider's console, the redirect URL, and fields for the client ID and secret.

Register the app with this redirect URL:

```text
http://localhost:47615/callback
```

For Google, create an OAuth client of type **Desktop app** and turn on the Gmail and Drive APIs. One Google client serves both.

For Slack, add these **user token scopes** under OAuth & Permissions:

```text
canvases:read canvases:write channels:history channels:read chat:write emoji:read
files:read files:write groups:history groups:read im:history im:read mpim:history
mpim:read reactions:read reactions:write search:read.files search:read.im
search:read.mpim search:read.private search:read.public search:read.users
users:read users:read.email
```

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
