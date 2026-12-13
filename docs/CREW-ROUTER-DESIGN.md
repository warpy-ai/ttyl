# Crew and router chat: design brief

This brief is for an agent that will build the Crew views and the router chat
in the desktop app. It records what the design shows, where each part lives
and which choices are still open. The designs are the source of truth. This
file says what they mean.

## Sources

- **Frame images:** `docs/designs/crew-router/`, one PNG per frame at real
  size. Each frame name in the tables below links to its image. Open these
  first. The canvas needs a claude.ai sign-in that agents may not have.
  R5, the icon sheet, is rendered at 2x so the 12px icons stay readable.
- Design canvas: https://claude.ai/artifact/PiY9wMmKbRhTSZAAzfM4Mu
  - The **Crew** page has frames C1–C12 (`#page-crew`).
  - The **Router** page has frames R1–R7 and R6b (`#page-router`).
  - The **Quiet** page holds the shipped look that every new view must use.
    Its frames are in `docs/designs/quiet/` (see Part 0).
- If you have the claude-artifacts tools, you can also read a frame's HTML
  with `list_files`, then `read_file` on `project/<Frame>.dc.html`. Each frame
  is static HTML at real size, 1440×900 unless noted.
- Runtime epic: GitHub #552. Crew visualization issues: #587, #588 and #589.
- What has already shipped: `docs/crew.md`, covering the map file, the
  `crew` flag, `ttyl crew baseline` and `ttyl crew debug`.
- App code:
  - `app/src/components/Crew.tsx` and `app/src/lib/crew.ts`: the side-panel
    Crew tab, with Graph, Lanes and Stream.
  - `app/src/views/RouterSettings.tsx`: Settings › Router.
  - `app/src/lib/routing.ts`: who a message goes to.
  - `app/src/lib/keys.ts`: every shortcut.
  - `app/src/lib/theme.ts`: the theme tokens. The site keeps a copy, so run
    `bun run sync:theme` in `site/` after any change to it.

## Product rules that apply to all of it

- **Multi-agent first.** Every view works the same for Claude, Codex and ACP
  mates. Show the agent label where the designs show it. Never build a
  feature for Claude only.
- **Quiet look.** Use the theme tokens and never hard-code a hex value. The
  palette below is for reading the frames only.
  - Surfaces: ground #0E0E10, card #161618, chip #1F1F22, hover #2A2A2E,
    line #26262A.
  - Text: ink #F2F2F4, body #D4D4D8, muted #8E8E94, faint #55555B.
  - Signals:

    | Signal | Dark    | Light   |
    | ------ | ------- | ------- |
    | blue   | #6CB4FF | #1F6FD1 |
    | amber  | #FFB020 | #A86400 |
    | red    | #FF6B5E | #C2413B |
    | green  | #5FD3A7 | #16845C |

  - Each view needs a light-theme version. C11 and R7 show how.
- **Keyboard first.** Every new surface needs a shortcut and a ⌘K palette row.
- **Everything visible is translated.** Add each string to `app/src/lib/i18n`,
  with pt-BR included.
- **No telemetry.**

## Part 0: The Quiet look (shipped)

The Quiet page of the canvas is the look the app shipped in #628 to #632.
New views follow it. Its frames are in `docs/designs/quiet/`, one PNG per
frame at real size, in canvas order:

| Frame |
| ----- |
| [E1 · Quiet cards, input inline](designs/quiet/QuietRest.png) |
| [E2 · Typing inline, scrolling back](designs/quiet/QuietTyping.png) |
| [E4 · ⌘K workspace bar, panel style](designs/quiet/QuietWorkspace.png) |
| [B · Seamless splits](designs/quiet/QSeamless.png) |
| [E3 · Quiet dark palette](designs/quiet/QuietPalette.png) (1100×1000) |
| [Panel · Views and side panel](designs/quiet/QViews.png) |
| [Special panel · Shared browser](designs/quiet/QBrowser.png) |
| [Mode · @call](designs/quiet/QCall.png) |
| [Components · Reused in a panel](designs/quiet/QParts.png) |
| [Component · Task list](designs/quiet/QTaskList.png) (1440×1050) |
| [Reply text · Today vs proposed](designs/quiet/QReplyCompare.png) (1440×1100) |
| [Reply text · Every block](designs/quiet/QReplyBlocks.png) (1440×1320) |
| [Reply text · Type and indentation](designs/quiet/QReplyType.png) (1100×1000) |
| [Settings · Look & feel](designs/quiet/QThemes.png) (1100×1450) |
| [Settings · General](designs/quiet/QSetGeneral.png) (1100×1010) |
| [Settings · Workspaces](designs/quiet/QSetWorkspaces.png) (1100×900) |
| [Settings · Apps](designs/quiet/QSetApps.png) (1100×900) |
| [Settings · Skills](designs/quiet/QSetSkills.png) (1100×900) |
| [Settings · Routines](designs/quiet/QSetRoutines.png) (1100×1120) |
| [Routines · New from a mate or a workspace](designs/quiet/QRoutineNew.png) (1100×970) |
| [Settings · Artifacts](designs/quiet/QSetArtifacts.png) (1100×900) |
| [Settings · Profiles](designs/quiet/QSetProfiles.png) (1100×900) |
| [Settings · Voice & alerts](designs/quiet/QSetVoice.png) (1100×900) |
| [Settings · Router](designs/quiet/QSetRouter.png) (1100×900) |
| [Settings · Phone](designs/quiet/QSetPhone.png) (1100×900) |
| [Settings · About](designs/quiet/QSetAbout.png) (1100×900) |
| [Quiet themes · Tokens, all 19](designs/quiet/QuietThemesTokens.png) (1440×1240) |
| [Quiet themes · Previews as E1](designs/quiet/QuietThemesPreviews.png) (1440×1560) |
| [Quiet themes · Before and after](designs/quiet/QuietThemesBeforeAfter.png) (1440×720) |

The app is the source of truth where it differs from a frame. The PRs
changed a few details during review.

## Part 1: Crew views (Crew page)

These views show the runtime from #552:
- a map of stages, edges and guards
- stage queues with leased claims
- an event log
- a feed for each mate

| Frame | What it is |
| ----- | ---------- |
| [C1 Crew tab, graph](designs/crew-router/C1CrewGraph.png) | Side-panel tab. Stages run top to bottom and runs are dots. Guarded edges are dashed. The open stage lists its mates and its queue in drain order: rework, then needs, then new. |
| [C2 Crew, full view](designs/crew-router/C2CrewFull.png) | Crew fills the main area. It shows the map with every edge rule. The selected run's path through the map shows on the right. |
| [C3 Lanes per mate](designs/crew-router/C3CrewLanes.png) | A row for each mate and a sub-row for each session lane. A running lane holds a claim and a slot. A parked lane is dashed. Ticks mark handoffs, asks, merges and CI. It also shows a lane limit and a file clash. |
| [C4 Stream](designs/crew-router/C4CrewStream.png) | The event log, newest first and grouped by minute. Filters cover mate, kind and run, and the log tails live. |
| [C5 Feed for one mate](designs/crew-router/C5CrewFeed.png) | What one mate is told: urgent items now, a digest at its next turn with scores and a one-line why, and what was held back with the reason. **Parked until ttyld stores evals scores.** |
| [C6 Run detail, 1440×1000](designs/crew-router/C6RunDetail.png) | One run from triage to merge: stages with times and agents, guard checks, the bounce back from review, claim epochs and rubric scores. |
| [C7 Router chat](designs/crew-router/C7RouterChat.png) | The router as foreman of the workspace. **Replaced by Part 2.** Build the router from R1–R7. |
| [C8 Settings › Crew map, 1100×900](designs/crew-router/C8MapView.png) | Each stage with its mates, a live running count, queued squares and where it hands work next. |
| [C9 Settings › map editor, 1440×1200](designs/crew-router/C9MapEditor.png) | Edits one stage: its role, ordered edges with `when` and `guard`, split rules, the bounce limit and **Stuck after** (`stuck_after:` in the file: 30m, 1h, 4h or off). It shows an inline guard error, with the raw file beside it. |
| [C10 Crew tab states](designs/crew-router/C10CrewStates.png) | The tab when Crew is off for this project, when there are no runs yet, when ttyld can't be reached and when the map has problems. |
| [C11](designs/crew-router/C11CrewGraphLight.png) | C1 in the light theme. |
| [C12 Routine sent to a stage, 1100×900](designs/crew-router/C12RoutineStage.png) | The routine sheet gets **Send to**: a mate (as today), a stage of the map, or the router. A stage target puts each run in that stage's queue, where any free mate with the role takes it. Settings › Routines shows each routine's target on its row. |

Graph, Lanes and Stream already exist in `Crew.tsx`. Match them to C1, C3 and
C4 before you add the other frames. The runtime rules in `docs/crew.md`
decide the behaviour:
- **Edges:** the first edge whose `when` holds wins.
- **Limits are not guards:** `guard:` is only a condition on a map edge.
- **Map errors:** a broken map falls back to the default map and never
  blocks a run.

## Part 2: The router's own chat (Router page)

Users can talk to the whole workspace through the router. A workspace can
also choose **Router only**, which makes the router the only chat.

| Frame | What it is |
| ----- | ---------- |
| [R1 Router panel](designs/crew-router/R1RouterPanel.png) | The router gets its own panel, 452px wide and pinned leftmost. Its mark is a round grey glyph, never a mate tile, and it never takes a mate hue. In the example, the router delegates work to eng with live status, asks review a question and answers "Per review". Eng's and review's panels show the same talk from their side. |
| [R2 Router only](designs/crew-router/R2RouterOnly.png) | The router chat is the only chat. The mates shrink to a 280px rail that shows: "Talking now" (who the router is talking to this second), each mate with its agent and state, and how many runs sit in each stage. Space on a rail row peeks into that mate. |
| [R3 Router messages, 1440×1260](designs/crew-router/R3RouterMessages.png) | Every kind of router message at real size: <ul><li>a delegation whose status updates in place (see "Progress in the router chat" below)</li><li>a stage with no free mate: a proposal card to start one, with Claude, Codex or ACP and a profile, plus Send to another mate and Not now</li><li>a run stuck in one stage past its `stuck_after`, with Peek, Nudge and Release to the queue</li><li>an answer that says whose it is ("Per review")</li><li>a relayed ask, in amber</li><li>a merge card</li><li>a blocked fanout with Retry, Continue without and Cancel</li><li>one-line notes for finished runs and a bouncing run</li><li>an inline peek into a mate's panel, with a reply field, without leaving the router</li></ul> |
| [R4 Talk icons on mate panels](designs/crew-router/R4TalkOnPanels.png) | How mate-to-mate talk shows on four panels: <ul><li>The header shows live talk only, at most 2 chips.</li><li>A strip under the header keeps the last 4.</li><li>Notes sit inline in the message column.</li><li>Hovering one end of a conversation outlines the other end.</li></ul> |
| [R5 Icon sheet, 1440×1240](designs/crew-router/R5TalkIcons.png) | The icon family. It shows 15 glyphs at 12, 14 and 16 px, in dark and light, with four states and the rule for outgoing and incoming chips. |
| [R6 Settings › Chat with, 1100×900](designs/crew-router/R6SetChatWith.png) | Workspace settings › General: **Mates and router** or **Router only**, plus a **Talk on panels** switch. |
| [R6b New workspace, 1100×760](designs/crew-router/R6bNewWorkspace.png) | The same choice, made compact for creating a workspace. It has a small drawing of each mode. |
| [R7](designs/crew-router/R7RouterPanelLight.png) | R1 in the light theme. |

### What reaches the owner in the router chat

These rules settle the gaps between the designs and the crew-map plan.

- **Progress in the router chat:** status lives on the delegation row and
  updates in place. The router never posts a message about progress. When the
  run ends, the row turns into the one-line finish note.
- **A stage with no free mate:** the router posts a proposal card when runs
  wait in a stage that has no free mate with its role.
  - The card picks the agent (Claude, Codex or ACP) and the profile, which
    defaults to the stage's role.
  - Its buttons are Start, Send to another mate and Not now.
  - Not now keeps the runs queued. The router asks again for that stage only
    when the wait doubles.
- **A run stuck in one stage:** each stage has `stuck_after:` in the map,
  1h by default, or off. Past it, the router posts one amber line naming the
  mate that holds the claim and when it was last active.
  - Its buttons are Peek, Nudge and Release to the queue.
  - Release ends the claim and puts the run at the front of the stage's queue.
  - Stuck (no movement) and Bouncing (a loop past the bounce limit) are
    different notes.
- **Routines:** a routine's target is a mate, a stage or the router (C12).

### Talk icons (R5)

All glyphs are line icons on a 24×24 viewBox, with no fill and round caps
and joins.
- **Router mark:** the router glyph, white, inside a round chip of #2A2A2E
  (hover).
- **Chip:** 22px high and fully round, on the chip colour. It holds the
  glyph, then an arrow, then the other party.
- **Direction:** a chip names the other party with an arrow, "→ review" for
  outgoing and "← eng-2" for incoming. Glyphs are never mirrored.
- **Pairs:** a hovered or linked pair gets a 1px blue inset outline.
- **States:**
  - Each state sets the glyph's colour.
  - Every state except done adds a 5px dot at the top right.

| State   | Colour | Dot              |
| ------- | ------ | ---------------- |
| live    | blue   | solid, with a soft halo |
| waiting | amber  | hollow ring      |
| failed  | red    | solid            |
| done    | muted  | none             |

| Kind | Label on a panel | Meaning | SVG path |
| ---- | ---------------- | ------- | -------- |
| router | Router | The workspace router. | `M6 4a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4M18 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4M8 6c5 0 4 6 8 6M8 18c5 0 4-6 8-6` |
| delegate | Delegated | The router put a task in this mate's stage, and the mate picked it up. | `M5 4v6a4 4 0 0 0 4 4h11M16 10l4 4-4 4` |
| handoff | Handoff | A run moved between mates. | `M4 6v12M8 12h12M16 8l4 4-4 4` |
| consult | Consult | A mate or the router asked another mate a question. | bubble + `M9.8 9.3a2.3 2.3 0 0 1 4.4.9c0 1.5-2.2 1.8-2.2 3.1M12 16.2h.01` |
| answer | Answered | The consulted mate replied, and the asker quotes it by name. | bubble + `M8.5 10h7M8.5 13.5h4.5` |
| read_box | Read box | A mate is reading another mate's messages. | `M12 7c-1.6-1.7-4.2-2.5-9-2.5v13c4.8 0 7.4.8 9 2.5 1.6-1.7 4.2-2.5 9-2.5v-13c-4.8 0-7.4.8-9 2.5zM12 7v13` |
| recall | Recall | Searched everyone's memory. Each hit names its mate. | `M4 11a7 7 0 1 0 14 0 7 7 0 1 0-14 0M20.5 20.5 16 16M11 7.5V11l2.5 1.5` |
| helper | Helper | A child mate started for a slice of the work. | `M4 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M7 10v3a4 4 0 0 0 4 4h3M15 14h5v6h-5z` |
| ask | Ask | A question nobody in the crew can answer. It needs you. | bubble + `M12 7.5v4.5M12 15.6h.01` |
| merge | Merge card | A PR is approved and green, and waits for your yes. | `M6 3.5a2 2 0 1 0 0 4 2 2 0 1 0 0-4M18 16.5a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 7.5v13M6 9c0 5 4 9.5 10 9.5` |
| fanout | Fanout | A run split into slices that a merge step needs. | `M12 3v5M12 8c0 3.5-7 3-7 8.5M12 8v8.5M12 8c0 3.5 7 3 7 8.5M5 20.5h.01M12 20.5h.01M19 20.5h.01` |
| done | Finished | A run reached Done: the PR merged or the answer was given. | `M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 12.5l2.7 2.7L16 9.5` |
| bounce | Bouncing | A run went from implement to review and back, past its limit. | `M4 8h14M15 5l3 3-3 3M20 16H6M9 13l-3 3 3 3` |
| propose | New mate | A stage has no free mate, so the router proposes one. | `M6 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M3 20a7 7 0 0 1 12.5-4.3M18.5 14v6M15.5 17h6` |
| stuck | Stuck | A run sat in one stage past its `stuck_after` limit. | `M6 3h12M6 21h12M7.5 3c0 4.5 4.5 6 4.5 9s-4.5 4.5-4.5 9M16.5 3c0 4.5-4.5 6-4.5 9s4.5 4.5 4.5 9` |

"Bubble" is `M20 11.5a8 8 0 0 1-11.8 7L4 20l1.3-3.9A8 8 0 1 1 20 11.5z`.
These are original icons. Keep them as one component that takes a kind, a
state and a size.

Each kind maps to an event the runtime already has. These include the
mate-to-mate tools (handoff, consult, read_box, recall, start_helper and
proposals), merge cards and the crew event log. The icons only show events.
They never start one.

## Open decisions

The designs guess at each of these. Build the default unless the owner has
answered. Keep each one in a single place in the code, so it is cheap to
change.

1. **⌘0 is taken three times.** `Mod+0` already opens the inbox stack
   (`keys.ts`, id `inbox`). The Router page puts the router panel on ⌘0, and
   the Crew page puts the full view (C2) there too. Ask the owner before you
   bind any of them. Until then, reach the router panel and the Crew full
   view only through ⌘K.
2. **Router panel placement:** always leftmost and 452px wide.
3. **Router mark:** it reuses the Settings › Router icon and never takes a
   mate hue.
4. **Direction:** "→ party" and "← party", never mirrored glyphs.
5. **Header and strip limits:** 2 live chips in the header and the last 4 in
   the strip.
6. **Router-only rail:**
   - It shows Talking now, then each mate's state, then the stage counts.
   - Space on a row opens a peek.
7. **Mode default:**
   - Each workspace has its own Chat with setting.
   - Existing and new workspaces default to **Mates and router**.
   - The ⌘⇧0 shortcut to switch modes and the Talk on panels switch were not
     in the owner's request. Leave them out until the owner confirms them.
8. **Recall chips** name the source mate.
9. **Crew page guesses:**
   - how to reach the full view
   - the map file format (today's YAML subset in `docs/crew.md`)
   - rework shown in amber
   - the guard vocabulary
   - the feed thresholds
   - Feed as a tab
   - where scores show
   - lane limits
   - the hues for new mates

## Suggested order

Open one PR for each area and never stack them. Each PR runs the checks in
`AGENTS.md`. A change to `ttyl-api` also runs clippy and the tests in
`app/src-tauri`.

1. **Talk icon component and states (R5).** It has no runtime dependency and
   the rest need it.
2. **Talk on mate panels (R4):** header, strip and inline notes, driven by
   the existing mate-to-mate events.
3. **Router panel (R1, R3, R7).** It needs a router conversation from ttyld.
   If ttyld doesn't keep one yet, that ttyld change is its own PR and lands
   first.
4. **Chat with setting and Router-only mode (R6, R6b, R2).** This adds a
   field to each workspace in `ttyl-api`.
5. **Crew tab parity (C1, C3, C4, C10, C11).**
6. **Run detail and full view (C6, C2).**
7. **Map view and editor (C8, C9),** with `stuck_after`.
   **Routine targets (C12)** can share this PR or follow it. A stage target
   needs the stage queues from the runtime.
8. **Feed (C5),** once ttyld stores evals scores.

## Checking against the designs

Check each PR frame by frame:
- Take a screenshot of the app at the frame's size in the dark and the light
  theme.
- Compare it with the frame.
- Note any difference in the PR.

Use a throwaway ttyld started with:

```bash
TTYL_SECRETS=file TTYL_AGENT_MODELS=off TTYL_SCAN_SKIP=opencode
```

Never use the owner's running ttyld, and never use port 1420.
