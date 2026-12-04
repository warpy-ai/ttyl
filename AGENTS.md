# AGENTS.md

## Layout

- `crates/`: Rust crates (`ttyl-api`, `ttyld`, `ttyl-client`, `ttyl-desk`, `ttyl-preview`, `ttyl-setup`)
- `channel/`: Bun worker and MCP channel
- `app/`: Tauri shell (`src-tauri/`) and React UI (`src/`)
- `ios/`: iPhone app and `TtylKit`
- `site/`: Public docs and landing site
- `profiles/`: Shipped runtime mate personas and settings

## Checks

- `cargo test --workspace && cargo fmt --all --check`
- `cd channel && bun run typecheck && bun test`
- `cd app && bun run typecheck && bun test src`
- `cd site && bun run check:i18n && bun run build`
- `cd ios/TtylKit && swift test`
