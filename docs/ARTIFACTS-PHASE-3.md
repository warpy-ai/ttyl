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

## Decisions

Made by Lucas on 2026-12-01. Sharing is for other people: your own Mac and
iPhone already see every artifact through ttyld, with no cloud.

1. **Where shares live: Cloudflare R2 behind a Worker.** R2 has no egress
   fees and a Worker sets each response's CSP. ttyl.sh itself stays on
   Vercel.
2. **The share domain: `share.ttyl.sh`.** A subdomain is same-site with
   ttyl.sh, so three rules keep a shared page from reaching the site:
   - every shared document is served with `Content-Security-Policy:
     sandbox allow-scripts` (plus the tab's CSP), which gives it an opaque
     origin even at the top level, so it can't read or set cookies;
   - nothing on ttyl.sh ever sets a cookie on `.ttyl.sh` (today the site
     sets none, measured 2026-12-01);
   - each share page shows a "Report" link, and the takedown in C0 is
     fast, because a blocklisted subdomain can get ttyl.sh flagged with it.

   ttyl.sh's DNS is hosted by Vercel today. A Worker custom domain needs the
   zone on Cloudflare, so ttyl.sh's nameservers move to Cloudflare first,
   with the site's records still pointing at Vercel.
3. **Who may share: anyone signed in with GitHub**, using the device-flow sign-in
   ttyld already has (`crates/ttyld/src/github.rs`). The Worker checks the
   token with GitHub and keys shares to the GitHub user id. That gives abuse
   reports someone to act on, and needs no new accounts.
4. **What a link reaches: one frozen version**, at an unguessable 128-bit
   slug, readable by anyone with the link. Sharing the artifact again after
   v4 asks whether to move the link to v4 or make a new one. Links don't
   expire. Unshare deletes the bytes.
5. **Limits:** 5 MB per shared version, 200 live shares per GitHub user.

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
| C0 | The share service: a Worker on R2 at `share.ttyl.sh` | main | a new `share/` (Worker, R2 binding), its tests | no |
| C1 | ttyld shares and unshares a version | main | `crates/ttyld/src/core/artifacts.rs`, `api.rs`, `remote.rs`, `db.rs`, `crates/ttyl-api` | no |
| C2 | Shared pages look like the tab: the frame's document on `share.ttyl.sh` | C0 | `crates/ttyl-api/src/frame.rs`, `share/` | no |
| C3 | Mac: Share in the artifact tab and on the card | C1 | `app/src/components/ArtifactTab.tsx`, `app/src/lib/artifacts.ts` | yes |
| C4 | iPhone: Share link in the viewer | C1 | `ios/App/Views/ArtifactViews.swift`, `ios/TtylKit` | yes |
| C5 | The share page, privacy policy and abuse report | C0 | `share/`, `site/` | yes |
| C6 | ttyld: versions you wrote, comments, and waking the mate | projects 3.0a, 3.1 | `crates/ttyld/src/core/artifacts.rs`, `api.rs`, `remote.rs`, `db.rs` | no |
| C7 | Mac: edit a doc and comment on a line | C6 | `ArtifactTab.tsx`, a new `app/src/components/DocEditor.tsx` | yes |
| C8 | Mac: the MCP Apps host in the frame, with per-artifact grants | spike | `app/src/components/ArtifactTab.tsx`, a new `app/src/lib/frameHost.ts`, `app/src-tauri/src/artifact_scheme.rs`, `crates/ttyld` grants | yes |
| C9 | iPhone: the same host | spike, C8 | `ios/App/Views/ArtifactWebView.swift`, `ios/TtylKit` | yes |
| C10 | iPhone: edit a doc and comment | C6, C7 | `ios/App/Views/ArtifactViews.swift`, `ios/TtylKit` | yes |
| C11 | Mates are told about sharing, comments and talking back | C8, projects 3.0 (C3 for sharing) | `channel/src/tools.ts`, `channel/src/agent-env.ts`, `preview` | no |

**Sharing is deferred** (Lucas, 2026-12-01). C0 to C5 wait until ttyl.sh's
DNS moves to Cloudflare and sharing is picked up again. C1's work so far
stays on branch `artifacts-c1`. Phase 3 goes on with editing and comments
(C6, C7, C10), pages that talk back (the spike, C8, C9) and C11 without its
sharing part.

**The landing order lives in projects phase 3**, in "One queue with
artifacts phase 3" ([PROJECTS-PHASE-3.md](PROJECTS-PHASE-3.md)). That plan
is the source of truth for how mates, sessions and projects behave, and
these PRs follow its rules. In short, C8 starts after projects 3.0a, beside 3.0, C6
waits for 3.0a and 3.1, and C11 waits for C8 and 3.0.

C1 and C6 edit the same ttyld files, so whichever lands second brings main
in with a merge commit. C7 and C8 both edit `ArtifactTab.tsx`. C8 lands
first, since C7 waits for C6. C11 waits for C8 so the instructions never
promise what the app can't do.

Every message about an artifact goes to the session that made its latest
version, not to the mate's current session. An artifact belongs to the
project of the session that published v1. Both rules and the helper they
use, `artifact_session`, come from projects 3.0a.

## C0. The share service

- [ ] Depends on: main, the decisions above, and ttyl.sh's DNS on Cloudflare.
  Review-gated: ttyl's first cloud service. Each deploy waits for the owner's word.
- [ ] Edits: a new `share/` with a Worker, its R2 binding and its tests.
  Use the `cf` CLI unless `share/` gets its own Wrangler config.
- [ ] Builds:
  - `PUT /v1/shares` takes the bytes, kind, title and theme with a GitHub
    token, checks the token with GitHub, and answers `{slug, url}`;
  - `DELETE /v1/shares/{slug}` works only for the user who made the share;
  - `GET /<slug>` on `share.ttyl.sh` serves the bytes with the share's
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

## C5. The share page, privacy and abuse

- [ ] Depends on: C0.
- [ ] Edits: `site/` (the privacy policy and an abuse report form),
  `share/` (the page around a share).
- [ ] Builds: `https://share.ttyl.sh/<slug>` shows the title, who shared it
  (their GitHub login) and the artifact in a sandboxed frame loaded from
  `share.ttyl.sh/raw/<slug>`, with "Report" beside it. The raw document
  also carries `sandbox allow-scripts`, so opening it directly is just as
  sealed. The privacy policy says what a share stores and how to delete it.
- [ ] Live: open a shared page on a phone and a desktop, framed and raw.
  Pass: `self.origin` is `"null"` in both, and `document.cookie` throws.
- [ ] Perf: n/a.

## C6. ttyld: your edits, comments, and waking the mate

- [x] Depends on: main. Built before projects 3.0a, then brought onto its
  routing rule (below).
- [x] Edits: `core/artifacts.rs`, `api.rs`, `remote.rs`, `db.rs`, a
  `comments(artifact_id, n, line, body, author, resolved, created_at)`
  table, and the version row's `author`.
- [x] Builds:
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
  - The message carries the `artifact_id` and the id of
    `artifact_session(id)`. When that session isn't current, the message
    waits there, and `switch_due` switches the mate back to it when idle,
    wrapping up the session it leaves (projects 3.1). `swap` never carries
    it into another session (projects 3.0a).
  - The mate's reply resolves a comment when it publishes a version that
    changes that line.
  - Docs only for now. Other text kinds answer 400.
- [x] Unit: edit on the latest, edit on a stale base, the batching window,
  resolve on a changed line.
- [x] Unit: a comment on an artifact from a session the mate has since
  cleared reaches that session, never the current one, and a clear during
  the wait leaves it there.
- [ ] Live: on an isolated ttyld, with a Claude, a Codex and an ACP mate
  each holding a meal plan, edit Tuesday and comment on Thursday. Pass:
  each mate wakes, publishes v+1 that keeps your edit and changes Thursday.
- [x] Perf: n/a.

What landed, where it differs from the plan above:

- The table is `artifact_comments`, beside `artifact_versions`, with an
  `id`, the `msg_id` and `sent_at` of the message that told the mate, and
  `resolved_by` (the mate's version that changed the line) for `resolved`.
  `GET /v1/artifacts/{id}/comments` lists them, and the stream sends
  `{type: "artifact_comment", comment}` when one is added, sent or resolved.
  The code is in `core/artifact_edits.rs`.
- The source file is written only while it still holds the edited version.
  When the mate changed it since (not yet published), removed it or made it
  a link, ttyld leaves it alone and the message says so; the diff in the
  message is what the mate applies.
- The message is in your voice, as anything else you send the mate: "I
  edited Meal plan as v4, from v3", the diff, and where the file is.
  Comments end "Change the doc for them and publish it again". An edit
  also carries any comments still waiting for their batch.
- A batch goes out from the watchdog, so up to 5 s after its 30 s. A mate
  that isn't open keeps its comments until it is; an edit to a closed
  mate's doc makes the version and tells no one.
- The message goes through the same `deliver` as a message you type, tagged
  with the artifact's latest version and stored in `artifact_session(id)`.
  It doesn't name the session. A version you made (an edit or a restore)
  stays in the artifact's session too, so your edit never moves the doc
  into whatever session the mate is in now.
- Live: Claude and cursor-agent (ACP) passed, so the box stays open for
  Codex. Codex isn't installed on the test Mac; it gets the same owner
  message as the others, through the same `deliver`.

## C7. Mac: edit a doc and comment

- [x] Depends on: C6. Review-gated.
- [x] Edits: `ArtifactTab.tsx`, a new `DocEditor.tsx`.
- [x] Builds: "Edit" turns the doc into a plain Markdown editor. Save makes
  the version and wakes the mate. Selecting a line offers "Comment"; open
  comments show in the margin and as a count on the card. A stale base
  says the mate published meanwhile and offers its version.
- [x] Unit: the stale-base flow and comment anchoring after a new version.
- [ ] Live: in the B0 sandbox app with a real mate. Screenshots of an edit,
  a comment, and the mate's version that answers both.
- [x] Perf: n/a.

What landed, where it differs from the plan above:

- The doc reads a block at a time: each top-level block, and each item of
  a top-level list, renders alone with a margin beside it. A comment goes
  on the block's first line, and a comment on any line of a block shows
  under that block. A paragraph that spans lines takes one comment line.
- Picking a line works three ways: hover the block and click "+" in the
  margin, select text in the block, or focus the doc and press ↑↓ (or j
  and k). C or ⏎ opens the comment on the picked block, and E opens the
  editor. In the editor, ⌘S saves and Esc leaves, after asking when you
  changed something.
- Open comments show under their block with "not sent yet", "sent to the
  mate", or "answered in v5". An open comment made on another version
  follows its line through the diff from that version to the one shown.
  When its line changed, it shows at the top under "On lines that changed
  since". A resolved comment shows only on the version it was made on.
  The open count is on every card of the doc in the chat and on its row
  in Manage's Artifacts.
- Your edit lives in the artifact tab's state in the box, so it outlasts
  switching side-panel tabs and opening the doc's card again.
- A stale base shows as soon as the stream brings the newer version, not
  only when ttyld answers 409. The editor shows what the newer version
  changed and offers three ways on: "Add v5's changes to mine", when they
  touch other lines than yours, "Save mine over v5", and "Start over from
  v5". The version picker marks the versions you wrote as "yours".
- The app reads each doc's comments with one
  `GET /v1/artifacts/{id}/comments`, then keeps them current from the
  stream. A count on `ArtifactView` would save those reads. C7 leaves it
  out to keep to app files, as the queue in projects phase 3 asks.
- The browser demo edits and comments on the meal plan, and its mate
  answers a comment with a version that changes the line.

## C8. Mac: the MCP Apps host

Merged in #198 on 2026-12-01.

- [x] Depends on: the spike. Review-gated: it opens the frame's only
  channel.
- [x] Edits: `ArtifactTab.tsx`, a new `app/src/lib/frameHost.ts`,
  `app/src-tauri/src/artifact_scheme.rs`, a grants table in ttyld
  (`artifact_id`, grant).
- [x] Builds:
  - the parent speaks MCP Apps `ui/*` to its frame;
  - two grants, both off by default: "message the mate" (the page sends one
    text message, shown in the chat as from the page) and "remember state"
    (a small key-value store per artifact, 64 KB);
  - the page's message carries the `artifact_id` and goes to
    `artifact_session(id)`, the same way C6's do;
  - the first call that needs a grant asks once, and the card lists the
    artifact's grants, each revocable;
  - every call is checked against the frame's own window and its grants.
    Nothing from IPC ever reaches the frame;
  - the tab asks Rust for each frame URL, and the scheme serves each
    URL's nonce once, so a frame that navigates itself gets an empty 404
    (the spike, "Mac").
- [x] The bridge as built, for C9 and C11 to match:
  - methods: `ui/initialize`; `ui/message` (`content` text blocks, grant
    "message"); `ttyl/state/get` → `{state}` and `ttyl/state/set`
    `{key, value}`, where `null` removes the key (grant "state"). MCP Apps
    has no storage method, so state is a `ttyl/` extension, advertised in
    `hostCapabilities.experimental["ttyl/state"]`;
  - errors: `-32601` method not found, `-32600` too large, `-32602`
    invalid params, `-32002` not initialized, `-32001` not granted,
    `-32000` the call failed;
  - ttyld: `PUT`/`DELETE /v1/artifacts/{id}/grants/{message|state}`,
    `GET`/`PUT /v1/artifacts/{id}/state`, `POST /v1/artifacts/{id}/message`.
    Revoking "state" forgets it. The page's message reaches the mate as a
    `handoff` from `page <file> v<n>`, so no engine reads it as your words;
  - a diagram draws again in place on a theme change, since a reload
    gets an empty 404.
- [x] Unit: the method table, refusals (no grant, wrong source, oversize
  payload, a call before `ui/initialize`), revoke, and a spent nonce.
- [x] Live: a mate makes a checklist page that remembers ticks and a form
  that sends its answers to the mate, then the phase 2 escape probe runs
  with both grants on. Pass: zero probe hits, the ticks survive a restart,
  and the mate gets the form.
  Measured in #198 with a WebKit harness running the branch's
  `artifact_scheme.rs` and `frameHost.ts` against a throwaway ttyld (the
  app window itself wasn't driven): zero probe hits with both grants on,
  the ticks survived a restart, the mate's channel got the form, all four
  self-navigations were refused, and after `/clear` a page message landed
  in the artifact's session.
- [x] Perf: the time from a call to the frame's answer; fails above 50 ms.
  Measured in #198 by the frame's own timer, debug build: p95 1 ms for
  `ui/initialize` and state, 2 ms for `ui/message`.

## C9. iPhone: the same host

- [ ] Depends on: the spike, C8. Review-gated.
- [x] Edits: `ArtifactWebView.swift`, `ios/TtylKit` (grants in Client).
- [x] Builds: the handler in a `WKContentWorld` of its own, with a
  main-frame user script in that world that passes on only trusted
  messages from the page's own window (the spike, "iPhone", shape A). The
  same two grants through ttyld, and the same prompt and revoke. Native
  refuses every call after a second load of the frame.
- [x] Live: the simulator with the C8 checklist and form, plus the probe
  page. Pass: the same as C8.
- [x] Perf: n/a.

What landed, where it differs from the plan above:

- The host is `FrameBridge` in TtylKit: C8's method table as an enum with
  each method's grant, the same refusal codes, checks in the same order,
  the same answers, and one record per load (initialized, the owner's say
  on each grant, the load count). `FrameBridgeTests` reads
  `app/src/lib/frameHost.ts` and fails when its methods, grants, codes,
  protocol version, limits or any refusal's text differ, and runs
  frameHost's own unit cases against the Swift host.
- The page's own call comes back to it on the iPhone, since its `parent`
  is its own window. The bridge's script stops it there
  (`stopImmediatePropagation`, registered first, in the capture phase),
  so the `call` helper from C11 waits for the answer as it does on the
  Mac. Without that, every call resolved at once with `undefined`.
- The script hands the page's call to native as JSON text, so "too
  large" is measured on the same bytes as the Mac's. A call that isn't
  JSON (a BigInt, a cycle) goes on as `[{jsonrpc, method, id}]` and
  answers "too large", as on the Mac.
- The app's own loads use `ttyl-artifact://frame/?load=<n>`, one URL per
  load: a theme change or a new version is a new load, which starts at
  `ui/initialize` and is asked again for what it needs. Any other load of
  the frame (a reload, `location = location`) is the page's own: it's
  allowed as before, and the bridge answers nothing more until the app
  loads the frame again. A jump to a `#fragment` loads nothing and isn't
  counted.
- The prompt is a card over the page, above the home indicator, with
  "Don’t allow" and "Allow" and the same haptics as answering an ask. The
  viewer's bar lists the grants as chips; each one's menu says what
  revoking does and has "Revoke". A page's message shows in the chat as
  "from the page <title>", as on the Mac.
- ttyld: `remote.rs` lets a paired phone reach `PUT`/`DELETE
  /v1/artifacts/{id}/grants/{message|state}`, `GET`/`PUT
  /v1/artifacts/{id}/state` and `POST /v1/artifacts/{id}/message`, and
  nothing next to them.
- The demo has a launch checklist (remember state) and a pricing form
  (message the mate), kept in UserDefaults with ttyld's rules and limits.
  `-demoProbe`'s page runs the bridge's own escapes first, with both
  grants on, and "Load again" reloads it to check the refusal.
- Live, 2026-12-01, the iOS 17.5 simulator. In demo mode: the checklist
  asked once per load, "Don’t allow" answered `-32001` with no second
  prompt that load, Allow kept two ticks that came back after a relaunch
  with no prompt, Revoke turned the next tick down with no prompt, and the
  form's answers showed in the chat as from the page. The probe page, with
  both grants on, got answers to its own calls only, "no answer" to a
  forged `MessageEvent` and to a child frame posting to top, no answer at
  all after "Load again", and answers again after a theme change; its
  escapes matched B5, and the local catch server got no request.
- Against a throwaway ttyld (`--engine manual`, a stand-in `tailscale` CLI
  on this Mac's own tailnet address, port 37131), paired from the
  simulator: the grant, both ticks (`{"ticks":[0,2]}`), the revoke, and
  the form all went through `remote.rs`. The mate's channel got the form
  as `kind: handoff` from `page feedback.html v1`, and the ticks came
  back after a ttyld restart. The mate was a client standing in for
  Claude Code, not a model.
- The phone's Xcode here (26.3) has no simulator runtime for its SDK, so
  the live runs used a `swiftc` build for the iOS 17.5 simulator. Not run:
  iOS 26 and a device, as in "Still unproven".

## C10. iPhone: edit a doc and comment

- [x] Depends on: C6, C7's decisions. Review-gated.
- [x] Edits: `ArtifactViews.swift`, `ios/TtylKit`.
- [x] Builds: the same edit, comment and stale-base flow as C7 in the
  viewer.
- [x] Live: the simulator in demo mode, plus one edit through a test ttyld
  that wakes a real mate.
- [x] Perf: n/a.

What landed, where it differs from the plan above:

- C7's rules are in TtylKit, in Swift: `DocEdit` with the same states
  and reducer, `DocLines.mapLine`, `carryOver` and `place`, and
  `Markdown.docBlocks` and `blockOf`. `DocEditTests` ports
  `docEdit.test.ts` one for one, with the same inputs and the same
  expected outputs, so the two platforms can't drift without a test
  failing.
- The doc reads a block at a time, as on the Mac, with a margin that
  shows "+" or the block's open count. Tapping it opens a comment box
  under the block, on its first line. The phone has no hover, so the "+"
  is always there, faint.
- The phone's Markdown parser reads lines, not marked's tokens.
  `docBlocks` agrees with the Mac on the ported cases (headings,
  paragraphs, list items with their nested items, ordered numbers), but
  a line that continues a list item without indentation is a block of
  its own on the phone. A comment keeps its source line either way; only
  the block it shows under can differ.
- The edit lives in the app's model, so closing the viewer keeps your
  text and the card opens it again. Cancel asks before throwing away a
  change. The editor's text view keeps its own copy of the text and
  pushes it to the model: bound to the model directly, a redraw a
  keystroke late put older text back.
- The viewer now hangs off the conversation, not its card. Your edit and
  the mate's answer add messages, and a card pushed out of the lazy list
  took the viewer with it.
- Your messages that carry a doc (the edit and the comments ttyld sends
  in your voice) show its card, as the Mac's box does, with their text
  cut to six lines.
- The demo's release notes take edits and comments. #4 sends a comment
  on after 1.5 s and answers with a version that changes its line, and
  answers an edit with a version that keeps it. `-demoOpen m4` starts in
  that conversation.
- Live, 2026-12-01: the simulator app against a throwaway ttyld (main's
  dev build, `TTYL_SECRETS=file`) with a Claude mate holding a meal plan.
  The test Mac has no Tailscale, so a local proxy stood in for the phone
  listener: 127.0.0.1 to ttyld's socket, answering `/v1/pair` itself.
  From the phone, a comment on Thursday and an edit of Tuesday made v2,
  marked "yours". The mate woke with both and published v3, which kept
  the edit and changed Thursday, and the comment read "answered in v3".
  Not run on a device, or through Tailscale's own listener.
- Also in C10, a projects 3.1 leftover: the phone shows ttyld's wrap-up
  and memory-pass prompts as a one-line note, as the Mac does, never as
  your words.

## C11. Mates are told

- [x] Depends on: C8 and projects 3.0. The sharing sentence waits for C3.
  The composed instructions stay inside 3.0's budget, trunk plus 8 KB for a
  Codex mate, measured with memory and these lines together.
- [x] Edits: `channel/src/tools.ts` (the `artifact` and `preview`
  descriptions), `channel/src/agent-env.ts`.
- [x] Builds: a mate learns (once sharing ships) that a shared link is public
  to anyone who has it, so it never publishes secrets in an artifact; that your
  edits and comments arrive as a message and its next version should keep
  your edit; and how to ask for the two grants with MCP Apps calls. `preview`
  answers the bridge's calls with a stub, so a mate can check an
  interactive page before you see it.
- [x] Unit: the instruction tests in channel, and preview's stub.
- [ ] Live: a Claude, a Codex and a cursor-agent mate each asked for "a
  packing checklist I can tick on my phone". Pass: each page asks for
  "remember state" only, previews clean, and keeps ticks on the Mac.
- [x] Perf: n/a.

What landed, where it differs from the plan above:

- Everything is in the `artifact` and `preview` tool descriptions, which
  every engine lists. `agent-env.ts` is unchanged, so a Codex mate's
  composed instructions stay at 19,324 bytes, 565 under 3.0's gate, measured
  on 3.5's own fixture (20 subjects per layer, 30 journal sessions).
- The `artifact` description says you can edit a doc and comment on its
  lines, that either comes back as your message, and that the next version
  starts from your text and keeps your edit. Then `BRIDGE_RULES`: a `call`
  helper to copy as it is, `ui/initialize` first, "remember state"
  (`ttyl/state/get`, `ttyl/state/set`) and "message the mate"
  (`ui/message`, which reaches the mate as a `handoff` from the page), each
  asked of you once, `-32001` for your no, and a page that keeps working
  when a call is refused or never answered. Only `-32001` is named: the
  preview explains every other refusal.
- The preview's stub is in the helper's host page
  (`crates/ttyl-preview/main.swift`): the app host's methods, checks,
  answers and error codes, plus ttyld's 64 KB state and 16 KB message
  limits, with every grant given and state kept for the load. The answer
  gains `grants`, what the app would ask you for, and a console kind
  `bridge` for each call the app would refuse. The mate reads "It asks the
  person for "remember state"." `page-rules.test.ts` keeps the stub's
  method table, grants and codes in step with `frameHost.ts`, and ttyld's
  preview tests run the same `call` helper against the real helper.
- Found in the live run: every mate may write an artifact into
  `$TTYL_ARTIFACTS`, which is outside its working directory, and `preview`
  read only the working directory. A Claude mate wrote its checklist there,
  `preview` refused it, and the page published untested. `preview` now
  reads that folder too; `artifact` and `send_file` still don't.
- `artifact` on a file in `$TTYL_ARTIFACTS` answers that the folder
  publishes it when the turn ends, rather than "outside your working
  directory". Publishing it from the tool too could make a second artifact
  for the same file where the folder's path has a symlink in it, as `/tmp`
  does.
- The `artifact` description is 3,068 bytes, up from 1,528, and `preview`'s
  586, up from 345. They are in every mate's context on every turn, but
  outside the Codex instructions gate.
- Live, 2026-12-01, a throwaway ttyld, Claude Code with the default model.
  The Claude mate wrote `packing.html` into `$TTYL_ARTIFACTS` with the
  `call` helper as given, previewed it ("It asks the person for "remember
  state". No console errors or warnings."), and the folder published it.
  The page calls `ui/initialize`, `ttyl/state/get` and `ttyl/state/set`,
  never `ui/message` or `localStorage`. `POST /v1/render` gave the same
  in light and dark. The app wasn't built, so a stand-in tab ran the page
  under the app's own `frameHost.ts` (bundled) against that ttyld, in a
  Chromium pane with the frame as `srcdoc` (the pane refuses subframe
  loads). It asked for "remember state" once; after Allow, two ticks were
  in `GET /v1/artifacts/{id}/state`, came back on a fresh load with no
  prompt, and survived a ttyld restart.
- Not run: cursor-agent is installed, but its account is on Cursor's Free
  plan and out of usage ("Upgrade your plan to continue"), and Codex isn't
  installed on the test Mac. Both get the same tool descriptions through
  the same tools, so the box stays open for them.

## Still unproven

- That the `sandbox allow-scripts` response header gives a top-level
  shared page an opaque origin in Safari, Chrome and Firefox, as the CSP
  spec says. C0's live check proves it before anything is shared.
- The iPhone bridge on iOS 26 and on a device. The spike ran on the iOS
  17.0 simulator only, without Safari's Web Inspector attached.
- Third-party MCP Apps. A mate's MCP servers run inside its agent, so ttyld
  never sees a `ui://` resource. Showing them needs each agent to pass the
  resource through, which none does today. Left for after phase 3.
