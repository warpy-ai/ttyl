# Artifacts phase 2

Goal: a mate's `.html` page and Mermaid diagram render as the real thing on
the Mac and the iPhone, safely; you can see what changed between versions and
go back to an older one; every artifact is listed in one place; and ACP mates
stop asking before each ttyl tool. Design: `docs/ARTIFACTS.md`. Phase 1:
`docs/ARTIFACTS-PHASE-1.md`.

Two items the design doc put in phase 2 already landed in phase 1: ttyl's
tools for Codex and ACP mates (A3) and the fallback folder (A4).

Out of phase 2: share links, pages that talk back to the mate (the MCP Apps
bridge), editing and commenting on a doc. Those are phase 3.

## Status

Done. All eleven PRs are merged. Each live check ran on an isolated ttyld
with real mates. The PR descriptions hold the full evidence.

| PR | Merged as | Live result |
| --- | --- | --- |
| B0 | #168 | Mates created over the sandbox's API appeared in the sandbox window while the installed app kept running. |
| B1 | #169 | A cursor-agent mate published with no card. Gemini and opencode request shapes come from their source, not a live run. |
| B2 | #167 | A Codex mate's `tea.mmd` came back as `kind: diagram`. |
| B3 | #166 | Restoring v1 made v3 with v1's sha256, and `changes?from=2&to=3` showed Tuesday's change. |
| B4 | #174 | Zero escape hits over about 30 probe runs. A 200 KB page draws in about 47 ms, and a 50-node diagram in about 125 ms. |
| B5 | #171 | Every probe escape failed on the iOS 17.0 simulator. The CSP blocked each one before the content rules fired. |
| B6 | #175 | Changes and Restore worked on the meal plan doc. Pages, diagrams, code and tables are unit-tested only. |
| B7 | #176 | Changes and a restore on the iOS 17.0 simulator in demo mode. |
| B8 | #172 | Filter, search, open and delete across 2 workspaces and 5 artifacts. The clicks were DOM clicks, not real mouse focus. |
| B9 | #177 | Claude, Codex and Cursor mates each published a meals dashboard with no CSP violation in either theme. |
| B10 | #180 | Claude and Codex mates previewed a broken page, fixed it, and published a clean one. |

Left open, none of them blocking:

- Mermaid loads from a CDN, so a diagram doesn't render offline.
- Previews have no concurrency limit, and a helper failure answers 400
  rather than 5xx.
- The `preview` helper is Mac-only. A Linux ttyld answers `unavailable`.

## What the spike settled

A throwaway Tauri 2.12.7 app (`dev.spike.artifactframe`, same Tauri and wry
versions as ttyl) loaded a page in `<iframe sandbox="allow-scripts">` from a
custom scheme, `ttyl-artifact://<id>/<n>`, and tried to escape. Measured on
2026-11-30:

- The page renders, with an opaque origin (`self.origin` is `"null"`). The
  handler gets `<id>` and `<n>` from the URL.
- No route to IPC: `__TAURI_INTERNALS__`, `__TAURI__` and `window.ipc` are
  undefined; `fetch` to `ipc://` and `http://ipc.localhost` is blocked by the
  frame's `connect-src`; `parent` and `top` throw a sandbox error.
  `window.webkit.messageHandlers.ipc` exists in every frame, but a post
  without Tauri's per-launch invoke key is refused.
- The invoke key is the real gate. Handed the key on purpose, the frame did
  run a command, because Tauri treats every registered custom scheme as a
  local origin covered by the main window's capability. So the app must never
  send the frame anything that comes from IPC, and must check
  `e.source === frame.contentWindow` and accept only known message kinds.
- The CSP the scheme sends applies: scripts from cdnjs, jsdelivr and unpkg
  load (Mermaid 10.9.1 rendered with no `unsafe-eval`); other hosts, `fetch`,
  XHR, WebSocket, outside images, `eval`, `window.open`, form submits and top
  navigation are all blocked. `sendBeacon` returns true but sends nothing.
- The frame navigating itself elsewhere is stopped by the **app's** CSP
  `frame-src`, not the frame's. So the app's `frame-src` must stay exactly
  `ttyl-artifact:`.
- The theme reaches the page through `?theme=` (the handler writes
  `<html data-theme>` and the app's tokens), and a `ResizeObserver` reports
  the content height so the app sizes the frame.

The CSP the scheme sends, with `<CDN>` for
`https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com`:

```
default-src 'none'; script-src 'unsafe-inline' <CDN>; style-src 'unsafe-inline' <CDN>;
font-src data: <CDN>; img-src data: blob:; connect-src 'none'; form-action 'none';
base-uri 'none'; frame-src 'none'; worker-src 'none'; sandbox allow-scripts
```

The fallback in the design doc, a child webview with no IPC, is not needed.

## PRs in landing order

| PR | Change | Depends on | Touches | Review |
| --- | --- | --- | --- | --- |
| B0 | A dev build of the Mac app that can't touch the installed one | main | `app/src-tauri/src/daemon.rs`, `app/package.json`, a script | no |
| B1 | ACP mates don't ask before ttyl's own tools | main | `channel/src/acp.ts`, tests | yes |
| B2 | `diagram` kind for `.mmd` files | main | `crates/ttyl-api`, `crates/ttyld/src/core/artifacts.rs`, the TS and Swift mirrors | no |
| B3 | Restore a version, and the changes between two | main | `crates/ttyld` (core, `api.rs`, `remote.rs`), `crates/ttyl-api` | no |
| B4 | Mac: pages and diagrams in a sandboxed frame | B0, B2 | `app/src-tauri`, `app/src/components/ArtifactTab.tsx`, `app/src/lib/artifacts.ts` | yes |
| B5 | iPhone: pages and diagrams in a locked-down web view, tables and SVG source | B2 | `ios/App/Views`, `ios/TtylKit` | yes |
| B6 | Mac: "Changes" and "Restore" in the artifact tab | B0, B3 | `app/src/components/ArtifactTab.tsx`, `app/src/lib/artifacts.ts` | yes |
| B7 | iPhone: "Changes" and "Restore" in the viewer | B3, B6 | `ios/App/Views/ArtifactViews.swift`, `ios/TtylKit` | yes |
| B8 | Mac: an Artifacts list in Manage | B0 | `app/src/views/Manage.tsx`, a new `app/src/views/Artifacts.tsx` | yes |
| B9 | Mates are told how to make a page or a diagram | B4, B5 | `channel/src/tools.ts`, `channel/src/agent-env.ts` | no |
| B10 | `preview` tool: a mate sees its page before you do | B4 | spike first, then `channel/src`, the renderer it picks | yes |

B0, B1, B2 and B3 branch from main and share no files. B4 and B5 can run in
parallel once B2 lands; so can B6, B7 and B8 once their parents land. B4, B6
and B8 all edit the Mac app, so they land one after another in that order.
B9 waits for both platforms so the instructions never promise a page the app
can't show.

## B0. A dev Mac app that leaves the installed one alone

- [x] Depends on: main.
- [x] Edits: `app/src-tauri/src/daemon.rs` (`data_dir`, `ensure_running`),
  `app/package.json` (a `tauri:sandbox` script), `scripts/` (start an
  isolated ttyld for it).
- [x] Builds: `TTYL_APP_DATA_DIR` moves the app's data folder, and when
  `TTYL_SOCKET` is set the app never kickstarts the launchd ttyld or starts
  one of its own. The script runs `bun tauri dev` with an identifier override
  (`ai.warpy.ttyl.sandbox`), a Vite port other than 1420, and a ttyld started
  with `--data-dir`, `--profiles-dir` and `--socket` in a temp folder.
- [x] You see: nothing changes for your own app. Agents can now check Mac
  changes in the real app, which A5 couldn't.
- [x] Unit: `data_dir` honours the variable.
- [x] Live: with your app running, start the sandbox app, create a mate in
  it, quit it. Pass: your app's data folder and its ttyld are untouched
  (`ls -l` times and pid before and after), and nothing listened on 1420.
- [x] Perf: n/a, startup only.

## B1. ACP mates don't ask before ttyl's own tools

- [x] Depends on: main. Review-gated: it removes cards.
- [x] Edits: `channel/src/acp.ts` (`session/request_permission`), tests.
- [x] Builds: a permission request for a tool of ttyl's own MCP server
  (reply, artifact, send_file, set_status and the rest) is allowed without a
  card, as Codex already does with `default_tools_approval_mode`. Every other
  tool still asks. First step: record the `toolCall` each agent sends for a
  ttyl tool (cursor-agent, opencode, gemini, agy) and match on what they
  really send, not on a title guess.
- [x] You see: a cursor-agent mate that writes a meal plan raises one card
  for its file edit, not four or five.
- [x] Unit: fake-agent tests with each agent's recorded request: ttyl tools
  pass, a shell command and a third-party MCP tool still ask.
- [x] Live: a real cursor-agent mate publishes the meal plan. Pass: no card
  for `artifact`, `reply` or `set_status`; the edit still asks.
- [x] Perf: n/a.

## B2. The `diagram` kind

- [x] Depends on: main.
- [x] Edits: `ArtifactKind` in `crates/ttyl-api/src/api.rs`, `kind_of` in
  `crates/ttyld/src/core/artifacts.rs`, `app/src/lib/types.ts`,
  `ios/TtylKit/Sources/TtylKit/Models.swift`, the glyphs on both apps.
- [x] Builds: `.mmd` and `.mermaid` files become `diagram`. SVG stays
  `image`. Until B4 and B5 land, both apps show a diagram as code.
- [x] Unit: kind tests in ttyld; decoding in TtylKit and the app.
- [x] Live: publish `flow.mmd` through a real Claude mate. Pass:
  `GET /v1/artifacts?mate=` says `"kind":"diagram"`.
- [x] Perf: n/a.

## B3. Restore, and the changes between two versions

- [x] Depends on: main.
- [x] Edits: `crates/ttyld/src/core/artifacts.rs`, `api.rs`, `remote.rs`,
  `crates/ttyl-api/src/api.rs`, the TS and Swift mirrors.
- [x] Builds: `POST /v1/artifacts/{id}/restore {"version": n}` publishes
  version n's bytes as the next version through `publish_artifact`, with a
  chat message "Restored v2 as v5". Restoring bytes equal to the latest is a
  no-op, by the existing sha check. `GET /v1/artifacts/{id}/changes?from=&to=`
  returns a unified diff of two text versions, made with
  `git diff --no-index` so ttyld needs no diff crate; a binary kind answers
  400. The phone may call both.
- [x] Unit: Core tests for restore (new version, message, no-op on equal
  bytes) and changes (text diff, 400 for an image), router tests for both
  routes and the phone allowlist.
- [x] Live: on a test ttyld with the meal plan at v2, restore v1. Pass: v3's
  raw bytes equal v1's, and `changes?from=2&to=3` shows Tuesday's dinner.
- [x] Perf: n/a.

## B4. Mac: pages and diagrams in a sandboxed frame

- [x] Depends on: B0, B2. Review-gated.
- [x] Edits: `app/src-tauri/src/lib.rs` (register `ttyl-artifact`), a new
  `app/src-tauri/src/artifact_scheme.rs`, `tauri.conf.json` (add exactly
  `frame-src ttyl-artifact:`), `app/src/components/ArtifactTab.tsx`,
  `app/src/lib/artifacts.ts`, styles.
- [x] Builds: the scheme handler fetches the version from ttyld and answers
  with the CSP above. A `page` is served as written, with a small prelude
  that sets `data-theme`, the app's colour tokens and the height reporter. A
  `diagram` is wrapped in a page that loads a pinned Mermaid from jsdelivr
  and renders the file. The tab shows both in
  `<iframe sandbox="allow-scripts">` with a Preview and Source toggle, and
  accepts only `height` messages from that frame. Links inside a page do
  nothing; "Open in app" stays the way out.
- [x] You see: a mate's dashboard page renders in the tab, follows light and
  dark, and grows to its content. A flowchart `.mmd` shows as a diagram.
- [x] Unit: the message filter (wrong source, unknown kind, oversize height
  ignored); the CSP string; the prelude.
- [x] Live: in the B0 sandbox app, a real mate publishes a page that also
  tries `fetch('https://example.com')`, an outside image and
  `top.location`, and a `.mmd`. Pass: the page and the diagram render, the
  three escapes fail with CSP violations in the console, the app's
  `__TAURI_INTERNALS__` is unreachable from the frame, and the B0 test
  server logs no hits. Screenshots light and dark.
- [x] Perf: time from opening the tab to the frame's first height message,
  for a 200 KB page and a 50-node diagram. Baseline: the same for a 200 KB
  `doc` on main. Fails above 300 ms for the page, or above 1.5 s for the
  diagram with Mermaid already cached.

## B5. iPhone: pages, diagrams, tables and SVG source

- [x] Depends on: B2. Review-gated.
- [x] Edits: `ios/App/Views/FileViews.swift`, `ArtifactViews.swift`, a new
  `ArtifactWebView.swift`, `ios/TtylKit`.
- [x] Builds: `page` and `diagram` open in a `WKWebView` with a
  non-persistent data store, no script message handlers, a
  `WKContentRuleList` that blocks every load except the three CDN hosts, and
  a `WKURLSchemeHandler` for `ttyl-artifact://` that serves the cached version
  with the same CSP and prelude as B4. CSV and TSV render as a table; SVG
  gets the Preview and Source toggle. First step: a probe page in the
  simulator that tries the same escapes as the Mac spike.
- [x] You see: the dashboard page and the flowchart on the phone, in the
  phone's light or dark mode.
- [x] Unit: the prelude and CSP in TtylKit; the content rules' allowed hosts.
- [x] Live: simulator in demo mode with a page and a diagram, plus the probe
  page. Pass: both render; every probe escape fails. Screenshots.
- [x] Perf: n/a for the first cut; the same probe as B4 if it feels slow.

## B6. Mac: Changes and Restore

- [x] Depends on: B0, B3. Review-gated.
- [x] Edits: `app/src/components/ArtifactTab.tsx`, `app/src/lib/artifacts.ts`.
- [x] Builds: a "Changes" view beside Preview and Source, showing the diff
  against the previous version with the PR tab's diff rows (`diffRows`). A
  "Restore" action on an older version calls B3 and the tab moves to the new
  version by A5's rule.
- [x] Live: in the sandbox app, open the meal plan's v2, see Tuesday's change,
  restore v1, see v3 with "Updated to v3". Screenshots.
- [x] Unit: the view picks text kinds only; restore on the latest is hidden.
- [x] Perf: n/a.

## B7. iPhone: Changes and Restore

- [x] Depends on: B3, B6's decisions. Review-gated.
- [x] Edits: `ios/App/Views/ArtifactViews.swift`, `ios/TtylKit`.
- [x] Builds: the same view and action as B6 in the viewer's bar.
- [x] Live: simulator in demo mode. Screenshots of the changes and a restore.
- [x] Unit: diff parsing in TtylKit.
- [x] Perf: n/a.

## B8. Mac: Artifacts in Manage

- [x] Depends on: B0. Review-gated.
- [x] Edits: `app/src/views/Manage.tsx`, a new `app/src/views/Artifacts.tsx`.
- [x] Builds: a Manage tab listing every artifact, newest first, with mate,
  workspace, kind, title, latest version and when; filter by workspace;
  click opens it beside that mate's chat; delete with a confirm.
- [x] Live: in the sandbox app with artifacts from two mates in two
  workspaces, filter, open one, delete one. Screenshots.
- [x] Unit: sorting and the filter.
- [x] Perf: n/a.

## B9. Mates know how to make a page or a diagram

- [x] Depends on: B4, B5.
- [x] Edits: `channel/src/tools.ts` (the `artifact` description),
  `channel/src/agent-env.ts` (the artifacts rule).
- [x] Builds: when to make a page or a `.mmd`; one self-contained HTML file;
  use `html[data-theme=light|dark]` and the frames' tokens (`--bg --surface
  --text --text-dim --edge --fill --accent --ok --ask --error --font --mono`)
  for both themes; fit a phone width; scripts, styles and fonts only from the
  three CDN hosts; no network calls, `eval`, `localStorage`, forms or links
  that need to leave the page; no `100vh`, since the Mac frame grows to the
  page's height.
- [x] Live: a Claude, a Codex and a cursor-agent mate each asked for "a
  dashboard of this week's meals". Pass: each publishes a page that renders
  in both themes on the Mac with no CSP violation.
- [x] Unit: the instruction tests in channel.
- [x] Perf: n/a.

## B10. `preview`: a mate checks its page first

- [x] Depends on: B4. Review-gated. Starts with a spike.
- [x] Spike: where to render off-screen. Candidates: a small Swift helper
  beside ttyld that loads the page in a `WKWebView` with B5's settings and
  returns a PNG and console errors; or the Mac app, which only works while it
  runs. Pass for the spike: a PNG and the console of a page with a script
  error, from ttyld, with the app closed. Result: the Swift helper, run once
  per preview with no window and no `NSApplication` (docs/ARTIFACTS.md,
  "Preview").
- [x] Builds: a `preview { path, theme? }` tool on ttyl's MCP server for
  every mate, answering with the PNG and any console errors, rendered with
  B4's CSP. The CSP, prelude and diagram page moved to
  `crates/ttyl-api/src/frame.rs` so the app and ttyld serve the same bytes.
- [x] Live: a mate makes a page with a deliberate error, previews it, fixes
  it, then publishes. Pass: the published version has no console error.
  Claude and Codex mates both found `ReferenceError` (with its line) and the
  CSP-blocked image, fixed them, and published versions that preview clean.
- [x] Perf: preview time for a 200 KB page; fails above 3 s. Measured
  through ttyld: 1.7 s cold, then 0.6 to 0.9 s; a near-empty page takes
  0.5 s, so starting the helper and WebKit's web process is most of it.

## Settled during the work

- WKWebView on iOS with the same CSP and content rules: B5 proved it on the
  iOS 17.0 simulator.
- What each ACP agent sends in a permission request for an MCP tool: B1
  recorded cursor-agent live and read gemini-cli and opencode from source.
- Mermaid from a CDN still means a diagram doesn't render offline. Bundling
  it in the app adds about 3 MB. Revisit if it bites.
