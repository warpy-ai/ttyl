# Feature

**You own the design.** Delegate the typing, keep the lead.

1. Trace the subsystems it touches. Plan it for Claude, Codex and ACP mates together, never a Claude-only first phase.
2. Name the data shape. Sketch two module shapes and pick the one where each piece of state has one owner. Contested: run **panel** on the design.
3. Write the split as four todo items. Keep an item with `n/a: <reason>` instead of dropping it.
   - **Blocking first steps**: shared types, API structs in `ttyl-api`, migrations. These land before any fan-out.
   - **Independent slices**: disjoint crates or layers (`crates/ttyld`, `channel/`, `app/src`, `ios/`, `site/`).
   - **Shared state**: files or types two slices would both edit. Split them, or serialize them in one slice.
   - **Who owns each slice**: you, a subagent, a helper, or a mate (eng for a whole slice with its own PR).
4. Run **fanout** for the independent slices. Each brief names paths, the data shape, the check, and you as the report target.
5. Collect, read every diff, verify on the real surface (run the app, the daemon, the phone).
6. Small ordered commits. One PR per area. Never stack PRs.
7. **checks**, then **open-pr**. If review is a separate mate, hand off with **relay**.

**Reply:** what you built, the choices and why, the split, open decisions.
