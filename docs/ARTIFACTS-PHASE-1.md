# Artifacts phase 1: plan

Goal: any mate (Claude, Codex or ACP) can publish a file as a versioned
artifact that opens on the Mac and the iPhone. Publishing the same file again
makes v2 of the same artifact. Design and decisions: `docs/ARTIFACTS.md`.

Out of phase 1: `page` and Mermaid rendering (an `.html` artifact shows as
code with "Open in browser"), diffs and restore, the Artifacts list in
Manage, sharing.

## The data shape

Everything else follows from this.

```rust
enum ArtifactKind { Doc, Code, Table, Image, Page }   // from the extension

artifacts(id, mate_id, workspace_id, title, kind, source_path,
          latest, created_at, updated_at)
          UNIQUE(mate_id, source_path)                // same mate + same file = same artifact
artifact_versions(artifact_id, n, path, size, sha256, msg_id, created_at)
          PRIMARY KEY(artifact_id, n)
messages.artifact_id, messages.artifact_version       // migration

ArtifactRef  { id, title, kind, version }             // on MessageView, like FileRef
ArtifactView { id, mate_id, title, kind, latest, versions: [{n, size, created_at}] }
StreamEvent::Artifact { artifact: ArtifactView }
```

One function in ttyld does the work for every path:
`publish_artifact(mate, source_path, bytes, title?) -> Result<(id, n)>`. It
finds or creates the artifact by `(mate_id, source_path)`, returns the latest
version unchanged when the sha256 matches (so publishing is idempotent),
otherwise writes `data_dir/artifacts/<id>/<n>.<ext>`, inserts the version and
a chat message carrying `artifact_id` and `n`, and emits both events.
Limits: 25 MB per version, 50 versions (oldest pruned, v1 kept).

## PRs in landing order

| PR | Change | Depends on | Touches |
| --- | --- | --- | --- |
| A1 | ttyld storage, `publish_artifact`, API, stream event | main | `crates/ttyl-api`, `crates/ttyld` |
| A2 | `artifact` tool for Claude mates | A1 | `channel/src`, `crates/ttyl-api/src/channel.rs`, `core.rs` dispatch |
| A3 | Codex and ACP mates get the mate tools over MCP | A2 | `channel/src/codex.ts`, `acp.ts`, `sdk-main.ts` |
| A4 | Fallback folder `$TTYL_ARTIFACTS` | A1 | `crates/ttyld` (engine env, turn end), `channel/src/sdk-main.ts` |
| A5 | Mac: artifact card and side-panel tab | A1 | `app/src` |
| A6 | iPhone: artifact card and viewer | A1 | `ios/` |

A2, A4, A5 and A6 branch from A1 and don't share files, except that A2 and
A4 both touch `sdk-main.ts` lightly; land A2 first. A3 needs A2's tool.
A5 and A6 change interactions. Lucas reviewed them on 2026-11-30: A5
(Mac) lands first, then A6 (iPhone) copies its decisions.

## A1. Storage, versions, API

- [ ] Depends on: main.
- [ ] Edits: `crates/ttyld/src/db.rs` (two tables in SCHEMA, two columns in
  MIGRATIONS), new `crates/ttyld/src/core/artifacts.rs`, `core.rs`
  (message view), `api.rs` routes, `remote.rs` phone allowlist,
  `crates/ttyl-api/src/api.rs` types and `StreamEvent::Artifact`,
  TypeScript mirror in `app/src/lib/types.ts`, Swift mirror in
  `ios/TtylKit` (types and stream decoding only, no UI).
- [ ] Builds: the data shape above, `publish_artifact`, and
  `GET /v1/artifacts?workspace=&mate=`, `GET /v1/artifacts/{id}`,
  `GET /v1/artifacts/{id}/v/{n}/raw` (real Content-Type, `nosniff`,
  `Content-Security-Policy: sandbox`), `DELETE /v1/artifacts/{id}`. The
  phone may use the three GETs.
- [ ] You see: nothing in the UI yet. A message with an artifact comes back
  from `GET /v1/messages` with `artifact` set.
- [ ] Unit: Core tests publish twice with different bytes (v1, v2, one
  artifact, two messages), twice with the same bytes (no new version), from
  two mates with the same path (two artifacts), and past 50 versions (v1
  kept). Router tests for the routes and the phone allowlist.
- [ ] Live: a debug-only path is not added. A2's live check covers A1.
- [ ] Perf: n/a, one write per publish.

## A2. The `artifact` tool for Claude mates

- [ ] Depends on: A1.
- [ ] Edits: `channel/src/tools.ts`, `channel/src/protocol.ts`,
  `crates/ttyl-api/src/channel.rs` (`ChannelFrame::Artifact` and an
  optional `artifact: {id, version}` on `Ack`), the frame match in
  `core.rs`, tool instructions.
- [ ] Builds: `artifact { path, title? }`. Same path check as `send_file`
  (inside the workspace, or the mate's `$TTYL_ARTIFACTS` once A4 lands).
  Answers "Published <title> (v<n>)". The description says when to use it
  over `send_file`: anything the person will reopen, read on the phone, or
  that is longer than a short reply.
- [ ] You see: in a Claude mate, "make me a three-day meal plan" ends with
  an artifact message; asking for a change makes v2 of the same artifact.
- [ ] Unit: channel tests for the tool (path outside the workspace refused,
  missing file refused, ack carries id and version); a Rust test for the
  frame.
- [ ] Live: run ttyld and a real Claude mate. Ask for the meal plan, then a
  change. Pass: `GET /v1/artifacts?mate=<id>` shows one artifact with
  `latest: 2`, and `raw` of v1 and v2 differ.
- [ ] Perf: n/a.

## A3. Codex and ACP mates get the mate tools

- [ ] Depends on: A2.
- [ ] Edits: `channel/src/codex.ts`, `acp.ts`, `sdk-main.ts`, tests.
- [ ] Builds: the `ttyl` stdio server from `TTYL_MCP_CONFIG` (the one Claude
  CLI mates already get) is passed to Codex in `thread/start`'s
  `config.mcp_servers` and to ACP agents in `session/new`'s `mcpServers`,
  along with the profile's other MCP servers. The Codex adapter answers
  `mcpServer/elicitation/request` through the mate's normal approval.
  `turns.ts` stops saying these mates have no ttyl tools.
- [ ] You see: a Codex mate and a cursor-agent mate can call `artifact` and
  `send_file`.
- [ ] Unit: fake-agent tests that `session/new` and `thread/start` carry the
  server, and that an elicitation request asks the person.
- [ ] Live: real Codex and real cursor-agent mates each publish the meal
  plan. Pass: an artifact row per mate. Rerun
  `scripts/artifact-probe/` for opencode if its key is renewed.
- [ ] Perf: n/a.

## A4. The fallback folder

- [ ] Depends on: A1.
- [ ] Edits: `crates/ttyld/src/engine.rs` (`LaunchSpec::artifacts`, set
  `TTYL_ARTIFACTS`), `core.rs` (`prepare_launch` makes
  `data_dir/mates/<id>/artifacts/` and adds it to `add_dirs`, which already
  reaches Claude's `--add-dir` and `additionalDirectories` and Codex's
  `writableRoots`), `core/activity.rs` and `core/artifacts.rs` (scan at
  turn end, once the core lock is released), `channel/src/agent-env.ts`,
  `sdk.ts`, `sdk-main.ts` (one sentence about the folder in the mate's
  instructions, and `TTYL_ARTIFACTS` in the agent's shell).
- [ ] Builds: at the end of every turn (the worker's done, a new turn over
  an open one, or the worker going away) ttyld publishes each regular file
  at the top of the folder, oldest first, through `publish_artifact`; the
  sha256 check makes unchanged files a no-op. Dotfiles, folders and links
  are skipped. A file is read again only when its size or mtime changes, so
  one it refuses (binary, too big) is logged once and never reaches the
  box. Deleting an artifact whose source is in the folder removes the file,
  or the next turn would publish it again. The folder never lives in the
  workspace.
- [ ] You see: a mate whose MCP is broken can still make an artifact.
- [ ] Unit: a Core test that writes a file in the folder, ends a turn, sees
  v1, ends another turn untouched and still sees v1, edits it and sees v2;
  others for the skipped files and write order, two mates' folders, and a
  deleted artifact staying deleted.
- [ ] Live: a Codex mate told to write `$TTYL_ARTIFACTS/plan.md` with its
  file tools gets an artifact message at the end of the turn.
- [ ] Perf: n/a.

## A5. Mac: card and tab

- [ ] Depends on: A1. Reviewed; lands before A6.
- [ ] Edits: `app/src/views/Box.tsx` (card in place of the file chip for
  artifact messages, `artifact:` tabs kept in the prune list),
  `app/src/components/Subagents.tsx` (`tabOf` and the content switch), a new
  `app/src/components/ArtifactTab.tsx`, store handling of
  `StreamEvent::Artifact`.
- [ ] Builds:
  - **The card replaces the file chip.** An artifact message shows one
    card: kind glyph, title and `v<n>`. Each version's message has its own
    card for that version. A card older than the latest says so ("v3 is
    newer"). Clicking a card opens tab `artifact:<id>` at that card's
    version.
  - **The tab** shows one version with the existing renderers: Markdown for
    `doc`, `CodeBlock` for `code` and `page`, a table for `csv`/`tsv`,
    `<img>` for images and SVG. A version menu picks any kept version. A
    preview/source toggle covers Markdown, CSV/TSV and SVG.
  - **A new version while the tab is open.** If the tab shows the latest
    version, it moves to the new one and says "Updated to v<n>" for a
    moment. If the person picked an older version, the tab stays on it and
    shows a "v<n> available" button that moves to the latest.
  - **Actions:** copy, save as, open in the default app, reveal in Finder.
    No delete or share in A5.
- [ ] You see: the meal plan as a card in the chat; clicking it opens the
  rendered plan beside the chat; asking for a change moves the tab to v2.
- [ ] Unit: the store keeps the latest version per artifact from
  `StreamEvent::Artifact`; the tab's choice between moving and offering the
  button, for a tab on the latest version and for one on an older version.
- [ ] Live: in the running app with a mate that published the meal plan,
  click the card, see the rendered doc, publish v2, see the tab move to v2.
  Pick v1 from the menu, publish v3, see the button and the tab stay on v1.
  Screenshots for each kind.
- [ ] Perf: n/a.

Compared with opencode, openbot and t3code (clones read on 2026-11-30):
none of them keeps versions, so none has an answer for a new version
arriving while one is open. t3code swaps the content silently, openbot
shows a snapshot, opencode reloads open files on change. The card, the
side-panel tab, the action set and the preview/source toggle match what
openbot and t3code already do. Two ideas from them wait for later phases:
an `html_preview` tool that returns a screenshot and console output so the
mate checks a page before publishing it (openbot and t3code, for `page`),
and comments on an artifact that reach the mate (opencode).

## A6. iPhone: card and viewer

- [ ] Depends on: A1 and A5's decisions. Reviewed; lands after A5.
- [ ] Edits: `ios/App/Views/MateScreen.swift`, `FileViews.swift`
  (`FileSource.artifact`), `TtylKit/Client.swift`.
- [ ] Builds: the same card and the same rules as A5 (one card per
  version, "v<n> is newer", move or offer the button on a new version);
  tapping opens `FileViewer` on the version's raw bytes, with a version
  menu and the share sheet.
- [ ] Live: in the simulator against a running ttyld, open the meal plan
  artifact, see v2 after it's published. Screenshot.
- [ ] Perf: n/a.

## Still unproven

- Settled in A3: Codex and cursor-agent start the stdio `ttyl` server in the
  working directory with the env the config gives it, but as it was it
  connected to the hub as the mate and took the worker's channel (one
  channel per mate), so the mate went deaf. The worker now serves the tools
  on a private socket and the stdio server only pipes to it
  (`channel/src/relay.ts`).
- ACP agents ask the person before every ttyl tool (cursor-agent asks for
  `set_status`, `artifact`, `reply` and `suggest_name` alike); Codex is told
  to run them without asking.
- opencode, Gemini, Copilot, Goose, Qwen and Kimi as artifact makers.
