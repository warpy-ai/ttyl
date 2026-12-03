# Artifacts in ttyl

Status: decisions made 2026-11-29 (see Decisions). Each phase's plan says what is built.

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
  `mcpServers` (ttyl passes an empty list today) and Codex reads MCP servers
  from its config, which the app server accepts as overrides (to confirm). Passing the existing `ttyl mcp` stdio server (with an
  `artifact` tool added) gives every agent the same tool. This also gives them
  `send_file`, which they lack today.
- **Fallback folder convention:** anything a mate writes under
  `.ttyl/artifacts/` in its workspace is published automatically at the end of
  the turn (ttyld already knows when a turn ends). It needs no tool support,
  so it works for an agent whose MCP support is broken.
- **Where the fallback folder lives.** Settled: one folder per mate and
  project, `data_dir/mates/<id>/artifacts/<project>/`, passed as an extra
  directory and as `TTYL_ARTIFACTS` (phase 1's A4, and projects 3.0a for
  the project). The reasoning that led there: since workspaces
  stopped copying (mates now work right in your directories, worktrees
  opt-in), `.ttyl/artifacts/` in the working directory lands in your own
  checkout. It shows up in `git status`, can get committed, and mates that
  share a directory share the folder, so ttyld can't tell whose file it is.
  Two ways out, to settle before phase 2: a per-mate folder under ttyld's data
  dir, handed to the agent as a writable extra directory and an env var
  (`TTYL_ARTIFACTS`); or `.ttyl/artifacts/<mate>/` in the workspace with
  `.ttyl/` added to the repo's `.git/info/exclude` on first use. The first
  keeps your checkout clean. It needs each agent's sandbox to allow that
  directory, which Claude's `--add-dir` does and Codex and ACP need checking.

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
POST /v1/artifacts/{id}/edit {base, text}     your version of a doc; 409 on a stale base
GET|POST /v1/artifacts/{id}/comments          comments on a doc's lines
DELETE /v1/artifacts/{id}
stream: { type: "artifact", artifact }        new version, for live viewers
stream: { type: "artifact_comment", comment } added, sent to the mate, resolved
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
- A `doc` has a margin to comment on a line and an "Edit" button that turns
  it into a plain Markdown editor. Either one wakes the mate, and a save
  that a newer version beat shows that version's changes first
  (`docs/ARTIFACTS-PHASE-3.md`, C7).
- `page` and Mermaid run in an **isolated frame**:
  - an `<iframe sandbox="allow-scripts">` (no `allow-same-origin`, so it gets an
    opaque origin and can't read the app's storage),
  - loaded from a dedicated Tauri URI scheme, `ttyl-artifact://<id>/<n>`, which
    serves the bytes with its own CSP: inline scripts and styles allowed,
    `connect-src 'none'`, scripts and styles only from a small CDN allowlist
    (cdnjs, jsdelivr, unpkg), no forms, no top navigation,
  - the app's own CSP adds exactly `frame-src ttyl-artifact:`, which is what
    stops the frame navigating anywhere else.
  - **Why it has no IPC** (measured by the phase 2 spike, see
    `docs/ARTIFACTS-PHASE-2.md`): Tauri injects its IPC scripts into the main
    frame only, the frame can't learn the per-launch invoke key, and the
    frame's `connect-src 'none'` blocks the IPC fetch. A scheme gets no
    capability of its own (Tauri treats it as local), so the app must never
    pass the frame anything that comes from IPC.
  - **The bridge in phase 3.** The parent answers a call only from a
    frame it made, found by `e.source`, and only with that frame's grants.
    `e.source` stays the same window after the frame navigates, and a
    navigated page can call before the frame's `load` event. So each frame
    URL carries a one-time nonce from Rust, and the scheme answers a spent
    nonce with an empty 404. The phase 3 spike measured this
    (`docs/ARTIFACTS-PHASE-3.md`, "The spike").
- Light and dark: the frame gets `data-theme` and the app's CSS tokens as a
  `<style>` it can use, and the mate's instructions ask for both themes and a
  phone-width layout, like Claude Code's artifact contract.
- The frame mutes uncaught errors: on its opaque origin an exception reads
  only "Script error." with no line, in the app's Web Inspector too. Use the
  preview below to learn what threw.

### Preview: a mate sees its page first

A mate's `preview { path, theme? }` tool renders a `.html` page or a `.mmd`
diagram exactly as the tab would and answers with a PNG (800 px wide, at
most 2400 px tall) and every console error and warning, with the line in the
mate's file. It works with the app closed:

- ttyld builds the frame's document itself, from `ttyl_api::frame` (the CSP,
  the prelude, the diagram page), the same code the app's
  `ttyl-artifact:` scheme serves, and passes it with the CSP to
  `ttyl-preview`, a small Swift helper beside ttyld in `Contents/MacOS`
  (`crates/ttyl-preview`, built by `scripts/build-preview.sh`;
  `TTYL_PREVIEW_BIN` points at another). One helper process per preview,
  killed after 15 s; it keeps no copy of the CSP or the prelude.
- The helper loads a host page holding `<iframe sandbox="allow-scripts">`
  in a `WKWebView` with a non-persistent store, no window and no
  `NSApplication`, in `aqua` or `darkAqua` for the theme. It waits for the
  page to load and its height to stay still for 150 ms, then snapshots it.
  The page has 2.5 s from when WebKit commits it; starting its web process
  is WebKit's time (up to 5 s), so a busy Mac doesn't cut the page short.
  An `Error` the page throws, rejects with or logs is its name and message.
- Because the frame mutes uncaught errors, when one comes back as
  "Script error." the helper loads the page once more with
  `allow-same-origin` and keeps only that load's exceptions, marked
  `diagnose`. The picture is always from the faithful load.
- The host page answers the page's bridge calls as the app's tab does
  (`app/src/lib/frameHost.ts`: the same methods, checks and error codes),
  except that every grant is given and state lasts the load. The answer
  lists the `grants` the calls needed, which is what the app asks the
  person for, and each call the app would refuse is a console error of
  kind `bridge`. channel's `page-rules.test.ts` keeps the two in step.
- Not on a Mac, or with no helper, the answer is `unavailable` with the
  reason. The app's own `POST /v1/render {name, data_b64, theme}` does the
  same for anything that can reach the socket.

### Rendering on the iPhone

- The card is the same in the chat. Tapping opens a full-screen sheet.
- `doc`: native Markdown, the same renderer the files thread adds. `image` and
  `table`: native views. `code`: monospaced text with the share sheet.
- `page` and diagrams: a `WKWebView` with
  - a non-persistent `WKWebsiteDataStore`,
  - no `WKScriptMessageHandler` (no bridge to the app). Phase 3 adds one in
    a `WKContentWorld` of its own, so the page's world has no
    `window.webkit` at all (measured by the phase 3 spike). A host page
    that relays to a handler in the page world was rejected, because the
    sandboxed frame could post to that handler directly,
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
   storage (Cloudflare R2) under an unguessable slug and gives
   `https://share.ttyl.sh/<slug>`. Every shared document is served with
   `Content-Security-Policy: sandbox allow-scripts`, so it runs on an opaque
   origin and can never touch ttyl.sh cookies, and ttyl.sh sets none on
   `.ttyl.sh`. Unshare deletes it. This is ttyl's first cloud service, so it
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
The phase 3 spike proved the channel stays narrow on the Mac and on the
iPhone. The measurements are in `docs/ARTIFACTS-PHASE-3.md` ("The spike").

Also later: the person edits a `doc` in place or comments on a line, and the
mate wakes with "Lucas edited the plan (v4)" plus the diff.

## Phases

1. **Docs you can open.** `artifact` tool for Claude mates, storage, versions,
   API and stream event; chat card and side-panel tab on the Mac for `doc`,
   `code`, `table`, `image`, SVG as image; phone card and native viewer for the
   same kinds (on top of the files thread's viewer); export. Instructions in
   `tools.ts` and the profiles say when to make one. The meal plan becomes a
   `doc` you can read on the phone and that updates to v2.
2. **Pages and every agent.** Sandbox spike, then `page` and Mermaid on both
   platforms; version picker with diffs and restore; Artifacts list in Manage;
   ACP mates stop asking before ttyl's tools; a `preview` tool. (ttyl's tools
   for Codex and ACP mates and the fallback folder landed in phase 1.) Plan:
   `docs/ARTIFACTS-PHASE-2.md`.
3. **Share and interact.** Share links on `share.ttyl.sh`;
   the MCP Apps bridge with per-artifact grants; edit and comment on docs that
   wake the mate. Plan: `docs/ARTIFACTS-PHASE-3.md`.

## Decisions

Made by Lucas on 2026-11-29.

1. **How mates make artifacts:** write a file, then call `artifact` with its
   path, plus a fallback folder. Where that folder lives is settled under
   "Where the fallback folder lives".
2. **Network inside pages:** no network except a small CDN allowlist (cdnjs,
   jsdelivr, unpkg), like Claude. Scripts and styles load from those hosts,
   and `connect-src` stays `'none'`.
3. **Sharing:** export only for now, ttyl.sh links in phase 3.
4. **Interactive artifacts:** an MCP Apps host, in phase 3.
5. **Name:** "Artifacts" in the UI and in the code.

Made by Lucas on 2026-12-01, for phase 3 (details in
`docs/ARTIFACTS-PHASE-3.md`, "Decisions"):

6. **Share storage:** Cloudflare R2 behind a Worker. ttyl.sh stays on
   Vercel.
7. **Share domain:** `share.ttyl.sh`, with every shared document sandboxed
   to an opaque origin and no cookies on `.ttyl.sh`. ttyl.sh's DNS moves to
   Cloudflare so a Worker can serve it.
8. **Who may share:** anyone signed in with GitHub through ttyld's
   device-flow sign-in. Shares are keyed to the GitHub user id.
9. **What a link reaches:** one frozen version at an unguessable 128-bit
   slug, readable by anyone with the link, with no expiry. Unshare deletes
   the bytes.
10. **Limits:** 5 MB per shared version, 200 live shares per GitHub user.
