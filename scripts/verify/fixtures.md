# Demo fixture catalogue

Which `?` flags on the demo app (`scripts/demo.sh`) produce which surfaces, so a
mate stops discovering by trial that `?crew&team` has no prose to drag over.
The daemon behind them is `app/src/lib/demo.ts`.

| Query | What it opens |
| --- | --- |
| `?crew&team` | The workspace with its crew and the team's mates. The Captain transcript has two prose lines and 22 controls — enough to click, but **not two adjacent wrapping paragraphs**, so a cross-message drag has nothing to span. Measured, not assumed. |
| `?crew&team&seed=prose` | The same, with a Captain transcript of six adjacent prose paragraphs, each long enough to wrap at 1440px, with fixed timestamps so two runs select the same characters. This is the fixture for selection, Copy and paste. |
| `?crew` | The Captain's bounce card (LIN-57 over its limit) and a live consult. |
| `?crew&captain` | The R1 transcript: a task, a recall, a mate's answer and an ask with options. Prose mixed with cards. |
| `?crew&captain=r3` | The R3 transcript. |
| `?crew&captain=s3`, `s4`, `s6` | The steer and bounds stories. |
| `?seed=settings` | Every settings page filled in: signed in, Tailscale up, two paired devices. |
| `?seed=sent-image` | Mate #1's box with an image you attached, an image the mate generated and sent (`send_file`), and a `.md` it sent. Open the box from Project Home's first thread, then scroll to the end. The fixture for `.image-grid`, `img.thumb` and `.file-chip` in one place. |
| `?crew&team&seed=markdown` | The same, with a Captain transcript of four replies carrying every markdown piece the panel renders: a heading, bold, a bulleted list with inline code, a GFM table, a fenced diff whose longest line is wider than 452px, a blockquote, an artifact name and a bare https link. The fixture for `.router-text-md`. Works without `&team` too, where the panel fills the window instead. |
| `?seed=captain-refs` | Two artifacts of one title, so the Captain's `#` picker has a duplicate. With `?crew&team`, this is also the only route to a `.captain-artifact` chip: no seed puts one in a transcript, so a chip comes from picking one in the composer. |
| `?seed=prototypes` | A project's Prototypes board with three finished pages, the first with two versions. Send a change to one to see a model draw it live. Mod+P, then Alt+7. The fixture for `.proto-board`, `.proto-card` and `.proto-player`. |
| `?catalog=held` | The model catalog with something wrong on each agent. |
| `?catalog=signed-out` | A mate whose agent is signed out: the chat's sign-in card (`.sign-in`). Any line ending in Enter in its terminal finishes the login. |
| `?window=settings&tab=<page>` | A settings window on one page. |
| `?sheet=setup`, `?sheet=import` | The main window opening on a sheet. |
| `?import=project` | Two more import candidates in the demo's first project, `ttyl`: the checkout itself, which project 1 already covers, and `ios` under it, which no project covers. The fixture for Workspace Settings → Sessions (#1081), whose two groups are those two cases. Pair it with `?window=settings&tab=workspaces`. |
| `?story` | The recorded demo story (`docs/DEMO.md`). |
| `?browser` | The in-app browser surfaces. |

Reaching a surface once the page is up:

| Surface | How | Selector |
| --- | --- | --- |
| Captain panel over the project | Mod+0 | `.router-lines .router-text` |
| The Captain's inner edge | Mod+0, then Mod+1 to open a box beside it | `.router-split` |
| The Captain's work strip | Mod+0 under `?crew` | `.captain-work-head`, `.captain-work-group` |
| Project Home's answer | Mod+P, then **ask something** | `.home-captain-owner`, `.home-captain-text` |
| The Captain composer | — | `.inline-composer textarea` |
| Project Home's composer | — | `.home-ask textarea` |

Project Home's answer block filters on what this session sent, so no seed can
put it there: the ask has to go through the composer. `?crew&team&seed=prose`
carries twelve controls (run tags, options, refs) alongside the prose, so one
run covers both "prose selects" and "controls do not".

Counts here come from `probe.mjs`, not from reading `demo.ts`. If one looks
wrong, probe it and correct the row — a stale catalogue costs the next mate the
run it was meant to save.

The divider only exists while a box shares the window: with none open, or in
Captain only or expanded, the panel already takes the free room and
`views/Window.tsx` leaves it out. `?crew&team` opens no box by itself, so a run
that wants the divider presses Mod+1 after Mod+0.
