# ttyl — Interaction and Visual Design

Status: draft · Last updated: 2026-12-03 · Companion to [SPEC.md](SPEC.md) and [BEHAVIOR.md](BEHAVIOR.md)

Prototypes: [docs/designs](designs/README.md) has the December 2026 redesign (Setup, the window and its workspace tabs, the iPhone), and this document describes it. Older mockups: [ttyl desktop mockups](https://claude.ai/artifact/6qq37yserDSpbXxboHyrBE) (desktop overview, approval card, `@all` huddle, open mic, glyph and status kit).

This document covers how ttyl looks and feels on the desktop: the menu bar icon, the input bar and the workspaces beside it, chat boxes, voice, and the moments when a mate needs you. [SPEC.md](SPEC.md) covers the plumbing, and [BEHAVIOR.md](BEHAVIOR.md) covers how mates think and talk.

## Principles

1. **Stay out of the way.** ttyl lives in one window and the menu bar, and never takes focus on its own. Nothing opens over what you are typing unless you asked for it.
2. **One glance tells you everything.** Each workspace tab shows whether a mate in it needs you, and each box shows its own mate's state. You open a box only when you want to read.
3. **Keyboard and voice first.** Every action has a shortcut, and the input bar handles both typing and speaking. The mouse is optional.
4. **Calm by default, loud when it matters.** Running work is quiet. A mate that needs you is the only thing that pulses.
5. **Ink, not chrome.** Surfaces are quiet and borderless. The window's only chrome is its title bar, which holds the workspaces.

## Visual language

### Surfaces

Every surface is mixed from the current theme's three colours: a background, a text colour and an accent (see [Theming](#theming)). The Default theme, warm ink, keeps ttyl's warm neutrals: brown-black rather than blue-black in dark, warm paper in light. In the Classic window style, mate boxes and the window are opaque, since translucency behind streaming text costs a repaint per token. Only the input bar and popovers keep a background blur. The Glass style lets the desktop show through the window and the boxes.

Depth is the `edge` hairline around every surface, plus a soft two-layer shadow on the focused box and the input bar only.

Radii: 10 px for boxes, 14 px for the window and the input bar, 9 px for workspace tabs, 30% of the side for mate tiles, 8 px for chips and cards. Spacing is on a 4 px grid.

### Type

- **UI and messages:** Inter, 14 px over 20 px for messages and 12 px over 16 px for meta.
- **Numbers, code, tool names and arguments:** JetBrains Mono, 13 px.
- A mate's number always renders in mono (`#3`), so numbers line up in the workspace tabs and in chips.

### Mate identity

Each mate gets two things at creation that stay with it until it is archived:

- **A clip glyph.** It is one of nine original clip silhouettes: loop, binder, bulldog, butterfly, hair pin, bag clip, cable clip, money clip and spring clip. Glyphs are assigned in that order, skipping ones in use. They are drawn as 2 px strokes on a 24 px grid, with no faces, eyes or animation of the glyph itself ([compliance rule 7](SPEC.md#compliance-rules)).
- **A tint.** It is one of nine hues with matched lightness, used only for the glyph and its tile, the box's top hairline and the mate's chips. Tints never carry status, and they don't change with the theme.

| Slot | Tint | Hex (dark / light) |
| --- | --- | --- |
| 1 | Sky | `#6CB4FF` / `#1F6FD1` |
| 2 | Mint | `#5FD3A7` / `#16845C` |
| 3 | Amber | `#F2B451` / `#9A6410` |
| 4 | Rose | `#F27BA3` / `#B23A66` |
| 5 | Violet | `#A98BFF` / `#6446C8` |
| 6 | Teal | `#4FCFD6` / `#0E7E86` |
| 7 | Coral | `#FF8F6B` / `#B44A26` |
| 8 | Lime | `#B4D660` / `#5D7A10` |
| 9 | Sand | `#D8C29A` / `#7D6740` |

### Status

Status is drawn three ways:

- **An outline** follows the rounded border of what it marks, 2.5 px outside it, not a circle, for the states that need a look: `ask`, `error` and `stalled`. A [workspace tab](#workspaces) wears the outline of its most urgent mate. A mate's box wears its own mate's outline while the box isn't focused. The focused box says its state in its header.
- **A shimmer** marks `running` instead of an outline, so only what needs you stays loud: a diagonal band of dither cells sweeps across the mate's tile, like the phone's dithered honeycomb. It shows on the tile in a tab's stack (1.5 px cells) and in the header of a box that isn't focused (2 px cells). The cells sit on a grid fixed to the tile and light against the phone's 8×8 Bayer matrix (`ios/App/Dither.metal`), drawn on a small canvas (`app/src/components/WorkingShimmer.tsx`). Each mate sweeps at its own phase, so two working tiles side by side are out of step. One shared animation frame drives every shimmer, at 24 fps, only while some mate is running, and a tile is repainted only when its lit cells change. Prototype: [working-dither.html](designs/working-dither.html).
- **A badge** sits on the top-right corner of the mate's tile, wherever the tile shows: a tab's stack, the box header, the hover card and chips.

Each state has a distinct shape as well as a colour, so it reads in greyscale and for colour-blind users.

| Status | Shape | Colour | Motion |
| --- | --- | --- | --- |
| `running` | No outline. A diagonal band of dither cells sweeps across the mate's tile | `text` at 80% (ink), never the accent | One sweep every 1.4 s; under Reduce Motion it holds still with the band mid-tile |
| `waiting` | No outline; a small dot bottom-right of the tile if there are unread replies | Tint of the mate | None |
| `ask` | A filled "?" badge, plus a full outline. If the mate set a badge emoji, the emoji on a glass disc with a 2 px amber rim | Amber `#FFB020` | The outline breathes (opacity 60% to 100%, 1.2 s), and it is still under Reduce Motion |
| `stalled` | A dashed outline | `dim` | None |
| `error` | A filled "!" badge, plus a full outline | Red `#FF5A5F` | A single shake of the tab and the box when it first appears |

#### Badge emoji

A mate can put one emoji in the top-right badge slot with `set_status` (when and why: [BEHAVIOR.md](BEHAVIOR.md#badge-emoji)). The rule for the design is that the two states that need you, `ask` and `error`, must still read at a glance, from across the screen and in greyscale.

| Status | What the badge shows |
| --- | --- |
| `error` | Always the red "!". An emoji is never shown, whatever the mate set. |
| `ask` | The emoji, on a glass disc with a 2 px amber rim, inside the amber breathing outline. Without an emoji, the amber "?". Approvals, merge cards and the channel dialog always show "?". |
| `running`, `waiting` | The emoji on a glass disc with a 1 px `edge` hairline, or nothing. The running shimmer and the unread dot are unchanged. |
| `stalled` | Nothing. The dashed outline says it. |

- The disc is 2 px larger than the "?" and "!" badges, so the emoji has room, and it overlaps the tile's top-right corner the way they do.
- It pops in (scale 0.4 to 1 with a small overshoot, 220 ms); under Reduce Motion it cross-fades like everything else.
- The emoji is added to the tile's accessibility label after the note; the badge itself is hidden from VoiceOver.
- The hover card and the box header don't repeat the emoji.

The menu bar icon mirrors the most urgent state across all mates: `ask` beats `error`, which beats everything else. It shows a small badge with a count of mates in that state.

### Motion

- Default easing is `cubic-bezier(0.2, 0.8, 0.2, 1)`. Durations are 160 ms for small changes and 260 ms for boxes moving.
- **Minimize:** the box scales down and travels to its tile in the workspace tab (260 ms), and the tile does one soft pulse when it lands.
- **Detach:** on the first sent message the box lifts 12 px off the input bar and separates with a 4 px gap that grows to its own position (260 ms).
- **New mate:** the tile drops into its workspace's stack with a small overshoot (220 ms).
- **Switch workspace:** the current tab's highlight slides to the new tab with a slight spring (340 ms).
- Under macOS Reduce Motion every animation is replaced by a 120 ms cross-fade.

## Theming

A theme is three colours per scheme: a background, a text colour and an accent. Every surface and every shade of text is mixed from those three, so a theme is six hex values (Warm ink adds a few tuned tokens, below). You pick the theme, the scheme, the window style, the density and the accent on Setup's [Look & feel](#setup) page and in Settings › Look & feel. Each choice applies at once.

### Tokens

A mix is in sRGB: "text 2% into `bg`" is the background with 2% of the text colour. An alpha token is that colour at that opacity over whatever is behind it.

| Token | Made from | Use |
| --- | --- | --- |
| `bg` | The background | The window behind the boxes |
| `pane` | Text 2% into `bg` | Mate boxes |
| `sidebar` | Text 4% into `bg` | The Inbox column and the Settings sidebar |
| `card` | Text 5% into `bg` in dark, white in light | Cards in sheets |
| `raised` | Text 8.5% into `bg` | Menus, popovers, the hover card and the current tab's highlight |
| `text` | The text colour | Body text |
| `dim` | Text 63% into `bg` | Meta, notes, placeholders and the mate's own words on an approval card |
| `faint` | Text 48% into `bg` | Workspace numbers, key hints and counts |
| `edge` | Text at 11% alpha (12% in light) | The hairline around every surface |
| `edge-strong` | Text at 20% alpha (22% in light) | The window's edge, chips and the current tab |
| `fill` | Text at 8.5% alpha | Selected rows, buttons and your message bubble |
| `hover` | Text at 4.8% alpha | Hover |
| `running` | Text at 80% alpha | The `running` shimmer |
| `accent` | The accent | The one primary action on a surface, focus rings and links |
| `on-accent` | White on a dark accent, and `bg` (near black in light) on a light one | Text on the accent |
| `accent-soft` | Accent at 9.2% alpha | Secondary buttons |
| `accent-ring` | Accent at 12.7% alpha | The focus ring around the input bar |

The accent never marks a status: a running mate is drawn in ink (`running`), and a selection uses `fill`. The nine mate tints, amber `ask`, red `error`, the green of a passing check and the sand Later crescent keep their own values in every theme.

### Themes

| Theme | Dark: background, text, accent | Light: background, text, accent |
| --- | --- | --- |
| Warm ink (Default) | `#16110F`, `#EFE6DF`, `#EFE6DF` | `#EBE6E1`, `#1C1714`, `#1C1714` |
| Cool | `#0F1115`, `#E6E9EF`, `#3D6EF5` | `#F7F8FA`, `#1B1E24`, `#2F63E8` |
| Ember | `#16110E`, `#E8DDD4`, `#EC9150` | `#FAF4EE`, `#3F3027`, `#C8622F` |
| Moss | `#0E1410`, `#CFDCCF`, `#5FCF8A` | `#F2F8F2`, `#2E4231`, `#2F9A5C` |
| Plum | `#14101B`, `#DDD4EC`, `#A98BFF` | `#F7F4FB`, `#3C3350`, `#6D4FD0` |
| Graphite | `#121212`, `#D4D4D4`, `#F2F2F2` | `#F4F4F4`, `#1A1A1A`, `#1A1A1A` |
| Rose | `#171115`, `#E6D3DC`, `#F27BA3` | `#FCF4F6`, `#4A3540`, `#C4416E` |

Warm ink is the Default theme: ttyl's look before themes, so its accent is the ink itself. It is the one theme with tuned tokens: its `pane`, `card`, `dim`, `edge`, `fill`, `hover` and `running` keep their exact values from before themes instead of being mixed (`tuned` in `app/src/lib/themes.json`). The six after it are the themes the [prototypes](designs/README.md) show. There, Cool is the one named "Default".

### Choices

- **Color scheme.** Auto (the default) follows macOS. Light and Dark keep that scheme whatever macOS uses.
- **Window style.** Classic (the default) keeps every surface opaque. Glass shows the desktop through the window at 72% opacity over a 40 px blur with 170% saturation, and through the boxes at 75%. Reduce Transparency turns Glass into Classic.
- **Density.** Comfortable (the default) or Compact. Compact cuts row padding and the gaps between groups by about a quarter (on the iPhone, row padding goes from 11 to 8 pt and group gaps from 14 to 10 pt). Type sizes don't change.
- **Theme.** A row of tiles, one per theme, each showing "Aa", a `@mate` chip and the accent. The row scrolls sideways. Picking a theme resets the accent to the theme's own.
- **Accent.** The first swatch is the theme's own accent. Then come six swatches: blue `#3D6EF5`, sky `#4FB4F2`, green `#35B27A`, orange `#E8963A`, pink `#EC5F8F` and violet `#9B6CF2`. There is no red swatch, since red is `error`.

### Contrast

`dim` text has to pass 4.5:1 on `pane` in every theme and scheme (see [Accessibility](#accessibility)). These numbers are the WCAG contrast of the mixed colours from the table above:

- `dim` on `pane` passes in every dark scheme (5.4:1 or more) and in the light schemes of Warm ink, Cool and Graphite (4.5 to 4.7:1).
- The light schemes of Ember, Moss, Plum and Rose come out at 3.5 to 3.8:1 from the mix alone, so the engine raises `dim`'s share of text in 0.5% steps until it reaches 4.5:1 (about 70 to 73%). `dim` on `raised` is under 4.5:1 in every light scheme.
- `faint` is 2.4 to 4.2:1 everywhere, so it carries only text that something next to it also says.

`dim` on `raised` stays a known gap: menus and the hover card keep `dim` to short labels.

### On the iPhone

**Match the Mac** is on by default: the iPhone uses the Mac's theme and accent. ttyld keeps them, so a paired phone reads them and follows a change. Turning it off in the phone's Settings › Appearance gives the phone its own theme and accent. The scheme (Auto, Light or Dark) and the density are the phone's own either way, and the phone has no window style.

The phone mixes its tokens from the same three colours with the same shares (`ios/App/Theme.swift`), and it draws a running mate in ink like the Mac. It keeps the Motion set and the dithered honeycomb ("Animated honeycomb", on by default).

## Surfaces in detail

### Menu bar icon

The ttyl crescent: a moon with one small star, drawn as an 18 px template image so macOS tints it. The full mark (app icon, site, favicon) is a warm crescent with a sky-blue mate tucked in its curve, on the wallpaper tile: the "later" in ttyl, with someone still up working (sources: `site/src/components/brand.tsx` and `site/public/favicon.svg`).

| Input | Result |
| --- | --- |
| Click | Toggle the [window](#the-one-window), with the input bar ready. |
| Right-click or ⌥-click | Menu: New mate · Open ttyl window · Arrange boxes · Workspaces… · Team stand-up · Skills… · Routines… · Profiles… · Apps… · Phone… · Reopen · Voice · Speak replies · Setup… · About ttyl · Quit ttyl. Each opens the window on what it names. |
| Badge | Count of mates in `ask` (amber) or `error` (red) |

### Workspaces

Mates are gathered by **workspace**: a project, whose mates work on the same thing. Each workspace is a tab in the window's title bar, and the tabs sit in one row between the Inbox button and the Settings gear. Tabs sit 8 px apart, so two tabs' status outlines (each drawn 2.5 px outside its tab) never touch.

**A tab** is 28 px tall. It holds the workspace's number (mono), a stack of its mates' tiles, and its name, which truncates past 150 px. The stack shows the first three mates in roster order, so the lead comes first. Its 18 px tiles overlap, and they spread apart while the pointer is on the tab. More mates show as `+N` after the stack, amber when a hidden one is in `ask` or `error`. A workspace with no mates shows its backlog count instead (a tray glyph and the number), or nothing when the backlog is empty, and its name in `faint`. The current tab sits on a `raised` highlight with an `edge-strong` hairline. Switching workspace (a click, ⌥⌘1–9, a mention) slides the highlight to the new tab with a slight spring (340 ms).

**The tab's outline** shows its most urgent mate, drawn as [Status](#status) draws that state around the tab's own rounded border. `ask` beats `error`, which beats `stalled`. `running` has no outline: the working mate's tile in the stack shimmers instead. A workspace whose mates are all `waiting` or `running` has no outline. Each mate's own outline is on its box, and its state in words is in its box header and the hover card.

**A tile** is the mate's clip glyph in its tint, on a rounded square filled with the tint at 18% and edged with it at 35%. Its corners carry the mate's marks: the number bottom-left (mono, in a tab's stack only), the "?" or "!" badge top-right, the unread dot bottom-right, the Later crescent top-left, and a globe at its foot for a global mate, with a dashed rim when it is a guest from another project. The lead has no mark on its tile, since the corners are full. It leads the stack and reads `lead` in the hover card, its box header and the project view.

**The hover card.** Hovering a tab opens a card under it. The card's head is the number, the name and "4 mates · 64 in the backlog". Then comes one row per mate in roster order: the tile, `#3 research · running · 2 min`, a quiet tag (`lead`, `guest from site` or `global`), the `set_status` note on a second line, and the mate's key on the right. A workspace with no mates says so and counts its backlog. The foot reads "Click to show its boxes · ⌘K finds it by name".

**When the row runs out of room,** it never wraps and never runs off the window. The tabs that don't fit fold into "…" at the end of the row. The current one stays, then those whose mates need you, then those with mates. Among equals, the highest number folds first. "…" turns amber when a folded one needs you. Clicking it lists the folded workspaces (number, stack, name and "needs you"), and ⌘K finds any workspace by number or name.

Workspaces are the owner's projects, numbered from 1 with no cap: ttyld picks each new one's number and never reuses one. A workspace exists while it has a mate or once it is created, so an empty one shows as its number and name. The tab row has no "+": a new workspace comes from `/workspace create`, ⌘K, or the + tab in Workspace settings. Mates start in the workspace you are in (the one you last picked, or the one holding the mate you target), or in the one a mention names: `@pam:2` starts `pam` in workspace 2. Workspace 1 always exists; removing another (`/workspace remove 2`, or Remove in its settings) moves its mates to 1 and deletes its settings and variables.

**Keys.** Each workspace's mates run in its roster's order: the lead, then its own mates by number, then the global mates invited in. In the current workspace the first nine are ⌘1 to ⌘9, whatever their numbers: in a project with #7 leading, #4 and #12, ⌘1 is #7 and ⌘3 is #12. A key with no mate does nothing and says so over the bar. Holding ⌘ alone for 400 ms opens the current tab's hover card, which shows each mate's key. Letting go, or any other key, closes it (no fade with reduced motion). A tile keeps the mate's number, since `#3`, `@name` and the inbox still name mates by number. ⌥⌘1 to ⌥⌘9 switch to workspace 1 to 9. Drafts follow the mate, not the key.

| Input | Result |
| --- | --- |
| Hover a tab | The hover card. |
| Click a tab | Show that workspace: its mates' boxes open and tile, every other box tucks away. |
| Click a tile | Open the mate's box, or focus it if it is open. Also sets the sticky target and makes its workspace the current one. |
| ⌘-click a tile | Add this mate to the sticky target, or remove it. This is how you target a group. |
| Double-click a tile | Expand the box over the others. |
| Right-click a tile | Rename · Minimize · Move to workspace (each other workspace, or a new one) · Archive mate |
| Right-click a tab | Settings… · Open project |

A mate hidden behind `+N` is reached by its key, ⌘K or `@name`, or by clicking the tab to show its box.

Mates aren't capped; nine sessions run at once. A tenth puts the idle mate that has been quiet longest to sleep, and when none is idle the start asks you to wait or archive one (see [BEHAVIOR.md](BEHAVIOR.md#how-many-mates)). Mates numbered past nine are reached by name, ⌘K or `@name`.

**Workspace settings.** Settings… in a workspace tab's right-click menu (or "Workspaces…" in the menu bar menu) opens its settings in the [Settings sheet](#sheets): a row of workspace tabs, the mates in it as chips, then:

- **Name**, shown in tooltips and the Move menu.
- **Directory**: where its mates work, in place, typed or picked with **Choose…** (the macOS folder sheet). Empty, each mate works in its own folder.
- **More directories**, as chips in a search box: other repositories or folders the mates work in beside the first, for work that spans them. See [New workspace](#new-workspace) for the list.
- **Each mate in its own git worktree**, a checkbox, off by default: off, mates edit the directories directly; on, each mate gets its own worktree of every repository, so mates never touch each other's or the owner's checkout. Setting up the coding team turns it on.
- **Context**: Markdown every mate in the workspace gets as a system note before anything else, and again whenever it changes.
- **Environment**: KEY / value rows. Values are write-only: a saved one shows as dots, typing replaces it, × removes it. `TTYL_`, `ANTHROPIC_`, `CLAUDE_`, `HOME`, `PATH`, `USER` and `SHELL` are refused.
- **Cleanup**: one line on the last sweep ("Cleaned up 5 hours ago: removed 3 worktrees and deleted 1 branch.") with **Clean up now**, then what it kept for this workspace, one row each: the worktree (`c_8/web`) or repository and branch (`acme/api · ttyl/spike`) in mono, and why in dim text ("uncommitted changes", "unpushed commits").

#### New workspace

`/workspace create` opens the form above the input bar: Name and Directory side by side, then More directories, Environment and Context across, and the worktree and coding team checkboxes by the buttons (the team turns worktrees on). It never runs off the top of the window: past its height the fields scroll while the header and buttons stay. ⌘⏎ creates, Esc cancels (Esc in the repository list only closes the list).

- **Directory**: a path field with a folder icon and **Choose…**. ttyl looks at the folder as it changes: whether it exists (a quiet "No folder there yet" if not), whether it is a git checkout, and which `.env` files it has.
- **More directories**: picked folders and repositories show as chips (GitHub mark or folder icon, a lock for private ones, × to remove; Backspace in the empty box removes the last). Focusing the box opens a list under it, filtered as you type (name prefix first, then name, owner, description; every word must match), navigable with ↑ ↓ and ⏎:
  - The owner's GitHub repositories, once signed in. A footer says who is signed in, with *Change which repositories* (the app's install page on GitHub) and *Sign out*.
  - *Sign in with GitHub to search your repositories*, when not signed in. It shows the one-time code large in an amber card (with a copy button and a line saying to paste it on GitHub's "Authorize your device" page) and *Copy code and open GitHub*, which copies it and opens github.com/login/device. GitHub never opens before the code is on screen. Once GitHub says yes the card goes away and the list fills in by itself.
  - *Add a folder…* (the folder sheet: a checkout, a folder of checkouts, which becomes a source with a checklist, or any other folder as it is), and typing a path starting with `/` or `~` offers it the same way.

  GitHub picks are cloned to `~/ttyl/repos/<owner>/<name>` when the workspace is saved (the button reads *Cloning owner/name…*); one already there is reused.
- **Environment**: KEY / value rows, values hidden as dots until the eye button shows them. Names are upper-cased as you type and marked red if ttyl would refuse them. Pasting `KEY=value` lines into a name splits them into rows. When the folder has `.env` files, **Import .env** (a menu when there are several: `.env` first, examples last) reads one in: `export`, quotes and comments are understood, a key already there takes the new value, and names ttyl refuses are skipped and listed under the rows.

Saving restarts the workspace's idle mates when the directories, worktree choice or variables changed (with their recent conversation, like a profile change) and says which busy ones pick it up on their next restart. Moving a mate into a workspace with different directories, worktree choice or variables restarts it there too.

### The one window

ttyl has one ordinary macOS window (`main`), like a terminal multiplexer
where every mate is a session. It opens at launch (on [Setup](#setup) the
first time), and ⌥Space, a click on the menu bar icon or **Open ttyl
window** bring it forward with the input bar ready; ⌥Space while it has the
keyboard puts it away. Closing it only hides it: ttyl keeps running in the
menu bar, and coming to the front (⌘Tab, the Dock) brings it back. Every
menu bar item, notification and mate request opens it on what it names
(lib/stage.ts runs them):

- **Title bar:** the [workspace tabs](#workspaces), with buttons for the
  Inbox column on their left and [Settings](#sheets) on their right.
  Boxes from any workspace share the one view, side by side; the active
  workspace is where new mates start.
- **Tiles:** mates' boxes tile below (see [Tiling](#chat-box)). Drag a
  header onto another box to swap, drag a gap to resize, ⌘⇧E expand,
  ⌘⇧F focus mode, ⌘M / ⌘W put a box away, ⌘⇧W archive the mate, ⌘[ / ⌘]
  the side panel (the tile widens), ⌥⌘A arrange, ⌥⌘M minimize all (again
  brings them back), ⌘` cycle, ⌘1–9 the current workspace's mates in
  [key order](#workspaces), ⌥⌘1–9 a workspace, ⌘0 the inbox, ⌘K the palette.
- **Inbox column:** ⌘B (or the title bar's sidebar button) shows the
  Inbox on the left, every workspace's mates in Needs you, Working, Later
  and Settled; click one to focus its box. It starts closed and the tiles
  give it room while it shows.
- **Input bar:** along the bottom, talking to the focused box; the huddle
  opens above it.

Each box is a session: a tab strip under its header holds **Stream** (the
conversation, cards and live turn) first, then the terminals the session
owns. `+` (or ⌘T) opens a Terminal; it also offers **Run a command…** and
**Neovim…**. ⌃Tab walks the tabs; ⌘⇧W on a terminal tab closes it.
Terminals are run by ttyld in the mate's worktree, survive the window
closing, and replay their scrollback on attach. nvim tabs have
`TTYL_MATE` set, so ttyl.nvim's `ga` asks this session's mate.

The Stream sets its text in a centred column at most 640 px wide, so a
wide box (a single box, an expanded one, focus mode) keeps its lines
short. Your messages sit at the column's right edge. Terminal tabs stay
left-aligned at the box's full width.

Mates can open tabs in their own session too (a dev server, a file in
nvim). Those never take the keyboard: the tab appears with a blue dot
until you look at it.

### Sheets

Settings, Setup, the import sheet and the project view open as a sheet inside the window: it covers the tiles
and the input bar under the title bar, opaque, its panel centred up to
880 px wide. Esc or × closes it and the input bar takes the keyboard
again. Asking for a mate (a notification, the menu bar) or ⌥Space closes
it too.

**Focus mode** (⌘⇧F, or the focus button in a box's header) attaches one mate's box above the input bar, as wide as the bar, and tucks every other box away. Opening another mate while focused moves the focus to it. ⌘⇧F again, expanding a box (⌘⇧E), or arranging (⌥⌘A) ends it and the other boxes come back to their places.

### Chat box

**Shape.** The default is 420 × 520, the minimum is 320 × 240 and the expanded size is 720 × 640. Its background is `pane`. In the Classic style it is opaque, focused or not, with no blur or vibrancy, so nothing behind it shows through. Glass lets the desktop through at 75% (see [Theming](#theming)). Its messages have no scrollbar: the rail down the right edge stands in for it. It has a 2 px top hairline in the mate's tint. While the box isn't focused, its edge wears its mate's status outline (see [Status](#status)).

**Header (36 px).** It shows the mate's tile, then `#3 research`, with a quiet `lead` tag on the project's lead, then the session chip with the current session's title. The status in words (`running · reading 4 files`) sits on the right, with the state word in ink for `running`, amber for `ask` and red for `error`. Hovering the header shows four icon buttons over the status: focus mode (⌘⇧F), minimize (⌘M), expand or shrink (⌘⇧E) and close box (⌘W). The whole header is the drag handle: drop the box on another to swap their places. Double-clicking the header expands the box.

**Session switcher (⌘⇧S, or the session chip).** It opens under the header, as wide as the box, with the caret in its filter. It lists three groups: **New session** (`/clear`), **{name}'s sessions** newest first with the current one marked "current", and **From the backlog**, the project's backlog newest first, each with its agent's mark and age. Typing filters every group by title or agent, and each group's count reads "2 of 9" while filtered. ↑↓ move, ⇥ and ⇧⇥ jump between groups, Esc closes. ⏎ starts a new session, resumes one of the mate's (the current one has nothing to resume), or picks a backlog session up into this mate, with 5.4's "Picked up … from the backlog" line in the box. → reassigns one of the mate's sessions through the input bar's roster. After any of them the input bar takes the keyboard. It starts on the newest session the mate could move to, so ⌘⇧S ⏎ goes back to the last one. ⌘K "Switch {name}'s session…" opens it on that mate's box, open or not, and ⌘⇧S in the input bar opens it on the addressed mate's, so ⌘1 then ⌘⇧S switches the lead's session. It fades in over 140 ms, and not at all with reduced motion.

**Messages.**
- Your messages are right-aligned in a subtle bubble (`text` on `fill`).
- A mate's messages have no bubble: plain text, left-aligned, so long answers read like a note rather than a chat log. A reply that arrives while the box is open develops in word by word in the mate's tint (Rare UI's streaming response); history shows at once. Replies, and other mates' messages in the box, render markdown the way GitHub does in comments: tables, task lists, strikethrough, nested lists, quotes and alerts (`> [!NOTE]`), headings, line breaks where the mate broke the line, images from GitHub, the HTML GitHub allows (`<details>`, `<kbd>`, `<sub>`…), and fenced code with highlighting and copy. Code is coloured with GitHub's own syntax palette for its language (shell, diffs, TOML, Rust, TypeScript, Swift and some forty more), the header names the language, and a fence left without one is guessed from clear signs (a `$` prompt, `fn … {`, valid JSON) or stays plain. Any other tag shows as typed, so `<Box>` in a sentence stays words. Nothing is set as raw HTML: the parsed tree is walked into the page through an allowlist.
- **References.** A mate's words are a developer's notes, so the box picks out what you'd want to click or read as code (`app/src/lib/refs.ts`). Paths (`lib/ops`, `~/Library/Caches`), file names with a known extension (`CLAUDE.md`), flags (`--strict`), snake case and `_id`, calls (`open()`) and Rust paths (`core::helpers`) show as inline code even without backticks. `#10` opens that helper's tab in the side panel, `#3` opens another mate's box, and any other `#880` or `owner/repo#880` opens in the side panel. A bare `#880` means the workspace's GitHub repository the conversation named last (a github.com link, `owner/repo#N`, or `owner/repo` in backticks), else the repo of the pull request this mate (or its helpers, its parent, or its workspace) linked last, else the workspace's first GitHub repository (`github` on `WorkspaceView`, read from each checkout's remote); with no GitHub repository in the workspace, the one the conversation named. Ranges (`#880–#888`) and pairs (`#887/#888`) link each number; inside code they stay code. A pull request the mate linked opens its own URL. `https` links open in the browser and show short (`owner/repo#79` for a GitHub pull request). Every link shows where it goes on hover, nothing else becomes a target, and nothing opens without a click. A `#N` with no mate and no repo to point at stays text. Approval cards stay plain text.
- A web search the mate runs shows as Rare UI's web search pill between messages: it shimmers with the query while the search runs, then reads "Searched 6 sites" with the sites' initials. Clicking it opens the sources as cards; a card opens in the browser. Only http(s) links are shown, at most twelve.
- Code blocks use Rare UI's code block on smoked glass: a header with the fence's language and a copy button, highlighting tinted with the mate's colour, and line numbers past four lines. Highlighting loads the first time a reply has code.
- A message that was sent to several mates shows a small "to #2 #4 #5" line above it.
- Files the mate sent appear as chips (icon, name and size). Click to open and ⌥-click to reveal in Finder.
- Timestamps appear only on hover and between messages more than 10 minutes apart.

**Status, inline.** While the mate is `running` or `stalled`, Rare UI's AI status sits inline at the foot of the conversation: an animated icon and a shimmering label picked from the latest `set_status` note (Researching, Analyzing, Writing or Thinking), the note itself, and the time in this status. A reply that took more than five seconds gets a quiet "Worked for 1m 04s" line above it. The same live line shows in the tab's hover card. Progress never adds chat messages.

**Live turns.** Under the live status, the box shows what the mate is doing as it does it, the way a coding agent's terminal would: each tool it runs as one quiet mono line (`Bash bun test`, `Edit app/src/lib/routing.ts`), the text it writes between tools, its thinking in italics (two lines, click for all), a failed tool in red, and the words it is writing right now as they stream, in full colour with a caret. The latest six steps show; "N earlier steps" unfolds the rest. ttyl's own tools (reply, pass, set_status) never show: the reply is the message itself. When the turn ends the steps fold away and the reply lands; its "Worked for 1m 04s · 12 steps ›" line unfolds them again. ttyld keeps the running turn and the last eight finished ones in memory only (`GET /v1/mates/{id}/turns`, `turn` events), so a box that opens late still shows the turn, and nothing about it is written to disk. The SDK worker streams with `includePartialMessages` and sends the draft at most every 120 ms (`channel/src/activity.ts`).

**Rail.** Rare UI's proximity sidebar runs down the box's right edge once there are three messages: one short dash per message (yours longer), the last 40. Dashes grow as the pointer nears them; hovering names the message and a click jumps to it.

**Scrolling.** The box always follows the conversation: every update (a message, a search filling in, a status change, a card) scrolls to the newest line, and so does content that grows after it lands. Scrolling up to read holds the box still until the next update.

**Footer.** Empty, except while an approval or question is pending (see [Ask moments](#ask-moments)).

**States.**

| Box state | What it looks like |
| --- | --- |
| Attached | Sits directly above the input bar, centred. Only before the first message of a new mate. |
| Tiled | Every open box has a place (see "Tiling" under [Chat box](#chat-box)). |
| Expanded | Covers the whole tiling area; the others keep their places behind it. ⌘⇧E again puts it back. |
| Minimized | Not drawn; lives as its tile in the workspace tab. |
| Several open | They share the screen side by side. ⌘\` cycles focus. |

**Tiling.** Boxes never overlap. They share the window's area under the title bar and above the input bar (and beside the Inbox column while it shows), in columns side by side with 8 pt gaps; a column can hold several boxes stacked.

- **Opening** a box gives it a share: a column of its own while one still fits at 320 pt wide, otherwise it joins the column with the fewest boxes (the rightmost on a tie). Tiles glide to new places in 200 ms without overshoot.
- **Hiding or closing** a box gives its space back to its neighbours.
- **Drag a header onto another box** to swap the two. The box follows the pointer and the box under it shows "Drop to swap".
- **Drag the gap between two boxes** to move that split. No box gets narrower than 320 pt or shorter than 200 pt. A new box still takes an even share; the others keep their proportions.

The behaviour follows the spaceman tiling window manager (github.com/anomalyco/spaceman); no code is shared. The rules live in `app/src/lib/tiling.ts`.

**Arrange.** ⌥⌘A evens out every share and puts an expanded box back; ⌥⌘M minimizes them all and remembers which; pressed again while none shows, those boxes come back.

### Helpers and side panels

Proposal and mockups: [ttyl Helpers and Side Panels](https://claude.ai/artifact/M78KLsLX7j2DvR8oTu4f7A). A mate can hand work to subagents. Built so far: Claude Code's own subagents (the Agent tool, including agents plugins define), which ttyl tracks and you can watch.

- **Chips.** The box footer shows one chip per subagent: the Claude mark, its name (the name the mate gave it, else its description), and a status dot. A grey dot pulses while it runs; green means done, red means failed. Running ones always show. Finished ones show for ten minutes, at most four chips, then "+N".
- **Side panel.** Clicking a chip opens the subagent in a 360 pt panel that grows out of the box's right edge. It is part of the same window, split from the box by a hairline, with no gap between them. Dragging the hairline resizes the two against each other (the panel from 260 pt, the conversation never under 320 pt); ←/→ move it when focused (⇧ for bigger steps), a double-click resets it to 360 pt, and the width is remembered for every box. The box's column gets 360 pt wider, taken from the other columns but never below their minimum. Closing the panel gives the room back. Several open subagents are tabs. ⌘] opens the panel or moves to the next subagent, and ⌘[ closes it.
- **Artifacts** open in the same panel, as a tab beside the box's session ([ARTIFACTS.md](ARTIFACTS.md), "Rendering on the Mac"). Clicking an artifact card in the Stream opens it there, with its version picker and Preview, Source and Changes. The Stream stays in view, so you read the artifact while you ask for a change and watch the reply land and the tab move to the next version.
- **Inside.** A meta line shows its type, status, time, tool calls and tokens. Below that come the "asked by" card (its prompt), its transcript (text, plus tool calls in mono), a live summary line while it runs, and at the end its report ("handed back to #1 research") or why it failed. ■ stops it.
- **Notes.** Claude Code takes no messages into a subagent from outside, so the panel's input says "via #1 research". Your note goes to the mate as a steered message asking it to pass the note on with SendMessage.
- ttyld keeps subagents in memory only, the last 24 per mate with up to 400 transcript lines each. A worker restart marks running ones stopped.

**Helpers** are mates another mate started to take part of its work. Each is an ordinary mate with a `parent`: its own session (Claude, or Codex or another agent by model), the shared plugins, and its parent's profile, workspace, effort and permission mode.

- **Starting one.** A mate calls its `start_helper` tool (task, optional name, model and Claude Code agent type). You type `/helper [model] <task>` with one mate addressed (`POST /v1/mates/:id/helpers`). And a background Agent call in a Claude mate (`run_in_background: true`, which pstack's arena and swarm use) becomes a helper: the worker's PreToolUse hook starts it and tells the mate where its work went, so plugins that fan out get helpers you can steer.
- **What it hears.** Its first message is the task, shown "from #1 research". Each reply it makes also reaches its parent, as "Your helper #10 tray-repro says: …". The parent can `message_helper` and `close_helper` it by name or number.
- **Where it shows.** Not in the workspace tabs, the palette, `@all` or the nine ⌘ keys: helpers are numbered from 10 and live in their parent's box. Their chips come first in the footer strip, with a solid edge, the agent's mark and a dot (pulsing while working, amber when it needs a yes, red on a problem, green when idle). Opening one shows it as a tab in the same side panel as the quick agents: model, agent type, status and "close helper"; its conversation; its approval card, which opens the tab by itself when one arrives; and an input marked "direct" that sends to the helper as is (a steer while it works). Anything that would open a helper's own box opens its parent's.
- **Limits.** At most four open helpers per mate, and a helper can't start one. They don't count against the nine running sessions. Archiving a mate archives its helpers.

Next up: pop a helper out into its own box, and a worktree per helper so parallel ones don't step on each other.

### Pull request tab

A pull request opens as a tab in the same side panel, next to helpers. Design notes: [GitHub side panel, browser panel and developer text](https://claude.ai/artifact/9W4DchvNRWx5wFNgvrwzg4).

- **Opening it.** Click a PR chip in the box header, a `#N` or `owner/repo#N` that isn't a helper or a mate, or a github.com pull or issue link in any reply. ⌘-click opens github.com instead. The tab shows the PR glyph and `#N`; when GitHub says the number is an issue, the tab shows the issue and the issue glyph.
- **Meta line.** State pill (green open, grey draft, purple merged, red closed), `head → base` in mono, `+adds −dels`, then refresh and GitHub ↗. It reads again every minute while the PR is open.
- **Summary.** Title and number, author, commits, files, last update. One readiness line with a light: ready to merge, conflicts with base, behind base, blocked, some checks fail, checks running. The checks card lists failures first (each opens its run); when any fail, "Ask #N to fix the checks" sends the mate their names and the branch. The description, comments and reviews render with GitHub's own HTML for them (`body_html`), so they read exactly as on github.com, mentions, emoji and private images included; without it the app renders the markdown itself, the same way. An open PR ends with a merge method menu (squash, merge commit, rebase) and Merge…, which asks once more before it merges.
- **Files.** One card per file: status letter, path, `+/−`. Diffs over 400 changed lines start folded. Click any line to leave a note for the mate; notes show under their line in amber, and the foot says "Send N notes to #2 code". They go as one message listing `path:line`, the code and the note.
- **Issues.** A number that isn't a pull request opens as an issue in the same tab: state and labels, title, author, assignees, the description and comments. "Give to #2 code" sends the mate the issue as its next task. The foot comments, closes (as done or not planned) or reopens it.
- **Watching.** While you're signed in to GitHub, each open pull request a mate linked is read every two minutes. Its mate gets a message "from GitHub" when checks fail on a new push, it starts conflicting with its base, or a review or comment arrives. Comments alone wake it at most three times in a row.
- **Conversation.** Comments, reviews (approved in green, changes asked in red) and line comments with `path:line`, oldest first, each linking to GitHub by its time. The foot comments on GitHub as the owner, and on an open PR also approves or asks for changes (which needs a note). Signed out, it says to sign in to GitHub instead.

### Input bar

The input bar is 720 px wide and 52 px tall, centred along the bottom of the [window](#the-one-window). The global hotkey (default ⌥Space) brings the window forward with the bar ready. Esc in an empty bar clears the target, then closes the huddle.

From left to right it holds:

1. **Target chips.** One chip per target: glyph in tint, then `#3 research`. `all` shows as a single chip. With no target, the chip reads `auto` in a project with mates (the router picks one; the placeholder reads "Ask this project…") and `new` in an empty one. ⌘K New mate sets an explicit `new`. ⌫ on an empty field removes the last chip.
2. **The text field.** Multi-line up to 6 lines, after which it scrolls. ⏎ sends and ⇧⏎ adds a new line. ⌘⏎ sends to the background (see [Inbox](#inbox)).
3. **Stop (■).** Shown while an addressed mate is working. Click it or press ⌘. to stop the turn; anything queued behind it still runs. The box header has the same button.
4. **The model picker.** Rare UI's model picker: a small pill with the addressed mate's agent mark and model (`Opus 5.5 · high · plan only` when effort or permissions aren't the defaults). Clicking it unfolds a panel from the pill: a **Search models** field (each word matches from the start of a word in the model, its agent, its maker or its note), then every model of every agent this Mac has, grouped under the agent, the current one checked. ↑↓ moves, ⏎ picks, Esc closes. Under the list, the highlighted model's note ("Fastest for quick answers") and, with one mate addressed, two segmented rows: **Effort** (Default, Low, Med, High, XHigh, Max) and **Permissions** (Ask first, the default, Accept edits, Plan only or Auto). Setting effort or permissions leaves the panel open; they apply from the mate's next step, with no restart. Picking a model closes it and switches the mate, which restarts on the new model at once if idle, or after its turn. With no mate addressed it sets the model of the next new mate. Agents this Mac lacks are named at the foot. Full access is never offered, because the ask strip is ttyl's safety net.
5. **The mic button.** Its state matches the voice mode (see [Voice](#voice)).

**Attachments.** Drag files, folders or images from Finder onto the bar, or paste a screenshot or copied file into the field. They wait in a strip above the bar (images as a small preview with no name, the rest by name and size, × to drop one) and go with the next message, which can be empty apart from them. Finder drops go by path; a paste is saved by ttyld first. In the box, a message shows its images as previews (from ttyld, `POST /v1/previews`) and the rest by name under its text. At most 20 per message. A text paste over 16,000 characters or 300 lines goes as a text file (`Pasted text … .txt`) instead of filling the field; ⌘⇧V pastes it inline anyway.

**Snapshot from any app.** Press both ⇧ keys together, wherever you are, and the screen turns to the system crosshair: drag over what a mate should see, or press Space and click a window (Esc cancels). The picture lands in the bar's attachment strip and the bar comes forward, so you type a line and send. The menu bar menu has "Take a snapshot" too. Snapshots are saved under `~/Library/Caches/ttyl/snapshots` and kept 30 days. macOS asks for Screen Recording the first time; onboarding offers it as optional. Holding ⌘, ⌃ or ⌥ with the shifts doesn't count, and holding both shifts fires once.

**Quoting a reply.** Select text in a mate's reply and a **Quote** button appears over it. It puts the selection in the input bar as a Markdown quote ("pam said:" then `> ` lines), addresses that mate and puts the caret after it.

**Notes on a reply.** Beside **Quote** is **Note**: type what you think of the selected text ("I don't agree") and press ⏎. Notes wait in a strip above the bar ("On #1 research: “…” I don't agree") and all go with your next message to that mate, each as a quote with your note under it, ahead of what you typed. **×** drops one. A note on a mate that closes goes away.

**Drafts.** Each mate has its own draft. Type to pam, press ⌘2 for eng, and pam's text waits for you; ⌘1 brings it back. A draft belongs to the mate, not the key: when the lead changes and pam moves to ⌘2, its draft goes with it. Text typed before you pick anyone comes along to the first mate you pick, unless that mate already has a draft. Drafts survive restarting the app; a closed mate's draft is dropped.

**Stash.** ⌘S puts what's in the field (text and attachments) in the stash and clears it. ⌘S on an empty field brings the newest one back, wherever you are, so a prompt written for the wrong mate moves in two keys. "2 stashed" beside the chips lists them: click one to restore it (the field's own draft swaps into the stash), **×** to delete it. Up to 20 are kept.

**A mate as context.** Drag a mate's tile from its workspace tab onto the bar (it outlines while you hover) and a "Context: #3 eng" chip joins the strip. Your next message ends with a line telling the mate to read that box with `read_box` first, so it knows what eng did without you pasting it. A mate is never pointed at its own box.

**Earlier prompts.** ↑ in an empty field brings back your last prompt to the addressed mate, and again for the one before; ↓ goes forward to an empty field. Editing a recalled prompt makes it a new draft. With no mate addressed, ↑ walks what this bar sent since it opened.

**Queued messages.** A message sent while the mate is busy waits behind its turn. When the bar targets that one mate, a strip above it lists what waits, oldest first (three, then "+N more"), each with **Send now** (stop the current turn and run this next), **Steer** (give it to the current turn without stopping it), **Edit** (take it back into the field; ⌥↑ for the newest) and **×** (remove). In the box, a queued message has a dashed edge until the mate starts on it. While the addressed mate is running, the empty field reads "⏎ queues, ⌥⏎ steers the current turn". ⌥⏎ sends straight in as a steer, which suits a correction like "use bun, not npm" that should change the work in flight rather than wait for it.

**Usage.** Your Claude plan's limits, as Claude Code reports them to the mates. The meter stays out of the way until a window is half used, then a small ring and "72%" sit left of the model picker, amber when Claude Code says you're getting close; hovering lists every window ("5-hour: 72% used, resets 20:30", "Weekly: 41% used, resets Sun 18:45"). When a limit is hit it becomes a chip, "● Sends at 20:30": ⏎ holds the message and it goes a minute after the reset, without you there. Clicking the chip switches to "Limit until 20:30" (messages go now and fail as they would). A held message shows in the queue as "at 20:30" with Send now, Edit and ×.

**Mention autocomplete.** Typing `@` (at the start or after a space) opens a popover above the bar, as wide as the bar, listing open mates (glyph, number, name, status), then `all`, then "new mate named …". It filters as you type, ↑↓ moves through it and ⇥ or ⏎ picks. Picked mentions turn into chips inside the text.

**Command palette.** ⌘K shows the input bar with a palette over it. The palette is one searchable list of app actions:

- talk to a mate, open its box, stop it, or archive it
- start a new mate, or message every mate
- switch, create or set up workspaces
- arrange, minimize or cycle boxes
- open each settings tab
- every / command, including Claude Code's and the plugins'

Type to filter: every word has to match, and labels that start with what you typed come first. ↑ and ↓ move, ⏎ runs, and Esc or ⌘K again closes. Each row shows its own shortcut where it has one, so the palette teaches the keys. Picking a / command puts it in the field for its arguments.

**Slash commands.** A line that starts with `/` is a command, not a message, as in Claude Code. Typing `/` opens the same popover with every command (name, usage, what it does); after the name it offers the arguments. ⏎ runs the line; a short note above the bar says what happened. Built in:

| Command | Does |
| --- | --- |
| `/workspace create [name]` | Opens a form above the bar with every workspace setting (name, folder, repositories, environment as `KEY=value` lines, context). ⌘⏎ creates it on the number ttyld picks and makes it the current workspace. |
| `/workspace remove <n>` | Removes workspace n; its mates move to 1. |
| `/workspace <n>` · `/workspace settings [n]` | Switches to workspace n · opens its settings. |
| `/model opus\|sonnet\|haiku\|default` | Same as the model picker. |
| `/settings [tab]` | Opens the Settings sheet. |
| `/stop` | Stops the addressed mate, like ⌘. or the ■ button. |
| `/rename <name>` | Renames the addressed mate (`PATCH /v1/mates/:id`); `/rename -` takes its name away. Offers the name it suggested. Claude Code's own `/rename` (a session title) isn't offered. |
| `/branch <name>` | Cuts one branch across every repository the addressed mate has a worktree of, all or nothing (`POST /v1/mates/:id/branch`). The box header then shows it as a chip. Without a name it says which branch the mate is on. |
| `/helper [model] <task>` | Starts a helper for the addressed mate, on its model unless one is named (`/helper codex fix the build`). It shows in the side panel on the mate's box. See [Helpers and side panels](#helpers-and-side-panels). |
| `/clear` | Saves the addressed mate's session and starts a fresh one, like a terminal, whatever agent it runs on (`POST /v1/mates/:id/clear`). The box draws a divider, "saved as …", and the session switcher under its header (⌘⇧S, or ⌘K "Switch {name}'s session…") lists the saved ones with the project's backlog: ⏎ resumes one, and the mate picks that conversation up where it left it (see "Session switcher" under "Chat box"). Typed on the phone or anywhere else, `/clear` does the same. |
| `/goal <criteria>` · `/compact` · `/context` · `/btw` … | Claude Code's own commands, as each open mate's session reports them (until one does: `/goal`, `/compact`, `/context`). The line goes to the addressed mates as typed and Claude Code runs it. `/goal` keeps the mate working across turns until the criteria are met. Terminal-only ones (`/login`, `/config`…) and ones ttyl has its own of (`/model`, `/rename`, `/clear`) are left out. |
| `/plugin add <source> [plugin]` · `/plugin remove <name>` · `/plugin` | Adds a Claude Code plugin for every mate in every workspace (a folder, `.zip`, git URL or `owner/repo`; a marketplace needs the plugin's name) · removes it · lists them. Also the Skills tab in settings. |
| `/<plugin>:<name> [args]` | A plugin's command or skill, listed under the built-ins. The line goes to the addressed mates as typed and Claude Code runs it. |

Plugins add their own commands to the same menu; those go to the addressed mate as typed (`/plugin:command args`), and Claude Code runs them. To send a line that starts with `/` as text, start it with `\`.

**Leading-name hint.** When the text starts with the name of an open mate followed by a comma or colon, that name gets a tinted underline and a matching chip appears, so you see the route before you send.

### Inbox

t3code's sidebar sorts tasks like email: Needs attention, Working, Snoozed, Settled. ttyl keeps the idea without a sidebar. Every mate (not helpers, which live in their parent's row) is in one group, worked out by ttyld (docs/SPEC.md, "Inbox"):

| Group | Who | Leaves when |
| --- | --- | --- |
| **Needs you** | An approval, question, merge or error; a reply you haven't seen; a helper that asks (shown on its parent's row); back from Later; stalled for 10 minutes | You answer, open it, settle it (⌘E) or put it off (⌘L) |
| **Working** | Running, or stalled under 10 minutes. ⌘⏎ sends land here | It replies, asks or fails |
| **Later** | Put off with ⌘L: 1 hour, this evening (offered before 17:00), tomorrow 9:00, or until it changes. Its notifications wait; an approval still shows on its tile | The time comes, or it replies, asks or fails. It comes back to Needs you marked "back", with one notification |
| **Settled** | Idle with its last reply seen; then settled sessions, each as its mate and title, newest first; then mates archived in the last 30 days | You message it (back to Working), ⏎ a settled session to resume it, or reopen an archived mate |

**Settled by a merge.** When a mate links a pull request, a small chip sits in its box header beside the state: `● #76`, green while open, grey as a draft, purple once merged, red if closed; hovering shows the repository and title, clicking opens it on GitHub. When the last open one merges and the mate is idle, it settles by itself, with one quiet line in its box saying which pull request did it. No notification: finished work shouldn't tap you on the shoulder.

"Later" is snooze under ttyl's own name, talk to you later, and wears the crescent from the logo: a small sand crescent at the top-left of its tile. Settled tiles fade to 45% until hovered or targeted. A mate settled for a day settles its session and sleeps, and with nine sessions running the idle mate quiet longest does the same to make room. Neither leaves the roster (see [BEHAVIOR.md](BEHAVIOR.md#how-many-mates)). A mate whose session settled shows once in Settled, as that session.

**The stack (⌘0).** ⌘0, the "N need you ⌘0" chip at the left of the bar, or Inbox in the ⌘K palette opens the stack directly above the bar, as wide as it. Needs you is open (and Working too when nothing needs you); the other groups are one line each, "WORKING (2)", with a rule and a chevron, like t3code. A row is the glyph tile with its status mark (amber "?", red "!", a dot for unread, the crescent for Later), `#3 name`, its workspace, and one line: the question or approval, the error, the first line of the reply, "Back from later · …", or "Until tomorrow 09:00 · …". Its age is on the right.

The highlighted row is the bar's target, so the stack works like an inbox you reply from:

| Key | Does |
| --- | --- |
| ↑ ↓ | Move the highlight (and the target). Prompt history waits until the stack closes |
| Type, ⏎ | Reply to the highlighted mate. It moves to Working and the highlight passes to the row that took its place |
| ⏎ on an empty field | Open its box and mark it read; for a settled session, open its mate's box in that session (resuming it first if it isn't the current one); for an archived mate, reopen it |
| ⌘⏎ · ⌘⌫ · ⌥1–9 | Allow, deny or answer, through the ask strip under the stack |
| ⌘O | Open its box and mark it read |
| ⌘E | Settle: mark it read (and bring it out of Later) |
| ⌘L | Later: a row of choices; 1–4, arrows and ⏎ pick, Esc cancels. A mate already in Later also gets "Back now" |
| ⇥ · ⇧⇥ | The next or previous group with rows, opening it |
| Esc | Close the stack (with an empty field) |

Clicking a row highlights it, double-clicking opens it, and clicking a group's line opens or folds it. The stack never opens by itself.

**Background sends (⌘⏎).** t3code sends with ⏎ and to the background with ⌘⏎. In ttyl ⏎ sends and shows you the mate, as before; ⌘⏎ sends with nothing opening:

| Target | ⌘⏎ |
| --- | --- |
| Nothing (`new`) or `@name:N` | Starts the mate unseen in the current workspace (or N). Its tile joins its workspace tab |
| A mate | Sends, and tucks its box away if it was showing |
| A busy mate | Queues behind its turn, the same way. ⌥⏎ still steers |
| `@all` or `@workspace:N` | Sends without opening the huddle |

The bar then empties and goes back to `new`, and the note in the field says who took it: "↗ #8 scout is on it in workspace 2 · ⌘8 opens". When the mate replies it moves to Needs you and notifies like any reply. The placeholder for a new mate mentions ⌘⏎.

### Answering from the keyboard

Whatever a mate is waiting on can be answered without the mouse, and plain keys always type in the input bar.

- **Ask strip.** When the input bar targets one mate that is waiting on you, a strip as wide as the bar sits above it with that one thing, most urgent first: an approval ("wants to use Bash", ⌘⌫ Deny, ⌘⏎ Allow), then a merge (⌘⌫ Not yet, ⌘⏎ Merge), then the suggested answers under its latest question, each with its key (⌥1 to ⌥9). Clicking works too.
- **In the input bar.** ⌥1 to ⌥9 pick an answer. ⌘⏎ allows or merges and ⌘⌫ denies or sends the merge back, both only on an empty field: with text in it, ⌘⏎ sends that text to the background instead, so finishing a sentence never approves anything and ⌘⌫ never eats a line you are typing.
- **In a box.** Answer chips show their number; 1 to 9 (or ⌥1 to ⌥9) pick one. ⌘⏎ and ⌘⌫ answer the approval card, or the merge card when there is no approval.

### Addressing rules and conflicts

The order is the one in [SPEC.md](SPEC.md#talking-to-mates): inline mentions, then a leading name, then the sticky target, then the router (a new mate in an empty project). These rules settle the edge cases:

| Case | Rule |
| --- | --- |
| A mention and a sticky target together | The mention wins, and the sticky target switches to the mentioned mates, so you keep talking to them. `@all`, `@workspace:N` and new mates leave the sticky target as it was. |
| A mention mid-sentence, like `hi @pam how's the heater?` | Routes to `pam` if pam is open, and the mate reads "hi pam how's the heater?". An `@word` that names no open mate stays plain text; only a leading mention starts a new mate. |
| A mention of a name nobody has, like `@invoices` | Creates a new mate named `invoices`, after the chip shows "new: invoices" so you can see it first. `@invoices:2` creates it in workspace 2. |
| `@pam:2` when pam is already open in another workspace | Names are unique, so it reaches that pam where it is. Move it from its tile's menu. |
| A leading name that is also an ordinary word, like `note, buy milk` with a mate named `note` | Routes to `note`. To send it literally, start with a space or escape it as `\note,`. The underline hint shows this before you send. |
| A name that looks like a number | Not allowed. Names must start with a letter. |
| Two mates whose names differ only in case | Not allowed. Names are unique, ignoring case. |
| A number whose mate was just archived | Numbers are reused, but a freed number stays reserved for 10 minutes so ⌘3 does not land on a stranger. The chip always shows glyph and name, so the target is visible. |
| `@all` with some mates in `ask` | The message is delivered and queued behind the pending approval. Their chips show a small amber dot. |
| `@all` with no mates open | Treated as no target: routed, so in an empty project it starts a new mate. |
| No target in a project with mates | The chip reads `auto` and ttyld's router picks the mate. A strip above the field reads "routing…", then where it went: "→ #2 eng", "→ #2 eng · ↩ resumed “login redirect loop”", "→ #2 eng · new session “CSV export”" or "→ #1 pm · lead: the router timed out". The field stays free, and the mate's box opens as for any send. ⌘K New mate starts a new mate instead. A wrong guess costs one key: see "Routing chips" below. |
| `@all` versus `@workspace:N` | `@all` reaches every open mate in every workspace. `@workspace:2` (or `@workspace:my-app`, the name matched ignoring case with spaces as dashes) reaches only the mates in workspace 2, never their helpers, and opens the huddle like `@all` when more than one hears it. The @ picker offers workspaces when you type `@w`, `@workspace:`, or a workspace's name. |
| `@workspace:N` with nobody in it | Starts a new mate in workspace N. A name that matches no workspace stays plain text. |
| A target that closes while you type | Its chip turns red and strikes through. Sending is blocked until you remove it. |
| More than one leading name, like `research, code: ...` | Allowed. Both are targets. |

### Routing chips

A message ttyld routed (docs/PROJECTS-PHASE-4.md, 4.5) carries a chip that says where it went, and one key takes a wrong guess back.

- **In the bar.** After a routed send, a strip above the field shows the chip for 30 seconds or until the next send, with **Undo** and **Reassign…**. The field stays free for the next message. While the field is empty, the buttons show their keys and ⌘Z undoes, ⌘R reassigns; with text in the field ⌘Z undoes typing as usual. ⌘K has "Undo the last route" and "Reassign the last message…" until the next send.
- **Undo** puts the text and attachments back in the field, addressed to nobody so ⏎ routes it again, and says so in a note. The mate never sees a message it hadn't started; one it had started stops its turn and shows struck through, marked "withdrawn". After the mate answered, undo is refused with why ("#1 pm already answered it, so it can't be undone; reassign it to send it to another mate too").
- **Reassign** opens the project's roster over the bar, every mate but the one that has it: 1–9 picks by the mate's ⌘ key in that project, or type a name and ⏎. The mate you pick gets the message; the first one gives it back as for an undo, or keeps it and its answer if it already answered. The bar's chip then reads "→ #3 review · reassigned from #2 eng", and ⌘Z undoes that in turn.
- **In the box.** The owner's message carries the chip when the router or the lead rule decided, or you reassigned it: "→ #2 eng · ↩ resumed “login fix”", "→ #2 eng · new session “CSV export”", "→ #1 pm · lead: the router timed out", "→ #3 review · reassigned from #2 eng". The first mate's copy reads "reassigned to #3 review", or "withdrawn". A click on a chip that can still move opens **Undo** and **Reassign…**, which the bar runs.

### Proposed mates

Work that fits no mate gets a card instead of a guess (docs/PROJECTS-PHASE-4.md, 4.6). The router, or a mate handing work to a name nobody has, proposes a new mate, and nothing starts until you answer.

- **The card** sits above the field, for the oldest open proposal in the project you are in: "new mate: billing (payments, Stripe webhooks)", with what you sent on a second line, or "pm proposes a new mate: billing2 (…)" for a handoff.
- **Keys**, while the field is empty: ⏎ starts the mate in the project, on the model new mates get, with that name and role, and opens its box with the message; 1–9 gives the message to the mate on that ⌘ key instead; Esc puts your message back in the field, or declines the handoff (the sender hears nobody got it). ⌘R, or **Give to…**, opens the roster to pick by name. With text in the field every key types.
- **A name taken meanwhile** is refused with the clash ("#4 billing is in shop now, …"), and the card stays.
- ⌘K "Answer the proposal…" lists the ones the card isn't showing (other projects, newer ones) and puts the one you pick on the card.
- A started mate's message carries the chip "→ #6 billing · new mate", which undoes and reassigns like any other.

### Settings sheet

The title bar's gear, `/settings`, the ⌘K palette and the menu bar menu's "Workspaces…", "Skills…", "Routines…", "Profiles…", "Apps…" and "Phone…" open Settings as a [sheet](#sheets). Its sections (Workspaces, Look & feel, Apps, Skills, Routines, Profiles, Voice & alerts, Router, Phone, About) are a sidebar on the left: Rare UI's proximity sidebar, a short dash beside each label that grows as the pointer nears it, with the current section's dash long and solid. Esc or × closes it.

- **Look & feel.** The same choices as Setup's Look & feel page: color scheme, window style, density, theme and accent (see [Theming](#theming)).

- **Team** (in a workspace's settings). Under the roles, an activity graph (Rare UI's GitHub activity) counts the team's handoffs and merged pull requests per day over six months, from ttyl's own records; nothing is fetched from GitHub. Its footer lists the repositories the team merged into.

- **Router** (also ⌘K "Router model…"). One line on what the router does, then a list of choices, ↑↓ to move and ⏎ or a click to pick: Auto, with what it picks now ("Now: Claude Code · Haiku 5.5"), then each installed agent's models under its mark and name. An agent whose quick calls stay in its own history says so in amber beside its name, and one whose median answer is past 5 seconds shows it ("answers in about 7.6 s, close to the 10-second wait"). The pick has a ring.
- **Routines.** One row per routine: `@mate`, the schedule in words ("Weekdays at 08:00"), a `profile` chip when it isn't `default`, the prompt on one line, then "next tomorrow 08:00 · sent". A skipped run shows its reason in amber. Each row has a pause switch and **Run now**; clicking a row edits it.
- **New routine.** Mate name, then When: Weekdays, Every day, Once a week (with a day), Every hour (at :00/:15/:30/:45) or Custom cron, then the prompt and the profile. The line under When reads the schedule back in words.
- **Profiles.** One row per profile with its open mates, routines and folder path. **Remove…** moves an unused profile to the trash folder; it is disabled while mates or routines use it. A new profile copies another's persona, skills, connectors and settings, never its memory or tokens.
- In a box, a prompt sent by a routine is labelled "routine" above the bubble.
- **Integrations.** A profile picker (when there is more than one), then one row per service: name, a status pill (Connected in green, "Finish signing in in your browser…" or "Sign in again" in amber, "Couldn't connect" in red, otherwise grey) and one button: Connect, Cancel, Sign in, Try again or Disconnect. A failure or expiry shows its reason under the row. Connect opens the browser; the row flips to Connected on its own when the sign-in finishes.
- **One-time app.** Release builds ship ttyl's own Slack and Google apps, so Slack, Gmail and Drive show plain **Connect**. A build without them shows "Needs a one-time app setup" and a **Set up…** button until the owner saves an OAuth app (an owner app also wins over ttyl's). It expands under the row with numbered steps, a link to the provider's console, the redirect URL, and client ID and secret fields. **Save and connect** stores them in the Keychain and starts the sign-in. One Google app serves Gmail and Drive. The same list is the "connect your tools" step of first-run setup.

### Setup

The first launch opens the window on Setup, and "Setup…" in the menu bar menu (or "Set up ttyl" in the ⌘K palette) opens it again, as a [sheet](#sheets). Each page is one centered column: a row of dots across the top (the current page is a wide pill; every dot can be clicked to revisit), a hero glyph, a large title and one line of why, the page's card, then the foot: ← to go back, **Continue** →, and "Skip for now" on optional pages. Nothing blocks moving on: an unmet requirement turns Continue into "Continue anyway". The pages are Welcome · Look & feel · Agents · This Mac · Phone · Your apps · Projects.

- **Welcome.** "Build your crew.", a floating row of mate glyphs, a strip of agent marks (Claude Code, Codex, Gemini CLI, Cursor, OpenCode, Copilot and more), and **Get started**.
- **Look & feel.** "Customize the look and feel". Color scheme (Auto, Light, Dark) and Window style (Classic, Glass) sit side by side as picture tiles. Under them come Density (Comfortable, Compact), the Theme row and the Accent swatches. Each pick applies at once, to the sheet too. See [Theming](#theming).
- **Agents.** "Connect your agents": one card per coding agent a mate can run on (crates/ttyl-setup `CODING_AGENTS`, kept in step with crates/ttyld/src/agents.rs and channel/src/agents.ts). Installed agents show first and the rest fold under "More agents (n)". Clicking an installed agent marks it **First mate**: the agent scout, the first mate, runs on. A card has the agent's mark, its name and its maker, then its state: a green **Connected** badge, **Sign in** (opens the agent's own login in Terminal, such as `claude auth login` or `codex login`), **Installed** plus Sign in when ttyl can't tell, or **Install** (Homebrew when present, else the maker's script or npm, run visibly in Terminal). Sign-in state comes from the agent's own status command (`claude auth status`, `codex login status`, `cursor-agent status`) or whether its sign-in file exists; ttyl never opens those files ([rule 2](SPEC.md#compliance-rules)). Agents being installed or signed in re-check every 2.5 s. "Claude with a Console API key instead of your plan…" opens the default profile's key mode (its `0600` `.env` in TextEdit; ttyl never reads the key). At least one installed agent is required.
- **This Mac.** "Get this Mac ready": one card in two halves.
  - **This Mac:** Bun, the background service (the ttyld launch agent, `ai.warpy.ttyl.ttyld`) and the speech model (optional). A row shows a status mark (filled check, empty ring, amber "!", dashed "?", or a spinning ring while working), the version, and one action. Installs run in a visible Terminal window with each tool's official installer, and the page re-checks every 2.5 s until the tool appears. The model downloads in place with a progress bar.
  - **Permissions:** a summary ("3 of 5 allowed · Terminal needed") and **Grant…**, which opens the permissions panel. It lists Notifications, Terminal (Automation), Microphone, Input Monitoring and Screen Recording (the last three optional), each with an icon, why ttyl wants it and **Grant…**. **Check again** sits above the list, and the panel also re-checks when the window regains focus.
  - **Granting one** opens System Settings at the right pane and moves the panel beside it, with one line on what to do there: switch on ttyl, or, for Input Monitoring and Screen Recording, drag ttyl's icon from the panel into the list. The row turns into an **Allowed** badge on its own. A refused one offers **Open Settings**. Notifications can't report their state on the desktop, so that row sends a test instead. Screen Recording needs ttyl to reopen, and Setup comes back to this page. **Done** returns to the sheet.
  - Continue reads "Continue anyway" until Notifications and Terminal are allowed.
- **Phone** (optional). "Take your mates with you": three steps for [remote access](SPEC.md#remote-access). **Install Tailscale** runs `brew install --cask tailscale-app` in Terminal (the row says so before you press it, and macOS asks for the password); without Homebrew it opens Tailscale in the Mac App Store. **Sign in to Tailscale** opens Tailscale.app (standalone or App Store); with only the command-line install (Homebrew's `tailscale` formula) it runs `sudo brew services start tailscale; sudo tailscale up --operator=$USER` in Terminal instead, which prints the sign-in link. Either way the row turns into "Signed in as …" with this Mac's tailnet name once `tailscale status` reports Running. **Let your phone in** is the same switch as Settings › Phone; pairing stays there.
- **Your apps** (optional). The apps list from Integrations.
- **Projects** (optional). "Bring your projects over": the first mate, **scout**, finds the projects you already work on with other agents and brings them in ([PROJECTS.md](PROJECTS.md#importing-from-other-agents)). A row of the installed agents picks the one scout runs on, preselected from the Agents page. **Start scout** starts it as a global mate and opens its box beside the sheet, which narrows to make room. scout drives ttyld's own scan, so it finds every agent's sessions whichever agent it runs on. The sheet's card follows its work:
  1. **Scan.** One row per source: the agent, what ttyld reads for it (its session files, or `session/list` for an ACP agent), then the sessions it found. The foot says what was left out (the home folder, `/tmp`, `~/Downloads`, ttyl's own mates) and that ttyld never opens a sign-in file. **Stop** ends the scan.
  2. **Ask.** scout's question shows as a card in the sheet and as a message in its box. The card lists the candidate projects, with the new ones active in the last 30 days ticked, each with its folder, repository, its agents' marks, its sessions, its sessions in the last 30 days and its last activity. The answers are 1 **Import N projects**, 2 **Import all N** and 3 **Not now**. A click, the key, or typing in scout's box answers it. Nothing is imported before that answer.
  3. **Import.** One row per project with its progress, ending in "12 sessions → backlog".
  4. **Teams.** When a project's sessions fall into topics no mate covers, scout proposes a team the same way: one role per topic, on the agent most of those sessions used, so a role can resume them. The answers are **Make the team**, **Edit roles** and **Skip**. The first role leads.
  5. **Done.** The projects in the workspace tabs, the sessions in their backlogs, the teams made, and a line that scout stays on: invite it into any project, or ask it to bring projects over again.

  **Finish** closes the sheet at any step, and scout keeps going in its box. Skipping the page starts no mate.

Finishing writes `onboarding.json` in the data folder, closes the sheet and gives the input bar the keyboard. `ttyl doctor` runs the same checks in a terminal.

### Import sheet

⌘K "Import projects…" opens the import sheet ([PROJECTS-PHASE-5.md](PROJECTS-PHASE-5.md), 5.5): the projects ttyl found in Claude Code's, Codex's and Gemini CLI's session files and in what the ACP agents list, newest first. A row is a tick box, the project's name with its repository (`acme/shop`) in mono, then its folder (`~/code/shop`), the sessions from the last 30 days, its last activity and its linked worktrees, and on the right each agent's mark with its session count. A project already covers a candidate: "already a project: shop" in blue under it. ttyld ticks the new ones active in the last 30 days. At setup, scout runs the same scan and import and asks through its own card (see [Setup](#setup)).

- **It streams.** The session files' candidates paint at once. Each ACP agent's sessions fold in when its list returns, with a quiet line over the list until then, "asking Antigravity and Cursor…", with a dot that pulses. An agent that couldn't list says so and why ("Cursor couldn't list its sessions: signed out."), and a scan a budget or a slow folder cut short says the list may be incomplete. A candidate an agent adds keeps ttyld's tick; the ones you changed keep yours.
- **Keys.** ↑↓ move, space ticks, ⌘A ticks all (again unticks all), ⏎ imports the ticked: **Import 5 projects ⏎**. Each sent row shows its import as it goes, "waiting…", "importing… 20 of 64", then "done: 61 new sessions in shop" in green or "couldn't import: …" in red. Esc closes the sheet; an import keeps going in ttyld, and reopening the sheet shows it still going, or marks the project "already a project".

### Project view

⌘P opens the current project as a sheet ([PROJECTS-PHASE-6.md](PROJECTS-PHASE-6.md), 6.3); ⌘K "Open shop" opens any project's, and so does "Open project" in a workspace tab's right-click menu. The header has the project's name, its folders in mono and three counts, "4 mates · 3 in backlog · 9 sessions". Below, three columns, each with its heading, its count and a filter field:

- **Roster**: the project's mates in ⌘ key order (the lead, its own mates by number, then invited guests), each with its key, glyph, `#7 eng`, a quiet `lead` or `guest` tag, its role and its current session's title, and its agent's mark on the right.
- **Backlog**: the sessions an import brought in, newest last activity first, each with its agent as a mono chip (`codex`), its title, its folder when it isn't the project's first, and its age. A session whose folder is gone says "folder gone" in amber.
- **Sessions**: the project's other sessions, newest first, each with the glyph of the mate that has it, `#7 eng · done · 3d`, and "current" in green on a mate's current one. It reads further back with `?before=` as it scrolls.

The focused column is tinted blue and its row under the cursor has a blue edge. A column renders 40 rows and more as it scrolls, so a backlog of 500 paints at once.

- **Keys.** ⇥ and ⇧⇥ move between columns, ↑↓ between rows, and typing filters the column (every word in the title, the agent or the mate). Roster: ⏎ opens the mate's box and closes the sheet, ⌘⇧L makes it lead, ⌘⌫ removes a guest, ⌘I invites a global mate (1–9 or a name). Backlog: ⏎ opens the roster under the row (1–9 or a name), and 1–9 on an empty filter picks up to that key's mate at once. Sessions: ⏎ opens the session in its mate's box, resuming it when the mate is in another one; ⌘R reassigns it (1–9 or a name). ⌘N in any column starts a new mate in the project. Esc closes the picker, then the sheet.
- **It follows ttyld.** A pickup moves its row from Backlog to Sessions while the sheet is open, and the Sessions cursor waits on it, so ⇥ ⏎ opens it. The foot shows the column's keys, or what the last action did.

### Notifications

Native macOS notifications appear only when the mate's box is not on screen (the window shown and the box open, no sheet over it). Clicking one opens the window on the box.

What counts as worth a notification is decided in ttyld (an `alert` event, docs/SPEC.md "Event stream"), so a paired phone notifies for the same things. The Mac only decides whether to show each one: its settings, the box being visible, the noise rules below, and the huddle being open for an `@all` summary.

| Event | Title | Body | Sound |
| --- | --- | --- | --- |
| Reply | `research` | The first line of the reply | Pop |
| Approval | `research needs a yes` | Tool and a short summary | Glass |
| Question | `research has a question` | The question (the `set_status blocked` note) | Glass |
| Reminder | `research is still waiting` | The question, or "An approval is still waiting" | Glass |
| Error | `research hit a problem` | One line on what failed | Basso |
| Routine done | `morning-brief is ready` | The first line | Pop |
| Routine skipped | `Routine for morning-brief didn't run` | Why | Pop |
| Heads-up | `research: Deploy` | What the mate sent with `notify` | Pop |
| Integration | `Linear is connected` / `Slack needs you to sign in again` / `Jira didn't connect` | The profile, or the reason | Pop, or Basso when it failed |

**Noise rules.** The shell applies these on top of the settings (the logic lives in `crates/ttyl-desk`):

- Several replies from one `@all` message produce a single notification ("4 mates replied").
- A question and the reply that carries it are the same news: whichever comes second within 15 seconds is dropped.
- At most six notifications a minute across all mates. Errors and approvals always get through.
- A question or approval gets one reminder after 5 minutes, then nothing more.
- `notify` from a mate is limited by `ttyld` to one every two minutes and six an hour. Mates are told to use it only for time-sensitive news while they keep working, never for results (a reply already notifies) or progress.

**Settings** (Voice & alerts tab): a master switch, then switches for replies, questions and approvals, problems, routines, heads-ups and sound, plus **Send a test**. Whether macOS allows ttyl's notifications at all is part of onboarding.

## Voice

### Modes

| Mode | Start | Stop | Send |
| --- | --- | --- | --- |
| Off | – | – | – |
| Push-to-talk | Hold the push-to-talk key (default ⌃⌥Space; Fn needs a keyboard event tap and comes later) or the mic button | Release | 600 ms after release; Esc during that time cancels |
| Open mic | Toggle in the menu bar, the input bar, or ⌥⌘V | Toggle again, the screen locks, or 10 minutes with no speech | Each utterance once it ends (a pause of 700 ms) |

### The flow

1. **Listening.** The input bar shows Rare UI's matrix orb, pulsing with the mic level, in place of the placeholder. After push to talk is released, the orb turns to its thinking pattern until the transcript is back. The mic button turns red. In open mic, the menu bar icon shows a red dot for as long as the mic is live.
2. **Partial transcript.** Words appear in the text field as Whisper produces them, in `dim`.
3. **Final transcript.** Text turns to `text`, routing is applied, and target chips appear.
4. **Send window.** The 600 ms grace in push-to-talk, or the end of the utterance in open mic. A thin bar along the input bar's bottom edge shows the countdown. Esc cancels, and any key starts editing instead of sending.
5. **Sent.** It shows briefly as "→ #3 research" in the field, and the field clears.

### Voice knows your words

Speech recognition is told what to expect before every transcript: "ttyl", the open mates' names, and your own words from **Voice & alerts > Words to listen for** (comma-separated, up to 60, saved on this Mac). That makes Whisper write "pam" and "eng" the way they are spelled, which routing by name depends on, and spell your project terms and ticket ids right. It is a hint, not a filter: anything else you say still comes through.

### Routing by voice

Voice uses the same rules as typing, with three additions for speech:

- A leading name matches without a comma, because transcripts often drop it: "research check my PRs" routes to `research`. "Hey" or "OK" before the name is ignored.
- "Everyone", "all of you" or "all mates" at the start means `@all`.
- "Number three" or "three" at the start means `#3`, only in voice and only for open mates.

**Follow-up window (open mic).** After an utterance routes to a mate, the next utterances within 20 seconds go to the same mate without its name. A small countdown ring on that mate's chip shows the window.

**Unaddressed speech (open mic).** An utterance with no name, outside a follow-up window, never starts a mate and never goes to the sticky target. It goes to a review tray above the input bar, a stack of dim one-line chips. Click one to send it, or let it fade after 30 seconds. This keeps stray conversation in the room from becoming work.

## Voice output

Mates can read their replies aloud. It pairs with voice input, so a spoken conversation feels like one.

### When a mate speaks

| Mode | What is read aloud |
| --- | --- |
| Off | Nothing on its own. **Read aloud** (▶ on a reply in a box) still works. |
| When I talk (default) | Replies to something you said out loud, up to about 400 characters. Typed messages get quiet replies. |
| Short | A sentence or two of every reply to you. Routines stay quiet. |
| Everything | Every reply, routines included, up to about a minute. |

Switch modes in the menu bar (**Speak replies**) or the **Voice & alerts** tab. Nothing is spoken while the screen is locked.

### What is said

- If the mate passed `speak` with its reply, that is read. Mates are told to add it when the reply has code, a table, links, or more than two sentences.
- Otherwise the reply is cleaned for the ear: code blocks and tables become "The code is in the box.", links read their words, bare URLs read "a link", and formatting marks are dropped.
- A reply cut short ends with "The rest is in the box."
- When more than one mate is open, or for a group reply, the name comes first: "research says: …".
- One voice at a time, in arrival order.

### Voices

- **Mac voices** (default): spoken by macOS with `say`, nothing leaves the Mac. Each mate gets a different voice by its identity slot, preferring downloaded Premium and Enhanced voices, then the familiar ones (Samantha, Daniel, Karen…), and never the novelty voices. A speed slider sets words per minute.
- **OpenAI** or **ElevenLabs**, opt in: better voices, but the text being spoken is sent to that provider. Keys go in the macOS Keychain from the settings tab and are never shown again or written to disk by ttyl. If a request fails, a Mac voice reads the reply and the tab says why.
- Pick a voice per mate in the tab, with ▶ to hear it. Choices follow the mate's name, so a routine's mate keeps its voice across days.

### Interrupting

- Starting push-to-talk stops the mate mid-sentence and clears what was queued, like talking over a person.
- **Stop speaking** in the menu bar does the same. ■ on the reply being read stops it too.
- Open mic ignores audio while a mate is speaking and for 0.6 s after, so mates don't hear themselves.

## Ask moments

A mate needs you in two ways: a **tool approval** (Claude Code wants to run something that needs permission) and a **question** (the mate chose to ask before going on). Both set `ask`.

### Escalation

The signal escalates only as far as needed, and never steals focus:

1. The tile gets the amber "?" badge (or the mate's emoji on an amber rim), and its tab and box get the breathing outline. The menu bar badge count goes up.
2. If the box is open, the approval card appears in its footer. If it is minimized, the box stays minimized.
3. If the box is not visible, a notification is shown.
4. After 5 minutes with no answer, one more notification is shown, and then it stays quiet. The badge stays.

### The approval card

The card is pinned to the box footer, above the box edge.

```text
┌───────────────────────────────────────────────────┐
│ ?  research wants to run a command                │
│                                                   │
│    Bash  git push origin feat/receipts            │
│    Push the receipts branch so you can open a PR. │
│                                         [details] │
│                                                   │
│    [ Deny  ⌘⌫ ]                [ Allow  ⌘⏎ ]      │
└───────────────────────────────────────────────────┘
```

- The first line is written by ttyl from the tool category, never from model text: "wants to run a command", "wants to edit a file outside its workspace", "wants to send data to the internet", "wants to use GitHub".
- The second line is the tool name in mono and the argument preview, as plain text, truncated at two lines.
- The third line is the mate's own one-line reason, if it gave one, shown in `dim` and plainly labelled as the mate's words.
- **Details** expands the full `input_preview` in a scrollable mono block. Nothing in it is a link or rendered markdown.
- **Allow** is ⌘⏎ or a click, never plain ⏎, so an approval can't be accepted by finishing a sentence in the input bar. For profiles that require it, Allow asks for Touch ID.
- **Deny** is ⌘⌫ or a click. After denying, the input bar targets this mate with the placeholder "Tell research what to do instead…".
- An approval answered in the terminal first disappears from the card with "answered in terminal".
- Several pending approvals across mates are answered one at a time, each in its own box. The menu bar menu lists them all.

### The question card

A question is an ordinary mate message with a short footer:

- The question text in the message.
- Up to three suggested answers as chips, if the mate offered them. Click one to send it as your reply.
- The mate's default, if it has one: "I'll go with A in 10 min unless you say otherwise". A timer chip shows the time left (see [BEHAVIOR.md](BEHAVIOR.md#ask-or-act)).

### The merge card

When review asks to merge, a merge card appears in its box and in the huddle, and the huddle opens. It reads like an approval card, with a green merge mark instead of the "?":

```text
┌───────────────────────────────────────────────────┐
│ ⑂  #3 review asks you to merge                    │
│                                                   │
│    warpy-ai/ttyl#57 ↗                           │
│    CSV export on the reports page. CI green;      │
│    212 tests pass on the branch.                  │
│                                                   │
│    [ Not yet ]               [ Squash and merge ] │
└───────────────────────────────────────────────────┘
```

- The PR reference opens the pull request in the browser. The summary is the mate's words, shown as plain text.
- **Squash and merge** turns into "Merging…" and then a one-line "✓ Merged warpy-ai/ttyl#57 a41c09e". No keyboard shortcut: a merge is always a deliberate click.
- **Not yet** (⌘⌫) declines in one click, with no note: the card goes to "– Not merged" and review hears so. A stale column of cards clears one click each.
- **Send back with a note…**, a small link beside it, opens a one-line field ("What should change? (optional)"); ⏎ or **Send back** declines with that note, Esc closes the field.
- If GitHub refuses, the card stays with the reason in red ("Couldn't merge: Required status check is failing") and can be tried again.
- While a card waits, review's tile shows `ask` with the note "waiting for your merge", and one notification says "review asks you to merge warpy-ai/ttyl#57".
- **A set.** When the mate opened pull requests in several repositories from one branch, the card lists them all under the summary, one row each: a green dot, a red dot, `○` before ttyl has looked at its checks, `◌` for a draft, `✓` once merged. All green: the button reads "Squash and merge all 2" and merges them in order. Only some green: "Only some of these are green." and three buttons, **Merge the green ones now**, **Merge all anyway** and **Wait until all are green** (the primary one, ⌘⏎). Waiting shows "Waiting until every one is green. ttyl merges them all then." What merged and what is left shows under the rows, red only when GitHub refused one.

### Team stand-up

The huddle doubles as the team's stand-up. It shows the latest run when that changed last, and a group message otherwise:

- A header: "Team · LIN-42: CSV export on the reports page" (the first task handed over).
- One row per handoff: the sender's and receiver's glyphs with an arrow, "pm to eng · 30 min", and the task. Click a row to open the receiving mate's box.
- The merge card, compact, under the steps; after the merge, the one-line merged state.
- A footer: "2 handoffs · in progress", "waiting for your merge" in amber, or "shipped" in green.
- It opens by itself only for a merge card. "Team stand-up" in the menu bar menu opens it any time.

The **Coding team** section of each workspace's settings sets that workspace's team up: the workspace's repositories it works on, one row per role with "ready" or a Connect button for what it is missing (Linear, GitHub), the weekday triage switch, and the last five runs.

## Accessibility

- Every surface is reachable by keyboard. VoiceOver reads a mate's tile as "Mate 3, research, running, reading 4 files", and a workspace tab as its number, name and how many of its mates need you.
- Status never relies on colour alone (see [Status](#status)).
- All text meets 4.5:1 contrast on its surface in every theme and scheme, except `faint` text that repeats something next to it. [Theming](#theming), "Contrast", lists where the mixes fall short today. If a busy wallpaper drops contrast under Glass, Reduce Transparency turns it into Classic.
- Reduce Motion replaces all motion with cross-fades.
- Text size follows a setting with three steps: 13, 14 and 16 px.

## Settings

| Setting | Default |
| --- | --- |
| Global hotkey | ⌥Space |
| Voice mode | Off |
| Push-to-talk key | ⌃⌥Space (hold) |
| Review before send (voice) | Off |
| Color scheme | Auto (follows macOS) |
| Window style | Classic |
| Density | Comfortable |
| Theme | Warm ink |
| Accent | The theme's own |
| Match the Mac (iPhone) | On |
| Max open mates | 9 |
| Notifications | On, except when the box is visible |
| Speak replies | When I talk |
| Router model | Auto (Claude's fastest model when Claude is installed) |
| Voices | Mac voices, a different one per mate |
| Touch ID for Allow | Per profile, off by default |
