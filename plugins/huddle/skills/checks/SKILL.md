---
name: checks
description: Which checks to run in the ttyl repo for a given change, and the local gotchas that make checks fail falsely (exFAT AppleDouble files, throwaway ttyld settings, the Tauri shell build). Use before running tests, before opening a PR, and in every brief that runs checks.
---

# Checks

## Before any check

The repo can live on an exFAT drive, where macOS writes `._*` sidecar files that break `bun test`, the i18n test, the Tauri build and git packs. Delete them in source folders first:

```sh
find crates channel app/src app/src-tauri ios site -name '._*' -not -path '*/node_modules/*' -not -path '*/target/*' -delete
```

Build Rust off the external drive: use the `CARGO_TARGET_DIR` that `scripts/tauri.sh` sets (`~/Library/Caches/ttyl/target-*`), or a `/tmp` path.

## What to run

Run the rows whose paths the change touches. Quote the exact result (`tests 412/412`).

| Touched | Run |
| --- | --- |
| `crates/` | `cargo test --workspace && cargo fmt --all --check` |
| `crates/ttyl-api` types or routes | also the app shell: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, each with `--manifest-path app/src-tauri/Cargo.toml`, after `cd app && bunx vite build` |
| `app/src-tauri/` | the app shell row above |
| `channel/` | `cd channel && bun run typecheck && bun test` |
| `app/src` | `cd app && bun run typecheck && bun test src` |
| UI strings | `cd site && bun run check:i18n`, and add every new string to `app/src/lib/i18n/pt-BR.ts` |
| `site/` | `cd site && bun run check:i18n && bun run build` |
| `ios/` | `cd ios/TtylKit && swift test` |
| `plugins/` | each `SKILL.md` has `name` and `description` frontmatter; every path it names exists |

`AGENTS.md` is the source of truth. If it disagrees with this table, follow it and fix this file.

## Throwaway ttyld

Any ttyld you start for a check runs with its own data dir and socket, plus:

```sh
TTYL_SECRETS=file TTYL_AGENT_MODELS=off TTYL_SCAN_SKIP=opencode
```

Without them the person gets Keychain prompts and the throwaway registers itself in their agent homes.

## After

- Stop any Vite server you started on port 1420. The person's `bun tauri dev` needs it.
- Two ttyld processes on the person's Mac (installed app plus dev) are expected. Don't kill either.
- In CI, skipped jobs are path filters. A PR is green when the jobs that ran pass.
