# Design parity

**You own matching the design. The artboard is the spec; you do not edit it.**

1. Get the artboards (Figma, design artifact, or the person's screenshots). List each one as a todo.
2. Screenshot the current app at the same size and state before changing anything. That is the baseline.
3. One artboard or component per unit. Shared primitives (tokens, `styles.css`, shared components) first, as a blocking step. Disjoint components can go to parallel slices, one owner each.
4. After each unit, screenshot the app in the same state and compare with the artboard side by side. Write what still differs. Loop until nothing does.
5. iPhone changes keep the Motion set and the dithered honeycomb.
6. Stop the Vite server on port 1420 when done. The person's `bun tauri dev` needs it.
7. **checks**, then **open-pr** with before, after and artboard images.

**Reply:** artboards matched, what still differs and why, the screenshot artifact.
