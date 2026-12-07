---
title: Headless host
description: Run ttyld and its mates on a Linux server or a Mac mini with no desktop app open, set up with one command.
---

A headless host is a machine that runs mates with nobody at it: a Linux box that is on all the time, or a Mac mini in a closet. It runs ttyld as a background service, with no desktop app. `ttyl setup --headless` sets it up.

> [!NOTE]
> Hosts are being built in stages. Today a headless host runs ttyld, its mates and the tailnet listener, and you reach it with the `ttyl` CLI over SSH or from your phone. Showing its mates in another machine's app comes with pairing hosts (`ttyl host pair`).

## Before you start

- **The `ttyl` and `ttyld` tools.** On Linux, install the `.deb`, the Arch package or the CLI tarball (`ttyl-cli_<version>_<target>.tar.gz`) from the [releases](/docs/installation/#download), and put both on your `PATH`. On a Mac, install the app once; its tools are inside it.
- **A coding agent, signed in.** For example Claude Code: install it, then run `claude auth login` on the host. Over SSH it prints a link to open in any browser.
- **Tailscale**, signed in to the same account as your other machines.
- **Log in as yourself.** Run setup in an SSH session or at the console as the user the mates should run as. `su` and `sudo -u` don't start a systemd user session, and setup stops with a message if there isn't one.

## Run setup

```sh
ttyl setup --headless
```

It prints one row per step, with a command to run for any step it can't finish by itself:

```text
ok    ttyld    ~/.config/systemd/user/ttyld.service runs /usr/bin/ttyld
ok    linger   ttyld starts at boot, with nobody logged in
ok    agents   ready: Claude Code; signed out: Codex
           fix: codex login
ok    tailnet  linux-box.tail1234.ts.net (you@example.com)
ok    listener listening on 100.101.102.103:37130

Ready. To add it to your hub, run `ttyl host pair` here.
```

1. **Service.** It installs the background service and starts ttyld from it. A ttyld you started by hand is stopped first, so the service can take over.
2. **Staying up.** It checks what keeps the service running with nobody at the machine (see below).
3. **Agents.** It checks which coding agents are installed and signed in. At least one must be ready for a mate to start.
4. **Tailnet.** It checks that Tailscale is running and signed in, then turns on the tailnet listener, the same switch as **Settings › Phone**. ttyld listens on the host's Tailscale addresses only, port **37130**, and lets in only your own Tailscale account. See [how it's locked down](/docs/phone/#how-its-locked-down).

Setup only changes things in your own account. Fixes that need `sudo` are printed for you to run. Running it again is safe: it rewrites the service and checks everything again. When something is still left, it exits with status 1.

## Linux

ttyld runs as a systemd user unit, `~/.config/systemd/user/ttyld.service`. systemd restarts it when it fails. Its log is `~/.local/share/ttyl/ttyld.log`.

Without **lingering**, systemd stops your user services when your last session ends, which on a server means when SSH disconnects. Setup turns lingering on. If your system doesn't let you do that without root, it prints the fix:

```sh
sudo loginctl enable-linger "$USER"
```

With lingering on, ttyld starts at boot with nobody logged in.

```sh
systemctl --user status ttyld      # is it running?
journalctl --user -u ttyld         # systemd's view of its starts and stops
loginctl show-user "$USER" --property=Linger
```

Tailscale on a server: install it, then `sudo systemctl enable --now tailscaled` and `sudo tailscale up --operator="$USER"`. Setup prints these when Tailscale isn't running.

## macOS

ttyld runs as a launch agent, `~/Library/LaunchAgents/ai.warpy.ttyl.ttyld.plist`, in your login session. A Mac mini with no screen needs two more things, and setup checks both:

- **Automatic login**, so the session (and ttyld) comes back after a restart: **System Settings › Users & Groups › Automatically log in as** your account. FileVault turns automatic login off, because the disk needs a password at boot; with FileVault on, someone has to unlock the Mac after each restart.
- **No system sleep**, so mates keep working with no one at the Mac:

  ```sh
  sudo pmset -a sleep 0 autorestart 1
  ```

  `autorestart` starts the Mac again after a power cut.

If you run setup over SSH before anyone has logged in to the Mac, setup writes the launch agent, and ttyld starts at the next login.

## Check on it later

```sh
ttyl doctor            # tools, the service and sign-in
ttyl service status    # whether the service runs this ttyld and is up
ttyl ls                # the host's mates
```
