# Hosts: mates on more than one machine

Status: phases 1 to 3 built: `GET /v1/host`, the `host` device kind and `ttyl host pair` (#414), `ttyl setup --headless` (#415), and federation in the hub (#416). The rest is design, the target that the Hosts epic and its issues build from.

Today every mate runs on the Mac (or Linux or Windows box) where the app runs. Hosts lets one ttyl run mates on any of your machines: a Linux box that is on 24/7, a Mac mini in a closet, the gaming PC while you're away from it. You still talk to all of them from one bar, one inbox and one phone.

The idea came from a "dorm data center" setup: seven machines on one Tailscale network, agents placed on whichever machine has room, personal machines lent to the pool after 10 idle minutes, and the same machines running CI instead of paying for hosted runners. ttyl already has most of the pieces for this. ttyld is a long-running daemon on macOS (launchd) and Linux (a systemd user unit with lingering, `crates/ttyl-setup/src/systemd.rs`), and it already listens on the tailnet for the phone (`crates/ttyld/src/remote.rs`).

## Out of scope

- **Pooling AI subscriptions.** Hosts never shares one person's Claude, Codex or Gemini login with another person, and never rotates through several accounts to get around usage limits. Each host runs mates on the login of the person who owns that host, as ttyl does today. When a plan hits its limit, ttyl holds the work until it resets, as it already does.
- **Being a general compute cluster.** Hosts runs mates and the checks they need. It is not a job scheduler for arbitrary workloads.

## Words

- **Host**: a machine that runs ttyld and can run mates. Every ttyl install is a host.
- **Hub**: the ttyld that your clients (desktop app, phone, `ttyl` CLI) talk to. It knows the other hosts and shows their mates as if they were its own. Any host can be the hub. The best hub is one that is always on.
- **Peer**: a host that a hub has paired with.

## Decisions

These are recommendations. Lucas can change any of them before the build starts.

1. **Federation lives in ttyld, not in the app.** The hub's ttyld pairs with peers, merges their mates into its own `/v1/mates` and `/v1/stream`, and proxies requests to them. Every client then gets hosts for free: the desktop app, the phone and the CLI all keep talking to one ttyld and need no new connection logic. The other option, where the desktop app connects to every ttyld itself, would have to be built again for the phone and the CLI.
2. **v1 covers your own machines only.** A peer must be signed in to Tailscale as the same user as the hub. This is the same check that `remote.rs` already makes for the phone. Machines that belong to a teammate come later (phase 9), with stricter rules.
3. **Mates stay where they start.** A mate's session, worktree and processes live on one host. Moving a mate to another host is an explicit action (phase 8), not something that happens in the background.
4. **The hub doesn't have to be awake for work to continue.** Peers run their mates on their own. If the hub sleeps, the mates keep working, and the hub catches up through the stream resume (`?epoch=&since=`) when it wakes.

## Architecture

```
  desktop app ─┐                        ┌─ peer: linux-box  (24/7)
  phone ───────┼─ hub ttyld ── tailnet ─┼─ peer: mac-mini   (24/7)
  ttyl CLI ────┘   (any host)           └─ peer: gaming-pc  (when idle)
```

- Every host runs its own ttyld, with its own profiles, agent logins, workspaces and mates.
- The hub keeps a list of peers in `data_dir/hosts.json`: id, name, tailnet DNS name, port, and the bearer token it got when it paired.
- For each online peer, the hub keeps one WebSocket open to the peer's `/v1/stream`. It adds `host` to every event and passes the events on to its own clients.
- Requests for a peer's mate go to the peer. The hub forwards the request and adds its token.

### Pairing a host

On the new host:

```
ttyl host pair          # prints a code and the host's tailnet name; valid 5 minutes
```

On the hub: **Settings › Hosts › Add host**, or `ttyl hosts add <code> --host <tailnet name>`. Under the hood, this reuses the phone's pairing flow (`POST /v1/pair`) with a new device kind, `host`. The new kind gets its own route allowlist (see Security).

A headless Linux box needs no desktop app: `ttyl setup --headless` installs the systemd unit, turns on lingering, checks that the agent CLIs are signed in, and turns on the tailnet listener.

What phase 1 built:

- `ttyl host pair` turns on tailnet access if it is off, then asks ttyld for a host code (`POST /v1/remote/pair` with `{"kind":"host"}`) and prints it with the tailnet name. A host code sits beside the phone's (`RemoteView.host_pairing`), so neither replaces the other.
- The hub sends `POST /v1/pair` with `{"code", "name", "kind":"host"}`. The code decides the kind; a `kind` that doesn't match counts as a wrong code. The answer carries `kind`, and `DeviceView.kind` tells phones from hosts. Devices saved before this are phones.
- The host allowlist is `remote::allowed_host`: the phone's routes, plus `/v1/host` and `/v1/version`, starting, closing and reopening mates, terminals, reading workspaces, and image previews. Workspace setup (create, put, patch, delete) waits for phase 5.
- `GET /v1/host` reads the mode and maximum from `host.json` in ttyld's data folder (default `always`, 8 mates); `PATCH /v1/hosts/{id}` on the hub comes in phase 3. `ttyl host status` prints it.

### What phase 3 built

The hub side lives in `crates/ttyld/src/federation.rs`.

- `data_dir/hosts.json` (mode 0600) keeps each peer: id, name, address, port, the token from pairing, and the messages held for it. `GET /v1/hosts` never shows the token.
- `POST /v1/hosts {code, address, port?, name?}` sends the code to the peer's `POST /v1/pair` as kind `host`. The id is a slug of the peer's name (`linux-box`) and never changes. `PATCH /v1/hosts/{id}` renames it on the hub and sets mode and maximum on the peer (`PATCH /v1/host`, which the host allowlist now covers). `DELETE` forgets it and asks the peer to drop the hub's token. The CLI: `ttyl hosts`, `ttyl hosts add <code> --host <name>`, `ttyl hosts rm <id>`.
- One `/v1/stream` per peer through `ttyl-client` (`Client::tcp` with the token, `StreamCursor`), reconnecting with `?epoch=&since=` and a backoff of 1 to 30 seconds. `GET /v1/host` every 30 seconds fills `PeerView.status` and notices a peer that went away without closing the socket.
- Mate-scoped events (mates, messages, turns, sessions, approvals, terms, artifacts, merges, notes) go out on the hub's stream with every id prefixed `{host}:` and the frame's `host` set. The peer's own alerts, usage, settings, routines and workspace events stay with it; the hub's alert rules make the alerts from the forwarded events. A peer's mate seen for the first time doesn't buzz for what it was already doing.
- The app API's middleware sends any request with a `{host}:` segment (mates, terms, approvals, messages, merges, artifacts) to that peer, prefix off and token on, and puts the prefix back on JSON answers. WebSockets (terminals, step output) are bridged. `POST /v1/messages` splits its targets: local ones stay, each peer gets its part. `POST /v1/mates {host}` starts the mate on that peer; `auto` is refused until phase 6.
- A peer that drops shows its mates `unreachable` ("linux-box is offline"), and `GET /v1/mates/{id}` answers from the hub's copy. Messages sent to them are held in `hosts.json`, show in the mate's `queued`, can be removed from there, and go out in order once the peer is back.

Not yet: a peer's mates aren't remembered across a hub restart until the peer answers; attachments and uploads are paths on the hub, which a peer can't read.

### What phase 5 built

- `POST /v1/workspaces/place {key, name, repos, worktrees, context}` on a peer (`crates/ttyld/src/core/placed.rs`, on the `host` allowlist): `repos` are `origin` URLs. The peer matches each by a normalized `host/owner/name` (`git@github.com:o/r.git`, `https://github.com/O/r` and `ssh://git@github.com:22/o/r` are one repository) against its workspaces' checkouts and ttyl's clone folders, and clones the rest from GitHub into `~/ttyl/checkouts/<owner>/<name>`. It keeps one workspace of its own per `key` (`{hub}:{n}`, in the `placed_for` column), updated on every placement; its mates get worktrees as on the hub.
- `POST /v1/mates {host, workspace}` on the hub places the workspace first (up to 15 minutes, for a clone), then starts the mate in the peer's number for it. `hosts.json` keeps each peer's `{peer n: hub n}`, and every `workspace` number in a peer's answers and events is swapped to the hub's (and back in requests).
- `WorkspaceView.hosts`: `local` (this ttyld; `CreateMate.host: "local"` means here, and no peer gets that id), then every peer when each repository has a remote off the disk. A plain folder, a checkout with no `origin`, or one whose `origin` is a path keeps the workspace on `local`, and starting it on a peer answers 409.
- `?host={id}` on any request sends it to that peer, and renumbers `/v1/workspaces/{n}/…`: an image preview (`POST /v1/previews?host=`), a workspace's headless browser (`/v1/workspaces/{n}/browser?host=`). Files, artifacts and their changes, terminals and step output already go by the peer's prefixed ids.
- `MateSet.remote` on a peer's mate: `vscode://vscode-remote/ssh-remote+<address><root>`. The desktop app's Open in editor / Open folder use it, because the mate's folder isn't on the Mac.

Not yet: workspace variables stay on the hub (their values never leave the ttyld that holds them); a mate moved to another workspace on a peer keeps the peer's numbering unless that workspace was placed there.

### API changes (ttyl-api)

- `GET /v1/host` on every ttyld returns this host's status:
  - name, OS, architecture, ttyld version
  - CPU cores, load average, free memory, and whether it is on battery
  - seconds since the owner last touched the keyboard or mouse (where the OS can tell)
  - agents installed and signed in, and their usage-limit state
  - running and maximum mates
  - mode (`always`, `when_idle`, `manual`) and whether it is lending right now
- `GET /v1/hosts`, `POST /v1/hosts` (with a pairing code), `PATCH /v1/hosts/{id}` (name, mode, maximum mates) and `DELETE /v1/hosts/{id}`, on the hub.
- `MateView.host: Option<String>`. `None` means this ttyld. On the hub, a peer's mate ids get a prefix, `{host}:{id}`, so ids from different hosts never clash. The prefix is opaque to clients.
- `CreateMate.host: Option<String>`: a host id, or `"auto"`. Left out, the mate runs on the hub, as today.
- `WorkspaceView.hosts`: the hosts where this workspace can run, `local` first (see Workspaces).
- A new mate state, `unreachable`: the host is offline. It is shown apart from `error`, because the mate may still be working.

### Workspaces on other hosts

A workspace's `dirs` are paths, and paths differ from machine to machine. On a peer, ttyld finds each repository of the workspace by its `origin` remote URL:

1. A checkout under the peer's own workspace roots with the same `origin`.
2. Otherwise, a clone made on demand into `~/ttyl/checkouts/<owner>/<name>`, using the GitHub sign-in that ttyld already has.

Worktrees per mate work as they do today, on the peer. A workspace with a plain folder that isn't a git repository can run only on the host where that folder is.

Files, diffs, terminals (`/v1/terms/{id}/io`), previews and the headless browser are already served by ttyld, so the hub proxies them. "Open in Finder" and "Open in editor" for a peer's mate open the file through the API. For a whole folder, they offer a `vscode://vscode-remote/ssh-remote+<host>/…` link or show the path.

### Placement

The new-mate sheet and the input bar get a host picker. The default is **Auto** when more than one host is online. Auto picks among the eligible hosts:

- online, and not paused for its owner (see Lending)
- has the agent the mate needs, signed in and under its usage limit
- can reach the workspace's repositories
- below its maximum mates

Among those, Auto picks the lowest score. The score is running mates divided by maximum mates, plus a penalty for CPU load above 70%, low free memory, or running on battery. A tie goes to the hub, so that files stay close. The reason for each pick is shown on the mate: "on linux-box, least busy".

### Lending idle machines

Each host has a mode:

- **Always**: a server. It takes work at any time.
- **When idle**: a personal machine. It takes new work only after N minutes without keyboard or mouse input (default 10).
- **Manual**: it takes only mates that you start on it by name.

Idle time comes from each OS: `HIDIdleTime` from IOKit on macOS, `IdleHint` from logind or the compositor's idle-notify on Linux (Hyprland: `ext-idle-notify`; GNOME: Mutter's IdleMonitor), and `GetLastInputInfo` on Windows.

When the owner comes back to a lending machine, Auto stops sending it work at once. What happens to the mates already running is a setting:

- **Finish the turn, then pause** (default): the mate finishes its current turn, and its queue is held.
- **Keep going quietly**: the agent processes run at a lower priority (`nice` on macOS and Linux, below-normal priority on Windows).
- **Pause now**: stop the turn, as the stop button does.

A held mate shows "paused, owner is back" and continues when the host is idle again. You can also move it (phase 8).

Lending never sends a mate's work through another person's login. In v1, every host belongs to the same person.

### Moving a mate

`Move to host…` in the mate menu:

1. Wait for the mate's turn to end.
2. Commit work in progress to the mate's branch as a WIP commit, and push it.
3. Copy the agent's session transcript to the new host. For Claude Code, this is the session JSONL file.
4. On the new host, check out the branch in a new worktree and resume the session (`--resume`).
5. Close the mate on the old host.

Agents that can't resume a session start fresh, with a summary of the conversation instead.

### Checks on hosts

A coding mate can run the repository's checks on a host other than its own. For example, a mate on the Mac runs the Linux checks on linux-box. `run_checks` is a mate tool. It takes a host (or `auto`) and a command list. By default, the command list comes from the repository's `AGENTS.md` or `CLAUDE.md` "Checks" section. The tool streams the output back to the mate's box and returns the exit status.

As an option, setup can register a host as a GitHub Actions self-hosted runner for a repository, so the repository's own workflows run on your machines. ttyl installs the runner and keeps it running with launchd or systemd. It never changes workflow files. This matters for warpy-ai: hosted Linux jobs are currently refused for billing.

## Security

- **Transport**: HTTP inside WireGuard on the tailnet addresses only, as the phone already uses. HTTPS through `tailscale cert` follows when the phone gets it.
- **Who can be a peer**: in v1, the same Tailscale user as the hub, not a tagged node, and holding a token from pairing. These are the same four checks that `remote.rs` makes for the phone.
- **The `host` allowlist**: wider than the phone's. It covers creating, moving and stopping mates; workspaces and their repositories; files, diffs, terminals and previews; and `/v1/host`. It never covers setup, secrets, integration tokens, profiles' `.env` files or the pairing of other devices. A hub can't read a peer's credentials.
- **Permissions**: a mate on a peer follows the permission mode of its profile on that peer. Asks and approvals come to you through the hub, as they do today.
- **Audit**: each peer records which hub started or moved each mate and when. **Settings › Hosts** shows it.

## UI

- **Settings › Hosts**: one row per host, with a status dot, a load bar, mates running out of the maximum, the mode, and when it was last seen. Here you can add a host, rename it, set its mode and maximum, remove it, and see the audit log.
- **Host badge**: when more than one host is set up, a mate's avatar in the bar, the inbox and its box header carries a small host tag (the first letter, or an icon the owner picks). With one host, nothing changes.
- **Host picker**: in the new-mate sheet and as `/host` in the input bar. It defaults to Auto, and you can address a specific host with `@linux-box`.
- **Hosts panel**: a fleet view that shows each host with its load and its mates, like the bar but grouped by machine. You can drag a mate onto a host to move it.
- **Offline**: a host that goes offline greys out its mates and shows "linux-box offline since 14:02". Messages to them queue on the hub and go out when the host is back.
- **Phone**: the phone pairs with the hub and sees every host's mates. The host tag shows on the honeycomb bubbles.

## Phases

| # | Phase | Size | Depends on |
|---|-------|------|------------|
| 1 | Host status endpoint and `host` pairing kind | M | — |
| 2 | Headless host install (Linux first) | S | — |
| 3 | Federation in the hub: peers, merged stream, proxy, offline state | L | 1 |
| 4 | Desktop and phone UI: Settings › Hosts, badges, picker, Hosts panel, docs | M | 3 |
| 5 | Workspaces on peers: repositories by remote, clone on demand, proxied files and terminals | M | 3 |
| 6 | Auto placement | M | 4, 5 |
| 7 | Lending idle machines | M | 6 |
| 8 | Move a mate between hosts | L | 5 |
| 9 | Checks on hosts and optional self-hosted runner | M | 5 |
| 10 | Teammates' hosts (later) | M | 7 |

Phase 10, teammates' hosts: a peer signed in as a different Tailscale user, added by name on both sides. Mates that run for another person on your machine must use a profile in API-key mode (billed per token to that person's or the team's Console organization). They never use the host owner's personal plan login. They run in a separate OS user or container, and they see only the workspaces that were shared.

## Open questions for Lucas

1. Is the hub in ttyld (recommended) or in the app?
2. Should v1 be your own machines only (recommended)?
3. When the owner comes back to a lending machine, should the default be "finish the turn, then pause" (recommended)?
4. Should the GitHub self-hosted runner be in scope, or only `run_checks`?
5. Should Windows hosts be in v1, or macOS and Linux first (recommended: macOS and Linux first)?
