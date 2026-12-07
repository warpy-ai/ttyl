---
title: CLI
description: The ttyl command talks to the same daemon as the app. Script your mates, check setup with ttyl doctor, and manage profiles, routines, plugins and the team.
---

`ttyl` is a small client for `ttyld`, the background daemon that owns every mate. It talks over ttyld's Unix socket (`--socket`, or `TTYL_SOCKET`), so anything you do in the CLI shows up in the app at once.

```sh
ttyl --help
ttyl <command> --help
```

## Mates

```sh
ttyl ls                                   # open mates
ttyl new --name scout --profile code      # start one
ttyl send "what's on my calendar?"        # no target: a new mate
ttyl send @1 "and tomorrow?"              # by number
ttyl send @research check the PR comments # by name
ttyl send @all stand-up please
ttyl log research                         # its conversation
ttyl rename 3 api
ttyl restart research                     # a mate whose session died
ttyl archive research                     # saves memory, leaves the roster, keeps its sessions
ttyl archived                             # archived in the last 30 days
ttyl reopen <id>
ttyl watch                                # print live events
ttyl status                               # who is doing what
ttyl status --line                        # one line, for a statusline
ttyl ls --json                            # for scripts and editor plugins
ttyl log research --last 5 --json
```

## Asking about code

`ttyl ask` sends one mate a quote of some code with your question, and with `--wait` prints the reply to that exact message. It's what the [Neovim plugin](/docs/neovim/) uses, and it works from any shell.

```sh
ttyl ask eng --file src/refs.ts --lines 42-51 --wait "why does this skip refs in parens?"
git diff | ttyl ask review --stdin --lang diff --wait "anything risky here?"
bun test 2>&1 | ttyl ask eng --stdin --wait "why did this fail?"
ttyl ask 3 --wait --json "status?"        # {mate, msg_id, reply, options}
```

The target is a number, a name, or a new name (a new mate starts). `--steer` lets a busy mate take it in mid-turn. `--timeout` (seconds, default 900) caps the wait.

## Approvals

```sh
ttyl approvals                            # pending tool calls
ttyl allow <approval>
ttyl deny <approval>
```

## Profiles

```sh
ttyl profiles                             # list
ttyl profiles new work --from code        # persona, skills, connectors (not memory)
ttyl profiles rm work                     # to the trash folder
ttyl profiles mode work api-key           # or: subscription
ttyl move research work                   # restart a mate in another profile
```

## Routines

```sh
ttyl routines
ttyl routines add morning-brief "0 8 * * 1-5" "Summarise my inbox" [--profile work]
ttyl routines run <id>
ttyl routines on <id>
ttyl routines off <id>
ttyl routines rm <id>
```

## Integrations

```sh
ttyl integrations [--profile work]
ttyl integrations connect linear --profile work
ttyl integrations disconnect linear --profile work
ttyl integrations app slack --client-id 123.456    # secret from TTYL_CLIENT_SECRET or stdin
```

## Plugins

```sh
ttyl plugin
ttyl plugin add owner/repo
ttyl plugin add https://github.com/acme/plugins marketplace-plugin
ttyl plugin rm my-plugin
```

## Coding team

```sh
ttyl team                                 # each workspace's team and its roles
ttyl team setup 2                         # set the team up in workspace 2
ttyl team issues 2 jira                   # its issues come from Jira
ttyl team off 2
ttyl team runs
ttyl team merges
ttyl team merge <id>
ttyl team decline <id> please add a test
```

## Other

```sh
ttyl doctor                               # check Claude Code, the service and sign-in
ttyl service install                      # run ttyld as a service (launchd; systemd on Linux)
ttyl service status
ttyl setup --headless                     # set up a server or Mac mini to run mates (see Headless host)
ttyl mcp [--allow-approvals]              # serve ttyl over MCP on stdio
```

## The app's hotkeys

What the global keys do, as commands for a desktop to bind where ttyl can't register keys itself ([Linux on Wayland](/docs/keyboard-shortcuts/#linux-on-wayland)):

```sh
ttyl app toggle                           # what ⌥Space does
ttyl app talk start                       # push to talk: press…
ttyl app talk stop                        # …and release
ttyl app talk toggle                      # start, or stop and send
ttyl app open-mic                         # what ⌥⌘V does
```

## The daemon

`ttyld` runs as a launch agent (`ai.warpy.ttyl.ttyld`) installed by first-run setup, so mates and routines keep running when the app is closed.

On Linux, `ttyl service install` writes a systemd user unit (`~/.config/systemd/user/ttyld.service`) and turns on lingering, so ttyld starts at boot and keeps running after you log out of SSH. Its log is `~/.local/share/ttyl/ttyld.log`.

For a machine with no desktop app, `ttyl setup --headless` does this and checks the rest: lingering, the agents' sign-in and the tailnet listener. See [Headless host](/docs/headless/).

```sh
ttyld                     # default engine: the Agent SDK worker, no terminals
ttyld --engine tmux       # opt in: interactive claude sessions in tmux
ttyld --engine manual     # plumbing only, for development
```
