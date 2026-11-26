# ttyl

*ttyl: talk to you later.* [ttyl.sh](https://ttyl.sh)

A personal agent that lives on your Mac. Every conversation is a small "mate" parked in the top-left corner of the screen, and each mate is a real Claude Code session running on your own machine. Talk to one, several or all of them from a single input bar, by typing or by voice.

ttyl, powered by Claude. Claude only ever runs as the unmodified Claude Code binary, signed in by you; ttyl never touches Claude credentials. See the [compliance rules](docs/SPEC.md#compliance-rules).

- [docs/SPEC.md](docs/SPEC.md): architecture and milestones
- [docs/DESIGN.md](docs/DESIGN.md): how the desktop app looks and feels
- [docs/BEHAVIOR.md](docs/BEHAVIOR.md): how mates think and talk
- [profiles/default/CLAUDE.md](profiles/default/CLAUDE.md): the default persona

## Layout

| Path | What |
| --- | --- |
| `crates/ttyl-api` | Types shared by the daemon, the channel and the app |
| `crates/ttyl-client` | Client for ttyld's socket API |
| `crates/ttyl-setup` | First-run checks shared by the app's setup window and `ttyl doctor` |
| `crates/ttyld` | The daemon (`ttyld`) and a terminal client (`ttyl`) |
| `app` | The desktop app: Tauri shell (`src-tauri`) and React UI (`src`) |
| `channel` | `ttyl-channel`, the MCP channel each Claude Code session loads (Bun) |
| `profiles/default` | The default profile's persona |
| `site` | The website (Vite, React, Tailwind), deployed to Vercel by `.github/workflows/deploy-site.yml` |

## Running it

You need Rust, [Bun](https://bun.sh) and Claude Code signed in with `claude auth login`. `cargo run --bin ttyl -- doctor` checks all of that, plus the background service.

```sh
cargo build
(cd channel && bun install)
cargo run -p ttyld            # starts the daemon; keep it running
cargo run -p ttyld --bin ttyl -- send "what's on my calendar?"
cargo run -p ttyld --bin ttyl -- ls
cargo run -p ttyld --bin ttyl -- send @1 "and tomorrow?"
```

Each mate runs Claude Code in the background through the Agent SDK, on your own `claude` sign-in, so there is no terminal to watch. `ttyld --engine tmux` runs mates as interactive `claude` sessions in tmux instead; each new one then asks once, in its terminal, to load ttyl's development channel.

To try the plumbing without Claude, run the daemon with `--engine manual` and start the channel yourself with `TTYL_ENV_FILE=<data dir>/mates/<id>/env bun channel/src/index.ts`.

### Profiles and routines

```sh
ttyl profiles                                    # default and code come built in
ttyl profiles new work --from code               # copies rules, skills, connectors; not memory
ttyl move research work                          # restart a mate in another profile
ttyl routines add morning-brief "0 8 * * 1-5" "Summarise my inbox and calendar"
ttyl routines                                    # next run, last result
ttyl routines run <id>                           # now, ignoring the schedule
```

A routine sends its prompt to the mate with its name, starting it if needed. Profiles live in `~/ttyl/profiles` and are committed to a local git repo every night.

### Integrations

Linear, Slack, Gmail, Google Drive and Jira connect per profile, from **Integrations…** in the menu bar or the CLI. Sign-ins run in your browser and the tokens stay in your macOS Keychain.

```sh
ttyl integrations                                 # status in the default profile
ttyl integrations connect linear --profile work   # opens the browser to sign in
ttyl integrations app slack --client-id 123.456   # Slack and Google need your own OAuth app once
ttyl integrations disconnect linear --profile work
```

For Slack and Google, register an app once with the redirect URL `http://localhost:47615/callback` (Google: an OAuth client of type Desktop app, with the Gmail and Drive APIs turned on). See docs/SPEC.md, "Integrations".

### API-key mode

A profile can run its mates on a Console API key instead of your plan. They are then billed per token on your Console organization.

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

Installs from before the rename to ttyl move over on the first start: the data folder, `~/Clippy/profiles` (now `~/ttyl/profiles`), saved keys in the Keychain and the old launch agent (replaced the next time setup installs it).

The app puts the dock in the top-left corner, the input bar at the bottom (⌥Space shows and hides it), and a chat box per mate. Type `@` to pick a mate, `@all` for everyone, or start with a name (`research, find…`). ⌘1 to ⌘9 target a mate, ⌘0 targets all, ⌘N starts fresh.

On first launch a setup window walks through the tools (installs run visibly in Terminal), the ttyld launch agent, macOS permissions, Claude Code sign-in or an API key, and a first mate. Open it again any time from "Setup…" in the menu bar menu; `bun run dev` shows it at `/?view=onboarding`.

Voice is transcribed on your Mac with whisper.cpp; the model (about 140 MB) downloads the first time you use it. Hold ⌃⌥Space or the mic button to talk, and release to send after a short pause (Esc cancels). ⌥⌘V, or ⌥-click on the mic, toggles open mic: say a mate's name ("research, check my PRs") and it goes there, follow-ups within 20 seconds go to the same mate, and anything unaddressed waits in a tray above the bar. In the browser demo the mic is simulated.

## Releases

Push a tag like `v0.1.0` and the Release workflow (`.github/workflows/release.yml`) builds ttyl on Apple Silicon and Intel runners and attaches `ttyl_<version>_aarch64.dmg`, `ttyl_<version>_x64.dmg`, zipped `.app`s, the `ttyl`/`ttyld` CLI tarballs and `SHA256SUMS.txt` to that tag's GitHub release. The version comes from the tag. `sh scripts/release-build.sh` makes the same files locally in `dist/release/`.

The app bundle carries ttyld (`Contents/MacOS`) and the bundled channel (`Contents/Resources/channel`); Bun and Claude Code come from the owner's Mac. Without Apple signing secrets the builds are ad-hoc signed and not notarized; the workflow's header lists the secrets that turn signing and notarization on.

## Tests

```sh
cargo test --workspace
cargo build -p ttyld && (cd channel && bun test)   # includes the end-to-end test
(cd app && bun test src)                              # input-bar routing and voice rules
(cd app/src-tauri && cargo test)                      # resampler, speech detector
```
