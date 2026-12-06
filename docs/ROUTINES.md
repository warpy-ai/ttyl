# Routines scoped to a workspace

Status: design only, 2026-12-05. Nothing here is built. This file records the target design so the build can start from it.

A routine sends a fixed prompt to a named mate on a schedule or on GitHub events. Today that mate is found by name in any workspace. This design makes every routine belong to one workspace and run in one mate inside it.

## The problem today

- `routines.workspace` is optional. Only the coding team's triage routine sets it. The Settings form never sends it, and `PatchRoutine` cannot change it.
- When a routine fires, `by_name(name, None)` picks the lowest-numbered open mate with that name in any workspace. Names are unique only inside a workspace, so `@reviewer` in two projects is ambiguous.
- When no mate has the name, `create` falls back to workspace 1, whatever project the routine was meant for.
- The routine's profile is ignored when the mate already exists, yet the 30-runs-a-day cap still counts against it.
- An unscoped routine follows a rename only if no other open mate keeps the old name.
- Deleting a workspace removes only its pinned routines. Unscoped ones survive and bring their mate back in workspace 1.
- Routines live only in Settings → Routines. Nothing on a mate or a workspace shows them.

## Data shape

```
Routine {
  id
  workspace: u32          // required
  mate: MateName          // unique within `workspace`
  profile: String         // used only when the routine has to start the mate
  schedule: Cron | Github
  prompt: String          // at most 4000 characters
  enabled: bool
  next_run_at, last_run_at, last_result
}
```

`CreateRoutine.workspace` becomes `u32`, not `Option<u32>`. `RoutineView.workspace` is always set. `PatchRoutine` gains `workspace`, so a routine can move between workspaces.

## Firing

1. ttyld finds the open mate with the routine's name in the routine's workspace, `by_name(name, Some(ws))`. It never looks in another workspace.
2. If there is none, ttyld starts one in that workspace with the routine's profile.
3. The prompt goes to the mate as `kind="routine"`. It waits behind a running turn and wakes a sleeping mate. A GitHub trigger appends what happened after the prompt.
4. Unchanged: 30 sent runs per profile per day, runs missed by more than 2 hours are skipped, and every run writes a `routine_runs` row and `last_result`.

## Lifecycle

| Event | What happens to the routine |
| --- | --- |
| Mate renamed | Its routines in the same workspace follow the new name, always |
| Mate archived | The routine stays; the next run starts a fresh mate with that name |
| Workspace deleted | Its routines are deleted with it |
| Routine created for an open mate | The profile comes from that mate; the form hides the profile picker |

## API

| Method | Path | Change |
| --- | --- | --- |
| GET | `/v1/routines?workspace=n` | Optional filter; without it, every routine |
| POST | `/v1/routines` | `workspace` is required; 400 without it |
| PATCH | `/v1/routines/{id}` | Accepts `workspace` |

Routines stay Mac-only. The phone allowlist does not change.

## Migration

Each routine with no workspace moves to the workspace of the lowest-numbered open mate with its name, or to workspace 1 when none is open. The table is then rebuilt with `workspace INTEGER NOT NULL`. The migration is idempotent: a table that is already `NOT NULL` is left alone.

## Interface

- **Workspace settings → Routines.** The main home for routines. The form fills in the workspace, and the mate field suggests that workspace's mates.
- **Mate menu → New routine….** Opens the same form with the mate and workspace fixed. Mod+K has the same row, **New routine for** the mate.
- **Workspace menu → New routine….** Opens the same form for that workspace; the mate field suggests its mates.
- **Mate marker.** A small clock on a mate with enabled routines. Hovering it shows the next run.
- **Settings → Routines.** An overview grouped by workspace. Rows can still be edited, paused and run.

## Not in scope

- Targeting a mate by id instead of by name.
- One routine reaching several mates or workspaces.
- Creating or editing routines from the phone.

## Delivery

Two pull requests, each on `main`:

1. **Backend.** Required workspace, the scoped lookup, `PatchRoutine.workspace`, the `?workspace=` filter and the migration. Tests cover two workspaces with a same-named mate, a routine whose mate was archived, and the migration of unscoped rows.
2. **Interface.** The workspace section, New routine…, the overview grouping and the mate marker.
