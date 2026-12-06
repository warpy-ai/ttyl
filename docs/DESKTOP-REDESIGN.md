# Desktop redesign: implementation plan

This plan turns the approved desktop design canvas into pull requests. The canvas is the "ttyl desktop: slicker panels and color" Design artifact. The work ships as four PRs, one per area. Each area PR branches from `main` and holds one commit per unit below (W1, W2, and so on), so a reviewer can read it commit by commit. No PR is stacked on another.

The plan was written against `main` at `dcd0052`. File and line references point at that commit.

## What changes for the user

- Panels come in two styles that you switch between in **Look & feel**: seamless splits and soft cards.
- Panels that are not in focus dim to 0.7, and panel text gets 20 px side padding.
- The main window is very faintly translucent. Settings stay solid.
- The inbox column, the panel view switcher, and every new action get a ⌘K row.
- Settings get icons, the ttyl logo, and a new **General** page.
- A routine always belongs to one workspace and runs in one mate of that workspace. You can create a routine from a mate or from a workspace.
- The reply area reuses the four components in `app/src/components/rare/` more fully, and gets a new task list fed by Claude, Codex, and ACP plans.
- `@call` opens a call view for the whole workspace, with a dithered voice wave on the seat that is talking.

## Decisions the owner must make first

These are product calls. No prototype can settle them.

1. **Faces on mates.** The `@call` design draws eyes and a mouth on each mate's clip. `app/src/lib/glyphs.tsx:1-3` says "No faces, no eyes, no animation of the glyph itself (compliance rule 7)", and `ios/TtylKit/Sources/TtylKit/Glyphs.swift:4-5` repeats it. PR C3 needs a written exception to that rule, or it is dropped. The plan builds `@call` without faces (C2) so this decision does not block it.
2. **`@unhinged`.** Mates roasting the user is a tone call. PR C4 waits for a yes.
3. **Translucency level.** The canvas went from 72 % to 98 % opaque during review, and the owner still found 96 % too strong. PR W3 ships 98 % with an off switch. If 98 % still reads as too much on the real window, drop W3. Do not go to 99 %.
4. **General page scope.** The canvas proposes twelve settings. Five of them have no code behind them today (menu bar toggle, restore choice, send key, auto-update, usage data). PR S2 ships only the settings that already exist or that change real behaviour. The rest wait for a request.

## Landing order and dependencies

There are four PRs, one per area. Each branches from `main`.

| PR | Units | Opens when |
| --- | --- | --- |
| Panels | W1 to W5, S7, S8 | all seven units pass their checks |
| Settings | S1 to S6 | all six units pass their checks |
| Replies | R1 to R6 | all six units pass their checks |
| Call | C1, C2, and C3 and C4 if decisions 1 and 2 say yes | C2 passes its checks; C3 and C4 join only if approved before it opens |

Each unit is built on its own branch and becomes one commit in its area PR. "After" below means the unit builds on top of that unit's commit inside the same area branch. S7 and S8 (themes) need W2, so they ship in the Panels PR, which is also where Look & feel lives.

| Unit | Title | After | Touches Rust | Review-gated |
| --- | --- | --- | --- | --- |
| W1 | Dim unfocused panels to 0.7, one padding token | none | no | yes |
| W2 | Panel style: seamless splits or soft cards | W1 | yes | yes |
| W3 | Faintly translucent main window | W2 | yes | yes |
| W4 | ⌘K rows for the inbox column and panel views | none | no | no |
| W5 | `/view` command for the panel view | W4 | no | no |
| S1 | Settings sidebar icons, logo, and daemon status | none | no | yes |
| S2 | General settings page | S1 | no | yes |
| S3 | Open ttyl at login | S2 | yes | no |
| S4 | Defaults for new mates and workspaces | S2 | yes | no |
| S5 | Routines require a workspace | none | yes | no |
| S6 | Create a routine from a mate or a workspace | S5 | no | yes |
| S7 | Single-scheme themes and the new built-in set | W2 | no | yes |
| S8 | Import a theme from a file | S7 | yes | no |
| R1 | AI status in the panel header | none | no | yes |
| R2 | Web search block for Codex and ACP | none | no | no |
| R3 | Streaming caret and copy on replies | none | no | yes |
| R4 | Speed and intelligence in the model picker | none | yes | yes |
| R5 | Plan items from every agent reach the app | none | yes | no |
| R6 | Task list component | R5 | no | yes |
| C1 | Port the phone's voice wave to the desktop | none | no | no |
| C2 | `@call` mode, grid stage | C1 | no | yes |
| C3 | Faces on call seats | C2, decision 1 | no | yes |
| C4 | `@unhinged` | C2, decision 2 | no | yes |

Independent starting points: W1, W4, S1, S5, R1, R2, R3, R4, R5, and C1. They touch different files, except that W1, R1, and R3 all edit `app/src/styles.css`. W1 is in the Panels PR and R1 and R3 are in the Replies PR, so whichever of those two PRs merges second merges `main` first.

### Built so far

The ten independent units are built, one commit each, on the area branches `redesign-panels` (W1, W4), `redesign-settings` (S1, S5), `redesign-replies` (R1 to R5) and `redesign-call` (C1). Where the build differs from the sections below, the build is right:

- W1: the terminal gets `--pane-x` on the left only, which costs one column instead of three. Hover still lifts unfocused panels to 0.88.
- W4: the palette row is named **Inbox column**, so typing "inbox" does not open the Inbox stack instead.
- S5: PRs #375 and #376 already made the workspace required. Old routines with no workspace move to their mate's workspace, as `docs/ROUTINES.md` says, instead of pausing. The unit only removed what was left over in the app and the CLI.
- R1: ACP steps carry only their title, so the status reads it by its words. Carrying the ACP tool kind through ttyld would make it exact.
- R2: an ACP web search is found by each agent's tool title, not by kind `search`, which also covers grep and ls. Antigravity, Gemini and Cursor report no sources, so their block reads `Searched "q"`. Codex has no "searching" phase.
- R3: the caret is restyled as the canvas's blinking bar. A draft that mounts mid-stream replays its words in about a second.
- R4: speed and intelligence live in one table keyed by mate model, since a model on `Model` alone never reaches the picker once the agent answers. The ratings are estimates for the owner to review.
- R5: Claude mates did not call `TodoWrite`. The channel now allows it and sets `CLAUDE_CODE_ENABLE_TASKS=false`. If that switch goes away, read the Task tools into the plan instead.
- C1: the phone smooths the level through `VoiceMeter`. C2 must smooth or port it.

Not in this plan: the shared browser panel, the iOS simulator side panel, the call whiteboard, screen share, and inviting people to a call. Each one needs its own design doc. The section [Work that needs its own design](#work-that-needs-its-own-design) says why.

## Checks every PR runs

Run the checks from `AGENTS.md` for each area the PR touches:

- `cargo test --workspace && cargo fmt --all --check`
- `cd channel && bun run typecheck && bun test`
- `cd app && bun run typecheck && bun test src`
- `cd ios/TtylKit && swift test`

A PR that changes a type in `crates/ttyl-api` also runs the app shell steps with `--manifest-path app/src-tauri/Cargo.toml` and the `CARGO_TARGET_DIR` from `scripts/tauri.sh`: `vite build`, `cargo fmt --check`, `cargo clippy --all-targets -D warnings`, and `cargo test`. The workspace test run does not build the shell.

Live checks run the app with `bun tauri dev` against a throwaway `ttyld` started with `TTYL_SECRETS=file`, `TTYL_AGENT_MODELS=off`, and `TTYL_SCAN_SKIP=opencode`.

## Window and panels

### W1. Dim unfocused panels to 0.7, one padding token

- [ ] After: none.
- [ ] Files: `app/src/styles.css`.
- [ ] Change: set the unfocused opacity at `styles.css:2679` from 0.6 to 0.7. Keep the `saturate(0.35)` filter and the 0.88 hover value. Add one `--pane-x: 20px` token on `.window` and use it for the side padding of `.messages` (`styles.css:615`), `.box-header` (`:447`), `.term-view` (`:2409`), and `.box-meta` (`:2707`). The terminal keeps its own value if 20 px costs a column the user needs. Say which in the PR.
- [ ] Result: with two panels open, the unfocused one is visibly dimmer than the focused one but still readable. Text in every panel starts 20 px from the panel edge.
- [ ] Unit: none. No logic changes.
- [ ] Live: open three mates, focus the middle one. Pass if the two others render at 0.7 and return to full on hover, and if a message's first character sits 20 px from the panel edge in each (measure in the web inspector).
- [ ] Perf: none. The rule changes values only, with no new selectors.

### W2. Panel style: seamless splits or soft cards

The unused `classic | glass` value becomes the panel style. Nothing in CSS reads `data-style` today (`app/src/lib/appearance.ts:35`).

- [ ] After: W1.
- [ ] Files: `app/src/lib/theme.ts`, `app/src/lib/appearance.ts`, `app/src/lib/tiling.ts`, `app/src/lib/tiling.test.ts`, `app/src/views/Window.tsx`, `app/src/views/LookAndFeel.tsx`, `app/src/styles.css`, `crates/ttyl-api/src/api.rs` (`WindowStyle`, `:2343` to `:2353`), `crates/ttyld/src/core/appearance.rs`, `ios/TtylKit/Sources/TtylKit/Appearance.swift` and its tests.
- [ ] Change:
  - Replace `STYLES = ['classic', 'glass']` (`theme.ts:64`) with `['cards', 'seamless']`, default `cards`. Parse old stored values: `classic` and `glass` both become `cards`. Do the same in the Rust `WindowStyle` serde and in the Swift mirror.
  - Make the gap a parameter of `split()` (`tiling.ts:26`, `:43-56`). Cards use 6 px. Seamless uses 1 px, drawn as the line between panes.
  - Pass the gap to the splitters and the edge margin (`Window.tsx:43`, `:283-284`).
  - In CSS, key the box radius, ring, and gap on `[data-style]`. Seamless has no radius and no ring. The focused seamless pane keeps the 3 % mate tint it has today.
  - Add the two-option switch to **Look & feel** (`LookAndFeel.tsx:140`).
  - Leave the `.glass` CSS class alone. It is a separate class on boxes and sheets (`.box.glass`, `.manage.glass`, `.onboarding.glass`, `.import-sheet.glass`, `styles.css:436-438`) that keeps them opaque. Only the stored style value changes.
- [ ] Result: the switch in **Look & feel** flips the window between edge-to-edge panes and rounded cards 6 px apart, with no reload.
- [ ] Unit: `tiling.test.ts` covers both gaps (it pins `GAP` at `:34`, `:45`, `:46`, `:61`, `:97` today). `theme.test.ts` parses `classic`, `glass`, `cards`, `seamless`, and a junk value. A Rust test round-trips `WindowStyle`. A Swift test decodes the old values.
- [ ] Live: open four mates in a 2 by 2 grid. Switch the style twice. Pass if the panes keep their order and size ratios, the splitters still drag, and the phone shows the same style after a refresh.
- [ ] Perf: time a style switch with four panes in the web inspector's performance panel. Baseline: a theme switch on `main`. Fail if the switch takes more than one frame longer than the baseline.

### W3. Faintly translucent main window

- [ ] After: W2.
- [ ] Files: `app/src-tauri/src/windows.rs`, `app/src/styles.css`, `app/src/lib/theme.ts`, `app/src/lib/theme.test.ts`, `app/src/views/LookAndFeel.tsx`.
- [ ] Change:
  - In the main window builder (`windows.rs:56-74`), set `.transparent(true)` and a macOS vibrancy effect behind the web view. `macOSPrivateApi` and the `macos-private-api` feature are already on.
  - Paint `body` (`styles.css:2323`) with `--window-bg` at a new `--window-alpha` of 0.98. Panels and cards stay at their current solid colours.
  - Keep the settings, setup, and import sheets fully opaque (`.window-sheet`, `styles.css:2372-2375`, and `.manage.glass`, `:438`).
  - Keep boxes opaque (`.box.glass`, `styles.css:435-436`). Only the window ground between and behind panels shows the desktop.
  - Add a **Translucent window** switch to **Look & feel**, on by default. Off sets the alpha to 1.
- [ ] Result: over a bright desktop the window ground shows a faint tint of what is behind it. Text contrast in panels does not change. Settings look exactly as they do today.
- [ ] Unit: `theme.test.ts` covers the new token in every theme.
- [ ] Live: put a white page behind the window. Pass if the panel text contrast measured with the web inspector stays above 7:1, and if turning the switch off makes the ground fully opaque at once.
- [ ] Perf: measure frame time while you drag a splitter, with the effect on and off. Probe: the web inspector's frame chart. Baseline: `main`. Fail if the 95th percentile frame time rises by more than 2 ms.
- [ ] Owner review: run the live check with the owner. If 98 % still reads as too strong, close the PR.

### W4. ⌘K rows for the inbox column and panel views

- [ ] After: none.
- [ ] Files: `app/src/lib/stage.ts`, `app/src/views/Window.tsx`, `app/src/lib/palette.ts`, `app/src/views/Bar.tsx`, `app/src/lib/keys.ts`, and their tests.
- [ ] Change: move the inbox column's open state from local state (`Window.tsx:89`) into `StageState` in `stage.ts`, default closed. Add palette rows for **Show inbox column** (⌘B, key `inbox-column`) and for each panel view: **Show stream**, **Show terminal**, **New terminal**, and **Open Neovim**. Link each row to its key in `KEYS`.
- [ ] Result: ⌘K, then "inbox", opens and closes the inbox column. ⌘K, then "terminal", switches the focused panel to its terminal.
- [ ] Unit: `keys.test.ts` (`:23-94`) passes with the new `palette:` links. A `palette.test.ts` case lists the new rows with their keys. A `stage.test.ts` case toggles the inbox column.
- [ ] Live: from a cold start, press ⌘K, type "inbox", press Enter. Pass if the column opens, and if ⌘B then closes it.
- [ ] Perf: none.

### W5. `/view` command for the panel view

- [ ] After: W4.
- [ ] Files: `app/src/lib/commands-builtin.ts`, `app/src/lib/commands.test.ts`, `app/src/views/SessionPane.tsx`.
- [ ] Change: add `/view stream`, `/view term`, and `/view nvim` to the built-in commands. Each one calls the same switch that the header menu uses (`SessionPane.tsx:144-233`). `nvim` uses the existing Neovim backend (`crates/ttyld/src/terms.rs:114-137`).
- [ ] Result: typing `/view nvim` in the composer switches the addressed panel to Neovim.
- [ ] Unit: `commands.test.ts` parses the three forms and refuses an unknown view.
- [ ] Live: with one mate open, type `/view term`, then `/view stream`. Pass if the panel switches each time and the composer keeps focus.
- [ ] Perf: none.

## Settings

### S1. Settings sidebar icons, logo, and daemon status

- [ ] After: none.
- [ ] Files: `app/src/views/Manage.tsx`, `app/src/components/rare/proximity-sidebar.tsx`, a new `app/src/components/Mark.tsx`, `app/THIRD_PARTY.md` if the sidebar change needs a note.
- [ ] Change:
  - Add an `icon` field to the sidebar's section type (`proximity-sidebar.tsx:29-34`) and draw it where the row draws a dash today (`:187-215`).
  - Give each entry of `TABS` (`Manage.tsx:35-47`) a 16 px line icon, as drawn on the canvas.
  - Copy the `Mark` drawing from `site/src/components/brand.tsx:9` into `app/src/components/Mark.tsx`. Do not import from `site/`.
  - Add a top row with the 28 px logo, the label `ttyld`, and a status line. The green badge on the logo follows the `connected` flag in `app/src/lib/store.ts:20`.
- [ ] Result: the settings sidebar shows the logo with a green dot while the daemon runs, and an icon before every item.
- [ ] Unit: a test renders the sidebar with `connected` true and false and checks the status text.
- [ ] Live: open settings, stop the throwaway `ttyld`. Pass if the status changes to not running within 5 s, and back after a restart.
- [ ] Perf: none.

### S2. General settings page

- [ ] After: S1.
- [ ] Files: `app/src/lib/bridge.ts` (`ManageTab`), `app/src/views/Manage.tsx`, a new `app/src/views/General.tsx`, `app/src/views/About.tsx`.
- [ ] Change: add `'general'` to `ManageTab` and make it the first tab. The page starts with two settings that already have code behind them:
  - **Language**, moved from `About.tsx:28-49`. About keeps the version and credits.
  - **Keyboard shortcuts**, a read-only list built from the `KEYS` table (`app/src/lib/keys.ts:239`).
- [ ] Result: settings open on **General**. Language works as before.
- [ ] Unit: the shortcuts list renders one row per entry in `KEYS`, so a new key shows up without a code change.
- [ ] Live: change the language on **General**. Pass if the UI switches language, and **About** no longer shows the picker.
- [ ] Perf: none.

### S3. Open ttyl at login

- [ ] After: S2.
- [ ] Files: `app/src-tauri/Cargo.toml`, `app/src-tauri/src/lib.rs`, `app/src/views/General.tsx`.
- [ ] Change: add the Tauri autostart plugin and a switch on **General**. Only `ttyld` starts at login today (`crates/ttyl-setup/src/lib.rs:453`). Off by default.
- [ ] Result: with the switch on, the app window opens after you log in.
- [ ] Unit: none beyond the shell's own tests.
- [ ] Live: turn the switch on, log out and in. Pass if ttyl opens once. Turn it off and repeat. Pass if it stays closed.
- [ ] Perf: none.

### S4. Defaults for new mates and workspaces

- [ ] After: S2.
- [ ] Files: `crates/ttyl-api/src/api.rs`, `crates/ttyld/src/github.rs` (`:59`, `:72`), `crates/ttyld/src/agents.rs`, the ttyld settings store, `app/src/views/General.tsx`, `app/src/lib/types.ts`.
- [ ] Change: store three defaults in ttyld and read them where they are hard-coded today:
  - **Default agent for new mates**: Claude, Codex, or one of the ACP agents listed by `GET /v1/agents`.
  - **Default folder for new workspaces**: today fixed at `~/ttyl/repos`.
  - **Ask before a mate runs a command**: the default `PermissionMode` (`api.rs:444`) for new mates. Each mate can still change it in the input bar.
- [ ] Result: a new mate starts on the chosen agent and permission mode. A cloned repository lands in the chosen folder.
- [ ] Unit: ttyld tests create a mate and a workspace with each default set and unset. One test per agent kind (Claude, Codex, ACP).
- [ ] Live: set the default agent to Codex, create a mate. Pass if the mate's header shows the Codex icon. Repeat with an ACP agent.
- [ ] Perf: none.
- [ ] Shell check: yes, `ttyl-api` changes.

### S5. Routines require a workspace

- [ ] After: none.
- [ ] Files: `crates/ttyl-api/src/api.rs` (`RoutineView`, `CreateRoutine`, `PatchRoutine`, `:1463-1518`), `crates/ttyld/src/db.rs`, `crates/ttyld/src/core/routines.rs`, `crates/ttyld/src/core.rs` (`by_name`, `:3834`), `crates/ttyld/src/bin/ttyl.rs`, `app/src/lib/types.ts`, `app/src/views/Manage.tsx` (routine form `:264-466`, list `:203-242`), `app/src/lib/demo.ts`, the iOS routine decoder if it reads `workspace`.
- [ ] Change:
  - A migration in `db.rs` sets `enabled = 0` and `next_run_at = NULL` for every routine whose `workspace` is null.
  - `CreateRoutine.workspace` becomes `u32`. `PatchRoutine` gains `workspace: Option<u32>`. ttyld refuses to enable a routine that has no workspace.
  - `fire` (`routines.rs:317-334`) looks the mate up only inside the routine's workspace and creates it there. Remove the cross-workspace branch for routines and the null-workspace branch in `routines_follow_rename` (`:99`).
  - The CLI gains `--workspace` and requires it.
  - In the app, the routine form asks for the workspace first, then offers only that workspace's mates. The list groups routines by workspace. A paused routine with no workspace shows the amber banner from the canvas: "paused until you pick a workspace".
- [ ] Result: every routine names its workspace. Old routines without one stay paused until you pick one.
- [ ] Unit: a migration test starts from a database with a null-workspace routine and checks it is paused. `routines.rs` tests: create without a workspace fails, enable without a workspace fails, `fire` never reaches a mate of the same name in another workspace.
- [ ] Live: with two workspaces that both have a mate named `pm`, create a routine in workspace 2 for `pm`, run it now. Pass if workspace 2's `pm` gets the prompt and workspace 1's `pm` does not.
- [ ] Perf: none.
- [ ] Shell check: yes, `ttyl-api` changes.

### S6. Create a routine from a mate or a workspace

- [ ] After: S5.
- [ ] Files: `app/src/lib/bridge.ts` (`showManage`, `:264`), `app/src/views/Manage.tsx`, the box header menu items in `app/src/views/Box.tsx` (the menu itself is `HeaderMenu.tsx`), the workspace menu in `app/src/views/Workspaces.tsx`, `app/src/lib/palette.ts`.
- [ ] Change: let `showManage` open the routine form with a prefill. **New routine** in a mate's header menu locks the workspace and the mate. **New routine** in a workspace's menu locks the workspace and lists its mates. Add a ⌘K row, **New routine for this mate**.
- [ ] Result: from a mate, two clicks open a routine form that already names the mate and its workspace.
- [ ] Unit: a test opens the form with each prefill and checks which fields are locked.
- [ ] Live: from a mate's header menu, create a routine and save it. Pass if it appears under that workspace with that mate.
- [ ] Perf: none.

### S7. Single-scheme themes and the new built-in set

- [ ] After: W2.
- [ ] Files: `app/src/lib/theme.ts` (`Theme`, `:50-55`, `themeOf`, `:107`), `app/src/lib/themes.json`, `app/src/views/LookAndFeel.tsx` (names `:12-23`, tiles `:69-92`), `app/src/lib/theme.test.ts`, `app/src/views/LookAndFeel.test.ts`.
- [ ] Change: let a theme carry only a dark palette or only a light one. When the system scheme has no palette in the chosen theme, follow the theme's own scheme. Add the canvas set: 12 dark themes and 7 light themes. The canvas palettes are drafts. The owner signs off on the final colours in review. Read theme names from `themes.json`, not from the hard-coded list.
- [ ] Result: **Look & feel** shows a dark group and a light group. Picking a light-only theme while macOS is dark shows the light theme.
- [ ] Unit: `theme.test.ts` checks every theme has the full token set for each scheme it declares, and checks contrast of `ink` on `bg` above 7:1.
- [ ] Live: pick each new theme once. Pass if no panel, sheet, or menu keeps a colour from the previous theme.
- [ ] Perf: none.

### S8. Import a theme from a file

- [ ] After: S7.
- [ ] Files: `app/src/lib/theme.ts` (`parseAppearance`, `:99`), `app/src/views/LookAndFeel.tsx`, `crates/ttyld/src/core/appearance.rs` (`:28-35`), `crates/ttyl-api/src/api.rs`.
- [ ] Change: **Import** reads a JSON file with the same shape as an entry in `themes.json`. Parse it at the boundary and refuse a file that misses a token. ttyld stores imported themes and syncs them to the phone like built-in ones.
- [ ] Result: an imported theme shows up in **Look & feel** and on the phone.
- [ ] Unit: the parser accepts a valid file and refuses one with a missing token, a bad colour, or an unknown scheme.
- [ ] Live: import a valid file, then a broken one. Pass if the first appears and the second shows an error that names the missing token.
- [ ] Perf: none.
- [ ] Shell check: yes, `ttyl-api` changes.

## Reply area

All four components in `app/src/components/rare/` are already mounted. These PRs move them or feed them better data.

### R1. AI status in the panel header

- [ ] After: none.
- [ ] Files: `app/src/views/Box.tsx` (header `:946-990`, foot line `:1183-1192`), `app/src/components/MateStatus.tsx`, `app/src/lib/activity.ts`, `app/src/lib/steps.ts`.
- [ ] Change: show `AiStatus` in the panel header, where the working state is read. Remove the live line at the foot of the conversation. Take the state from the kind of the last step in the turn (`steps.ts:55`, `kindOf`) instead of the regex over `status_note` (`activity.ts:16`). A web search step is "Researching", a file edit is "Writing", and so on. Keep the regex as the fallback for a turn with no steps.
- [ ] Result: while a mate searches the web, its header says "Researching" with a timer. When it finishes, the header says "Worked for 2m".
- [ ] Unit: a table test maps each step kind to a status for a Claude, a Codex, and an ACP turn.
- [ ] Live: ask one mate of each agent to search the web. Pass if each header shows "Researching" during the search.
- [ ] Perf: none.

### R2. Web search block for Codex and ACP

- [ ] After: none.
- [ ] Files: `channel/src/codex.ts` (`:153`, item events `:228-285`), `channel/src/acp.ts` (`:266-300`), `channel/src/search.ts`, their tests, `app/src/components/Search.tsx`.
- [ ] Change: send `search` frames (`protocol.ts:218`) from Codex web search items and from ACP tool calls of kind `search` or `fetch`, the way `searchTracker` does for Claude (`search.ts:83`). In the app, show three sources and a **Show N more** button instead of the cap of 12 (`Search.tsx:13`).
- [ ] Result: a Codex or ACP mate's search shows the same block as a Claude mate's: the query, the sources, and **Show N more**.
- [ ] Unit: `channel` tests feed recorded Codex and ACP events and check the frames.
- [ ] Live: ask a Codex mate and an ACP mate to search for one query. Pass if both show the block with at least one source.
- [ ] Perf: none.

### R3. Streaming caret and copy on replies

- [ ] After: none.
- [ ] Files: `app/src/components/Reply.tsx` (`:42-47`, `:72`), `app/src/components/TurnSteps.tsx` (`:99`), `app/src/styles.css` (`:565`).
- [ ] Change: render the live draft with `status='streaming'` so the component draws its own caret, and remove the CSS caret. Turn on the copy action for a finished reply. Rating and retry stay off: nothing stores a rating and no endpoint resends a turn.
- [ ] Result: the draft ends in a blinking caret. A finished reply has a copy button.
- [ ] Unit: a test renders a draft and a finished reply and checks for the caret and the copy action.
- [ ] Live: send a prompt, watch the draft, copy the reply. Pass if the pasted text equals the reply's markdown source.
- [ ] Perf: measure frame time while a 2,000-word reply streams. Baseline: `main`. Fail if the 95th percentile frame time rises by more than 2 ms.

### R4. Speed and intelligence in the model picker

- [ ] After: none.
- [ ] Files: `crates/ttyld/src/agents.rs` (`Model`, `:72`, ACP list `:154-232`), `crates/ttyl-api/src/api.rs`, `app/src/lib/agents.ts` (`:23`), `app/src/lib/demo-agents.ts`, `app/src/views/Bar.tsx` (`ModelPick`, `:2060-2170`), `app/src/lib/commands-builtin.ts` (`EFFORTS`, `:12`).
- [ ] Change: add optional `speed` and `intelligence` (1 to 5) to `Model` for the models ttyld knows. `PickerModel` already accepts them (`model-picker.tsx:24`). Models an agent reports at runtime show no meters. Rename the effort value **Default** to **Auto** in the picker. Keep the full effort list, because `/effort` and saved mates use the other values.
- [ ] Result: Claude and Codex models show two meters in the picker. ACP models show the list without meters or effort, as today.
- [ ] Unit: a Rust test checks every listed model's values are in range. An app test renders the picker with and without meters.
- [ ] Live: open the picker on a Claude mate, a Codex mate, and an ACP mate. Pass if the meters show for the first two and the list still opens for the third.
- [ ] Perf: none.
- [ ] Shell check: yes, `ttyl-api` changes.

### R5. Plan items from every agent reach the app

No agent's plan reaches the app today. Claude's `TodoWrite` is skipped (`channel/src/journal.ts:22`), Codex has no handler for plan updates, and ACP `plan` session updates are ignored (`channel/src/acp.ts:266-300`).

- [ ] After: none.
- [ ] Files: `channel/src/protocol.ts` (activity request `:225`, entry `:273`), `channel/src/sdk.ts` or `channel/src/activity.ts`, `channel/src/codex.ts`, `channel/src/acp.ts`, `crates/ttyl-api/src/api.rs` (`Activity`, `TurnView`, `:2463`, `:2522`), `crates/ttyl-api/src/channel.rs`, `crates/ttyld/src/core.rs`, `app/src/lib/types.ts` (`:1099`).
- [ ] Change: add `plan: PlanItem[]` to the activity frame and to `TurnView`, where `PlanItem = { text: string; state: 'todo' | 'running' | 'done' }`. Fill it from:
  - Claude: the `todos` input of each `TodoWrite` call. Each call replaces the list.
  - Codex: the turn plan update notification.
  - ACP: `sessionUpdate === 'plan'` entries.
  Key items by text so a replaced list keeps its rows stable.
- [ ] Result: the app receives the current plan for every turn of every agent. Nothing renders it yet.
- [ ] Unit: one `channel` test per agent turns a recorded event into the same `PlanItem[]`. A Rust test round-trips `TurnView` with a plan.
- [ ] Live: ask one mate of each agent for a multi-step change. Pass if the app's store holds a plan for each turn, checked in the web inspector.
- [ ] Perf: none.
- [ ] Shell check: yes, `ttyl-api` changes.

### R6. Task list component

- [ ] After: R5.
- [ ] Files: a new `app/src/components/TaskList.tsx`, `app/src/components/TurnSteps.tsx`, `app/src/styles.css`, `app/src/lib/asks.ts`.
- [ ] Change: render the turn's plan above the reply, as drawn on the canvas board "Component · Task list". Derive the three states that agents do not send:
  - **Waiting on you** when the turn has an open ask (`asks.ts:9`).
  - **Failed** for the running item when the turn ends in an error.
  - **Skipped** for items still to do when the turn ends.
  Timers come from ttyl's own timestamps. Each state is a 16 px dithered tile, using the same dither as the mate tile (`WorkingShimmer.tsx`). The list folds to one line, and folds by itself when every item is done.
  Sub-steps and items handed to another mate are not in this PR. No agent sends either one.
- [ ] Result: a mate's reply shows its steps with live states, and folds to "Worked for 2m 14s" when done.
- [ ] Unit: a table test maps plan plus turn state to row states for each case above.
- [ ] Live: ask a Claude mate, a Codex mate, and an ACP mate for a three-step change. Pass if each shows a list whose running row moves as the work goes on.
- [ ] Perf: measure frame time with five task lists on screen, each with a running row. Baseline: the same panes on `main`. Fail if the 95th percentile frame time rises by more than 2 ms. The dither is a canvas, so check that only running rows animate.
- [ ] Owner review: the dithered states.

## Call

### C1. Port the phone's voice wave to the desktop

- [ ] After: none.
- [ ] Files: a new `app/src/lib/wave.ts`, `app/src/lib/wave.test.ts`, a new `app/src/components/VoiceWave.tsx`.
- [ ] Change: port `dots()` and `stops()` from `ios/TtylKit/Sources/TtylKit/Voice.swift:97-187`: the 3 pt dot grid, three sine strands, the taper, and the 8 by 8 Bayer pick between the slot's gradient stops. Draw it on a canvas. Respect reduced motion with a still frame.
- [ ] Result: a component that draws the same wave as the phone for a given slot and phase.
- [ ] Unit: `wave.test.ts` compares dot positions and colours for three slots and two phases against values exported from the Swift code.
- [ ] Live: render the wave for all nine slots on a test page. Pass if each matches the phone side by side.
- [ ] Perf: one wave at 60 fps. Fail if one frame of the wave costs more than 1 ms on the owner's Mac.

### C2. `@call` mode, grid stage

- [ ] After: C1.
- [ ] Files: `app/src/lib/names.ts` (`RESERVED_NAMES`, `:11`), `app/src/lib/routing.ts` (`:111-155`, `:233`), `app/src/views/Bar.tsx` (menu `:1013-1097`, send `:1354`), `app/src/lib/stage.ts` (`:48`), `app/src/views/Window.tsx` (`:299`), a new `app/src/views/Call.tsx`, `app/src/lib/speech.ts`, `app/src/lib/voice.ts`.
- [ ] Change:
  - Add `call` and `unhinged` to `RESERVED_NAMES`. Today `@call` starts a mate named "call" (`routing.ts:139-141`).
  - Route a leading `@call` to a mode target before mate routing, the same way `runCommand` runs first.
  - Add a `call` flag beside `huddle` in `stage.ts` and render `Call.tsx` in place of the tiles.
  - One seat per mate of the workspace plus the user. A seat shows the mate's tile.
  - The wave shows only on the seat that is talking. Mates: from `SpeechEvent::Speaking` and `Idle` on `ttyl://speech` (`speech.ts:34-38`). Mate speech has no level, so the mate wave runs at a fixed amplitude. The user: from `voice.ts` `level` and `meter()`.
  - **Mute** stops the user's mic. A muted seat shows a crossed microphone and never shows a wave.
  - The transcript shows the user's `partial` and `final` text and each mate's spoken reply.
  - Mates speak one at a time through the existing global speech queue (`speech.rs:209-245`).
  - **Leave** returns to the tiles.
- [ ] Result: `@call` turns the workspace into a call. Talking to the mates works as open mic does today, with a visible speaker.
- [ ] Unit: `routing.test.ts` routes `@call` to the mode and no longer to a new mate. A test drives `Call.tsx` with speech events and checks which seat has the wave.
- [ ] Live: in a workspace with three mates, type `@call`, ask a question out loud. Pass if your seat shows the wave while you talk, one mate's seat shows it while that mate answers, and mute stops your wave.
- [ ] Perf: frame time with five seats and one wave running. Baseline: the tiles view on `main`. Fail if the 95th percentile frame time rises by more than 2 ms.
- [ ] Owner review: the call view as a whole.

### C3. Faces on call seats

- [ ] After: C2 and decision 1.
- [ ] Files: a new `app/src/components/Face.tsx`, `app/src/views/Call.tsx`. Not `glyphs.tsx`: `glyphs.test.ts` checks every path in that file against the site and iOS.
- [ ] Change: draw eyes and a mouth over the clip on call seats only, with an expression per state (listening, talking, asking).
- [ ] Unit, live, perf: as C2, for the face layer.

### C4. `@unhinged`

- [ ] After: C2 and decision 2.
- [ ] Files: `app/src/views/Call.tsx`, `app/src/lib/routing.ts`, the prompt that mates receive in a call.
- [ ] Change: `@unhinged` starts a call where mates roast the user. The tone rules come from the owner's answer to decision 2.

## Work that needs its own design

- **Shared browser panel.** ttyld already runs one headless Chromium per workspace, and mates already drive it with the `browser_*` tools (`channel/src/tools.ts:430-510`, `crates/ttyld/src/browser.rs`). The app has no way to show that page. The two options are a CDP screencast relayed to the app, or a native child web view. The second one breaks the frame isolation in `tauri.conf.json:16`, and the user and mates would see different pages. Pins and threads also need a store and a mate tool. Prototype the screencast first.
- **iOS simulator side panel.** Nothing exists in `app/`, `crates/`, or `app/src-tauri`. It needs a capture and input pipeline in Rust. Today's side panel (`Subagents.tsx:167-260`) can host the tab once that exists.
- **Whiteboard, screen share, and invites in a call.** No screen capture exists anywhere. Invites need accounts or a relay that ttyl does not have.
- **General page items with no code today.** Menu bar toggle, restore choice, send key, auto-update, and usage data. Add each one when someone asks for it.
