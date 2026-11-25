# Clippy — Technical Spec

Status: draft · Last updated: 2026-11-25 · Living version: [Claude doc](https://claude.ai/artifact/LiDHLu9hr6bBkgbZPeEMzQ)

Related: [DESIGN.md](DESIGN.md) (interaction and visual design) · [BEHAVIOR.md](BEHAVIOR.md) (personality, status rules, group replies, naming, memory)

## Overview

Clippy is a personal, self-hosted agent that lives on your desktop. A chat icon sits in the menu bar; every conversation becomes a small "clippy" parked in the top-left corner of the screen, and each clippy is a real Claude Code session running on your own machine. You talk to one, several or all of them from a single input bar, by typing or by voice. It borrows the Grok Bot idea (named bots, their own computer, memory, routines) and uses only paths Anthropic documents and allows.

**Goals**

- A desktop app with a menu bar icon that is always one click away while the bar is visible.
- Every conversation is its own clippy: a numbered, nameable Claude Code session with a live status (running, waiting, ask, stalled, error) shown on its icon.
- Floating, semi-transparent chat boxes you can move anywhere, minimize back to the corner, expand side by side, or close.
- One input bar that addresses a clippy by number, by name, several at once, or all of them.
- Voice input with push-to-talk or an open mic, transcribed on your machine.
- Approve or deny risky tool calls from the clippy's box.
- Clippys keep memory, skills and connectors between conversations through profiles, and routines run on a schedule.
- Run on a Claude Pro or Max subscription or on a Console API key, chosen per profile.

**Non-goals for v1**

- A phone app. Clippy v1 is desktop only.
- A hosted service for other people. Clippy is single-user and self-hosted; anyone else runs their own copy with their own sign-in.
- Token-by-token streaming in subscription mode. Channels deliver whole replies.
- Teaching a bot by recording a demo, as Grok Bot does.
- Posting or replying on X automatically.
- Windows and Linux builds. Clippy is macOS only for now; revisit later.

## Compliance rules

Clippy never touches Claude credentials and never pretends to be Claude Code: Claude only ever runs as the unmodified Claude Code binary or the official Agent SDK, signed in through Anthropic's own flow. Every design choice below follows from these eight rules.

| # | Rule | Where it comes from |
| --- | --- | --- |
| 1 | Claude runs only as the published Claude Code binary or the official Agent SDK. No forks, patches or wrappers that change it. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 2 | Subscription sign-in happens only through `/login` inside Claude Code on the host, done by the owner. Clippy has no "Sign in with Claude" and never reads, copies or stores Claude credentials or session tokens. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance): sign-in must complete through Anthropic's own flow |
| 3 | Agent SDK mode authenticates with a Console API key only, never with a plan login. | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) |
| 4 | Clippy's own code never calls the Claude API with a subscription token and never copies Claude Code headers, user agent or system-prompt identity. | The pattern Anthropic shut down in third-party harnesses in 2026 |
| 5 | One person per subscription, used at ordinary individual levels. Anyone else self-hosts their own copy and signs in with their own account or key. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 6 | Clippy's channel loads with `--dangerously-load-development-channels` during the research preview, and the owner accepts its warning dialog by hand, never by script. | [Channels reference](https://code.claude.com/docs/en/channels-reference) |
| 7 | The product is never called "Claude Code" and never mimics Claude Code visuals; "Clippy, powered by Claude" is fine. Clippy icons are original clip shapes; never Microsoft's Clippy character (no eyes, no animated paperclip assistant). | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview): branding guidelines |
| 8 | Everything a clippy does falls under Anthropic's Usage Policy. | [Usage Policy](https://www.anthropic.com/legal/aup) |

## Architecture

The desktop app only ever talks to `clippyd`, and only Claude Code, or the Agent SDK it powers, talks to Anthropic. By default everything runs on the same Mac: `clippyd` is a background daemon, so sessions and routines keep running when the app window is closed.

```mermaid
flowchart TB
  subgraph mac["Your Mac"]
    app["Clippy desktop app (Tauri)<br/>Menu bar icon, clippy dock, floating boxes,<br/>input bar, voice capture and transcription<br/>Holds no Claude credentials"]
    gw["clippyd daemon (Rust, launchd)<br/>Clippy registry, message store, routing,<br/>approvals, audit, scheduler"]
    ch["clippy-channel (Bun, MCP)<br/>One per clippy: events in,<br/>reply tools out, approvals relayed"]
    cc["Claude Code session, one per clippy<br/>Unmodified binary in its profile folder<br/>Signed in by you through /login"]
    sdk["Agent SDK worker<br/>API-key mode only"]
  end
  api["Anthropic API<br/>Billed to your plan or your Console key"]

  app -- "Unix socket" --> gw
  gw -- "local WebSocket" --> ch
  ch -- "stdio" --> cc
  gw -- "API-key profiles" --> sdk
  cc -- "your plan" --> api
  sdk -- "Console API key" --> api
```

Requests flow down this picture and replies travel back up the same path. `clippyd` can also run on another machine (a homelab or VPS) and the app connects to it over Tailscale; see [Remote host](#remote-host). Remote Control stays available as a backup path to any subscription-mode session.

## Concepts

- **Clippy.** One live conversation, backed by one Claude Code session (or one Agent SDK conversation in API-key mode). Starting a new conversation creates a new clippy; closing a clippy ends its session. Each clippy has a number, an optional name, a profile, a status and a chat history.
- **Number.** The lowest free integer from 1, assigned at creation and freed when the clippy closes. `⌘1` to `⌘9` reach the first nine.
- **Name.** Optional, set by the user (`research`, `pr-bot`). Unique among open clippys, case-insensitive, letters, digits and dashes.
- **Profile.** A folder that holds a persona, memory, skills, connectors and permissions (see [Profiles, memory, skills and routines](#profiles-memory-skills-and-routines)). Every clippy runs in one profile; a new clippy uses the default profile unless you pick another.
- **Status.** One of five states, shown on the clippy's icon:

| Status | Meaning | Set by |
| --- | --- | --- |
| `running` | Working on a message or routine | Message delivered, or `set_status working` |
| `waiting` | Done; waiting for your next message | `reply` with no pending work, or `set_status done` |
| `ask` | Needs you: a tool approval or a question | Permission request relayed, or `set_status blocked` |
| `stalled` | Running but silent for too long (default 10 minutes with no tool call, reply or status) | `clippyd` watchdog |

The exact rules and their priority are in [BEHAVIOR.md](BEHAVIOR.md#how-clippyd-decides-the-status).
| `error` | Session exited, channel disconnected, or the API returned an error | `clippyd` supervisor |

## Desktop app

The desktop app is a Tauri 2 app (Rust shell, TypeScript and React UI) that only talks to `clippyd`. It never talks to Anthropic and holds no Claude credentials. macOS is the first target.

### Surfaces

| Surface | What it is | Behavior |
| --- | --- | --- |
| Menu bar icon | A chat icon in the macOS menu bar | Visible whenever the menu bar is. Click toggles the input bar and the active chat box. Right-click opens a menu: new clippy, voice mode, profiles, routines, settings, quit. Shows a badge when any clippy is in `ask` or `error`. |
| Clippy dock | Small icons parked in the top-left of the screen, one per open clippy, in a grid | Each icon shows the clippy's number, name on hover, and a status indicator. Click opens or focuses its box. Right-click: rename, change profile, minimize, close. Always on top, click-through everywhere except the icons. |
| Chat box | A semi-transparent, borderless, rounded window showing one clippy's conversation | Opens attached above the input bar. Detaches from the bar as soon as a conversation starts and can then be dragged anywhere and resized. Minimize sends it back into the dock with a short animation toward its icon. Several boxes can be open at once. |
| Input bar | A single text field anchored at the bottom center of the screen | Shows the current target as chips (`#2 research`, `all`). Holds the mic button and voice mode. One input bar, shared by every clippy. |
| Approval card | An inline card inside the clippy's box | Shows tool name, description and arguments as plain text, with Allow and Deny. The clippy's icon shows `ask` until it is answered. |

Box positions, sizes and open or minimized state are saved per clippy, so the desktop looks the same after a restart.

### Talking to clippys

The input bar decides who a message goes to, in this order:

1. **Inline mentions** at the start of the message: `@2`, `@research`, `@2 @research` (several), or `@all`.
2. **A leading name**, for voice and quick typing: `research, find the latest Tauri release` or `research: …`. Only matches names of open clippys, so ordinary sentences are left alone.
3. **The sticky target** set with `⌘1` to `⌘9`, by clicking a dock icon, or by focusing a box. It stays until changed.
4. **No target**: the message starts a new conversation and creates a new clippy in the default profile.

Mentions and leading names are stripped from the text the clippy receives. A message to several clippys is sent to each one separately and each reply lands in its own box. `⌘N` clears the target so the next message starts a new clippy; `Esc` clears it too.

**Keyboard shortcuts**

| Shortcut | Action |
| --- | --- |
| Global hotkey (default `⌥Space`) | Show or hide the input bar from anywhere |
| `⌘1` to `⌘9` | Target clippy 1 to 9 and open its box |
| `⌘0` | Target all clippys |
| `⌘N` | New conversation (clear the target) |
| `⌘M` | Minimize the focused box to the dock |
| `⌘W` | Close the focused box (the clippy keeps running in the dock) |
| `⌘⇧W` | Close the clippy: ends its session after a confirmation |
| Push-to-talk key (default: hold `⌃⌥Space`) | Record while held |

### Voice input

Voice is transcribed on the Mac and never leaves it. The app captures audio, runs speech-to-text locally with whisper.cpp (through `whisper-rs`), and puts the text in the input bar where the routing rules above apply, so "research, check my PRs" goes to the clippy named research.

- **Push-to-talk.** Hold the push-to-talk key or the mic button. The transcript lands in the input bar for a quick look and is sent on release, or after a confirmation if "review before send" is on.
- **Open mic.** A toggle in the input bar and the menu bar. Voice activity detection splits speech into utterances; each one is transcribed, routed and sent. A visible indicator in the menu bar and the input bar shows whenever the mic is live. Open mic turns off after a configurable idle time and whenever the screen locks.
- The default model is a small English Whisper model (`ggml-base.en.bin`, about 140 MB), downloaded on first use into `~/Library/Application Support/Clippy/models`; a larger multilingual model is an option in settings. Audio is never written to disk.
- macOS microphone permission is requested the first time voice is used.

### Notifications

When a clippy changes to `waiting`, `ask` or `error` while its box is not visible, the app shows a native macOS notification with the clippy's name and the event ("research replied", "pr-bot needs approval"). Clicking it opens the box.

## Clippy channel

`clippy-channel` is a small two-way MCP server, written in TypeScript on Bun, that Claude Code spawns over stdio for each clippy. It bridges one session to `clippyd`: messages come in as channel events, replies go out through tools, and tool approvals are relayed to the desktop app. It follows the [Channels reference](https://code.claude.com/docs/en/channels-reference) contract exactly.

**Capabilities declared**

- `experimental['claude/channel']: {}` registers the event listener.
- `experimental['claude/channel/permission']: {}` opts in to permission relay. Declared only because every sender is authenticated (see gating).
- `tools: {}` exposes the reply tools.

**Inbound events.** The channel emits `notifications/claude/channel` with `content` (the message text) and `meta` keys `clippy_id`, `msg_id`, `kind` (`chat` or `routine`), `sender` and `group` (set when one message went to several clippys, so a clippy knows it is one of many). Meta keys use only letters, digits and underscores; others are dropped silently. Claude Code does not acknowledge events, so `clippyd` marks a message `delivered` when written and `answered` when a reply tool call arrives with its `msg_id`.

**Tools exposed**

| Tool | Arguments | Effect |
| --- | --- | --- |
| `reply` | `text`, `msg_id`?, `options`?, `speak`? | Sends a message to the clippy's box; notifies if the box is hidden. `options` are up to three suggested answers, shown as chips. `speak` is a short plain-text version for voice output |
| `send_file` | `path` | Uploads a file from the clippy's workspace to `clippyd` for the app to open or save |
| `set_status` | `state`, `note`? | Sets `working`, `blocked` or `done`, which drive `running`, `ask` and `waiting` on the icon |
| `pass` | `msg_id`, `reason`? | Marks a group message as seen with nothing to add; no message is shown |
| `suggest_name` | `name` | Offers a one-time name suggestion in the box header |
| `notify` | `body`, `title`? | Shows a desktop notification without a reply, for time-sensitive news mid-task. `clippyd` allows one every two minutes and six an hour per clippy, and the refusal says why |
| `handoff` | `to`, `task`, `context`? | Hands the next step to another mate (see [Coding team](#coding-team)) |
| `request_merge` | `pr`, `summary` | Asks the owner to merge a reviewed pull request; ttyl shows a merge card and merges it on a yes |

The channel knows its own `clippy_id` from its launch environment, so tools do not take one.

**Gating.** The channel accepts frames only from `clippyd`, over a WebSocket on `127.0.0.1` authenticated with a per-clippy secret from a `0600` env file. It also checks each frame's `sender` against the registered clients before emitting anything, per the reference's advice to gate on sender identity.

**Permission relay.** On `notifications/claude/channel/permission_request` the channel forwards `request_id`, `tool_name`, `description` and `input_preview` to `clippyd`, which files an approval and shows it in the clippy's box. When the owner clicks Allow or Deny, the channel emits `notifications/claude/channel/permission` with that `request_id` and `behavior` set to `allow` or `deny`. The terminal dialog stays live in parallel, and Claude Code applies whichever answer arrives first. Both text fields are treated as untrusted and rendered as plain text.

**Ordering.** Events queue and are processed in order within a session. Parallel work happens across clippys, never within one.

```ts
const mcp = new Server(
  { name: 'clippy', version: '0.1.0' },
  {
    capabilities: {
      experimental: { 'claude/channel': {}, 'claude/channel/permission': {} },
      tools: {},
    },
    instructions:
      'Messages from the Clippy app arrive as <channel source="clippy" clippy_id="..." msg_id="..." kind="...">. ' +
      'Answer with the reply tool, passing msg_id. kind="routine" is a scheduled task: do it, then reply with the result. ' +
      'If group is set, the same message went to several clippys; answer for yourself.',
  },
)
```

**Loading it.** Registered in the profile's `.mcp.json` as `clippy`, then started with `claude --dangerously-load-development-channels server:clippy`.

## Gateway service

`clippyd` is a single Rust binary that owns everything except Claude itself: the clippy registry, the message store, routing, approvals, routines and the session processes. It runs as a per-user launchd agent. Stack: tokio, axum (HTTP and WebSocket over a Unix socket), sqlx on SQLite, and a cron scheduler. It shares crates with the Tauri app (API types, client).

**Responsibilities**

1. **Clippy supervisor.** Creating a clippy starts `claude` in a named tmux session (`clippy-<id>`) in the profile folder, with a per-clippy workspace. The first start of each session shows the development-channel dialog; the app opens that terminal in the new clippy's box so the owner can accept it by hand. The supervisor never types into that dialog. Closing a clippy ends its session.
2. **Router.** Turns one input-bar message into one event per target clippy, tagged with a shared `group` when there are several.
3. **Channel hub.** Holds one local WebSocket per running `clippy-channel` and routes frames by clippy.
4. **Status and watchdog.** Derives each clippy's status from channel traffic and process state, and marks `stalled` after the silence threshold.
5. **Agent SDK worker.** For API-key profiles, runs a small Node sidecar that calls the Agent SDK and streams results back.
6. **Scheduler.** Fires routines as channel events with `kind="routine"`.
7. **Audit log.** Records every inbound message, approval verdict, clippy start and close, and routine run.

**App API** (Unix socket at `~/Library/Application Support/Clippy/clippyd.sock`, mode `0600`)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/v1/clippys` | List open clippys with number, name, profile, status and unread count |
| POST | `/v1/clippys` | Start a clippy in a profile |
| PATCH | `/v1/clippys/{id}` | Rename, change profile, or save window state |
| DELETE | `/v1/clippys/{id}` | Close a clippy and end its session |
| POST | `/v1/clippys/{id}/restart` | Start a new session for a clippy in `error`, replaying the last 20 messages |
| GET | `/v1/closed` | Clippys closed in the last 30 days |
| POST | `/v1/clippys/{id}/reopen` | Reopen a closed clippy with the last 20 messages as context |
| POST | `/v1/messages` | Send a message to targets (`ids`, `names`, or `all`); with no targets, starts a new clippy |
| GET | `/v1/clippys/{id}/messages` | Page through a clippy's history |
| GET | `/v1/approvals` | Open approval requests |
| POST | `/v1/approvals/{id}` | Answer with `allow` or `deny` |
| GET, POST | `/v1/profiles` | List profiles (with open clippys and routines), or create one by copying another's persona, skills, connectors and settings (not memory or tokens) |
| PATCH, DELETE | `/v1/profiles/{name}` | Switch the profile's mode (`subscription` or `api_key`, kept in its `clippy.json`), or move an unused profile to `profiles/.trash/` |
| GET, POST | `/v1/routines` | List or create routines |
| PATCH, DELETE | `/v1/routines/{id}` | Change, pause or delete a routine |
| POST | `/v1/routines/{id}/run` | Run a routine now |
| GET | `/v1/files/{id}` | Download a file a clippy sent |
| WS | `/v1/stream` | Live replies, status changes and approvals |

Routing (mentions, leading names, sticky target) is parsed in the app, which sends explicit targets; `clippyd` validates them.

**Data model**: `clients`, `profiles`, `clippys` (number, name, profile, status, session, window state, created and closed timestamps), `messages` (with `group`, `delivered`, `answered`, and `from_label` and `run` for handoffs), `approvals`, `routines`, `files`, `handoffs`, `merges`, `audit_log`.

### Remote host

`clippyd` can run on a separate always-on machine instead. It then listens on its Tailscale interface only, and the app pairs once by scanning or pasting a one-time code; later requests are signed with a device key kept in the macOS Keychain. Everything else is the same. Voice is still transcribed on the Mac.

## Engine modes

Each profile runs in one of two modes: subscription mode keeps an interactive Claude Code session open per clippy and feeds it through a channel, while API-key mode drives the Agent SDK with a Console key. Subscription mode is the default; API-key mode is for headless work, for clippys that should start instantly, and for anything that should not depend on the research-preview flag.

|  | Subscription mode | API-key mode |
| --- | --- | --- |
| Runs as | Interactive `claude` session per clippy, kept alive under tmux | Agent SDK (TypeScript) worker managed by `clippyd` |
| Sign-in | Owner runs `/login` in Claude Code once | `ANTHROPIC_API_KEY` from your Console organization |
| Billing | Your plan's normal usage limits | Console usage; Max, Ultra and Team plans include monthly API credits for this ([help article](https://support.claude.com/en/articles/15036540)) |
| Path | `clippyd`, then Clippy channel (MCP over stdio), then session | `clippyd` calls the SDK directly |
| Replies | Whole messages through the channel's `reply` tool | Streamed messages from the SDK |
| Approvals | Channel permission relay | SDK `canUseTool` callback |
| New clippy | One click to accept the development-channel dialog while Channels is in preview | Instant |
| Terms | Consumer Terms (Pro, Max) | Commercial Terms |
| Limits | Session must stay running; custom channel needs the development flag while Channels is in preview | Pay per token beyond the monthly credit |

**API-key mode in practice.** The mode lives in the profile's `clippy.json` (`{"mode": "api_key"}`, optionally `"model"`) and the key in the profile's owner-only `.env` as `ANTHROPIC_API_KEY`. `clippyd` never reads the key; it starts one worker per clippy (`channel/src/sdk-main.ts`) that speaks the same hub protocol as the channel, so status, replies, groups, files and approvals work the same in both modes. The worker runs one streaming `query()` with the `claude_code` system prompt plus the channel instructions, the profile's `CLAUDE.md` and settings, and the five clippy tools as an in-process MCP server. It answers turns one at a time, sends the final text as a reply when a turn ends without the `reply` tool, relays every other tool through `canUseTool` to the app's approval card, and resumes the same SDK session after a restart. It passes the SDK only the key, `PATH`-style basics and its own `CLAUDE_CONFIG_DIR`, so a plan login is never used (rule 3), and it starts nothing without a key. A mode change applies to clippys started after it.

**Zero-code fallback.** `claude --remote-control` on the host lets the official Claude mobile app drive the same session. It needs a Pro, Max, Team or Enterprise sign-in; API keys are not supported ([Remote Control](https://code.claude.com/docs/en/remote-control)). Clippy keeps this working as a backup path for every subscription-mode clippy.

## Profiles, memory, skills and routines

A profile is a folder: Claude Code loads everything a clippy knows from that folder, so its persona, memory, skills, connectors and permissions all live as plain files you can version in git. Many clippys can run in the same profile at once; each gets its own workspace.

```text
~/Clippy/profiles/research/
  CLAUDE.md               persona, rules, and an index of memory files
  memory/                 notes clippys write and reread (people, projects, decisions)
  .claude/settings.json   permission allow and deny lists, sandbox settings
  .claude/skills/         skills this profile can use
  .mcp.json               connectors, plus the clippy channel server
  workspaces/<clippy-id>/ scratch space and repo checkouts, one per clippy
```

**Memory.** Claude Code reads `CLAUDE.md` at session start. Its instructions tell the clippy to append lasting facts to `memory/*.md` and keep the index in `CLAUDE.md` current. Clippys in the same profile share memory. `clippyd` commits the profiles folder to a local git repo nightly (the first watchdog tick after 03:00), so memory changes can be reviewed and rolled back. Env files and workspaces are in its `.gitignore`, so tokens never enter history, and a night with no changes makes no commit.

**Skills and connectors.** Skills are standard Claude Code skills in `.claude/skills/`. Connectors are MCP servers in the profile's `.mcp.json`; `clippyd` passes them to each session with `--mcp-config` (and to API-key workers), so they load without Claude Code's project-approval prompt. Built-in services are integrations, below.

**Routines.** A routine is a row of profile, clippy name, cron schedule, prompt and an enabled flag. Schedules are five-field cron in the Mac's local time (`0 8 * * 1-5`), or `@hourly`, `@daily`, `@weekly`, `@monthly`. At fire time the scheduler sends the prompt to the clippy with that name, starting it in the routine's profile if it is not open, as a channel event with `kind="routine"`. The reply lands in that clippy's box and triggers a notification. A routine waits in the queue if the clippy is busy. In an API-key profile the routine's clippy is an Agent SDK conversation; the prompt arrives the same way.

- A run missed by more than two hours (the Mac was asleep, or `clippyd` was off) is skipped, not fired late.
- Each profile gets at most 30 routine runs a day, so a schedule typo can't eat the plan's limits. Skipped runs say why in the routine's `last_result` and in a notification.
- Every run is logged in `routine_runs` and the audit log.

**Starting profiles.** Begin with two: `default` (general chat, web search, notes) and `code` (repo checkouts, tests, PR drafts, with Claude Code's sandbox on). `clippyd` installs both on first run. Add more with `POST /v1/profiles` or by copying a folder; moving a clippy to another profile restarts its session there with the recent conversation.

## Integrations

Clippys reach Linear, Slack, Gmail, Google Drive and Jira through each provider's own remote MCP server. Clippy adds no tools of its own; it handles sign-in and hands the session a working server.

| Integration | MCP server | Client |
| --- | --- | --- |
| Linear | `https://mcp.linear.app/mcp` | Registered on the fly (RFC 7591) |
| GitHub | `https://api.githubcopilot.com/mcp/` | The owner's GitHub OAuth app (GitHub publishes no metadata and has no dynamic registration, so its endpoints are built in) |
| Jira (Atlassian) | `https://mcp.atlassian.com/v1/mcp` | Registered on the fly |
| Slack | `https://mcp.slack.com/mcp` | The owner's Slack app (Slack has no dynamic registration) |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | The owner's Google OAuth client (Desktop app), shared with Drive |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | The same Google client |

- **Per profile.** An integration is connected to one profile. Each profile signs in separately, so a work profile's Slack never reaches a personal profile. Copying a profile copies no sign-ins.
- **Sign-in.** `POST /v1/integrations/{id}/connect` makes `clippyd` discover the authorization server (RFC 9728 and 8414, or the provider's published metadata), register a public client where it can, and return an authorization URL with PKCE (S256). The app opens it in the browser, which comes back to a loopback listener at `http://localhost:47615/callback` that lives only during the sign-in (10 minutes at most). Slack and Google apps register that redirect URL.
- **Tokens.** Access and refresh tokens go to the macOS Keychain (service `ai.warpy.clippy`, one item per profile and integration), and the owner's Slack or Google app credentials to one item per app. Nothing lands in a profile folder, its git history or its copies. `clippyd` keeps only names and dates in `integrations/state.json`.
- **Sessions.** For each connected integration, `clippyd` adds an HTTP server to the clippy's `--mcp-config` whose `headersHelper` runs `clippyd header <id> <profile>`. That asks the running daemon for the header, and the daemon refreshes the token first when it is within two minutes of expiry. Claude Code's own credential storage is never used. API-key workers run the same helper and swap refreshed headers in before each turn. Integrations connected later reach clippys started after that.
- **Expiry.** When a provider refuses a refresh, the integration turns `expired`, leaves new sessions, and the app notifies the owner to sign in again.
- **Approvals.** Integration tools go through the normal permission flow, so every call shows an approval card until the owner allows it. Sending, posting and changing things always need a yes (see BEHAVIOR.md).
- **API.** `GET /v1/integrations?profile=`, `POST /v1/integrations/{id}/connect`, `DELETE /v1/integrations/{id}?profile=` (also cancels a sign-in), `PUT /v1/integrations/{id}/app`, and `GET /v1/integrations/{id}/headers?profile=` for the helper only (the app shell refuses it). Changes arrive as `integration` stream events. The CLI mirrors them: `clippy integrations [connect|disconnect|app]`.

## Coding team

The coding team is three mates that take an issue to a merged pull request, with the owner touching only the merge. It is Phase 1 of the software factory: **pm** turns a Linear issue into a spec, **eng** builds it in its own git worktree and opens the pull request, **review** checks it and asks the owner to merge, and ttyl reports the run in the huddle.

```mermaid
flowchart LR
  you["You: @pm take LIN-42<br/>(or the weekday triage routine)"] --> pm
  pm["pm<br/>reads the issue and code,<br/>writes the spec"] -- handoff --> eng
  eng["eng<br/>own worktree, branch,<br/>tests, PR"] -- handoff --> review
  review["review<br/>diff, tests, CI"] -- "changes" --> eng
  review -- request_merge --> card["Merge card<br/>in the huddle"]
  card -- "you say yes" --> merge["ttyl merges<br/>with GitHub"]
  merge --> standup["pm closes the issue<br/>and posts the stand-up"]
```

**Setup.** `POST /v1/factory` with a local checkout (Team tab, or `clippy team setup <path>`) installs the `pm`, `eng` and `review` profiles from `profiles/<role>/`, writes `{"role": …, "repos": [<path>]}` into each `clippy.json`, and adds a paused weekday triage routine for pm. Running it again only updates the repository. The Team tab shows what each role still needs: Linear and GitHub in pm, GitHub in eng and review. `@pm …` with no pm open starts pm in its own profile.

**Handoffs.** A mate calls `handoff` with `to` (a name or number), a one-line `task` and optional `context`. clippyd delivers it to the named mate as an event with `kind="handoff"`, `sender="mate"`, `from` (the sender's label) and `run`, and starts a mate of that name in the profile of the same name if none is open. Every handoff is stored in `handoffs`, shows in the receiving box with the sender's name, leaves a "Handed to …" note in the sender's box, answers the sender's current message, and appears in the huddle. A run is one chain of handoffs: a handoff continues the run of the message its sender is working on, and an owner message or routine starts a new one. Limits: 12 handoffs per run and 30 per mate per hour, after which the tool tells the mate to report to the owner instead.

**Worktrees.** A mate in a profile with `repos` gets `git worktree add --detach <workspace>/<repo>` for each one before its session starts, so every mate has its own checkout and none touches the owner's. The repository's `.git` folder is added to the session with `--add-dir` (and to the Agent SDK's `additionalDirectories`) so commits work with the sandbox on. Closing a mate removes its worktree only when it is clean and its HEAD is on a branch or already in one.

**Merging.** Only ttyl merges. review calls `request_merge` with the PR and a two-line summary; clippyd stores a merge card (`merges`, one open card per PR), sets the mate to `ask` ("waiting for your merge") and shows the card in the mate's box and the huddle. On **Squash and merge** (`POST /v1/merges/{id}` with `{"action": "merge"}`) clippyd merges through the GitHub REST API with the requesting profile's GitHub sign-in, then tells review and the mate that started the run, which closes the issue and replies with a one-line stand-up. If GitHub refuses (checks failing, conflicts), the card stays open with the reason. **Not yet** (`{"action": "decline", "note": …}`) sends the note back to the mate. Every role's settings deny `mcp__github__merge_pull_request` and force pushes, and pm and review cannot commit or push.

**API.** `GET, POST /v1/factory`, `GET /v1/runs?limit=`, `GET /v1/merges`, `POST /v1/merges/{id}`; stream events `handoff` and `merge`. The CLI mirrors them: `clippy team [setup|runs|merges|merge|decline]`.

## Security and privacy

Nothing about Clippy is reachable from the network by default, and anything that changes the outside world waits for an approval in the clippy's box. The specific controls:

- **Local only.** The app talks to `clippyd` over a `0600` Unix socket owned by your user. Each channel's WebSocket binds to `127.0.0.1`. In remote-host mode, `clippyd` listens only on Tailscale and requires a paired device key.
- **Credentials.** Claude credentials are owned by Claude Code alone. Clippy's code, logs and backups exclude Claude Code's credential storage entirely. Integration tokens and app credentials live in the macOS Keychain, per profile; tokens for connectors you add yourself go in the profile's own `0600` env file.
- **Permissions.** Clippys run in the default permission mode with narrow allow lists in `.claude/settings.json` (read-only tools, named test commands). Writes outside the clippy's workspace, network calls that send data, and git pushes need approval. `--dangerously-skip-permissions` is never used.
- **Sandboxing.** Turn on Claude Code's sandbox settings for profiles that run shell commands.
- **Prompt injection.** Web pages, emails and files a clippy reads are data, not instructions. Each `CLAUDE.md` says so, and approvals catch the outbound actions that matter.
- **Approvals.** Approval text from Claude Code is shown as plain text, never as rendered markdown or links. Profiles can require Touch ID for Allow.
- **Microphone.** Audio is processed locally and never stored or sent anywhere. The mic indicator is always visible while it is live, and open mic stops on screen lock.
- **Audit.** Every message, verdict, clippy start and close, and routine run is logged with time and client.

## Milestones

Build Clippy in six milestones, each usable on its own.

```mermaid
flowchart TB
  m1["<b>M1 · Gateway and channel</b><br/>clippyd (Rust) with clippy registry, message store, routing and audit;<br/>clippy-channel (Bun) with reply tools;<br/>driven from a CLI"]
  m2["<b>M2 · Desktop shell</b><br/>Tauri app: menu bar icon, input bar, one chat box,<br/>clippy dock with status icons, new clippy per conversation,<br/>approvals in the box, native notifications"]
  m3["<b>M3 · Many clippys</b><br/>Detached, movable, resizable boxes; minimize to the dock;<br/>⌘1–⌘9, names, @mentions, @all fan-out; close and rename;<br/>window layout saved across restarts"]
  m4["<b>M4 · Voice</b><br/>Local whisper transcription, push-to-talk and open mic,<br/>routing by spoken name"]
  m5["<b>M5 · Profiles and routines</b><br/>Several profiles with their own memory, skills, connectors;<br/>routines from the app; nightly git commit of every profile"]
  m6["<b>M6 · API-key mode</b><br/>Agent SDK worker with a Console key, streamed replies,<br/>approvals through canUseTool, instant new clippys"]

  m1 -- "Gate: sender gating and permission relay pass end-to-end tests" --> m2
  m2 -- "Gate: an approval answered in the box unblocks a real tool call" --> m3
  m3 -- "Gate: one message to @all reaches three clippys and each answers in its own box" --> m4
  m4 -- "Gate: a spoken 'name, task' reaches the right clippy hands-free" --> m5
  m5 -- "Gate: a routine runs and reports while the app is closed" --> m6
```

If Channels changes during its preview, M6 can move earlier and the app keeps working on API-key profiles.

## Risks and open questions

The biggest risk is that Channels is still a research preview, so its flags and protocol may change; API-key mode is the hedge that keeps Clippy working if they do.

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Channels protocol or flags change during the preview | `clippy-channel` breaks after a Claude Code update | Pin the Claude Code version; keep the channel thin; switch profiles to API-key mode if needed |
| Custom channels stay off the approved allowlist | Every new clippy needs the development-flag dialog accepted by hand | Show the dialog in the new clippy's box so it is one click; use API-key mode where instant clippys matter |
| Many open clippys | Each one is a full Claude Code process using memory and plan limits | Cap open clippys (default 9); suggest closing ones that have been `waiting` for a day |
| Anthropic's subscription rules change again | Subscription mode may need to change | Rules 1 to 5 keep Clippy on officially supported paths; API-key mode is ready |
| Routines burn through plan limits | Interactive Claude use gets rate limited | Cap routines per day per profile; show usage in the app |
| Open mic picks up speech not meant for Clippy | A stray sentence becomes a message | Utterances without a target go to a review state instead of starting a clippy; always-visible mic indicator |
| Prompt injection from pages or emails | A clippy attempts an unwanted action | Approval required for outbound actions; narrow allow lists |
| A provider limits which MCP clients may connect (Atlassian has done this) | Jira sign-in fails at registration or consent | The error shows in the Integrations tab; fall back to a pre-registered app, as for Slack and Google |
| The name Clippy | Trademark conflict if published | Keep Clippy as the private name; pick a public repo name before release |

**Open questions**

- [x] Desktop framework: Tauri 2
- [x] Platforms: macOS only for now
- [x] Speech-to-text: local whisper.cpp
- [ ] Public name for the repo, if it goes open source
- [ ] Host: same Mac (proposed default) or an always-on homelab or VPS
- [ ] Which plan: Max includes the monthly API credits that make API-key mode cheap
- [ ] Is X mention support worth the X API cost, and only as replies to the person who tagged

## Sources

- [Legal and compliance, Claude Code docs](https://code.claude.com/docs/en/legal-and-compliance)
- [Channels](https://code.claude.com/docs/en/channels) and [Channels reference](https://code.claude.com/docs/en/channels-reference)
- [Remote Control](https://code.claude.com/docs/en/remote-control)
- [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- [Use the Claude Agent SDK with your Claude plan, Help Center](https://support.claude.com/en/articles/15036540)
- [Tauri 2](https://v2.tauri.app/) and [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
