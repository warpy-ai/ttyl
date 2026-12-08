# Refactoring

**You own behaviour staying the same.**

1. Pin current behaviour first: the tests that cover it, plus a new behaviour test where coverage is missing. Run them green on the base.
2. Subtract first: delete dead code and one-caller wrappers before reshaping.
3. Many similar edits: write the script or codemod, prove it on one unit, run it on the rest. Parallel slices only when files are disjoint, through **fanout**.
4. A new internal API: migrate every caller and delete the old one in the same change.
5. Run the pinned tests after each unit, not only at the end.
6. **checks**, then **open-pr**. `Blast radius` in the PR names every caller you moved.

**Reply:** what changed shape, the before and after line count, the tests that prove nothing moved.
