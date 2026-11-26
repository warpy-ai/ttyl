---
title: Installation
description: Download the Mac app, install the two tools it needs, and let first-run setup check the rest.
---

## Requirements

| What | Why |
| --- | --- |
| macOS on Apple Silicon or Intel | ttyl is a native Mac app (Tauri). |
| [Claude Code](https://code.claude.com) | Every mate drives your installed `claude` binary. |
| [Bun](https://bun.sh) | Runs the small worker each mate talks through. |
| A Claude plan or a Console API key | Mates use your plan's limits, or bill per token on an API key. |

Optional: [Tailscale](https://tailscale.com) for [phone access](/docs/phone/), and other coding agents (Codex, Gemini CLI…) if you want [mates on them](/docs/models-and-agents/#other-agents).

## Download

Builds are attached to each [GitHub release](https://github.com/warpy-ai/clippy/releases). Pick the file for your Mac:

| File | For |
| --- | --- |
| `ttyl_<version>_aarch64.dmg` | Apple Silicon (M1 and later) |
| `ttyl_<version>_x64.dmg` | Intel |
| `ttyl_<version>_<arch>.app.zip` | The same app, zipped |
| `ttyl-cli_<version>_<target>.tar.gz` | The `ttyl` and `ttyld` command-line tools on their own |
| `SHA256SUMS.txt` | Checksums for all of the above |

Open the `.dmg` and drag **ttyl** to Applications.

> [!WARNING]
> Beta builds are not notarized yet. The first time, right-click **ttyl** in Applications and choose **Open**, or run `xattr -dr com.apple.quarantine /Applications/ttyl.app`.

Verify a download if you like:

```sh
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

## Install the tools

If you don't have them yet:

```sh
curl -fsSL https://bun.sh/install | bash
npm install -g @anthropic-ai/claude-code
claude auth login        # sign in with your Claude account, in Anthropic's own flow
```

First-run setup can run these installers for you in a visible Terminal window, so you can skip this step and let it do the work.

## First-run setup

The first launch opens setup in the panel above the input bar. Every step can be revisited, and nothing blocks you: an unmet requirement turns **Continue** into **Continue anyway**.

1. **Tools.** Claude Code, Bun, the background service (`ai.warpy.ttyl.ttyld`, a launch agent) and the speech model (optional, about 140 MB). Each row shows its version and one action.
2. **Permissions.** Notifications, Automation for Terminal, Microphone (optional) and Input Monitoring (optional). Each row says why ttyl wants it.
3. **Claude.** Use your Claude plan (recommended), which opens `claude auth login` in Terminal and waits for `claude auth status`, or a Console API key, which opens the profile's `.env` in TextEdit. ttyl never reads the key.
4. **First mate.** An optional name and first message. It answers in its box.

Open setup again any time from **Setup…** in the menu bar menu. The same checks run in a terminal:

```sh
ttyl doctor
```

## Build from source

You need Rust, Bun and Claude Code.

```sh
git clone https://github.com/warpy-ai/clippy && cd clippy
cargo build
(cd channel && bun install)
cd app && bun install && bun run tauri dev   # builds ttyld, starts it, opens the app
```

`bun run dev` in `app/` shows the UI alone in a browser against a demo daemon, which is handy for UI work. See [releases](/docs/releases/) to make the same bundles CI makes.
