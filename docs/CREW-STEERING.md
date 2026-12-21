# Crew steering

Crew steering sets a mate's permission, effort and model from one control,
a wheel that opens upward from a knob beside the model chip. On the Captain
(the router in code), the same wheel sets the crew's bounds: the range of
settings the Captain may move its mates within. The bounds live in the
Captain chat.

This file is the technical spec for the designs. It covers the frames, the
data each one shows, the wheel's geometry and states, input handling, the
API and storage it needs, how the Captain enforces bounds, and a build
order.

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
- [Credits](#credits)

## Frames

| Frame | File | Shows |
| --- | --- | --- |
| S1 | [S1SteerMate.png](designs/steering/S1SteerMate.png) | Steering one mate: the wheel open over eng's panel, on Codex's models. |
| S1b | [S1bSteerRealList.png](designs/steering/S1bSteerRealList.png) | A real-sized list: six providers, Claude's nine models, Gemini's six, and every name the rim writes. |
| S2 | [S2SteerRings.png](designs/steering/S2SteerRings.png) | The closed knob, permission, effort, the provider tier, the model tier, and carrying the knob through the rim. |
| S3 | [S3SteerCrew.png](designs/steering/S3SteerCrew.png) | Crew bounds in the Captain chat: asked for in words, proposed as a card, set, pinned under the header. |
| S4 | [S4CaptainSteers.png](designs/steering/S4CaptainSteers.png) | The Captain changing mates inside the bounds, and asking when a mate needs more. |
| S5 | [S5SteerMateLight.png](designs/steering/S5SteerMateLight.png) | S1 in ttyl Light. |
| S6 | [S6SteerCrewWheel.png](designs/steering/S6SteerCrewWheel.png) | The wheel in crew mode, opened from the Captain's knob, for setting the bounds by hand. |

The frames on the wheel are drawn from the `SteerWheel` component itself,
rendered for each state, so the frames and the app can't drift apart.

![S1: steering a mate](designs/steering/S1SteerMate.png)

## Terms

- **Steer**: set a mate's permission, effort and model together.
- **Knob**: the steer button, a 14 px gauge. It sits right of the model chip
  in a composer, and is the wheel's centre when the wheel is open.
- **Ring**: one arc of the wheel. Ring 1 is permission, ring 2 effort, ring
  3 (the rim) the provider and then the model.
- **Tier**: the rim's two steps. *Choosing* offers providers, dashed;
  *tuning* offers one provider's models, solid.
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

Redrawn on 2026-12-21. The first build put every model of every agent on one
rim, about thirty names, and drew the wheel about twice this size.

### Layout

The wheel is a small fan that opens upward from the knob. The knob does not
move: its centre is the fan's centre, so the wheel always grows from the
button you pressed. The numbers live in `app/src/lib/steer.ts`. The wheel,
its tests and the design frames all read them from there.

| Constant | Value | Notes |
| --- | --- | --- |
| `SWING` | ±60° from straight up | 120° of arc in all |
| `RADII` | 64, 108, 150 px | Permission, effort, the rim |
| `BANDS` | 86, 129 px | Where a ring's pointer band ends, halfway to the next |
| `HUB` | r 7 (14 px) | The closed knob and the open wheel's hub |
| `FUTURE` | r 6 (12 px) | The future knob, `FUTURE_INSET` 16 px inside the active ring |
| `MARK` | 12 px | Boundary marks across the active ring, half inside, half out |
| `LABEL_GAP` | 12 px | From the ring to its names, and from the names to the readout |
| `LINE` / `PAD` | 14 / 3 px | A name's line, and the plate's padding around the candidate |
| `DOT` | r 3 | A set ring's mark |
| `CENTERED` | 10° | Names closer than this to straight up sit centred above their point |
| `MAX_LABELS` | 10 | Names shown on a ring at once |
| Backdrop | `BACKDROP_INSIDE` 28 px inside ring 1 to `BACKDROP_REACH` 64 px past the active ring, swing + 8° | A band of the window's own ground at .92 |
| `HIT_REACH` | 48 px | A release further than this past the rim leaves |
| `ROOM` | 202 px | What the fan needs above the knob: rim, names, readout |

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

The wheel draws in a layer over the whole window, not inside the panel, so
it may overflow a narrow panel. If the window has less than `ROOM` above the
knob, the radii scale down together, no smaller than 0.75. Near a window edge
the centre is clamped inward and a hairline tether joins it to the knob.

### Option order

Each ring reads left to right from least to most.

| Ring | Options |
| --- | --- |
| 1 permission | plan only, ask first, accept edits, auto |
| 2 effort | auto (the model's own), low, medium, high, xhigh, max |
| 3 the rim, choosing | the providers this Mac offers: claude, codex, then each ACP agent in ttyld's order |
| 3 the rim, tuning | one provider's models: its default first, then unrated models in ttyld's order, then rated ones from least to most able |

Permission is ordered by what a mate may do, which is not the order of
`MODES`. The wheel keeps its own order table and maps back to
`PermissionMode`.

### Provider, then model

The rim has two tiers, so it never holds every model at once.

- **Choosing** (dashed rim): one sector per provider in `offeredAgents`, plus
  the mate's current agent when it isn't installed. That one is faint and
  can't be opened. A provider's name is its agent id up to the first dash:
  `claude`, `codex`, `gemini`, `opencode`, `cursor`, `copilot`.
- **Tuning** (solid rim): that provider's models alone. The readout shows the
  way in as a crumb, `codex ›`.
- The wheel opens on the mate's own provider, with its current model picked.
  Each provider remembers the model you last picked on it while the wheel is
  open.

A model's name on the rim is short but distinct within its provider. It
comes from the label `ModelPick` shows. The maker's word goes (`claude`,
`codex`, `gemini`, and the agent's own first word), and the version stays:
`opus 4.7`, `opus 4.6`, `gpt-5.5 mini`, `2.5 pro`, `grok code fast 1`. Where the
label has no version and the id does, the name comes from the id. Two rows
that still read the same get the id's name, then a number. The default row
reads `default`. These are `namesOf` and `shortName`.

A real Mac lists 33 models across six providers (frame S1b). The largest
provider, Claude, has nine. At most `MAX_LABELS` names show on a ring.

Every name the wheel draws goes through one collision pass across all rings
(`placeNames`), in a mate's wheel and in crew mode alike. The active ring
places first, its candidate before everything, then outward from it. Each
other ring follows by its distance from the active one. A name gives way
where its line would touch one already placed, the readout, or the window's
edge, and shows again as you steer onto it. A range end that gives way is
hidden, not shortened: the readout already states the range. This replaces
the old plan to page the rim past 20 models.

### The knob

A gauge, drawn on a 14 × 14 grid in the one ink, never an accent colour:

```
arc     M2.2 10.3 A5.5 5.5 0 1 1 11.8 10.3   240°, open at the bottom
needle  M7 7.5 L9.6 4.4                      from the pivot, up and right
pivot   circle (7, 7.5) r 1.1, filled
```

The stroke is one pixel at whatever size it is drawn. It sits in a 22 px
button, `ink3` at rest and `ink` once the mate is steered or on hover. A dot
at its top right, also `ink`, means the Captain last changed this mate. The
same glyph (`GLYPH`, `SteerGlyph`) marks steer cards, the bounds bar and the
Captain tag on a chip.

### Visual language

Hairlines, one ink, and only the ring in play drawn in full.

| Token | Dark | Light | Used for |
| --- | --- | --- | --- |
| `ink` | white | `rgb(17 17 20)` | The ring in play, its marks, the selected sector, the plate, the readout's live words |
| `ink2` | .64 | .66 | Names on the active ring |
| `ink3` | .40 | .44 | The readout's dim words, the idle knob, hints |
| `ink4` | .22 | .24 | Set rings, faint names (missing providers) |
| `ink5` | .10 | .10 | Rings not reached yet |
| `ground` | `rgb(14 14 16)` at .92 | `rgb(250 250 251)` at .92 | The backdrop band, the name halo, text on the plate |

There is no scrim: the backdrop band covers only the rings, names and
readout, so the rest of the window stays readable. Strokes are 1 px, the
selected sector 3 px, and dashes `3 3`. All wheel text is JetBrains Mono at
10 px with a 4 px halo of `ground` behind it. The candidate's name sits on an
`ink` plate `LINE + PAD` tall. There are no ring numbers and no group names.

These map onto the app's theme tokens, not new colours: `ink` is the theme's
foreground and `ground` its window background.

### States

Every ring is in one of four states.

| State | Arc | Marks and names | Mark |
| --- | --- | --- | --- |
| Pending (not reached) | `ink5`, dashed | none | none |
| Active (in play) | `ink`, solid; the rim dashed while choosing a provider | a mark at every sector edge; up to ten names in `ink2` | the candidate sector at 3 px, its name plated |
| Set | `ink4`, solid | none | a 3 px dot at the chosen sector's middle |
| Range (crew mode) | `ink`, solid | marks; the ends' names | 3 px over every allowed sector; on rings 1 and 2, a handle at each end |

**The link.** A solid polyline from the hub through each set ring's dot. From
the last set dot it is dashed to the *future knob* on the candidate. The
future knob is 12 px, dashed while choosing a provider, and filled a third
per ring set (a conic wedge). While you drag on the provider tier, the fill
shows instead how far the pointer has to go to carry through the rim. The
dashes say "not set until you let go".

**The hub.** A 14 px circle with a 1 px pip. While dragging it grows a
reticle of four 5 px ticks.

**The readout** sits on the axis, `LABEL_GAP` past the active ring's names,
one line. Dim words say where you are and the live word says what you'd get:

```
permission accept edits
accept edits › effort high
accept edits · high › provider codex
accept edits · high › codex › gpt-5.5
```

In crew mode the readout sums the set up:

- `crew up to accept edits · low–xhigh all models` when every provider is
  fully allowed;
- `… claude codex +1` naming two providers and counting the rest;
- `… codex: 4 of 5` on a provider's model tier.

The readout is always one line. When it would come within 20 px of the
window's edge, it slides along its line. A screen-reader copy carries the
same words, with every allowed provider named.

### Motion

| Moment | Motion |
| --- | --- |
| Open | The band and rings grow from the knob over 180 ms, ease-out; the readout and hints fade in over 120 ms |
| Change ring or tier | Arc strokes and names cross-fade over 90 ms |
| Change candidate | The 3 px sector, the plate and the dashed link follow the pointer, no easing |
| Commit or leave | The fan shrinks into the knob over 140 ms; the readout and hints fade out |

The closed knob has motion of its own (`useKnobState` and `--near` in
`SteerWheel.tsx`). As the pointer nears, a halo grows in around the 22 px
button. While a change is out, an accent arc spins round it. When the change
lands, the accent sweeps once round the gauge. While a press drags, the hub
takes the accent and shows its reticle. These states are the only place the
wheel uses the accent.

With reduced motion, open and close are a 100 ms fade with no growth. The
halo and reticle fade, the spinner blinks, and the sweep is a single flash.

**Sounds** (`lib/sound.ts`, off unless *Interface sounds* is on in Settings ›
General):

- `near` when the pointer reaches a knob.
- `grab` and `release` for a press.
- `ring` for a ring change, and also for moving from the rim's provider tier
  to its model tier or back.
- `cross` for each option crossed on any ring or tier, pitched by its index.
- `disabled`, once, for landing on what can't be chosen.
- `take` for a set that changes something, `remove` for a leave.
- In crew mode, `ruler` for a range end, `toggle` for allowing or dropping,
  and `pin` for posting the bounds.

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
distance picks the ring.

| Band | Ring |
| --- | --- |
| r < 86 | 1 permission |
| 86 ≤ r < 129 | 2 effort |
| r ≥ 129 | 3 the rim |

- Moving outward through a ring sets it. Moving back inward makes the inner
  ring active again without clearing the outer one. Moving back to ring 1 or 2
  returns the rim to its providers.
- On the provider tier, carrying the pointer past the rim (r ≥ 150) opens the
  provider under it.
- A release commits all three. A release below the knob, or more than
  `HIT_REACH` past the rim, leaves without change.

### Keyboard

| Key | Does |
| --- | --- |
| ↑ / ↓ | Next / previous ring. ↑ sets the ring you leave. On the provider tier, ↑ opens the provider |
| ← / → | Previous / next option, skipping disabled ones. ← on the first model goes back to the providers |
| Typing | Filters the tier in play: matching names stay lit, the rest go faint; ← → move among matches |
| ↵ | On the provider tier, opens the provider. Anywhere else, sets all three and closes |
| esc | On the model tier, back to the providers. Anywhere else, closes and nothing changes |
| ⌫ | With nothing typed, on the model tier, back to the providers |
| tab | Only on the Captain's wheel: switches this chat / the crew |

### Disabled options

- **Effort, when it doesn't reach the agent** (`AgentView.effort` false): ring 2
  is drawn as pending and skipped by ↑ ↓. Its value isn't sent.
- **Auto, when the agent has no auto mode**: still selectable, as today. The
  chip then shows `mode_applied` ("Ask first (not Auto)").
- **A provider this Mac doesn't have**: shown faint when it is the mate's
  current agent, and can't be opened.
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
- Ring 3 is an **allow-set per provider**, in the same two tiers as a
  mate's wheel. On the provider tier, a provider's sector is solid when all
  its models are allowed, dashed when some are, and bare when none are.
  Space allows or drops the whole provider. ↑, or carrying the pointer past
  the rim, opens it. On its model tier, space allows or drops one model and
  shift + space the whole provider. ←, at the first model, or esc goes back.
  The set is never left empty.
- The focused ring labels what fits. The ranges label their ends, and the
  unfocused rim labels nothing. All of these share the one collision pass.
- ↵ always sets the bounds, on either tier.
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
- The hidden list has a `radiogroup` for permission, effort, provider and
  model (in crew mode, a `group` of checkboxes per provider).
- Hit targets: each sector is at least 24 px along its arc at its ring's
  radius. On the rim that holds up to 12 options at 150 px. The provider tier
  keeps every provider's list well under that, and the keys reach every
  option whatever its size.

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
  fields; effort is skipped for an agent with `effort: false`; the provider
  tier opens by ↑, ↵ and pointer, and esc or ← goes back; typing filters the
  tier in play. With the real-sized demo list (33 models, six providers) the
  model tier shows at most ten names, no two alike, and no two names' boxes
  touch.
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

## Credits

The wheel's instrument language is adapted from an MIT-licensed
text-steering prototype, Copyright (c) 2026 Sun. That covers the swing, the
mark and label sizes, the plated selection, the backdrop band, and the
dashed choosing rim that turns solid once a choice is carried through.
