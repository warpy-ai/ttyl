# Designs

Clickable prototypes for the December 2026 redesign. Open the HTML files in a browser. They need no build or server.

| File | What it shows |
|---|---|
| [index.html](index.html) | Setup onboarding: welcome, Look & feel, agents, permissions, phone, apps, and the import where the first mate (scout) turns past sessions into projects. |
| [tabs.html](tabs.html) | The Mac window: compact workspace tabs, panes, the input bar, approvals, the session strip, and artifacts. |
| [working-dither.html](working-dither.html) | How a running mate shows without an outline: dithered marks on its tile, after the phone's honeycomb. T3 (the shimmer) shipped. |
| [ios.html](ios.html) | The iPhone app on the same themes: home, a mate, approvals, artifacts, Appearance settings. |
| [splash.html](splash.html) | Three launch splashes for the iPhone app, each playing over a mock home. A, Full moon, is the one the app ships. |
| [landing.html](landing.html) | A proposed ttyl.sh home page built from these designs. The evaluation behind it is [LANDING.md](LANDING.md). |
| [gallery.html](gallery.html) | Every rendered image, grouped by surface. |

Each prototype has a control strip (top right) to switch variants, themes and states. The rendered images are in [shots/](shots/).

## Re-render the images

```sh
cd docs/designs/tools && npm install && ./all.sh
```

It needs Node and `cwebp`. Set `CHROME` to a Chromium binary if Playwright has none installed. The scripts fail on any page error.

## What the designs decide

- **Themes are three colours.** Background, text and accent per scheme. Every surface is mixed from them: pane 2%, sidebar 4%, raised 8.5%, dim text 63%, faint text 48%, edge is text at 11% alpha, accent-soft 9.2%, accent-ring 12.7%. Seven themes (Warm ink is Default), Auto/Light/Dark, Classic or Glass, Comfortable or Compact. See [DESIGN.md](../DESIGN.md#theming).
- **Workspace tabs are 28 px.** A glyph stack, the number and the name. The tab outline shows the most urgent mate in that workspace. Each mate's own ring lives in its pane header.
- **A running mate is drawn in ink.** The accent marks only the one primary action. Ask shows `?` and error shows `!`, so state reads in greyscale.
- **Stream text sits in a centred column**, at most 640 px. Terminals stay left-aligned.
- **Onboarding gains a Look & feel step.** The import is ttyld's scan, driven and presented by the first mate.
- **The iPhone follows the Mac's theme** ("Match the Mac", on by default). It keeps the Motion set and the dithered honeycomb.

## Open questions for the owner

Each one has a default, so building is not blocked on it.

1. Which theme ships as Default? **Default for now: Warm ink**, today's identity. The prototypes call the cool blue theme "Default"; the docs name it Cool.
2. Should accent swatches stay? **Default: yes.**
3. Where do artifacts open? **Default: a side panel per box**, as the shipped side panel does. The other option is a tab in the session strip, which hides the stream.
4. Should the lead mate get a mark? **Default: a quiet "lead" tag.**
5. Should the tab row drop its "+"? **Default: yes.** New workspaces come from `/workspace create`.
