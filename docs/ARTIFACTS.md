# Artifacts in ttyl

Status: proposal with decisions made (see Decisions), nothing built. 2026-11-29.

## Goal

A mate should be able to make something you open, not only something you read
in a chat bubble: a recipe or a plan as a proper document, a page with a chart,
a diagram, a small interactive tool. It shows up as a card in the mate's chat on
the Mac and on the iPhone, opens in a viewer, keeps its versions as the mate
revises it, and can be exported or shared.

What prompted this: on the iPhone a mate asked for a three-day meal prep sent
`meal-prep-ginger-sesame-chicken.md` with `send_file`. The phone shows the file
name as plain text and nothing more. The desktop shows a file chip that opens
the file in the default app. Neither renders it, and a revised recipe would be a
second, unrelated file.

## What ttyl has today

- `send_file` (`channel/src/tools.ts`): a Claude mate sends one workspace file,
  25 MB at most. ttyld stores the bytes in `data_dir/files/<id>`, adds a row to
  `files`, and posts a chat message with `file_id` (`core.rs` `on_send_file`).
- `GET /v1/files/{id}` serves the bytes as a download
  (`application/octet-stream`, `Content-Disposition: attachment`).
- Desktop: `Box.tsx` shows a file chip; click opens it in the default app,
  ⌥-click reveals it in Finder.
- iPhone: shows the message text, which is the file name. Making images and
  files visible on the phone is the separate thread "Show images and files in
  the iPhone app"; artifacts build on that viewer instead of a second one.
- Reply text already renders as GitHub-flavoured Markdown through
  `lib/markdown.ts` and an allowlist DOM walk, never `innerHTML`.
- Only Claude mates have ttyl's tools. Codex mates (`codex.ts`) and ACP mates
  (`acp.ts`, `mcpServers: []`) reply with their turn's text, so they can't call
  `send_file` at all.
- The app's CSP is strict (`default-src 'self'`, GitHub image hosts only) and
  the main webview can talk to ttyld through Tauri IPC. Untrusted HTML must
  never run there.

## How others do it

| Tool | How the model makes one | Storage and versions | Rendering | Sharing |
| --- | --- | --- | --- | --- |
| Claude.ai artifacts | A dedicated tool: create, update with old/new string edits, rewrite | Every update is a version you can step back through | Markdown, code, SVG, Mermaid, single-file HTML and React in a sandboxed iframe on a separate origin, CDN allowlist | Publish to a public link, others can remix |
| Claude Code artifacts | The agent writes an HTML file and publishes it with a tool; republishing the same file updates the same URL | Hosted, versioned, private by default | Sandboxed page on a separate origin, phone-width layout required, light and dark tokens, CDN allowlist; opt-in capabilities (shared data, MCP, asking Claude) | Private link the owner can share; the phone app opens it |
| ChatGPT and Gemini Canvas | A document or code canvas the model edits in place | Versions, and the person can edit too | Doc editor or code with a live preview | Share link |
| LibreChat | A `:::artifact{identifier type title}` block in the reply; the same identifier updates it | In the conversation | Sandpack (CodeSandbox) bundler | None built in |
| Open WebUI | Any HTML or SVG code block in a reply | In the conversation | Sandboxed iframe | None |
| MCP Apps (SEP-1865, `io.modelcontextprotocol/ui`) | An MCP tool points at a `ui://` resource, HTML with `text/html;profile=mcp-app` | The server's | Host renders it in a sandboxed iframe and talks to it over JSON-RPC on `postMessage`; CSP lives on the resource; tools still return plain text | n/a |
| t3code | No artifacts that I could find; its rich views are its own (diffs, PR panel) | | | |

Three lessons for ttyl:

1. **A tool beats markup in the reply.** A `:::artifact` block bloats every
   reply, breaks streaming and can't be revised with a small edit. Claude's and
   Claude Code's tool approach lets the model update with a diff.
2. **Files are what agents edit best.** Claude Code's approach (write a file
   with the normal file tools, then publish it) costs the model nothing new and
   works for any agent that can write files. That matters for ttyl because
   half the agents a mate can run on don't get ttyl's tools today.
3. **Untrusted HTML runs on its own origin with no bridge by default.** Every
   product above isolates it, and only grants a narrow message channel on
   purpose. MCP Apps is becoming the standard shape for that channel.

## Proposal

### What an artifact is

An artifact belongs to a mate (and so to a workspace). It has a stable id, a
title, a kind and a list of versions. Kinds:

| Kind | Files | Rendered with |
| --- | --- | --- |
| `doc` | `.md` | ttyl's own Markdown renderer (desktop) and the phone's |
| `page` | `.html`, single file | Sandboxed frame |
| `diagram` | `.mmd`, `.svg` | Mermaid in the sandboxed frame; SVG as an `<img>` so its scripts never run |
| `table` | `.csv`, `.tsv` | Native table |
| `image` | `.png`, `.jpg`, `.gif`, `.webp` | Native image view |
| `code` | anything else that is text | `CodeBlock` with the existing Prism grammars |

No React or bundling in the first phases: a single HTML file can load React
from the CDN allowlist if a mate really wants it.

### How a mate makes one

Recommended: **a tool plus a file, with the file as the source.**

- The mate writes the file with its normal tools (`Write`, `Edit`), anywhere in
  its workspace. Revisions are cheap diffs, like code.
- It calls `artifact` with `{ path, title?, kind? }`. ttyld snapshots the file
  as a new version. The same mate publishing the same path again is the same
  artifact, so the meal plan v2 replaces v1 in the chat card instead of adding
  a second file. An `id` argument lets it update an artifact explicitly.
- The tool answers with the id and version, so the reply can say "updated the
  plan (v3)".
- `send_file` stays for "here is a file" (a zip, a PDF). An artifact is "here
  is something to look at". The instructions in `channel/src/tools.ts` say when
  to use which: anything the person will reopen, read on the phone, or that
  is longer than a short reply becomes an artifact.

For agents without ttyl's tools:

- **Codex and ACP mates get `ttyl mcp`.** ACP's `session/new` takes
  `mcpServers` (ttyl passes an empty list today), and Codex's `thread/start`
  takes `config: { mcp_servers: { … } }`. Both work (see "Agent check").
  Passing the existing `ttyl mcp` stdio server (with an `artifact` tool
  added) gives every agent the same tool. This also gives them
  `send_file`, which they lack today.
- **Fallback folder:** each mate gets its own folder in ttyld's data dir,
  `data_dir/mates/<mate id>/artifacts/`, passed to the agent as an extra
  writable directory and as `$TTYL_ARTIFACTS`. Anything the mate writes there
  is published automatically at the end of the turn (ttyld already knows when
  a turn ends). It needs no tool support, so it works for an agent whose MCP
  support is broken. The folder never lives in the workspace: mates work right
  in your directories, often a checkout that a person and several mates share,
  and a folder there would show in `git status`, could get committed, and
  couldn't say which mate wrote what. Phase 2 starts by checking that the
  Codex and ACP sandboxes allow writing to that directory. An agent whose
  sandbox refuses gets no fallback and relies on `ttyl mcp`.

Rejected: a markup block in the reply (lesson 1), and a tool that takes the
whole content inline (every revision resends everything and burns tokens; the
model can't use its edit tools).

### Storage and versions

In ttyld, next to `files`:

```
data_dir/artifacts/<artifact id>/<version>.<ext>

artifacts(id, mate_id, workspace_id, title, kind, source_path,
          latest, created_at, updated_at)
artifact_versions(artifact_id, n, path, size, sha256, msg_id, created_at)
```

- `share_slug` (or a `shares` table) comes with sharing in phase 3, not
  before.
- A version is an immutable snapshot, so a later edit of the source file in the
  workspace doesn't change what the person already saw. Same sha256 as the
  latest version = no new version.
- The chat message carries `artifact_id` and `version`, like `file_id` today,
  so old messages point at the version they announced and the card offers
  "latest".
- Limits: 5 MB per version for `page`, 25 MB otherwise, 50 versions per
  artifact (oldest pruned, the first kept).
- Closing a mate keeps its artifacts until the person deletes them, since they
  are the output people come back for. An "Artifacts" list in Manage (per
  workspace, searchable by title) is how they get back to one.

API (`ttyl-api`, then hand-written Swift and TypeScript types until the
session server's catalog exists):

```
GET  /v1/artifacts?workspace=&mate=
GET  /v1/artifacts/{id}                       metadata + versions
GET  /v1/artifacts/{id}/v/{n}/raw             bytes, real Content-Type, strict CSP
GET  /v1/artifacts/{id}/v/{n}/diff?from={m}   text diff
POST /v1/artifacts/{id}/restore {n}           new version from an old one
DELETE /v1/artifacts/{id}
stream: { type: "artifact", artifact }        new version, for live viewers
```

The phone reaches the same routes over the existing Tailscale listener.

### Rendering on the Mac

- In the chat, an **artifact card**: kind glyph, title, `v3`, a one-line
  summary from the reply. Click opens it; the card updates in place when a new
  version lands.
- It opens as a **side-panel tab** `artifact:<id>` beside the session, the same
  tab system as PR and issue tabs. The tab has a version picker, "show changes"
  (diff against the previous version), copy, export, open in browser and reveal
  in Finder. A wide artifact can pop out into its own window.
- `doc`, `table`, `image` and `code` render natively with the app's existing
  components. No scripts involved.
- `page` and Mermaid run in an **isolated frame**:
  - an `<iframe sandbox="allow-scripts">` (no `allow-same-origin`, so it gets an
    opaque origin and can't read the app's storage),
  - loaded from a dedicated Tauri URI scheme, `ttyl-artifact://<id>/<n>`, which
    serves the bytes with its own CSP: inline scripts and styles allowed,
    `connect-src 'none'`, scripts and styles only from a small CDN allowlist
    (cdnjs, jsdelivr, unpkg), no forms, no top navigation,
  - no Tauri capability granted to that scheme, so the frame has no IPC.
  - **Spike first:** confirm on WKWebView that a sandboxed frame from a custom
    scheme can't reach `__TAURI_INTERNALS__` or the IPC protocol. If it can, use
    a separate child webview with no IPC instead (Tauri's multi-webview is
    still behind the `unstable` flag, the same blocker the browser tab hit).
- Light and dark: the frame gets `data-theme` and the app's CSS tokens as a
  `<style>` it can use, and the mate's instructions ask for both themes and a
  phone-width layout, like Claude Code's artifact contract.

### Rendering on the iPhone

- The card is the same in the chat. Tapping opens a full-screen sheet.
- `doc`: native Markdown, the same renderer the files thread adds. `image` and
  `table`: native views. `code`: monospaced text with the share sheet.
- `page` and diagrams: a `WKWebView` with
  - a non-persistent `WKWebsiteDataStore`,
  - no `WKScriptMessageHandler` (no bridge to the app),
  - a `WKContentRuleList` that blocks every network load except the CDN
    allowlist,
  - content from a `WKURLSchemeHandler` for `ttyl-artifact://`, which fetches
    from ttyld and caches the version, so an artifact you opened once still
    opens when the Mac is asleep.
- Share sheet: export the file, or the share link once sharing exists.

### Sharing

Three options, in the order I'd do them:

1. **Export** (phase 1): save or share the file itself, or print a `doc` or
   `page` to PDF. No server, nothing leaves the Mac unless the person sends it.
2. **ttyl.sh links** (phase 3): "Share" uploads that one version to object
   storage (Vercel Blob or Cloudflare R2) under an unguessable slug and gives
   `https://ttyl.sh/a/<slug>`. HTML is served from a separate domain (for
   example `ttyl-content.sh`) so a shared page can never touch ttyl.sh cookies
   or the docs. Unshare deletes it. This is ttyl's first cloud service, so it
   brings storage cost, abuse reports and a privacy policy update with it.
3. **Tailscale Funnel from ttyld**: no cloud, but only works while the Mac is
   awake and opens a public door into ttyld. Not recommended.

### Later: artifacts that talk back

Once artifacts render safely, a narrow bridge makes them more than pictures:
a form in a page that sends its answers to the mate, a checklist that remembers
what you ticked, a button that asks the mate to regenerate a section.

Shape it as an **MCP Apps host** (`ui/*` JSON-RPC over `postMessage`), not a
ttyl-only API. Then the same bridge serves both a mate's own artifacts and any
MCP server that ships an MCP App UI, which mates' connectors increasingly will.
Grants are per artifact and shown on the card (for example "can message #3").

Also later: the person edits a `doc` in place or comments on a line, and the
mate wakes with "Lucas edited the plan (v4)" plus the diff.

## Agent check

Run on 2026-11-29 with `scripts/artifact-probe/`. Each probe starts the agent
the way ttyl does, hands it a stand-in `ttyl` MCP server with an `artifact`
tool, and asks it to write `plan.md` into a folder outside its working
directory and then call `artifact` on it. The Codex probe declines file
approvals, so a write only lands if the sandbox already allows it. The ACP
probe allows every prompt and records which ones were asked.

| Agent | Write outside the working dir | MCP `artifact` call |
| --- | --- | --- |
| Codex 0.172.0, folder in `writableRoots` | Written, no approval asked | Called, after one `mcpServer/elicitation/request` |
| Codex 0.172.0, folder not listed | Blocked: it asked, was declined, the file was never written | Called anyway, on the missing file |
| cursor-agent 2025.09.18 (ACP) | Written, no approval asked | Called, after one `session/request_permission` |
| opencode 1.1.32 (ACP) | Not tested: API key expired | Not tested |

What this settles and what it doesn't:

- **Codex:** the fallback folder works by adding it to `writableRoots`, which
  ttyl already sends (today holding the profile dir). MCP servers go in
  `thread/start`'s `config`. ttyl's Codex adapter doesn't answer
  `mcpServer/elicitation/request` today (it replies "method not found"), so
  that handler is phase 1 work, or no MCP tool call from Codex can be approved.
- **ACP has no "extra writable directory" in the protocol.** Each agent
  sandboxes its own way; cursor-agent didn't restrict writes at all. Run the
  probe for every ACP agent ttyl lists before calling it supported. Gemini,
  Copilot, Goose, Qwen, Kimi and opencode are still unchecked.
- **ttyld must check the file.** Without the folder, Codex still called
  `artifact` on a path it failed to write. The tool answers with an error
  when the file is missing.
- **Seen in passing:** an ACP agent whose key has expired ends the turn with
  an empty reply, so a ttyl mate would answer with nothing. Not an artifact
  issue.

To rerun: `PROBE_ROOT=/tmp/probe node scripts/artifact-probe/acp-probe.mjs
cursor-agent acp`, or `node scripts/artifact-probe/codex-probe.mjs <codex
binary> roots|noroots`.

## Phases

1. **Docs you can open, from every agent.** The `artifact` tool for Claude
   mates, and `ttyl mcp` passed to Codex and ACP mates so they get the same
   `artifact` (and `send_file`) tool, plus the `$TTYL_ARTIFACTS` fallback
   folder (in Codex's `writableRoots`). The Codex adapter answers
   `mcpServer/elicitation/request`, and ttyld rejects an `artifact` call
   whose file doesn't exist. Storage, versions, API and stream event; chat card and
   side-panel tab on the Mac for `doc`, `code`, `table`, `image`, SVG as image;
   phone card and native viewer for the same kinds (on top of the files
   thread's viewer); export. When to make one is said once, in the tool
   description every agent sees, plus `tools.ts` and the profiles. The meal
   plan becomes a `doc` you can read on the phone and that updates to v2,
   whichever agent the mate runs on.
2. **Pages.** Sandbox spike, then `page` and Mermaid on both platforms;
   version picker with diffs and restore; Artifacts list in Manage.
3. **Share and interact.** ttyl.sh share links on a separate content domain;
   the MCP Apps bridge with per-artifact grants; edit and comment on docs that
   wake the mate.

## Decisions

Made by Lucas on 2026-11-29.

1. **How mates make artifacts:** write a file, then call `artifact` with its
   path, plus a fallback folder. The folder is per mate, in ttyld's data
   dir and never in your checkout (see "Fallback folder").
2. **Network inside pages:** no network except a small CDN allowlist (cdnjs,
   jsdelivr, unpkg), like Claude. Scripts and styles load from those hosts,
   and `connect-src` stays `'none'`.
3. **Sharing:** export only for now, ttyl.sh links in phase 3.
4. **Interactive artifacts:** an MCP Apps host, in phase 3.
5. **Name:** "Artifacts" in the UI and in the code.
6. **Every agent from the start.** ttyl is a multi-agent app, not a Claude
   app. Each phase ships for Claude, Codex and ACP mates together; no
   artifact feature is Claude-only.
