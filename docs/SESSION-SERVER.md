# ttyl session server — a Rex-style ttyld

Status: draft spec, 2026-11-29, with its status updated 2026-12-03. Session terminals landed in PR 129 (merged 2026-11-29). Nothing else here is built beyond what "What ttyld has today" lists. The open decisions are at the end.

## Goal

One server on the Mac owns every mate, every terminal and every editor a mate's session uses. Any number of clients attach to it and detach from it without anything stopping: the desktop app, a torn-off window, the iPhone, a second Mac, the `ttyl` CLI, ttyl.nvim, and other agents through `ttyl mcp`. Closing a client never stops work. A client that reconnects, after a tunnel or a lid close, gets exactly what it missed.

Rex (Superlogical's terminal) is built this way: the app is only a client, and the `rex` server keeps sessions alive. This spec takes the parts of Rex's server that fit ttyl and maps them onto `ttyld`, which already does most of the job. It isn't a rewrite and it doesn't make ttyld speak Rex's protocol.

## What Rex's server is

From Rex's own API catalog (`rex api list --json`, API revision 27, as vendored in the public `rexrs` SDK) and the Rex Rune compatibility notes:

| Part | How Rex does it |
| --- | --- |
| Listeners | A Unix socket for the local user, plus Tailscale (system Tailscale, or a built-in copy so the machine joins the tailnet itself) and HTTPS/WSS. SSH hosts work by forwarding the Unix socket. Default port 37129. |
| Control plane | One WebSocket, `GET /api/control`, subprotocol `rex.control.v1`. JSON requests, replies and events on the same connection. 73 methods in namespaces `session`, `block`, `client`, `server`, `hosts`, `data`, `target`, `help`. |
| Versioning | The client sends HELLO with the API revisions it speaks (0 to 27), the server picks one in WELCOME, and every feature is gated on the negotiated revision. Old clients keep working. |
| Self-description | `help.all` (also `GET /api/help`) returns every method with input and output JSON Schema, examples and validation notes, plus each block type's methods. The Rust SDK is generated from it. `/llms.txt` serves the same to agents. |
| Object model | host › session › window › layer and split › block. A block is a typed thing with its own methods and events (`com.superlogical.terminal`: write, resize, pwd, process, program_status, title…). |
| Attach | A connection is a client with a `client_id`. `session.bootstrap` attaches and returns the current view with a `seq`; the client applies the view, then every event with a higher `seq`. Reattaching keeps the same `client_id`. Detaching hands a block it owned to the next client in line. |
| Data plane | Terminal bytes don't go over the control socket. `data.connect` gives a one-time ticket (60 s), the client opens `/api/data` with subprotocol `rex.data.terminal.v1` and sends the ticket in its HELLO. A ticket is bound to the caller's identity and used up even when the handshake fails. |
| Identity | Every connection has a `principal` fixed when it opens: a Unix peer (uid, gid, pid) or a Tailscale node (user id, login, node, tags). `server.whoami` shows it. Some methods, like `server.stop`, only work over the local socket. |
| Reliability | A client that falls more than 8 MiB of events behind is disconnected rather than silently skipping events. Creation methods take an `idempotency_key`, so a retry returns the first answer. |
| Restore | With restore on, a server restart brings sessions back, and "Program Resume" relaunches trusted programs (built-in rules for `claude`, `codex`, `opencode`), for example `claude --resume <id>`. Untrusted ones come back as a plain shell. |
| Status | OSC 7501 (idle, working, done, blocked, error) from programs in a terminal, OSC 9 and 777 notifications, OSC 9;4 progress, BEL. Claude Code emits OSC 7501. |
| Agents | `rex skill` lets an agent open tabs and splits, write to panes and read them. |

## What ttyld has today

| Rex part | ttyld on `main` | Gap |
| --- | --- | --- |
| Server owns sessions | Yes. ttyld is a launchd agent and every mate's session is its child (`engine.rs`). The app is a client of the Unix socket. | None |
| Local listener | Unix socket, mode 0600 (`lib.rs`) | No peer uid check. Fine while the socket is 0600 in a 0700 folder |
| Tailnet listener | `remote.rs`: tailnet addresses only, port 37130, `tailscale whois` same user and untagged, paired bearer token, phone allowlist | One fixed scope (phone). Plain HTTP inside WireGuard |
| Control plane | REST over `/v1/*`, plus `/v1/stream` WebSocket with `hello`, `epoch`, `seq` and `?since=` resume (`stream.rs`, protocol 2) | No client identity, no revision negotiation, no catalog |
| Self-description | `ttyl mcp` tools, `docs/SPEC.md` | Nothing machine-readable; Swift and TypeScript types are written by hand |
| Terminals | PR 129 (merged 2026-11-29): `terms.rs` with portable-pty, 256 KB scrollback, `/v1/mates/{id}/terms`, `/v1/terms/{id}/io` WebSocket, `ttyl term` | Terminal bytes share the auth path of everything else; no resume offset; no tickets; terminals die with ttyld |
| Restore | Mates resume their agent session after a restart (`channel/src/sdk.ts` keeps the session id; Codex and ACP keep theirs) | Terminals don't come back |
| Status from programs | Mate status comes from the channel | No OSC parsing in terminals |
| Agents drive the server | `ttyl mcp`, `ttyl` CLI | Mates can't open or read tabs yet |
| Remote hosts | Phone only. SPEC.md's "Remote host" section is a plan | The desktop app can't attach to another machine's ttyld |

So the work is: make clients first-class (identity, revisions, catalog), give terminals their own data plane with tickets and offsets, make terminals survive restarts, and let more kinds of client attach with the right scope.

## Design

### Object model

```
host (one ttyld)
└── workspace
    └── mate                 ← Rex "session"
        ├── conversation     ← a block: turns, replies, asks (exists)
        ├── term: shell      ← blocks from PR 129
        ├── term: run        (dev server, tests)
        ├── term: nvim
        └── later: diff, file, preview
```

A mate is the unit you attach to. Its blocks are tabs. ttyld keeps each mate's tab list (order, labels, which one is in front) so the Mac, a torn-off window and the phone show the same tabs. Window geometry, tiling and box positions stay on each client, as they are now.

Every block has an id (`term_…`, the mate id for its conversation), a `kind`, and a small set of methods. New kinds join later without changing the protocol.

### Clients and identity

A client is one connection to `/v1/stream`. On connect it sends who it is and which revisions it speaks:

```
GET /v1/stream?rev=3-5&since=…&epoch=…
Ttyl-Client-Info: {"kind":"app","platform":"macos","name":"ttyl","version":"0.4.0","label":"studio"}
```

The `hello` frame grows three fields:

```json
{"type":"hello","protocol":2,"rev":5,"revs":[3,5],"client_id":"client_8f2…",
 "principal":{"kind":"local","uid":501},"host":"studio","epoch":"…","seq":1234}
```

- `client_id` is stable for a device: the app keeps it and sends it back on reconnect (`?client=`), so a reconnect is the same client, not a new one.
- `principal` is decided once when the connection opens: `local` (Unix socket) or `tailnet` (whois user, node, device id). `GET /v1/whoami` returns the same, for display only.
- REST calls carry `Ttyl-Client: <client_id>`. ttyld records it in the audit log, so "allowed from iPhone" and "sent from the CLI" are visible, and so the phone can tell which approvals it answered itself.
- New stream events `client_connected` and `client_gone`, and `GET /v1/clients`, give presence: the Mac can show "iPhone is watching pam", and the phone can show "open on the Mac".

### Revisions

ttyld gets one integer API revision. Stream protocol 2 becomes revision 2; this spec starts at 3.

- The server supports a range `[min, max]`; the client sends its range; the hello picks the highest both speak. Without `rev`, a client gets revision 2 behaviour, so the shipped iPhone build keeps working.
- Within a revision, changes are only additive (new fields, new events, new routes). A field changing meaning, or a route going away, needs a new revision.
- ttyld keeps supporting a revision for at least 90 days after a newer iPhone build ships, since App Store and TestFlight updates lag.
- Each catalog entry says `since_rev`, and the server refuses a call newer than the connection's revision with `409 revision_too_low`.

### Catalog and generated clients

`GET /v1/help` returns the whole API from one source:

```json
{"rev":5,"revs":[2,5],
 "methods":[{"name":"mates.send","method":"POST","path":"/v1/messages",
   "input":{…JSON Schema…},"output":{…},"example":{…},
   "scopes":["local","phone"],"since_rev":2,"notes":["…"]}],
 "events":[{"type":"term","schema":{…},"since_rev":3}],
 "blocks":[{"kind":"term","methods":["input","resize","ticket","close"]}]}
```

- Schemas come from the `ttyl-api` types with `schemars`, so they can't drift from the code.
- The phone allowlist (`remote::allowed`) is derived from each entry's `scopes`, so a new route is local-only until someone says otherwise, and the catalog says who may call it.
- Generated code: Swift types for `ios/TtylKit` and TypeScript types for `app/src/lib`, checked by CI ("generated files are up to date"), so the three stop being hand-synced.
- `GET /llms.txt` (local and phone scope) serves a plain-text version for agents, alongside `ttyl mcp`.

### Data plane for terminals

Terminal bytes get their own WebSocket, like Rex, instead of riding the REST auth path:

1. `POST /v1/terms/{id}/ticket` returns `{"ticket":"…","expires_in_ms":60000}`. The ticket is random (128 bits), works once, is bound to the caller's principal and that terminal, and is used up even if the handshake fails.
2. The client opens `GET /v1/data` with subprotocol `ttyl.data.term.v1` and sends the ticket as its first frame, with the last byte offset it has (`0` for none).
3. ttyld answers `ok` or `reject` with a reason (unknown or used ticket, wrong principal, gone).

Why tickets: a WebSocket from the Tauri webview or a browser can't set an `Authorization` header, so today the token would have to go in the URL, where it ends up in logs. A ticket that works once for one terminal is safe to put anywhere.

Frames are binary, one type byte first:

| Type | Direction | Body |
| --- | --- | --- |
| `0x01` output | server → client | u64 offset of the first byte, then the bytes |
| `0x02` input | client → server | bytes typed or pasted |
| `0x03` resize | client → server | u16 cols, u16 rows |
| `0x04` size | server → client | the size the terminal has now, and who set it |
| `0x05` exit | server → client | i32 exit code |
| `0x06` reset | server → client | the client's offset is too old: clear, then full scrollback follows |

Every byte a terminal prints has an offset that only grows. A reconnecting client sends its offset and gets only the tail when it's still in the 256 KB ring, or `reset` plus the whole ring when it isn't. A client that falls 8 MiB behind is closed, and reconnects with its offset.

`/v1/terms/{id}/io` from PR 129 stays for one revision, then goes.

### Who drives a terminal

Two clients can't both set a terminal's size. A terminal has one driver: the client that last typed into it or pressed Take over. The size follows the driver. Everyone else sees the same bytes at that size. The phone shows a wide terminal zoomed to fit with horizontal scroll, and has a Take over button that resizes it to the phone. When the driver detaches, the next attached client in line becomes the driver, as Rex hands over blocks. Mates writing to a terminal (below) never become its driver.

### Scopes

Every paired device gets a scope when it's paired, shown in Settings › Devices:

| Scope | Who | Can |
| --- | --- | --- |
| `local` | The Unix socket | Everything |
| `mac` | Another Mac of the same Tailscale user | Everything a person at that Mac would do, except server-only calls: shutdown, secrets and Keychain, pairing other devices, remote access settings |
| `phone` | iPhone | Today's allowlist, plus viewing terminals; typing in them only when "Allow typing in terminals" is on for that device (off by default), with Face ID on the phone |
| `viewer` | Any device the owner adds this way | Read only: mates, messages, terminals. Can't send, answer or type |

Every remote request still passes the four checks in SPEC.md's "Remote access" (tailnet address, same-user whois, device token, scope). Typing into a shell is running commands on the Mac, so it's never on by default for anything but `local` and `mac`.

### Surviving restarts

What survives what:

| Event | Mates | Terminals today | Terminals with this spec |
| --- | --- | --- | --- |
| App quits or crashes | Keep running | Keep running | Keep running |
| Phone loses signal | Keep running; stream resumes by `seq` | — | Keep running; data resumes by offset |
| ttyld restarts or upgrades | Restart, resume the agent session | Gone | Restored |
| Mac reboots | Restart, resume | Gone | Restored |

Restore works like Rex's Program Resume, without a background holder process:

- ttyld keeps each terminal in a `terms` table (mate, kind, command, cwd, title, tab order) and writes its scrollback to `terms/<id>.log` (capped at 256 KB) every few seconds and on shutdown.
- On start, a `shell` comes back as a new shell in the same folder, with its old scrollback above a line saying ttyld restarted. An `nvim` comes back with the same files, and with ttyl.nvim it restores its session (`:mksession`). A `run` comes back stopped, with a Run again button, unless it was opened with `restart: true` (a dev server), then it's run again.
- A program that the terminal was running in the foreground (Claude Code, Codex, vim) is relaunched only when a built-in rule trusts it (`claude --resume <id>`, `codex resume <id>`, `nvim`). Anything else comes back as a shell.

The other way to do this is a tiny separate process that holds the pseudo-terminals (like tmux's server), so a ttyld upgrade wouldn't even interrupt a dev server. That's one of the decisions below.

### Status from terminals

ttyld reads these escape sequences from every terminal's output (and passes them through unchanged):

- OSC 7501 status: `idle`, `working`, `done`, `blocked`, `error`. Shown on the tab, and a `blocked` terminal puts its mate in Needs you, so Claude Code running in a terminal tab gets the same inbox treatment as a mate.
- OSC 9 and OSC 777 notifications become `alert` events, with the same rules as mate alerts.
- OSC 9;4 progress shows on the tab. BEL marks the tab unseen.

### Mates drive their own tabs

The ttyl channel gives every mate these tools, the ttyl version of `rex skill`:

| Tool | Does |
| --- | --- |
| `open_tab` | Opens a shell, a run or nvim in its own session (at most 8, as PR 129 already limits) |
| `run_in_tab` | Runs a command in a visible terminal, so the owner watches it and can take over |
| `read_tab` | The last lines of a terminal, at most 200, with escape codes removed |
| `show_file` | Opens a file at a line in the mate's nvim tab, or in the box's File tab |
| `close_tab` | Closes a tab the mate opened |

These follow the mate's permission mode, like its Bash tool. A mate can only touch its own tabs, never another mate's.

### Remote hosts

The desktop app attaches to another machine's ttyld (SPEC.md "Remote host", phase 5 of the phone plan):

- Settings › Hosts lists This Mac plus ttylds found on the tailnet (`tailscale status` peers owned by the same user, checked on port 37130 with `/v1/health`). Pairing works like the phone's, with scope `mac`.
- Each workspace belongs to one host. The workspaces row shows a host badge on workspaces that aren't local. Sending, tabs and terminals work the same; voice is still transcribed on the Mac you're at.
- The CLI and ttyl.nvim take `--host` or `TTYL_HOST`.

### Built-in Tailscale (later)

Rex can join the tailnet itself, so the machine doesn't need the Tailscale app. ttyld could do the same with `tsnet` (Go, so a small sidecar) or the Rust `tailscale` bindings once they're usable. It makes setup easier for people without Tailscale, but adds a second device per Mac on the tailnet and a Go sidecar. Not in the first phases.

## API changes

| Method | Path | Scope | Rev | Purpose |
| --- | --- | --- | --- | --- |
| GET | `/v1/help` | local, mac, phone | 3 | The catalog |
| GET | `/llms.txt` | local, mac, phone | 3 | The catalog for agents |
| GET | `/v1/whoami` | all | 3 | The connection's principal and scope |
| GET | `/v1/clients` | local, mac | 3 | Attached clients, which mate each is looking at |
| WS | `/v1/stream` | all | 3 | Adds `rev`, `client`, `client_id`, `principal`, `client_connected`, `client_gone` |
| GET, PUT | `/v1/mates/{id}/tabs` | all (PUT not viewer) | 4 | The mate's tab order and the tab in front |
| POST | `/v1/terms/{id}/ticket` | per scope | 4 | One-time data ticket |
| WS | `/v1/data` | ticket | 4 | Terminal bytes, `ttyl.data.term.v1` |
| POST | `/v1/terms/{id}/drive` | per scope | 4 | Take over a terminal |
| PATCH | `/v1/remote/devices/{id}` | local | 4 | Change a device's scope or its typing toggle |
| GET | `/v1/hosts` | local | 6 | Other ttylds on the tailnet |

Every POST that creates something (`/v1/messages`, `/v1/mates`, `/v1/mates/{id}/terms`, `/v1/approvals/{id}`, `/v1/merges/{id}`) accepts `Idempotency-Key` (at most 128 bytes). A repeat with the same key, route and principal within 10 minutes returns the first answer. The phone sends one with every action, so a retry over a bad network never sends a message twice or answers an approval twice.

## Phases

Each phase ships alone and keeps older clients working.

| Phase | What | Size | Needs |
| --- | --- | --- | --- |
| 1 | Revisions, client ids, principals, `/v1/whoami`, `/v1/clients`, audit by client, `Idempotency-Key` | M | — |
| 2 | Catalog with schemars, scopes drive the allowlist, `/llms.txt`, generated Swift and TypeScript, CI freshness check | M | — |
| 3 | Data plane: tickets, `/v1/data`, offsets, driver and Take over; app's TerminalView moves to it | M | PR 129 (merged) |
| 4 | Terminals survive restarts, Program Resume rules, OSC 7501, 9, 777, 9;4 | M | Phase 3 |
| 5 | Terminals on the iPhone (view, Take over, typing toggle), device scopes in Settings | M | Phases 3 and 4 |
| 6 | Mate tab tools in the channel | S | Phase 3 |
| 7 | Desktop attaches to another host's ttyld, `--host` in the CLI and ttyl.nvim | L | Phases 1 to 3 |
| 8 | Built-in Tailscale | L | Decision 5 |

## Not doing

- Speaking Rex's own protocol (`rex.control.v1`). Rex is closed and invite-only, and its model (windows, layers, splits) is a terminal multiplexer's, not ttyl's.
- A Lua config, SSH hosts, or listeners outside the tailnet. Tailscale is the only remote path.
- Server-side window layout. Tabs are shared; where boxes and tiles sit stays on each client.
- Linux and Windows servers here. See the Linux port plan.

## Decisions for Lucas

1. **Control plane.** Keep REST for commands and make `/v1/stream` the client's connection (recommended: the CLI, `ttyl mcp`, the app and the phone all keep working, and this is phases 1 and 2 at M each), or move everything onto one Rex-style control WebSocket with requests and events on the same socket (cleaner on paper, but it rewrites every client, about L+).
2. **Terminals across ttyld upgrades.** Restore them after a restart from saved state (recommended, phase 4), or add a small separate process that holds the terminals so even a ttyld upgrade doesn't interrupt a running dev server (more moving parts, another launchd agent).
3. **Typing in terminals from the phone.** View by default, typing behind a per-device toggle with Face ID (recommended), or allow typing for every paired phone.
4. **Shared tabs.** ttyld keeps each mate's tab list so every client shows the same tabs (recommended), or each client keeps its own.
5. **Built-in Tailscale.** Later, after phase 7 (recommended), or now, so people without the Tailscale app can pair a phone.

Phase 3 builds on the terminals PR 129 landed.
