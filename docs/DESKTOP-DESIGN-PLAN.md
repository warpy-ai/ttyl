# Desktop design: plan of action

This plan brings the desktop app on `main` (ce1835ea) in line with the design canvas "ttyl desktop: slicker panels and color". Each frame is named by its id on the canvas (E5, H7, C3, and so on). File references are to `app/src` at ce1835ea.

The canvas has four desktop pages:

| Page | Frames | State on main |
|---|---|---|
| Quiet | 30 | Mostly built. The type scale (E5) is only partly applied, and the terminal theme (E6) is not built. |
| Project home | 23 | The crew views are built, in a drawer and a full view. The home itself, the Board and the keys are not. |
| Captain | 9 | Built, but every label still says "router", and a few cards are missing. |
| Steering | 6 | Not built, and no API exists for it. |

## Order

Each unit below is one PR. PRs never stack on each other. Units in the same phase that share no files can run at the same time.

1. **Decisions.** The owner settles the open calls below. Later units depend on them.
2. **Quiet clean-up (Q1–Q6).** This goes first because everything after it uses its tokens. New screens built on the old sizes would have to be fixed twice.
3. **Captain rename (N1).** One sweep of the strings, before new Captain screens add more of them.
4. **Project home (H0–H9).** The biggest missing piece. H0 is the shell, and the tabs follow it.
5. **Captain cards (K1–K5).**
6. **Theme slots (T1–T3).**
7. **Steering (S0–S3).** It has its own spec and needs ttyld work first.

Phase 8 holds smaller gaps that can land at any time.

## Phase 1: decisions for the owner

| # | Decision | Why it blocks |
|---|---|---|
| D1 | **Which key opens the Project home, and which opens the Captain.** H12 says ⌘0 opens the home and ⌘⇧K opens the Captain. On main, ⌘0 opens the router panel and ⌘⇧0 switches Chat with (`lib/keys.ts:107-108`). The frames also disagree: C7 says ⌘⇧K for the Captain, R1 and R2 say ⌘0. | H0, H9, N1 |
| D2 | **What ⌥1–6 does.** H12 uses ⌥1–6 for the home tabs and ⌥1–4 for the drawer. Main already uses ⌥+digit to answer a question option, in the bar (`keys.ts:138`) and in a box (`keys.ts:158`), and ⌥⌘+digit to switch project (`keys.ts:106`). One way out: the tabs take ⌥+digit only while the home has focus and no question is open. | H0, H9 |
| D3 | **What a bounce looks like.** C7 draws a card with "Give it to eng-2" and "Pause it". R3 and main show a one-line note (`components/RouterChat.tsx:190-212`). | K1 |
| D4 | **Whether the Talk on panels toggle comes back.** It was left out of Settings › Workspaces on purpose (`components/ChatWith.tsx:4-5`). | K4 |
| D5 | **The New workspace form.** R6b has four fields: Name, Directory, Crew and Chat with. Main adds more directories, Environment, Context and two checkboxes (`views/NewWorkspace.tsx:139-180`). Should the extras move under "More"? | K5 |
| D6 | **The default UI size.** E5 makes `ui` at 13 px the default. On main, `--text-size` is 14 px (`styles.css:21`). | Q1, Q2 |
| D7 | **Pushing the steering spec.** `docs/CREW-STEERING.md` is committed on `docs/crew-steering` but not pushed. | S0 |

## Phase 2: Quiet clean-up (E3, E5)

This is the base for everything else. Each unit is checked with before/after screenshots of the frames it touches.

**Q1 · Type tokens (S).**
- Add the E5 steps as CSS variables in the `:root` of `styles.css`, beside the variables `tokens()` builds in `lib/theme.ts`:

| Token | Size / line height | Notes |
|---|---|---|
| `--t-display` | 24/30 | |
| `--t-title` | 17/24 | |
| `--t-heading` | 15/22 | |
| `--t-body` | 14/22 | |
| `--t-ui` | 13/18 | The default (see D6) |
| `--t-small` | 12/16 | |
| `--t-label` | 11/16 | Caps, 0.06em tracking |
| `--t-code` | 12.5/20 | Mono |
| `--t-tag` | 11/16 | Mono |
| `--t-key` | 10/14 | Mono |

- Keep `--text-size` as an alias for `--t-ui` until Q2 lands.

**Q2 · Fit every size to the scale (M).**
- The CSS has 91 declarations at 16 sizes that are off the scale, across `styles.css`, `settings.css` and `views/*.css`. The biggest groups are 11.5 px (34 places), 10.5 px (14 places) and 10 px sans (13 places). Five more sizes are inline in TSX.
- Move each one to a token, using the map already applied to the canvas:

| Family | Old sizes | New size |
|---|---|---|
| Sans | 9, 9.5, 10, 10.5 | 11 |
| Sans | 11.5, 12.5 | 12 |
| Sans | 13.5 | 13 |
| Sans | 14.5, 16 | 15 |
| Sans | 18, 19 | 17 |
| Sans | 20, 22, 26, 28, 32, 34 | 24 |
| Mono | 9, 9.5 | 10 |
| Mono | 10.5, 11.5 | 11 |
| Mono | 12, 13, 13.5, 14 | 12.5 |

- Badges and tile numbers at 7.5 and 8 px stay; they aren't sentences.
- Settings page titles go from 28 px at weight 700 to display, 24 px at 600 (`settings.css:72`, `:518`).
- The `.sub-label` caps label goes from 10 px to 11 px (`styles.css:2075`).

**Q3 · Weights (S).**
- The 14 rules at weight 700 or 800 become 600. They are in `styles.css`, `settings.css` and `views/browser.css`, and include the onboarding and import titles (`styles.css:1189`, `:1428`).

**Q4 · Colours through the theme (M).**
- GitHub greens, purples and reds become `--done`, `--error` and a new `--merged` (`styles.css:519-522`, `:2086-2087`).
- Plain `#fff`, and fixed dark text on fills, become `--on-accent` or a new `--on-status` (`styles.css:149`, `:2094`, `:2176`, `:2301`, `:2407`, `:2460-2464`).
- `views/browser.css` has 20 fixed colours to replace with tokens.
- `--link` and `--host-on` move into the theme engine (`styles.css:183-184`, `:2245-2246`).
- The model-family dots become named tokens (`styles.css:1800-1802`).
- The scrim becomes `--scrim` (`views/inline.css:91-92`).

**Q5 · No card shadows (S).**
- E3 rules out card shadows. These get a 1 px `--line` ring instead:
  - the docked bar (`styles.css:2763`)
  - the ⌘K bar (`views/inline.css:95`)
  - `.pill` (`styles.css:116`)
  - the 18 other drop shadows
- Menus and popovers keep their lift.

**Q6 · `--faint` is never text, plus a guard (S).**
- The 18 rules that set text in `--faint` move to `--text-dim` (for example `styles.css:88`, `:98`, `:228`).
- Add `app/src/design-scale.test.ts` so the drift can't come back. It reads every CSS file and fails on any of these:
  - a font size that isn't on the scale
  - a weight above 600
  - a hex colour outside `theme.ts`, `themes.json` and an allow list

## Phase 3: Captain rename (N1, M)

This changes words the user sees. Code names stay as they are: `RouterChat`, and the `router` keys in ttyld and the API.

Every string in this table changes from "router" to "Captain":

| Area | Places |
|---|---|
| Panel | `components/RouterChat.tsx:496`, `:734`, `:749`, `:772`, `:773`, `:793`, `:822`. The header at `:772` also becomes title case. |
| Composer and cards | `components/RouterComposer.tsx:154-155`, `components/RouterCards.tsx:156`, `:268`, `components/Proposal.tsx:81` |
| Crew | `components/CrewRail.tsx:116`, `:144`, `components/Crew.tsx` ("Open the router chat") |
| Talk icon | `components/TalkIcon.tsx:50-51` |
| Chat with | `components/ChatWith.tsx:13-22`, which becomes "Mates and Captain" and "Captain only" |
| Settings | `views/WorkspaceSettings.tsx:362`, `views/NewWorkspace.tsx:161`, and `views/RouterSettings.tsx:68-94`, where the page and its sidebar entry become "Captain" |
| Routines | `views/Routines.tsx:100`, `:252` |
| Palette and keys | `lib/palette.ts:253-254`, `lib/keys.ts:107-108` |

The i18n catalogue and the docs pages on the site change in the same PR (`cd site && bun run check:i18n`). The iPhone keeps its wording until the iPhone redesign.

## Phase 4: Project home

Today `views/Project.tsx:72` is the ⌘P sheet. The crew views live in a side drawer (`components/Crew.tsx:1008-1084`) and in a full view (`components/CrewFull.tsx:479`). The crew map is in Settings (`views/WorkspaceSettings.tsx:470`). The home brings these together: a header with the Captain input, then six tabs. The drawer stays as the quick view.

**H0 · Home shell (L).** A new `views/ProjectHome.tsx`.
- It opens when a workspace has no panels open, and with the key chosen in D1.
- Header: the project name, faces, the meta line (This Mac, branch, worktrees, Crew on), and the Captain input with its model chip.
- Tabs: Activity, Threads, Graph, Lanes, Board, Map.
  - Graph, Lanes and Map mount the existing components.
  - Activity, Threads and Board show "Coming next" until their unit lands.
- Keys: the tabs use the keys chosen in D2, and ⌃Tab goes to the next tab.
- `CrewFull` moves in as the Graph tab and the run detail (C2, C6). The full view's ⌘K entry opens the home on Graph.
- Checks: screenshots against H1, H7 and H10, plus `bun test src`.

**H1 · Activity tab (M; H1, H2, H5).**
- `components/TeamActivity.tsx` goes from 26 weeks (`:11`) to 52.
- Add the headline count, the busiest day and the "This week by mate" list.
- H2's per-mate rows use the same data.
- If ttyld has no year of runs per mate, the API adds it, and app/src-tauri's clippy and tests run too.

**H2 · Threads tab (M; H3).**
- Lists the workspace's sessions as threads, grouped by what they need: waiting on you, working, idle, resolved.
- The data is the Inbox column's (in `views/Window.tsx`), filtered to one workspace.

**H3 · ⌘K pulls the Captain (S; H4).**
- In the home, ⌘K in the input bar opens the Captain inline above the tabs instead of the palette.
- Everywhere else, ⌘K stays the palette.

**H4 · Graph matches H7, C1 and C2 (L).**
- Add Captain and You nodes beside the stage nodes (`components/Crew.tsx:535-660`).
- Add route, result, bounce and asks-you pulses on the edges, with a legend for them (`GraphLegend`, `:476`).
- Add a merged-today count on the Done node (`:642`).
- Add the mate inspector, and the runs strip where each cell is two minutes.
- The drawer (C1) gets the same graph and a key cap for the home key.
- Fix the full view's wrong ⌘0 cap (`components/CrewFull.tsx:603`).

**H5 · Lanes matches C3 (S).**
- Add "Hold #612" next to "Open both" in the clash banner (`components/Crew.tsx:413-429`).
- Join clashing bars with a dotted line instead of an amber outline (`:421`, `styles.css:3684`).

**H6 · Map tab (S; H11).**
- `components/CrewMap.tsx` mounts as the Map tab, with Edit map and Rescan.
- Settings › Workspaces keeps a link to it.

**H7 · Board tab (L; B1–B5).**
- The Board has a sub-switch:
  - **Channels (B1):** claims and messages per channel, with Peek and Release on a claim.
  - **Tasks (B2):** tasks and the background queue.
  - **Talk (B3):** who talks to whom, with edge threads, counts by kind and window chips. It grows from "Talking now" (`components/CrewRail.tsx:4`, `:24`).
  - **For You (B4):** the Crew Feed engine (`components/Crew.tsx:807`), with the "Why the top item scored" breakdown.
- Check what ttyld already serves first. Any missing feed is a ttyl-api change in the same PR, and app/src-tauri's checks run too.
- If the work is too big for one PR, it splits into Board A (Channels, Tasks) and Board B (Talk, For You).

**H8 · Light mode (S; H5, B5, C5).**
- Render each tab in the light theme and fix any token gaps.
- Only 3 `.light` rules exist today, and none of them target the crew views.

**H9 · Keys sheet (M; H6 / H12).**
- `?` opens the keys sheet.
- J and K move through lists.
- ⌥1–4 switch the Crew drawer's views. Its tabs have no key handler today (`components/Crew.tsx:1052-1058`).
- Every key follows D1 and D2, and `lib/keys.ts` stays the only key table.

## Phase 5: Captain cards

**K1 · The bounce, per D3 (S).**
- If the card wins, the bounce row becomes a card with "Give it to …" and "Pause it" (`components/RouterChat.tsx:190-212`).

**K2 · Stop a live consult (M; R2).**
- ttyld gets a way to cancel a consult.
- The app shows "Stop · esc" on the row of the mate being asked (`RouterChat.tsx:543-563`).
- Claude, Codex and ACP mates each need the cancel to reach their own turn.
- This is a ttyl-api change, so app/src-tauri's checks run too.

**K3 · The roster as an answer (S; R1).**
- The pinned "Mates" list (`components/RouterCards.tsx:33`) becomes the answer to "What is everyone on?".
- It shows when you ask, or the first time the panel opens.

**K4 · Talk on panels, per D4 (S).**

**K5 · New workspace, per D5 (S).**
- The crew line reads "from the default crew map" (`views/NewWorkspace.tsx:154`).
- The extra fields fold under "More".

## Phase 6: theme slots (E6)

**T1 · Slots in the palette (M).**
- `Palette` in `lib/theme.ts` gains five optional slots, each with a fallback:

| Slot | Fallback |
|---|---|
| Cursor | Accent |
| Cursor text | Ground |
| Streaming caret | Accent |
| Selection | Accent at 28% |
| Selected text | Unchanged |

- It also gains an optional set of 16 ANSI colours.
- `tokens()` emits `--cursor`, `--cursor-text`, `--caret`, `--selection` and `--selection-text`.

**T2 · Use the slots (M).**
- `views/TerminalView.tsx` passes the slots and the ANSI set to xterm. Today the selection is a fixed rgba, and dark themes get xterm's default colours.
- Add a `::selection` rule.
- The streaming caret (`styles.css:588-596`) and the input carets (`views/inline.css:23`, `:100`) read the new tokens.
- Look & feel gets the E6 rows and the "The theme's / ttyl default" switch.

**T3 · Imports keep everything (S).**
- `lib/theme-files.ts` reads the cursor, cursor text, selection and all 16 ANSI colours from Ghostty and iTerm. Today it keeps only bg, fg and accent (`:57`).
- Tests cover one Ghostty file and one iTerm file.

## Phase 7: Steering (S1–S6)

This phase follows `docs/CREW-STEERING.md` once D7 puts it on main.

**S0 · API.**
- ttyld gets `PATCH /v1/mates/{id}` for model, effort and permission, plus a crew-bounds API. Nothing for bounds exists in `crates/` today.
- It must work the same for Claude, Codex and ACP mates.
- It's a ttyl-api change, so app/src-tauri's checks run too.

**S1 · Mate wheel (frames S1, S2, S5).**
- A knob and rings on a mate's chip, opened with ⌘;.

**S2 · Crew bounds (frames S3, S6).**
- A bounds card and a pinned bar in the Captain chat, with Undo.
- A crew wheel.
- The Captain's chip shows effort and permission. Today it shows only "Fast model · Auto" (`components/RouterComposer.tsx:52`).

**S3 · The Captain steers (frame S4).**
- Steer lines with Undo and Pin.
- The "outside bounds" ask.
- The Captain chip on mate panels.

## Phase 8: smaller gaps

- **QCall:**
  - Sharing a file, with line pointers and PR or file chips on the stage.
  - Invite is still a stub (`views/Call.tsx:39`).
- **Voice:** a "Never / In a call / Always" choice for Speak replies (`views/VoiceSettings.tsx:161-164`).
- **Look & feel:** a full E1 preview for each theme, not only the active one (`views/LookAndFeel.tsx:253-265`).

## How each unit is checked

- Run the checks in `AGENTS.md` for the parts touched. A ttyl-api change also runs app/src-tauri's clippy and tests.
- Take screenshots of each frame the unit touches and compare them side by side with the artboard on the canvas.
- Units that change UI are also rendered in the light theme.
- Delete `._*` files on the exFAT drive before the checks.
- Never use port 1420.

## Sizes

S is up to a day, M is two to three days, and L is about a week.

| Phase | Units | Size |
|---|---|---|
| Quiet clean-up | Q1–Q6 | 2 M, 4 S |
| Captain rename | N1 | M |
| Project home | H0–H9 | 3 L, 3 M, 4 S |
| Captain cards | K1–K5 | 1 M, 4 S |
| Theme slots | T1–T3 | 2 M, 1 S |
| Steering | S0–S3 | 4 L |
