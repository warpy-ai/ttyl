# ttyl — Design Principles and Visual Judgment

Theme tokens, glyphs, contrast ratios, and shortcuts are defined and tested in code (`app/src/lib/themes.json`, `app/src/lib/theme.test.ts`, `app/src/lib/glyphs.tsx`, `app/src/lib/glyphs.test.ts`, `app/src/lib/keys.ts`, `app/src/lib/keys.test.ts`). This file keeps only design judgment that tests cannot express.

## Principles

1. **Stay out of the way.** One window plus the menu bar. Never steal focus or open a surface over what the user is typing unless asked.
2. **One glance tells you everything.** Workspace tabs surface attention needs; each box shows its mate's state.
3. **Keyboard and voice first.** Every primary action belongs in `app/src/lib/keys.ts` and `⌘K`; the mouse is optional.
4. **Calm by default, loud when it matters.** Running work is quiet (subtle shimmer, no loud borders). Only a mate waiting on the user pulses.
5. **Ink, not chrome.** Quiet, borderless surfaces separated by `--edge` hairlines. Avoid visual clutter, nested boxes, or decorative badges.

## Non-obvious UI rules

- **Use theme CSS variables (`var(--bg)`, `var(--surface)`, `var(--text)`, `var(--text-dim)`, `var(--edge)`, `var(--fill)`, `var(--accent)`, `var(--ok)`, `var(--ask)`, `var(--error)`).** Never hardcode hex colors in components or styles.
- **Status color separation.** Reserve `--error` (red) for failures and `--ask` (amber) for questions/approvals. Never use red/amber for neutral states, muted toggles, or accent swatches.
- **Opaque Classic window default.** Boxes stay opaque in Classic mode so streaming text does not trigger backdrop-blur repaints per token. Only the input bar and popovers blur.
- **Glyph restraint.** Clip glyphs never have faces, eyes, or animation (compliance rule 7); slot tints identify mates and never encode status.
- **Known contrast note.** `--text-dim` meets 4.5:1 on `--pane` (tested in `theme.test.ts`), not always on `--raised` in light mode; avoid placing critical dim copy on `--raised` in light schemes.
- **No full-access permission mode in the picker.** Never expose a bypass-all-permissions mode in UI pickers.
- **Reduced motion.** Guard any CSS animation with `@media (prefers-reduced-motion: reduce)`.
- **Untrusted text stays plain.** Approval previews and merge summaries render as plain text, never parsed markdown or raw HTML.
