---
name: relay
description: Run a change through the ttyl team pipeline, the stages of the crew map (by default pm spec to eng build to review to request_merge), with clean handoffs and no lost context. Use for /huddle:relay, "send this through the team", or handing work between pm, eng and review mates.
---

# Relay

Each leg has one owner. A handoff transfers ownership in writing. The person merges.

## Legs

The legs are the stages of the crew map. Call `crew` to read them: each stage has a role, and its `to` edges say where work goes next (the first edge whose `when` holds wins). A map with a fourth stage (qa, design) just adds a leg. The table is the default map, used when there is no `crew` tool or no map.

| Leg | Owner | Ends with |
| --- | --- | --- |
| Spec | pm | an artifact with goal, acceptance criteria, out of scope, open questions answered |
| Build | eng | a ready PR from its own worktree, checks quoted |
| Review | review | approve and `request_merge`, or change requests handed back to eng |
| Merge | the person | merged via the merge card |

Skip a leg only when it adds nothing (a one-line fix needs no spec). Say which leg you skipped and why.

## Handing a leg on

Call `handoff` with:

- `to`: the next stage, by its name from the map's edge (`implement`, `review`). The stage queue picks the mate, gives rework priority and runs the edge's guards. Hand to a mate by name or number only when its memory or worktree matters (it skips the queue and rework priority; the guards still run), or when there is no crew map.
- `task`: one line, for example `Build <spec artifact>` or `Review <PR URL>`.
- `context`: first line `Read <absolute path to huddle-mode>/worker.md before anything else.`, second line `Chain: <you>` (each relay leg starts a fresh chain), then what changed, the risk, the checks run and their result, and where the evidence lives.

Then reply to the person in one line with the link, and stop. Your leg is over.

## Rules

- Eng builds in its own worktree on `ttyl/<slug>` from `origin/main`. Fixes after review go on the same branch and PR. Never a second PR for the same task.
- Review judges the diff against the spec, runs **checks** itself, and uses **panel** or **blast-radius** for risky diffs. Review comments go on the PR, then a `handoff` to the `implement` stage names each one (a stage handoff, so it counts as rework).
- Two rounds between the same two mates (the same bounce along one map edge) without agreement on one point: stop and ask the person with both positions in two lines.
- A leg may fan out internally (**fanout**). The leg owner still hands on one result.
- Spec ambiguity goes back to pm, not to the person, unless pm can't settle it.
- Only the reviewing mate calls `request_merge`, and only on a green PR whose checks it ran. On a team with no review mate, the mate that owns the PR runs **panel** in review mode first and then calls it.
- The relay legs are a pipeline, not nested delegation. Each leg starts a fresh `Chain:` line with only the sender, because the previous owner's part is over. That is what lets review hand change requests back to eng.
