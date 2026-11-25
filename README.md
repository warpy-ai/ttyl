# Clippy

A personal agent that lives on your Mac. Every conversation is a small "clippy" parked in the top-left corner of the screen, and each clippy is a real Claude Code session running on your own machine. Talk to one, several or all of them from a single input bar, by typing or by voice.

Clippy, powered by Claude. Claude only ever runs as the unmodified Claude Code binary, signed in by you; Clippy never touches Claude credentials. See the [compliance rules](docs/SPEC.md#compliance-rules).

- [docs/SPEC.md](docs/SPEC.md): architecture and milestones
- [docs/DESIGN.md](docs/DESIGN.md): how the desktop app looks and feels
- [docs/BEHAVIOR.md](docs/BEHAVIOR.md): how clippys think and talk
- [profiles/default/CLAUDE.md](profiles/default/CLAUDE.md): the default persona

## Layout

| Path | What |
| --- | --- |
| `crates/clippy-api` | Types shared by the daemon, the channel and the app |
| `crates/clippy-client` | Client for clippyd's socket API |
| `crates/clippy-setup` | First-run checks shared by the app's setup window and `clippy doctor` |
| `crates/clippyd` | The daemon (`clippyd`) and a terminal client (`clippy`) |
| `app` | The desktop app: Tauri shell (`src-tauri`) and React UI (`src`) |
| `channel` | `clippy-channel`, the MCP channel each Claude Code session loads (Bun) |
| `profiles/default` | The default profile's persona |
| `site` | The website (Vite, React, Tailwind), deployed to Vercel by `.github/workflows/deploy-site.yml` |

## Running it

You need Rust, [Bun](https://bun.sh), tmux and Claude Code signed in with `/login`. `cargo run --bin clippy -- doctor` checks all of that, plus the background service.

```sh
cargo build
(cd channel && bun install)
cargo run -p clippyd            # starts the daemon; keep it running
cargo run -p clippyd --bin clippy -- send "what's on my calendar?"
cargo run -p clippyd --bin clippy -- ls
cargo run -p clippyd --bin clippy -- send @1 "and tomorrow?"
```

Each new clippy starts `claude` in a tmux session named `clippy-<id>`. The first time, Claude Code asks you to accept the development channel; attach with `tmux attach -t clippy-<id>` and accept it by hand (Clippy never does this for you). The clippy shows `ask` until you do.

To try the plumbing without Claude, run the daemon with `--engine manual` and start the channel yourself with `CLIPPY_ENV_FILE=<data dir>/clippys/<id>/env bun channel/src/index.ts`.

### Profiles and routines

```sh
clippy profiles                                    # default and code come built in
clippy profiles new work --from code               # copies rules, skills, connectors; not memory
clippy move research work                          # restart a clippy in another profile
clippy routines add morning-brief "0 8 * * 1-5" "Summarise my inbox and calendar"
clippy routines                                    # next run, last result
clippy routines run <id>                           # now, ignoring the schedule
```

A routine sends its prompt to the clippy with its name, starting it if needed. Profiles live in `~/Clippy/profiles` and are committed to a local git repo every night.

### Integrations

Linear, Slack, Gmail, Google Drive and Jira connect per profile, from **Integrations…** in the menu bar or the CLI. Sign-ins run in your browser and the tokens stay in your macOS Keychain.

```sh
clippy integrations                                 # status in the default profile
clippy integrations connect linear --profile work   # opens the browser to sign in
clippy integrations app slack --client-id 123.456   # Slack and Google need your own OAuth app once
clippy integrations disconnect linear --profile work
```

For Slack and Google, register an app once with the redirect URL `http://localhost:47615/callback` (Google: an OAuth client of type Desktop app, with the Gmail and Drive APIs turned on). See docs/SPEC.md, "Integrations".

### API-key mode

A profile can run its clippys on the Agent SDK with a Console API key instead of on your plan. New clippys then start instantly, with no tmux and no channel dialog, and are billed per token on your Console organization.

```sh
clippy profiles mode work api-key                  # or: subscription
printf 'ANTHROPIC_API_KEY=sk-ant-...\n' > ~/Clippy/profiles/work/.env
chmod 600 ~/Clippy/profiles/work/.env
```

You can also switch it in the app under Profiles. The key stays in that file: `clippyd` only checks that it exists, the snapshot never commits it and a profile copy never takes it. The worker (`channel/src/sdk-main.ts`) gives the SDK only that key and its own config folder, so it never uses a plan login. Without a key, the clippy answers with where to put one.

## The desktop app

```sh
cd app && bun install
bun run dev                      # the UI alone in a browser, against a demo daemon
bun run tauri dev                # the real app (macOS); starts clippyd if it isn't running
```

The app puts the dock in the top-left corner, the input bar at the bottom (⌥Space shows and hides it), and a chat box per clippy. Type `@` to pick a clippy, `@all` for everyone, or start with a name (`research, find…`). ⌘1 to ⌘9 target a clippy, ⌘0 targets all, ⌘N starts fresh.

On first launch a setup window walks through the tools (installs run visibly in Terminal), the clippyd launch agent, macOS permissions, Claude Code sign-in or an API key, and a first clippy. Open it again any time from "Setup…" in the menu bar menu; `bun run dev` shows it at `/?view=onboarding`.

Voice is transcribed on your Mac with whisper.cpp; the model (about 140 MB) downloads the first time you use it. Hold ⌃⌥Space or the mic button to talk, and release to send after a short pause (Esc cancels). ⌥⌘V, or ⌥-click on the mic, toggles open mic: say a clippy's name ("research, check my PRs") and it goes there, follow-ups within 20 seconds go to the same clippy, and anything unaddressed waits in a tray above the bar. In the browser demo the mic is simulated.

## Tests

```sh
cargo test --workspace
cargo build -p clippyd && (cd channel && bun test)   # includes the end-to-end test
(cd app && bun test src)                              # input-bar routing and voice rules
(cd app/src-tauri && cargo test)                      # resampler, speech detector
```
