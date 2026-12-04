# Local telemetry (parked)

Status: **parked**, 2026-12-04. Nothing here is built yet. Lucas agreed to fix the slow panels in the ttyl workspace first (#324) and to keep this design for later.

## Why

Opening, closing and resizing panels was slow in the ttyl workspace but not in lighter workspaces. Finding the cause meant reading code and running a bench by hand. Telemetry built into the app would have shown it directly: render time per box, frames dropped during a tile glide, and which workspace each happened in.

## The rule

**Nothing leaves the Mac.** No endpoint, no upload, no third-party SDK. The data stays in the app's memory, and optionally in ttyld's own SQLite, where mates can query it like any other local state.

## What it would record

| Signal | How | Note |
|---|---|---|
| Frame times | `requestAnimationFrame` deltas while something animates (tile glide, panel drag): dropped frames, p95 frame time | WKWebView has no `longtask` PerformanceObserver, so the app measures frames itself |
| Render cost | React `<Profiler>` around each box and the window: `actualDuration` per commit, by mate and workspace | Shows which box is heavy and why |
| Box weight | Messages and characters loaded per box, open tiles per workspace | Puts frame drops in context |
| Connection | `/v1/stream` connects, drops, reconnects, gaps in sequence numbers, request latency to ttyld | |
| Errors | `window.onerror`, `unhandledrejection`, failed `bridge.api` calls | Message and stack only, no message text from conversations |

## Where it goes

- A ring buffer in the app: a fixed size, so it never grows without limit.
- A hidden overlay (for example ⌥⌘P) with live frame time, the slowest boxes and recent errors.
- Optional: a periodic summary posted to ttyld (`POST /v1/telemetry`), stored in SQLite with a short retention period (for example 7 days), and readable by mates (`GET /v1/telemetry`) for debugging.

## Open questions

- Is the overlay enough, or should summaries persist in ttyld from the start?
- Retention period, and whether there's a setting to turn it all off. (On by default is fine while it stays local.)
- Should the iPhone app report too? It goes through the same ttyld, so the same endpoint would work.
