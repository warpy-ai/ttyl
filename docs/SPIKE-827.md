# Spike #827: Claude engine inside ttyld, no Bun worker

Status: spike, off by default. Verdict: **no-go on replacing the worker now**.

## Question

Can ttyld run a Claude mate itself (stream-json plus the SDK control protocol to `claude`, ttyl tools served as an MCP HTTP server) and drop the per-mate Bun worker? What does it save, and what breaks?

## What was built

Flag: `"claude_in_ttyld": true` in the profile's `ttyl.json`. It applies only to Claude mates on a plan login. API-key profiles, Codex and ACP stay on the worker. Off by default.

- `crates/ttyld/src/direct.rs`: `DirectEngine` wraps the SDK engine. Per mate, an in-process driver speaks the same hub protocol over a loopback socket, so `Core` is untouched. It spawns `claude` with the SDK's flags and handles `can_use_tool`, hooks (memory, push guard, Agent to helper), steer, interrupt, resume, usage, and the busy beat.
- `crates/ttyld/src/direct/mcp.rs`: streamable-HTTP MCP server, per-mate bearer token, serving 39 tools. `tools.json` and `instructions.txt` are generated from `channel/src/tools.ts` by `channel/scripts/gen-direct-assets.ts`.
- `scripts/spike-827-bench.py`, `scripts/spike-827-features.py`: the harnesses below.

## Method

Throwaway ttyld on each side (main vs this branch), 3 mates on haiku, macOS `footprint`, debug builds on both sides, spare worker off unless noted. Mean of 3 runs. TTFT is wall clock for `ttyl ask --wait`, n=9, plus ttyld's `first_event` log.

## Numbers

| 3 mates | today | flagged | delta |
| --- | --- | --- | --- |
| idle | 277.7 MB, 7 procs | 177.0 MB, 4 procs | -100 MB, -3 procs |
| after 2 turns each | 304.2 MB, 8 procs | 199.5 MB, 5 procs | -105 MB |
| mid-turn (3x `sleep 30`) | 320.1 MB, 14 procs | 208.1 MB, 11 procs | -112 MB, -3 procs |
| after the long turn | 324.8 MB | 198.2 MB | -127 MB |
| idle, spare worker on (app default), 1 run | 311 MB, 8 procs | 172 MB, 4 procs | -139 MB, -4 procs |

Per mate: about 34 MB and 1 process saved. ttyld grows 1 to 2 MB. The `claude` child (about 55 MB per mate) stays.

Time to first token:

| | today | flagged |
| --- | --- | --- |
| first message, wall | 2.14 s | 2.37 s |
| second message, wall | 1.09 s | 1.19 s |
| `first_event` cold, mean (median) | 1429 (1290) ms | 1251 (1174) ms |
| `first_event` warm, mean (median) | 862 (908) ms | 967 (839) ms |

Parity within noise. Model latency dominates.

## Features

Same in both: reply with options, set_status and notify, permission card allow and deny, memory writes with no card, stop, steer, queue, handoff between mates, recall and crew tools, `$TTYL_ARTIFACTS` publish, background command wake, `kill -9` of `claude` then next message, resume after ttyld restart. A `kill -9` of ttyld makes `claude` exit within 8 s (stdin EOF), no orphan.

Degraded: background command wake works but emits 2 messages instead of 4 and no activity or background chips.

Breaks when flagged:

- Subagent chips and panels (0 vs 1).
- Owner-typed `/compact` and other slash commands (the model answers instead of running them).
- `send_file`, `artifact`, `preview` tools (return an error).
- `browser_*` and `call_*` tools (return an error).

Not exercised live, known gaps from reading the code: images are not inlined (paths only); web-search chips; the idle `compact` frame is ignored; `stop_subagent`; plugin and MCP-header refresh only at spawn; `step_output`; `WorkerExit` diagnostics (#468); `/v1/stats` pid is the `claude` pid; the busy beat always reports `working` (no CPU sampler); Windows never run (`/bin/sh` header helper). The push guard and Agent to helper hooks are unit-tested only.

## Cost to finish

Ported so far is about 2.4k lines of Rust plus 270 for MCP. The rest is live-view work: background tasks (TS 183 lines), search (190), subagents (247), the remaining activity code (705, partly ported), and the call, browser and artifact tools (about 300). Estimate 1,000 to 1,400 more Rust lines.

## Risks

- The control protocol is undocumented. The SDK (0.3.339) and `claude` (2.1.347) already differ, so ttyld would own drift that the SDK absorbs today.
- The worker stays for API-key, Codex, ACP and quick calls, so there would be two Claude code paths to keep in step.

## Go / no-go

**No-go** on making this the plan. The saving is real but modest (about a third of idle memory, 1 process per mate), with TTFT parity. The remaining port sits in live-view features, and it adds protocol ownership while the worker is kept anyway. Memory and cost caps (#825) and sleeping idle mates give more per line. The code stays as an off-by-default experiment.

## Note on the harness

My first throwaway ttyld ran without `--memory-dir` and wrote into the real `~/ttyl/memory`: 9 empty `mates/c_*` stub dirs and a regenerated `projects/1/CLAUDE.md` (same index). I checked each stub (empty index, empty `memory/`) and removed exactly those 9. Both harnesses now pass `--memory-dir`.
