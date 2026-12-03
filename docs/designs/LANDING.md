# The ttyl.sh landing page: evaluation and proposal

Status: proposal, 2026-12-03. Nothing in `site/` changes yet. The prototype is [landing.html](landing.html). Open it in a browser. It needs no build or server.

This document compares the home page at ttyl.sh with a reference product's page, says what ttyl's page gets wrong now that the December designs exist, and proposes a new page built from those designs. The reference is Rex (superlogical.com/rex), a terminal for agents and scripts. It was read for structure and pacing only. The proposal copies none of its copy, brand, palette, imagery or layout.

## What was compared

| | ttyl.sh today | Reference | Proposal |
|---|---|---|---|
| Page height at 1440 wide | 13,336 px | 7,131 px | 5,766 px |
| Page height at 390 wide | 16,871 px | 7,317 px | 10,479 px |
| First product window, at 1440 | y = 1,974 (the live demo) | on the first screen | y = 113 |
| First product window, at 390 | y = 1,656 | on the first screen | y = 609 |
| Rows of content between the nav and the footer | 16 | 9 | 9 |

The ttyl numbers are from the live site and from `landing.html` on 2026-12-03, measured with [tools/landing.js](tools/landing.js). The reference's numbers are from the same kind of capture. To measure again:

```sh
cd docs/designs/tools && npm install
node landing.js https://ttyl.sh /tmp/current '#demo'
node landing.js ../landing.html /tmp/proposal '#win'
```

## The top findings

1. **The first screen doesn't show the product.** On desktop the hero shows four floating fragments of the app and a giant wordmark. On a phone it shows text only, because the fragments are hidden below the `md` breakpoint. The first full window is the live demo, two screens down. The reference opens on its app window, and the reader knows what the product is before scrolling.
2. **The page is twice as long as its content needs.** Ten numbered sections each get a full-width header with a large outlined numeral, a two-tone title and a lede before their visual. The reference tells its story in about half the height, because it puts the long tail in a grid of small tiles.
3. **The main button leads to a build from source.** "Get ttyl for Mac" scrolls to `cargo build` and "signed builds soon". The Release workflow already attaches a `.dmg` for Apple silicon and one for Intel to every tag (`v0.1.0-beta.5` has both).
4. **It shows the November app.** The hero uses the old dock icons, the status section describes the dock ring, the demo has the Inbox column and a "Workspace 2" tab, and the palette is the navy and violet of the icon's wallpaper. The app's Default theme is Warm ink, it has seven themes, and its tabs are 28 px with status outlines.
5. **It leaves out what shipped since.** The page never mentions the iPhone app, artifacts, projects with imported sessions and persistent mates, themes, `ttyl mcp` or handoff between agents.
6. **Some facts are wrong.** The numbers strip says "9 coding agents supported" above a grid of ten. The CLI sample prints `→ delivered to 5 · 1 queued behind an approval`, but `ttyl send` prints `Sent to 5 mate(s).` The manifesto says every conversation is a mate, and PROJECTS.md replaced that model with persistent mates that work through sessions.

## What the reference does better

- **The first screen answers "what is it" in one look.** The app icon, the name, one line of promise, Download and Docs sit on the left. The product sits on the right, large enough to read.
- **The product carries every section.** Each feature section is a card with one picture of the real UI and one short paragraph. The paragraph opens with a bold sentence and continues in a dim one.
- **The proof is concrete.** A stepped list of real CLI commands sits beside a terminal, a grid lists the platforms, and one line says who built it.
- **The pacing is even.** Cards of similar weight alternate in pairs. Eight small features share one grid instead of eight sections.
- **One action, twice.** Download is the only primary button, at the top and at the bottom. Docs is the secondary one.
- **The page is restrained.** It uses one palette and one type family, and its only motion is the product itself.

## What ttyl's page already does better

- **The whole app runs in the browser.** `LiveDesktop` routes `@name`, `@all` and `⌘1` like the app. The reference shows images and loops.
- **It explains status by shape.** Each state reads in greyscale, and the page says so.
- **It names every agent.** Each of the ten agents has its maker and its own sign-in command, and the page says ttyl never touches a credential.
- **It answers the trust questions.** The FAQ says what leaves the Mac, when a mate asks first, and what it costs.
- **It speaks two languages.** Every string goes through `t()`, with pt-BR beside English.
- **It has a voice.** "Hand it off. Hear back later." is ttyl's own line, and the proposal keeps it.

## The proposed page

The proposal keeps ttyl's voice and its trust answers, puts the product on the first screen, and builds every visual from the December designs instead of new art.

### Rules the page follows

- **The product is the hero.** A live ttyl window fills the first screen at every width. On a phone the window narrows to the one box that asks for something.
- **One claim per section.** Each section opens with a bold sentence and one or two dim ones, then shows the UI that proves it.
- **The page wears the app's theme engine.** Colours come from `app/src/lib/themes.json`, mixed by the same ratios as `app/src/lib/theme.ts`. Warm ink is the default, and the seven themes, light and dark all work. Each section is a pane with a mate tint along its top edge, as a mate's box is.
- **One signature motion, once.** The Full moon from the iPhone splash plays on load and opens into the window, then the dithered field thins to a quiet wallpaper.
- **Real facts and real output.** Every claim is in README.md or docs/, and every terminal line uses the output format of `crates/ttyld/src/bin/ttyl.rs`. Mate names, projects and files are examples.

### Sections

| # | Section | Message | Carried by |
|---|---|---|---|
| 1 | Hero | "Hand it off. Hear back later." Your coding agents work side by side in one window, and a mate that needs you outlines its tab in amber. Download for Mac. | The Mac window from [tabs.html](tabs.html): compact tabs with status outlines, mate boxes with tints and agent marks, the approval card, the streaming reply and the input bar. It sits on the dithered tint field of the iPhone's Full moon splash (`splash.html`, concept A, on the `splash-moon` branches, #297). |
| 2 | Every agent | Ten agents through three routes: Claude Code through the Agent SDK, Codex through `codex app-server`, eight more through ACP. Sign-ins stay yours. Mates hand work across agents. | The agent marks from `app/src/lib/agent-icons.ts` and the sign-in commands from README.md. |
| 3 | Status, beside keys | Each tab takes its most urgent mate's outline, and every state reads in greyscale. Every action has a key. | The tab row from tabs.html with a greyscale switch. The input bar typing `@code`, `@all` and a steer. |
| 4 | Projects | A steady team for each project. Past sessions from Claude Code, Codex, Gemini CLI and the ACP agents land in the backlog, and picking one up resumes it. | The import sheet and the project view as DESIGN.md describes them ("Import sheet", "Project view"). |
| 5 | Artifacts | Ask for a doc, get a doc. Any mate on any agent can publish one, and it keeps versions and shows changes. | The artifact card and side panel from tabs.html, with Preview, Source and Changes. |
| 6 | iPhone, beside CLI | Answer an ask from anywhere, over Tailscale. Script it from the shell, through the same daemon. | The iPhone home from [ios.html](ios.html) with the dithered honeycomb. A stepped list of `ttyl` commands beside a terminal. |
| 7 | Small features | Voice, themes, routines, profiles, integrations, terminals, asks first, open source. | One grid. The Themes tile switches the page's theme. |
| 8 | Questions | What leaves my Mac, will it act without asking, what it costs, Windows or Linux. | Today's FAQ answers, shortened. |
| 9 | Download | "Talk to you later." Download for Mac and View on GitHub. | The app icon. |

### What it drops, and where it goes

- **The ticker, the manifesto and the numbers strip.** The hero and the agent section say the same things with the product in view.
- **The live demo as its own section.** The hero window is clickable: Allow and Deny work, `⌘⏎` and `⌘⌫` answer the card, and a tab shows its roster on hover. The real build should port `LiveDesktop`'s routing script onto the new window, so the site keeps one window, not two.
- **Voice, routines, profiles and integrations as sections.** Each becomes a tile in the small features grid.
- **Personality ("Witty, not a mascot").** Cut, because the page's job is the mechanics. It can come back as a tile.
- **The gallery.** The UI is in every section now. Its screenshots also predate the redesign.
- **The build-from-source block.** It moves to the docs. The page offers the download.

### Variants in the prototype

The control strip, bottom right, switches the hero between two layouts, the theme and the scheme. It can also replay the moon and reset the window.

- **Split, the proposal.** The copy column is 452 px and the window takes the rest. The whole hero fits a 1440 × 900 screen. The window shows two boxes, so the third box (an artifact) waits for section 5.
- **Stacked.** The copy is centred above a full-width window with three boxes. The window is easier to read, but at 1440 × 900 only its top 350 px shows before scrolling, and the approval card is below the fold.

`?hero=stack`, `?theme=ember&scheme=light`, `?t=0.6` (hold the moon at one frame) and `?shot=1` (no strip, no intro) set the same from the URL.

### Motion and accessibility

- The Full moon runs 2.7 s once: the field develops, the crescent waxes full, the moon opens on a spectral rim, and the window shows through the opening. Then the field thins to about 40% of its density.
- Under Reduce Motion there is no intro. The window, the full reply and the final field are drawn at once, and the running outline holds a still three-quarter border, as in the app.
- The streaming reply, the input bar demo and the iPhone's halos run only while their section is on screen.
- `dim` text reaches 4.5:1 on panes in every theme and scheme, because the page uses the app's own contrast step.

## Building it in site/

- **Share the theme data.** Import `themes.json` and the token mixer from `app/src/lib/` at build time instead of copying them, so the site can't drift from the app.
- **Port the window, not the page.** The prototype's window is `tabs.html` markup on the theme tokens. In React it replaces `LiveDesktop`'s chrome, and `LiveDesktop` keeps its routing script.
- **Keep i18n.** Every new string goes through `t()`, with a pt-BR entry.
- **Replace the old art.** `public/shots/` and the gallery go. `og.png` needs a new image from the hero.

## Facts to confirm before launch

These are not settled by the docs, so the prototype avoids them:

1. **Where Download points.** The GitHub repository is private today, so release assets aren't public yet. The page needs a public `.dmg` URL.
2. **Signing.** README.md says builds without Apple secrets are ad-hoc signed and not notarized. The page says "Beta" and makes no claim about signing.
3. **The iPhone app's availability.** `ios/ExportOptions.plist` sets TestFlight to internal testing only. The page shows no store badge.
4. **The minimum macOS version.** No doc names one, so the page doesn't either.
5. **Sharing an artifact by link.** It is phase 3, and share.ttyl.sh still waits for DNS. The page doesn't mention sharing.
6. **"Every conversation is a mate."** README.md still says it. If the projects model is the story now, README.md and the page should change together.
7. **The Default theme.** [README.md](README.md), open question 1, defaults to Warm ink for now. The page follows that answer.
