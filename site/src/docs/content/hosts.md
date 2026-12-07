---
title: Hosts
description: Run mates on more than one of your machines and talk to all of them from one bar, one inbox and one phone.
---

Hosts lets one ttyl run mates on several of your machines: a Linux box that is on all the time, a Mac mini in a closet, your laptop. You still talk to every mate from one input bar, one inbox and one phone.

- A **host** is a machine that runs ttyld and can run mates. Every ttyl install is a host.
- The **hub** is the ttyld your app, phone and `ttyl` CLI talk to. It knows the other hosts and shows their mates as if they were its own. Any host can be the hub; the best one is always on.
- A **peer** is a host that the hub has paired with.

Each host runs its own mates, with its own agent logins and workspaces. The hub only shows them and passes your messages on. If the hub sleeps, the peers' mates keep working.

> [!NOTE]
> For now, hosts are your own machines on your own Tailscale account. A peer must be signed in to Tailscale as the same user as the hub, the same check [phone access](/docs/phone/#how-its-locked-down) makes.

## Add a host

On the new machine:

1. On Linux or a machine with no desktop app, run `ttyl setup --headless` first. See [headless host](/docs/headless/).
2. Run `ttyl host pair`. It prints a code and the machine's tailnet name. The code is good for 5 minutes.

```text
Code:  K7QM-4XRP
Host:  linux-box.tail1234.ts.net
```

On the hub, open **Settings › Hosts › Add host…** and enter the code and the tailnet name. Or from a terminal:

```sh
ttyl hosts add K7QM-4XRP --host linux-box.tail1234.ts.net
```

The host's id is a short form of its name (`linux-box`) and never changes.

## Settings › Hosts

One row per host, with:

- a status dot: online or offline
- a load bar: mates running out of its maximum
- its mode: **Always**, **When idle** or **Manual**
- its maximum mates
- when it was last seen

From a row you can rename the host, set its mode and maximum, or remove it (`ttyl hosts rm linux-box`). Removing a host forgets it and its mates on the hub, and the host drops the hub's access.

Below the rows, **Activity** lists what happened: hosts added, renamed and removed, and mates started on a host.

## The host tag

With more than one host, each mate's avatar in the bar, the inbox and the box header carries a small letter for its host: **L** for `linux-box`, **M** for `mac-mini`. With one host nothing changes.

## Start a mate on a host

New mates start on the hub unless you pick another host:

- **The host button**, beside the model button in the input bar. It shows when you have more than one host and you're starting a new mate.
- **`/host linux-box`** picks the host for the next new mate. `/host here` goes back to this machine.
- **`@linux-box`** at the start of a message starts a new mate on that host. `@linux-box @scout fix the build` names it scout.

Choosing the least busy host for you comes later.

## The Hosts panel

`/hosts`, or **Hosts** in the command palette, opens a fleet view above the input bar: each machine with its load and its mates. Pick a mate to address it. Moving a mate from one host to another comes later.

## When a host goes offline

Its mates grey out and show **linux-box offline since 14:02**. They may still be working on the host. Messages you send them wait on the hub and go out in order when the host is back; until then they show in the mate's queue, where you can remove them.

## On the phone

The iPhone pairs with the hub, so it sees every host's mates. With more than one host, the host tag shows on the honeycomb bubbles, and an offline host's mates turn grey.

## From the terminal

```sh
ttyl hosts                                  # each host, online or not, and its mates
ttyl hosts add <code> --host <tailnet name> # on the hub: pair with a host
ttyl hosts rm <id>                          # on the hub: forget a host
ttyl host pair                              # on the new host: print a code
ttyl host status                            # this host's load, agents and mates
```

`ttyl hosts add` takes `--name` to call the host something else on the hub. `ttyl hosts ls --json` and `ttyl host status --json` print JSON.
