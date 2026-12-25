# AGENTS.md

## Layout

- `crates/`: Rust crates (`ttyl-api`, `ttyld`, `ttyl-client`, `ttyl-desk`, `ttyl-preview`, `ttyl-setup`)
- `channel/`: Bun worker and MCP channel
- `app/`: Tauri shell (`src-tauri/`) and React UI (`src/`)
- `ios/`: iPhone app and `TtylKit`
- `site/`: Public docs and landing site
- `profiles/`: Shipped runtime mate personas and settings

## Verifying a UI change in the real app

Before any driver, run one probe that dumps each candidate element's text and
on-screen position: `node scripts/verify/probe.mjs '<selector>'`. A drag at a
negative `y` selects nothing without erroring, and each retry costs a browser
launch.

- One harness script per task, with the probe built in, not a chain of
  supersets. The checked-in drivers are in `scripts/verify/`; import `drive.mjs`
  rather than writing a new one in `/tmp`.
- Name the engine that carries the claim before writing anything. On macOS that
  is WKWebView (`scripts/verify/wk.swift`), the engine Tauri ships and the only
  path through the Edit menu's `copy:` and the real `NSPasteboard`; Chromium
  (`select.mjs`) is the cross-check. Elsewhere a computed-style or DOM read is
  evidence enough for a PR body.
- Settle scope questions by reading the code. Measuring is for claims that ship.
- Chase a second hypothesis only after the first fails.
- `scripts/verify/fixtures.md` says which `?` flags produce which surfaces, and
  `scripts/verify/before-after.sh` runs a check against a baseline and your tree
  in one command, off a throwaway worktree.

## Checks

- `cargo test --workspace && cargo fmt --all --check`
- `cargo clippy --workspace --all-targets -- -D warnings`
- `cd channel && bun run typecheck && bun test`
- `cd app && bun run typecheck && bun test src`
- `cd site && bun run check:i18n && bun run build`
- `cd ios/TtylKit && swift test`
