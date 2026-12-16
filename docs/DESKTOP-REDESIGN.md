# Desktop redesign

The desktop redesign (panels, settings, reply area, `@call`) shipped in #387 to #401. This file keeps what is still true after the build: what changed for the user, the product calls that still bind the code, and where the build differs from the original plan. The unit-by-unit plan (W1 to C4, landing order, per-unit checks, file and line references at `dcd0052`) is in this file's git history (`git show ddcfcbf0:docs/DESKTOP-REDESIGN.md`).

## What changes for the user

- Panels come in two styles that you switch between in **Look & feel**: seamless splits and soft cards.
- Panels that are not in focus dim to 0.7, and panel text gets 20 px side padding.
- The main window is very faintly translucent. Settings stay solid.
- The inbox column, the panel view switcher, and every new action get a ⌘K row.
- Settings get icons, the ttyl logo, and a new **General** page.
- A routine always belongs to one workspace and runs in one mate of that workspace. You can create a routine from a mate or from a workspace.
- The reply area reuses the four components in `app/src/components/rare/` more fully, and gets a new task list fed by Claude, Codex, and ACP plans.
- `@call` opens a call view for the whole workspace, with a dithered voice wave on the seat that is talking.

## Calls that still bind

- **Faces.** `app/src/lib/glyphs.tsx` bans faces on glyphs (compliance rule 7). The owner approved one exception on 2026-12-06: the desktop call's seats (`views/Call.tsx`, `Face`). Nowhere else, and not on iPhone.
- **Translucency.** The main window is 98 % opaque with an off switch. The owner found 96 % too strong; do not go to 99 %.
- **General settings page.** It ships only settings that exist or change real behaviour. Menu bar toggle, restore choice, send key, auto-update and usage data have no code behind them; add each when someone asks.

## Where the build differs from the plan

Unit ids: W window and panels, S settings, R reply area, C call.

- W1: the terminal gets `--pane-x` on the left only, which costs one column instead of three. Hover still lifts unfocused panels to 0.88.
- W4: the palette row is named **Inbox column**, so typing "inbox" does not open the Inbox stack instead.
- S5: PRs #375 and #376 already made the workspace required. Old routines with no workspace move to their mate's workspace, as `docs/ROUTINES.md` says, instead of pausing. The unit only removed what was left over in the app and the CLI.
- R1: ACP steps carry only their title, so the status reads it by its words. Carrying the ACP tool kind through ttyld would make it exact.
- R2: an ACP web search is found by each agent's tool title, not by kind `search`, which also covers grep and ls. Antigravity, Gemini and Cursor report no sources, so their block reads `Searched "q"`. Codex has no "searching" phase.
- R3: the caret is restyled as the canvas's blinking bar. A draft that mounts mid-stream replays its words in about a second.
- R4: speed and intelligence live in one table keyed by mate model, since a model on `Model` alone never reaches the picker once the agent answers. The ratings are estimates for the owner to review.
- R5: Claude mates did not call `TodoWrite`. The channel now allows it and sets `CLAUDE_CODE_ENABLE_TASKS=false`. If that switch goes away, read the Task tools into the plan instead.
- C1: the phone smooths the level through `VoiceMeter`.

## Checks

See `AGENTS.md`. A PR that changes a type in `crates/ttyl-api` also builds the shell in `app/src-tauri` (`scripts/tauri.sh` sets the target dir).
