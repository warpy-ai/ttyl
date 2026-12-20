# Crew steering

Crew steering sets a mate's permission, effort and model from one control,
a wheel that opens upward from a knob beside the model chip. On the Captain
(the router in code), the same wheel sets the crew's bounds: the range of
settings the Captain may move its mates within. The bounds live in the
Captain chat.

This file is the technical spec for the designs. It covers the frames, the
data each one shows, the wheel's geometry and states, input handling, the
API and storage it needs, how the Captain enforces bounds, and a build
order. Nothing here has shipped yet.

The source of the frames is the design canvas, page **Steering**. PNGs of
every frame are in [`designs/steering/`](designs/steering/), so an agent
that can't open the canvas can still read them.

## Contents

- [Frames](#frames)
- [Terms](#terms)
- [What exists on main](#what-exists-on-main)
- [The wheel](#the-wheel)
- [Input](#input)
- [Committing a steer](#committing-a-steer)
- [Crew bounds in the Captain chat](#crew-bounds-in-the-captain-chat)
- [How the Captain steers inside the bounds](#how-the-captain-steers-inside-the-bounds)
- [API and storage](#api-and-storage)
- [Claude, Codex and ACP agents](#claude-codex-and-acp-agents)
- [Accessibility](#accessibility)
- [Build order](#build-order)
- [Tests](#tests)
- [Open questions](#open-questions)

## Frames

| Frame | File | Shows |
| --- | --- | --- |
| S1 | [S1SteerMate.png](designs/steering/S1SteerMate.png) | Steering one mate: the wheel open over eng's panel, on the model ring, with the rest of the window dimmed. |
| S2 | [S2SteerRings.png](designs/steering/S2SteerRings.png) | The closed knob, then the three rings one at a time. |
| S3 | [S3SteerCrew.png](designs/steering/S3SteerCrew.png) | Crew bounds in the Captain chat: asked for in words, proposed as a card, set, pinned under the header. |
| S4 | [S4CaptainSteers.png](designs/steering/S4CaptainSteers.png) | The Captain changing mates inside the bounds, and asking when a mate needs more. |
| S5 | [S5SteerMateLight.png](designs/steering/S5SteerMateLight.png) | S1 in ttyl Light. |
| S6 | [S6SteerCrewWheel.png](designs/steering/S6SteerCrewWheel.png) | The wheel in crew mode, opened from the Captain's knob, for setting the bounds by hand. |

![S1: steering a mate](designs/steering/S1SteerMate.png)

## Terms

- **Steer**: set a mate's permission, effort and model together.
- **Knob**: the steer button. It sits right of the model chip in a
  composer, and is the wheel's centre when the wheel is open.
- **Ring**: one arc of the wheel. Ring 1 is permission, ring 2 effort, ring
  3 (the rim) the model.
- **Sector**: one option's slice of a ring.
- **Crew mode**: the wheel opened from the Captain's knob with "the crew"
  chosen. Each ring becomes a range or a set.
- **Bounds**: what crew mode sets. A highest permission, an effort range, and
  a set of allowed models, per workspace.
- **Pinned**: a mate the owner steered by hand. The Captain doesn't move it.

## What exists on main

The wheel is a new face on settings ttyld already has. Nothing below changes
meaning.

**Mate settings** (`MateView`, `crates/ttyl-api/src/api.rs`):

| Field | Values | Applies |
| --- | --- | --- |
| `model` | `opus`, `sonnet`, `haiku`, a full id, `codex/gpt-5.5`, an ACP agent id; `None` is the profile's default | Idle session restarts on it at once; a busy one when its turn ends |
| `effort` | `low`, `medium`, `high`, `xhigh`, `max` (`EFFORT_LEVELS`); `None` is the model's default | Next turn, no restart |
| `permission_mode` | `ask`, `accept_edits`, `plan`, `auto` (`PermissionMode`); full access is never offered | Next tool call |
| `mode_applied` | The mode the agent really runs in, when it differs | Read-only |

All three are written with one `PATCH /v1/mates/{id}` (`PatchMate`).

**Agents** (`GET /v1/agents`, `AgentView`): each agent says whether this Mac
has it (`installed`), whether effort reaches it (`effort`), and its models
(`ModelView`, with optional `speed` and `intelligence` meters, 1 to 5).

**The picker** (`app/src/components/ModelPick.tsx`): one list grouped by
family, `CLAUDE`, `CODEX`, `ACP`, with search, meters, and the effort and
mode rows from `EFFORTS` and `MODES` (`app/src/lib/commands-builtin.ts`).
The wheel reads the same rows from the same functions (`rowsOf`,
`familyOf`). It does not replace the picker: the chip still opens the
searchable list.

**The Captain** is the router in code: `GET/PATCH /v1/router` for its own
model, and `GET/POST /v1/workspaces/{n}/router/chat` for its chat, made of
`RouterChatMessage` lines with a `kind` (`text`, `task`, `handoff`,
`status`, `answer`, `ask`, `bounce`). The crew map already uses this chat
for a proposal card with an undo (`CrewMapSettings.proposal`, `can_undo`).
Bounds follow that pattern.

**Budgets**: daily budgets in dollars, per mate and per workspace
(`crates/ttyld/src/core/budget.rs`, #825). A mate held by its budget is what
the designs call "at its cost cap".

## The wheel

### Layout

The wheel is a fan that opens upward from the knob. The knob does not move:
its centre is the fan's centre, so the wheel always grows from the button
you pressed.

| Constant | Value | Notes |
| --- | --- | --- |
| Swing | ±62° from straight up | 124° of arc in all |
| Ring radii | 96, 158, 226 px | Permission, effort, model |
| Backdrop | swing + 8°, radius rim + 70 | A wedge filled with the background at .92–.95 alpha |
| Label radius | ring + 13 px | Option names, outside each ring |
| Knob | 16 px circle (r 8) | Grows to the wheel's hub when open |

Angles are measured from straight up, negative to the left. A point on a ring
is:

```
x = cx + sin(θ) · r
y = cy − cos(θ) · r
```

A ring of `n` options splits the swing into equal sectors. Option `k`
(0-based, left to right) spans:

```
edge(n, k) = −swing + 2·swing · k / n
sector(k)  = [edge(n, k), edge(n, k + 1)]
mid(n, k)  = (edge(n, k) + edge(n, k + 1)) / 2
```

The fan needs about 300 px above the knob and 290 px each side. When the knob
sits near a panel edge, the wheel may overflow the panel: it draws in a layer
over the whole window, not inside the panel. If the window is too short, the
swing stays and the radii scale down together, no smaller than 0.75.

### Option order

Each ring reads left to right from least to most.

| Ring | Options |
| --- | --- |
| 1 permission | plan only, ask first, accept edits, auto |
| 2 effort | auto (the model's own), low, medium, high, xhigh, max |
| 3 model | grouped by family: Claude, Codex, then each ACP agent; inside a group, ttyld's order |

Permission is ordered by what a mate may do, which is not the order of
`MODES`. The wheel keeps its own order table and maps back to
`PermissionMode`.

The rim is grouped by family as `ModelPick` groups the list. Inside ACP, each
agent (Gemini, opencode, goose…) is its own sub-group, named by its agent
label. The frames draw Gemini's sub-group as `GEMINI` for that reason. A
group name sits inside the rim, rotated to its sector's middle angle, with a
longer tick at each group edge.

The rim shows only what `offeredAgents` offers, plus the mate's current agent
when it isn't installed. An agent this Mac doesn't have is drawn faint and
can't be chosen, as in the picker.

### Visual language

Taken from an instrument style: hairlines, one ink, white only for what you
touch.

| Token | Dark | Light | Used for |
| --- | --- | --- | --- |
| `ink` | white | `rgb(17 17 20)` | The ring in play, ticks, the selected sector |
| `ink2` | .64 | .66 | Option names on the active ring, the solid link |
| `ink3` | .40 | .44 | The readout's dim word, set rings' words |
| `ink4` | .22 | .24 | Set rings' arcs, faint names, missing agents |
| `ink5` | .10 | .10 | Rings not reached yet |
| `bg` | `rgb(14 14 16 / .94)` | `rgb(250 250 251 / .95)` | The backdrop wedge |
| scrim | `solid` at .72 | `solid` at .72 | Over the rest of the window while open |

Strokes are 1 px. The selected sector is 3 px. Dashes are `3 3`. Major ticks
cross each sector edge from r + 4 to r − 8. Text is JetBrains Mono: 10 px for
option names, 9 px for ring numbers, 8 px with .08em tracking for group names,
11 px for the readout.

These map onto the app's theme tokens, not new colours: `ink` is the theme's
foreground and `solid` its window background. In every theme the wheel stays
one ink, with no accent colour.

### States

Every ring is in one of four states.

| State | Arc | Ticks and names | Mark |
| --- | --- | --- | --- |
| Pending (not reached) | `ink5`, dashed | none | none |
| Active (in play) | `ink`, solid | ticks, every option name in `ink2` | the candidate sector at 3 px, its name inverted (an `ink` box, `solid` text) |
| Set | `ink4`, solid | one name, 9 px, `ink3` | a 3 px dot at the chosen sector's middle |
| Range (crew mode) | `ink`, solid | ticks; the ends' names | 3 px over every allowed sector; on rings 1 and 2, a handle at each end |

Each ring's number (1, 2, 3) sits just left of its left end, in `ink` while
that ring is active.

**The link.** A polyline from the knob through each set ring's dot, in `ink2`.
From the last set dot to the candidate on the active ring it is dashed and
`ink`, ending in the *future knob*: a half-filled circle (r 6.5) placed 22 px
inside the active ring at the candidate's angle. The dashes say "not set
until you let go".

**The knob** fills a third for each ring set (a conic fill), with four short
reticle ticks around it. Closed, a knob that is fully set is filled. A small
dot at its top right means the Captain last changed this mate.

**The readout** sits centred above the rim, about 110 px above its top:

```
model → gpt-5.5 codex
accept edits · high · gpt-5.5
```

The first line is the active ring's name (`ink3`), an arrow and the candidate
(`ink`), and a hint (`ink2`): the mode's hint, the effort's hint, or the
model's agent. The second line is what all three would be if you let go now.
In crew mode it reads `crew → up to accept edits · low–xhigh claude codex gemini`.

**The scrim.** While the wheel is open, everything else in the window sits
under a layer of the window's own background at .72 alpha. The wheel, its
readout and the key hints draw above it. The composer row the knob lives in
is under the scrim too, except the knob and the hints.

### Motion

| Moment | Motion |
| --- | --- |
| Open | The scrim fades in over 120 ms. The fan grows from the knob: radius from 0 to full over 180 ms, ease-out, rings staggered 30 ms |
| Change ring | The active arc's stroke and names cross-fade over 90 ms |
| Change candidate | The 3 px sector and the dashed link move with the pointer, no easing |
| Commit | The link turns solid, the fan shrinks into the knob over 140 ms, the knob's fill steps to its new value |
| Leave (esc) | The fan shrinks over 140 ms; nothing changes |

With reduced motion, open and close are a 100 ms fade with no growth.

## Input

### Opening

- Click the knob, or press **⌘;** while the composer has focus.
- Press and drag up from the knob: the wheel opens under the pointer and a
  release commits, so one gesture can set all three.
- Hovering the knob shows `steer · ⌘;`.

The wheel opens on ring 1 with the mate's current settings as the
candidates, so opening and pressing ↵ changes nothing.

### Pointer

The pointer's angle from the knob picks the sector, clamped to the swing. Its
distance picks the ring: each ring owns the band halfway to its neighbours.

| Band | Ring |
| --- | --- |
| r < 127 | 1 permission |
| 127 ≤ r < 192 | 2 effort |
| r ≥ 192 | 3 model |

Moving outward through a ring sets it, as if you had pressed ↑ on it. Moving
back inward makes the inner ring active again without clearing the outer one.
Releasing commits all three. Releasing below the knob, or outside the
backdrop, leaves without change.

### Keyboard

| Key | Does |
| --- | --- |
| ↑ / ↓ | Next / previous ring. ↑ sets the ring you leave |
| ← / → | Previous / next option on the active ring, skipping disabled ones |
| Typing | On the model ring, filters it: matching sectors stay lit, the rest go faint; ← → move among matches. `gem` leaves only Gemini |
| ↵ | Sets all three and closes |
| esc | Closes, nothing changes |
| tab | Only on the Captain's wheel: switches this chat / the crew |

### Disabled options

- **Effort, when it doesn't reach the agent** (`AgentView.effort` false): ring 2
  is drawn as pending and skipped by ↑ ↓. Its value isn't sent.
- **Auto, when the agent has no auto mode**: still selectable, as today. The
  chip then shows `mode_applied` ("Ask first (not Auto)").
- **A model outside the crew's bounds**, on a mate the Captain runs: still
  selectable. Steering by hand pins the mate, which puts it outside the
  Captain's reach, not outside the bounds' rules for the Captain.

## Committing a steer

Commit sends one request with only the fields that changed:

```
PATCH /v1/mates/{id}
{ "permission_mode": "accept_edits", "effort": "high", "model": "codex/gpt-5.5" }
```

The effort ring's `auto` sends `"effort": ""` (the model's default). A model
row with no id (Claude on the profile's default) sends `"model": ""`.

Each field takes effect on its own schedule (see the table above): the model
when the session can restart, effort next turn, permission next tool call.
The chip shows the new values at once; while the model waits on a busy turn,
the chip says so in its quieter words, as it does today for `/model`.

A commit also pins the mate (`steer.pinned = true`, below). The knob fills,
and the chip shows a lock with "pinned by you". Unpinning is a row in the
chip's list.

If the request fails, the wheel closes, the chip keeps the old values, and the
error shows inline under the composer as `ModelPick`'s errors do.

## Crew bounds in the Captain chat

The bounds are the owner's limits on the Captain. They live in the Captain
chat, not in Settings. Settings › Workspaces shows them read-only with a link
to the chat.

![S3: bounds in the Captain chat](designs/steering/S3SteerCrew.png)

### Two ways in

1. **In words.** The owner says it ("keep the crew off auto and below max, no
   ACP agents yet"). The Captain answers with a **bounds card**: the proposed
   bounds and rules, with *Set bounds*, *Adjust on the wheel · ⌘;* and *Not
   now*. Nothing changes until the owner presses Set.
2. **On the wheel.** The Captain's knob opens the wheel. Its readout carries a
   two-way switch, *this chat* / *the crew*; tab flips it. *This chat* steers
   the Captain's own model, as `RouterComposer`'s picker does today. *The
   crew* is crew mode. ↵ in crew mode posts the same "you set the crew's
   bounds" line the card does.

![S6: the wheel in crew mode](designs/steering/S6SteerCrewWheel.png)

### Crew mode on the wheel

- Rings 1 and 2 are **ranges**: a contiguous run of sectors, drawn 3 px, with
  a handle at each end. Drag a handle, or use ← → to move the nearer end and
  shift + ← → for the other.
- Ring 1's low end is always `plan only`; only its high end moves. A bound is
  "up to accept edits".
- Ring 3 is a **set**, not a range: space toggles the focused model; shift +
  space toggles its whole group (a provider). Names of allowed models are in
  `ink2`, the rest in `ink4`.
- There is no dashed link in crew mode: all three rings are live at once, and
  the knob is full.

### In the chat

- **Pinned bar.** While bounds are set, a one-line bar sits under the Captain's
  header: the knob, `crew bounds`, the highest permission with a small segment
  bar, the effort range with its bar, the allowed providers, how many rules
  are on, and `edit ⌘;`.
- **Bounds card** (`kind: bounds`, state `proposed`): three mono rows (name,
  segment bar, words), a hairline, then the rules, each with a filled or
  hollow dot. Once answered the card keeps its content and its state becomes
  `set` or `declined`.
- **Set line** (`kind: bounds`, state `set`): `you set the crew's bounds ·
  permission → accept edits · effort low → xhigh`, the time, and *Undo*.
  Undo restores the previous bounds and posts its own line.
- **Follow-up.** After a set, the Captain says which mates move and why,
  as a `status` line ("review was on max, so it drops to xhigh").

### Rules

Rules are switches on the bounds, shown in the card. Each says when the
Captain may change a mate on its own.

| Rule | Default | What the Captain does |
| --- | --- | --- |
| `raise_on_bounce` | on | A run bounced back from review: one effort step up for the mate that takes it again, up to the effort bound |
| `switch_on_cap` | on | A mate held by its daily budget: move it to the closest allowed model of another agent; move it back when the budget resets |
| `lower_on_easy` | off | Triage and answer stages start at the effort range's low end |
| `ask_before_auto` | on | Auto is outside the bounds. A mate that needs it gets an `ask` card for one run |

### What a change of bounds does

Mates already inside keep their settings. A mate outside is moved to the
nearest allowed value **at its next turn**, never mid-turn. Pinned mates are
never moved. "Nearest" is:

- **Permission**: the highest allowed mode at or below the mate's. Bounds
  never raise a mate's permission.
- **Effort**: clamp into the range. `auto` (the model's default) counts as
  inside.
- **Model**: if the mate's model is not allowed, the closest allowed model of
  the same agent; else of the same family; else the allowed model with the
  closest `intelligence`, then `speed`, meters; else the first allowed model.
  A model the Mac doesn't have is never chosen.

## How the Captain steers inside the bounds

![S4: the Captain changes the crew](designs/steering/S4CaptainSteers.png)

Every change the Captain makes is a line in its chat (`kind: steer`): the
mate, from → to, why, the time, and *Undo* and *Pin {mate}*. *Undo* puts the
old value back and pins the mate for the rest of the run, so the Captain
doesn't redo it. A change the Captain makes on a timer (back to Gemini when
its budget resets) offers *Keep {model}, wait* instead.

On the mate's side the change shows as a talk line in its panel ("Captain
raised effort High → XHigh · bounced twice") and a small Captain tag on its
model chip until the owner steers it.

When a mate needs something outside the bounds (Auto, most often), the
Captain doesn't do it. It posts an `ask` card from that mate: *Allow for
{run}* / *Not now*. Allowing grants it for that run only; the mate goes back
inside the bounds when the run ends.

## API and storage

New in `crates/ttyl-api/src/api.rs`. All of it is per workspace, like the
crew map.

```rust
/// `GET`/`PUT /v1/workspaces/{n}/crew/bounds`.
pub struct CrewBounds {
    pub workspace: u32,
    /// `None`: no bounds, the Captain changes no mate's settings.
    pub bounds: Option<Bounds>,
    /// Whether `POST .../crew/bounds/undo` has a change to put back.
    pub can_undo: bool,
}

pub struct Bounds {
    /// The highest mode a mate may run in. Never `auto` while
    /// `rules.ask_before_auto` is on.
    pub max_mode: PermissionMode,
    /// Inclusive, from `EFFORT_LEVELS`.
    pub effort_min: String,
    pub effort_max: String,
    /// Allowed models as a mate's `model` names them. An agent id alone
    /// (`gemini`) allows all of that agent's models.
    pub models: Vec<String>,
    pub rules: BoundsRules,
    pub set_at: i64,
}

pub struct BoundsRules {
    pub raise_on_bounce: bool,
    pub switch_on_cap: bool,
    pub lower_on_easy: bool,
    pub ask_before_auto: bool,
}
```

`MateView` gains one field:

```rust
/// Who last set this mate's model, effort or mode, and whether the
/// Captain may change them.
pub steer: Steer,

pub struct Steer {
    /// `owner` or `captain`.
    pub by: String,
    pub at: i64,
    /// Set by any owner `PATCH` of model, effort or mode. The Captain
    /// leaves a pinned mate alone.
    pub pinned: bool,
}
```

`PatchMate` gains `pinned: Option<bool>` so the chip's list can unpin.

`RouterMessageKind` gains:

| Kind | Fields used | Meaning |
| --- | --- | --- |
| `bounds` | `state` (`proposed`, `set`, `declined`, `undone`), a `bounds` payload | The bounds card and the set line |
| `steer` | `mate_id`, `from_label` (old value), `to_label` (new value), `text` (why), `state` (`done`, `undone`) | One change the Captain made |

Endpoints:

| Method | Path | Does |
| --- | --- | --- |
| `GET` | `/v1/workspaces/{n}/crew/bounds` | The bounds and whether undo is possible |
| `PUT` | `/v1/workspaces/{n}/crew/bounds` | Sets them; posts the set line; queues clamps for next turns |
| `POST` | `/v1/workspaces/{n}/crew/bounds/undo` | Puts the previous bounds back |
| `POST` | `/v1/workspaces/{n}/router/bounds/{id}` | Answers a proposed card: `set` or `not_now` |
| `POST` | `/v1/workspaces/{n}/router/steer/{id}/undo` | Undoes one Captain change and pins the mate for that run |

Storage in ttyld: a `crew_bounds` row per workspace (the current bounds as
JSON, and the previous one for undo), and `steer_by`, `steer_at`,
`steer_pinned` on the mate's record. The Captain's changes go through the
same path as an owner's `PATCH`, with `by = captain`, so the timing rules are
the same.

Events: `StreamEvent::RouterChat` already carries new and changed chat
lines. Bounds changes add `StreamEvent::CrewBounds { workspace }` so the
pinned bar and Settings refresh.

## Claude, Codex and ACP agents

Every part of this works for all three families on day one.

- **Model ring**: built from `GET /v1/agents`, the same rows as `ModelPick`.
  Codex and each ACP agent are groups on the rim like Claude.
- **Effort**: drawn per agent from `AgentView.effort`. A ring 2 bound is
  stored as levels, and an agent that ignores effort ignores the bound too.
- **Permission**: `PermissionMode` is ttyl's, mapped per agent by the worker
  as today. A bound caps the chosen mode; `mode_applied` still reports the
  real one.
- **Switching on a cost cap** may cross families (Gemini to GPT-5.5). The
  mate's session restarts on the new agent with its recent conversation, as a
  profile move does.

## Accessibility

- The open wheel is a `dialog` labelled `Steer {mate}` (or `Crew bounds`), with
  focus trapped and returned to the knob on close.
- Each ring is a `radiogroup` (a `group` of two sliders for a range in crew
  mode; a `group` of checkboxes for the rim in crew mode). Options are
  `radio` with the full label, not the short one.
- The readout is an `aria-live="polite"` region.
- The canvas-like drawing is `aria-hidden`; a visually hidden list carries the
  same choices.
- Every action has a key. Pointer drag is never the only way.
- Hit targets: each sector is at least 24 px along its arc at its ring's
  radius. On the rim that holds for up to 20 models at 226 px; past that, the
  rim pages by group with ← → at the ends.

## Build order

Each step ships alone and ends in a check.

1. **Geometry**: `app/src/lib/steer.ts`, pure functions for `edge`, `mid`,
   `sectorAt(x, y)`, `ringAt(r)`, the option order tables, and the clamp
   rules. Unit tests only.
2. **The wheel for one mate**: `app/src/components/SteerWheel.tsx` and the
   knob in `InlineComposer` beside `ModelPick`. Commits with the existing
   `PATCH /v1/mates/{id}`. No API change.
3. **Pinning**: `Steer` on `MateView`, `pinned` on `PatchMate`, the lock on
   the chip. ttyl-api, ttyld, and `app/src-tauri` checks.
4. **Bounds**: `CrewBounds`, its endpoints, the `bounds` chat kind, the card,
   the pinned bar, and crew mode on the Captain's wheel. Clamping at next
   turn.
5. **The Captain steering**: the `steer` chat kind, the rules, the talk line
   and chip tag on the mate, and the Auto `ask` card.
6. **Settings › Workspaces**: the read-only bounds row and its link.

## Tests

- `steer.ts`: every pointer band and angle maps to the right ring and sector;
  angles past the swing clamp; clamp rules for permission, effort and model
  (same agent, same family, meters, none installed).
- `SteerWheel`: opening shows the current settings; ↵ with no change sends
  nothing; esc sends nothing; one commit sends one `PATCH` with only changed
  fields; effort is skipped for an agent with `effort: false`; typing filters
  the rim.
- ttyld: `PUT` bounds clamps a mate outside them at its next turn and not
  before; a pinned mate is never moved; undo restores the previous bounds;
  `raise_on_bounce` stops at `effort_max`; `switch_on_cap` moves back when the
  budget resets; Auto outside the bounds produces an `ask`, and allowing it
  ends with the run.
- Checks from `AGENTS.md`, plus `app/src-tauri` clippy and tests for the
  ttyl-api changes.

## Open questions

- **Naming.** Settled by #970: the app says Captain everywhere a person reads
  it, and the API, types and code keep `router`. This spec follows that.
- **Several Captains.** Bounds are per workspace. A global mate invited into
  two workspaces follows the bounds of the workspace its session runs in.
- **Who may set Auto as a bound.** The designs keep Auto out of every bound
  while `ask_before_auto` is on. Whether turning that rule off should need a
  second confirm is open.
