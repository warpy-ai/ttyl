# Projects phase 6: plan

Status: built. Every PR below merged on 2026-12-03 (#250 to #256), each
review-gated one after the owner's review. 6.6's review gate is still
open: nobody has tried it on a phone yet.

Goal: the owner sees and runs a project from the keyboard. A **project
view** shows the project's roster, its backlog and its sessions, and every
action in it has a key. A **session switcher** in each box lists the mate's
own sessions and the project's backlog, so moving a mate to other work
takes a few keys. **⌘1–⌘9** reach the current project's mates. ⌘K has an
entry for each new action. Then the **phone** gets the same project
screen. Design and decisions: [PROJECTS.md](PROJECTS.md), "Phases", 6, and
"The terminal model: clear and switch back".

Not in phase 6:
- the import follow-up: `POST /v1/import` starting the ACP agents again
  instead of reusing the scan's answers. It is a ttyld fix of its own,
  outside this plan.
- the mate's filler reply to each note on a pickup's brief path (5.4
  behavior)
- ⌘K "Propose a team…": phase 5 chose a proposal after import only
  (PROJECTS-PHASE-5.md, Questions, 5)
- moving a session back to the backlog by hand. `shelve` stays internal to
  undo.

## What the code says today

- **There is no project view.** The pieces live in different places:
  - The roster is the mate icons in the workspace row
    (`views/Workspaces.tsx`), with a lead crown and a context menu for
    invite, remove, lead, role, global, memory, journal and move.
  - Workspace settings show the mates as chips (`views/WorkspaceSettings.tsx`).
  - `lib/roster.ts` has the rules (`inRoster`, `guestIn`, `canInvite`,
    `leadOf`, `rosters`).
- **The backlog has no list of its own.** `useBacklog` (`lib/backlog.ts`)
  reads `GET /v1/workspaces/{n}/sessions?state=backlog&limit=500` and
  follows `session` events. Only ⌘K "Pick up from the backlog…" and its
  roster picker read it.
- **A project's other sessions have no UI.** The same endpoint pages any
  state (`?state=&before=&limit=`), but no client asks for one other than
  `backlog`.
- **The box has a session menu, not a switcher.** `SessionMenu`
  (`views/Box.tsx`) opens from the header's sessions chip or ⌘⇧S. It
  shows only when the mate has more than one session. It lists New
  session and the mate's saved sessions (⏎ resumes, → reassigns). It
  never shows the backlog.
- **⌘1–⌘9 reach global mate numbers.** `switchTo` (`lib/shortcuts.ts`)
  and the bar's `targetNumber` find the mate whose `number` is N in any
  project. With uncapped projects and persistent mates, numbers pass 9
  quickly and most mates have no key.
- **Shortcuts have no single table.** They are handled in
  `lib/shortcuts.ts` (window), `views/Bar.tsx` (bar, inbox, proposal
  card, route chip), `views/Box.tsx` (box) and each sheet. Some keys
  mean two things by scope: ⌘L focuses the bar and is "Later" in the
  inbox; plain ⌘E settles in the inbox. The documented table is
  `docs/SPEC.md`, "Shortcuts", kept by hand.
- **Prompts come back after ⌘K.** The bar's sub-prompts render as
  `reassigning && !palette`, `answering && !palette`, `moving && !palette`,
  `inbox && !palette` and `options.length > 0 && !palette`
  (`views/Bar.tsx`). Opening ⌘K only hides them, so their state survives
  and they mount again when it closes. Pickup alone clears itself
  (`otherPrompt`). The proposal card and the route chip aren't gated:
  the palette covers them.
- **The phone has sessions and runs, and no backlog.**
  - `SessionsSheet` (`ios/App/Views/RouteViews.swift`) lists a mate's
    sessions and runs with Reassign only.
  - The `Workspace` model (`TtylKit/Models.swift`) has no `lead`.
  - `Client.swift` has no resume, clear, pickup or project sessions.
  - ttyld's phone allowlist (`remote::allowed`, `crates/ttyld/src/remote.rs`)
    refuses those routes.
- **The browser demo** (`lib/demo.ts`) answers sessions, clear, resume,
  reassign, the backlog, pickup and `/v1/workspaces/:n/sessions?state=`.
  New views work in it before they meet a real ttyld. The iOS demo has
  runs and sessions but no backlog.

## The data shape

One model for the project, computed from what the app already holds. It
has no new endpoint.

```ts
// lib/project.ts
type ProjectModel = {
  n: number
  name: string
  roster: RosterRow[]   // own mates, then invited guests; the lead first
  backlog: SessionView[] // state 'backlog', newest last activity first
  sessions: SessionView[] // every other state, newest first, paged
}
type RosterRow = {
  mate: MateView
  key: number | null     // 1–9: its ⌘ key in this project (6.2)
  lead: boolean
  guest: boolean         // a global mate invited in
  session: SessionView | null // its current session
}
```

- `projectModel(workspace, mates, backlog, sessions)` is a pure function
  with its own tests. The project view, the switcher, ⌘1–⌘9 and the
  phone's screen read the same order from it, so the key a mate shows is
  the key that reaches it.
- **One prompt at a time over the bar.** The bar holds one
  `prompt: Prompt | null`, a union of `reassign`, `answer`, `move`,
  `pickup`, `inbox` and `options`. Opening a prompt replaces the one
  open. ⌘K closes it for good: it puts back what that prompt took from
  the field, as Esc would. The palette never covers a live prompt.
- **One table for keys.** `lib/keys.ts` lists every shortcut once:
  `{ id, keys, scope, label }`, with scope `window`, `bar`, `box`,
  `palette`, `inbox`, `sheet:<name>`. Handlers look up by id. Palette
  rows take their hint from it. Scopes nest: `window` holds the rest, and
  a sheet or the open stack is the innermost. An inner entry may reuse an
  outer key only by naming it (`shadows: 'focus-bar'`), as the inbox's
  ⌘L does today. A test fails on any other shared key, and when SPEC's
  table and `keys.ts` disagree.

## PRs in landing order

| PR | Change | Depends on | Touches |
| --- | --- | --- | --- |
| 6.0 | One prompt over the bar | trunk | `app/src/views/Bar.tsx`, `lib/prompt.ts` (new), `lib/prompt.test.ts` (new), `components/Proposal.tsx` |
| 6.1 | The key table | 6.0 | `app/src/lib/keys.ts` (new), `lib/keys.test.ts` (new), `lib/shortcuts.ts`, `lib/palette.ts`, `views/Bar.tsx`, `views/Box.tsx`, `views/Palette.tsx`, `views/Import.tsx`, `docs/SPEC.md` |
| 6.2 | ⌘1–⌘9 in the current project | 6.1 | `app/src/lib/project.ts` (new, roster order only), `lib/shortcuts.ts`, `lib/keys.ts`, `lib/palette.ts`, `views/Bar.tsx`, `views/Workspaces.tsx`, `lib/demo.ts`, `lib/i18n/pt-BR.ts`, `styles.css`, `docs/DESIGN.md`, `docs/SPEC.md`, `docs/PROJECTS.md` |
| 6.3 | The project view | 6.2 | `app/src/views/Project.tsx` (new), `views/Project.test.tsx` (new), `lib/project.ts`, `lib/keys.ts`, `lib/palette.ts`, `lib/bridge.ts`, `views/Window.tsx`, `views/Workspaces.tsx` (menu entry), `lib/demo.ts`, `lib/i18n/pt-BR.ts`, `styles.css`, `docs/DESIGN.md` |
| 6.4 | The session switcher | 6.2 | `app/src/views/Switcher.tsx` (new, replaces `SessionMenu`), `views/Box.tsx`, `lib/sessions.ts`, `lib/backlog.ts`, `lib/keys.ts`, `lib/palette.ts`, `lib/demo.ts`, `lib/i18n/pt-BR.ts`, `styles.css`, `docs/DESIGN.md` |
| 6.5 | The phone's API | trunk | `crates/ttyld/src/remote.rs`, `crates/ttyld/src/remote/tests.rs` or its test module, `ios/TtylKit/Sources/TtylKit/Client.swift`, `Models.swift`, `ios/TtylKit/Tests/TtylKitTests/*` |
| 6.6 | The phone's project screen | 6.3, 6.4, 6.5 | `ios/App/Views/ProjectScreen.swift` (new), `HomeView.swift`, `WorkspacesView.swift`, `RouteViews.swift` (`SessionsSheet`), `MateScreen.swift`, `ios/App/Demo.swift`, `DemoRoutes.swift`, `ios/App/Localizable.xcstrings` |

The queue:

| # | PR | Waits for | Why there |
| --- | --- | --- | --- |
| 1 | 6.0 | trunk | every later bar change lands on one prompt slot |
| 1 | 6.5 | trunk | ttyld and TtylKit only |
| 2 | 6.1 | 6.0 | rewires the bar's keys after 6.0 reshaped them |
| 3 | 6.2 | 6.1 | the first new keys go in the table |
| 4 | 6.3 | 6.2 | shows each mate's key; owns `lib/project.ts` past roster order |
| 4 | 6.4 | 6.2 | the box only; shares `keys.ts` and `palette.ts` rows with 6.3 |
| 5 | 6.6 | 6.3, 6.4, 6.5 | follows the Mac's design and needs the routes |

Rows with the same number run at once. 6.3 and 6.4 both add rows to
`keys.ts`, `palette.ts`, `demo.ts` and `pt-BR.ts`: those conflicts are
appends, resolved by keeping both blocks, as phase 5's pt-BR merges were.

Review-gated (the owner tries them before merge): **6.2** (what ⌘1–⌘9
reach), **6.3** (the project view), **6.4** (the switcher) and **6.6** (the
phone). 6.0 is a fix the owner asked for; its live box shows the old
bug gone. 6.1 changes no key. 6.5 has no client until 6.6.

Tauri shell checks: none of these PRs touches `crates/ttyl-api`. 6.5 adds
no field to it: `WorkspaceView.lead` already exists. If one does, it runs
the three `app/src-tauri` checks phase 5 lists.

Every live box runs the browser demo on a port other than 1420 first, then
a throwaway ttyld, never the owner's or `~/ttyl`:
`TTYL_DATA_DIR=/tmp/t6/d`, `TTYL_PROFILES_DIR=/tmp/t6/p`,
`TTYL_MEMORY_DIR=/tmp/t6/m`, `TTYL_SOCKET=/tmp/t6/s.sock`,
`TTYL_SECRETS=file`, `TTYL_AGENT_MODELS=off`, `TTYL_SCAN_SKIP=opencode`,
`TTYL_SCAN_ALLOW=/tmp/t6/r`. The browser demo has no ttyld behind it, so
against ttyld a box posts the bodies the view sends, as 5.5 did. Stop any
Vite server afterwards. A box that makes agent sessions under `/tmp/t6`
moves what names `/tmp/t6` in the agents' homes to the Trash, as phase 5
lists.

## 6.0 One prompt over the bar

- [x] Depends on: trunk.
- [x] Edits: the files in the table.
  `components/Proposal.tsx` needed no change. Shipped in #251.
- [x] Builds:
  - `Prompt`, the union in "The data shape", and `lib/prompt.ts` with
    `open(prompt, next)` and `close(prompt)`: what a prompt took from
    the field and what closing it gives back.
  - The bar's five flags and pickup's `otherPrompt` become one
    `prompt` state. Each render reads `prompt.kind`.
  - ⌘K closes the open prompt as Esc does, then opens the palette.
  - The proposal card and the route chip don't render while the palette
    is open. Their data stays; they show again when it closes, since they
    belong to the project, not to a key press.
- [x] Result: a reassign, answer, move, pickup or inbox prompt open when
  ⌘K is pressed is gone after the palette closes, and the field holds
  what it held before the prompt opened.
- [x] Unit (`lib/prompt.test.ts`): opening each kind over each other kind
  leaves one; ⌘K closes each kind and gives back its field; Esc and ⌘K
  give the same field.
- [x] Live, in the demo, keyboard only: open ⌘R reassign on a routed
  message, press ⌘K, Esc. It passes when no roster shows. Repeat with
  the proposal's ⌘R, the session reassign, ⌘K "Pick up from the
  backlog…" and the ⌘0 stack. Then on trunk, the same steps show the
  prompt back (the bug, recorded before the fix).
  Measured 2026-12-03 in the demo. Chromium closes a roster when its
  focused field is removed, which hid the bug for the rosters there;
  blocking that blur, as WebKit behaves, brought each one back on main (⌘R
  reassign, the proposal's Give to, the session move, the @ menu), and the
  ⌘0 stack came back even without it. On the branch none came back.
- [x] Perf: n/a. A state change in one component.

## 6.1 The key table

- [x] Depends on: 6.0.
- [x] Edits: the files in the table.
  Also `views/Window.tsx`, `SessionPane.tsx`, `Huddle.tsx`, `Manage.tsx`,
  `Onboarding.tsx`, `lib/routing.ts`, `lib/asks.ts`, `app/src/keys-
  spec.ts` and `app/package.json`; `lib/shortcuts.test.ts` went. Shipped
  in #252.
- [x] Builds:
  - `lib/keys.ts` with every shortcut ttyl has today, by scope, as in
    "The data shape". Each handler in `shortcuts.ts`, `Bar.tsx`,
    `Box.tsx`, `Palette.tsx` and `Import.tsx` matches by id through one
    `matches(event, id)`.
  - Palette rows take their shortcut hint from the table, not from a
    string beside the row.
  - A generator, `bun run keys:spec`, writes SPEC's "Shortcuts" table
    from `keys.ts`. The test fails when the committed table differs.
- [x] Result: no key changes. Every shortcut is in one file, and a
  clash is a test failure.
- [x] Unit (`lib/keys.test.ts`): no two entries in nested scopes share
  keys unless the inner one names what it shadows (today's inbox ⌘L and
  ⌘E get that mark); every palette
  action with a key shows it; SPEC's table equals the generator's output;
  each entry's handler fires for its keys in a happy-dom event test, per
  scope.
- [x] Live, in the demo: press each key in SPEC's table once. It passes
  when each does what SPEC says, as on trunk.
  Measured 2026-12-03: the same 51 key presses in the demo on the branch
  and on main ended in the same state after every step. ⌘⇧V and the
  huddle's Esc are covered by unit tests only. Modifiers now match exactly
  (⌘⇧N no longer acts as ⌘N).
- [x] Perf: n/a. A lookup per key press.

## 6.2 ⌘1–⌘9 in the current project

Question 1 decided what this PR builds:

- [x] Depends on: 6.1.
- [x] Edits: the files in the table.
- [x] Builds:
  - `lib/project.ts`'s roster order: the lead, then the project's own
    mates by number, then invited guests by number. Its first nine get
    keys 1–9.
  - ⌘1–⌘9 (window and bar) reach the current project's mate with that
    key, open its box and target it. The current project is
    `stage.workspace`. A key with no mate does nothing and says so in the
    bar's note.
  - Holding ⌘ for 400 ms shows each key over its icon in the current
    project, like a tab bar's hints. The icon's corner keeps the mate's
    number: `#3`, `@name` and the inbox still name mates by number.
  - ⌘K "Talk to {name}" shows the new key. ⌘⌥1–9 switch to project 1–9
    (`/workspace n`).
  - Drafts follow the mate, not the key, as today.
  - DESIGN.md, SPEC.md and PROJECTS.md's open question say what the keys
    reach.
- [x] Result: in any project, ⌘1 is its lead and ⌘2–⌘9 its other mates,
  whatever their numbers.
- [x] Unit: the roster order (lead first, own before guests, archived
  and helpers left out, a tenth mate gets no key); ⌘N in project 2
  reaches project 2's Nth mate and never project 1's; ⌘⌥N switches
  project; the hint overlay shows after the hold and hides on release.
- [x] Live, in the demo: two projects, project 2's mates numbered 4, 7
  and 12 with 7 as lead. In project 2, ⌘1 opens 7, ⌘3 opens 12, ⌘4 does
  nothing and says so. Holding ⌘ shows 1, 2 and 3 over those icons. ⌘⌥1
  switches to project 1, where ⌘1 is its lead. Then against the throwaway
  ttyld, after `PATCH` makes another mate lead, ⌘1 follows.
  Measured 2026-12-03 in the demo (⌥⌘2, ⌘1 to #7, ⌘3 to #12, ⌘4 says no
  mate, the hold shows ⌘1–⌘3, ⌥⌘1 then ⌘1 to #1), and against a throwaway
  ttyld where `PATCH /v1/workspaces/2 {lead}` moved ⌘1 each time. The
  rosters' bare 1–9 also pick by the project key. Shipped in #253.
- [x] Perf: n/a.
- [x] Review gate: the owner uses ⌘1–⌘9 across two projects.
  The owner reviewed it from screenshots of the demo run and merged it.

## 6.3 The project view

Question 2 decided where it lives, a sheet:

- [x] Depends on: 6.2.
- [x] Edits: the files in the table.
- [x] Builds:
  - `views/Project.tsx`, a [sheet](DESIGN.md#sheets) for the current
    project. ⌘P opens it, as do ⌘K "Open {project}" (any project, found
    by name) and "Open project" in a workspace number's menu. Esc closes
    it.
  - Its header: the project's name, folders and three counts. Below,
    three columns: **Roster**, **Backlog**, **Sessions**.
    - **Roster**: each `RosterRow` with its key, glyph, `#N name`, role,
      agent, a lead crown or "guest", and its current session's title.
    - **Backlog**: each backlog session with its agent's mark, title,
      folder when it isn't the project's first, and last activity.
      "gone" in amber when its folder is.
    - **Sessions**: the project's other sessions, newest first, with
      the mate that holds it, its state and age. It pages with
      `?before=` as the list scrolls.
  - **Keys.** ⇥ and ⇧⇥ move between columns. ↑↓ move. Typing filters
    the column (every word must match the title, agent or mate).
    - Roster: ⏎ opens the box and closes the sheet. ⌘⇧L makes the mate
      lead. ⌘I invites a global mate (a picker of global mates).
      ⌘⌫ removes a guest. ⌘N starts a new mate here.
    - Backlog: ⏎ opens the roster picker (1–9 or a name) and picks up
      with `POST /v1/sessions/{id}/pickup`. 1–9 straight from the list
      pick up to that key's mate.
    - Sessions: ⏎ opens the session in its mate's box, resuming it if
      it isn't the current one (`POST /v1/mates/{id}/sessions/{sid}/resume`).
      ⌘R reassigns it (`POST /v1/sessions/{id}/reassign`).
  - The view follows `session`, `workspace` and `mate` events: a pickup
    moves the row from Backlog to Sessions while the sheet is open.
  - `lib/project.ts`'s `projectModel`, and the demo answers each call.
  - DESIGN.md gets a "Project view" section.
- [x] Result: one key shows the whole project, and every row's action
  runs from the keyboard.
- [x] Unit: `projectModel` (order, guests, the lead first, the backlog
  by last activity, a session leaving the backlog on its event); the
  view (happy-dom): ⇥ moves columns, typing filters, ⏎ in Backlog then
  2 sends the pickup body for the second mate, ⏎ in Sessions sends the
  resume, ⌘R opens the reassign roster; each key is in `keys.ts`.
- [x] Live: keyboard only, in the demo, then against a throwaway ttyld
  with `/tmp/t6/r3` imported (one Claude session, from `claude -p` in
  that folder) and two mates. It passes when ⌘P shows both mates and
  the backlog row; ⇥ ⏎ 2 picks it up and the row moves to Sessions
  while the sheet is open; ⏎ on it opens that mate's box in the session;
  ⌘K "Open" plus the project's name opens the view for another project.
  Measured 2026-12-03 in the demo, and with the real sheet (under happy-
  dom) against a throwaway ttyld with two imported `claude -p` sessions: ⇥
  ⏎ 2 got 200 and ttyld's events moved the row to Sessions with the sheet
  open. A review found typing straight after ⇥ landed in the previous
  column; fixed in the same PR. Shipped in #255.
- [x] Perf: the sheet's first paint after ⌘P with 500 backlog and 500
  other sessions in the demo. The baseline is trunk's ⌘K "Pick up from
  the backlog…" list with the same 500, measured first. It fails above
  the baseline plus 50 ms, or above 100 ms. A filter keystroke fails
  above 16 ms.
  Measured back to back in one tab: trunk's ⌘K backlog list with 503 rows
  took 63–70 ms; ⌘P with 500 backlog and 500 other sessions took 26–72 ms,
  median about 29, after the columns began rendering a window of rows.
  Filter keystrokes peaked at 15.7 ms.
- [x] Review gate: the owner runs a project from the view.
  The owner reviewed it from screenshots and merged it.

## 6.4 The session switcher

Question 3 decided what it lists:

- [x] Depends on: 6.2.
- [x] Edits: the files in the table.
- [x] Builds:
  - `views/Switcher.tsx` replaces `SessionMenu`. ⌘⇧S or the header's
    session chip opens it under the header, as wide as the box. The chip
    shows for every mate, with its current session's title.
  - It lists three groups, typed to filter:
    1. **New session** (`/clear`).
    2. **This mate's sessions**, newest first, the current one marked.
       ⏎ resumes. → reassigns, as today.
    3. **From the backlog**: the project's backlog, newest first. ⏎
       picks it up into this mate. The line in the box is 5.4's.
  - ⇥ jumps between groups. Esc closes. The input bar takes the keyboard
    after any action.
  - ⌘K "Switch {name}'s session…" opens it on that mate's box.
- [x] Result: from a mate's box, three keys move it to an older session
  or to a backlog session.
- [x] Unit: the groups and their order; the filter; ⏎ on each group sends
  `clear`, `resume` or `pickup` with this mate's id; the chip shows with
  one session; the current session can't be resumed again.
- [x] Live: keyboard only, in the demo, then against the throwaway ttyld
  of 6.3. It passes when ⌘⇧S lists the mate's two sessions and the
  backlog row; typing part of the backlog title and ⏎ picks it up, the
  box shows the pickup line, and the mate quotes the session's first
  question; ⌘⇧S then ⏎ on the older session resumes it.
  Measured 2026-12-03 in the demo, and against a throwaway ttyld with one
  imported `claude -p` session: after the switcher's pickup body, the mate
  quoted the session's first question word for word. A review found two
  issues (the start row from ⌘K on a closed box; a pickup on the Terminal
  tab not showing Stream); both fixed in the same PR. ⌘K "Switch {name}'s
  session…" now opens on a closed box. Shipped in #254.
- [x] Perf: the switcher's first paint after ⌘⇧S with 200 own sessions and
  500 backlog sessions in the demo. The baseline is trunk's `SessionMenu`
  with 200 sessions, measured first. It fails above the baseline plus 30
  ms.
  Median of 21 runs: trunk's `SessionMenu` with 200 sessions 27.8 ms; the
  switcher with 200 own and 500 backlog sessions 14.9 ms, rendering the
  first 60 rows plus those near the selection.
- [x] Review gate: the owner switches a mate's session and picks one up
  from the box.
  The owner reviewed it from screenshots and merged it.

## 6.5 The phone's API

- [x] Depends on: trunk.
- [x] Edits: the files in the table.
  Also `docs/SPEC.md`'s allowlist paragraph. Shipped in #250.
- [x] Builds:
  - `remote::allowed` lets the phone call
    `GET /v1/workspaces/{n}/sessions`, `POST /v1/sessions/{id}/pickup`,
    `POST /v1/mates/{id}/clear` and
    `POST /v1/mates/{id}/sessions/{sid}/resume`. Nothing else is added.
  - TtylKit: `Workspace.lead` (`SessionState.backlog` and
    `SessionView.imported` are already there from phase 5), and `Client`
    methods `projectSessions(n:state:before:limit:)`,
    `pickUp(session:mate:)`, `clear(mate:)` and `resume(mate:session:)`.
- [x] Result: the phone can read a project's backlog and sessions, pick
  one up, clear and resume.
- [x] Unit: `remote::allowed` accepts the four routes and still refuses
  their neighbours (`POST /v1/import`, `GET /v1/import/candidates`);
  TtylKit decodes a backlog `SessionView` and a workspace's `lead`, and
  each method builds its request.
- [x] Live: a throwaway ttyld with remote access on and a paired test
  token. It passes when `curl` with that token gets 200 from each of
  the four routes and 403 from `POST /v1/import`.
  Measured 2026-12-03 with a stand-in `tailscale`: the sessions list
  answered 200; the pickup, clear and resume reached their handlers and
  answered their own 404s (no such mate or session); `POST /v1/import` and
  `GET /v1/import/candidates` answered 403.
- [x] Perf: n/a.

## 6.6 The phone's project screen

- [x] Depends on: 6.3, 6.4, 6.5.
- [x] Edits: the files in the table.
  Also `ios/App/AppModel.swift`, `ios/TtylKit/Sources/TtylKit/Board.swift`
  and `Project.swift`, `app/src/lib/project-roster.json` (the order both
  tests read), `app/src/lib/project.test.ts` and
  `.github/workflows/ci.yml`. Shipped in #256.
- [x] Builds:
  - `ProjectScreen`: from a project in `WorkspacesView` or the
    honeycomb's project title. Three sections in one list: Roster (lead
    first, guests marked), Backlog (agent mark, title, age), Sessions.
    A backlog row's swipe or menu picks it up with a mate. A session
    row opens its mate's screen.
  - `SessionsSheet` gains New session and Resume, beside Reassign, and a
    "From the backlog" section that picks up into this mate, as 6.4 does
    on the Mac.
  - Strings in `Localizable.xcstrings` with pt-BR. The demo has a
    backlog.
  - It keeps the Motion set and the dithered honeycomb as they are.
- [x] Result: the phone shows a project and moves work as the Mac does.
- [x] Unit (`swift test`): the screen's model orders the roster as
  `lib/project.ts` does (a shared fixture); a pickup and a resume call
  the client with the right ids.
- [x] Live: the iOS simulator in `-demo`, then against the throwaway
  ttyld over the phone route. It passes when the project screen lists
  the backlog row, a pickup moves it to Sessions, and the mate's screen
  shows the pickup chip. The simulator needs the installed iOS SDK; if it
  is still missing, the box says so and the CI iPhone job stands in.
  Measured 2026-12-03. `xcodebuild` stops here without the iOS 26.2
  runtime, so the app was compiled by hand against the 26.2 SDK and run on
  the iOS 17.5 simulator in `-demo`: the swipe, the picker (lead first),
  the row moving to Sessions, the mate's pickup line, and the sheet's New
  session, Resume and From the backlog. TtylKit's client did the pickup,
  clear and resume against a throwaway ttyld over the phone route. The
  real app paired to a ttyld was not run. CI's iPhone job built and tested
  it.
- [x] Perf: n/a. Lists of up to 500 rows in `List`.
- [ ] Review gate: the owner picks up a backlog session from the phone.
  Not done. The owner merged #256 on CI, the simulator run and the
  screenshots, before trying it on a phone.

## Questions for the owner

Product calls no run can settle. The owner took every default on
2026-12-03, after the sketches at
https://claude.ai/artifact/GZsDjzVj7Fem4GkHXQU5Co. Each answer below is
the decision; the other choices are kept for the record.

1. **What ⌘1–⌘9 reach.** Decided: the current project's roster, lead
   first, then its own mates by number, then invited guests. Holding ⌘
   shows the keys. The other choices are the running sessions in any
   project, or keeping global mate numbers 1–9 as today.
2. **Where the project view lives.** Decided: a sheet on ⌘P, like the
   import sheet, with three columns. It covers the boxes while open. The
   other choice is a column on the right beside the boxes, like the ⌘B
   inbox on the left, so the backlog shows while you talk.
3. **What the box's switcher lists.** Decided: this mate's sessions and
   the project's backlog. The other choice adds other mates' sessions,
   where ⏎ would reassign them to this mate. The project view already
   does that with ⌘R.
4. **The phone's scope.** Decided: the project screen with pickup,
   clear and resume. The other choice is a read-only backlog on the
   phone.

## Unproven

- **The 100 ms first paint with 1,000 rows.** No list in the app has
  that many rows today. 6.3 measures it; if it fails, the columns
  render a window of rows.
- **⌘P and ⌘⌥1–9.** No handler in the app or the Tauri shell uses them
  today. A system or input method binding on the owner's Mac is
  unchecked.
- **Holding ⌘ to show keys** may flash during ordinary ⌘ shortcuts. The
  400 ms hold is a guess; 6.2's review decides.
- **The iOS build.** The iOS 26.2 SDK isn't installed here, so phase 5's
  phone changes were checked by `swift test` and CI only. 6.6's live box
  needs the simulator.

## Left open

Found while building phase 6, outside its PRs.

Fixed after the phase:
- ⌘⇧S straight after ⌘1 did nothing, since ⌘1 leaves the keyboard in the
  input bar. ⌘⇧S in the bar now opens the addressed mate's switcher
  (#260).
- ⌘K "Archive {name}…" and "Edit role" on a closed box: the ask now waits
  for the box, and the box shows its conversation. Boxes now open on
  their conversation rather than a terminal (#260).
- A box header's name drew under its chips and tabs, and its buttons ran
  past the box, in narrow boxes. The name now truncates, the chips clip,
  and narrow headers show tab icons only (#259).
- `POST /v1/import` started the ACP agents again instead of reusing the
  scan's answers (from phase 5). The import now takes the latest scan
  round's lists when it is still asking or began in the last 10 minutes
  (#258).

Still open:
- ⌘J marks the box focused but leaves the caret in the input bar, so
  arrows and Space still go to the bar. SPEC says ⌘J moves the keyboard
  to the box.
- Boxes don't re-tile when the window is resized: boxes opened at 800
  pixels stay in two columns at 1100.
- At 680 pixels, the queued-messages strip above the input bar runs past
  the window's edges.
- On a pickup's brief path, the mate answers each waiting note with its
  own filler line (from phase 5, 5.4).
- 6.6's review gate: nobody has tried the phone's project screen on a
  phone.
