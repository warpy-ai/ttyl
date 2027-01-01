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

## The scripted story

`scripts/demo.sh` opens `?crew&team&story`. The page starts at rest: six idle mates, an empty router, an empty crew board, no merge cards. Reload the page to reset it; saying a new goal also starts over. Source: `app/src/lib/demo-story.ts`.

Before you hit record: open the Captain's side panel (the button in its header, or ⌥⌘B) and press C for Crew, and pick **Last 30 min** in Lanes so the bars use the width.

| Beat | You do | What happens |
| --- | --- | --- |
| 0s | Type a goal in the router, for example `Rate limit /share to stop abuse, document it, and add tests` | The router splits it into three lanes: LIN-81 limiter, LIN-82 docs, LIN-83 tests. Crew Graph shows `implement` queued, then busy. |
| ~2-5s | Switch the side panel between Graph and Lanes | Three mates (`eng`, `eng-2`, `eng-3`) claim a lane each and run in parallel. |
| ~14s | Click `Per user` (or `Per IP`) on the ask | LIN-81 asks which key to limit by and waits for you, as a blocked lane. The other two lanes keep going. |
| ~19s, ~25s | | LIN-82 (docs) and LIN-83 (tests) finish. |
| after your answer, +3 to +12s | | LIN-81 opens PR #58, CI goes running then passing, review reads the diff and scores it 0.86 (passing 0.70). |
| ~+12s | Click `Merge` on the card | `acme/web#58` merges; the router says it is live; the Stream tab has the `merged` event. |

The story waits for your answer however long you take, so a 60-90 s cut is: goal (0-8 s), Graph then Lanes while the lanes run (8-25 s), answer (25-30 s), PR, CI and score (30-45 s), merge (45-55 s).

Everything in it is invented: repo `acme/web`, PR #58, the run ids `r_81` to `r_83`. The video and GIF are recorded by the owner.
