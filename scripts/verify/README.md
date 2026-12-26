# Verifying a desktop UI change

Checked-in harnesses for proving a change in the real app, so a task spends its
minutes on the change rather than on scaffolding (warpy-ai/ttyl#1044). On the
measured task behind that issue, a 10-line CSS fix took 43 minutes, 29 of them
building a harness in `/tmp` that no later task could reuse.

## The five habits

1. **Probe before you drive.** The first call is one that dumps each candidate
   element's text, its rect and whether it is on screen — `probe.mjs`. The
   transcript starts scrolled, and a drag at a negative `y` silently selects
   nothing, so two of three runs on the measured task selected nothing and each
   retry cost a browser launch.
2. **One script per task, with the probe built in.** Not a chain of supersets.
   If a check is worth keeping, it belongs in `select.mjs`, not in a new file.
3. **Name the engine that carries the claim before writing anything.** On macOS
   that is WKWebView: it is what Tauri ships, and the only path through the Edit
   menu's `copy:` and the real `NSPasteboard`. Chromium is the cross-check, and
   its exact-span assertions are the sharper ones. Running them in the other
   order doubles the work.
4. **Settle scope questions by reading the code.** Measuring is for claims that
   ship. On the measured task a `user-select` on the composer textarea cost two
   harness rebuilds and four runs to prove it changed nothing — one `grep`
   would have said the same.
5. **Chase a second hypothesis only after the first fails.** When `grep` has
   already named the cause, the sweep after it is discovery that kept going.

## What is here

| File | What it is |
| --- | --- |
| `drive.mjs` | The Chromium driver: launch, clipboard grants, fixture load, `probe`, `reveal`, `charRect`, `dragCopy`. Import it; don't fork it. |
| `probe.mjs` | The call that comes first. Prints per selector: count, text, rect, on-screen, computed `user-select`, whether it has a text node to range over. |
| `select.mjs` | Selection, Copy and paste over the Captain's reading surfaces, with a pass/fail exit. `SURFACE=home` for Project Home. |
| `captain-panel.mjs` | The Captain panel's inner edge, its markdown and its work strip, with a pass/fail exit and PNGs in `$OUT`. |
| `captain-artifact-chip.mjs` | What a click on a Captain artifact chip does: `openArtifact` beside the chat at the chip's version, never `artifactFile('open')`. The spy sits on the bridge the chip's own React fiber holds, because nothing puts that object on `window`. |
| `wk.swift` | The WKWebView driver: synthesized drag, the web view's own `copy:`, the real `NSPasteboard`, and PNGs of the highlight. |
| `before-after.sh` | Runs any of the above against a baseline and against your tree, in one command. |
| `fixtures.md` | Which `?` flags produce which surfaces. |

## Running them

```sh
# The same key before-after.sh uses, so both write to one directory.
out=/tmp/ttyl-verify-$(printf %s "$(git rev-parse --show-toplevel)" | cksum | cut -d' ' -f1)

scripts/demo.sh &                                   # the demo on :5199
node scripts/verify/probe.mjs '.router-lines .router-text'
node scripts/verify/select.mjs                      # exits non-zero on a failure
SURFACE=home node scripts/verify/select.mjs
OUT=$out node scripts/verify/captain-panel.mjs      # PNGs and captain-panel.json in $out

mkdir -p "$out"
swiftc -O scripts/verify/wk.swift -o "$out/wk"      # ~100 s, once
OUT=$out "$out/wk"
```

Keep `OUT` off a fixed path. Every mate on this Mac is the same Unix user, so a
shared `/tmp/ttyl-verify` means another mate's run removes your baseline
worktree and overwrites your results mid-run. `before-after.sh` defaults to a
directory keyed on the worktree and exports `OUT` to whatever it runs, so a
driver writes where that run reads; it prints the path at the start.

Before and after, in one command and without touching your tree:

```sh
BASE=origin/main scripts/verify/before-after.sh node scripts/verify/select.mjs
BASE=origin/main scripts/verify/before-after.sh "$out/wk"
```

`before-after.sh` puts the baseline in a throwaway git worktree with its own
port and its own `node_modules/.vite`, and leaves it there between runs. It
never checks a baseline out over your files: a `git checkout <ref> -- <files>`
in place loses uncommitted work and races any other mate in the same repo. It
picks ports nobody is listening on, because another mate's dev server on the
port you wanted means `--strictPort` kills yours and a plain "is it answering?"
check then runs your whole verification against their app. That happened on the
first run of this harness.

To replay a merged fix, build a baseline that differs from your tree by only
that fix, so the comparison says what you think it does:

```sh
git worktree add --detach /tmp/mk HEAD
git diff <merge>^1 <merge> -- app/src/styles.css > /tmp/fix.patch
git -C /tmp/mk apply -R /tmp/fix.patch && git -C /tmp/mk commit -qam baseline
git branch -f verify-base <sha> && git worktree remove --force /tmp/mk
```

## Requirements and limits

- A Chromium build: Brave, Chrome or Chromium, or `BROWSER_BIN`. Plus
  `puppeteer-core` (`bun add -g puppeteer-core`, or `PUPPETEER_CORE`).
- `wk.swift` needs a logged-in macOS GUI session: it activates the app and
  makes the web view first responder, which is what the Edit menu's Copy needs.
  `NSApp.sendAction` silently does nothing while the app is inactive.
- The `commands: ['Copy']` press also types a literal `c` into whatever field
  has focus. Clear the field before reading it; that stray character is the
  harness, not a product bug. A bare Mod+C chord never reaches the clipboard
  headless, which is why the press carries the command.
- `wk.swift`'s short single-paragraph drag lands near, not exactly on, the
  characters it measured; its cross-paragraph drag is exact. Assert exact spans
  in Chromium and use WKWebView for "the real pasteboard received it".
- Only macOS is covered. The Windows and Linux shells use WebView2 and
  WebKitGTK, and nothing here drives either.
