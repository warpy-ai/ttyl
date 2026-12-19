# Recording the demo

How to get a clean, repeatable ttyl for the launch video and the README/hero GIF (#928).

## Start it

```sh
cd app && bun install     # once
../scripts/demo.sh        # serves http://localhost:5199/?crew&team
```

This is the browser demo daemon (`app/src/lib/demo.ts`): every workspace, mate, path and sign-in in it is invented (`/Users/you/...`, user `sam`, repos `shop`, `billing-api`, `site`). Nothing is read from your Mac, so no personal name or path can show. It needs no ttyld, no agents and no sign-in, so it works on a fresh clone.

## Fix the frame

- Window 1440x900 (headless: `setViewport` 1440x900), 1x zoom.
- Dark: set `scheme:'dark'` in localStorage `ttyl.demo.appearance` and `ttyl.appearance`, then reload. `scripts/demo.sh` prints the one-liner.
- `?crew&team` opens the router panel (⌘0) with a run in flight, a proposal and a bounce.

## Check before recording

Open the router panel, the feed and the Crew view and look for anything real: none should show a name, path or workspace that is yours. The fixtures were swept for this in #928 (`lucas` became `sam`).

## What is not seeded yet

The scripted story (one goal → crew map lights up → three parallel lanes → an ask → a scored PR) has no fixture: the demo daemon has no `crew/map`, `crew/debug` or `crew/events` data, and the router chat is static. Until that lands, record the story against a real sandbox (`cd app && bun run tauri:sandbox`, its own temp profile) or add the fixtures first.
