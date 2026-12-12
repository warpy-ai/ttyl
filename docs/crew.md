# Crew map

One map per workspace names the stages of the pipeline, the role that works
each stage, and where work goes next. The default map is today's pm, eng,
review flow. A coding-team workspace sends it to its mates even before anyone writes a map; the flow it describes is the one they already follow.

Design background (feed, router chat, sessions) lives in the Crew design doc
linked from #552 and #553. This file describes what has shipped.

## Where it lives

`<ttyld data dir>/crew/<workspace>.yml`. Edit it as a file; Crew 1 has no
editor in the app. A coding-team workspace sends the map to each mate in its
context, with the stages the mate's role serves.

If the file is missing, the default map applies. If it is unreadable or
invalid, the default map applies too, and the error is logged and kept with
the loaded map for the `crew` tool and the mate's context to show (there is no app UI in Crew 1). A broken map never blocks a run.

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
