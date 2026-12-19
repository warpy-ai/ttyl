# ttyl

*ttyl: talk to you later.*

A crew of coding agents on your desktop: Claude Code, Codex, Gemini, Cursor and more, from one input bar. Each mate is a real agent session running on your own machine, on your own subscriptions.

<p align="center">
  <a href="https://ttyl.sh/download?utm_source=github&utm_medium=readme&utm_campaign=launch&utm_content=download_button"><img src="https://img.shields.io/badge/Download%20ttyl-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-111111?style=for-the-badge" alt="Download ttyl for macOS, Windows and Linux"></a>
</p>

<!-- TODO(#928): replace this still with the 20-30 s GIF of the crew map and router once the demo exists. -->
<p align="center">
  <img src="docs/designs/crew-router/shots/C2CrewFull.dark.png" alt="The ttyl crew view: every mate and what it is doing" width="860">
</p>

Every conversation is a small "mate" parked beside one input bar, and each mate is a real coding agent session running on your own machine: Claude Code, Codex, Antigravity, Gemini CLI, Cursor, OpenCode and more. Talk to one, several or all of them from a single input bar, by typing or by voice. [ttyl.sh](https://ttyl.sh)

## Supported agents

| | Agent | Maker | Sign in once with | Pick it with |
| --- | --- | --- | --- | --- |
| <img src="docs/agents/claude.svg" width="20" alt=""> | Claude Code (default) | Anthropic | `claude auth login` | `/model opus`, `sonnet`, `haiku` |
| <img src="docs/agents/codex.svg" width="20" alt=""> | Codex | OpenAI | `codex login` | `/model codex` |
| <img src="docs/agents/antigravity.svg" width="20" alt=""> | Antigravity | Google | `agy acp --login` | `/model antigravity` |
| <img src="docs/agents/gemini.svg" width="20" alt=""> | Gemini CLI | Google | `gemini` with a Gemini API key | `/model gemini` |
| <img src="docs/agents/cursor.svg" width="20" alt=""> | Cursor | Anysphere | `cursor-agent login` | `/model cursor` |
| <img src="docs/agents/opencode.svg" width="20" alt=""> | OpenCode | SST | `opencode auth login` | `/model opencode` |
| <img src="docs/agents/copilot.svg" width="20" alt=""> | GitHub Copilot | GitHub | `copilot`, then `/login` | `/model copilot` |
| <img src="docs/agents/goose.svg" width="20" alt=""> | Goose | Block | `goose configure` | `/model goose` |
| <img src="docs/agents/qwen.svg" width="20" alt=""> | Qwen Code | Alibaba | `qwen` | `/model qwen` |
| <img src="docs/agents/kimi.svg" width="20" alt=""> | Kimi Code | Moonshot AI | `kimi`, then `/login` | `/model kimi` |

One crew can mix them, and `@all` reaches every mate whatever it runs on. Claude Code runs through the Claude Agent SDK, Codex through `codex app-server`, and the rest through the [Agent Client Protocol](https://agentclientprotocol.com). Each agent is the unmodified CLI, signed in by you; ttyl never reads, copies or passes along any agent's credentials. See [models and agents](https://ttyl.sh/docs/models-and-agents/).

ttyl is not affiliated with Anthropic, OpenAI, Google or any other agent maker. Their marks belong to them and are shown only to say which agents ttyl runs (icons from [LobeHub Icons](https://github.com/lobehub/lobe-icons), MIT).

- [profiles/default/CLAUDE.md](profiles/default/CLAUDE.md): the default persona

## Layout

| Path | What |
| --- | --- |
| `crates/ttyl-api` | Types shared by the daemon, the channel and the app |
| `crates/ttyl-client` | Client for ttyld's socket API |
| `crates/ttyl-desk` | macOS desktop notifications and speech helpers |
| `crates/ttyl-preview` | Off-screen WebKit renderer for `preview` |
| `crates/ttyl-setup` | First-run checks shared by the app's setup window and `ttyl doctor` |
| `crates/ttyld` | The daemon (`ttyld`) and a terminal client (`ttyl`) |
| `app` | The desktop app: Tauri shell (`src-tauri`) and React UI (`src`) |
| `channel` | `ttyl-channel`: the worker that drives each mate's agent (Agent SDK, Codex app-server or ACP) and the MCP channel Claude Code sessions load (Bun; releases ship it compiled as `ttyl-worker`) |
| `ios` | The iPhone app and `TtylKit` Swift package |
| `nvim` | ttyl.nvim: ask mates about code from Neovim through the `ttyl` CLI |
| `profiles` | Built-in profile personas (`default`, `code`, `pm`, `eng`, `review`) |
| `site` | The website (Vite, React, Tailwind), deployed to Vercel by `.github/workflows/deploy-site.yml` |

## Running it

You need Rust, [Bun](https://bun.sh) and at least one coding agent signed in. Claude Code (`claude auth login`) is the default; add any of the [others](#supported-agents) and pick them per mate. `cargo run --bin ttyl -- doctor` checks Claude Code and the background service.

```sh
cargo build
(cd channel && bun install)
cargo run -p ttyld            # starts the daemon; keep it running
cargo run -p ttyld --bin ttyl -- send "what's on my calendar?"
cargo run -p ttyld --bin ttyl -- ls
cargo run -p ttyld --bin ttyl -- send @1 "and tomorrow?"
```

Each mate runs its agent in the background (Claude Code through the Agent SDK on your own `claude` sign-in, the others through their own CLIs), so there is no terminal to watch. `ttyld --engine tmux` runs mates as interactive `claude` sessions in tmux instead; each new one then asks once, in its terminal, to load ttyl's development channel.

To try the plumbing without Claude, run the daemon with `--engine manual` and start the channel yourself with `TTYL_ENV_FILE=<data dir>/mates/<id>/env bun channel/src/index.ts`.

### Profiles and routines

```sh
ttyl profiles                                    # default, code, pm, eng, review come built in
ttyl profiles new work --from code               # copies rules, skills, connectors; not memory
ttyl move research work                          # restart a mate in another profile
ttyl routines add morning-brief "0 8 * * 1-5" "Summarise my inbox and calendar"
ttyl routines                                    # next run, last result
ttyl routines run <id>                           # now, ignoring the schedule
```

A routine sends its prompt to the mate with its name, starting it if needed. Profiles live in `~/ttyl/profiles` and are committed to a local git repo every night.

### Integrations

Linear, Slack, Gmail, Google Drive and Jira connect per profile, from **Apps…** in the menu bar or `ttyl integrations` in the CLI. Sign-ins run in your browser and the tokens stay in your macOS Keychain.

```sh
ttyl integrations                                 # status in the default profile
ttyl integrations connect linear --profile work   # opens the browser to sign in
ttyl integrations app slack --client-id 123.456   # optional: use your own Slack or Google OAuth app
ttyl integrations disconnect linear --profile work
```

Release builds ship ttyl's own Slack and Google OAuth apps, so those connect in one click. To use your own instead (or in a local build without them), register an app with the redirect URL `http://localhost:47615/callback` (Google: an OAuth client of type Desktop app, with the Gmail and Drive APIs turned on). A local build picks up ttyl's apps from `TTYL_GOOGLE_CLIENT_SECRET` and `TTYL_SLACK_CLIENT_SECRET`.

### API-key mode

A profile can run its Claude mates on a Console API key instead of your plan. They are then billed per token on your Console organization.

```sh
ttyl profiles mode work api-key                  # or: subscription
printf 'ANTHROPIC_API_KEY=sk-ant-...\n' > ~/ttyl/profiles/work/.env
chmod 600 ~/ttyl/profiles/work/.env
```

You can also switch it in the app under Profiles. The key stays in that file: `ttyld` only checks that it exists, the snapshot never commits it and a profile copy never takes it. The worker (`channel/src/sdk-main.ts`) gives the SDK only that key and its own config folder, so it never uses a plan login. Without a key, the mate answers with where to put one.

## The desktop app

```sh
cd app && bun install
bun run dev                      # the UI alone in a browser, against a demo daemon
bun run tauri dev                # the real app (macOS): builds ttyld, then starts it if it isn't running
```

`bun run tauri dev` builds `ttyld` first and points the app at it, so there is nothing else to start. If the app logs `can't reach ttyld`, check `~/Library/Application Support/ttyl/ttyld.log`, or run `cargo run -p ttyld` in another terminal to see the daemon's own output.

`bun run tauri:sandbox` runs a dev copy beside your own ttyl without touching it: its own ttyld, data, profiles and WebKit storage in a temp folder, the identifier `ai.warpy.ttyl.sandbox`, the dev server on port 1421 (`TTYL_VITE_PORT`), and no launch agent or global hotkeys. Quitting it stops its ttyld. `scripts/sandbox-app.sh` explains the variables behind it.

The app puts the workspace tabs in the title bar, the input bar at the bottom (⌥Space shows and hides it), and tiled chat boxes above it. Type `@` to pick a mate, `@all` for everyone, or start with a name (`research, find…`). ⌘1 to ⌘9 target mates in the current workspace roster, ⌘0 opens the router panel (the inbox where Crew is off), and ⌘N clears the target.

On first launch a setup window walks through the tools (installs run visibly in Terminal), the ttyld launch agent, macOS permissions, Claude Code sign-in or an API key, and a first mate. Open it again any time from "Setup…" in the menu bar menu; `bun run dev` shows it at `/?sheet=setup`.

To start over as a new user, `scripts/reset-local.sh` lists everything ttyl left on this Mac: the data folder, `~/ttyl`, the launch agent, web view storage, Keychain items, privacy permissions and a mounted installer. Add `--yes` to remove it all; `--builds` also drops the build caches and `--claude` Claude Code's history of mates. The repo and your Claude Code sign-in stay.

Voice is transcribed on your Mac with whisper.cpp; the model (about 140 MB) downloads the first time you use it. Hold ⌃⌥Space or the mic button to talk, and release to send after a short pause (Esc cancels). ⌥⌘V, or ⌥-click on the mic, toggles open mic: say a mate's name ("research, check my PRs") and it goes there, follow-ups within 20 seconds go to the same mate, and anything unaddressed waits in a tray above the bar. In the browser demo the mic is simulated.

## Releases

Push a tag like `v0.1.0` and the Release workflow (`.github/workflows/release.yml`) builds ttyl on Apple Silicon and Intel runners and attaches `ttyl_<version>_aarch64.dmg`, `ttyl_<version>_x64.dmg`, zipped `.app`s, the `ttyl`/`ttyld` CLI tarballs and `SHA256SUMS.txt` to that tag's GitHub release. Linux runners (x86_64 and aarch64) add `ttyl_<version>_amd64.deb` / `_arm64.deb`, `ttyl_<version>_x86_64.AppImage` / `_aarch64.AppImage` and a CLI tarball each. An Arch container repacks the x86_64 `.deb` as `ttyl-bin-<version>-1-x86_64.pkg.tar.zst` for Arch and Omarchy (`packaging/arch/PKGBUILD`). Windows runners (x64 and arm64) add `ttyl_<version>_x64-setup.exe` / `_arm64-setup.exe`, a per-user NSIS installer that needs no administrator, and a CLI zip each (`ttyl-cli_<version>_<target>.zip`). Before it updates or uninstalls, the installer stops the app, `ttyld` and its workers running from the install folder (`app/src-tauri/nsis/hooks.nsh`). The Windows installer isn't signed yet, so SmartScreen warns on first run (More info, then Run anyway). The version comes from the tag. `sh scripts/release-build.sh` makes the same files locally in `dist/release/`.

The app bundle carries `ttyld`, `ttyl-worker` (the channel and Agent SDK worker compiled with Bun), and `ttyl-preview` in `Contents/MacOS`, so owners don't install Bun; the coding agents come from their Mac. Building from source still needs Bun. Without Apple signing secrets the builds are ad-hoc signed and not notarized; the workflow's header lists the secrets that turn signing and notarization on.

## Tests

```sh
cargo test --workspace
cargo build -p ttyld && (cd channel && bun test)   # unit, invariant, and e2e tests
(cd app && bun test src)                              # UI, keys, theme, i18n, and routing tests
(cd app/src-tauri && cargo test)                      # shell, CSP, resampler, speech detector
nvim --headless -u NONE -l nvim/tests/smoke.lua       # ttyl.nvim, against a stub ttyl
```

## Contributing

We don't take pull requests. Have your agent open an issue describing the bug or idea, and our agents usually turn it around fast. [CONTRIBUTING.md](CONTRIBUTING.md) says what makes a good issue; security reports go through [SECURITY.md](SECURITY.md), never a public issue.
