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
| `?seed=captain-refs` | Two artifacts of one title, so the Captain's `#` picker has a duplicate. |
| `?catalog=held` | The model catalog with something wrong on each agent. |
| `?catalog=signed-out` | A mate whose agent is signed out: the chat's sign-in card (`.sign-in`). Any line ending in Enter in its terminal finishes the login. |
| `?window=settings&tab=<page>` | A settings window on one page. |
| `?sheet=setup`, `?sheet=import` | The main window opening on a sheet. |
| `?story` | The recorded demo story (`docs/DEMO.md`). |
| `?browser` | The in-app browser surfaces. |

Reaching a surface once the page is up:

| Surface | How | Selector |
| --- | --- | --- |
| Captain panel over the project | Mod+0 | `.router-lines .router-text` |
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
