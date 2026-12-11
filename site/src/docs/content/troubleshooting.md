---
title: Troubleshooting
description: Check setup with ttyl doctor, find the daemon's log, and fix the usual suspects.
---

## Start with doctor

```sh
ttyl doctor
```

It checks Claude Code, the background service and Claude Code's sign-in, the same as **Setup…** in the menu bar menu.

## Logs

```sh
tail -f ~/Library/Application\ Support/ttyl/ttyld.log
ttyl watch                      # live events from the daemon
```

## Common problems

### The app says it can't reach ttyld

The background service isn't running. Open **Setup… › Tools** and install the service, or check it by hand:

```sh
launchctl list | grep ai.warpy.ttyl
```

### A mate never answers

- Is the mate's agent signed in? For Claude Code, `claude auth status` should report your account; if not, run `claude auth login`. Other agents sign in with their own CLI (`codex login`, `cursor-agent login`…, see [installation](/docs/installation/#supported-agents)).
- Did you hit a usage limit? The meter beside the model picker turns into `Sends at 20:30`; see [send when the limit resets](/docs/models-and-agents/#send-when-the-limit-resets).
- Is it waiting on you? Press [[⌘0]] and look in *Needs you*.
- In an API-key profile, check that `~/ttyl/profiles/<name>/.env` has `ANTHROPIC_API_KEY`.

### A mate is stalled

A hollow ring means no progress for a while. [[⌘.]] stops the turn; `ttyl restart <mate>` restarts a mate whose session died, with its recent conversation.

### I can't start another mate

Sessions run up to what your Mac's free memory holds, at least three and at most 32. Under macOS memory pressure no more start, and at critical pressure not even three. ttyl settles the mate that has been idle longest to make room; when all are busy, a message to a sleeping mate waits until one finishes, and its status says so. To make room now, archive one ([[⌘⇧W]]) or settle one in the inbox ([[⌘E]]).

### Voice doesn't hear me

Check **System Settings › Privacy & Security › Microphone** for ttyl, and that the speech model finished downloading in **Setup… › Tools**. Add tricky names to **Words to listen for**.

### Notifications don't show

They only show when the mate's box isn't visible. Check **Settings › Voice & alerts** and **Send a test**, then macOS's own notification settings for ttyl.

### An integration says "Sign in again"

The provider refused a token refresh. Click **Sign in** in **Settings › Apps**.

### The app won't open ("unidentified developer")

Beta builds aren't notarized yet. Right-click ttyl in Applications and choose **Open**, or:

```sh
xattr -dr com.apple.quarantine /Applications/ttyl.app
```

## Still stuck?

Open an issue on [GitHub](https://github.com/warpy-ai/ttyl/issues) with the output of `ttyl doctor` and the end of `ttyld.log`.
