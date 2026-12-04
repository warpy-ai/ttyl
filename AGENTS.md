# AGENTS.md

## Repo map

- `crates/ttyl-api`: shared wire types, i18n catalog (`src/i18n.rs`), artifact frame CSP (`src/frame.rs`).
- `crates/ttyld`: daemon (`ttyld`) and CLI (`ttyl`), profiles, memory, recall, routing, workspaces.
- `crates/ttyl-setup`, `crates/ttyl-client`, `crates/ttyl-desk`, `crates/ttyl-preview`: setup checks, socket client, macOS speech/alerts, off-screen artifact preview.
- `channel/`: Bun worker & MCP channel (`src/tools.ts`, `src/protocol.ts`, `src/agents.ts`, `test/repo-invariants.test.ts`).
- `app/`: Tauri shell (`src-tauri/`) and React desktop UI (`src/lib/keys.ts`, `src/lib/i18n/`, `src/lib/themes.json`, `src/views/`, `src/components/`).
- `ios/`: iPhone app and `TtylKit` Swift package.
- `site/`: Public docs & landing site (Vite + React).
- `profiles/`: Shipped runtime mate personas and Claude settings embedded in `ttyld`.

## Running checks

- Rust: `cargo test --workspace` and `cargo fmt --all --check` (unset any `TTYL_*` env vars when running from inside a mate).
- Channel: `cd channel && bun run typecheck && bun test`
- App UI: `cd app && bun run typecheck && bun test src`
- Site: `cd site && bun run check:i18n && bun run build`
- iOS package: `cd ios/TtylKit && swift test`

## Domain guides (read only when relevant)

- `docs/SPEC.md`: compliance rules and product boundaries.
- `docs/DESIGN.md`: visual principles, theme token discipline, and non-obvious UX rules.
- `docs/I18N.md`: Brazilian Portuguese (`pt-BR`) voice and product glossary.
