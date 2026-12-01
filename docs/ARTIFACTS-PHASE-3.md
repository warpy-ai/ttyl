# Artifacts phase 3: plan

Goal: you can send someone a link to a mate's artifact that opens in any
browser; a page can talk back to the mate that made it, with only the rights
you gave it; and you can edit a doc or comment on a line, and the mate wakes
up with your change. Design: `docs/ARTIFACTS.md` ("Sharing" and "Later:
artifacts that talk back"). Phase 2: `docs/ARTIFACTS-PHASE-2.md`.

Every part works for Claude, Codex and ACP mates alike. Talking back and
waking a mate go through ttyld's own message path, which every engine
already reads, so no part needs an agent's own support.

Out of phase 3: Mermaid bundled for offline use, a limit on concurrent
previews, a Linux preview helper, remixing someone else's shared artifact,
and showing the UIs of third-party MCP servers (see "Still unproven").

## Decisions needed before C0

These are the owner's calls. The plan assumes the first option in each.

1. **Where shares live.** Cloudflare R2 behind a Worker, or Vercel Blob next
   to the site. R2 has no egress fees and a Worker can set each response's
   CSP. ttyl.sh itself stays on Vercel either way.
2. **The content domain.** Shared HTML needs a domain of its own so a page
   can never read ttyl.sh's cookies or reach its docs. Either a new
   registrable domain (for example `ttylcontent.net`) or a subdomain of one
   bought for the purpose. A subdomain of ttyl.sh does not isolate cookies
   set on `.ttyl.sh`.
3. **Who may share.** Signed in with GitHub, using the device-flow sign-in
   ttyld already has (`crates/ttyld/src/github.rs`). The Worker checks the
   token with GitHub and keys shares to the GitHub user id. That gives abuse
   reports someone to act on, and needs no new accounts.
4. **What a link reaches.** One version, frozen, at an unguessable 128-bit
   slug, readable by anyone with the link. Sharing the artifact again after
   v4 asks whether to move the link to v4 or make a new one. Links don't
   expire. Unshare deletes the bytes.
5. **Limits.** 5 MB per shared version, 200 live shares per GitHub user.

## The spike: a bridge in the frame

Phase 2 proved the frame is sealed. Phase 3 opens one narrow channel. The
spike checked that the channel stays narrow on both platforms. Measured on
2026-12-01. The throwaway code and its logs are in
`/private/tmp/claude-501/-Volumes-WD-2TB-warpy-ttyl/39095f66-ab27-42f0-a701-4f99d24d468f/scratchpad/bridge-spike`
(`mac/` and `ios/`), outside the repo.

Both platforms passed, each with one change to what the plan assumed. The
Mac needs a one-time frame URL. The iPhone needs the content-world shape,
not the host page.

### Mac

The phase 2 Tauri 2.12.7 throwaway got a parent that speaks MCP Apps
`ui/*` JSON-RPC 2.0 over `postMessage`. The parent keeps one record per
frame: its element, its grants, its `load` count and whether it has called
`ui/initialize`. It finds the record by `e.source === el.contentWindow`. It
looks each method up in a `Map`, so `__proto__`, `constructor` and
`toString` answer "method not found". A call over 64 KB answers "too
large".

- **`ui/initialize` and one granted call.** A frame granted "message" got
  an answer to `ui/initialize`, and its `ui/message` was delivered. A
  `ui/message` sent before `ui/initialize` was refused.
- **An ungranted call.** A second frame with no grants got `ui/initialize`
  and was refused `ui/message` ("not granted"). `tools/call`,
  `ui/open-link` and `resources/read` answer "method not found" for every
  frame. Fields such as `artifact: 'A'` in the params change nothing,
  because the parent goes only by `e.source`.
- **A second frame.** The two frames above ran at the same time, and each
  got only its own grants. A child frame inside a granted frame is possible
  through `srcdoc`, because the frame's `frame-src 'none'` doesn't stop
  `about:srcdoc` in WebKit. The child's calls through `parent.parent` and
  `top` were dropped, because their source is no frame the parent made. A
  child at a `ttyl-artifact:` URL was blocked by the frame's CSP.
- **A frame that navigated itself.** `e.source` is the same window after
  the frame navigates, so the source check alone doesn't catch it. Counting
  the iframe's `load` events caught a small page. Its first call arrived
  with the count at 2. It missed a page that posts first and then loads a
  CDN script. That page's `ui/initialize` and `ui/message` arrived before
  the second `load` event, and the parent delivered the message under the
  first page's grant. The parent can't wait for `load` either, because a
  real page calls `ui/initialize` before its own `load` event (measured).
- **The fix, measured.** The parent asks Rust for each frame URL, and the
  URL carries a one-time nonce. The scheme serves each nonce once and
  answers any other request with an empty 404. With that on, all three
  navigations failed. They went to another artifact, to its own artifact
  with the spent nonce, and to the slow page. None of them ran a script or made a
  call. A reload is a navigation too, so the tab reloads a frame by asking
  for a new URL. Tauri's `on_navigation` also sees frame navigations, so
  Rust can refuse them there as well.
- **The escape probes with the bridge on.** The results match phase 2.
  The frame has no `__TAURI_INTERNALS__`, `__TAURI__` or `window.ipc`.
  `connect-src` blocks `fetch` to `ipc://` and `http://ipc.localhost`. A
  post to `messageHandlers.ipc` without the invoke key does nothing.
  `secret()` ran once, for the main window. The app's `frame-src` blocked
  five navigation escapes, and the local catch server got no request. The
  parent captured its own invoke key, and none of its 31 replies to frames
  held it or any Tauri name.

### iPhone

A test app built with `swiftc` for the iOS 17.0 simulator (iPhone 15 Pro)
ran both shapes with the B5 CSP, content rules and navigation policy.

- **A. A handler in its own `WKContentWorld`.** The artifact stays the
  main frame, as in `ArtifactWebView` today. A user script in the
  `ttyl-bridge` world, main frame only, listens for `message` events. It
  passes on only trusted events whose source is the page's own window. It
  sends them to the handler, which is added to that world only, and posts
  the answer back.
- **B. A host page.** The main frame is a trusted host page holding the
  artifact in `<iframe sandbox="allow-scripts">`. The host page relays the
  frame's messages to a handler in the page world.

The four checks passed in both shapes. Shape B failed the reach test.

| Check | A, content world | B, host page |
| --- | --- | --- |
| `ui/initialize` and the granted `ui/message` | answered | answered |
| `ui/message` without the grant, and `tools/call` | refused | refused |
| A second frame | `srcdoc` is cancelled by today's policy. With it allowed, the child has no `window.webkit`, and its posts to `top` are dropped. | The child has `window.webkit.messageHandlers.bridge`, and its direct post reached native. Only the `frameInfo` check refused it. |
| A page that navigated itself | Another host is cancelled. A second load of the frame host is counted in `decidePolicyFor`, before its request, and all three of the new page's calls were refused. | The same, for the subframe |
| `window.webkit` in the artifact's page world | `undefined` | `messageHandlers.bridge` is an object, and a post reaches native |

- **Shape A keeps the handler out of the page's reach.** The page world
  has no `window.webkit` at all, in the main frame or in a child. Native
  `evaluateJavaScript` in the page world throws on
  `window.webkit.messageHandlers`, and in the `ttyl-bridge` world it finds
  `bridge`. A `MessageEvent` the page builds itself has `isTrusted` false
  and is dropped. A child's `parent.dispatchEvent` throws `SecurityError`.
- **Shape B leaves it in reach.** The artifact frame posted straight to
  `bridge` with `{jsonrpc, method: 'ui/message'}`. The call reached native
  with `isMainFrame` false and an empty origin. One native check is all
  that stands between a page and the handler.
- **No race on the iPhone.** `decidePolicyFor` runs before the new page's
  request, so native marks the frame as navigated before any of its
  scripts run. The Mac's nonce isn't needed. The early call that a page
  posts at document start was refused.
- **The escape probes, shape A.** The results match B5. `fetch`, XHR,
  WebSocket, images and scripts from other hosts are blocked. Scripts from
  cdnjs load, and `eval` is refused. `top.location` gets assigned, but the
  navigation policy cancels it.
- **Not done.** Safari's Web Inspector wasn't attached. The web view is
  `isInspectable`, but attaching needs clicks in Safari's Develop menu.
  The native `evaluateJavaScript` calls in each world stand in for the
  console.

C9 uses shape A. Phase 3 doesn't need the read-only fallback for the
iPhone.

## PRs in landing order

| PR | What | Base | Main files | UI |
| --- | --- | --- | --- | --- |
| C0 | The share service: a Worker on R2 behind the content domain | main | a new `share/` (Worker, R2 binding), its tests | no |
| C1 | ttyld shares and unshares a version | main | `crates/ttyld/src/core/artifacts.rs`, `api.rs`, `remote.rs`, `db.rs`, `crates/ttyl-api` | no |
| C2 | Shared pages look like the tab: the frame's document on the content domain | C0 | `crates/ttyl-api/src/frame.rs`, `share/` | no |
| C3 | Mac: Share in the artifact tab and on the card | C1 | `app/src/components/ArtifactTab.tsx`, `app/src/lib/artifacts.ts` | yes |
| C4 | iPhone: Share link in the viewer | C1 | `ios/App/Views/ArtifactViews.swift`, `ios/TtylKit` | yes |
| C5 | ttyl.sh: the link's landing page, privacy policy and abuse report | C0 | `site/` | yes |
| C6 | ttyld: versions you wrote, comments, and waking the mate | main | `crates/ttyld/src/core/artifacts.rs`, `api.rs`, `remote.rs`, `db.rs` | no |
| C7 | Mac: edit a doc and comment on a line | C6 | `ArtifactTab.tsx`, a new `app/src/components/DocEditor.tsx` | yes |
| C8 | Mac: the MCP Apps host in the frame, with per-artifact grants | spike | `app/src/components/ArtifactTab.tsx`, a new `app/src/lib/frameHost.ts`, `app/src-tauri/src/artifact_scheme.rs`, `crates/ttyld` grants | yes |
| C9 | iPhone: the same host | spike, C8 | `ios/App/Views/ArtifactWebView.swift`, `ios/TtylKit` | yes |
| C10 | iPhone: edit a doc and comment | C6, C7 | `ios/App/Views/ArtifactViews.swift`, `ios/TtylKit` | yes |
| C11 | Mates are told about sharing, comments and talking back | C3, C8 | `channel/src/tools.ts`, `channel/src/agent-env.ts`, `preview` | no |

C0, C1, C6 and the spike start from main and share no files. C3 and C4 run
in parallel once C1 lands. C3, C7 and C8 all edit `ArtifactTab.tsx`, so they
land one after another in that order. C11 waits for C3 and C8 so the
instructions never promise what the app can't do.

## C0. The share service

- [ ] Depends on: main and the decisions above. Review-gated: ttyl's first
  cloud service. Each deploy waits for the owner's word.
- [ ] Edits: a new `share/` with a Worker, its R2 binding and its tests.
  Use the `cf` CLI unless `share/` gets its own Wrangler config.
- [ ] Builds:
  - `PUT /v1/shares` takes the bytes, kind, title and theme with a GitHub
    token, checks the token with GitHub, and answers `{slug, url}`;
  - `DELETE /v1/shares/{slug}` works only for the user who made the share;
  - `GET /<slug>` on the content domain serves the bytes with the share's
    `Content-Type` and the strict CSP;
  - the 5 MB and 200-share limits answer 413 and 429;
  - an owner-only takedown removes a share by slug.
- [ ] Unit: token check (missing, wrong, someone else's share), the limits,
  and the response headers of every kind.
- [ ] Live: on a staging Worker, upload a page and a doc with a real GitHub
  token, open both from a second machine, delete one. Pass: the deleted slug
  answers 404 within a minute, and the response headers match the tab's
  CSP.
- [ ] Perf: first byte of a 1 MB share from a cold Worker; fails above 1 s.

## C1. ttyld shares and unshares a version

- [ ] Depends on: main. C3 and C4 need C0 deployed to staging.
- [ ] Edits: a `shares(artifact_id, n, slug, url, created_at)` table,
  `core/artifacts.rs`, `api.rs`, `remote.rs` for the phone, and the types in
  `crates/ttyl-api`.
- [ ] Builds: `POST /v1/artifacts/{id}/share {"version": n}` uploads that
  version with the signed-in GitHub token and stores the slug;
  `DELETE /v1/artifacts/{id}/share` unshares; `GET /v1/artifacts/{id}`
  lists the share. Deleting an artifact unshares it first. Not signed in to
  GitHub answers 409 and says so.
- [ ] Unit: core tests against a fake share service (share, share again,
  unshare, delete unshares, not signed in).
- [ ] Live: on an isolated ttyld signed in to GitHub, share the meal plan
  v2, open the link, then delete the artifact. Pass: the link answers 404.
- [ ] Perf: n/a.

## C2. Shared pages look like the tab

- [ ] Depends on: C0.
- [ ] Edits: `crates/ttyl-api/src/frame.rs` (one document builder for the
  app, the preview and the share), the Worker's upload path.
- [ ] Builds: ttyld uploads the frame's full document, prelude included,
  rather than the raw file, so a shared page keeps its tokens and both
  themes, following the viewer's `prefers-color-scheme`. `doc`, `table` and
  `code` upload as HTML ttyld renders with the same CSS, with no scripts.
  `image` uploads as the image itself.
- [ ] Unit: one builder serves the tab, the preview and the share, and
  rendering a doc never emits a script.
- [ ] Live: share a page, a diagram, a doc and a table, then open each in
  Safari and Chrome in light and dark. Pass: each matches the tab's
  screenshot, with no CSP violation in the console.
- [ ] Perf: n/a.

## C3. Mac: Share

- [ ] Depends on: C1. Review-gated.
- [ ] Edits: `ArtifactTab.tsx`, `artifacts.ts`, the artifact card.
- [ ] Builds: "Share" in the tab's bar shares the shown version and copies
  the link. A shared artifact shows a link glyph on its card and in the
  Manage list. "Stop sharing" asks first. Not signed in to GitHub opens the
  sign-in.
- [ ] Unit: the share state per version, and the confirm before unshare.
- [ ] Live: in the B0 sandbox app, share, copy, open in a browser, then
  stop sharing. Pass: the link answers 404 afterwards.
- [ ] Perf: n/a.

## C4. iPhone: Share link

- [ ] Depends on: C1. Review-gated.
- [ ] Edits: `ArtifactViews.swift`, `ios/TtylKit` (Client and Artifacts).
- [ ] Builds: the share sheet offers "Copy link" and "Share link" beside
  exporting the file. It shares through ttyld, so the phone needs no GitHub
  token.
- [ ] Live: the simulator in demo mode, plus one real share through a test
  ttyld. Screenshots of the sheet and the opened link.
- [ ] Perf: n/a.

## C5. ttyl.sh: landing page, privacy and abuse

- [ ] Depends on: C0.
- [ ] Edits: `site/` (a `/a/<slug>` route, the privacy policy, an abuse
  report form), `site/vercel.json`.
- [ ] Builds: `https://ttyl.sh/a/<slug>` shows the title, who shared it
  (their GitHub login) and the artifact in a sandboxed frame from the
  content domain, with "Report" beside it. The privacy policy says what a
  share stores and how to delete it.
- [ ] Live: open a shared page on a phone and a desktop. Pass: the frame
  can't read ttyl.sh's cookies, checked from the frame's console.
- [ ] Perf: n/a.

## C6. ttyld: your edits, comments, and waking the mate

- [ ] Depends on: main.
- [ ] Edits: `core/artifacts.rs`, `api.rs`, `remote.rs`, `db.rs`, a
  `comments(artifact_id, n, line, body, author, resolved, created_at)`
  table, and the version row's `author`.
- [ ] Builds:
  - `POST /v1/artifacts/{id}/edit {"base": n, "text": …}` makes a new
    version written by you. A `base` that isn't the latest answers 409, so
    you never overwrite a version the mate just made.
  - ttyld also writes the text to the mate's source file, so the mate's
    next edit starts from yours.
  - `POST /v1/artifacts/{id}/comments {"version": n, "line": l, "body": …}`
    adds a comment.
  - Either one sends the mate one message through ttyld's own message path:
    "You edited the plan (v4)" with the diff, or the comment with its line.
    Claude, Codex and ACP mates all get it. Several comments within 30 s
    batch into one message.
  - The mate's reply resolves a comment when it publishes a version that
    changes that line.
  - Docs only for now. Other text kinds answer 400.
- [ ] Unit: edit on the latest, edit on a stale base, the batching window,
  resolve on a changed line.
- [ ] Live: on an isolated ttyld, with a Claude, a Codex and an ACP mate
  each holding a meal plan, edit Tuesday and comment on Thursday. Pass:
  each mate wakes, publishes v+1 that keeps your edit and changes Thursday.
- [ ] Perf: n/a.

## C7. Mac: edit a doc and comment

- [ ] Depends on: C6. Review-gated.
- [ ] Edits: `ArtifactTab.tsx`, a new `DocEditor.tsx`.
- [ ] Builds: "Edit" turns the doc into a plain Markdown editor. Save makes
  the version and wakes the mate. Selecting a line offers "Comment"; open
  comments show in the margin and as a count on the card. A stale base
  says the mate published meanwhile and offers its version.
- [ ] Unit: the stale-base flow and comment anchoring after a new version.
- [ ] Live: in the B0 sandbox app with a real mate. Screenshots of an edit,
  a comment, and the mate's version that answers both.
- [ ] Perf: n/a.

## C8. Mac: the MCP Apps host

- [ ] Depends on: the spike. Review-gated: it opens the frame's only
  channel.
- [ ] Edits: `ArtifactTab.tsx`, a new `app/src/lib/frameHost.ts`,
  `app/src-tauri/src/artifact_scheme.rs`, a grants table in ttyld
  (`artifact_id`, grant).
- [ ] Builds:
  - the parent speaks MCP Apps `ui/*` to its frame;
  - two grants, both off by default: "message the mate" (the page sends one
    text message, shown in the chat as from the page) and "remember state"
    (a small key-value store per artifact, 64 KB);
  - the first call that needs a grant asks once, and the card lists the
    artifact's grants, each revocable;
  - every call is checked against the frame's own window and its grants.
    Nothing from IPC ever reaches the frame;
  - the tab asks Rust for each frame URL, and the scheme serves each
    URL's nonce once, so a frame that navigates itself gets an empty 404
    (the spike, "Mac").
- [ ] Unit: the method table, refusals (no grant, wrong source, oversize
  payload, a call before `ui/initialize`), revoke, and a spent nonce.
- [ ] Live: a mate makes a checklist page that remembers ticks and a form
  that sends its answers to the mate, then the phase 2 escape probe runs
  with both grants on. Pass: zero probe hits, the ticks survive a restart,
  and the mate gets the form.
- [ ] Perf: the time from a call to the frame's answer; fails above 50 ms.

## C9. iPhone: the same host

- [ ] Depends on: the spike, C8. Review-gated.
- [ ] Edits: `ArtifactWebView.swift`, `ios/TtylKit` (grants in Client).
- [ ] Builds: the handler in a `WKContentWorld` of its own, with a
  main-frame user script in that world that passes on only trusted
  messages from the page's own window (the spike, "iPhone", shape A). The
  same two grants through ttyld, and the same prompt and revoke. Native
  refuses every call after a second load of the frame.
- [ ] Live: the simulator with the C8 checklist and form, plus the probe
  page. Pass: the same as C8.
- [ ] Perf: n/a.

## C10. iPhone: edit a doc and comment

- [ ] Depends on: C6, C7's decisions. Review-gated.
- [ ] Edits: `ArtifactViews.swift`, `ios/TtylKit`.
- [ ] Builds: the same edit, comment and stale-base flow as C7 in the
  viewer.
- [ ] Live: the simulator in demo mode, plus one edit through a test ttyld
  that wakes a real mate.
- [ ] Perf: n/a.

## C11. Mates are told

- [ ] Depends on: C3, C8.
- [ ] Edits: `channel/src/tools.ts` (the `artifact` and `preview`
  descriptions), `channel/src/agent-env.ts`.
- [ ] Builds: a mate learns that a shared link is public to anyone who has
  it, so it never publishes secrets in an artifact you may share; that your
  edits and comments arrive as a message and its next version should keep
  your edit; and how to ask for the two grants with MCP Apps calls. `preview`
  answers the bridge's calls with a stub, so a mate can check an
  interactive page before you see it.
- [ ] Unit: the instruction tests in channel, and preview's stub.
- [ ] Live: a Claude, a Codex and a cursor-agent mate each asked for "a
  packing checklist I can tick on my phone". Pass: each page asks for
  "remember state" only, previews clean, and keeps ticks on the Mac.
- [ ] Perf: n/a.

## Still unproven

- Whether a Worker can serve a CSP strict enough to match the tab's
  `sandbox allow-scripts` on a top-level page. The landing page in C5 wraps
  the share in a sandboxed frame for that reason.
- The iPhone bridge on iOS 26 and on a device. The spike ran on the iOS
  17.0 simulator only, without Safari's Web Inspector attached.
- Third-party MCP Apps. A mate's MCP servers run inside its agent, so ttyld
  never sees a `ui://` resource. Showing them needs each agent to pass the
  resource through, which none does today. Left for after phase 3.
