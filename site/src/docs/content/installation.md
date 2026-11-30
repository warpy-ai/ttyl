---
title: Installation
description: Download the Mac app, install Bun and the coding agents you use, and let first-run setup check the rest.
---

## Requirements

| What | Why |
| --- | --- |
| macOS on Apple Silicon or Intel | ttyl is a native Mac app (Tauri). |
| At least one coding agent | Every mate drives an agent CLI you installed and signed in to. [Claude Code](https://code.claude.com) is the default and the one setup checks; Codex, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code and Kimi Code work too. |
| [Bun](https://bun.sh) | Runs the small worker each mate talks through. |
| Your agents' own plans | Mates use each agent's own subscription limits. Claude mates can also bill per token on a Console API key. |

Optional: [Tailscale](https://tailscale.com) for [phone access](/docs/phone/).

### Supported agents

| Agent | Install and sign in once |
| --- | --- |
| Claude Code | `claude auth login` |
| Codex | `codex login` |
| Antigravity | `agy acp --login` |
| Gemini CLI | `gemini` with a Gemini API key (`GEMINI_API_KEY`) |
| Cursor | `cursor-agent login` |
| OpenCode | `opencode auth login` |
| GitHub Copilot | `copilot`, then `/login` |
| Goose | `goose configure` |
| Qwen Code | `qwen`, then pick a sign-in |
| Kimi Code | `kimi`, then `/login` |

The model menu lists the ones it finds on your Mac. See [other agents](/docs/models-and-agents/#other-agents).

## Download

Builds are attached to each [GitHub release](https://github.com/warpy-ai/ttyl/releases). Pick the file for your Mac:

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
# and any others you use, each with its own CLI: codex login, cursor-agent login…
```

First-run setup can run these installers for you in a visible Terminal window, so you can skip this step and let it do the work.

## First-run setup

The first launch opens setup as a sheet inside the ttyl window. Every step can be revisited, and nothing blocks you: an unmet requirement turns **Continue** into **Continue anyway**.

1. **Tools.** Claude Code, Bun, the background service (`ai.warpy.ttyl.ttyld`, a launch agent) and the speech model (optional, about 140 MB). Each row shows its version and one action.
2. **Permissions.** Notifications, Automation for Terminal, Microphone (optional) and Input Monitoring (optional). Each row says why ttyl wants it.
3. **Claude.** Use your Claude plan (recommended), which opens `claude auth login` in Terminal and waits for `claude auth status`, or a Console API key, which opens the profile's `.env` in TextEdit. ttyl never reads the key.
4. **First mate.** An optional name and first message. It answers in its box.

Open setup again any time from **Setup…** in the menu bar menu. The same checks run in a terminal:

```sh
ttyl doctor
```

## Build from source

You need Rust, Bun and at least one coding agent (Claude Code is the default).

```sh
git clone https://github.com/warpy-ai/ttyl && cd ttyl
cargo build
(cd channel && bun install)
cd app && bun install && bun run tauri dev   # builds ttyld, starts it, opens the app
```

`bun run dev` in `app/` shows the UI alone in a browser against a demo daemon, which is handy for UI work. See [releases](/docs/releases/) to make the same bundles CI makes.
