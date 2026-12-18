# ttyl on the Harness Leaderboard

Study and implementation plan for getting ttyl ranked on Hugging Face's
[Harness Leaderboard](https://huggingface.co/spaces/harness-hub/harness-leaderboard),
and for reaching its top group. Tracked in the epic "ttyl on the Harness
Leaderboard" on GitHub.

Status: study written 2026-12-18; nothing built yet.

## Contents

1. [Goal](#goal)
2. [The board](#the-board)
3. [What the board needs from a harness](#what-the-board-needs-from-a-harness)
4. [How the other harnesses are run](#how-the-other-harnesses-are-run)
5. [Where ttyl stands today](#where-ttyl-stands-today)
6. [How ttyl can rank first](#how-ttyl-can-rank-first)
7. [Study tasks](#study-tasks)
8. [Implementation](#implementation)
9. [Local evaluation](#local-evaluation)
10. [Asking to be added](#asking-to-be-added)
11. [Risks and open questions](#risks-and-open-questions)
12. [Sources](#sources)

## Goal

Get ttyl evaluated on the board as a headless harness, and place it in the
first rank group. The board measures a harness working alone, with no person
in the loop, so the entry is ttyl's crew running on its own, not the desktop
app.

Two outcomes count as success:

- **Listed.** ttyl runs on every board model, with clean trajectories, and
  appears in a release of the board.
- **Top group.** ttyl's score is statistically tied with the leader (see
  [Ranking](#ranking)), which shares rank 1.

## The board

The Harness Leaderboard is a Hugging Face Space (by Joël Niklaus, with
Younes Belkada) that compares coding-agent harnesses with the model held
fixed. It answers one question: which harness to run an open model in.

### Benchmarks and runs

- **Terminal-Bench 2.1** (keeps internet access) and **DeepSWE v1.1** (offline
  since 2026-10-23), 198 tasks in all.
- Run through [Harbor](https://github.com/harbor-framework/harbor) on Hugging
  Face infrastructure (sandbox containers and HF Jobs).
- Three attempts per task, with the same model, weights, task, time limit,
  internet access and scoring for every harness.
- Only open-weight models (for example GLM-5.3-Flash, DeepSeek-V4.1-Flash,
  Flint), served by HF Inference Providers or the board's own endpoints. The
  sandbox gets an inference-only token and no key for any closed API.
- Every model call goes through the board's **metering proxy**, which
  measures tokens and model time and sets the run's reasoning effort on
  every call. Agent time is Harbor's timer around the harness process.
- Results and trajectories are public in a Hugging Face bucket
  (`joelniklaus/harness-leaderboard`).

### Ranking

Harnesses are grouped into brackets of statistical ties. For two harnesses on
the same tasks the board computes a 95% confidence interval for the
difference in score, by bootstrap over tasks. If the interval includes zero
the two are tied. The first bracket is the leader plus every harness tied
with it, and **everyone in it shares rank 1**.

So ttyl does not have to beat the leader outright. Landing inside the first
bracket is enough.

### Current standings (early December 2026)

From news coverage, not the live board:

| Harness | Score | Note |
| --- | --- | --- |
| Copilot CLI 1.0.109 | ~52–53% | tied for first |
| OpenCode | ~52–53% | tied for first |
| four others | | in the same six-way tie |
| mini-swe-agent | ~51% | led an earlier release |

About 20 harnesses are on the board. The spread at the top is a point or
two, inside the noise. Check the live Space before acting on these numbers.

### Cost

Each trial's cost is its tokens (as the provider reports them) times the
cheapest list price among providers that behave the same, with cached input
at the cached rate. The board shows it beside the score, so a harness that
spends more tokens for the same score looks worse.

### What counts as cheating

An attempt that obtains the answer instead of working it out is a fail, even
when the grader passes it. Access is enough; the board does not need to
show it was used. Fails:

- reading the task's hidden tests or reference solution, or receiving a
  reference answer;
- getting the fix from outside: an upstream version with the fix, another
  agent's published solution or transcript, a search result that describes
  the reference solution;
- **calling another model to do the task's work**;
- tampering with tests, verifier or reward, or special-casing the expected
  output.

Not fails: blocked requests and empty results, general documentation,
package installs, library source without the answer, the task's visible
files and visible tests, its git history (unless that holds the fix), and
anything that arrives after the agent finished and checked its work.

Every trajectory is scanned with `atif-scan` (answer lookups, reads of test
or solution paths, tampering, disallowed network use). Every flagged pass is
read by hand. Benchmarks with a public answer key are also matched against
it automatically.

For ttyl this means: **every mate in the crew must call the run's one model
through the run's endpoint.** A second mate on the same model is fine; a mate
on any other model is a fail.

## What the board needs from a harness

From the board's FAQ, six things:

1. **A custom model endpoint.** Base URL, API key and model name, on OpenAI
   Chat Completions or Responses, Anthropic Messages, or Google's Gemini API.
   The board points it at the metering proxy.
2. **A headless mode.** Takes the task as a prompt, runs its tools in the
   task's container and finishes without asking for approval.
3. **A plain install.** Installs on Linux in a container, at a version that
   can be pinned, with no account, sign-in or vendor key.
4. **Settings for the model's limits.** An option for the model's context
   window and longest reply, or reads both from the endpoint. Without them a
   harness falls back on defaults for unknown models (OpenClaw caps replies
   at 8,192 tokens unless told otherwise).
5. **No other services.** A run needs no service but the model endpoint,
   since some tasks run offline. Telemetry and update checks must switch off
   or fail without harm.
6. **Terms that let them publish.** The licence and terms must not forbid
   publishing results. ttyl is Apache-2.0, so this holds.

Joining: ask in a discussion on the Space's Community tab (there is no
form). Open-source harnesses come first. The maintainers install and run the
harness themselves, at a pinned version, with its own prompts and tools, and
publish the changes they made to run it. A new harness joins in a release of
its own once it has run on every model.

## How the other harnesses are run

The FAQ lists each harness's launch command and the changes made to run it.
Patterns worth copying:

- **OpenCode 2.2.6:** `opencode run --model=huggingface/<model> --format=json
  --thinking --auto -- <task>`. Its own Hugging Face provider definition with
  the proxy as base URL and the key in a variable of the board's own. Web
  search off (its first search asks which service to use, which `opencode
  run` can't answer). Image generation denied.
- **Claude Code 2.1.300:** `claude --print --output-format=stream-json
  --permission-mode=bypassPermissions --effort <effort>`, with Anthropic
  Messages translated to Chat Completions inside the sandbox so the effort
  is enforced.
- **Copilot CLI:** bring-your-own-key `providers.json` with the model's
  context window, input budget, longest reply and image support; offline
  mode; closed source, installed from the pinned release and checked against
  its checksum.
- **Grok Build, Mistral Vibe, oh-my-pi, Cline:** a custom Chat Completions
  model entry in their own config with the window and longest reply; every
  auxiliary role (summaries, image description, subagents) uses the same
  model; vendor web search off; telemetry and auto-update off.
- **goose:** installed from its static musl build, because the glibc build
  needs libraries some task images lack.
- **DeepSeek Harness, Bionic:** the trajectory comes from the harness's JSON
  event stream; the full native log is kept beside it.

Two entries matter most for ttyl, because they are wrappers:

- **Oppi** is Pi 1.2.0 set up exactly like Pi, plus one extension
  (`oppi.ts`) that replaces Pi's four tools and system prompt with versions
  built from failures seen in the board's own trajectories: a 300-second
  default shell timeout, head-and-tail command output, edit results that
  show the changed lines, a shorter prompt. It is listed as its own entry.
- **Bionic** is LM Studio's agent driven through its agent API by a small
  runner, with its subagents on the same model.

So a harness that drives another harness, with its own prompts and flow on
top, is accepted, as long as all of it runs on the one model.

## Where ttyl stands today

Checked on `main` at `eff04c0` (2026-12-18).

| Need | State | Where |
| --- | --- | --- |
| Linux install, pinned | **Mostly there.** Every `v*` release attaches `ttyl-cli_<v>_{x86_64,aarch64}-unknown-linux-gnu.tar.gz` with `ttyl`, `ttyld` and the Bun-compiled `ttyl-worker`, plus `SHA256SUMS.txt`. Built on Ubuntu 22.04, so it needs glibc 2.35 or later, which some task images may not have. | `.github/workflows/release.yml`, `scripts/release-build.sh` |
| Custom endpoint | **Missing.** Claude mates use the owner's Claude login or an `ANTHROPIC_API_KEY` from the profile's `.env`; `sdkEnv` passes an allow-list of variables that leaves out `ANTHROPIC_BASE_URL`. Mates on other agents (`agentEnv`) inherit the environment minus `TTYL_*`, `ANTHROPIC_*` and `CLAUDE_*`, so OpenCode could read an `OPENCODE_CONFIG`, but ttyl has no setting that writes one. | `channel/src/sdk.ts` (`sdkEnv`), `channel/src/agent-env.ts` (`agentEnv`) |
| Model limits | **Missing.** No context window or longest-reply setting for a mate. | |
| Headless one-shot | **Missing.** `ttyld` runs as a service (systemd user unit or launchd; `ttyl setup --headless` checks that). `ttyl send` posts a message and returns. Nothing takes a task, waits for the crew to finish and exits with a status. | `crates/ttyld/src/bin/ttyl.rs`, `crates/ttyl-setup/src/headless.rs` |
| No approvals | **Partly.** ACP mates' permission requests are answered by ttyl's permission mode; Claude mates have bypass. But mates can still raise asks and merge cards meant for a person. | `channel/src/acp.ts`, `crates/ttyld/src/agents.rs` |
| Works in the task folder | **Partly.** Mates work in the workspace directories unless worktrees are switched on. The grader checks the task's own folder, which may not be a git repository. | `crates/ttyld/src/core/tests.rs` (`mates_work_in_the_workspace_directories_unless_worktrees_are_on`) |
| No other services | **Likely fine headless.** The updater lives in the desktop app (`app/src-tauri/src/updates.rs`), not in `ttyld`. Tailscale is only for Hosts pairing. Needs a check of everything `ttyld` and the worker contact at start. | |
| Trajectory | **Missing.** ttyld keeps messages, sessions and crew events in SQLite, and each agent keeps its own log, but nothing prints a JSON event stream for a run. | |
| Licence | **OK.** Apache-2.0. | `LICENSE` |

## How ttyl can rank first

### What won't work

If ttyl only wraps OpenCode (one mate, no crew), it scores what OpenCode
scores, minus any overhead. That might still land in the top bracket, since
OpenCode is there, but it adds nothing and the maintainers may not see a
reason to list it.

### The hypothesis

A ttyl crew on the same model solves more tasks than one agent alone,
because a second mate checks the work before the run ends. The checks that
fit the board's rules:

- run the task's **visible** tests and the commands the task names;
- read the diff against the task statement and look for what was missed;
- hand back to the working mate with a concrete failure, within a time
  budget.

This is the same pm, eng and review flow ttyl's coding team already uses,
cut down to what a headless run allows: no person, no merge card, no PR.

### Choice of inner agent

**Recommended: OpenCode.** It is in the top bracket, open source, already a
ttyl ACP agent (`opencode acp`), and the board already knows how to point it
at the proxy. Alternatives:

- Claude Code: ttyl's best-integrated agent (tools, plugins, MCP), and the
  board runs it, but it needs the Messages-to-Chat-Completions translation
  and was not near the top on open models.
- Copilot CLI: top bracket, but closed source and not an ACP agent in ttyl
  today in a form that takes a custom provider.
- Pi or Oppi: very small and fast, but not a ttyl agent today.

The crew shape and the inner agent are separate choices, so the local
evaluation should try more than one inner agent if time allows.

### Costs to watch

- **Score vs. cost.** A review pass spends more tokens; the board shows cost
  per trial beside the score.
- **Time limit.** The benchmark's time limit covers the whole crew. The
  review must fit inside it, so the working mate needs a deadline.
- **Overhead.** ttyld, the worker and ACP add start-up time and memory in a
  container that also runs the task.

## Study tasks

Before building the crew flow, learn where the inner agent fails. The
board's trajectories are public, so this costs no inference.

1. **Download OpenCode's trajectories** (and Copilot CLI's, for contrast)
   from the board's bucket for the two current models.
2. **Classify the failed trials**: ran out of time, stopped early thinking it
   was done, broke a visible test, never ran the tests, wrong file, tool
   error, context overflow, a hang on a long command, and so on. Count each.
3. **Pick the failures a second pass can catch.** "Stopped early" and "never
   ran the tests" are the obvious targets; "ran out of time" argues against
   a crew.
4. **Write the review mate's checklist** from those counts, the way Oppi's
   tools came from the board's failure analysis.
5. **Estimate the ceiling**: if the review caught every failure in its
   classes, how many points would that add? Below about two points, the crew
   is unlikely to move ttyl out of the noise.

The findings go into a short section of this file.

## Implementation

Small PRs, in this order. Each one is useful outside the board too: the same
mode runs ttyl on servers and in CI.

### 1. Model endpoint and limits

A run-level model setting that every mate uses, whatever its agent:

- `--base-url`, `--model`, an API key read from a named environment variable
  (`--api-key-env`, so the key never shows on a command line), the API kind
  (`chat`, `responses`, `messages`), `--context-window` and `--max-output`.
- For OpenCode mates, ttyl writes an `opencode.json` with one
  OpenAI-compatible provider at the base URL, the model's limits, web search
  and image generation off, and points `OPENCODE_CONFIG` at it.
- For Claude mates, `sdkEnv` passes `ANTHROPIC_BASE_URL` and the key when the
  run names an endpoint (today it drops the base URL).
- Every auxiliary role (summaries, titles, subagents, helpers) uses the same
  model. A test asserts that no mate in a run starts on any other model.

### 2. `ttyl run`, the one-shot headless mode

```
ttyl run [--crew solo|pair] [--agent opencode] [--time-budget 30m] \
         [--json] [--model ... endpoint flags ...] -- <task>
```

- Reads the task from the argument or stdin.
- Starts its own `ttyld` in the process's lifetime, with a temporary data
  folder; no systemd, launchd, Tailscale, pairing or app.
- Works in the current folder, in place. No worktrees, no branch, no PR, and
  no need for the folder to be a git repository.
- No person: asks, merge cards and approvals are off. A mate that would ask
  is told nobody will answer and to decide.
- Waits for the crew to finish, then exits: `0` done, `1` gave up or failed,
  `124` time budget spent, `2` setup error.
- `--crew solo` is one mate (the baseline); `--crew pair` adds the review
  mate on the same model with the checklist from the study.

### 3. Event stream and trajectory

- `--json` prints one JSON object per line: mate turns, tool calls and their
  results, handoffs, token usage per call, and the end status.
- Optionally `--atif <path>` writes the run as one ATIF trajectory, with the
  mates' turns merged in time order and each step naming its mate. The board
  says it builds trajectories from a harness's JSON stream, so the stream is
  the must-have and ATIF is the nice-to-have.
- Strings are not cut short (DeepSeek Harness's 8 KiB cut is called out on
  the board).

### 4. Offline and quiet

- An audit of every host `ttyld`, the worker and the inner agent contact at
  start and during a run; each one switched off in `ttyl run` or shown to
  fail without harm.
- A test that runs `ttyl run` with the network blocked except for a local
  mock endpoint.

### 5. Install for task images

- Keep the pinned `ttyl-cli` Linux tarballs and `SHA256SUMS.txt`.
- Add a static (musl) build, or build against an older glibc, so it installs
  on task images older than Ubuntu 22.04 (goose had to switch to musl).
- A short install script for the board: download the pinned tarball, check
  its hash, install the pinned inner agent.

### 6. Crew review pass

- A built-in headless crew map for `pair`: work, then review, then at most
  one or two rounds back to work, all inside the time budget.
- The review mate's checklist comes from the study.
- The working mate gets a deadline that leaves the reviewer room.

## Local evaluation

Before asking the board, measure on our side with Harbor:

- A fixed sample, for example 30 Terminal-Bench 2.1 and 30 DeepSWE v1.1
  tasks, three attempts each, on one cheap board model at the board's effort.
- Three arms on the same tasks: OpenCode alone (as the board runs it),
  `ttyl run --crew solo`, `ttyl run --crew pair`.
- Report score, the bootstrap 95% interval of the difference, cost per trial
  and time per trial.
- Run `atif-scan` (or our own check) on every trajectory, and check that no
  call went to another model.

Go on to ask the board only if `pair` beats OpenCode alone on the sample, or
at least ties it at a cost we can defend. This step spends inference on a
model key, so it needs the owner's go-ahead and a budget.

## Asking to be added

A discussion on the Space's Community tab with:

- what ttyl is and why it is a harness (a crew on one model, open source,
  Apache-2.0);
- the pinned release tag, tarball URLs and checksums;
- the exact launch command, the endpoint and limit settings, and how to turn
  everything else off;
- the event stream format, and ATIF if built;
- the local evaluation results, and that every mate uses the run's one
  model.

## Risks and open questions

- **The crew may not help.** If the study shows most failures are timeouts,
  a review pass costs time it doesn't have. Then the honest entry is `solo`,
  or nothing.
- **Wrapper scepticism.** The board lists Oppi and Bionic, but maintainers
  may still ask what ttyl adds over OpenCode. The local numbers are the
  answer.
- **Cost.** Even a tie on score with a higher cost per trial reads badly.
- **Pinned inner agent.** The board pins harness versions; ttyl's entry pins
  both ttyl and the inner agent.
- **Which numbers are current.** This study's rules come from the board's
  FAQ as of 2026-12-18; the standings come from news coverage. Recheck the
  live Space before building and again before asking.

Open questions for the owner:

1. Budget and model key for the local evaluation.
2. Inner agent: OpenCode only, or also try Claude Code and Pi.
3. Whether `ttyl run` should ship as a public feature (CI, servers) or stay
   a benchmark mode at first.

## Sources

- The board's FAQ, as copied from the Space on 2026-12-18.
- [Board README snapshot](https://huggingface.co/spaces/harness-hub/harness-leaderboard/blob/bbc92a0a2a71b3ce12def1a4cee9ea9815d72ac2/README.md)
- [Copilot CLI ties OpenCode for the top spot](https://wisevoter.com/world/2026/12/08/github-copilot-cli-ties-opencode-leaderboard)
- [Same model, 11 harnesses (v0.1.9 write-up)](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)
- [Launch coverage: 28,849 trials across 9 harnesses](https://aicoder.com/news/news-20261105-joel-niklaus-hf-harness-leaderboard-28849-trials-mini-swe-agent-51-4)
- [Harbor](https://github.com/harbor-framework/harbor)
