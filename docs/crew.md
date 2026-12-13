# Crew map

One map per workspace names the stages of the pipeline, the role that works
each stage, and where work goes next. The default map is today's pm, eng,
review flow. A coding-team workspace sends it to its mates even before anyone writes a map; the flow it describes is the one they already follow.

Design background (feed, router chat, sessions) lives in the Crew design doc
linked from #552 and #553. This file describes what has shipped.

## Switching it on

Crew is off in every workspace until the owner turns it on: `crew` in
`PUT /v1/workspaces/{n}` (`{"crew": true}`), readable as `crew` on the
workspace. Off, a coding team's mates get the fixed pm, eng and review text
they always had, whatever map file exists, and the `crew` tool answers that
there is no crew. On, the workspace's map drives that context and the tool.
The flag is read each time a context is built, so it applies to new sessions
and to a running mate's next context without restarting ttyld. Later Crew
features (stage queues, leases, the owner feed) check the same flag so each
ships dark. A workspace without a coding team has no crew, flag or not.

## Baseline

`ttyl crew baseline [--workspace N] [--days D] [--json]` prints how the
team flow went before the flag was switched on, and with it on, side by
side with the change. ttyld stores when the flag went on and off. Before
the first switch-on, the last `D` days (30 by default) are the baseline.

Everything comes from data ttyld already keeps:

- handoffs and runs, and handoffs per run (`handoffs`);
- handoff to the receiver's first reply, median and p90, and handoffs never
  answered (`messages`);
- how long a handoff waited before it reached the receiver's session, median
  and p90: the work waiting while the mate was busy, asleep or stopped
  (`messages.delivered_at`);
- per day: session errors, stall restarts, restarts and stall nudges
  (`audit_log`; nudges are only logged from #603 on);
- runs that reached a merge card, cards merged, and the time from a run's
  first handoff to its card and to its merge (`merges`).

"Idle with work waiting" is the delivery wait above: ttyld keeps no history
of a mate's derived status, so a mate's idle time is not measured directly.

## Looking inside

`ttyl crew debug [--workspace N] [--tail K] [--json]` (owner's shell, also
`GET /v1/crew/debug`) prints each stage with its mates (busy or idle, and the
run), the queues in the order they drain (rework, then needs, then new, then
age, with the mate a bounced run waits for), the latest claims and the last
`K` events of the log (20 by default). Leases, epochs and blocked tasks join
it when claims carry them (#561).

Inside a mate, `ttyl crew` with no subcommand does what the `crew` tool does
(the map and who works each stage), for when the MCP server is down. The
other `crew` subcommands are the owner's and stay blocked in a mate.

## Where it lives

`<ttyld data dir>/crew/<workspace>.yml`. Edit it as a file, or in the app:
the Crew tab's Map view shows the map as written and edits it as a form or
as the raw file. Each draft is checked as it changes, and an invalid one is
not saved; Reset to default deletes the file. The app uses
`GET`/`PUT`/`DELETE /v1/workspaces/{n}/crew/map` and
`POST /v1/workspaces/{n}/crew/map/check` (check without saving). A save or
reset reaches the workspace's live mates in their context right away. A
form save rewrites the file without its comments. A coding-team workspace sends the map to each mate in its
context, with the stages the mate's role serves.

If the file is missing, the default map applies. If it is unreadable or
invalid, the default map applies too, and the error is logged and kept with
the loaded map for the `crew` tool, the mate's context and the Map view to
show. A broken map never blocks a run.

## Syntax

```yaml
stages:
  triage:
    role: pm
    in: an issue, a message or a routine
    out: a spec, or an answer
    to:
      - stage: implement
        when: the spec is ready
        guard: the spec names the files
      - stage: end
        when: the answer is the whole deliverable
  implement:
    role: eng
    split:
      subagent: quick read-only lookups
      helper: long work the owner may watch
      mate: work that needs another mate's memory
    to:
      - stage: review
        when: PR open and tests pass
```

- `stages`: ordered; the first stage is where new work enters.
- `role`: required. Must be a built-in role or the name or profile of a mate
  in the workspace.
- `in`, `out`: prose, optional.
- `to`: ordered edges. **The first edge whose `when` holds wins.** `stage:`
  is another stage or `end`. `when` and `guard` are optional prose;
  `guard` is an extra condition on the edge.
- `split`: when to use a `subagent`, a `helper` or another `mate`.
- `gates`: reserved. It parses, but Crew 1 does not enforce it; ttyld logs
  "gates not enforced in Crew 1" so nobody thinks it protects them.

Only this subset of YAML is read: maps, `- key: value` lists and plain text,
two-space indentation, `#` comment lines, no tabs.

## Validation

A map is rejected, with the line number where there is one, for: no stages,
a duplicate stage, a stage named `end`, a missing `role` or `to`, an unknown
role, an edge to an unknown stage, a stage unreachable from the first, or a
stage that can never reach `end`.

## Limits are not guards

The handoff limits (12 handoffs a run, 30 an hour per mate, merges only by
card) are separate from the map and still apply. In code they are "limits";
`guard:` only means a condition on a map edge.

## The `crew` tool

Read-only, and available to every mate; in a workspace without a coding team it answers that there is no crew map. Otherwise it returns the map and, per stage, its mates with busy or idle and
the run they are on.
