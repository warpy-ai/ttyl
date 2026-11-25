# Clippy — Technical Spec

Status: draft · Last updated: 2026-11-25 · Living version: [Claude doc](https://claude.ai/artifact/LiDHLu9hr6bBkgbZPeEMzQ)

## Overview

Clippy is a personal, self-hosted agent: you message named bots from a phone app, and each bot is a real Claude Code session running on a box you own. It borrows the Grok Bot idea (named bots, their own computer, memory, routines) and uses only paths Anthropic documents and allows.

**Goals**

- Chat with several named bots from an iOS and Android app, with a push notification when work finishes.
- Approve or deny risky tool calls from the phone.
- Each bot keeps its own memory, skills and connectors between conversations.
- Scheduled routines (a daily brief, a repo check) that run while the phone is closed.
- Run on a Claude Pro or Max subscription or on a Console API key, chosen per bot.

**Non-goals for v1**

- A hosted service for other people. Clippy is single-user and self-hosted; anyone else runs their own copy with their own sign-in.
- Token-by-token streaming in subscription mode. Channels deliver whole replies.
- Teaching a bot by recording a demo, as Grok Bot does.
- Posting or replying on X automatically.

## Compliance rules

Clippy never touches Claude credentials and never pretends to be Claude Code: Claude only ever runs as the unmodified Claude Code binary or the official Agent SDK, signed in through Anthropic's own flow. Every design choice below follows from these eight rules.

| # | Rule | Where it comes from |
| --- | --- | --- |
| 1 | Claude runs only as the published Claude Code binary or the official Agent SDK. No forks, patches or wrappers that change it. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 2 | Subscription sign-in happens only through `/login` inside Claude Code on the host, done by the owner. Clippy has no "Sign in with Claude" and never reads, copies or stores Claude credentials or session tokens. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance): sign-in must complete through Anthropic's own flow |
| 3 | Agent SDK mode authenticates with a Console API key only, never with a plan login. | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) |
| 4 | Clippy's own code never calls the Claude API with a subscription token and never copies Claude Code headers, user agent or system-prompt identity. | The pattern Anthropic shut down in third-party harnesses in 2026 |
| 5 | One person per subscription, used at ordinary individual levels. Anyone else self-hosts their own copy and signs in with their own account or key. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 6 | Official channel plugins load with `--channels`. Clippy's own channel loads with `--dangerously-load-development-channels` during the research preview, and the owner accepts its warning dialog by hand, never by script. | [Channels reference](https://code.claude.com/docs/en/channels-reference) |
| 7 | The product is never called "Claude Code" and never mimics Claude Code visuals; "Clippy, powered by Claude" is fine. No paperclip mascot, since Microsoft owns the Clippy character. | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview): branding guidelines |
| 8 | Everything a bot does falls under Anthropic's Usage Policy. | [Usage Policy](https://www.anthropic.com/legal/aup) |

## Architecture

The phone only ever talks to your gateway, and only Claude Code, or the Agent SDK it powers, talks to Anthropic.

```mermaid
flowchart TB
  phone["Clippy app on your phone<br/>Expo: chats, approvals, routines<br/>Holds no Claude credentials"]
  push["Expo Push service<br/>Payload is a bot name and event only"]
  subgraph host["Your host (homelab or VPS)"]
    gw["clippyd gateway (Rust)<br/>Pairing, message store, approvals, audit<br/>Scheduler fires routines, sends pushes"]
    ch["clippy-channel (Bun, MCP)<br/>Pushes messages in as channel events<br/>Reply tools out, approvals relayed"]
    cc["Claude Code session, one per bot<br/>Unmodified binary in the bot folder<br/>Signed in by you through /login"]
    sdk["Agent SDK worker<br/>API-key mode only<br/>Runs Claude Code with a Console key"]
  end
  api["Anthropic API<br/>Billed to your plan or your Console key"]

  phone -- "Tailscale only" --> gw
  gw -- "push request" --> push
  push -- "notifications" --> phone
  gw -- "local WebSocket" --> ch
  ch -- "stdio" --> cc
  gw -- "API-key bots" --> sdk
  cc -- "your plan" --> api
  sdk -- "Console API key" --> api
```

Requests flow down this picture; replies travel back up the same path, and a push tells the phone when to fetch them. Telegram (milestone 0) and Remote Control are drop-in alternatives to the app and channel.

## Engine modes

Each bot runs in one of two modes: subscription mode keeps an interactive Claude Code session open and feeds it through a channel, while API-key mode drives the Agent SDK with a Console key. Subscription mode is the default; API-key mode is for headless work and for anything that should not depend on the research-preview flag.

|  | Subscription mode | API-key mode |
| --- | --- | --- |
| Runs as | Interactive `claude` session per bot, kept alive under tmux | Agent SDK (TypeScript) worker inside the gateway host |
| Sign-in | Owner runs `/login` in Claude Code once | `ANTHROPIC_API_KEY` from your Console organization |
| Billing | Your plan's normal usage limits | Console usage; Max, Ultra and Team plans include monthly API credits for this ([help article](https://support.claude.com/en/articles/15036540)) |
| Phone path | Gateway, then Clippy channel (MCP over stdio), then session | Gateway calls the SDK directly |
| Replies | Whole messages through the channel's `reply` tool | Streamed messages from the SDK |
| Approvals | Channel permission relay | SDK `canUseTool` callback |
| Terms | Consumer Terms (Pro, Max) | Commercial Terms |
| Limits | Session must stay running; custom channel needs the development flag while Channels is in preview | Pay per token beyond the monthly credit |

**Zero-code fallback.** `claude --remote-control` on the host lets the official Claude mobile app drive the same session. It needs a Pro, Max, Team or Enterprise sign-in; API keys are not supported ([Remote Control](https://code.claude.com/docs/en/remote-control)). Clippy keeps this working as a backup path for every subscription-mode bot.

## Clippy channel

`clippy-channel` is a small two-way MCP server, written in TypeScript on Bun, that Claude Code spawns over stdio for each bot. It bridges one session to the gateway: messages come in as channel events, replies go out through tools, and tool approvals are relayed to the phone. It follows the [Channels reference](https://code.claude.com/docs/en/channels-reference) contract exactly.

**Capabilities declared**

- `experimental['claude/channel']: {}` registers the event listener.
- `experimental['claude/channel/permission']: {}` opts in to permission relay. Declared only because every sender is authenticated (see gating).
- `tools: {}` exposes the reply tools.

**Inbound events.** The channel emits `notifications/claude/channel` with `content` (the message text) and `meta` keys `chat_id`, `msg_id`, `kind` (`chat`, `routine` or `mention`) and `sender`. Meta keys use only letters, digits and underscores; others are dropped silently. Claude Code does not acknowledge events, so the gateway marks a message `delivered` when written and `answered` when a reply tool call arrives with its `msg_id`.

**Tools exposed**

| Tool | Arguments | Effect |
| --- | --- | --- |
| `reply` | `chat_id`, `text`, `msg_id`? | Sends a message to the app and triggers a push if the app is in the background |
| `send_file` | `chat_id`, `path` | Uploads a file from the bot's workspace to the gateway for the app to download |
| `set_status` | `chat_id`, `state`, `note`? | Shows progress (`working`, `blocked`, `done`) on the chat header |

**Gating.** The channel accepts frames only from the gateway, over a WebSocket on `127.0.0.1` authenticated with a shared secret from a `0600` env file. It also checks each frame's `sender` against the paired-device list before emitting anything, per the reference's advice to gate on sender identity.

**Permission relay.** On `notifications/claude/channel/permission_request` the channel forwards `request_id`, `tool_name`, `description` and `input_preview` to the gateway, which files an approval and sends a push. When the owner taps Allow or Deny, the channel emits `notifications/claude/channel/permission` with that `request_id` and `behavior` set to `allow` or `deny`. The terminal dialog stays live in parallel, and Claude Code applies whichever answer arrives first. Both text fields are treated as untrusted and rendered as plain text.

**Ordering.** Events queue and are processed in order within a session. Bots that must work in parallel get separate sessions.

```ts
const mcp = new Server(
  { name: 'clippy', version: '0.1.0' },
  {
    capabilities: {
      experimental: { 'claude/channel': {}, 'claude/channel/permission': {} },
      tools: {},
    },
    instructions:
      'Messages from the Clippy app arrive as <channel source="clippy" chat_id="..." msg_id="..." kind="...">. ' +
      'Answer with the reply tool, passing chat_id and msg_id. kind="routine" is a scheduled task: do it, then reply with the result.',
  },
)
```

**Loading it.** Registered in the bot's `.mcp.json` as `clippy`, then started with `claude --dangerously-load-development-channels server:clippy`. Milestone 0 uses the official Telegram plugin through `--channels` instead and needs no custom code.

## Gateway service

`clippyd` is a single Rust binary that owns everything except Claude itself: device pairing, the message store, the app API, push notifications, routines and the bot processes. Stack: tokio, axum (HTTP and WebSocket), sqlx on SQLite, and a cron scheduler.

**Responsibilities**

1. **Pairing.** Shows a QR code with a one-time code; the app answers with a device public key. Later requests are signed by that key.
2. **Bot supervisor.** Starts each subscription-mode bot as `claude` inside a named tmux session (`clippy-<bot>`) in the bot's folder. After a restart the owner attaches once to accept the development-channel dialog. The supervisor never types into that dialog.
3. **Channel hub.** Holds one local WebSocket per running `clippy-channel` and routes frames by bot.
4. **Agent SDK worker.** For API-key bots, runs a small Node sidecar that calls the Agent SDK and streams results back.
5. **Push.** Sends minimal pushes ("research bot replied", "approval needed") through the Expo Push service; content is fetched over Tailscale, never carried in the push.
6. **Scheduler.** Fires routines as channel events with `kind="routine"`.
7. **Audit log.** Records every inbound message, approval verdict and routine run.

**App API** (bound to the Tailscale interface only)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/v1/pair` | Exchange the one-time code for a device registration |
| GET | `/v1/bots` | List bots with mode, status and unread count |
| POST | `/v1/bots/{bot}/messages` | Send a message to a bot |
| GET | `/v1/bots/{bot}/messages` | Page through history |
| GET | `/v1/approvals` | Open approval requests |
| POST | `/v1/approvals/{id}` | Answer with `allow` or `deny` |
| GET, POST, DELETE | `/v1/routines` | Manage routines |
| GET | `/v1/files/{id}` | Download a file a bot sent |
| WS | `/v1/stream` | Live replies, status changes and approvals |

**Data model**: `devices`, `bots`, `chats`, `messages` (with `delivered` and `answered` timestamps), `approvals`, `routines`, `files`, `audit_log`.

## Mobile app

The app is an Expo (React Native, TypeScript) client that only talks to your own gateway over Tailscale; it never talks to Anthropic and holds no Claude credentials. It reaches the host by its MagicDNS name, with the Tailscale app running on the phone.

| Screen | What it does |
| --- | --- |
| Pair | Scans the gateway's QR code and stores the device key in `expo-secure-store` |
| Bots | Lists bots with mode, status dot and unread count |
| Chat | Message thread per bot, file downloads, a status line fed by `set_status` |
| Approvals | Open tool requests showing tool name, description and arguments, with Allow and Deny |
| Routines | Create, pause and run routines: bot, schedule, prompt |
| Settings | Gateway address, notification preferences, unpair |

**Notifications.** `expo-notifications` registers for Expo push. Tapping a notification opens the chat or the approval. Allow always requires opening the app and passing Face ID or fingerprint (`expo-local-authentication`); there is no lock-screen Allow button.

**Offline.** Sent messages queue locally and retry when the gateway is reachable. History is cached for reading on the go.

## Bots, memory, skills and routines

A bot is a folder: Claude Code loads everything a bot knows from that folder, so its persona, memory, skills, connectors and permissions all live as plain files you can version in git.

```text
/srv/clippy/bots/research/
  CLAUDE.md               persona, rules, and an index of memory files
  memory/                 notes the bot writes and rereads (people, projects, decisions)
  .claude/settings.json   permission allow and deny lists, sandbox settings
  .claude/skills/         skills this bot can use
  .mcp.json               connectors, plus the clippy channel server
  workspace/              scratch space and repo checkouts
```

**Memory.** Claude Code reads `CLAUDE.md` at session start. Its instructions tell the bot to append lasting facts to `memory/*.md` and keep the index in `CLAUDE.md` current. The gateway commits each bot folder to a local git repo nightly, so memory changes can be reviewed and rolled back.

**Skills and connectors.** Skills are standard Claude Code skills in `.claude/skills/`. Connectors are MCP servers in `.mcp.json`, each with its own token in the bot's env file, so one bot's GitHub access never leaks to another.

**Routines.** A routine is a row of bot, cron schedule, prompt and an enabled flag. At fire time the scheduler sends the prompt as a channel event with `kind="routine"`. The bot's reply lands in its chat and triggers a push. A routine waits in the queue if the bot is busy. A routine for an API-key bot runs as a fresh Agent SDK query instead.

**Starting bots.** Begin with two: `research` (web search, notes, daily brief) and `code` (repo checkouts, tests, PR drafts). Add more by copying a folder.

## Security and privacy

Nothing about Clippy is reachable from the public internet, and anything that changes the outside world waits for an approval from your phone. The specific controls:

- **Network.** `clippyd` listens only on the Tailscale interface. Each channel's WebSocket and any webhook listener bind to `127.0.0.1`. No port forwarding.
- **Process isolation.** Everything runs as a dedicated `clippy` Unix user with no sudo. Each bot's tokens live in its own `0600` env file.
- **Claude credentials.** Owned by Claude Code alone. Clippy's code, logs and backups exclude Claude Code's credential storage entirely.
- **Permissions.** Bots run in the default permission mode with narrow allow lists in `.claude/settings.json` (read-only tools, named test commands). Writes outside `workspace/`, network calls that send data, and git pushes need approval. `--dangerously-skip-permissions` is never used on the host.
- **Sandboxing.** Turn on Claude Code's sandbox settings for bots that run shell commands.
- **Prompt injection.** Web pages, emails and files a bot reads are data, not instructions. Each `CLAUDE.md` says so, and approvals catch the outbound actions that matter.
- **Approvals.** Approval text from Claude Code is shown as plain text, never as rendered markdown or links. Allow needs biometrics on the phone.
- **Push privacy.** Push payloads carry only a bot name and an event type.
- **Audit.** Every message, verdict and routine run is logged with time and device.

## Milestones

Build Clippy in five milestones, each usable on its own; M0 takes an evening and needs no custom code.

```mermaid
flowchart TB
  m0["<b>M0 · Telegram Clippy, one evening</b><br/>Official Telegram channel plugin, one bot,<br/>Claude Code kept running in tmux on the host"]
  m1["<b>M1 · Gateway and channel</b><br/>clippyd (Rust) with pairing, message store and audit;<br/>clippy-channel (Bun) with reply tools,<br/>tested from a local web page"]
  m2["<b>M2 · Mobile app</b><br/>Expo app: QR pairing, chat, approvals behind biometrics,<br/>push notifications, Tailscale only"]
  m3["<b>M3 · Bots and routines</b><br/>Several bot folders with their own memory, skills, connectors;<br/>routines from the app, nightly git commit of every bot folder"]
  m4["<b>M4 · API-key mode</b><br/>Agent SDK worker with a Console key, streamed replies,<br/>approvals through canUseTool; optional X mentions as events"]

  m0 -- "Gate: the sender allowlist accepts only your Telegram account" --> m1
  m1 -- "Gate: sender gating and permission relay pass end-to-end tests" --> m2
  m2 -- "Gate: an approval answered on the phone unblocks a real tool call" --> m3
  m3 -- "Gate: a routine runs and reports while the phone is closed" --> m4
```

If Channels changes during its preview, M4 can move earlier and the app keeps working on API-key bots.

## Risks and open questions

The biggest risk is that Channels is still a research preview, so its flags and protocol may change; API-key mode is the hedge that keeps Clippy working if they do.

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Channels protocol or flags change during the preview | `clippy-channel` breaks after a Claude Code update | Pin the Claude Code version on the host; keep the channel thin; switch bots to API-key mode if needed |
| Custom channels stay off the approved allowlist | Every restart needs the development-flag dialog accepted by hand | Restart rarely; use Telegram (official) or Remote Control as fallbacks |
| Anthropic's subscription rules change again | Subscription mode may need to change | Rules 1 to 5 keep Clippy on officially supported paths; API-key mode is ready |
| A bot burns through plan limits with routines | Interactive Claude use gets rate limited | Cap routines per day per bot; show usage in the app |
| Prompt injection from pages or emails | A bot attempts an unwanted action | Approval required for outbound actions; narrow allow lists |
| The name Clippy | Trademark conflict if published | Keep Clippy as the private name; pick a public repo name before release |

**Open questions**

- [ ] Public name for the repo, if it goes open source
- [ ] Host: homelab mini PC or a small VPS
- [ ] Which plan: Max includes the monthly API credits that make API-key mode cheap
- [ ] Is X mention support worth the X API cost, and only as replies to the person who tagged

## Sources

- [Legal and compliance, Claude Code docs](https://code.claude.com/docs/en/legal-and-compliance)
- [Channels](https://code.claude.com/docs/en/channels) and [Channels reference](https://code.claude.com/docs/en/channels-reference)
- [Remote Control](https://code.claude.com/docs/en/remote-control)
- [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- [Use the Claude Agent SDK with your Claude plan, Help Center](https://support.claude.com/en/articles/15036540)
